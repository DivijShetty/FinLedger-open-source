"""F08-B catalog audit: replay every migration as a NON-superuser owner.

The F02-S creation-hardening event trigger only exists on a superuser owner.
Hosted Supabase runs migrations as `postgres`, which is not superuser, so it
relies on explicit revokes/grants plus ALTER DEFAULT PRIVILEGES. This script
emulates that: it seeds the broad platform default ACLs Supabase installs,
replays the migrations verbatim as an ordinary owner role, and audits the
resulting catalog.

Usage:
  python f08b_privileges.py            # hosted-like (non-superuser owner)
  python f08b_privileges.py --super    # local superuser owner (event trigger on)

Never connects to a remote DB.
"""
import sys
import uuid
from pathlib import Path

import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
MODE = 'hosted' if '--super' not in sys.argv else 'super'
NAME = 'finledger_f08b_priv_' + uuid.uuid4().hex
OWNER_ROLE = 'f08b_' + uuid.uuid4().hex[:10]
LOGIN = 'lovable' if MODE == 'super' else OWNER_ROLE

AUDIT = []


def connect(database):
    return psycopg2.connect(host=HOST, port=PORT, user=LOGIN, dbname=database)


def q(database, statement, args=()):
    with connect(database) as c:
        with c.cursor() as cur:
            cur.execute(statement, args) if args else cur.execute(statement)
            return cur.fetchall() if cur.description else []


def flag(level, area, detail):
    AUDIT.append((level, area, detail))


