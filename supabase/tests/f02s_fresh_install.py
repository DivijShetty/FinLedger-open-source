#!/usr/bin/env python3
"""F02-S fresh-installation verification against an ISOLATED LOCAL Supabase stack.

Run only against a local stack immediately after `supabase db reset` from a
scratch project containing all eight migrations. Proves the documented
self-hosting sequence end to end: fail-closed first run, administrator
admission through the allowlist, real GoTrue provisioning, onboarding, the
ordinary ledger surface, invites, and cross-user isolation. Synthetic records
only; never point this at the operational project.

Required environment (values from `supabase status`; none are printed):
  SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET
Optional:
  SUPABASE_API_URL (default http://127.0.0.1:54321)
  SUPABASE_DB_DSN  (default postgresql://postgres:postgres@127.0.0.1:54322/postgres)
"""
import json
import os
import urllib.error
import urllib.request
import uuid

import psycopg2

API = os.environ.get("SUPABASE_API_URL", "http://127.0.0.1:54321").rstrip("/")
ANON = os.environ["SUPABASE_ANON_KEY"]
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
DSN = os.environ.get("SUPABASE_DB_DSN", "postgresql://postgres:postgres@127.0.0.1:54322/postgres")
SUFFIX = uuid.uuid4().hex[:8]
PASSWORD = "Synthetic-pass-123"
PASS = []


