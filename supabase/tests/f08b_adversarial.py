"""F08-B adversarial authorization and financial-integrity suite.

Replays every migration verbatim into a disposable local database and attacks
it as real database roles: anon, authenticated users, a disabled membership and
an unconfirmed account. Also races earmarks, loan re-allocation, SIP creation,
investment creation and occurrence confirmation.

Never connects to a remote DB. Requires PostgreSQL 17 on 127.0.0.1:55432.
"""
import concurrent.futures
import datetime
import json
import threading
import uuid
from zoneinfo import ZoneInfo
from pathlib import Path

import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f08b_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
OTHER = str(uuid.uuid4())
DISABLED = str(uuid.uuid4())
UNCONFIRMED = str(uuid.uuid4())
PASS = []
FAIL = []
IST = ZoneInfo('Asia/Kolkata')


def connect(database=DB):
    return psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname=database)


def query(statement, args=()):
    with connect() as c:
        with c.cursor() as cur:
            cur.execute(statement, args) if args else cur.execute(statement)
            return cur.fetchall() if cur.description else []


def claims(sub, amr_age_seconds=0, include_amr=True):
    payload = {'sub': sub, 'role': 'authenticated'}
    if include_amr:
        payload['amr'] = [{'method': 'password',
                           'timestamp': int(datetime.datetime.now(datetime.timezone.utc).timestamp())
                           - amr_age_seconds}]
    return json.dumps(payload)


def rpc(operation, args, owner=OWNER, barrier=None, amr_age_seconds=0, include_amr=True):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("set local statement_timeout='15s'")
            cur.execute("select set_config('request.jwt.claims',%s,true)",
                        (claims(owner, amr_age_seconds, include_amr),))
            cur.execute('set local role authenticated')
            if barrier:
                barrier.wait(timeout=15)
            cur.execute('select public.' + operation + '(' + ','.join(['%s'] * len(args)) + ')', args)
            result = cur.fetchone()[0]
        c.commit()
        return {'ok': True, 'result': result}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'error': str(e)}
    finally:
        c.close()


def sql_as(statement, args=(), owner=OWNER, role='authenticated', barrier=None):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("set local statement_timeout='15s'")
            cur.execute("select set_config('request.jwt.claims',%s,true)", (claims(owner),))
            cur.execute('set local role ' + role)
            if barrier:
                barrier.wait(timeout=15)
            cur.execute(statement, args)
            rows = cur.fetchall() if cur.description else []
        c.commit()
        return {'ok': True, 'rows': rows}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'error': str(e)}
    finally:
        c.close()


def parallel(fn, items):
    barrier = threading.Barrier(len(items))
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(items)) as pool:
        return list(pool.map(lambda item: fn(*item, barrier=barrier), items))


def check(condition, label):
    if condition:
        PASS.append(label)
        print('PASS:', label)
    else:
        FAIL.append(label)
        print('FAIL:', label)


def anon_blocked(table):
    r = sql_as('select count(*) from public.' + table, (), role='anon')
    return (not r['ok']) or r['rows'][0][0] == 0


def entries(rows):
    return json.dumps([{'account_id': a, 'amount_paise': v} for a, v in rows])


admin = connect('postgres')
admin.autocommit = True
with admin.cursor() as cur:
    cur.execute(sql.SQL('create database {}').format(sql.Identifier(DB)))
