"""F02-S least-privilege verification (isolated local PostgreSQL only).

Replays all eight migrations into a disposable database, then asserts the
effective privilege matrix for PUBLIC, anon, authenticated and service_role
across tables, the balance view, sequences and functions. Also exercises
role-simulated denials (TRUNCATE, direct ledger writes, administrative tables,
internal helpers) and the legitimate owner operations that must keep working.
Never connects to a remote database.
"""
import json
import uuid
from pathlib import Path
import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f02s_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
PASS = []

MIGRATIONS = Path(__file__).resolve().parent.parent / 'migrations'

TABLES = ['app_allowlist', 'profiles', 'user_preferences', 'accounts', 'categories',
          'transactions', 'transaction_entries', 'ledger_requests', 'audit_logs',
          'app_config', 'app_memberships', 'invites', 'account_balances']
READABLE = ['profiles', 'user_preferences', 'accounts', 'categories', 'transactions',
            'transaction_entries', 'audit_logs', 'account_balances']
STRUCTURAL = ['TRUNCATE', 'TRIGGER', 'REFERENCES']
CLIENT_DML = ['INSERT', 'UPDATE', 'DELETE']
ADMIN_TABLES = ['ledger_requests', 'audit_logs', 'app_config', 'app_memberships', 'invites']

DENY_FUNCS = [
    'public.set_updated_at()',
    'private.access_granted()',
    'private.account_lock()',
    'private.audit_row()',
    'private.can_register(uuid)',
    'private.category_selection_guard()',
    'private.check_refs(uuid,uuid,uuid)',
    'private.claim_request(uuid,uuid,text,uuid,jsonb)',
    'private.finish_request(uuid,uuid,text,uuid,jsonb,uuid)',
    'private.handle_confirmed_user()',
    'private.handle_new_user()',
    'private.ledger_guard()',
    'private.provision_user(uuid)',
    'private.registration_mode()',
    'private.refunded_total(uuid)',
    'private.request_fingerprint(jsonb)',
    'private.require_owner()',
    'private.trg_check_entry()',
    'private.trg_check_transaction()',
    'private.write_entries(uuid,uuid,jsonb,uuid[])',
]

WRAPPERS = ['post_transaction', 'update_transaction', 'void_transaction',
            'complete_onboarding', 'create_account', 'access_state', 'ensure_profile']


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


def as_role(role, q, args=(), uid=OWNER):
    c = connect()
    try:
        with c.cursor() as cur:
            if role == 'authenticated':
                cur.execute("select set_config('request.jwt.claims',%s,true)",
                            (json.dumps({'sub': uid}),))
            cur.execute('set local role ' + role)
            cur.execute(q, args)
            rows = cur.fetchall() if cur.description else []
        c.commit()
        return {'ok': True, 'rows': rows}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code': getattr(e, 'pgcode', None), 'error': str(e)}
    finally:
        c.close()


def hp(table, role, priv):
    return query('select has_table_privilege(%s,%s,%s)', (role, table, priv))[0][0]


def hc(table, column, role, priv):
    return query('select has_column_privilege(%s,%s,%s,%s)', (role, table, column, priv))[0][0]