def http(method, path, token=None, key=None, body=None, prefer=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("apikey", key or ANON)
    req.add_header("Authorization", f"Bearer {token or key or ANON}")
    req.add_header("Content-Type", "application/json")
    if prefer:
        req.add_header("Prefer", prefer)
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read().decode()
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = raw
        return e.code, payload


def sql(q, args=()):
    with psycopg2.connect(DSN) as c:
        with c.cursor() as cur:
            cur.execute(q, args) if args else cur.execute(q)
            return cur.fetchall() if cur.description else []


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    PASS.append(label)
    print("PASS:", label)


def expect_ok(label, status, body):
    check(200 <= status < 300, f"{label} [ok HTTP {status}]")


def expect_empty(label, status, body):
    check(status == 200 and body == [], f"{label} [empty HTTP {status}]")


def expect_rejected(label, status, body):
    check(status >= 400, f"{label} [rejected HTTP {status}]")


def create_user(email, confirm=True):
    status, body = http("POST", "/auth/v1/admin/users", token=SERVICE,
                        body={"email": email, "password": PASSWORD, "email_confirm": confirm})
    check(status in (200, 201), f"admin created synthetic user {email} ({status})")
    return body["id"]


def token(email):
    status, body = http("POST", "/auth/v1/token?grant_type=password",
                        body={"email": email, "password": PASSWORD})
    check(status == 200 and body.get("access_token"), f"password grant for {email} ({status})")
    return body["access_token"]


def rpc(tok, name, args=None):
    return http("POST", f"/rest/v1/rpc/{name}", token=tok, body=args or {})


# ---------------------------------------------------------------- fresh state
check(sql("select registration_mode from app_config")[0][0] == 'single_owner',
      "fresh install starts in single_owner mode")
check(sql("""select (select count(*) from profiles),(select count(*) from app_memberships),
             (select count(*) from accounts),(select count(*) from categories),
             (select count(*) from transactions),(select count(*) from invites)""")[0] == (0, 0, 0, 0, 0, 0),
      "fresh install holds no profiles, memberships, accounts, categories, transactions or invites")
check(sql("""select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
             where n.nspname in ('public','private') and p.prokind='f'
               and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a
                    where a.grantee=0 and a.privilege_type='EXECUTE'))""")[0][0] == 0,
      "fresh install leaves no PUBLIC-executable function")
status, body = http("GET", "/rest/v1/accounts")
expect_rejected("fresh install refuses anonymous table reads", status, body)
status, body = rpc(None, "ensure_profile")
expect_rejected("fresh install refuses anonymous provisioning calls", status, body)

# ---------------------------------------------------------------- fail closed
STRANGER_EMAIL = f"fresh-stranger-{SUFFIX}@example.test"
S = create_user(STRANGER_EMAIL)
check(sql("select count(*) from profiles where id=%s", (S,))[0][0] == 0,
      "unadmitted confirmed user is not provisioned")
check(sql("select count(*) from app_memberships where user_id=%s", (S,))[0][0] == 0,
      "unadmitted confirmed user gets no membership")
TS = token(STRANGER_EMAIL)
status, body = rpc(TS, "ensure_profile")
check(status == 200 and body is False, "ensure_profile refuses the unadmitted user")
status, body = rpc(TS, "access_state")
check(body == "registration_closed", f"stranger access_state is registration_closed (got {body})")
status, body = http("GET", "/rest/v1/accounts", token=TS)
expect_empty("stranger sees no accounts", status, body)
status, body = http("POST", "/rest/v1/accounts", token=TS,
                    body={"name": "Nope", "type": "cash", "opening_date": "2026-12-01"})
expect_rejected("stranger cannot create accounts directly", status, body)

# ---------------------------------------------------------------- owner admission
OWNER_EMAIL = f"fresh-owner-{SUFFIX}@example.test"
sql("insert into app_allowlist(email) values (%s)", (OWNER_EMAIL,))
O = create_user(OWNER_EMAIL)
check(sql("select count(*) from profiles where id=%s", (O,))[0][0] == 1,
      "allowlisted owner is provisioned on first confirmation")
check(sql("select status, admitted_via from app_memberships where user_id=%s", (O,))[0] ==
      ('active', 'single_owner'), "owner membership is active via single_owner admission")
check(sql("select count(*) from categories where user_id=%s", (O,))[0][0] == 20,
      "owner receives exactly one default category set")
check(sql("select count(*) from user_preferences where user_id=%s", (O,))[0][0] == 1,
      "owner receives a preferences row")
check(sql("select onboarding_completed_at from profiles where id=%s", (O,))[0][0] is None,
      "owner still needs onboarding")
TO = token(OWNER_EMAIL)
status, body = rpc(TO, "ensure_profile")
check(status == 200 and body is True, "owner provisioning is idempotent")
status, body = rpc(TO, "access_state")
check(body == "active", f"owner access_state is active (got {body})")
status, body = http("GET", "/rest/v1/profiles?select=id", token=TO)
check(status == 200 and [r["id"] for r in body] == [O], "owner reads only their own profile")

# ---------------------------------------------------------------- onboarding + ledger
status, body = rpc(TO, "complete_onboarding", {
    "p_display_name": "Fresh Owner",
    "p_accounts": [
        {"name": "Owner Bank", "type": "bank_savings", "institution": "Local Bank",
         "opening_date": "2026-12-01", "opening_balance_paise": 1000000},
        {"name": "Owner Cash", "type": "cash", "opening_date": "2026-12-01",
         "opening_balance_paise": 0},
    ]})
expect_ok("owner completes onboarding over the RPC surface", status, body)
check(sql("select onboarding_completed_at is not null from profiles where id=%s", (O,))[0][0],
      "onboarding timestamp recorded")
accounts = {r[0]: r[1] for r in sql("select name, id from accounts where user_id=%s", (O,))}
check(set(accounts) == {"Owner Bank", "Owner Cash"}, "onboarding created exactly two accounts")
BANK, CASH = accounts["Owner Bank"], accounts["Owner Cash"]
balances = {r[0]: r[1] for r in sql("select account_id, balance_paise from account_balances")}
check(balances == {BANK: 1000000, CASH: 0}, "opening balances are derived correctly")

CAT_EXP = sql("select id from categories where user_id=%s and kind='expense' order by id limit 1", (O,))[0][0]
CAT_INC = sql("select id from categories where user_id=%s and kind='income' order by id limit 1", (O,))[0][0]


def post(kind, entries, category=None, refund_of=None):
    return rpc(TO, "post_transaction", {
        "p_request_id": str(uuid.uuid4()), "p_type": kind,
        "p_occurred_at": "2026-12-02T12:00:00+05:30",
        "p_entries": entries, "p_category_id": category, "p_refund_of_id": refund_of})


status, body = post("expense", [{"account_id": BANK, "amount_paise": -25000}], CAT_EXP)
expect_ok("owner posts an expense", status, body)
EXPENSE = body
status, body = post("income", [{"account_id": CASH, "amount_paise": 50000}], CAT_INC)
expect_ok("owner posts income", status, body)
status, body = post("transfer", [{"account_id": BANK, "amount_paise": -20000},
                                 {"account_id": CASH, "amount_paise": 20000}])
expect_ok("owner transfers between accounts", status, body)
status, body = post("refund", [{"account_id": BANK, "amount_paise": 5000}], CAT_EXP, EXPENSE)
expect_ok("owner refunds part of the expense", status, body)
status, body = post("refund", [{"account_id": BANK, "amount_paise": 25000}], CAT_EXP, EXPENSE)
expect_rejected("refund above the original expense is rejected", status, body)
balances = {r[0]: r[1] for r in sql("select account_id, balance_paise from account_balances")}
check(balances == {BANK: 960000, CASH: 70000}, "balances reflect every accepted ledger operation")
status, body = http("POST", "/rest/v1/transactions", token=TO,
                    body={"type": "expense", "occurred_at": "2026-12-02T12:00:00+05:30"})
expect_rejected("direct ledger insert is rejected (RPC only)", status, body)
status, body = http("GET", "/rest/v1/account_balances?select=account_id,balance_paise", token=TO)
check(status == 200 and len(body) == 2, "owner reads both derived balances over REST")

# ---------------------------------------------------------------- invite + isolation
sql("update app_config set registration_mode='invite'")
B_EMAIL = f"fresh-invite-{SUFFIX}@example.test"
sql("insert into invites(email, expires_at) values (%s, now() + interval '1 day')", (B_EMAIL,))
B = create_user(B_EMAIL)
check(sql("select status, admitted_via from app_memberships where user_id=%s", (B,))[0] ==
      ('active', 'invite'), "invited user is admitted through the invite")
check(sql("select consumed_at is not null from invites where email=%s", (B_EMAIL,))[0][0],
      "invite is consumed exactly once")
TB = token(B_EMAIL)
status, body = http("GET", "/rest/v1/accounts", token=TB)
expect_empty("second user sees no owner accounts", status, body)
status, body = http("GET", f"/rest/v1/accounts?select=id&id=eq.{BANK}", token=TB)
expect_empty("second user cannot read the owner's account by id", status, body)
status, body = rpc(TB, "post_transaction", {
    "p_request_id": str(uuid.uuid4()), "p_type": "expense",
    "p_occurred_at": "2026-12-02T12:00:00+05:30",
    "p_entries": [{"account_id": BANK, "amount_paise": -500}], "p_category_id": CAT_EXP})
expect_rejected("second user cannot post into the owner's account", status, body)
status, body = rpc(TB, "create_account", {
    "p_request_id": str(uuid.uuid4()), "p_name": "Second Cash", "p_type": "cash",
    "p_opening_date": "2026-12-01", "p_opening_balance_paise": 30000})
expect_ok("second user creates their own account", status, body)
B_ACC = body
B_CAT = sql("select id from categories where user_id=%s and kind='expense' order by id limit 1", (B,))[0][0]
status, body = rpc(TB, "post_transaction", {
    "p_request_id": str(uuid.uuid4()), "p_type": "expense",
    "p_occurred_at": "2026-12-02T12:00:00+05:30",
    "p_entries": [{"account_id": B_ACC, "amount_paise": -1000}], "p_category_id": B_CAT})
expect_ok("second user posts against their own account", status, body)
check(sql("select balance_paise from account_balances where account_id=%s", (BANK,))[0][0] == 960000,
      "owner balance is untouched by the second user")
check(sql("select count(*) from account_balances where account_id=%s", (B_ACC,))[0][0] == 1 and
      sql("select balance_paise from account_balances where account_id=%s", (B_ACC,))[0][0] == 29000,
      "second user balance reflects only their own posting")
check(sql("select (select count(*) from profiles),(select count(*) from app_memberships)")[0] == (2, 2),
      "fresh installation ends with exactly the two admitted users")

print(f"RESULT: {len(PASS)} checks passed; fresh-install verification on isolated local Supabase")
