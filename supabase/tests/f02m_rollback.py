"""F02-M rollback and forward-recovery verification (isolated local PostgreSQL).

Proves that the dependency-safe rollback in supabase/tests/f02m_rollback.sql
restores the pre-F02-M model without touching financial records, that users
admitted after F02-M lose access but keep their data, and that re-applying the
F02-M migration restores access for every existing profile.
"""
import json
import uuid
from pathlib import Path
import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f02m_rb_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
INVITED = str(uuid.uuid4())
PASS = []
MIGRATIONS = Path(__file__).resolve().parent.parent / 'migrations'
ROLLBACK = Path(__file__).resolve().parent / 'f02m_rollback.sql'
M006 = MIGRATIONS / '20261204143000_f02m_membership_authorization.sql'
F02M_FILES = [p for p in sorted(MIGRATIONS.glob('*.sql')) if 'f02m' in p.name]
F02S_FILES = [p for p in sorted(MIGRATIONS.glob('*.sql')) if 'f02s' in p.name]


def connect(database=DB):
    return psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname=database)


def query(q, args=()):
    with connect() as c:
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


def counts():
    return tuple(query("""
      select (select count(*) from profiles), (select count(*) from user_preferences),
             (select count(*) from categories), (select count(*) from accounts),
             (select count(*) from transactions), (select count(*) from transaction_entries),
             (select count(*) from ledger_requests), (select count(*) from audit_logs)
    """)[0])


def balances():
    return query('select account_id, balance_paise from account_balances order by account_id')


