"""F02-M multi-user authorization matrix (isolated local PostgreSQL only).

Verifies registration modes, invite lifecycle, membership suspension, cross-user
isolation, direct-write denial and concurrent provisioning against the full
migration history. Database-role simulation here is NOT proof of HTTP JWT
verification; API-level token tests are planned separately.
"""
import concurrent.futures
import json
import threading
import uuid
from datetime import datetime
from pathlib import Path
import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f02m_multi_' + uuid.uuid4().hex
A, B, C, D, E, F, H, I, X, L = (str(uuid.uuid4()) for _ in range(10))
PASS = []


def connect(database=DB):
    return psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname=database)


def query(q, args=()):
    with connect() as c:
        with c.cursor() as cur:
            cur.execute(q, args) if args else cur.execute(q)
            return cur.fetchall() if cur.description else []


def rpc(operation, args=(), uid=A, barrier=None):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("select set_config('request.jwt.claims',%s,true)",
                        (json.dumps({'sub': uid, 'role': 'authenticated'}),))
            cur.execute('set local role authenticated')
            if barrier:
                barrier.wait(timeout=15)
            cur.execute('select public.' + operation + '(' + ','.join(['%s'] * len(args)) + ')', args)
            result = cur.fetchone()[0]
        c.commit()
        return {'ok': True, 'result': result}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code': getattr(e, 'pgcode', None), 'error': str(e)}
    finally:
        c.close()


def as_role(role, q, args=(), uid=None):
    c = connect()
    try:
        with c.cursor() as cur:
            if uid:
                cur.execute("select set_config('request.jwt.claims',%s,true)",
                            (json.dumps({'sub': uid}),))
            cur.execute(sql.SQL('set local role {}').format(sql.Identifier(role)))
            cur.execute(q, args)
            return {'ok': True, 'rows': cur.fetchall() if cur.description else []}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code': getattr(e, 'pgcode', None), 'error': str(e)}
    finally:
        c.close()


def attempt(q, args=()):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute(q, args)
        c.commit()
        return True
    except Exception:
        c.rollback()
        return False
    finally:
        c.close()


def parallel(ops):
    barrier = threading.Barrier(len(ops))
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(ops)) as pool:
        return list(pool.map(lambda op: rpc(*op, barrier=barrier), ops))


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    PASS.append(label)
    print('PASS:', label)


def new_user(uid, email, confirmed=True, allowlist=False):
    if allowlist:
        query('insert into app_allowlist(email) values (%s)', (email,))
    query('insert into auth.users(id,email,email_confirmed_at) values (%s,%s,%s)',
          (uid, email, datetime.now() if confirmed else None))


def set_mode(mode):
    query('update app_config set registration_mode=%s', (mode,))


def membership(uid):
    rows = query('select status, admitted_via from app_memberships where user_id=%s', (uid,))
    return rows[0] if rows else None


def entries(amount, account):
    return json.dumps([{'account_id': account, 'amount_paise': amount}])


def post(uid, amount=-1000, account=None, request=None, category=None, kind='expense', original=None):
    return rpc('post_transaction', (
        request or str(uuid.uuid4()), kind, '2026-12-03T12:00:00+05:30',
        entries(amount, account), category, None, None, None, [], original), uid=uid)


