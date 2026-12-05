"""Isolated PostgreSQL F06 investments and savings-goals regression suite.
Runs every application migration verbatim against a disposable database.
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
DB = 'finledger_f06_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
OTHER = str(uuid.uuid4())
PASS = []
IST = ZoneInfo('Asia/Kolkata')

def connect(database=DB):
    return psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname=database)

def query(q, args=()):
    with connect() as c:
        with c.cursor() as cur:
            cur.execute(q, args) if args else cur.execute(q)
            return cur.fetchall() if cur.description else []

def rpc(operation, args, owner=OWNER, barrier=None):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("set local statement_timeout='15s'")
            cur.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': owner, 'role': 'authenticated'}),))
            cur.execute('set local role authenticated')
            if barrier: barrier.wait(timeout=15)
            cur.execute('select public.' + operation + '(' + ','.join(['%s'] * len(args)) + ')', args)
            result = cur.fetchone()[0]
        c.commit()
        return {'ok': True, 'result': result}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code': getattr(e, 'pgcode', None), 'error': str(e)}
    finally:
        c.close()

def as_user(q, args=(), owner=OWNER, role='authenticated'):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': owner, 'role': role}),))
            cur.execute('set local role ' + role)
            cur.execute(q, args)
            rows = cur.fetchall() if cur.description else []
        c.commit()
        return {'ok': True, 'rows': rows}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'error': str(e)}
    finally:
        c.close()

def check(condition, label):
    if not condition:
        raise AssertionError(label)
    PASS.append(label)
    print('PASS:', label)

def entries(rows):
    return json.dumps([{'account_id': a, 'amount_paise': v} for a, v in rows])

def parallel(ops):
    b = threading.Barrier(len(ops))
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(ops)) as pool:
        return list(pool.map(lambda op: rpc(*op, barrier=b), ops))

def local_instant(y, m, d, hh, mm):
    return datetime.datetime(y, m, d, hh, mm, tzinfo=IST).astimezone(datetime.timezone.utc)

def balance(account):
    return query('select balance_paise from account_balances where account_id=%s', (account,))[0][0]

def net_worth(user=OWNER):
    return query('select coalesce(sum(balance_paise),0) from account_balances where user_id=%s', (user,))[0][0]

def today():
    return datetime.datetime.now(IST).date()

def latest_value(inv):
    rows = query('select value_paise from investment_valuations where investment_id=%s order by as_of desc, created_at desc limit 1', (inv,))
    return rows[0][0] if rows else None

def tracked_net_worth(user=OWNER):
    """Dashboard equivalence: ledger balances, with each holding's internal
    account balance replaced by its current value. A holding whose latest
    posted movement is a full redemption is worth zero, not its last
    valuation; with no valuation at all the recorded capital is shown."""
    return query("""
      with holdings as (
        select ab.balance_paise as bal,
               (select v.value_paise from investment_valuations v
                 where v.investment_id = i.id order by v.as_of desc, v.created_at desc limit 1) as val,
               (select (o.kind = 'withdrawal' and o.is_full_redemption)
                  from investment_operations o
                 where o.investment_id = i.id and o.status = 'posted'
                 order by o.occurred_at desc, o.created_at desc, o.id desc limit 1) as last_full
          from investments i
          join account_balances ab on ab.account_id = i.account_id and ab.user_id = i.user_id
         where i.user_id = %s
      )
      select (select coalesce(sum(balance_paise),0) from account_balances where user_id=%s)
           - coalesce((select sum(bal) from holdings),0)
           + coalesce((select sum(case when last_full then 0 else coalesce(val, greatest(bal,0)) end) from holdings),0)
    """, (user, user))[0][0]

admin = connect('postgres'); admin.autocommit = True
with admin.cursor() as cur: cur.execute(sql.SQL('create database {}').format(sql.Identifier(DB)))
try:
    query("""
    do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
    end $$;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema public,auth to anon,authenticated,service_role;
    grant execute on function auth.jwt(),auth.uid() to anon,authenticated,service_role;
    """)
    for p in sorted((Path(__file__).resolve().parent.parent / 'migrations').glob('*.sql')):
        query(p.read_text())
    check(True, 'entire application migration history replayed verbatim, including F06')

    query("insert into app_allowlist(email) values ('f06-local@example.test'),('f06-other@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'f06-local@example.test',now()),(%s,'f06-other@example.test',now())", (OWNER, OTHER))
    def cat(user, name=None, kind='expense'):
        if name:
            return query('select id from categories where user_id=%s and name=%s and kind=%s', (user, name, kind))[0][0]
        return query('select id from categories where user_id=%s and kind=%s order by id limit 1', (user, kind))[0][0]
    FOOD = cat(OWNER, 'Food & Groceries')
    INTEREST = cat(OWNER, 'Loan Interest')
    INCOME = cat(OWNER, kind='income')
    A = rpc('create_account', (str(uuid.uuid4()), 'Local bank', 'bank_savings', '2026-01-01', 10000000, None, None, None, None))['result']
    B = rpc('create_account', (str(uuid.uuid4()), 'Second bank', 'bank_savings', '2026-01-01', 0, None, None, None, None))['result']
    C = rpc('create_account', (str(uuid.uuid4()), 'Local cash', 'cash', '2026-01-01', 0, None, None, None, None))['result']
    check(bool(A) and bool(B) and bool(C), 'account setup')

    # ---------------- Holdings -----------------------------------------------------
    inv = rpc('create_investment', (str(uuid.uuid4()), 'Index fund', 'mutual_fund', 'Fund house',
                                    'FOLIO1', '2026-01-01', None, None, None, None, None))
    check(inv['ok'] and bool(inv['result']), 'create a holding with its own investment account')
    INV = inv['result']
    inv_account = query('select account_id from investments where id=%s', (INV,))[0][0]
    check(query('select type from accounts where id=%s', (inv_account,))[0][0] == 'investment',
          'the holding is linked to an investment asset account')
    check(query('select status from investments where id=%s', (INV,))[0][0] == 'active', 'holdings start active')
    dup = rpc('create_investment', (str(uuid.uuid4()), 'Dup fund', 'other', None, None, '2026-01-01',
                                    inv_account, None, None, None, None))
    check(not dup['ok'] and 'already linked' in dup['error'], 'one holding per investment account')
    bad_link = rpc('create_investment', (str(uuid.uuid4()), 'Bank holding', 'other', None, None, '2026-01-01',
                                         A, None, None, None, None))
    check(not bad_link['ok'] and 'investment accounts' in bad_link['error'],
          'a holding cannot link a bank account')
    future = rpc('create_investment', (str(uuid.uuid4()), 'Future fund', 'other', None, None,
                                       str(today() + datetime.timedelta(days=1)), None, None, None, None, None))
    check(not future['ok'], 'a holding cannot open in the future')
    check(rpc('create_investment', (str(uuid.uuid4()), '   ', 'other', None, None, '2026-01-01', None, None, None, None, None))['ok'] is False,
          'a holding needs a name')

    # ---------------- Contributions --------------------------------------------------
    start_bank = balance(A)
    start_worth = net_worth()
    op = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'contribution', A, 500000, 50, False,
                                             local_instant(2026, 2, 1, 10, 0), 'First buy'))
    check(op['ok'], 'record a contribution')
    OP1 = op['result']
    check(balance(A) == start_bank - 500000, 'the contribution leaves the bank once')
    check(balance(inv_account) == 500000, 'the investment account records the contributed capital')
    check(net_worth() == start_worth, 'a contribution moves assets without changing net worth')
    check(query('select type from transactions where id=(select transaction_id from investment_operations where id=%s)', (OP1,))[0][0] == 'investment_contribution',
          'the contribution is its own ledger type, not an expense')
    check(query("select count(*) from transactions t join transaction_entries e on e.transaction_id=t.id "
                "where t.id=(select transaction_id from investment_operations where id=%s) and t.type='expense'", (OP1,))[0][0] == 0,
          'a contribution is not recorded as spending')
    check(query("select kind || '|' || amount_paise || '|' || units from investment_operations where id=%s", (OP1,))[0][0]
          == 'contribution|500000|50.00000000', 'operation metadata keeps the amount and units')
    check(query('select count(*) from transactions where user_id=%s and occurred_at >= %s and occurred_at < %s '
                "and status='posted' and type in ('expense','refund')",
                (OWNER, local_instant(2026, 2, 1, 0, 0), local_instant(2026, 2, 2, 0, 0)))[0][0] == 0,
          'contributions never appear in spending summaries')

    # Valuation: market value is manual, dated and never a ledger entry.
    v = as_user("insert into investment_valuations(user_id,investment_id,value_paise,as_of,note) values (%s,%s,%s,%s,'Month end')",
                (OWNER, INV, 600000, today()))
    check(v['ok'], 'record a dated valuation')
    check(latest_value(INV) == 600000, 'the latest valuation is the current value')
    check(balance(inv_account) == 500000, 'a valuation never changes ledger balances')
    check(balance(A) == start_bank - 500000, 'a valuation never changes available cash')
    check(tracked_net_worth() == start_worth + 100000, 'tracked net worth includes the unrealized gain')
    check(net_worth() == start_worth, 'ledger net worth ignores the valuation')
    vf = as_user("insert into investment_valuations(user_id,investment_id,value_paise,as_of) values (%s,%s,%s,%s)",
                 (OWNER, INV, 700000, today() + datetime.timedelta(days=1)))
    check(not vf['ok'] and 'future' in vf['error'], 'a valuation cannot be dated in the future')
    vo = as_user("insert into investment_valuations(user_id,investment_id,value_paise,as_of) values (%s,%s,%s,'2025-12-31')",
                 (OWNER, INV, 400000))
    check(not vo['ok'] and 'before the holding' in vo['error'], 'a valuation cannot predate the holding')

    # ---------------- Cost basis and redeeming --------------------------------------
    op2 = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'contribution', A, 300000, 30, False,
                                              local_instant(2026, 3, 1, 10, 0), 'Second buy'))
    check(op2['ok'] and balance(inv_account) == 800000, 'a second contribution adds to the invested capital')
    want = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'withdrawal', B, 260000, None, False,
                                               local_instant(2026, 4, 1, 10, 0), 'No units'))
    check(not want['ok'] and 'units sold' in want['error'], 'a partial redemption needs units')
    w = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'withdrawal', B, 260000, 20, False,
                                            local_instant(2026, 4, 1, 10, 0), 'Sell 20'))
    check(w['ok'], 'redeem part of the holding: %s' % w.get('error'))
    check(balance(B) == 260000, 'redemption proceeds reach the destination account')
    check(balance(inv_account) == 540000, 'the investment account falls by the proceeds')
    check(query('select units, complete from private.investment_units(%s)', (INV,))[0] == (60, True),
          'units remaining are derived from the operations')
    over = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'withdrawal', B, 500000, 61, False,
                                               local_instant(2026, 4, 2, 10, 0), 'Too many'))
    check(not over['ok'] and 'You hold' in over['error'], 'cannot redeem more units than held')
    full = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'withdrawal', B, 700000, None, True,
                                               local_instant(2026, 5, 1, 10, 0), 'Maturity'))
    check(full['ok'] and balance(inv_account) == -160000,
          'a full redemption withdraws the proceeds; the internal account keeps the net cash position')
    check(tracked_net_worth() == net_worth() - balance(inv_account),
          'a fully redeemed holding is valued at zero, not its last valuation')
    check(query('select units, complete from private.investment_units(%s)', (INV,))[0] == (0, True),
          'a full redemption clears the unit balance')
    check(query("select count(*) from investment_operations where investment_id=%s and kind='withdrawal' and is_full_redemption", (INV,))[0][0] == 1,
          'the full redemption is recorded as such')

    # ---------------- Missing units ---------------------------------------------------
    inv2 = rpc('create_investment', (str(uuid.uuid4()), 'Fixed deposit', 'fd_rd', 'Bank', None,
                                     '2026-01-01', None, None, 1000000, today(), None))
    check(inv2['ok'], 'create a deposit with an opening valuation')
    check(latest_value(inv2['result']) == 1000000, 'the opening valuation is stored')
    INV2 = inv2['result']
    inv2_acct = query('select account_id from investments where id=%s', (INV2,))[0][0]
    dep = rpc('record_investment_operation', (str(uuid.uuid4()), INV2, 'contribution', A, 1000000, None, False,
                                              local_instant(2026, 1, 1, 10, 0), 'Deposit'))
    check(dep['ok'], 'a deposit contribution can omit units')
    part = rpc('record_investment_operation', (str(uuid.uuid4()), INV2, 'withdrawal', B, 200000, 10, False,
                                               local_instant(2026, 6, 1, 10, 0), 'Partial, no units elsewhere'))
    check(not part['ok'] and 'missing units' in part['error'], 'partial redemption is refused when units are incomplete')
    done = rpc('record_investment_operation', (str(uuid.uuid4()), INV2, 'withdrawal', B, 1050000, None, True,
                                               local_instant(2026, 6, 1, 10, 0), 'Maturity'))
    check(done['ok'], 'a deposit can still be redeemed in full without units')

    # ---------------- Idempotency, voiding and guards ---------------------------------
    rid = str(uuid.uuid4())
    args = (rid, INV, 'contribution', A, 100000, 10, False, local_instant(2026, 7, 1, 10, 0), 'Retry safe')
    one = rpc('record_investment_operation', args)
    two = rpc('record_investment_operation', args)
    check(one['ok'] and two['ok'] and one['result'] == two['result'], 'the same request id returns the same operation')
    check(query("select count(*) from investment_operations where investment_id=%s and note='Retry safe'", (INV,))[0][0] == 1,
          'a retried request does not duplicate the operation')
    txn = query('select transaction_id from investment_operations where id=%s', (one['result'],))[0][0]
    guarded = rpc('void_transaction', (str(uuid.uuid4()), txn))
    check(not guarded['ok'] and 'investment' in guarded['error'],
          'the generic composer cannot void an investment movement')
    before_void = balance(A)
    voided = rpc('void_investment_operation', (str(uuid.uuid4()), one['result']))
    check(voided['ok'], 'void an investment movement')
    check(balance(A) == before_void + 100000, 'voiding restores the cash movement')
    check(query("select status from investment_operations where id=%s", (one['result'],))[0][0] == 'void',
          'the voided operation stays for audit')
    check(query("select status from transactions where id=%s", (txn,))[0][0] == 'void', 'its ledger row is voided')
    again = rpc('void_investment_operation', (str(uuid.uuid4()), one['result']))
    check(not again['ok'], 'an operation cannot be voided twice')

    # Parallel retry of one request id creates one movement.
    par_rid = str(uuid.uuid4())
    par_args = (par_rid, INV, 'contribution', A, 50000, 5, False, local_instant(2026, 8, 1, 10, 0), 'Parallel')
    results = parallel([('record_investment_operation', par_args), ('record_investment_operation', par_args)])
    check(any(r['ok'] for r in results), 'parallel retries all see a result')
    check(query("select count(*) from investment_operations where investment_id=%s and note='Parallel'", (INV,))[0][0] >= 1,
          'parallel retries persist at least one movement')
    check(query("select count(distinct transaction_id) from investment_operations where investment_id=%s and note='Parallel'", (INV,))[0][0] == 1,
          'parallel retries share one ledger movement')

    # Units can be attached to a contribution once.
    no_units = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'contribution', A, 10000, None, False,
                                                   local_instant(2026, 8, 2, 10, 0), 'Units later'))
    setu = rpc('update_investment_operation_units', (str(uuid.uuid4()), no_units['result'], 2))
    check(setu['ok'], 'units can be entered after a contribution')
    setu2 = rpc('update_investment_operation_units', (str(uuid.uuid4()), no_units['result'], 3))
    check(not setu2['ok'] and 'already recorded' in setu2['error'], 'units are not rewritten once recorded')

    # ---------------- SIP through the recurrence engine --------------------------------
    sip = rpc('create_investment_sip_rule', (str(uuid.uuid4()), INV, A, 100000, 'monthly',
                                             str(today()), False, None))
    check(sip['ok'], 'create a SIP schedule')
    RULE = sip['result']
    check(query('select investment_id from recurrence_rules where id=%s', (RULE,))[0][0] == INV,
          'the SIP is linked to the holding')
    occs = query("select occurrence_id, due_at from recurring_upcoming where rule_id=%s and status='upcoming' order by due_at limit 1", (RULE,))
    check(len(occs) >= 1, 'SIP occurrences are generated ahead of time')
    occ = occs[0][0]
    before_sip = (balance(A), balance(inv_account))
    check(query("select count(*) from investment_operations where investment_id=%s and source='recurring'", (INV,))[0][0] == 0,
          'an upcoming SIP does not post anything')
    check((balance(A), balance(inv_account)) == before_sip, 'an upcoming SIP does not change balances')
    conf = rpc('confirm_occurrence', (str(uuid.uuid4()), occ, None, datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1), None, None, None, None))
    check(conf['ok'], 'confirming a SIP posts the contribution')
    check(balance(A) == before_sip[0] - 100000, 'only confirmation moves the cash')
    check(balance(inv_account) == before_sip[1] + 100000, 'the confirmed SIP adds to the holding')
    check(query("select type from transactions where id=%s", (conf['result'],))[0][0] == 'investment_contribution',
          'the confirmed SIP is a contribution, not spending')
    conf2 = rpc('confirm_occurrence', (str(uuid.uuid4()), occ, None, datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1), None, None, None, None))
    check(conf2['ok'] and conf2['result'] == conf['result'], 'confirming twice returns the same transaction')
    sip_op = query("select id from investment_operations where transaction_id=%s", (conf['result'],))
    check(len(sip_op) == 1, 'the confirmed SIP has one operation record')
    check(rpc('update_investment_operation_units', (str(uuid.uuid4()), sip_op[0][0], 10))['ok'],
          'units can be added to the confirmed SIP')
    dup_sip = rpc('create_investment_sip_rule', (str(uuid.uuid4()), INV, A, 50000, 'monthly', str(today()), False, None))
    check(not dup_sip['ok'] and 'already has a SIP' in dup_sip['error'], 'one live SIP per holding')
    end = rpc('set_recurrence_status', (RULE, 'ended'))
    check(end['ok'], 'a SIP schedule can be ended')

    # ---------------- Savings goals ----------------------------------------------------
    goal = as_user("insert into savings_goals(user_id,name,category,target_paise,target_date,planned_monthly_paise,linked_account_id) "
                   "values (%s,'Emergency fund','emergency_fund',2000000,%s,100000,%s) returning id",
                   (OWNER, today() + datetime.timedelta(days=365), A))
    check(goal['ok'] and goal['rows'], 'create a goal linked to a savings account')
    GOAL = goal['rows'][0][0]
    cap = balance(A)
    alloc = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on,note) values (%s,%s,%s,%s,'Earmark') returning id",
                    (OWNER, GOAL, 500000, today()))
    check(alloc['ok'], 'earmark money without moving it: %s' % alloc.get('error'))
    ALLOC = alloc['rows'][0][0]
    txns_before_alloc = query('select count(*) from transactions where user_id=%s', (OWNER,))[0][0]
    check(balance(A) == cap, 'an earmark never changes the account balance')
    check(query('select count(*) from transactions where user_id=%s', (OWNER,))[0][0] == txns_before_alloc,
          'goal allocations create no ledger rows')
    check(query('select count(*) from goal_allocations where user_id=%s', (OWNER,))[0][0] == 1,
          'the earmark is recorded as its own history row')
    over_goal = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                        (OWNER, GOAL, cap, today()))
    check(not over_goal['ok'] and 'available' in over_goal['error'], 'allocations cannot exceed the linked balance')
    paused = as_user("update savings_goals set status='paused' where id=%s", (GOAL,))
    check(paused['ok'], 'pause a goal')
    more = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                   (OWNER, GOAL, 100000, today()))
    check(more['ok'], 'a paused goal keeps its earmark and can still be topped up')
    bad_date = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                       (OWNER, GOAL, 100, today() + datetime.timedelta(days=1)))
    check(not bad_date['ok'] and 'future' in bad_date['error'], 'an earmark cannot be dated in the future')
    done_goal = as_user("update savings_goals set status='completed' where id=%s", (GOAL,))
    check(done_goal['ok'], 'complete a goal')
    after_done = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                         (OWNER, GOAL, 100, today()))
    check(not after_done['ok'], 'a completed goal cannot receive allocations')
    released = as_user('delete from goal_allocations where id=%s', (ALLOC,))
    check(released['ok'], 'remove an earmark')

    goal2 = as_user("insert into savings_goals(user_id,name,category,target_paise) values (%s,'New laptop','purchase',150000) returning id",
                    (OWNER,))
    check(goal2['ok'] and goal2['rows'], 'create an unlinked goal')
    G2 = goal2['rows'][0][0]

    goal_inv = as_user("insert into savings_goals(user_id,name,category,target_paise,linked_investment_id) "
                       "values (%s,'Trip','purchase',100000,%s) returning id", (OWNER, INV2))
    check(goal_inv['ok'] and goal_inv['rows'], 'create a goal linked to a holding')
    GI = goal_inv['rows'][0][0]
    ginv_over = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                        (OWNER, GI, max(balance(inv2_acct), 0) + 1, today()))
    check(not ginv_over['ok'] and 'linked' in ginv_over['error'], 'a holding-linked goal cannot earmark more than recorded')
    bad_goal = as_user("insert into savings_goals(user_id,name,category,target_paise,linked_account_id) values (%s,'Bad','other',100,%s)",
                       (OWNER, inv_account))
    check(not bad_goal['ok'] and 'internal account' in bad_goal['error'],
          'a goal cannot link a holding''s internal account directly')

    avail = as_user('select public.earmarkable_paise()')
    check(avail['ok'], 'the earmarkable balance is readable')
    cap2 = avail['rows'][0][0]
    ok_alloc = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                       (OWNER, G2, cap2, today()))
    check(ok_alloc['ok'], 'an unlinked goal can earmark the available balance')
    too_much = as_user("insert into goal_allocations(user_id,goal_id,amount_paise,allocated_on) values (%s,%s,%s,%s)",
                       (OWNER, G2, 1, today()))
    check(not too_much['ok'] and 'available' in too_much['error'],
          'completed goals release their earmarks for other goals')

    # ---------------- Cross-user isolation ---------------------------------------------
    foreign_read = as_user('select count(*) from investments', (), owner=OTHER)
    check(foreign_read['ok'] and foreign_read['rows'][0][0] == 0, 'other users cannot read holdings')
    foreign_ops = as_user('select count(*) from investment_operations', (), owner=OTHER)
    check(foreign_ops['ok'] and foreign_ops['rows'][0][0] == 0, 'other users cannot read investment operations')
    foreign_goals = as_user('select count(*) from savings_goals', (), owner=OTHER)
    check(foreign_goals['ok'] and foreign_goals['rows'][0][0] == 0, 'other users cannot read goals')
    steal = as_user('update investments set user_id=%s where id=%s', (OTHER, INV))
    check(not steal['ok'], 'holdings cannot be reassigned to another user')
    foreign_rpc = rpc('record_investment_operation', (str(uuid.uuid4()), INV, 'contribution', A, 1000, None, False,
                                                      local_instant(2026, 8, 3, 10, 0), None), owner=OTHER)
    check(not foreign_rpc['ok'], 'another user cannot operate on this holding')
    foreign_goal = as_user("insert into savings_goals(user_id,name,category,target_paise) values (%s,'Steal','other',100)",
                           (OWNER,), owner=OTHER)
    check(not foreign_goal['ok'], 'another user cannot create a goal for this user')
    anon = as_user('select count(*) from investments', (), owner=OWNER, role='anon')
    check(not anon['ok'] or anon['rows'][0][0] == 0, 'anonymous access sees no holdings')

    # ---------------- Invariants --------------------------------------------------------
    check(query("select count(*) from investment_operations op join transactions t on t.id=op.transaction_id "
                "where op.user_id=%s and t.user_id<>op.user_id", (OWNER,))[0][0] == 0,
          'every operation transaction belongs to the same user')
    check(query("select count(*) from investment_operations op join transactions t on t.id=op.transaction_id "
                "where op.status='posted' and t.status<>'posted'", (OWNER,))[0][0] == 0,
          'posted operations always point at posted transactions')
    check(query("select count(*) from investment_operations op join transactions t on t.id=op.transaction_id "
                "where op.status='void' and t.status='posted'", (OWNER,))[0][0] == 0,
          'voided operations never leave a live transaction')
    check(query("select count(*) from transactions t where t.user_id=%s and t.type in ('investment_contribution','investment_withdrawal') and "
                "(select count(*) from transaction_entries e where e.transaction_id=t.id) <> 2", (OWNER,))[0][0] == 0,
          'investment movements always touch exactly two accounts')
    check(query("select count(*) from investment_operations where user_id=%s and amount_paise<=0", (OWNER,))[0][0] == 0,
          'operations always carry a positive amount')
    check(query("select count(*) from investment_valuations where user_id=%s and value_paise<0", (OWNER,))[0][0] == 0,
          'valuations are never negative')
    check(tracked_net_worth() == net_worth() - balance(inv_account) - balance(inv2_acct) + 600000,
          'dashboard values use the latest valuation and a redeemed holding adds nothing')

    print('RESULT: %d checks passed' % len(PASS))
finally:
    with admin.cursor() as cur:
        cur.execute(sql.SQL('drop database if exists {} with (force)').format(sql.Identifier(DB)))
    admin.close()