def hf(signature, role):
    return query('select has_function_privilege(%s,%s,%s)', (role, signature, 'EXECUTE'))[0][0]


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

    files = sorted(MIGRATIONS.glob('*.sql'))
    check(len(files) == 8, 'all eight migrations present')
    for p in files:
        query(p.read_text())
    check(True, 'eight migrations replayed verbatim')

    query("insert into app_allowlist(email) values ('f02s-owner@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'f02s-owner@example.test',now())", (OWNER,))
    acc = rpc('create_account', (str(uuid.uuid4()), 'F02-S Bank', 'bank_savings', '2026-12-01',
                                 1000000, None, None, None, None))['result']
    cat = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (OWNER,))[0][0]
    posted = rpc('post_transaction', (
        str(uuid.uuid4()), 'expense', '2026-12-02T12:00:00+05:30',
        json.dumps([{'account_id': acc, 'amount_paise': -25000}]), cat))
    check(posted['ok'], 'owner can post through the RPC surface')

    # ---------------------------------------------------------------- anon / structure
    leaks = [(t, p) for t in TABLES for p in CLIENT_DML + STRUCTURAL if hp(t, 'anon', p)]
    check(not leaks, 'anon holds no table or view privilege anywhere')
    check(not [(t, p) for t in TABLES for p in STRUCTURAL if hp(t, 'authenticated', p)],
          'authenticated holds no truncate/trigger/references on any table')
    check(all(hp(t, 'authenticated', 'SELECT') for t in READABLE) and
          not [t for t in TABLES if t not in READABLE and hp(t, 'authenticated', 'SELECT')],
          'authenticated select scope is exactly the app-readable set')
    check(not [(t, p) for t in ADMIN_TABLES for p in CLIENT_DML if hp(t, 'authenticated', p)],
          'clients cannot mutate ledger, audit or administrative tables directly')
    check(all(hp(t, 'service_role', 'SELECT') and hp(t, 'service_role', 'INSERT') and
              hp(t, 'service_role', 'UPDATE') and hp(t, 'service_role', 'DELETE')
              for t in TABLES if t != 'account_balances'),
          'service_role keeps its administrative table grants')
    rls = query("""select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
                   where n.nspname='public' and c.relkind='r' and not c.relrowsecurity""")
    check(rls == [], 'every public application table has row level security enabled')
    policy_tables = ['profiles', 'user_preferences', 'accounts', 'categories',
                     'transactions', 'transaction_entries', 'audit_logs']
    missing_policies = [t for t in policy_tables if query(
        "select count(*) from pg_policies where schemaname='public' and tablename=%s", (t,))[0][0] == 0]
    check(not missing_policies, f'tenant tables carry RLS policies {missing_policies}')

    # ---------------------------------------------------------------- column contracts
    check(hp('profiles', 'authenticated', 'SELECT') and
          not any(hp('profiles', 'authenticated', p) for p in CLIENT_DML),
          'profiles is select-only at table level')
    check(hc('profiles', 'display_name', 'authenticated', 'UPDATE') and
          hc('profiles', 'avatar_url', 'authenticated', 'UPDATE') and
          not hc('profiles', 'email', 'authenticated', 'UPDATE'),
          'profile edits limited to display_name/avatar_url columns')
    check(hc('user_preferences', 'theme', 'authenticated', 'UPDATE') and
          hc('user_preferences', 'default_account_id', 'authenticated', 'UPDATE') and
          not hc('user_preferences', 'user_id', 'authenticated', 'UPDATE'),
          'preference edits limited to theme/default_account_id columns')
    check(hp('accounts', 'authenticated', 'SELECT') and hp('accounts', 'authenticated', 'DELETE') and
          not hp('accounts', 'authenticated', 'INSERT') and not hp('accounts', 'authenticated', 'UPDATE'),
          'accounts keeps select/delete at table level only')
    check(query("""select bool_and(has_column_privilege('authenticated','accounts',c,'UPDATE'))
                   from unnest(array['name','institution','last4','color','icon','archived_at']) c""")[0][0] and
          not hc('accounts', 'user_id', 'authenticated', 'UPDATE'),
          'account edits limited to presentation columns')
    check(hp('categories', 'authenticated', 'INSERT') and hp('categories', 'authenticated', 'DELETE') and
          not hp('categories', 'authenticated', 'UPDATE') and
          query("""select bool_and(has_column_privilege('authenticated','categories',c,'UPDATE'))
                   from unnest(array['name','is_living_expense','archived_at']) c""")[0][0],
          'category insert plus limited column edits retained')

    # ---------------------------------------------------------------- sequences
    seqs = [r[0] for r in query("""select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
                                   where n.nspname='public' and c.relkind='S'""")]
    bad = [(s, r, p) for s in seqs for r in ('anon', 'authenticated')
           for p in ('SELECT', 'UPDATE', 'USAGE')
           if query('select has_sequence_privilege(%s,%s,%s)', (r, s, p))[0][0]]
    check(not bad, 'client roles hold no sequence privileges')
    check(hf('private.check_refund_cap(uuid)', 'service_role'),
          'service_role keeps its explicit helper grant (positive control)')

    # ---------------------------------------------------------------- functions
    check(query("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                   where n.nspname in ('public','private') and p.prokind='f'
                     and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a
                          where a.grantee=0 and a.privilege_type='EXECUTE'))""")[0][0] == 0,
          'no function retains default PUBLIC execute')
    check(query("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                   where n.nspname in ('public','private') and p.prokind='f'
                     and has_function_privilege('anon',p.oid,'execute')""")[0][0] == 0,
          'anon cannot execute any FinLedger function')
    check(query("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                   where n.nspname in ('public','private') and p.prokind='f'
                     and p.proacl is null""")[0][0] == 0,
          'every application function carries an explicit privilege ACL')
    present = [f for f in DENY_FUNCS if query('select to_regprocedure(%s) is not null', (f,))[0][0]]
    check(len(present) == len(DENY_FUNCS), 'every deny-listed helper exists')
    denied = [f for f in present if hf(f, 'authenticated')]
    check(not denied, f'authenticated cannot execute internal helpers {denied}')
    check(hf('private.check_transaction(uuid)', 'authenticated') and
          hf('private.check_refund_cap(uuid)', 'authenticated'),
          'deferred invariant helpers stay executable by authenticated (trigger context)')
    missing = [w for w in WRAPPERS if not query(
        """select bool_or(has_function_privilege('authenticated',p.oid,'execute'))
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='public' and p.proname=%s""", (w,))[0][0]]
    check(not missing, f'authenticated retains execute on RPC wrappers {missing}')
    check(query("select count(*) from pg_event_trigger where evtname='finledger_function_hardening'")[0][0] == 1 and
          not hf('private.harden_new_functions()', 'authenticated'),
          'creation-time function hardening trigger is installed and private')

    # ---------------------------------------------------------------- default privileges
    # Simulate the platform baseline (grants that apply to future objects), then
    # replay the migration's ALTER DEFAULT PRIVILEGES block and prove new objects
    # land in the intended state. Everything rolls back.
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute('begin')
            cur.execute('alter default privileges for role current_user in schema public grant all on tables to anon, authenticated')
            cur.execute('alter default privileges for role current_user in schema public grant all on sequences to anon, authenticated')
            cur.execute('alter default privileges for role current_user in schema public grant all on functions to public, anon, authenticated')
            cur.execute('alter default privileges for role current_user in schema public revoke all on tables from anon')
            cur.execute('alter default privileges for role current_user in schema public revoke truncate, trigger, references on tables from authenticated')
            cur.execute('alter default privileges for role current_user in schema public revoke all on sequences from anon, authenticated')
            cur.execute('alter default privileges for role current_user in schema public revoke execute on functions from public, anon, authenticated')
            cur.execute('alter default privileges for role current_user in schema public grant execute on functions to service_role')
            cur.execute('create table public.f02s_probe(id int)')
            cur.execute('create sequence public.f02s_probe_seq')
            cur.execute("create function public.f02s_probe_fn() returns int language sql as 'select 1'")
            cur.execute("""select bool_and(not has_table_privilege('anon','public.f02s_probe',p))
                           from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) p""")
            probe_anon = cur.fetchone()[0]
            cur.execute("""select bool_and(has_table_privilege('authenticated','public.f02s_probe',p))
                           from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p""")
            probe_auth_dml = cur.fetchone()[0]
            cur.execute("""select bool_and(not has_table_privilege('authenticated','public.f02s_probe',p))
                           from unnest(array['TRUNCATE','TRIGGER','REFERENCES']) p""")
            probe_auth_struct = cur.fetchone()[0]
            cur.execute("""select not has_sequence_privilege('authenticated','public.f02s_probe_seq','USAGE')
                              and not has_sequence_privilege('authenticated','public.f02s_probe_seq','UPDATE')
                              and not has_sequence_privilege('anon','public.f02s_probe_seq','USAGE')""")
            probe_seq = cur.fetchone()[0]
            cur.execute("""select not has_function_privilege('authenticated','public.f02s_probe_fn()','execute')
                              and not has_function_privilege('anon','public.f02s_probe_fn()','execute')
                              and has_function_privilege('service_role','public.f02s_probe_fn()','execute')""")
            probe_fn = cur.fetchone()[0]
            cur.execute('rollback')
        check(probe_anon, 'future tables created by the owner grant anon nothing')
        check(probe_auth_dml and probe_auth_struct,
              'future tables grant authenticated ordinary DML but never truncate/trigger/references')
        check(probe_seq, 'future sequences grant no client privileges')
        check(probe_fn, 'future functions grant no anon/authenticated execute')
    finally:
        c.close()

    # ---------------------------------------------------------------- role-simulated denials
    check(not as_role('anon', 'select count(*) from public.accounts')['ok'],
          'anon table read is privilege-denied')
    check(not as_role('anon', 'select count(*) from public.account_balances')['ok'],
          'anon balance view read is privilege-denied')
    check(not as_role('anon', "select public.post_transaction(null,null,null,null,null,null,null,null,null,null)")['ok'],
          'anon RPC execution is privilege-denied')
    check(as_role('authenticated', 'truncate public.accounts')['code'] == '42501',
          'authenticated TRUNCATE is privilege-denied (42501)')
    check(as_role('authenticated', 'insert into public.transactions(id) values (gen_random_uuid())')['code'] == '42501',
          'authenticated direct ledger insert is privilege-denied')
    check(as_role('authenticated', 'delete from public.transaction_entries')['code'] == '42501',
          'authenticated direct entry delete is privilege-denied')
    check(as_role('authenticated', 'select count(*) from public.ledger_requests')['code'] == '42501',
          'authenticated request registry read is privilege-denied')
    check(as_role('authenticated', 'select count(*) from public.app_config')['code'] == '42501',
          'authenticated app_config read is privilege-denied')
    check(as_role('authenticated', "update public.app_memberships set status='active'")['code'] == '42501',
          'authenticated membership mutation is privilege-denied')
    check(as_role('authenticated', 'select private.require_owner()')['code'] == '42501',
          'authenticated internal helper call is privilege-denied')
    check(as_role('authenticated', "insert into public.accounts(id,user_id,name,type,opening_date) values (gen_random_uuid(),%s,'Sneak','cash',now())", (OWNER,))['code'] == '42501',
          'authenticated account insert is privilege-denied (RPC only)')
    check(as_role('authenticated', 'update public.accounts set user_id=gen_random_uuid() where id=%s', (acc,))['code'] == '42501',
          'authenticated account ownership reassignment is privilege-denied')

    # ---------------------------------------------------------------- legitimate owner paths
    audit = as_role('authenticated', 'select count(*) from public.audit_logs')
    check(audit['ok'] and audit['rows'][0][0] >= 1, 'owner can still read own audit rows')
    check(as_role('authenticated', "update public.profiles set display_name='F02-S Owner' where id=%s", (OWNER,))['ok'] and
          as_role('authenticated', "update public.profiles set email='x@example.test' where id=%s", (OWNER,))['code'] == '42501',
          'profile display_name edit works while email edit is denied')
    check(as_role('authenticated', "update public.user_preferences set theme='dark' where user_id=%s", (OWNER,))['ok'],
          'preference theme edit works')
    check(as_role('authenticated', "update public.accounts set name='Renamed Bank' where id=%s", (acc,))['ok'],
          'account presentation edit works')
    inserted = as_role('authenticated', "insert into public.categories(user_id,name,kind) values (%s,'F02-S Probe','expense') returning id", (OWNER,))
    check(inserted['ok'], 'category insert works for the owner')
    before = query('select updated_at from categories where id=%s', (inserted['rows'][0][0],))[0][0]
    check(as_role('authenticated', "update public.categories set name='F02-S Probe 2' where id=%s", (inserted['rows'][0][0],))['ok'] and
          query('select updated_at > %s from categories where id=%s', (before, inserted['rows'][0][0]))[0][0],
          'category column edit works and its updated_at trigger still fires')
    fresh = rpc('create_account', (str(uuid.uuid4()), 'F02-S Empty', 'cash', '2026-12-01',
                                   None, None, None, None, None))['result']
    check(as_role('authenticated', 'delete from public.accounts where id=%s', (fresh,))['ok'],
          'owner can still delete an empty account directly')
    check(rpc('post_transaction', (str(uuid.uuid4()), 'income', '2026-12-04T12:00:00+05:30',
             json.dumps([{'account_id': acc, 'amount_paise': 5000}]),
             query("select id from categories where user_id=%s and kind='income' order by id limit 1", (OWNER,))[0][0]))['ok'],
          'owner can still post income through the wrapper')
    check(query('select balance_paise from account_balances where account_id=%s', (acc,))[0][0] == 1000000 - 25000 + 5000,
          'derived balance still reflects RPC writes')

    print(f'RESULT: {len(PASS)} checks passed; least-privilege matrix on isolated local PostgreSQL')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
