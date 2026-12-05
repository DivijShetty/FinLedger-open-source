"""Isolated PostgreSQL F04 recurrence regression suite.
Runs every application migration verbatim against a disposable database.
Never connects to a remote DB. Requires PostgreSQL 17 on 127.0.0.1:55432.
"""
import concurrent.futures
import datetime
import json
import threading
import uuid
from pathlib import Path
import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f04_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
OTHER = str(uuid.uuid4())
PASS = []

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
            cur.execute("set local statement_timeout='10s'")
            cur.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': owner, 'role': 'authenticated'}),))
            cur.execute('set local role authenticated')
            if barrier: barrier.wait(timeout=10)
            cur.execute('select public.' + operation + '(' + ','.join(['%s'] * len(args)) + ')', args)
            result = cur.fetchone()[0]
        c.commit()
        return {'ok': True, 'result': result}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code': getattr(e, 'pgcode', None), 'error': str(e)}
    finally:
        c.close()

def as_user(q, args=(), owner=OWNER):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': owner, 'role': 'authenticated'}),))
            cur.execute('set local role authenticated')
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

def entries(amount, account):
    return json.dumps([{'account_id': account, 'amount_paise': amount}])

def parallel(ops):
    b = threading.Barrier(len(ops))
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(ops)) as pool:
        return list(pool.map(lambda op: rpc(*op, barrier=b), ops))

def make_rule(uid=OWNER, **kw):
    fields = {
        'type': 'expense', 'frequency': 'monthly', 'interval_count': 1, 'start_date': '2027-01-31',
        'end_date': None, 'anchor_day': None, 'local_time': '09:00', 'timezone': None,
        'amount_paise': 120000, 'is_variable': False, 'auto_post': False,
        'merchant': kw.pop('merchant', 'Rent'),
    }
    fields.update(kw)
    cols = list(fields)
    vals = [fields[c] for c in cols]
    q = 'insert into recurrence_rules(user_id,' + ','.join(cols) + ') values (%s,' + ','.join(['%s'] * len(cols)) + ') returning id'
    res = as_user(q, [uid, *vals], owner=uid)
    if not res['ok']:
        return res
    return {'ok': True, 'result': str(res['rows'][0][0])}

def occ(rule):
    return query('select id::text, local_date::text, due_at, status, postponed_to::text from recurrence_occurrences where rule_id=%s order by local_date', (rule,))

def txn_of(occurrence):
    return query('select t.id::text, t.source, t.time_precision, t.occurred_at, e.amount_paise from recurrence_occurrences o join transactions t on t.id=o.transaction_id join transaction_entries e on e.transaction_id=t.id where o.id=%s', (occurrence,))

