"""Isolated PostgreSQL F05 budgets and loans regression suite.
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
DB = 'finledger_f05_' + uuid.uuid4().hex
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

def entries(rows):
    return json.dumps([{'account_id': a, 'amount_paise': v} for a, v in rows])

def parallel(ops):
    b = threading.Barrier(len(ops))
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(ops)) as pool:
        return list(pool.map(lambda op: rpc(*op, barrier=b), ops))

def local_instant(y, m, d, hh, mm):
    return datetime.datetime(y, m, d, hh, mm, tzinfo=IST).astimezone(datetime.timezone.utc)

def window(start, end):
    return (local_instant(*start), local_instant(*end))

def spend(user, start, end, category=None):
    q = ("select coalesce(-sum(s),0) from (select (select coalesce(sum(e.amount_paise),0) from transaction_entries e "
         "where e.transaction_id=t.id) s from transactions t where t.user_id=%s and t.status='posted' "
         "and t.type in ('expense','refund') and t.occurred_at >= %s and t.occurred_at < %s")
    args = [user, start, end]
    if category:
        q += " and t.category_id=%s"
        args.append(category)
    q += ") x"
    return query(q, tuple(args))[0][0]

def balance(account):
    return query('select balance_paise from account_balances where account_id=%s', (account,))[0][0]

def net_worth(user=OWNER):
    return query('select coalesce(sum(balance_paise),0) from account_balances where user_id=%s', (user,))[0][0]

def post_expense(account, category, amount, at, merchant, owner=OWNER):
    return rpc('post_transaction', (str(uuid.uuid4()), 'expense', at, entries([(account, -amount)]), category, merchant), owner=owner)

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
    check(True, 'entire application migration history replayed verbatim, including F05')

    query("insert into app_allowlist(email) values ('f05-local@example.test'),('f05-other@example.test')")
    query("insert into auth.users(id,email,email_confirmed_at) values (%s,'f05-local@example.test',now()),(%s,'f05-other@example.test',now())", (OWNER, OTHER))
    def cat(user, name=None, kind='expense'):
        if name:
            return query('select id from categories where user_id=%s and name=%s and kind=%s', (user, name, kind))[0][0]
        return query('select id from categories where user_id=%s and kind=%s order by id limit 1', (user, kind))[0][0]
    FOOD = cat(OWNER, 'Food & Groceries')
    TRANSPORT = cat(OWNER, 'Transport')
    INTEREST = cat(OWNER, 'Loan Interest')
    INCOME = cat(OWNER, kind='income')
    OTHER_CAT = cat(OTHER, 'Food & Groceries')
    A = rpc('create_account', (str(uuid.uuid4()), 'Local bank', 'bank_savings', '2026-01-01', 10000000, None, None, None, None))['result']
    C = rpc('create_account', (str(uuid.uuid4()), 'Local cash', 'cash', '2026-01-01', 0, None, None, None, None))['result']
    check(bool(A) and bool(C), 'account setup')

    # ---------------- Budgets ----------------------------------------------------
    as_user("insert into budgets(user_id,name,scope,period_month,amount_paise) values (%s,'Sep overall','overall','2026-09-01',3000000)", (OWNER,))
    as_user("insert into budgets(user_id,name,scope,category_id,period_month,amount_paise) values (%s,'Sep food','category',%s,'2026-09-01',500000)", (OWNER, FOOD))
    check(query('select count(*) from budgets where user_id=%s and period_month=%s', (OWNER, '2026-09-01'))[0][0] == 2, 'overall and category budgets coexist for one month')
    dup = as_user("insert into budgets(user_id,name,scope,period_month,amount_paise) values (%s,'Dup overall','overall','2026-09-01',4000000)", (OWNER,))
    check(not dup['ok'] and 'duplicate key' in dup['error'], 'one live overall budget per month')
    dupc = as_user("insert into budgets(user_id,name,scope,category_id,period_month,amount_paise) values (%s,'Dup food','category',%s,'2026-09-01',600000)", (OWNER, FOOD))
    check(not dupc['ok'] and 'duplicate key' in dupc['error'], 'one live category budget per month')
    bad_month = as_user("insert into budgets(user_id,name,scope,period_month,amount_paise) values (%s,'Bad','overall','2026-09-15',100)", (OWNER,))
    check(not bad_month['ok'], 'budget months must be the first of the month')
    wrong_kind = as_user("insert into budgets(user_id,name,scope,category_id,period_month,amount_paise) values (%s,'Income cap','category',%s,'2026-10-01',100)", (OWNER, INCOME))
    check(not wrong_kind['ok'] and 'expense categories' in wrong_kind['error'], 'category budgets require an expense category')
    cross_cat = as_user("insert into budgets(user_id,name,scope,category_id,period_month,amount_paise) values (%s,'Foreign','category',%s,'2026-10-01',100)", (OWNER, OTHER_CAT))
    check(not cross_cat['ok'], 'budget cannot reference another user category')
    spoof = as_user("insert into budgets(user_id,name,scope,period_month,amount_paise) values (%s,'Spoof','overall','2026-11-01',100)", (OTHER,))
    check(not spoof['ok'], 'budget insert cannot claim another user')
    check(query('select count(*) from budgets where user_id=%s', (OTHER,))[0][0] == 0, 'other user sees no budgets')
    check(as_user('select count(*) from budgets', owner=OTHER)['rows'][0][0] == 0, 'budget RLS isolates users')
    edit = as_user("update budgets set amount_paise=3500000 where user_id=%s and scope='overall' and period_month='2026-09-01'", (OWNER,))
    check(edit['ok'] and query("select amount_paise from budgets where user_id=%s and scope='overall' and period_month='2026-09-01'", (OWNER,))[0][0] == 3500000, 'budget amount is editable')
    scoped = as_user("update budgets set scope='category', category_id=%s where user_id=%s and scope='overall' and period_month='2026-09-01'", (FOOD, OWNER))
    check(not scoped['ok'] and 'cannot change' in scoped['error'], 'budget scope and category are immutable')

    # Recorded spending drives a September budget, in the owner's timezone.
    post_expense(A, FOOD, 50000, local_instant(2026, 9, 2, 10, 0).isoformat(), 'Groceries')
    r1 = post_expense(A, TRANSPORT, 30000, local_instant(2026, 9, 3, 10, 0).isoformat(), 'Auto')
    as_user("update accounts set archived_at=null where id=%s", (A,))
    refund = rpc('post_transaction', (str(uuid.uuid4()), 'refund', local_instant(2026, 9, 6, 10, 0).isoformat(),
                 entries([(A, 10000)]), FOOD, 'Groceries refund',
                 None, None, '{}', query("select id::text from transactions where merchant='Groceries'")[0][0]))
    check(refund['ok'], 'refund recorded against the September expense')
    rpc('post_transaction', (str(uuid.uuid4()), 'transfer', local_instant(2026, 9, 4, 10, 0).isoformat(),
        entries([(A, -20000), (C, 20000)])))
    rpc('post_transaction', (str(uuid.uuid4()), 'income', local_instant(2026, 9, 5, 10, 0).isoformat(), entries([(A, 90000)]), INCOME, 'Salary'))
    post_expense(A, INTEREST, 20000, local_instant(2026, 9, 7, 10, 0).isoformat(), 'Interest')
    post_expense(A, FOOD, 90000, local_instant(2026, 8, 31, 23, 30).isoformat(), 'August food')
    post_expense(A, FOOD, 70000, local_instant(2026, 9, 1, 0, 30).isoformat(), 'September food at midnight')

    start, end = window((2026, 9, 1, 0, 0), (2026, 10, 1, 0, 0))
    overall_spend = spend(OWNER, start, end)
    food_spend = spend(OWNER, start, end, FOOD)
    check(food_spend == 50000 - 10000 + 70000, 'refunds net against the category and midnight boundaries use IST')
    check(overall_spend == food_spend + 30000 + 20000, 'overall spending is the sum of categories, excluding refunds, transfers and income')
    check(overall_spend == 160000, 'overall budget consumption reconciled against the ledger')
    as_user("update budgets set archived_at=now() where user_id=%s and scope='overall' and period_month='2026-09-01'", (OWNER,))
    again = as_user("insert into budgets(user_id,name,scope,period_month,amount_paise) values (%s,'Sep overall v2','overall','2026-09-01',2000000)", (OWNER,))
    check(again['ok'], 'archiving frees the month for a replacement budget')
    check(query("select count(*) from audit_logs where table_name='budgets'")[0][0] > 0, 'budget changes are audited')

    # ---------------- Loans ------------------------------------------------------
    before_income = query('select count(*) from transactions where user_id=%s and type=%s', (OWNER, 'income'))[0][0]
    open_day = (datetime.date.today() - datetime.timedelta(days=60)).isoformat()
    repay_day = (datetime.date.today() - datetime.timedelta(days=30)).isoformat()
    next_day = (datetime.date.today() + datetime.timedelta(days=10)).isoformat()
    loan_res = rpc('create_loan', (str(uuid.uuid4()), 'Education loan', 'SBI', 'education', 'Scheme A',
        6000000, 5500000, 9.5, 'fixed', open_day, repay_day, 200000, 'monthly', next_day, None,
        '2% of principal', 5000000, datetime.date.today().isoformat(), None, 'Education loan account', 'created in test'))
    check(loan_res['ok'], 'loan created with a new loan account')
    LOAN = loan_res['result']
    meta = query('select account_id, status, emi_frequency, lender_outstanding_paise, lender_verified_on is not null from loans where id=%s', (LOAN,))[0]
    LA = meta[0]
    check(meta[1] == 'active' and meta[2] == 'monthly' and meta[3] == 5000000 and meta[4], 'loan terms stored and verified outstanding kept as reference')
    check(balance(LA) == -5000000, 'loan opening is the linked account liability, not stored on the loan')
    check(query('select count(*) from transactions where user_id=%s and type=%s', (OWNER, 'income'))[0][0] == before_income, 'loan disbursement is not income')

    existing = rpc('create_account', (str(uuid.uuid4()), 'Linked loan account', 'loan', '2026-01-10', -100000, None, None, None, None))['result']
    txn_count = query('select count(*) from transactions where user_id=%s', (OWNER,))[0][0]
    linked = rpc('create_loan', (str(uuid.uuid4()), 'Linked personal loan', 'HDFC', 'personal', None,
        None, None, 12.25, 'floating', '2026-01-10', None, None, None, None, None, None, None, None,
        existing, None, None))
    check(linked['ok'], 'an existing loan account can be linked without creating a second liability')
    check(query('select count(*) from transactions where user_id=%s', (OWNER,))[0][0] == txn_count, 'linking an existing account posts nothing')
    dup_link = rpc('create_loan', (str(uuid.uuid4()), 'Duplicate loan', 'HDFC', 'personal', None,
        None, None, None, None, '2026-01-10', None, None, None, None, None, None, None, None, existing, None, None))
    check(not dup_link['ok'] and 'already linked' in dup_link['error'], 'the same account cannot back two loans')
    direct_dup = as_user('insert into loans(user_id,account_id,name,opening_date) values (%s,%s,%s,%s)', (OWNER, existing, 'Direct dup', '2026-01-10'))
    check(not direct_dup['ok'], 'direct inserts respect the one-loan-per-account rule')
    not_loan_acct = rpc('create_loan', (str(uuid.uuid4()), 'Bad link', None, 'other', None,
        None, None, None, None, open_day, None, None, None, None, None, None, None, None, A, None, None))
    check(not not_loan_acct['ok'] and 'loan accounts' in not_loan_acct['error'], 'loans only link to liability accounts of type loan')
    bad_dates = rpc('create_loan', (str(uuid.uuid4()), 'Bad dates', None, 'other', None,
        None, None, None, None, open_day, (datetime.date.today() - datetime.timedelta(days=90)).isoformat(), None, None, None, None, None, 100, datetime.date.today().isoformat(), None, None, None))
    check(not bad_dates['ok'], 'repayment start before the opening date is rejected')
    future_open = rpc('create_loan', (str(uuid.uuid4()), 'Future', None, 'other', None,
        None, None, None, None, (datetime.date.today() + datetime.timedelta(days=1)).isoformat(), None, None, None, None, None, None, 100, datetime.date.today().isoformat(), None, None, None))
    check(not future_open['ok'], 'a loan cannot open in the future')

    def record(loan, source, amount, note=None, at=None, req=None, owner=OWNER):
        at = at or (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)).isoformat()
        return rpc('record_loan_repayment', (req or str(uuid.uuid4()), loan, source, amount, at, note), owner=owner)
    def allocate(rep, principal, interest, fee=0, note=None, req=None, owner=OWNER):
        return rpc('allocate_loan_repayment', (req or str(uuid.uuid4()), rep, principal, interest, fee,
                                               INTEREST if interest + fee > 0 else None, note), owner=owner)
    def rep_row(rep):
        return query('select status, principal_paise, interest_paise, fee_paise, transaction_id is not null, '
                     'interest_txn_id is not null, fee_txn_id is not null, source, unallocated_paise '
                     'from loan_repayments where id=%s', (rep,))[0]

    bank0 = balance(A)
    loan0 = balance(LA)
    nw0 = net_worth()
    pr = record(LOAN, A, 200000, 'principal only')
    check(pr['ok'], 'repayment recorded before allocation')
    row = rep_row(pr['result'])
    check(row[0] == 'unallocated' and row[1] == 0 and row[8] == 200000, 'unallocated repayment records the cash with no assumed principal')
    check(balance(LA) == loan0, 'unallocated repayment does not reduce the loan account')
    check(balance(A) == bank0 - 200000, 'repayment leaves the source account once')
    check(net_worth() == nw0 - 200000, 'a pending repayment lowers net worth only by the cash paid')
    pending_id, pending_type = query('select id, type from transactions where id=(select transaction_id from loan_repayments where id=%s)', (pr['result'],))[0]
    check(pending_type == 'loan_payment_pending', 'a pending repayment is its own ledger type')
    check(query('select count(*), sum(amount_paise) from transaction_entries where transaction_id=%s', (pending_id,))[0] == (1, -200000), 'pending payment posts one outgoing entry')
    check(query('select count(*) from transaction_entries e join accounts a on a.id=e.account_id where e.transaction_id=%s and a.type=%s', (pending_id, 'loan'))[0][0] == 0, 'pending payment never credits a loan account')
    generic = rpc('post_transaction', (str(uuid.uuid4()), 'loan_payment_pending', local_instant(2026, 9, 10, 10, 0).isoformat(),
                  entries([(A, -100)]), None, None))
    check(not generic['ok'] and 'cannot be posted here' in generic['error'], 'the generic composer cannot create pending loan payments')
    ar = allocate(pr['result'], 200000, 0)
    row = rep_row(pr['result'])
    check(ar['ok'] and row[0] == 'allocated' and row[1] == 200000 and row[8] == 0 and not row[5] and not row[6], 'principal-only allocation posts one transfer and no expense')
    check(balance(LA) == loan0 + 200000 and balance(A) == bank0 - 200000, 'principal-only allocation does not double count')
    check(net_worth() == nw0, 'allocating principal restores net worth by the confirmed principal')
    check(query('select status from transactions where id=%s', (pending_id,))[0][0] == 'void', 'the pending cash row is voided once allocated')
    live = query("select count(*) from transactions t join loan_repayments lr on lr.transaction_id=t.id where lr.id=%s and t.status='posted'", (pr['result'],))[0][0]
    check(live == 1, 'one live transfer supports the allocated repayment')

    bank1 = balance(A)
    loan1 = balance(LA)
    ir = record(LOAN, A, 300000, 'interest only')
    check(ir['ok'], 'interest-only repayment recorded')
    ia = allocate(ir['result'], 0, 300000)
    row = rep_row(ir['result'])
    check(ia['ok'] and row[1] == 0 and row[2] == 300000 and not row[4] and row[5], 'interest-only allocation posts an expense and no transfer')
    check(balance(LA) == loan1, 'interest does not reduce principal')
    check(balance(A) == bank1 - 300000, 'interest leaves the source account once')
    check(query("select t.type, c.name from transactions t join transaction_entries e on e.transaction_id=t.id "
                "join categories c on c.id=t.category_id where t.id=(select interest_txn_id from loan_repayments where id=%s) and e.amount_paise<0", (ir['result'],))[0]
          == ('expense', 'Loan Interest'), 'interest posts as an expense in the interest category')
    int_txn = query('select interest_txn_id from loan_repayments where id=%s', (ir['result'],))[0][0]
    guard_edit = rpc('update_transaction', (str(uuid.uuid4()), int_txn,
        (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)).isoformat(),
        entries([(A, -300000)]), INTEREST, None, None, 'edited elsewhere', '{}'))
    check(not guard_edit['ok'] and 'loan repayment' in guard_edit['error'], 'loan-generated entries cannot be edited from the transaction editor')
    guard_void = rpc('void_transaction', (str(uuid.uuid4()), int_txn))
    check(not guard_void['ok'] and 'loan repayment' in guard_void['error'], 'loan-generated entries cannot be voided from the transaction list')

    bank2 = balance(A)
    loan2 = balance(LA)
    nw2 = net_worth()
    mr = record(LOAN, A, 500000, 'mixed')
    check(net_worth() == nw2 - 500000, 'the pending part of a mixed payment lowers net worth by the cash only')
    ma = allocate(mr['result'], 400000, 100000)
    check(ma['ok'] and balance(LA) == loan2 + 400000 and balance(A) == bank2 - 500000, 'mixed repayment splits principal and interest exactly')
    check(net_worth() == nw2 - 100000, 'only the confirmed interest lowers net worth after allocation')
    check(query('select count(*) from transactions where id in (select transaction_id from loan_repayments where id=%s) and type=%s', (mr['result'], 'loan_repayment'))[0][0] == 1, 'mixed principal leg is a loan repayment transfer')

    # Reconciliation workflow: an unknown split is completed later without guessing.
    bank3 = balance(A)
    loan3 = balance(LA)
    ur = record(LOAN, A, 150000, 'unknown split')
    check(ur['ok'] and rep_row(ur['result'])[0] == 'unallocated' and rep_row(ur['result'])[1] == 0, 'unknown allocation stays unallocated with zero principal')
    placeholder = query('select transaction_id from loan_repayments where id=%s', (ur['result'],))[0][0]
    ua = allocate(ur['result'], 100000, 50000)
    check(ua['ok'] and rep_row(ur['result'])[2] == 50000, 'reconciliation records the lender split')
    check(query('select status, type from transactions where id=%s', (placeholder,))[0] == ('void', 'loan_payment_pending'), 'the pending cash row is voided on allocation')
    check(balance(LA) == loan3 + 100000 and balance(A) == bank3 - 150000, 'reconciliation moves exactly the confirmed split')
    bank_u = balance(A)
    alloc_again = allocate(ur['result'], 120000, 30000, note='corrected split')
    check(alloc_again['ok'] and rep_row(ur['result'])[1] == 120000, 're-allocation corrects the split')
    check(balance(LA) == loan3 + 120000 and balance(A) == bank_u, 're-allocation replaces the principal and never repeats the cash')
    idem_req = str(uuid.uuid4())
    idem_rep = record(LOAN, A, 60000, 'idempotent allocation')['result']
    loan6 = balance(LA)
    bank6 = balance(A)
    i1 = allocate(idem_rep, 40000, 20000, req=idem_req)
    i2 = allocate(idem_rep, 40000, 20000, req=idem_req)
    check(i1['ok'] and i2['ok'] and i1['result'] == i2['result'], 'retrying an allocation returns the same repayment')
    check(balance(LA) == loan6 + 40000 and balance(A) == bank6, 'retried allocation posts one split, not two')
    check(query("select count(*) from transactions t join loan_repayments lr on lr.transaction_id=t.id where lr.id=%s and t.status='posted'", (idem_rep,))[0][0] == 1, 'retried allocation keeps one live principal transfer')

    # Additional repayment (prepayment) is a normal repayment with principal.
    bank4 = balance(A)
    loan4 = balance(LA)
    pre = record(LOAN, A, 1000000, 'additional repayment')
    pa = allocate(pre['result'], 1000000, 0, note='prepayment')
    check(pa['ok'] and balance(LA) == loan4 + 1000000 and balance(A) == bank4 - 1000000, 'additional repayment reconciles with the ledger')

    # Moratorium loans estimate interest client-side; the database keeps the state.
    mor = rpc('create_loan', (str(uuid.uuid4()), 'Education moratorium', 'Bank', 'education', None,
        4000000, 4000000, 8.5, 'fixed', open_day, (datetime.date.today() + datetime.timedelta(days=120)).isoformat(),
        None, None, None, None, None, 4000000, datetime.date.today().isoformat(), None, 'Moratorium account', None))
    check(mor['ok'] and query('select status from loans where id=%s', (mor['result'],))[0][0] == 'moratorium', 'future repayment start marks the loan as moratorium')

    # EMI schedule reuses the recurring engine and posts unallocated repayments.
    rule = rpc('create_loan_emi_rule', (str(uuid.uuid4()), LOAN, A, 200000, 'monthly', next_day, False, None))
    check(rule['ok'], 'EMI schedule created for the loan')
    rule_row = query('select loan_id, type, account_id, category_id from recurrence_rules where id=%s', (rule['result'],))[0]
    check(str(rule_row[0]) == LOAN and rule_row[1] == 'expense' and rule_row[3] == INTEREST, 'schedule is linked to the loan and defaults to the interest category')
    check(query('select count(*) from recurrence_occurrences where rule_id=%s', (rule['result'],))[0][0] >= 12, 'schedule generates installments')
    up = query('select loan_id::text, loan_name, count(*) from recurring_upcoming where loan_id=%s group by 1,2', (LOAN,))[0]
    check(up[0] == LOAN and up[1] == 'Education loan' and up[2] >= 12, 'upcoming view exposes the loan schedule')
    dup_rule = rpc('create_loan_emi_rule', (str(uuid.uuid4()), LOAN, A, 250000, 'monthly', next_day, False, None))
    check(not dup_rule['ok'] and 'already has a repayment schedule' in dup_rule['error'], 'one active schedule per loan')
    first_occ = query("select id::text from recurrence_occurrences where rule_id=%s and status='upcoming' order by due_at limit 1", (rule['result'],))[0][0]
    loan5 = balance(LA)
    bank5 = balance(A)
    sched = rpc('confirm_occurrence', (str(uuid.uuid4()), first_occ, None, (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)).isoformat()))
    check(sched['ok'], 'a scheduled installment can be recorded early')
    sched_rep = query('select id, status, principal_paise, source, unallocated_paise from loan_repayments where transaction_id=%s', (sched['result'],))[0]
    check(sched_rep[1] == 'unallocated' and sched_rep[2] == 0 and sched_rep[3] == 'recurring' and sched_rep[4] == 200000, 'schedule records a pending recurring repayment with no principal claim')
    check(balance(LA) == loan5, 'scheduled pending payment does not reduce the loan')
    check(balance(A) == bank5 - 200000, 'scheduled pending payment leaves the source account once')
    check(query('select type from transactions where id=%s', (sched['result'],))[0][0] == 'loan_payment_pending', 'schedule posts a pending payment, not a transfer or expense')
    check(query('select count(*) from transactions where source=%s and type=%s and description like %s', ('recurring', 'expense', '%Education loan%'))[0][0] == 0, 'schedule never fabricates interest expenses')
    sa = allocate(sched_rep[0], 150000, 50000)
    check(sa['ok'] and balance(LA) == loan5 + 150000 and balance(A) == bank5 - 200000, 'scheduled repayment can be reconciled without repeating the cash')
    ended = rpc('set_recurrence_status', (rule['result'], 'ended'))
    check(ended['ok'], 'schedule can be ended through the existing recurrence controls')
    again_rule = rpc('create_loan_emi_rule', (str(uuid.uuid4()), LOAN, A, 210000, 'monthly', next_day, False, None))
    check(again_rule['ok'], 'ending a schedule frees the loan for a new one')

    # Closing a loan blocks new repayments and scheduled postings.
    close = as_user("update loans set status='closed', closed_on=%s where id=%s", (datetime.date.today().isoformat(), LOAN))
    check(close['ok'] and query('select status from loans where id=%s', (LOAN,))[0][0] == 'closed', 'a loan can be closed')
    closed_record = record(LOAN, A, 100000)
    check(not closed_record['ok'] and 'closed' in closed_record['error'], 'closed loans accept no new repayments')
    any_occ = query("select id::text from recurrence_occurrences where rule_id=%s and status='upcoming' order by due_at limit 1", (again_rule['result'],))[0][0]
    closed_post = rpc('confirm_occurrence', (str(uuid.uuid4()), any_occ, None, (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)).isoformat()))
    check(not closed_post['ok'] and 'closed' in closed_post['error'], 'closed loans do not post scheduled installments')
    closed_rule = rpc('create_loan_emi_rule', (str(uuid.uuid4()), LOAN, A, 100000, 'monthly', next_day, False, None))
    check(not closed_rule['ok'] and 'closed' in closed_rule['error'], 'closed loans cannot start a schedule')
    reopen = as_user("update loans set status='active', closed_on=null where id=%s", (LOAN,))
    check(reopen['ok'], 'a loan can be reopened')
    bad_close = as_user("update loans set status='closed' where id=%s", (LOAN,))
    check(not bad_close['ok'], 'closing requires a closing date')

    # Dashboard reconciliation: liabilities are the derived loan accounts.
    total_owed = query("select -coalesce(sum(least(b.balance_paise,0)),0) from account_balances b where b.is_liability")[0][0]
    loan_accounts = query("select -coalesce(sum(b.balance_paise),0) from account_balances b join loans l on l.account_id=b.account_id")[0][0]
    check(total_owed == loan_accounts, 'loan liabilities equal the derived loan account balances')
    lender_row = query("select l.lender_outstanding_paise, -b.balance_paise from loans l join account_balances b on b.account_id=l.account_id where l.id=%s", (LOAN,))[0]
    check(lender_row[0] == 5000000 and lender_row[1] != lender_row[0], 'lender figure and derived outstanding stay separately visible')
    as_user("update loans set lender_outstanding_paise=4200000, lender_verified_on=%s where id=%s", (datetime.date.today().isoformat(), LOAN))
    check(query('select lender_outstanding_paise from loans where id=%s', (LOAN,))[0][0] == 4200000, 'verified outstanding and date can be refreshed')

    # ---------------- Isolation and audit ---------------------------------------
    check(not rpc('record_loan_repayment', (str(uuid.uuid4()), LOAN, A, 100, datetime.datetime.now(datetime.timezone.utc).isoformat()), owner=OTHER)['ok'], 'cross-user repayment rejected')
    check(not rpc('allocate_loan_repayment', (str(uuid.uuid4()), ur['result'], 1, 0), owner=OTHER)['ok'], 'cross-user allocation rejected')
    check(not rpc('create_loan_emi_rule', (str(uuid.uuid4()), LOAN, A, 100, 'monthly', next_day), owner=OTHER)['ok'], 'cross-user schedule rejected')
    check(not rpc('create_loan', (str(uuid.uuid4()), 'Foreign', None, 'other', None, None, None, None, None, open_day, None, None, None, None, None, None, 100, datetime.date.today().isoformat(), LA, None, None), owner=OTHER)['ok'], 'cross-user account link rejected')
    as_user("update loans set status='active', closed_on=null where id=%s", (LOAN,))
    check(as_user('select count(*) from loans', owner=OTHER)['rows'][0][0] == 0, 'loan RLS hides other users')
    check(as_user('select count(*) from loan_repayments', owner=OTHER)['rows'][0][0] == 0, 'repayment RLS hides other users')
    foreign_insert = as_user("insert into loans(user_id,account_id,name,opening_date) values (%s,%s,'Foreign',%s)", (OTHER, LA, open_day))
    check(not foreign_insert['ok'], 'direct loan insert cannot reference another user account')
    hijack = as_user('update loans set name=%s where id=%s returning id', ('Hijack', LOAN), owner=OTHER)
    check(bool(hijack.get('ok')) and hijack['rows'] == [] and query('select name from loans where id=%s', (LOAN,))[0][0] != 'Hijack', 'other user cannot update a loan')
    anon_priv = query("select has_function_privilege('anon','public.create_loan(uuid,text,text,public.loan_kind,text,bigint,bigint,numeric,public.loan_rate_type,date,date,bigint,public.recurrence_frequency,date,date,text,bigint,date,uuid,text,text)','execute')")[0][0]
    check(not anon_priv, 'anonymous role cannot execute loan RPCs')
    check(query("select has_table_privilege('authenticated','public.loan_repayments','insert')")[0][0] is False, 'clients cannot write repayment metadata directly')
    check(query("select pg_get_constraintdef(oid) like '%allocate_loan_repayment%' from pg_constraint where conname='ledger_requests_kind_check'")[0][0], 'idempotency registry accepts the new operation kinds')

    audit_counts = {t: query('select count(*) from audit_logs where table_name=%s', (t,))[0][0] for t in ('loans', 'loan_repayments')}
    check(audit_counts['loans'] > 0 and audit_counts['loan_repayments'] > 0, 'loans and repayments are audited')

    # ---------------- Idempotency and concurrency --------------------------------
    req = str(uuid.uuid4())
    first = rpc('create_loan', (req, 'Idempotent loan', 'Bank', 'other', None, None, None, None, None, open_day, None, None, None, None, None, None, 250000, datetime.date.today().isoformat(), None, 'Idempotent account', None))
    second = rpc('create_loan', (req, 'Idempotent loan', 'Bank', 'other', None, None, None, None, None, open_day, None, None, None, None, None, None, 250000, datetime.date.today().isoformat(), None, 'Idempotent account', None))
    check(first['ok'] and second['ok'] and first['result'] == second['result'], 'retrying create_loan returns the same loan')
    check(query("select count(*) from loans where user_id=%s and name='Idempotent loan'", (OWNER,))[0][0] == 1, 'create_loan retry creates one loan')
    conflict = rpc('create_loan', (req, 'Different name', 'Bank', 'other', None, None, None, None, None, open_day, None, None, None, None, None, None, 250000, datetime.date.today().isoformat(), None, 'Idempotent account', None))
    check(not conflict['ok'] and 'different operation' in conflict['error'], 'a reused request id with another payload is rejected')

    IDL = first['result']
    dup_req = str(uuid.uuid4())
    dup_at = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=2)).isoformat()
    ops = [('record_loan_repayment', (dup_req, IDL, A, 40000, dup_at, 'parallel')),
           ('record_loan_repayment', (dup_req, IDL, A, 40000, dup_at, 'parallel'))]
    rs = parallel(ops)
    check(all(x['ok'] for x in rs) and len(set(x['result'] for x in rs)) == 1, 'concurrent identical repayments return one record')
    check(query("select count(*) from loan_repayments where loan_id=%s and note='parallel'", (IDL,))[0][0] == 1, 'concurrent retries create one repayment')
    check(query("select count(*) from transactions t join loan_repayments lr on lr.transaction_id=t.id where lr.loan_id=%s and t.description='parallel'", (IDL,))[0][0] == 1, 'concurrent retries create one pending payment')
    check(query("select count(*) from transactions where source=%s and type=%s and description='parallel'", ('manual', 'loan_payment_pending'))[0][0] == 1, 'concurrent retries create one pending cash row')

    # ---------------- Global invariants ------------------------------------------
    check(query("select count(*) from loan_repayments where principal_paise+interest_paise+fee_paise+unallocated_paise<>amount_paise")[0][0] == 0, 'repayment splits including pending amounts always add up')
    check(query("select count(*) from loan_repayments where (transaction_id is not null) <> (status='unallocated' or principal_paise>0)")[0][0] == 0, 'repayment legs match the recorded split')
    check(query("select count(*) from loan_repayments where status='unallocated' and (principal_paise<>0 or unallocated_paise<>amount_paise)")[0][0] == 0, 'pending repayments never claim principal')
    check(query("select count(*) from loan_repayments where status='allocated' and unallocated_paise<>0")[0][0] == 0, 'allocated repayments have no pending remainder')
    check(query("select count(*) from transactions t where t.type='loan_payment_pending' and t.status='posted' and "
                "(select count(*) from transaction_entries e where e.transaction_id=t.id)<>1")[0][0] == 0, 'pending payments have exactly one entry')
    check(query("select count(*) from transaction_entries e join transactions t on t.id=e.transaction_id "
                "where t.type='loan_payment_pending' and t.status='posted' and e.amount_paise>=0")[0][0] == 0, 'pending payments only ever pay out')
    check(query("select count(*) from transactions t where not exists (select 1 from transaction_entries e where e.transaction_id=t.id)")[0][0] == 0, 'no partial ledger headers')
    check(query("select bool_and(b.balance_paise=(select coalesce(sum(e.amount_paise),0) from transaction_entries e join transactions t on t.id=e.transaction_id where e.account_id=b.account_id and t.status='posted' and t.occurred_at <= now())) from account_balances b")[0][0], 'derived balances reconcile')
    check(query("select count(*) from loans l join account_balances b on b.account_id=l.account_id where b.balance_paise > 0")[0][0] == 0, 'no loan account has flipped into an asset')
    check(query("select count(*) from (select loan_id from recurrence_rules where loan_id is not null and status<>'ended' group by loan_id having count(*)>1) x")[0][0] == 0, 'at most one live schedule per loan')

    print(f'RESULT: {len(PASS)} checks passed; isolated local PostgreSQL, not operational Supabase')
finally:
    with admin.cursor() as cur:
        cur.execute('select pg_terminate_backend(pid) from pg_stat_activity where datname=%s', (DB,))
        cur.execute(sql.SQL('drop database {}').format(sql.Identifier(DB)))
    admin.close()
