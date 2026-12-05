"""Isolated PostgreSQL F02 integration/concurrency regression suite.
Never connects to a remote DB. Bootstrap replaces only Supabase auth helpers; all
application migrations run verbatim. This is NOT a full Supabase/OAuth test.
Requires PostgreSQL 17 on 127.0.0.1:55432 and psycopg2-binary.
Creates a new disposable database; independent connections commit only locally.
"""
import concurrent.futures
import json
import threading
import uuid
from pathlib import Path
import psycopg2
from psycopg2 import sql

HOST = '127.0.0.1'
PORT = 55432
DB = 'finledger_f02_' + uuid.uuid4().hex
OWNER = str(uuid.uuid4())
OTHER = str(uuid.uuid4())
PASS = []

def connect(database=DB):
    c = psycopg2.connect(host=HOST, port=PORT, user='lovable', dbname=database)
    return c

def query(q, args=()):
    with connect() as c:
        with c.cursor() as cur:
            cur.execute(q,args) if args else cur.execute(q)
            return cur.fetchall() if cur.description else []

def rpc(operation, args, owner=OWNER, barrier=None):
    c = connect()
    try:
        with c.cursor() as cur:
            cur.execute("set local statement_timeout='10s'")
            cur.execute("select set_config('request.jwt.claims',%s,true)", (json.dumps({'sub': owner, 'role':'authenticated'}),))
            cur.execute('set local role authenticated')
            if barrier: barrier.wait(timeout=10)
            cur.execute('select public.' + operation + '(' + ','.join(['%s'] * len(args)) + ')', args)
            result = cur.fetchone()[0]
        c.commit()  # deferred invariant checks occur here
        return {'ok': True, 'result':result}
    except Exception as e:
        c.rollback()
        return {'ok': False, 'code':getattr(e,'pgcode',None), 'error':str(e)}
    finally: c.close()

def check(condition, label):
    if not condition: raise AssertionError(label)
    PASS.append(label)
    print('PASS:',label)

def entries(amount, account):
    return json.dumps([{'account_id': account, 'amount_paise':amount}])

def post(kind='expense', amount=-1000, account=None, original=None, request=None, date='2026-12-03T12:00:00+05:30', payload=None):
    return ('post_transaction', (request or str(uuid.uuid4()),kind,date,payload or entries(amount, account or A),
                                INC if kind=='income' else CAT if kind in ('expense','refund') else None,
                                None,None,None,[],original))

def edit(txn, amount, date='2026-12-03T12:00:00+05:30', request=None):
    return ('update_transaction', (request or str(uuid.uuid4()),txn,date,entries(amount,A),CAT,None,None,None,[]))

def void(txn): return ('void_transaction',(str(uuid.uuid4()),txn))

def run(op): return rpc(*op)

def parallel(ops):
    b=threading.Barrier(len(ops))
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(ops)) as pool:
        return list(pool.map(lambda op: rpc(*op,barrier=b), ops))

def invariants(label):
    check(query("select count(*) from transactions t where not exists (select 1 from transaction_entries e where e.transaction_id=t.id)")[0][0]==0,label+' no partial headers')
    check(query("select count(*) from transactions t where t.type='transfer' and (select sum(amount_paise) from transaction_entries where transaction_id=t.id)<>0")[0][0]==0,label+' balanced transfers')
    check(query("select count(*) from transactions t where t.type='expense' and (select coalesce(sum(e.amount_paise),0) from transactions r join transaction_entries e on e.transaction_id=r.id where r.refund_of_id=t.id and r.status='posted') > (select -sum(amount_paise) from transaction_entries where transaction_id=t.id)")[0][0]==0,label+' refund caps')
    check(query("select bool_and(b.balance_paise=(select coalesce(sum(e.amount_paise),0) from transaction_entries e join transactions t on t.id=e.transaction_id where e.account_id=b.account_id and t.status='posted')) from account_balances b")[0][0],label+' derived balances')