def invariants(label):
    check(query("select count(*) from transactions t where not exists (select 1 from transaction_entries e where e.transaction_id=t.id)")[0][0] == 0, label + ' no partial headers')
    check(query("select count(*) from transactions t where t.type='transfer' and (select sum(amount_paise) from transaction_entries where transaction_id=t.id)<>0")[0][0] == 0, label + ' balanced transfers')
    check(query("select count(*) from recurrence_occurrences where status='posted' and (transaction_id is null or posted_at is null)")[0][0] == 0, label + ' posted occurrences carry a transaction')
    check(query("select bool_and(b.balance_paise=(select coalesce(sum(e.amount_paise),0) from transaction_entries e join transactions t on t.id=e.transaction_id where e.account_id=b.account_id and t.status='posted' and t.occurred_at <= now())) from account_balances b")[0][0], label + ' derived balances')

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
    check(True, 'entire application migration history replayed verbatim')

    query("insert into app_allowlist(email) values ('f04-local@example.test'),('f04-other@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'f04-local@example.test',now()),(%s,'f04-other@example.test',now())", (OWNER, OTHER))
    CAT = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (OWNER,))[0][0]
    INC = query("select id from categories where user_id=%s and kind='income' order by id limit 1", (OWNER,))[0][0]
    OTHER_CAT = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (OTHER,))[0][0]
    A = rpc('create_account', (str(uuid.uuid4()), 'Local bank', 'bank_savings', '2026-01-01', 1000000, None, None, None, None))['result']
    C = rpc('create_account', (str(uuid.uuid4()), 'Local cash', 'cash', '2026-01-01', 0, None, None, None, None))['result']
    check(bool(A), 'account setup')

    # Rule creation, defaults and anchor retention --------------------------------
    r = make_rule(account_id=A, category_id=CAT, start_date='2027-01-31', anchor_day=None)
    check(r['ok'], 'rule insert allowed for owner')
    rule = r['result']
    meta = query("select anchor_day, timezone, status from recurrence_rules where id=%s", (rule,))[0]
    check(meta[0] == 31 and meta[1] == 'Asia/Kolkata', 'anchor day and timezone default from owner preferences')

    before = query("select balance_paise from account_balances where account_id=%s", (A,))[0][0]
    check(rpc('recurrence_sync', ())['ok'], 'owner sync runs')
    dates = [o[1] for o in occ(rule)]
    check(dates[:3] == ['2027-01-31', '2027-02-28', '2027-03-31'], 'monthly anchor clamps Feb and returns to Mar 31')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date='2027-03-31'", (rule,))[0][0] == 1, 'single occurrence per calendar date')
    check(query("select balance_paise from account_balances where account_id=%s", (A,))[0][0] == before, 'scheduled items do not affect balances')
    check(query("select count(*) from recurring_upcoming where user_id=%s", (OWNER,))[0][0] == len(dates), 'upcoming view lists owner occurrences')
    check(query("select count(*) from recurring_upcoming where user_id=%s", (OTHER,))[0][0] == 0, 'upcoming view hides other users')

    # Future occurrences cannot be confirmed before they are due -------------------
    first = occ(rule)[0]
    due = query("select due_at from recurrence_occurrences where id=%s", (first[0],))[0][0]
    check(due.isoformat() == '2027-01-31T03:30:00+00:00', '09:00 IST occurs at 03:30 UTC')
    early = rpc('confirm_occurrence', (str(uuid.uuid4()), first[0]))
    check(not early['ok'] and 'not due yet' in early['error'], 'future occurrence cannot be confirmed normally')
    future_ts = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=1)).isoformat()
    early_future = rpc('confirm_occurrence', (str(uuid.uuid4()), first[0], None, future_ts))
    check(not early_future['ok'] and 'cannot be in the future' in early_future['error'], 'early record rejects a future actual time')
    check(query("select status from recurrence_occurrences where id=%s", (first[0],))[0][0] == 'upcoming', 'rejected confirmation leaves the occurrence pending')

    # Due occurrences confirm with idempotency and correct source -------------------
    r2 = make_rule(account_id=A, category_id=CAT, start_date='2026-09-15', merchant='Due rent')
    check(r2['ok'], 'due rule created')
    rpc('recurrence_sync', ())
    r2_first = occ(r2['result'])[0]
    bal2 = query("select balance_paise from account_balances where account_id=%s", (A,))[0][0]
    req = str(uuid.uuid4())
    conf = rpc('confirm_occurrence', (req, r2_first[0]))
    check(conf['ok'], 'due occurrence can be confirmed')
    row = txn_of(r2_first[0])
    check(len(row) == 1 and row[0][1] == 'recurring' and row[0][2] == 'date', 'recurring posting is labelled and date-precision')
    check(row[0][4] == -120000, 'expense sign and amount preserved')
    check(query("select balance_paise from account_balances where account_id=%s", (A,))[0][0] == bal2 - 120000, 'confirmed due expense affects balance')
    again = rpc('confirm_occurrence', (req, r2_first[0]))
    check(again['ok'] and again['result'] == conf['result'], 'retry with the same request returns the same transaction')
    other_req = rpc('confirm_occurrence', (str(uuid.uuid4()), r2_first[0]))
    check(other_req['ok'] and other_req['result'] == conf['result'], 'confirming an already posted occurrence is idempotent')
    check(query("select count(*) from transactions where id=%s", (conf['result'],))[0][0] == 1, 'no duplicate transaction')

    # Skip and postpone -------------------------------------------------------------
    second = occ(rule)[1]
    check(rpc('skip_occurrence', (second[0],))['ok'], 'upcoming occurrence can be skipped')
    check(query("select status from recurrence_occurrences where id=%s", (second[0],))[0][0] == 'skipped', 'skip is recorded')
    check(not rpc('confirm_occurrence', (str(uuid.uuid4()), second[0]))['ok'], 'skipped occurrence cannot be posted')
    third = occ(rule)[2]
    check(rpc('postpone_occurrence', (third[0], '2027-04-05'))['ok'], 'upcoming occurrence can be postponed')
    moved = query("select postponed_to::text, due_at from recurrence_occurrences where id=%s", (third[0],))[0]
    check(moved[0] == '2027-04-05' and moved[1].isoformat() == '2027-04-05T03:30:00+00:00', 'postponed due date uses rule time')
    check(rpc('recurrence_sync', ())['ok'], 'sync after postpone')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date='2027-03-31'", (rule,))[0][0] == 1, 'postponing keeps the original slot')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date='2027-04-30'", (rule,))[0][0] == 1, 'series continues on the anchor after a postponement')
    check(not rpc('postpone_occurrence', (third[0], '2027-03-30'))['ok'], 'postpone cannot move an item earlier')
    check(not rpc('confirm_occurrence', (str(uuid.uuid4()), third[0]))['ok'], 'postponed future occurrence waits for its new date')

    # Record now: actual time kept, scheduled slot preserved -------------------------
    early_at = query("select now() - interval '1 minute'")[0][0]
    bal_e = query("select balance_paise from account_balances where account_id=%s", (A,))[0][0]
    rec = rpc('confirm_occurrence', (str(uuid.uuid4()), first[0], None, early_at))
    check(rec['ok'], 'early recording is allowed with an actual timestamp')
    erow = txn_of(first[0])
    check(erow[0][2] == 'exact' and abs((erow[0][3] - early_at).total_seconds()) < 1, 'early record keeps the actual date and time')
    slot = query("select local_date::text, due_at from recurrence_occurrences where id=%s", (first[0],))[0]
    check(slot[0] == '2027-01-31' and slot[1].isoformat() == '2027-01-31T03:30:00+00:00', 'early record keeps the original scheduled occurrence')
    check(query("select balance_paise from account_balances where account_id=%s", (A,))[0][0] == bal_e - 120000, 'early-recorded expense affects the current balance')

    # Variable amounts ---------------------------------------------------------------
    rv = make_rule(account_id=A, category_id=CAT, start_date='2026-09-15', is_variable=True, amount_paise=None, merchant='Bill')
    check(rv['ok'], 'variable rule created')
    rpc('recurrence_sync', ())
    var_occ = occ(rv['result'])[0]
    check(not rpc('confirm_occurrence', (str(uuid.uuid4()), var_occ[0]))['ok'], 'variable occurrence requires an amount')
    vconf = rpc('confirm_occurrence', (str(uuid.uuid4()), var_occ[0], 45000))
    check(vconf['ok'] and txn_of(var_occ[0])[0][4] == -45000, 'variable occurrence posts the entered amount')

    # Rule edits never touch posted transactions -------------------------------------
    as_user("update recurrence_rules set amount_paise=999999 where id=%s", (rule,))
    check(txn_of(first[0])[0][4] == -120000, 'rule amount edit leaves posted transaction unchanged')

    # Auto-post catch-up and idempotency ---------------------------------------------
    ra = make_rule(account_id=A, category_id=CAT, start_date='2026-11-01', anchor_day=1,
                   amount_paise=50000, auto_post=True, merchant='Subscription')
    check(ra['ok'], 'auto-post rule created')
    check(rpc('recurrence_sync', ())['ok'], 'sync posts missed auto occurrences')
    due_now = query("select count(*) from recurrence_occurrences where rule_id=%s and due_at<=now()", (ra['result'],))[0][0]
    posted = query("select count(*) from recurrence_occurrences where rule_id=%s and status='posted'", (ra['result'],))[0][0]
    check(posted == due_now and posted >= 2, 'every missed auto occurrence is caught up once')
    check(rpc('recurrence_sync', ())['ok'], 'repeated sync runs')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and status='posted'", (ra['result'],))[0][0] == due_now, 'repeated sync does not duplicate postings')
    check(query("select count(*) from transactions t where t.source='recurring' and t.merchant='Subscription'")[0][0] == due_now, 'auto posting creates expected transactions once')

    # Archived accounts fail explicitly ----------------------------------------------
    E = rpc('create_account', (str(uuid.uuid4()), 'Old wallet', 'wallet', '2026-12-01', 0, None, None, None, None))['result']
    re_ = make_rule(account_id=E, category_id=CAT, start_date='2026-09-05', merchant='Gym')
    check(re_['ok'], 'rule on active account created')
    rpc('recurrence_sync', ())
    as_user("update accounts set archived_at=now() where id=%s", (E,))
    e_occ = occ(re_['result'])[0]
    ares = rpc('confirm_occurrence', (str(uuid.uuid4()), e_occ[0]))
    check(not ares['ok'] and 'archived' in ares['error'], 'archived account fails with an explicit message')
    check(query("select status from recurrence_occurrences where id=%s", (e_occ[0],))[0][0] == 'upcoming', 'failed occurrence stays visible')
    bad = make_rule(account_id=E, category_id=CAT, start_date='2027-01-11')
    check(not bad['ok'] and 'Restore this account' in bad['error'], 'rule on an archived account is rejected at creation')

    # Timezone and DST edge cases ------------------------------------------------------
    rn = make_rule(account_id=A, category_id=CAT, start_date='2027-01-15', timezone='America/New_York')
    check(rn['ok'], 'rule accepts a valid IANA timezone')
    rpc('recurrence_sync', ())
    ny_due = query("select due_at from recurrence_occurrences where rule_id=%s and local_date='2027-01-15'", (rn['result'],))[0][0]
    check(ny_due.isoformat() == '2027-01-15T14:00:00+00:00', 'New York winter 09:00 is 14:00 UTC')
    rd = make_rule(account_id=A, category_id=CAT, start_date='2027-03-14', local_time='02:30', timezone='America/New_York')
    check(rd['ok'], 'rule accepts a time inside the spring-forward gap')
    rpc('recurrence_sync', ())
    gap = query("select due_at from recurrence_occurrences where rule_id=%s and local_date='2027-03-14'", (rd['result'],))[0][0]
    check(gap.isoformat() == '2027-03-14T07:30:00+00:00', 'nonexistent local time shifts forward deterministically')
    bad_tz = make_rule(account_id=A, category_id=CAT, start_date='2027-01-16', timezone='Mars/Olympus')
    check(not bad_tz['ok'] and 'time zone' in bad_tz['error'], 'unknown timezone rejected')

    # Concurrent confirms yield one transaction ---------------------------------------
    rc = make_rule(account_id=A, category_id=CAT, start_date='2026-09-01', merchant='Concurrent')
    rpc('recurrence_sync', ())
    c_occ = occ(rc['result'])[0]
    ops = [('confirm_occurrence', (str(uuid.uuid4()), c_occ[0])), ('confirm_occurrence', (str(uuid.uuid4()), c_occ[0]))]
    rs = parallel(ops)
    check(all(x['ok'] for x in rs) and len(set(x['result'] for x in rs)) == 1, 'concurrent confirms return one transaction')
    check(query("select count(*) from transactions where merchant='Concurrent'")[0][0] == 1, 'concurrent confirms create one transaction')

    # Ownership isolation --------------------------------------------------------------
    check(not rpc('confirm_occurrence', (str(uuid.uuid4()), first[0]), owner=OTHER)['ok'], 'cross-user confirm rejected')
    check(not rpc('skip_occurrence', (second[0],), owner=OTHER)['ok'], 'cross-user skip rejected')
    check(not rpc('postpone_occurrence', (third[0], '2027-04-10'), owner=OTHER)['ok'], 'cross-user postpone rejected')
    check(not rpc('set_recurrence_status', (rule, 'paused'), owner=OTHER)['ok'], 'cross-user status change rejected')
    foreign_rule = make_rule(uid=OTHER, account_id=A, category_id=CAT, start_date='2027-01-20')
    check(not foreign_rule['ok'], 'rule cannot reference another user account')
    check(not as_user("insert into recurrence_occurrences(rule_id,user_id,local_date,due_at) select id,user_id,'2027-01-01',now() from recurrence_rules where id=%s", (rule,))['ok'], 'clients cannot insert occurrences directly')
    check(as_user("select count(*) from recurrence_occurrences", owner=OTHER)['rows'][0][0] == 0, 'other user sees no occurrences')

    # Lifecycle ------------------------------------------------------------------------
    check(rpc('set_recurrence_status', (rc['result'], 'paused'))['ok'], 'rule pauses')
    check(query("select status from recurrence_rules where id=%s", (rc['result'],))[0][0] == 'paused', 'paused state stored')
    check(rpc('set_recurrence_status', (rc['result'], 'active'))['ok'], 'rule resumes')
    check(rpc('set_recurrence_status', (rc['result'], 'ended'))['ok'], 'rule ends')
    check(query("select status from recurrence_rules where id=%s", (rc['result'],))[0][0] == 'ended', 'ended state stored')
    check(not rpc('set_recurrence_status', (rc['result'], 'active'))['ok'], 'ended rule cannot resume')
    check(not rpc('set_recurrence_status', (rc['result'], 'paused'), owner=OTHER)['ok'], 'other user cannot pause')

    # F04-B: pausing stops generation and automatic posting --------------------------
    ist_today = query("select (now() at time zone 'Asia/Kolkata')::date")[0][0]
    expected_next = ist_today if ist_today.day == 1 else (ist_today + datetime.timedelta(days=32)).replace(day=1)
    pa = make_rule(account_id=A, category_id=CAT, start_date='2026-10-01', anchor_day=1,
                   amount_paise=70000, auto_post=True, merchant='Paused sub')
    check(pa['ok'], 'auto rule created for the pause test')
    check(rpc('set_recurrence_status', (pa['result'], 'paused'))['ok'], 'auto rule pauses before any generation')
    check(rpc('recurrence_sync', ())['ok'], 'sync runs while a rule is paused')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s", (pa['result'],))[0][0] == 0, 'paused rule generates no occurrences')
    check(query("select count(*) from transactions where merchant='Paused sub'")[0][0] == 0, 'paused rule posts nothing automatically')
    check(rpc('set_recurrence_status', (pa['result'], 'active'))['ok'], 'auto rule resumes')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date < %s", (pa['result'], ist_today))[0][0] == 0, 'resume never backfills the paused interval')
    check(query("select min(local_date)::text from recurrence_occurrences where rule_id=%s and local_date >= %s", (pa['result'], ist_today))[0][0] == expected_next.isoformat(), 'resume starts at the next anchor occurrence')
    check(rpc('recurrence_sync', ())['ok'], 'sync after resume')
    check(query("select count(*) from transactions where merchant='Paused sub'")[0][0] == 0, 'resume does not post anything it did not generate')

    # F04-B: multi-period pause keeps pre-pause overdue items and the anchor ----------
    pr = make_rule(account_id=A, category_id=CAT, start_date='2026-08-01', anchor_day=1, merchant='Paused rent')
    check(pr['ok'], 'rule created for the multi-period pause test')
    rpc('recurrence_sync', ())
    check(rpc('set_recurrence_status', (pr['result'], 'paused'))['ok'], 'rule pauses mid-series')
    as_user("update recurrence_rules set paused_at='2026-09-15T00:00:00+05:30' where id=%s", (pr['result'],))
    check(rpc('set_recurrence_status', (pr['result'], 'active'))['ok'], 'rule resumes after a multi-period pause')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date >= '2026-09-15' and local_date < %s", (pr['result'], ist_today))[0][0] == 0, 'paused-interval occurrences are not backfilled on resume')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date in ('2026-08-01','2026-09-01')", (pr['result'],))[0][0] == 2, 'pre-pause overdue items stay available')
    check(query("select min(local_date)::text from recurrence_occurrences where rule_id=%s and local_date >= %s", (pr['result'], ist_today))[0][0] == expected_next.isoformat(), 'resume preserves the original calendar anchor')
    over = query("select id::text from recurrence_occurrences where rule_id=%s and local_date='2026-08-01'", (pr['result'],))[0][0]
    check(rpc('confirm_occurrence', (str(uuid.uuid4()), over))['ok'], 'pre-pause overdue item can still be resolved manually')

    # F04-B: rule created from an existing transaction (composer path) ---------------
    def post_manual(merchant, amount, at, ttype='expense', category=CAT, account=A):
        res = rpc('post_transaction', (str(uuid.uuid4()), ttype, at, entries(amount, account), category, merchant))
        return res

    res_t = post_manual('Composer rent', -30000, '2026-11-20T05:30:00+00:00')
    check(res_t['ok'], 'manual expense posted for rule creation')
    txn_id = res_t['result']
    bal_l = query("select balance_paise from account_balances where account_id=%s", (A,))[0][0]
    link_req = str(uuid.uuid4())
    lr = rpc('create_recurring_rule_from_transaction', (link_req, txn_id, 'monthly'))
    check(lr['ok'], 'rule created from an existing transaction')
    linked_rule = lr['result']
    meta2 = query("select start_date::text, local_time::text, amount_paise, anchor_day, request_id::text from recurrence_rules where id=%s", (linked_rule,))[0]
    check(meta2[0] == '2026-11-20' and meta2[1] == '11:00:00' and meta2[2] == 30000 and meta2[3] == 20, 'linked rule keeps the original date, time and amount')
    check(query("select status, transaction_id::text, local_date::text from recurrence_occurrences where rule_id=%s and local_date='2026-11-20'", (linked_rule,))[0] == ('posted', str(txn_id), '2026-11-20'), 'the original transaction becomes the posted first occurrence')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and status='posted'", (linked_rule,))[0][0] == 1, 'exactly one initial occurrence is linked')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and local_date='2026-12-20' and status='upcoming'", (linked_rule,))[0][0] == 1, 'future occurrences are generated normally')
    check(query("select balance_paise from account_balances where account_id=%s", (A,))[0][0] == bal_l, 'linking a rule does not move balances again')
    check(rpc('recurrence_sync', ())['ok'], 'sync after linking a rule')
    check(query("select count(*) from transactions where merchant='Composer rent'")[0][0] == 1, 'scheduler never records the linked transaction twice')
    check(query("select count(*) from recurrence_occurrences where transaction_id=%s", (txn_id,))[0][0] == 1, 'transaction is linked to exactly one occurrence')
    same = rpc('create_recurring_rule_from_transaction', (link_req, txn_id, 'monthly'))
    check(same['ok'] and same['result'] == linked_rule, 'same request ID returns the same rule')
    same2 = rpc('create_recurring_rule_from_transaction', (str(uuid.uuid4()), txn_id, 'monthly'))
    check(same2['ok'] and same2['result'] == linked_rule, 'same transaction returns the same rule')
    check(query("select count(*) from recurrence_rules where user_id=%s and start_date='2026-11-20'", (OWNER,))[0][0] == 1, 'idempotent linking leaves one rule')

    # F04-B: auto-post rule from an existing transaction catches up without doubling --
    res_a = post_manual('Composer gym', -20000, '2026-09-20T05:30:00+00:00')
    check(res_a['ok'], 'manual expense posted for auto rule creation')
    txn_a = res_a['result']
    ar = rpc('create_recurring_rule_from_transaction', (str(uuid.uuid4()), txn_a, 'monthly', 1, None, True))
    check(ar['ok'], 'auto-post rule created from an existing transaction')
    check(rpc('recurrence_sync', ())['ok'], 'auto catch-up runs after linking')
    check(query("select count(*) from transactions where merchant='Composer gym'")[0][0] == 3, 'catch-up posts later cycles without duplicating the original')
    check(query("select count(*) from transactions where merchant='Composer gym' and occurred_at >= '2026-09-20T05:30:00+00:00' and occurred_at < '2026-09-21T00:00:00+00:00'")[0][0] == 1, 'start date keeps exactly one transaction')
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and status='posted'", (ar['result'],))[0][0] == 3, 'start and due cycles are posted once each')
    check(query("select transaction_id::text from recurrence_occurrences where rule_id=%s and local_date='2026-09-20'", (ar['result'],))[0][0] == str(txn_a), 'start occurrence stays linked to the original transaction')

    # F04-B: failed rule creation preserves the transaction --------------------------
    tr = rpc('post_transaction', (str(uuid.uuid4()), 'transfer', '2026-11-21T05:30:00+00:00',
             json.dumps([{'account_id': A, 'amount_paise': -5000}, {'account_id': C, 'amount_paise': 5000}])))
    check(tr['ok'], 'transfer posted for the failure test')
    fr = rpc('create_recurring_rule_from_transaction', (str(uuid.uuid4()), tr['result'], 'monthly'))
    check(not fr['ok'] and 'income and expenses' in fr['error'], 'transfers cannot repeat')
    check(query("select count(*) from transactions where id=%s", (tr['result'],))[0][0] == 1, 'failed rule creation preserves the transaction')
    vr = rpc('post_transaction', (str(uuid.uuid4()), 'expense', '2026-11-22T05:30:00+00:00', entries(-1000, C), CAT, 'Voided item'))
    check(vr['ok'], 'expense posted for the voided test')
    check(rpc('void_transaction', (str(uuid.uuid4()), vr['result']))['ok'], 'expense voided')
    vrr = rpc('create_recurring_rule_from_transaction', (str(uuid.uuid4()), vr['result'], 'monthly'))
    check(not vrr['ok'] and 'posted transaction' in vrr['error'], 'voided transactions cannot repeat')

    # F04-B: linked-rule RPC isolation and concurrency -------------------------------
    anon_priv = query("select has_function_privilege('anon','private.create_recurring_rule_from_transaction(uuid,uuid,public.recurrence_frequency,int,date,boolean)','execute')")[0][0]
    check(not anon_priv, 'anonymous role cannot execute the private rule helper')
    direct = as_user("select private.create_recurring_rule_from_transaction(%s,%s,'monthly')", (str(uuid.uuid4()), txn_id), owner=OTHER)
    check(not direct['ok'] and ('not found' in direct['error'] or 'permission denied' in direct['error']), 'direct helper call still enforces ownership')
    xu = rpc('create_recurring_rule_from_transaction', (str(uuid.uuid4()), txn_id, 'monthly'), owner=OTHER)
    check(not xu['ok'] and 'not found' in xu['error'], 'other user cannot repeat someone else transaction')
    res_p = post_manual('Parallel rule', -15000, '2026-11-23T05:30:00+00:00')
    check(res_p['ok'], 'manual expense posted for concurrent rule creation')
    prs = parallel([('create_recurring_rule_from_transaction', (str(uuid.uuid4()), res_p['result'], 'monthly')),
                    ('create_recurring_rule_from_transaction', (str(uuid.uuid4()), res_p['result'], 'monthly'))])
    check(all(x['ok'] for x in prs) and len(set(str(x['result']) for x in prs)) == 1, 'concurrent rule creation returns one rule')
    check(query("select count(*) from recurrence_rules where user_id=%s and start_date='2026-11-23'", (OWNER,))[0][0] == 1, 'concurrent creation leaves one rule')
    check(query("select count(*) from recurrence_occurrences where transaction_id=%s", (res_p['result'],))[0][0] == 1, 'concurrent creation links the transaction once')

    # F04-B: concurrent scheduler runs do not double-post ----------------------------
    cs = make_rule(account_id=A, category_id=CAT, start_date='2026-11-10', anchor_day=10,
                   amount_paise=11000, auto_post=True, merchant='Concurrent sync')
    check(cs['ok'], 'auto rule created for concurrent sync')
    runs = parallel([('recurrence_sync', ()), ('recurrence_sync', ())])
    check(all(x['ok'] for x in runs), 'concurrent scheduler runs both succeed')
    due_c = query("select count(*) from recurrence_occurrences where rule_id=%s and due_at<=now()", (cs['result'],))[0][0]
    check(due_c == 1 and query("select count(*) from transactions where merchant='Concurrent sync'")[0][0] == due_c, 'concurrent sync posts each due cycle once')

    # F04-B: future-dated manual entries stay out of current balances -----------------
    bal_f = query("select balance_paise from account_balances where account_id=%s", (C,))[0][0]
    ftr = rpc('post_transaction', (str(uuid.uuid4()), 'income', '2027-03-01T05:30:00+00:00', entries(900000, C), INC, 'Future bonus'))
    check(ftr['ok'], 'future-dated manual entry can be recorded')
    check(query("select balance_paise from account_balances where account_id=%s", (C,))[0][0] == bal_f, 'future-dated entry is excluded from the current balance')
    check(query("select count(*) from transactions where merchant='Future bonus'")[0][0] == 1, 'future-dated entry is stored for its own date')

    # Schedule edits regenerate future occurrences --------------------------------------
    re2 = make_rule(account_id=A, category_id=CAT, start_date='2027-06-01', merchant='Reschedule')
    rpc('recurrence_sync', ())
    check(query("select count(*) from recurrence_occurrences where rule_id=%s", (re2['result'],))[0][0] > 0, 'rule has generated occurrences')
    as_user("update recurrence_rules set local_time='10:00' where id=%s", (re2['result'],))
    check(query("select count(*) from recurrence_occurrences where rule_id=%s and status='upcoming'", (re2['result'],))[0][0] == 0, 'schedule change clears future occurrences')
    rpc('recurrence_sync', ())
    nt = query("select due_at from recurrence_occurrences where rule_id=%s and local_date='2027-06-01'", (re2['result'],))
    check(len(nt) == 1 and nt[0][0].isoformat() == '2027-06-01T04:30:00+00:00', 'regenerated occurrences use the new time')

    # Upcoming/due accounting ------------------------------------------------------------
    check(query("select count(*) from recurrence_occurrences o join recurrence_rules r on r.id=o.rule_id where o.user_id=%s and o.due_at < now() and o.status='upcoming' and r.auto_post", (OWNER,))[0][0] == 0, 'auto-post rules leave no overdue unposted items')

    invariants('final')
    print(f'RESULT: {len(PASS)} checks passed; isolated local PostgreSQL, not operational Supabase')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