def count(q, args=()):
    return query(q, args)[0][0]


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
    files = sorted((Path(__file__).resolve().parent.parent / 'migrations').glob('*.sql'))
    check(len(files) == 8, 'eight migrations: five original, F02-M, F02-M-A, F02-S')
    for p in files:
        query(p.read_text())
    check(True, 'full migration history replayed verbatim')

    check(query('select registration_mode from app_config')[0][0] == 'single_owner',
          'default registration mode is single_owner')
    check(rpc('ensure_profile', uid=C)['result'] is False,
          'user without an auth record cannot self-provision')

    # --- admission in single_owner mode -------------------------------------
    for uid, email in ((A, 'a@example.test'), (B, 'b@example.test')):
        new_user(uid, email, allowlist=True)
    new_user(C, 'c@example.test')
    check(membership(A) == ('active', 'single_owner') and membership(B) == ('active', 'single_owner'),
          'allowlisted users admitted as single_owner members')
    check(count('select count(*) from profiles where id=any(%s::uuid[])', ([A, B],)) == 2,
          'provisioning created profiles for admitted users')
    check(membership(C) is None and count('select count(*) from profiles where id=%s', (C,)) == 0,
          'non-allowlisted confirmed user is not admitted')
    check(rpc('ensure_profile', uid=C)['result'] is False, 'ensure_profile refuses non-allowlisted user')
    check(rpc('access_state', uid=C)['result'] == 'registration_closed',
          'denied user sees registration_closed state')
    check(count('select count(*) from categories where user_id=%s', (A,)) == 20,
          'admitted user received the standard category set')

    # GoTrue may insert a row before email_confirmed_at is set (F02-M-A).
    new_user(L, 'late-confirm@example.test', confirmed=False, allowlist=True)
    check(membership(L) is None and count('select count(*) from profiles where id=%s', (L,)) == 0,
          'unconfirmed allowlisted insert does not provision yet')
    query('update auth.users set email_confirmed_at=now() where id=%s', (L,))
    check(membership(L) == ('active', 'single_owner') and
          count('select count(*) from profiles where id=%s', (L,)) == 1,
          'confirmation transition provisions the allowlisted user')
    check(count('select count(*) from categories where user_id=%s', (L,)) == 20,
          'late-provisioned user received one category set, no duplicates')

    # --- legitimate owner operations (positive controls) --------------------
    catA = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (A,))[0][0]
    catB = query("select id from categories where user_id=%s and kind='expense' order by id limit 1", (B,))[0][0]
    accA = rpc('create_account', (str(uuid.uuid4()), 'A Bank', 'bank_savings', '2026-12-01',
                                  100000, None, None, None, None))['result']
    accB = rpc('create_account', (str(uuid.uuid4()), 'B Cash', 'cash', '2026-12-01',
                                  50000, None, None, None, None), uid=B)['result']
    check(bool(accA) and bool(accB), 'each member creates their own account')
    tA = post(A, -2000, accA, category=catA)
    tB = post(B, -3000, accB, category=catB)
    check(tA['ok'] and tB['ok'], 'each member posts their own expense')
    check(count('select balance_paise from account_balances where account_id=%s', (accA,)) == 98000,
          'owner balance derived correctly')

    # --- cross-user isolation (B reading/writing A) -------------------------
    seen = as_role('authenticated', 'select id from accounts', uid=B)
    check(seen['ok'] and [r[0] for r in seen['rows']] == [accB], 'B sees only own accounts')
    check(as_role('authenticated', 'select count(*) from account_balances', uid=B)['rows'][0][0] == 1,
          'balance view hides A from B')
    own_txns = count('select count(*) from transactions where user_id=%s', (B,))
    check(as_role('authenticated', 'select count(*) from transactions', uid=B)['rows'][0][0] ==
          own_txns == 2, 'B sees only own transactions')
    upd = as_role('authenticated', "update accounts set name='hijacked' where id=%s", (accA,), uid=B)
    check(upd['ok'] and upd['rows'] == [] and
          count('select count(*) from accounts where id=%s and name=%s', (accA, 'A Bank')) == 1,
          'B cannot update A account (RLS using, zero rows)')
    dele = as_role('authenticated', 'delete from accounts where id=%s', (accA,), uid=B)
    check(dele['ok'] and count('select count(*) from accounts where id=%s', (accA,)) == 1,
          'B cannot delete A account')
    ins = as_role('authenticated', """
      insert into accounts(user_id,name,type,opening_date) values (%s,'Sneaky','cash','2026-12-01')
      """, (A,), uid=B)
    check(not ins['ok'], 'B cannot insert an account owned by A (RLS with check)')
    ins = as_role('authenticated', """
      insert into categories(user_id,name,kind) values (%s,'Sneaky','expense')
      """, (A,), uid=B)
    check(not ins['ok'], 'B cannot insert a category owned by A')
    before = count('select count(*) from transactions')
    ins = as_role('authenticated', """
      insert into transactions(user_id,type,occurred_at,source) values (%s,'expense',now(),'manual')
      """, (A,), uid=B)
    check(not ins['ok'] and count('select count(*) from transactions') == before,
          'direct ledger insert is denied to clients')
    check(not as_role('authenticated', "update transactions set description='x' where id=%s", (tA['result'],), uid=B)['ok'],
          'direct ledger update is denied to clients')
    check(not as_role('authenticated', 'delete from transaction_entries where transaction_id=%s',
                      (tA['result'],), uid=B)['ok'], 'direct entry delete is denied to clients')
    audit = as_role('authenticated', 'select row_id from audit_logs', uid=B)
    check(audit['ok'] and all(r[0] != accA for r in audit['rows']), 'audit log does not leak A rows to B')
    check(not as_role('authenticated', 'select count(*) from ledger_requests', uid=B)['ok'],
          'ledger request registry is privilege-denied to clients (F02-S tightened select)')
    check(all(r['ok'] is False for r in [
        post(B, -500, accA, category=catB),
        rpc('post_transaction', (str(uuid.uuid4()), 'transfer', '2026-12-03T12:00:00+05:30',
                                 json.dumps([{'account_id': accA, 'amount_paise': -5},
                                             {'account_id': accB, 'amount_paise': 5}]),
                                 None, None, None, None, [], None), uid=B),
        rpc('update_transaction', (str(uuid.uuid4()), tA['result'], '2026-12-03T12:00:00+05:30',
                                   entries(-100, accB), catB, None, None, None, []), uid=B),
        rpc('void_transaction', (str(uuid.uuid4()), tA['result']), uid=B),
        post(B, 500, accB, category=catA, kind='refund', original=tA['result']),
    ]), 'cross-user RPC operations are rejected (account, transfer, edit, void, refund)')
    check(count('select count(*) from transactions') == before, 'rejected cross-user RPCs left no rows')

    shared = str(uuid.uuid4())
    r1 = post(A, -100, accA, request=shared, category=catA)
    r2 = post(B, -100, accB, request=shared, category=catB)
    check(r1['ok'] and r2['ok'] and
          count('select count(*) from transactions where client_request_id=%s', (shared,)) == 2,
          'request IDs are isolated per user')

    # --- client cannot touch privileged tables ------------------------------
    for table in ('app_config', 'app_memberships', 'invites'):
        check(not as_role('authenticated', 'select count(*) from ' + table, uid=A)['ok'],
              'authenticated has no SELECT on ' + table)
    check(not as_role('authenticated', "update app_config set registration_mode='public'", uid=A)['ok'],
          'authenticated cannot change registration mode')
    check(query('select registration_mode from app_config')[0][0] == 'single_owner',
          'registration mode unchanged after client attempt')

    # --- membership suspension with an existing JWT -------------------------
    query("update app_memberships set status='disabled', disabled_at=now() where user_id=%s", (B,))
    check(as_role('authenticated', 'select count(*) from accounts', uid=B)['rows'][0][0] == 0,
          'disabled member sees no accounts under the same JWT')
    check(as_role('authenticated', 'select count(*) from account_balances', uid=B)['rows'][0][0] == 0,
          'disabled member sees no balances')
    check(as_role('authenticated', 'select count(*) from categories', uid=B)['rows'][0][0] == 0,
          'disabled member sees no categories')
    check(rpc('access_state', uid=B)['result'] == 'disabled', 'access_state reports disabled')
    check(rpc('ensure_profile', uid=B)['result'] is False, 'disabled member cannot re-provision')
    check(not rpc('create_account', (str(uuid.uuid4()), 'Nope', 'cash', '2026-12-03',
                                     None, None, None, None, None), uid=B)['ok'],
          'disabled member cannot create accounts')
    check(not post(B, -100, accB, category=catB)['ok'], 'disabled member cannot post transactions')
    check(rpc('access_state', uid=A)['result'] == 'active', 'other members unaffected by suspension')
    query('update app_memberships set status=%s, disabled_at=null where user_id=%s', ('active', B))
    check(as_role('authenticated', 'select count(*) from accounts', uid=B)['rows'][0][0] == 1,
          're-enabled member regains access')

    # --- account deletion cascades -----------------------------------------
    check(not attempt('delete from auth.users where id=%s', (B,)),
          'user with ledger records cannot be deleted before financial cleanup')
    query('delete from transactions where user_id=%s', (B,))
    query('delete from accounts where user_id=%s', (B,))
    query('delete from auth.users where id=%s', (B,))
    check(count('select count(*) from profiles where id=%s', (B,)) == 0 and
          count('select count(*) from app_memberships where user_id=%s', (B,)) == 0 and
          count('select count(*) from accounts where user_id=%s', (B,)) == 0 and
          count('select count(*) from transactions where user_id=%s', (B,)) == 0,
          'deleting a user removes membership and financial rows')
    check(count('select count(*) from audit_logs where user_id=%s', (B,)) == 0,
          'deleted user audit rows cascade, owner rows remain')

    # --- closed mode ---------------------------------------------------------
    set_mode('closed')
    new_user(X, 'late@example.test', allowlist=True)
    check(membership(X) is None and count('select count(*) from profiles where id=%s', (X,)) == 0,
          'closed mode refuses even allowlisted newcomers')
    check(rpc('access_state', uid=X)['result'] == 'registration_closed',
          'closed newcomer sees registration_closed')
    check(post(A, -100, accA, category=catA)['ok'], 'existing member still works in closed mode')
    check(membership(A) == ('active', 'single_owner'), 'closing registration does not revoke membership')

    # --- invite mode ---------------------------------------------------------
    set_mode('invite')
    query("insert into invites(email,expires_at) values ('d@example.test', now() + interval '1 day')")
    new_user(D, 'd@example.test')
    check(membership(D) == ('active', 'invite'), 'live invite admits the matching email')
    inv = query("select consumed_at, consumed_by from invites where email='d@example.test'")
    check(len(inv) == 1 and inv[0][0] is not None and inv[0][1] == D, 'invite consumed atomically by the user')
    check(rpc('ensure_profile', uid=D)['result'] is True, 'consumed invite does not block later sign-in')
    check(rpc('access_state', uid=D)['result'] == 'active', 'invited member stays active')
    new_user(E, 'e@example.test')
    check(membership(E) is None, 'invite for another email does not admit this user')
    query("insert into invites(email,expires_at) values ('f0@example.test', now() - interval '1 hour')")
    F0 = str(uuid.uuid4())
    new_user(F0, 'f0@example.test')
    check(membership(F0) is None, 'expired invite does not admit')
    dup = str(uuid.uuid4())
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'d@example.test',now())", (dup,))
    check(membership(dup) is None, 'consumed invite cannot be replayed for the same email')
    check(rpc('access_state', uid=E)['result'] == 'invite_required',
          'uninvited user sees invite_required in invite mode')

    # --- public mode ---------------------------------------------------------
    set_mode('public')
    new_user(F, 'f@example.test')
    check(membership(F) == ('active', 'public'), 'public mode admits any confirmed email')
    new_user(H, 'h@example.test', confirmed=False)
    check(membership(H) is None and count('select count(*) from profiles where id=%s', (H,)) == 0,
          'public mode still requires a confirmed email')
    check(rpc('access_state', uid=H)['result'] == 'unconfirmed', 'unconfirmed user state reported')
    set_mode('single_owner')
    check(rpc('access_state', uid=E)['result'] == 'registration_closed',
          'single_owner mode reports registration_closed to outsiders')
    check(all(membership(u) is not None and membership(u)[0] == 'active' for u in (A, D, F)),
          'mode changes never revoke existing memberships')

    # --- concurrent provisioning -------------------------------------------
    set_mode('closed')
    new_user(I, 'i@example.test')
    check(membership(I) is None, 'closed mode created no membership before the race')
    set_mode('invite')
    query("insert into invites(email,expires_at) values ('i@example.test', now() + interval '1 day')")
    rs = parallel([('ensure_profile', (), I)] * 4)
    check(all(r['ok'] for r in rs), 'concurrent provisioning calls all complete')
    check(count('select count(*) from profiles where id=%s', (I,)) == 1 and
          count('select count(*) from user_preferences where user_id=%s', (I,)) == 1 and
          count('select count(*) from app_memberships where user_id=%s', (I,)) == 1 and
          count('select count(*) from categories where user_id=%s', (I,)) == 20,
          'concurrent provisioning produced exactly one identity workspace')
    check(count("select count(*) from invites where email='i@example.test' and consumed_at is not null") == 1,
          'invite consumed exactly once under concurrency')

    # --- compat and negative controls --------------------------------------
    check(as_role('authenticated', 'select private.is_allowed()', uid=A)['rows'][0][0] is True,
          'is_allowed remains true for an active member')
    check(as_role('authenticated', 'select private.is_allowed()', uid=C)['rows'][0][0] is False,
          'is_allowed false for a non-member')
    check(not as_role('anon', 'select public.access_state()')['ok'],
          'anon cannot call access_state')
    check(count('select count(*) from app_memberships where user_id=%s', (A,)) == 1,
          'positive control: owner membership row still present')
    check(count('select count(*) from transactions where user_id=%s', (A,)) > 0,
          'positive control: owner financial data still present')

    print(f'RESULT: {len(PASS)} checks passed; multi-user matrix on isolated local PostgreSQL')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