admin=connect('postgres');admin.autocommit=True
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
    for p in sorted((Path(__file__).resolve().parent.parent/'migrations').glob('*.sql')):
        query(p.read_text())
    check(True,'entire application migration history replayed verbatim')
    query("insert into app_allowlist(email) values ('f02-local@example.test'),('f02-other@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'f02-local@example.test',now()),(%s,'f02-other@example.test',now())",(OWNER,OTHER))
    CAT=query("select id from categories where user_id=%s and kind='expense' order by id limit 1",(OWNER,))[0][0]
    INC=query("select id from categories where user_id=%s and kind='income' order by id limit 1",(OWNER,))[0][0]
    acc=rpc('create_account',(str(uuid.uuid4()),'Local bank','bank_savings','2026-12-01',1000000,None,None,None,None))
    check(acc['ok'],'atomic account/opening creation')
    A=acc['result']
    B=rpc('create_account',(str(uuid.uuid4()),'Local cash','cash','2026-12-01',0,None,None,None,None))['result']
    check(query("select coalesce(sum(e.amount_paise),0) from transactions t join transaction_entries e on e.transaction_id=t.id where t.type='income'")[0][0]==0,'opening balance excluded from income')
    check(all(x['ok'] for x in parallel([post() for _ in range(4)])),'parallel ordinary posting')
    invariants('parallel posts')
    req=str(uuid.uuid4()); op=post(request=req)
    rs=parallel([op,op,op,op])
    check(all(r['ok'] for r in rs) and len(set(r['result'] for r in rs))==1,'concurrent identical requests return one result')
    check(query('select count(*) from transactions where client_request_id=%s',(req,))[0][0]==1,'duplicate submissions produce exactly one transaction')
    invariants('duplicate posts')
    req=str(uuid.uuid4());rs=parallel([post(request=req,amount=-1000),post(request=req,amount=-2000)])
    check(sum(r['ok'] for r in rs)==1,'conflicting concurrent request payload is rejected')
    invariants('conflicting requests')
    orig=run(post(amount=-10000))['result']
    rs=parallel([post('refund',7000,original=orig),post('refund',7000,original=orig)])
    check(sum(r['ok'] for r in rs)==1,'concurrent refunds cannot exceed original')
    invariants('concurrent refunds')
    check(not run(edit(orig,-5000))['ok'],'expense cannot be reduced below refunds')
    check(not run(void(orig))['ok'],'expense with active refunds cannot be voided')
    check(not run(edit(orig,-10000,date='2026-12-04T12:00:00+05:30'))['ok'],'original cannot be dated after refunds')
    check(not run(post('refund',1,original=orig,date='2026-12-02T12:00:00+05:30'))['ok'],'refund cannot precede expense')
    orig=run(post(amount=-10000))['result']
    rs=parallel([edit(orig,-5000),post('refund',7000,original=orig)])
    check(sum(r['ok'] for r in rs)==1,'expense edit versus refund serializes safely')
    invariants('edit/refund')
    orig=run(post(amount=-10000))['result']
    rs=parallel([void(orig),post('refund',1000,original=orig)])
    check(sum(r['ok'] for r in rs)==1,'expense void versus refund serializes safely')
    invariants('void/refund')
    payload=json.dumps([{'account_id':A,'amount_paise':-500},{'account_id':B,'amount_paise':500}])
    check(all(r['ok'] for r in parallel([post('transfer',payload=payload) for _ in range(4)])),'same-account concurrent transfers')
    opposite=json.dumps([{'account_id':B,'amount_paise':-500},{'account_id':A,'amount_paise':500}])
    check(all(r['ok'] for r in parallel([post('transfer',payload=payload),post('transfer',payload=opposite)])),'opposite-direction transfers complete without deadlocks')
    invariants('transfers')
    orig=run(post(amount=-10000))['result']
    rs=parallel([edit(orig,-6000),edit(orig,-8000)])
    check(all(r['ok'] for r in rs),'concurrent edits complete atomically')
    check(query('select amount_paise from transaction_entries where transaction_id=%s',(orig,))[0][0] in (-6000,-8000),'one final edit value, not merged entries')
    invariants('edits')
    orig=run(post(amount=-10000))['result']; refund=run(post('refund',4000,original=orig))['result']
    rs=parallel([edit(orig,-5000),edit(refund,6000)])
    check(sum(r['ok'] for r in rs)==1,'expense edit versus refund edit cannot invalidate cap')
    invariants('refund edit')
    req=str(uuid.uuid4()); before=query('select (select count(*) from transactions),(select count(*) from transaction_entries),(select count(*) from ledger_requests)')[0]
    check(not run(post('transfer',request=req,payload=entries(-1000,A)))['ok'],'unbalanced transfer rejected')
    check(query('select (select count(*) from transactions),(select count(*) from transaction_entries),(select count(*) from ledger_requests)')[0]==before,'failed operation rolls back header entries request and audit')
    check(run(post(request=req))['ok'],'request ID can be reused after definitive rollback')
    query('update accounts set archived_at=now() where id=%s',(A,))
    check(not run(post())['ok'],'ordinary new posting rejects archived account')
    check(run(edit(orig,-7000))['ok'],'controlled correction retains original archived account')
    check(query('select count(*) from account_balances where account_id=%s',(A,))[0][0]==1,'archived account remains in balance view')
    check(not rpc(*post(account=A),owner=OTHER)['ok'],'cross-owner account rejected')
    # Owner-scoped balance view under real DB role/RLS, no admin shortcut.
    with connect() as c:
      with c.cursor() as cur:
        cur.execute("select set_config('request.jwt.claims',%s,true)",(json.dumps({'sub':OTHER}),))
        cur.execute('set local role authenticated');cur.execute('select count(*) from account_balances')
        check(cur.fetchone()[0]==0,'balance view hides other owner accounts')
    invariants('final')
    print(f'RESULT: {len(PASS)} checks passed; isolated local PostgreSQL, not operational Supabase')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s',(DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