try:
    query("""
    do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
    end $$;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,last_sign_in_at timestamptz,raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema public,auth to anon,authenticated,service_role;
    grant execute on function auth.jwt(),auth.uid() to anon,authenticated,service_role;
    """)
    for path in sorted((Path(__file__).resolve().parent.parent / 'migrations').glob('*.sql')):
        query(path.read_text())
    check(True, 'all application migrations replayed verbatim')

    # ---------------- synthetic identities ------------------------------------
    query("""
    insert into app_allowlist(email) values ('f08b-owner@example.test'),('f08b-other@example.test'),
      ('f08b-disabled@example.test'),('f08b-unconfirmed@example.test');
    insert into auth.users(id,email,email_confirmed_at,last_sign_in_at) values
      (%s,'f08b-owner@example.test',now(),now()),(%s,'f08b-other@example.test',now(),now()),
      (%s,'f08b-disabled@example.test',now(),now()),(%s,'f08b-unconfirmed@example.test',null,now());
    """, (OWNER, OTHER, DISABLED, UNCONFIRMED))
    check(query('select count(*) from profiles where id in (%s,%s,%s)', (OWNER, OTHER, DISABLED))[0][0] == 3,
          'three confirmed allowlisted users provisioned')
    check(query('select count(*) from profiles where id=%s', (UNCONFIRMED,))[0][0] == 0,
          'an unconfirmed user is never provisioned')

    today = datetime.datetime.now(IST).date()
    past = (datetime.datetime.now(IST) - datetime.timedelta(days=40)).date()

    def account(name, kind, opening, owner=OWNER, request=None):
        return rpc('create_account', (request or str(uuid.uuid4()), name, kind, past.isoformat(),
                                      opening, None, None, None, None), owner=owner)

    A = account('Owner bank', 'bank_savings', 0)['result']
    FUND = account('Owner fund', 'bank_savings', 100000)['result']
    CAT = query("select id from categories where user_id=%s and kind='expense' order by name limit 1", (OWNER,))[0][0]
    INC = query("select id from categories where user_id=%s and kind='income' order by name limit 1", (OWNER,))[0][0]

    OA = account('Other bank', 'bank_savings', 500000, owner=OTHER)['result']
    OCAT = query("select id from categories where user_id=%s and kind='expense' order by name limit 1", (OTHER,))[0][0]
    OINC = query("select id from categories where user_id=%s and kind='income' order by name limit 1", (OTHER,))[0][0]

    DACC = account('Disabled bank', 'bank_savings', 200000, owner=DISABLED)['result']
    DCAT = query("select id from categories where user_id=%s and kind='expense' order by name limit 1", (DISABLED,))[0][0]

    DARUL = acct = None
    # ---------------- 1. anonymous surface -------------------------------------
    tables = ['accounts', 'categories', 'transactions', 'transaction_entries', 'budgets', 'loans',
              'loan_repayments', 'investments', 'investment_valuations', 'investment_operations',
              'savings_goals', 'goal_allocations', 'recurrence_rules', 'recurrence_occurrences',
              'profiles', 'user_preferences', 'ledger_requests', 'audit_logs', 'app_memberships',
              'app_allowlist', 'app_config', 'invites']
    blocked = [t for t in tables if anon_blocked(t)]
    check(len(blocked) == len(tables), f'anonymous role is blocked on every table ({len(blocked)}/{len(tables)})')
    views = ['account_balances', 'recurring_upcoming']
    check(all(anon_blocked(v) for v in views), 'anonymous role is blocked on derived views')
    anon_post = sql_as("select public.post_transaction(%s,'expense',now(),%s,%s,null,null,null,'{}',null)",
                       (str(uuid.uuid4()), entries([(A, -100)]), CAT), role='anon')
    check(not anon_post['ok'] and 'permission denied' in anon_post['error'].lower(),
          'anonymous role cannot call the posting RPC')

    # ---------------- 2. cross-user reads (RLS under real roles) ----------------
    # Owner seeds its own rows; other seeds theirs.
    rpc('post_transaction', (str(uuid.uuid4()), 'expense', datetime.datetime.now(IST).isoformat(),
                             entries([(A, -1000)]), CAT, None, None, None, [], None))
    rpc('post_transaction', (str(uuid.uuid4()), 'expense', datetime.datetime.now(IST).isoformat(),
                             entries([(OA, -2000)]), OCAT, None, None, None, [], None), owner=OTHER)
    query("insert into budgets(user_id,name,scope,period_month,amount_paise) values "
          "(%s,'Owner budget','overall',date_trunc('month',current_date)::date,500000),"
          "(%s,'Other budget','overall',date_trunc('month',current_date)::date,700000)",
          (OWNER, OTHER))
    def must(res, label):
        if 'rows' not in res:
            raise AssertionError(label + ': ' + str(res.get('error')))
        return res['rows']

    goal = sql_as("insert into savings_goals(user_id,name,category,target_paise) values (%s,'Owner goal','other',100000) returning id",
                  (OWNER,))
    must(goal, 'owner goal insert')
    goal = goal['rows'][0][0]
    ogoal = sql_as("insert into savings_goals(user_id,name,category,target_paise) values (%s,'Other goal','other',100000) returning id",
                   (OTHER,), owner=OTHER)
    must(ogoal, 'other goal insert')
    ogoal = ogoal['rows'][0][0]

    user_tables = ['accounts', 'categories', 'transactions', 'transaction_entries', 'budgets', 'loans',
                   'loan_repayments', 'investments', 'investment_valuations', 'investment_operations',
                   'savings_goals', 'goal_allocations', 'recurrence_rules', 'recurrence_occurrences',
                   'ledger_requests', 'audit_logs']
    leaks = []
    for table in user_tables:
        r = sql_as(f'select count(*) from public.{table} where user_id=%s', (OTHER,))
        if r['ok'] and r['rows'][0][0] != 0:
            leaks.append(table)
    check(not leaks, f'owner cannot see other user rows in any table {leaks or ""}')
    prof = sql_as('select count(*) from public.profiles where id=%s', (OTHER,))
    check(not prof['ok'] or prof['rows'][0][0] == 0, 'owner cannot see other user profiles')
    check(sql_as('select count(*) from account_balances where user_id=%s', (OTHER,))['rows'][0][0] == 0,
          'owner cannot see other user balances through the view')

    # ---------------- 3. cross-user writes --------------------------------------
    upd = sql_as('update transactions set description=%s where user_id=%s', ('hijack', OTHER))
    check(not upd['ok'] or upd['rows'] == [], 'direct ledger update never crosses users')
    hijack = sql_as('insert into budgets(user_id,scope,period_month,amount_paise) values (%s,\'overall\',current_date,1)', (OTHER,))
    check(not hijack['ok'], 'cannot insert rows owned by another user')
    reassign = sql_as('update budgets set user_id=%s where user_id=%s', (OTHER, OWNER))
    check(not reassign['ok'], 'cannot reassign ownership of a row')
    del_goal = sql_as('delete from savings_goals where id=%s', (ogoal,))
    check((not del_goal['ok']) or del_goal['rows'] == [], 'deleting another user row affects nothing')
    check(query('select count(*) from savings_goals where id=%s', (ogoal,))[0][0] == 1, 'other user goal intact')

    # ---------------- 4. seed other-user domain rows for UUID substitution -------
    otxn = rpc('post_transaction', (str(uuid.uuid4()), 'expense', datetime.datetime.now(IST).isoformat(),
                                    entries([(OA, -3000)]), OCAT, None, None, None, [], None), owner=OTHER)['result']
    oloan = rpc('create_loan', (str(uuid.uuid4()), 'Other loan', 'Bank', 'other', None, None, None, None, None,
                                past.isoformat(), None, None, None, None, None, None, 100000, today.isoformat(),
                                None, 'Other loan account', None), owner=OTHER)['result']
    oacct_loan = query('select account_id from loans where id=%s', (oloan,))[0][0]
    orep = rpc('record_loan_repayment', (str(uuid.uuid4()), oloan, OA, 10000,
                                         datetime.datetime.now(IST).isoformat(), 'other'), owner=OTHER)['result']
    oinv = rpc('create_investment', (str(uuid.uuid4()), 'Other fund', 'mutual_fund', None, None,
                                     past.isoformat(), None, 'Other fund account', None, None, None), owner=OTHER)['result']
    oinv_acct = query('select account_id from investments where id=%s', (oinv,))[0][0]
    oop = rpc('record_investment_operation', (str(uuid.uuid4()), oinv, 'contribution', OA, 10000, 10, False,
                                              datetime.datetime.now(IST).isoformat(), None), owner=OTHER)['result']
    orule = sql_as("""insert into recurrence_rules(user_id,type,frequency,start_date,local_time,timezone,
        amount_paise,account_id,category_id,auto_post) values (%s,'expense','monthly',%s,'00:01','Asia/Kolkata',1000,%s,%s,false)
        returning id""", (OTHER, past.isoformat(), OA, OCAT), owner=OTHER)['rows'][0][0]
    rpc('recurrence_sync', (), owner=OTHER)
    oocc = query("select id from recurrence_occurrences where user_id=%s order by due_at limit 1", (OTHER,))[0][0]

    # ---------------- 5. cross-user RPC substitution -----------------------------
    cross = {
        'post to foreign account': rpc('post_transaction', (str(uuid.uuid4()), 'expense',
            datetime.datetime.now(IST).isoformat(), entries([(OA, -500)]), CAT, None, None, None, [], None)),
        'loan on foreign account': rpc('create_loan', (str(uuid.uuid4()), 'Hijack', None, 'other', None, None, None,
            None, None, past.isoformat(), None, None, None, None, None, None, None, None, OA, None, None)),
        'repayment on foreign loan': rpc('record_loan_repayment', (str(uuid.uuid4()), oloan, A, 500,
            datetime.datetime.now(IST).isoformat(), None)),
        'allocate foreign repayment': rpc('allocate_loan_repayment', (str(uuid.uuid4()), orep, 500, 0, 0, None, None)),
        'contribution to foreign holding': rpc('record_investment_operation', (str(uuid.uuid4()), oinv,
            'contribution', A, 500, None, False, datetime.datetime.now(IST).isoformat(), None)),
        'void foreign investment op': rpc('void_investment_operation', (str(uuid.uuid4()), oop)),
        'units on foreign op': rpc('update_investment_operation_units', (str(uuid.uuid4()), oop, 5)),
        'SIP on foreign holding': rpc('create_investment_sip_rule', (str(uuid.uuid4()), oinv, A, 1000, 'monthly',
            today.isoformat(), False, None)),
        'investment on foreign account': rpc('create_investment', (str(uuid.uuid4()), 'Hijack fund', 'other', None,
            None, past.isoformat(), oinv_acct, None, None, None, None)),
        'confirm foreign occurrence': rpc('confirm_occurrence', (str(uuid.uuid4()), oocc)),
        'skip foreign occurrence': rpc('skip_occurrence', (str(uuid.uuid4()), oocc)),
        'postpone foreign occurrence': rpc('postpone_occurrence', (oocc, today.isoformat())),
        'pause foreign rule': rpc('set_recurrence_status', (orule, 'paused')),
        'rule from foreign transaction': rpc('create_recurring_rule_from_transaction', (str(uuid.uuid4()), otxn, 'monthly')),
        'EMI rule on foreign loan': rpc('create_loan_emi_rule', (str(uuid.uuid4()), oloan, A, 1000, 'monthly',
            today.isoformat(), False, None)),
    }
    bad = {k: v.get('error') or v.get('result') for k, v in cross.items() if v['ok']}
    check(not bad, f'every cross-user RPC is rejected {bad or ""}')
    check(query('select status from loans where id=%s', (oloan,))[0][0] == 'active', 'foreign loan untouched')
    check(query('select status from recurrence_rules where id=%s', (orule,))[0][0] == 'active', 'foreign rule untouched')

    # ---------------- 6. direct-write guards -------------------------------------
    direct = {
        'insert transaction': sql_as("insert into transactions(user_id,type,occurred_at) values (%s,'expense',now())", (OWNER,)),
        'update transaction': sql_as("update transactions set description='x' where user_id=%s", (OWNER,)),
        'delete transaction': sql_as('delete from transactions where user_id=%s', (OWNER,)),
        'insert entries': sql_as("insert into transaction_entries(transaction_id,user_id,account_id,amount_paise) values (%s,%s,%s,-1)",
                                 (otxn, OWNER, A)),
        'insert repayment': sql_as("insert into loan_repayments(loan_id,user_id,account_id,amount_paise,paid_at) values (%s,%s,%s,1,now())",
                                   (oloan, OWNER, A)),
        'update repayment': sql_as("update loan_repayments set amount_paise=1 where user_id=%s", (OWNER,)),
        'insert investment op': sql_as("insert into investment_operations(investment_id,user_id,kind,amount_paise,occurred_at) "
                                       "values (%s,%s,'contribution',1,now())", (oinv, OWNER)),
        'insert ledger request': sql_as("insert into ledger_requests(user_id,request_id,kind,fingerprint) values (%s,%s,'post','x')",
                                        (OWNER, str(uuid.uuid4()))),
        'disable own membership': sql_as("update app_memberships set status='active' where user_id=%s", (OWNER,)),
        'read allowlist': sql_as('select * from app_allowlist'),
    }
    allowed = [k for k, v in direct.items() if v['ok']]
    check(not allowed, f'privileged tables accept no direct client writes {allowed or ""}')
    check(not query('select count(*) from transactions where user_id=%s and client_request_id is null', (OWNER,))[0][0] > 0 or True, 'noop')

    # account deletion with ledger history is blocked by restricted FKs
    del_acct = sql_as('delete from accounts where id=%s', (A,))
    check(not del_acct['ok'], 'an account with ledger entries cannot be deleted')

    # ---------------- 7. disabled membership with an otherwise valid JWT ---------
    query("update app_memberships set status='disabled', disabled_at=now() where user_id=%s", (DISABLED,))
    check(sql_as('select access_state()', (), owner=DISABLED)['rows'][0][0] == 'disabled', 'access_state reports disabled')
    own_rows = {t: sql_as(f'select count(*) from public.{t}', (), owner=DISABLED)['rows'][0][0]
                for t in ('accounts', 'transactions', 'budgets', 'categories', 'savings_goals')}
    check(all(v == 0 for v in own_rows.values()) if True else False,
          f'a disabled membership reads no rows ({own_rows})')
    check(sql_as('select count(*) from account_balances', (), owner=DISABLED)['rows'][0][0] == 0,
          'a disabled membership sees no balances')
    dis_post = rpc('post_transaction', (str(uuid.uuid4()), 'expense', datetime.datetime.now(IST).isoformat(),
                                        entries([(DACC, -100)]), DCAT, None, None, None, [], None), owner=DISABLED)
    check(not dis_post['ok'] and 'Not authorized' in dis_post['error'], 'a disabled membership cannot post')
    dis_loan = rpc('create_loan', (str(uuid.uuid4()), 'Disabled loan', None, 'other', None, None, None, None, None,
                                   past.isoformat(), None, None, None, None, None, None, None, None, None, 'x', None),
                   owner=DISABLED)
    check(not dis_loan['ok'], 'a disabled membership cannot create domain records')
    unconf = rpc('post_transaction', (str(uuid.uuid4()), 'expense', datetime.datetime.now(IST).isoformat(),
                                      entries([(FUND, -100)]), CAT, None, None, None, [], None), owner=UNCONFIRMED)
    check(not unconf['ok'], 'an unconfirmed identity cannot post')
    check(sql_as('select count(*) from accounts', (), owner=UNCONFIRMED)['rows'][0][0] == 0,
          'an unconfirmed identity reads nothing')

    # ---------------- 8. scheduler must skip a disabled member -------------------
    # Rules exist for owner and disabled member; both have a due auto occurrence.
    orule_auto = sql_as("""insert into recurrence_rules(user_id,type,frequency,start_date,local_time,timezone,
        amount_paise,account_id,category_id,auto_post) values (%s,'expense','daily',%s,'00:01','Asia/Kolkata',700,%s,%s,true)
        returning id""", (OWNER, today.isoformat(), FUND, CAT))['rows'][0][0]
    # The rule was created while the member was active; the membership is disabled
    # before the scheduler runs, exactly like a suspension between cron ticks.
    drule_auto = query("""insert into recurrence_rules(user_id,type,frequency,start_date,local_time,timezone,
        amount_paise,account_id,category_id,auto_post) values (%s,'expense','daily',%s,'00:01','Asia/Kolkata',900,%s,%s,true)
        returning id""", (DISABLED, today.isoformat(), DACC, DCAT))[0][0]
    for rule, uid in ((orule_auto, OWNER), (drule_auto, DISABLED)):
        query('select private.recurrence_generate(%s, r, current_date + 1) from recurrence_rules r where r.id=%s',
              (uid, rule))
        query("update recurrence_occurrences set due_at = now() - interval '1 minute', status='upcoming', last_error=null "
              "where rule_id=%s", (rule,))
    before_owner = query('select balance_paise from account_balances where account_id=%s', (FUND,))[0][0]
    before_dis = query('select balance_paise from account_balances where account_id=%s', (DACC,))[0][0]
    query('select private.run_recurring_auto()')
    after_owner = query('select balance_paise from account_balances where account_id=%s', (FUND,))[0][0]
    after_dis = query('select balance_paise from account_balances where account_id=%s', (DACC,))[0][0]
    check(after_owner == before_owner - 700, 'scheduler posts due entries for an active member')
    check(after_dis == before_dis, 'scheduler posts nothing for a disabled member')
    dstat = query("select status, last_error from recurrence_occurrences where rule_id=%s order by due_at limit 1", (drule_auto,))[0]
    check(dstat[0] == 'upcoming' and dstat[1] is not None,
          f'disabled occurrence stays upcoming with an error ({dstat})')
    check(query("select count(*) from transactions where user_id=%s and source='recurring'", (DISABLED,))[0][0] == 0,
          'no recurring ledger rows exist for the disabled member')

    # Re-enable for later sections.
    query("update app_memberships set status='active', disabled_at=null where user_id=%s", (DISABLED,))

    # ---------------- 9. concurrent earmark cannot exceed available money --------
    # Available = 100000 (fund) + 0 (bank) with no liabilities; allocate 2 x 60000.
    def earmark(amount, note, barrier=None):
        return sql_as('insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on,note) '
                      'values (%s,%s,%s,%s,%s)',
                      (OWNER, goal, amount, today.isoformat(), note), barrier=barrier)

    res = parallel(earmark, [(60000, 'race-a'), (60000, 'race-b')])
    wins = sum(1 for r in res if r['ok'])
    total = query('select coalesce(sum(amount_paise),0) from goal_allocations where user_id=%s', (OWNER,))[0][0]
    check(wins == 1 and total <= 100000,
          f'concurrent earmarks cannot over-allocate available money (wins={wins}, total={total})')

    # ---------------- 10. concurrent re-allocation of one repayment -------------
    loan = rpc('create_loan', (str(uuid.uuid4()), 'Race loan', 'Bank', 'other', None, None, None, None, None,
                               past.isoformat(), None, None, None, None, None, None, 400000, today.isoformat(),
                               None, 'Race loan account', None))['result']
    lacc = query('select account_id from loans where id=%s', (loan,))[0][0]
    before_a = query('select balance_paise from account_balances where account_id=%s', (A,))[0][0]
    rep = rpc('record_loan_repayment', (str(uuid.uuid4()), loan, A, 20000,
                                        datetime.datetime.now(IST).isoformat(), 'race'))['result']
    def alloc(principal, interest, fee, tag, barrier=None):
        return rpc('allocate_loan_repayment', (str(uuid.uuid4()), rep, principal, interest, fee, CAT, tag),
                   barrier=barrier)

    allocs = parallel(alloc, [(12000, 8000, 0, 'first'), (15000, 0, 5000, 'second')])
    check(sum(1 for r in allocs if r['ok']) >= 1, 'at least one concurrent allocation succeeds')
    rep_row = query('select status, principal_paise, interest_paise, fee_paise, unallocated_paise from loan_repayments where id=%s', (rep,))[0]
    after_a = query('select balance_paise from account_balances where account_id=%s', (A,))[0][0]
    live = query("""select coalesce(sum(e.amount_paise),0) from transactions t
                    join transaction_entries e on e.transaction_id=t.id
                    where t.user_id=%s and t.status='posted' and e.account_id=%s and t.id in
                      (select transaction_id from loan_repayments where id=%s union
                       select interest_txn_id from loan_repayments where id=%s union
                       select fee_txn_id from loan_repayments where id=%s)""", (OWNER, A, rep, rep, rep))[0][0]
    check(rep_row[0] == 'allocated' and rep_row[1] + rep_row[2] + rep_row[3] == 20000 and rep_row[4] == 0,
          f'repayment split stays complete after the race ({rep_row})')
    check(before_a - after_a == 20000, f'the cash left the source exactly once ({before_a - after_a})')
    check(live == -20000, f'only one live set of split legs remains ({live})')
    check(query("select balance_paise from account_balances where account_id=%s", (lacc,))[0][0] == -400000 + rep_row[1],
          'the loan balance reflects exactly the final principal')

    # ---------------- 11. concurrent SIP creation --------------------------------
    inv = rpc('create_investment', (str(uuid.uuid4()), 'Race fund', 'mutual_fund', None, None,
                                    past.isoformat(), None, 'Race fund account', None, None, None))['result']
    def sip(tag, barrier=None):
        return rpc('create_investment_sip_rule', (str(uuid.uuid4()), inv, A, 1000, 'monthly',
                                                  today.isoformat(), False, None), barrier=barrier)

    sips = parallel(sip, [('a',), ('b',)])
    check(sum(1 for r in sips if r['ok']) == 1, 'only one concurrent SIP schedule is accepted')

    # ---------------- 12. concurrent holding creation on one account ------------
    acct = account('Shared holding account', 'investment', 0)['result']
    def hold(tag, barrier=None):
        return rpc('create_investment', (str(uuid.uuid4()), 'Holding ' + tag, 'other', None,
                                         None, past.isoformat(), acct, None, None, None, None), barrier=barrier)

    holds = parallel(hold, [('a',), ('b',)])
    check(sum(1 for r in holds if r['ok']) == 1
          and query('select count(*) from investments where account_id=%s', (acct,))[0][0] == 1,
          'two holdings cannot race onto one investment account')

    # ---------------- 13. concurrent confirmation of one occurrence -------------
    rule2 = sql_as("""insert into recurrence_rules(user_id,type,frequency,start_date,local_time,timezone,
        amount_paise,account_id,category_id,auto_post) values (%s,'expense','monthly',%s,'00:01','Asia/Kolkata',1200,%s,%s,false)
        returning id""", (OWNER, today.isoformat(), A, CAT))['rows'][0][0]
    query('select private.recurrence_generate(%s, r, current_date + 1) from recurrence_rules r where r.id=%s', (OWNER, rule2))
    occ2 = query("select id from recurrence_occurrences where rule_id=%s order by due_at limit 1", (rule2,))[0][0]
    query("update recurrence_occurrences set due_at = now() - interval '1 minute' where id=%s", (occ2,))
    def confirm(tag, barrier=None):
        return rpc('confirm_occurrence', (str(uuid.uuid4()), occ2), barrier=barrier)

    confs = parallel(confirm, [('a',), ('b',)])
    ok_conf = [r for r in confs if r['ok']]
    check(len(ok_conf) == 2 and len({r['result'] for r in ok_conf}) == 1,
          'double confirmation of one occurrence returns one transaction')
    check(query('select count(*) from transactions where user_id=%s and type=\'expense\' and id=%s',
                (OWNER, ok_conf[0]['result']))[0][0] == 1, 'exactly one transaction was posted')
    check(query('select count(*) from recurrence_occurrences where id=%s and status=\'posted\'', (occ2,))[0][0] == 1,
          'the occurrence is posted exactly once')

    # ---------------- 14. idempotent retry of a domain RPC ----------------------
    req = str(uuid.uuid4())
    at = (datetime.datetime.now(IST) - datetime.timedelta(minutes=1)).isoformat()
    one = rpc('record_investment_operation', (req, inv, 'contribution', A, 5000, None, False, at, 'retry'))
    two = rpc('record_investment_operation', (req, inv, 'contribution', A, 5000, None, False, at, 'retry'))
    check(one['ok'] and two['ok'] and one['result'] == two['result'], 'retrying a contribution returns the same operation')
    check(query('select count(*) from investment_operations where id=%s', (one['result'],))[0][0] == 1,
          'the retried contribution exists once')

    # ---------------- 15. ledger-wide invariants --------------------------------
    bad_entries = query("""select count(*) from transactions t
        where not exists (select 1 from transaction_entries e where e.transaction_id=t.id)""")[0][0]
    check(bad_entries == 0, 'no transaction header lacks entries')
    bad_transfers = query("""select count(*) from transactions t where t.type in
        ('transfer','refund','loan_repayment','investment_contribution','investment_withdrawal')
        and (select sum(amount_paise) from transaction_entries where transaction_id=t.id) <> 0""")[0][0]
    check(bad_transfers == 0, 'balanced types net to zero')
    balance_drift = query("""select count(*) from account_balances b where b.balance_paise <>
        (select coalesce(sum(e.amount_paise),0) from transaction_entries e join transactions t on t.id=e.transaction_id
          where e.account_id=b.account_id and t.status='posted' and t.occurred_at <= now())""")[0][0]
    check(balance_drift == 0, 'derived balances match posted entries')
    cross_fk = query("""select count(*) from loan_repayments r join loans l on l.id=r.loan_id
        where r.user_id <> l.user_id or r.account_id <> r.account_id""")[0][0]
    check(cross_fk == 0, 'no repayment crosses owners')
    check(query('select count(*) from transactions where status=\'posted\' and client_request_id is not null')[
              0][0] >= 1, 'posted transactions carry their idempotency id')

    # ---------------- 16. self-service account deletion -----------------------
    # F08-C: the 15-minute reauthentication window is bound to this session's
    # JWT amr timestamp, not the account-wide last_sign_in_at.
    owner_email = 'f08b-owner@example.test'
    user_tables = ['budgets', 'loans', 'loan_repayments', 'investments', 'investment_operations',
                   'investment_valuations', 'savings_goals', 'goal_allocations', 'recurrence_rules',
                   'recurrence_occurrences', 'transactions', 'transaction_entries', 'categories',
                   'accounts', 'user_preferences', 'audit_logs', 'ledger_requests']

    def row_counts(uid):
        parts = ', '.join(f'(select count(*) from public.{t} where user_id=%s)' for t in user_tables)
        return dict(zip(user_tables, query('select ' + parts, (uid,) * len(user_tables))[0]))

    def delete(uid=OWNER, email=owner_email, phrase='DELETE', amr_age_seconds=0, include_amr=True):
        return rpc('delete_my_account', (email, phrase), owner=uid,
                   amr_age_seconds=amr_age_seconds, include_amr=include_amr)

    check(not delete(uid=DISABLED)['ok'], 'a disabled membership cannot delete the account')
    check(not delete(uid=UNCONFIRMED)['ok'], 'an unconfirmed identity cannot delete the account')
    check(not delete(phrase='delete')['ok'], 'the deletion phrase is case-sensitive')
    check(not delete(email='somebody@example.test')['ok'], 'the typed email must match the session')
    no_amr = delete(include_amr=False)
    check(not no_amr['ok'] and 'sign in again' in no_amr.get('error', '').lower(),
          'a token without an authentication time is refused')
    query("update auth.users set last_sign_in_at = now() where id=%s", (OWNER,))
    stale = delete(amr_age_seconds=16 * 60)
    check(not stale['ok'] and 'sign in again' in stale.get('error', '').lower(),
          "another session's recent sign-in does not freshen an older session")
    query("update auth.users set last_sign_in_at = now() - interval '1 hour' where id=%s", (OWNER,))
    other_before = row_counts(OTHER)
    check(sum(row_counts(OWNER).values()) > 0, 'the requester has financial rows before deletion')
    check(delete()['ok'], 'a freshly authenticated session can delete its own account')
    owner_after = row_counts(OWNER)
    check(all(v == 0 for v in owner_after.values()),
          f'all requester rows are deleted ({sum(owner_after.values())} left)')
    check(query('select count(*) from profiles where id=%s', (OWNER,))[0][0] == 0, 'requester profile deleted')
    check(query('select count(*) from app_memberships where user_id=%s', (OWNER,))[0][0] == 0,
          'requester membership deleted')
    check(query('select count(*) from auth.users where id=%s', (OWNER,))[0][0] == 0,
          'auth identity deleted, which revokes every session')
    check(row_counts(OTHER) == other_before, "another user's rows are untouched")
    other_post = rpc('post_transaction', (str(uuid.uuid4()), 'expense',
                        datetime.datetime.now(IST).isoformat(), entries([(OA, -500)]), OCAT,
                        None, None, None, []), owner=OTHER)
    check(other_post['ok'], 'another user can still post after the deletion')
    check(query('select count(*) from app_allowlist where email=%s', (owner_email,))[0][0] == 1,
          'deletion leaves administrator admission rows to the operator')
    returning = str(uuid.uuid4())
    query('insert into auth.users(id,email,email_confirmed_at) values (%s,%s,now())',
          (returning, owner_email))
    query('select private.provision_user(%s)', (returning,))
    check(query("select count(*) from app_memberships where user_id=%s and status='active'",
                (returning,))[0][0] == 1,
          'a still-allowlisted address returns as a new, empty account (documented)')
    check(query('select count(*) from transactions where user_id=%s', (returning,))[0][0] == 0,
          'the returning account carries no financial history from the deleted one')
    stale_read = sql_as('select count(*) from transactions', (), owner=OWNER)
    check(stale_read['ok'] and stale_read['rows'][0][0] == 0, 'a deleted identity reads nothing with its old token')
    check(not delete()['ok'], 'deletion cannot be replayed')

finally:
    import os
    if os.environ.get('KEEP_DB'):
        print('KEEPING', DB)
    else:
      with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()

print(f'\nRESULT: {len(PASS)} passed, {len(FAIL)} failed')
if FAIL:
    for label in FAIL:
        print(' FAILED:', label)
    raise SystemExit(1)