admin = psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname='postgres')
admin.autocommit = True
try:
    with admin.cursor() as cur:
        cur.execute("""
        do $$ begin
          if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
          if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
          if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
        end $$;
        """)
        if MODE == 'hosted':
            cur.execute(sql.SQL("""do $$ begin
              if not exists(select 1 from pg_roles where rolname=%s) then
                execute 'create role ' || quote_ident(%s) || ' login nosuperuser nocreatedb nocreaterole noinherit';
              end if; end $$;""").format(sql.Literal(OWNER_ROLE)), (OWNER_ROLE, OWNER_ROLE))
        cur.execute(sql.SQL('create database {} owner {}').format(
            sql.Identifier(NAME), sql.Identifier(LOGIN)))

    if MODE == 'hosted':
        # Supabase seeds broad defaults for the migration role; F02-S is supposed
        # to narrow them. Reproduce that starting point before the replay.
        q(NAME, """
        alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
        alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
        alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
        alter default privileges in schema public grant execute on functions to public;
        """)

    q(NAME, """
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as
      $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;
    """)

    for path in sorted((Path(__file__).resolve().parent.parent / 'migrations').glob('*.sql')):
        q(NAME, path.read_text())

    print(f'MODE={MODE} owner_role={"superuser" if MODE == "super" else OWNER_ROLE} db={NAME}')

    # -- 1. RLS absence on client-readable tables ---------------------------------
    for rel, in q(NAME, """
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity
        order by 1"""):
        grantees = [r for r, in q(NAME, """
            select r from unnest(array['anon','authenticated','public']) r
            where has_table_privilege(r, %s, 'select') or has_table_privilege(r, %s, 'insert')
               or has_table_privilege(r, %s, 'update') or has_table_privilege(r, %s, 'delete')""",
            (f'public.{rel}',) * 4)]
        if grantees:
            flag('HIGH', 'rls', f'{rel}: RLS disabled but readable/writable by {grantees}')
        else:
            flag('INFO', 'rls', f'{rel}: RLS disabled (no client grants)')

    # -- 2. RLS enabled tables: cmd coverage + is_allowed in quals -----------------
    for rel, in q(NAME, """
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind='r' and c.relrowsecurity order by 1"""):
        pols = q(NAME, """
            select policyname, cmd, roles::text, coalesce(qual,''), coalesce(with_check,'')
            from pg_policies where schemaname='public' and tablename=%s""", (rel,))
        if not pols:
            granted = [r for r, in q(NAME, """
                select r from unnest(array['anon','authenticated']) r
                where has_table_privilege(r, %s, 'select') or has_table_privilege(r, %s, 'insert')
                   or has_table_privilege(r, %s, 'update') or has_table_privilege(r, %s, 'delete')""",
                (f'public.{rel}',) * 4)]
            if granted:
                flag('HIGH', 'rls', f'{rel}: RLS enabled, no policies, but granted to {granted}')
            else:
                flag('INFO', 'rls', f'{rel}: RLS enabled, no policies (deny-all for clients)')
            continue
        for role_expr in ('anon',):
            hits = [p[0] for p in pols if role_expr in p[2]]
            if hits:
                flag('HIGH', 'rls', f'{rel}: policies target anon: {hits}')
        if has := [p[0] for p in pols if 'is_allowed' not in (p[3] + p[4])]:
            flag('MEDIUM', 'rls', f'{rel}: policies without is_allowed gate: {hits}')

    # -- 3. anon table privileges anywhere ----------------------------------------
    anon_tables = q(NAME, """
        select c.relname,
               has_table_privilege('anon', c.oid, 'select') as s,
               has_table_privilege('anon', c.oid, 'insert') as i,
               has_table_privilege('anon', c.oid, 'update') as u,
               has_table_privilege('anon', c.oid, 'delete') as d,
               has_table_privilege('anon', c.oid, 'truncate') as t
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind in ('r','p','v','m')
          and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
            or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete')
            or has_table_privilege('anon', c.oid, 'truncate'))
        order by 1""")
    for row in anon_tables:
        flag('HIGH', 'anon', f'{row[0]} reachable by anon: select={row[1]} insert={row[2]} update={row[3]} delete={row[4]} truncate={row[5]}')

    # -- 4. authenticated TRUNCATE / TRIGGER / REFERENCES --------------------------
    for rel, in q(NAME, """
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind='r'
          and (has_table_privilege('authenticated', c.oid, 'truncate')
            or has_table_privilege('authenticated', c.oid, 'trigger')
            or has_table_privilege('authenticated', c.oid, 'references'))
        order by 1"""):
        flag('HIGH', 'grants', f'{rel}: authenticated holds TRUNCATE/TRIGGER/REFERENCES')

    # -- 5. sequences reachable by clients ----------------------------------------
    for seq, in q(NAME, """
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind='S'
          and (has_sequence_privilege('anon', c.oid, 'usage') or has_sequence_privilege('authenticated', c.oid, 'usage'))
        order by 1"""):
        flag('HIGH', 'sequences', f'{seq}: sequence usable by a client role')

    # -- 6. SECURITY DEFINER functions without a pinned search_path ----------------
    for nsp, name, args, proconfig, owner in q(NAME, """
        select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
               coalesce(array_to_string(p.proconfig, ','), ''), pg_get_userbyid(p.proowner)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public','private') and p.prosecdef
        order by 1, 2"""):
        if 'search_path' not in proconfig:
            flag('HIGH', 'definer', f'{nsp}.{name}({args}) SECURITY DEFINER without search_path')

    # -- 7. function EXECUTE surface for clients -----------------------------------
    for nsp, name, args, anon_x, auth_x, proacl in q(NAME, """
        select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
               has_function_privilege('anon', p.oid, 'execute'),
               has_function_privilege('authenticated', p.oid, 'execute'),
               coalesce(p.proacl::text, '<default: PUBLIC>')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public','private')
        order by 1, 2"""):
        sig = f'{nsp}.{name}({args})'
        if anon_x:
            flag('HIGH', 'functions', f'{sig}: anon/PUBLIC can execute')
        elif nsp == 'private' and auth_x:
            flag('INFO', 'functions', f'{sig}: authenticated execute (wrapper dependency)')

    # -- 8. views: security_invoker ------------------------------------------------
    for view, opts in q(NAME, """
        select c.relname, coalesce(array_to_string(c.reloptions, ','), '')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind='v' order by 1"""):
        if 'security_invoker=true' not in opts.replace(' ', ''):
            flag('HIGH', 'views', f'{view}: view does not run as the invoker')

    # -- 9. default ACLs (what a future forgotten GRANT/RBAC would inherit) --------
    for role, schema, objtype, acl, grantee in q(NAME, """
        select pg_get_userbyid(d.defaclrole), n.nspname, d.defaclobjtype,
               coalesce(a.grantee::regrole::text, 'PUBLIC'), d.defaclacl::text
        from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
        left join aclexplode(d.defaclacl) a on true
        where n.nspname='public' order by 1, 2, 3"""):
        if objtype == 'f' and grantee in ('anon', 'authenticated', '=/'):
            flag('HIGH', 'defaults', f'default function EXECUTE for {grantee} ({acl})')
        if objtype == 'r' and grantee == 'anon':
            flag('HIGH', 'defaults', 'default table grants to anon remain')
        if objtype == 'S' and grantee in ('anon', 'authenticated'):
            flag('HIGH', 'defaults', f'default sequence grants for {grantee}')

    print('--- default ACL rows ---')
    for role, schema, objtype, acl, grantee in q(NAME, """
        select pg_get_userbyid(d.defaclrole), n.nspname, d.defaclobjtype,
               coalesce(a.grantee::regrole::text, 'PUBLIC'), d.defaclacl::text
        from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
        left join aclexplode(d.defaclacl) a on true
        where n.nspname='public' order by 1, 2, 3"""):
        print(f'  defacl {role} {objtype} -> {grantee}: {acl}')

    # -- 10. direct client DML surface (paths that bypass RPC guards) --------------
    print('--- authenticated DML surface ---')
    for rel, ins, upd, dele in q(NAME, """
        select c.relname,
               has_table_privilege('authenticated', c.oid, 'insert'),
               has_table_privilege('authenticated', c.oid, 'update'),
               has_table_privilege('authenticated', c.oid, 'delete')
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relkind='r'
          and (has_table_privilege('authenticated', c.oid, 'insert')
            or has_table_privilege('authenticated', c.oid, 'update')
            or has_table_privilege('authenticated', c.oid, 'delete'))
        order by 1"""):
        pols = {p[0] for p in q(NAME, """select cmd from pg_policies
                                         where schemaname='public' and tablename=%s""", (rel,))}
        print(f'  {rel}: insert={ins} update={upd} delete={dele} policies={sorted(pols)}')

    # -- 11. ledger guard + trigger presence --------------------------------------
    for trg, in q(NAME, """
        select tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relname in ('transactions','transaction_entries') and not t.tgisinternal
        order by 1"""):
        print('  trigger', trg)

    print('\n--- catalog audit ---')
    for level, area, detail in AUDIT:
        if level != 'INFO':
            print(f'{level:6} {area:10} {detail}')
    highs = sum(1 for a in AUDIT if a[0] in ('HIGH', 'CRITICAL'))
    print(f'\n{highs} HIGH/CRITICAL, {sum(1 for a in AUDIT if a[0]=="MEDIUM")} MEDIUM, '
          f'{sum(1 for a in AUDIT if a[0]=="INFO")} INFO')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (NAME,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(NAME)))
        if MODE == 'hosted':
            cur.execute(sql.SQL('drop role if exists {}').format(sql.Identifier(OWNER_ROLE)))
    admin.close()
