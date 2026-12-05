"""F02-M owner-migration verification (isolated local PostgreSQL only).

Replays the five original migrations, seeds a synthetic single-owner workspace,
then applies the F02-M membership migration and proves that the existing owner
keeps full access with no duplicated records, while new uninvited users stay
closed out. Never connects to a remote database.
"""
import json
import uuid
from pathlib import Path
import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f02m_own_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
STRANGER = str(uuid.uuid4())
PASS = []

MIGRATIONS = Path(__file__).resolve().parent.parent / 'migrations'


def connect(database=DB):
    return psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname=database)


def query(q, args=(), database=DB):
    with connect(database) as c:
        with c.cursor() as cur:
            cur.execute(q, args) if args else cur.execute(q)
            return cur.fetchall() if cur.description else []


def rpc(operation, args=(), uid=OWNER):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("select set_config('request.jwt.claims',%s,true)",
                        (json.dumps({'sub': uid, 'role': 'authenticated'}),))
            cur.execute('set local role authenticated')
            cur.execute('select public.' + operation + '(' + ','.join(['%s'] * len(args)) + ')', args)
            result = cur.fetchone()[0]
        c.commit()
        return {'ok': True, 'result': result}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code': getattr(e, 'pgcode', None), 'error': str(e)}
    finally:
        c.close()


def as_user(q, args=(), uid=OWNER):
    with connect() as c:
        with c.cursor() as cur:
            cur.execute("select set_config('request.jwt.claims',%s,true)",
                        (json.dumps({'sub': uid}),))
            cur.execute('set local role authenticated')
            cur.execute(q, args)
            return cur.fetchall() if cur.description else []


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    PASS.append(label)
    print('PASS:', label)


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
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema public,auth to anon,authenticated,service_role;
    grant execute on function auth.jwt(),auth.uid() to anon,authenticated,service_role;
    """)

    original = [
        p for p in sorted(MIGRATIONS.glob('*.sql'))
        if 'f02m' not in p.name and 'f02s' not in p.name
    ]
    check(len(original) == 5, 'exactly the five original migrations present')
    for p in original:
        query(p.read_text())
    check(True, 'five original migrations replayed verbatim')

    upgrades = [p for p in sorted(MIGRATIONS.glob('*.sql')) if p not in original]

    query("insert into app_allowlist(email) values ('owner-synthetic@example.test')")
    query("""
    insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
    values (%s,'owner-synthetic@example.test',now(),'{"full_name":"Synthetic Owner"}'::jsonb)
    """, (OWNER,))
    check(query('select count(*) from profiles where id=%s', (OWNER,))[0][0] == 1,
          'pre-migration trigger provisioned the synthetic owner')

    onboard = rpc('complete_onboarding', ('Synthetic Owner', json.dumps([{
        'name': 'Owner Bank', 'type': 'bank_savings', 'institution': 'Local Bank',
        'opening_date': '2026-12-01', 'opening_balance_paise': 1234567,
    }])))
    check(onboard['ok'], 'pre-migration onboarding completed')
    cat = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (OWNER,))[0][0]
    acc = query("select id from accounts where user_id=%s", (OWNER,))[0][0]
    posted = rpc('post_transaction', (
        str(uuid.uuid4()), 'expense', '2026-12-02T12:00:00+05:30',
        json.dumps([{'account_id': acc, 'amount_paise': -25000}]), cat))
    check(posted['ok'], 'pre-migration expense posted')

    snapshot_sql = """
    select (select count(*) from profiles), (select count(*) from user_preferences),
           (select count(*) from categories), (select count(*) from accounts),
           (select count(*) from transactions), (select count(*) from transaction_entries),
           (select onboarding_completed_at from profiles where id=%s),
           (select balance_paise from account_balances where account_id=%s)
    """
    before = query(snapshot_sql, (OWNER, acc))[0]
    before_balances = query('select account_id, balance_paise from account_balances order by account_id')

    for p in upgrades:
        query(p.read_text())
    check(True, 'F02-M, F02-M-A and F02-S migrations applied onto the seeded owner workspace')

    m = query('select status, admitted_via, disabled_at from app_memberships where user_id=%s', (OWNER,))
    check(len(m) == 1 and m[0][0] == 'active' and m[0][1] == 'migration' and m[0][2] is None,
          'owner received exactly one active migration membership')

    after = query(snapshot_sql, (OWNER, acc))[0]
    check(after[:6] == before[:6], 'no profiles, preferences, categories, accounts, transactions or entries duplicated')
    check(after[6] == before[6] and after[6] is not None, 'onboarding completion timestamp unchanged')
    check(after[7] == before[7] == 1234567 - 25000, 'derived account balance unchanged')
    check(query('select account_id, balance_paise from account_balances order by account_id') == before_balances,
          'balance view identical before and after migration')
    check(query('select registration_mode from app_config')[0][0] == 'single_owner',
          'installation stays in single_owner mode')
    check(query('select count(*) from invites')[0][0] == 0, 'migration creates no invitations')

    access = as_user('select account_id, balance_paise from account_balances', uid=OWNER)
    check(len(access) == 1 and access[0][1] == 1234567 - 25000,
          'owner still sees own derived balance under real RLS role')
    check(rpc('access_state')['result'] == 'active', 'owner access_state is active')
    check(rpc('ensure_profile')['result'] is True, 'owner provisioning stays idempotent')

    newacc = rpc('create_account', (str(uuid.uuid4()), 'Owner Wallet', 'wallet', '2026-12-03',
                                    None, None, None, None, None))
    check(newacc['ok'], 'owner can still create accounts after migration')
    newcat = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (OWNER,))[0][0]
    newpost = rpc('post_transaction', (
        str(uuid.uuid4()), 'expense', '2026-12-03T12:00:00+05:30',
        json.dumps([{'account_id': acc, 'amount_paise': -1000}]), newcat))
    check(newpost['ok'], 'owner can still post ledger transactions after migration')

    query("""
    insert into auth.users(id,email,email_confirmed_at) values (%s,'stranger@example.test',now())
    """, (STRANGER,))
    check(query('select count(*) from profiles where id=%s', (STRANGER,))[0][0] == 0,
          'uninvited confirmed user gets no profile')
    check(query('select count(*) from app_memberships where user_id=%s', (STRANGER,))[0][0] == 0,
          'uninvited confirmed user gets no membership')
    check(rpc('ensure_profile', uid=STRANGER)['result'] is False, 'ensure_profile refuses the stranger')
    check(rpc('access_state', uid=STRANGER)['result'] == 'registration_closed',
          'stranger access_state reports registration_closed')
    check(as_user('''
    select (select count(*) from accounts) + (select count(*) from account_balances)
    ''', uid=STRANGER)[0][0] == 0, 'stranger sees no owner data under real RLS role')

    print(f'RESULT: {len(PASS)} checks passed; owner-migration replay on isolated local PostgreSQL')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