def onboardings():
    return query('select id, onboarding_completed_at from profiles order by id')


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
    # The pre-F02-M baseline is migrations 1-5 only: F02-S hardening presupposes
    # F02-M objects, so it belongs to forward recovery, not the "before" state.
    for p in sorted(MIGRATIONS.glob('*.sql')):
        if 'f02m' not in p.name and 'f02s' not in p.name:
            query(p.read_text())
    query("insert into app_allowlist(email) values ('owner-rb@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'owner-rb@example.test',now())", (OWNER,))
    acc = rpc('create_account', (str(uuid.uuid4()), 'Owner Bank', 'bank_savings', '2026-12-01',
                                 500000, None, None, None, None))['result']
    cat = query("select id from categories where user_id=%s and kind='expense' limit 1", (OWNER,))[0][0]
    acc2 = rpc('create_account', (str(uuid.uuid4()), 'Owner Cash', 'cash', '2026-12-01',
                                  10000, None, None, None, None))['result']
    check(rpc('post_transaction', (str(uuid.uuid4()), 'expense', '2026-12-02T12:00:00+05:30',
                                    json.dumps([{'account_id': acc, 'amount_paise': -20000}]),
                                    cat))['ok'], 'pre-F02-M owner ledger created')

    check(len(F02M_FILES) == 2, 'two F02-M migrations found (authorization + provisioning fix)')
    for p in F02M_FILES:
        query(p.read_text())
    check(query("select status, admitted_via from app_memberships where user_id=%s", (OWNER,))[0] ==
          ('active', 'migration'), 'owner backfilled as migration membership')

    # Admit a new user after F02-M through invite mode, with their own data.
    query("update app_config set registration_mode='invite'")
    query("insert into invites(email,expires_at) values ('invited-rb@example.test', now() + interval '1 day')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'invited-rb@example.test',now())",
          (INVITED,))
    check(query("select status, admitted_via from app_memberships where user_id=%s", (INVITED,))[0] ==
          ('active', 'invite'), 'post-F02-M user admitted via invite')
    iacc_res = rpc('create_account', (str(uuid.uuid4()), 'Invited Cash', 'cash', '2026-12-01',
                                      30000, None, None, None, None), uid=INVITED)
    check(iacc_res['ok'], 'post-F02-M invited user can create an account: ' + str(iacc_res.get('error')))
    iacc = iacc_res['result']
    icat = query("select id from categories where user_id=%s and kind='expense' limit 1", (INVITED,))[0][0]
    check(rpc('post_transaction', (str(uuid.uuid4()), 'expense', '2026-12-02T12:00:00+05:30',
                                    json.dumps([{'account_id': iacc, 'amount_paise': -5000}]),
                                    icat), uid=INVITED)['ok'], 'post-F02-M user ledger created')

    c0, b0, o0 = counts(), balances(), onboardings()

    query(ROLLBACK.read_text())
    check(query("select to_regclass('public.app_memberships'), to_regclass('public.app_config'), "
                "to_regclass('public.invites')")[0] == (None, None, None),
          'rollback drops F02-M tables')
    check(query("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace "
                "where n.nspname='public' and p.proname='access_state'")[0][0] == 0,
          'rollback drops the public access_state RPC')
    check(query("select count(*) from pg_trigger where tgname='on_auth_user_confirmed'")[0][0] == 0,
          'rollback removes the confirmation-transition trigger')
    check(counts() == c0, 'rollback preserves every financial and audit row count')
    check(balances() == b0, 'rollback preserves derived balances')
    check(onboardings() == o0, 'rollback preserves onboarding state')

    check(as_user('select count(*) from accounts', uid=OWNER)[0][0] == 2,
          'owner keeps access after rollback (allowlisted)')
    check(rpc('post_transaction', (str(uuid.uuid4()), 'expense', '2026-12-03T12:00:00+05:30',
                                    json.dumps([{'account_id': acc2, 'amount_paise': -700}]),
                                    cat))['ok'], 'owner can still post after rollback')
    check(as_user('select count(*) from accounts', uid=INVITED)[0][0] == 0,
          'post-F02-M user loses access after rollback but data is retained')
    check(query('select count(*) from accounts where user_id=%s', (INVITED,))[0][0] == 1,
          'post-F02-M user accounts still exist in the database')
    check(rpc('ensure_profile', uid=INVITED)['result'] is False,
          'post-F02-M user cannot re-provision after rollback')
    check(not rpc('access_state', uid=INVITED)['ok'], 'access_state RPC no longer exists after rollback')

    c1, b1 = counts(), balances()

    # Forward recovery: re-apply every F02-M migration, then F02-S hardening.
    check(len(F02S_FILES) == 1, 'one F02-S migration found')
    for p in F02M_FILES + F02S_FILES:
        query(p.read_text())
    check(query("select status, admitted_via from app_memberships where user_id=%s", (OWNER,))[0] ==
          ('active', 'migration') and
          query("select status, admitted_via from app_memberships where user_id=%s", (INVITED,))[0] ==
          ('active', 'migration'), 'forward recovery re-admits every existing profile')
    check(counts()[:7] == c1[:7] and balances() == b1 and onboardings() == o0,
          'forward recovery leaves financial records untouched')
    check(as_user('select count(*) from accounts', uid=INVITED)[0][0] == 1,
          'post-F02-M user regains access after forward recovery')
    check(query('select count(*) from invites')[0][0] == 0,
          'forward recovery starts with no invites (consumed invite history is not restored)')
    check(rpc('ensure_profile', uid=INVITED)['result'] is True, 'recovered user provisioning is idempotent')
    check(query("select count(*) from pg_trigger where tgname='on_auth_user_confirmed'")[0][0] == 1,
          'forward recovery restores the confirmation-transition trigger')

    # A user inserted with a present-but-unconfirmed email provisions only once
    # GoTrue confirms it (the confirmation-transition path), never at insert time.
    late = str(uuid.uuid4())
    query("insert into app_allowlist(email) values ('late-rb@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'late-rb@example.test',null)",
          (late,))
    check(query("select count(*) from profiles where id=%s", (late,))[0][0] == 0 and
          query("select count(*) from app_memberships where user_id=%s", (late,))[0][0] == 0,
          'unconfirmed insert does not provision during recovery')
    query("update auth.users set email_confirmed_at=now() where id=%s", (late,))
    check(query("select status, admitted_via from app_memberships where user_id=%s", (late,))[0] ==
          ('active', 'single_owner') and
          query("select count(*) from profiles where id=%s", (late,))[0][0] == 1,
          'confirmation transition provisions the allowlisted user after recovery')
    check(query("select count(*) from categories where user_id=%s", (late,))[0][0] == 20,
          'late-provisioned user received one category set, no duplicates')

    print(f'RESULT: {len(PASS)} checks passed; rollback + forward recovery on isolated local PostgreSQL')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
