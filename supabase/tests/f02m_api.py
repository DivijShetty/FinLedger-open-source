#!/usr/bin/env python3
"""F02-M-A API-level authorization tests against an ISOLATED LOCAL Supabase stack.

Run only against a local stack created with `supabase start` from a scratch
project containing the seven migrations. Never point this at the operational
project or any hosted deployment.

Required environment (values from `supabase status`; none are printed):
  SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET
Optional:
  SUPABASE_API_URL (default http://127.0.0.1:54321)
  SUPABASE_DB_DSN  (default postgresql://postgres:postgres@127.0.0.1:54322/postgres)

Classification: "ok" = 2xx with data, "empty" = 2xx with an empty set
(RLS filtered, not rejected), "rejected" = 4xx/5xx error response.
"""
import base64
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.request
import uuid

import psycopg2

API = os.environ.get("SUPABASE_API_URL", "http://127.0.0.1:54321").rstrip("/")
ANON = os.environ["SUPABASE_ANON_KEY"]
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
SECRET = os.environ["SUPABASE_JWT_SECRET"]
DSN = os.environ.get("SUPABASE_DB_DSN", "postgresql://postgres:postgres@127.0.0.1:54322/postgres")
SUFFIX = uuid.uuid4().hex[:8]
PASSWORD = "Synthetic-pass-123"
PASS = []


def http(method, path, token=None, key=None, body=None, prefer=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("apikey", key or ANON)
    if token:
        req.add_header("Authorization", "Bearer " + token)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if prefer:
        req.add_header("Prefer", prefer)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return e.code, parsed


def sql(q, args=()):
    with psycopg2.connect(DSN) as c:
        with c.cursor() as cur:
            cur.execute(q, args)
            return cur.fetchall() if cur.description else []


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    PASS.append(label)
    print("PASS:", label)


def brief(body):
    if isinstance(body, dict):
        return str(body.get("code") or body.get("message") or "")[:80]
    if isinstance(body, str):
        return body[:80]
    return ""


def expect_ok(label, status, body):
    check(200 <= status < 300 and body not in (None, []), f"{label} [ok HTTP {status}]")


def expect_empty(label, status, body):
    check(200 <= status < 300 and body == [], f"{label} [empty set HTTP {status}]")


def expect_rejected(label, status, body):
    check(status >= 400, f"{label} [rejected HTTP {status} {brief(body)}]")


def b64u(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def craft(sub, exp_offset=-120):
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "sub": sub, "role": "authenticated", "aud": "authenticated",
        "iat": int(time.time()) - 300, "exp": int(time.time()) + exp_offset,
        "iss": "supabase-local",
    }
    seg = b64u(json.dumps(header, separators=(",", ":")).encode()) + "." + \
        b64u(json.dumps(payload, separators=(",", ":")).encode())
    sig = b64u(hmac.new(SECRET.encode(), seg.encode(), hashlib.sha256).digest())
    return seg + "." + sig


def create_user(email, confirm=True):
    status, body = http("POST", "/auth/v1/admin/users", token=SERVICE,
                        body={"email": email, "password": PASSWORD, "email_confirm": confirm})
    check(status in (200, 201), f"admin created synthetic user ({status})")
    return body["id"]


def sign_in(email):
    return http("POST", "/auth/v1/token?grant_type=password", body={"email": email, "password": PASSWORD})


def token_or_fail(email):
    status, body = sign_in(email)
    check(status == 200 and body.get("access_token"), f"password grant issued a token ({status})")
    return body["access_token"]


def mode(value):
    sql("update app_config set registration_mode=%s", (value,))


def rpc(token, name, args=None):
    return http("POST", f"/rest/v1/rpc/{name}", token=token, body=args or {})


# ---------------------------------------------------------------- fixtures
# F02-S revoked anon table grants outright, so unauthenticated reads now fail
# with an HTTP permission error instead of an RLS-filtered empty 200.
sql("update app_config set registration_mode='single_owner'")
A_EMAIL, B_EMAIL = f"api-a-{SUFFIX}@example.test", f"api-b-{SUFFIX}@example.test"
sql("insert into app_allowlist(email) values (%s),(%s)", (A_EMAIL, B_EMAIL))
A = create_user(A_EMAIL)
B = create_user(B_EMAIL)
TA, TB = token_or_fail(A_EMAIL), token_or_fail(B_EMAIL)

status, body = http("GET", "/rest/v1/profiles?select=id", token=TA)
expect_ok("valid token reads own profile", status, body)
check([r["id"] for r in body] == [A], "profile row belongs to the signed-in user")

status, body = rpc(TA, "create_account", {
    "p_request_id": str(uuid.uuid4()), "p_name": "API A Bank", "p_type": "bank_savings",
    "p_opening_date": "2026-12-01", "p_opening_balance_paise": 100000})
expect_ok("A creates an account over REST RPC", status, body)
ACC_A = body
status, body = rpc(TB, "create_account", {
    "p_request_id": str(uuid.uuid4()), "p_name": "API B Cash", "p_type": "cash",
    "p_opening_date": "2026-12-01", "p_opening_balance_paise": 50000})
expect_ok("B creates an account over REST RPC", status, body)
ACC_B = body

CAT_A = sql("select id from categories where user_id=%s and kind='expense' limit 1", (A,))[0][0]
CAT_B = sql("select id from categories where user_id=%s and kind='expense' limit 1", (B,))[0][0]
status, TX_A = rpc(TA, "post_transaction", {
    "p_request_id": str(uuid.uuid4()), "p_type": "expense",
    "p_occurred_at": "2026-12-02T12:00:00+05:30",
    "p_entries": [{"account_id": ACC_A, "amount_paise": -2000}], "p_category_id": CAT_A})
expect_ok("A posts an expense over REST RPC", status, TX_A)

# ---------------------------------------------------------------- 1. tokens
# First prove the real GoTrue two-step confirmation path: admin creates an
# unconfirmed user, then confirms it. Only the confirmation transition may
# provision (this is the behaviour F02-M-A restores).
K_EMAIL = f"api-late-{SUFFIX}@example.test"
sql("insert into app_allowlist(email) values (%s)", (K_EMAIL,))
status, body = http("POST", "/auth/v1/admin/users", token=SERVICE,
                    body={"email": K_EMAIL, "password": PASSWORD, "email_confirm": False})
check(status in (200, 201), "admin created an unconfirmed synthetic user")
K = body["id"]
check(sql("select count(*) from profiles where id=%s", (K,))[0][0] == 0 and
      sql("select count(*) from app_memberships where user_id=%s", (K,))[0][0] == 0,
      "unconfirmed sign-up is not provisioned")
status, body = http("PUT", f"/auth/v1/admin/users/{K}", token=SERVICE, body={"email_confirm": True})
check(status == 200, f"admin confirms the synthetic user (HTTP {status})")
check(sql("select count(*) from profiles where id=%s", (K,))[0][0] == 1 and
      sql("select status from app_memberships where user_id=%s", (K,))[0][0] == 'active' and
      sql("select count(*) from categories where user_id=%s", (K,))[0][0] == 20,
      "confirmation transition provisions profile, membership and one category set")
TK = token_or_fail(K_EMAIL)
status, body = http("GET", "/rest/v1/profiles?select=id", token=TK)
check(status == 200 and [r["id"] for r in body] == [K],
      "late-confirmed user can read their own profile")
check(sql("select has_function_privilege('supabase_auth_admin','private.handle_new_user()','execute')")[0][0] and
      sql("select has_function_privilege('supabase_auth_admin','private.handle_confirmed_user()','execute')")[0][0] and
      not sql("select has_schema_privilege('supabase_auth_admin','private','usage')")[0][0],
      "auth triggers keep execute without broad private schema usage (SECURITY DEFINER)")

bad = TA[:-6] + "AAAAAA"
status, body = http("GET", "/rest/v1/profiles?select=id", token=bad)
expect_rejected("invalid JWT signature is rejected", status, body)

status, body = http("GET", "/rest/v1/profiles?select=id", token=craft(A))
expect_rejected("expired JWT is rejected", status, body)

status, body = http("GET", "/rest/v1/accounts", key=ANON)
expect_rejected("unauthenticated (anon key only) table read is privilege-denied (F02-S)", status, body)
status, body = http("POST", "/rest/v1/accounts", key=ANON,
                    body={"name": "Anon", "type": "cash", "opening_date": "2026-12-01",
                          "user_id": A})
expect_rejected("unauthenticated (anon key only) table insert is rejected", status, body)
status, body = rpc(None, "ensure_profile")
expect_rejected("unauthenticated RPC call is rejected", status, body)

# ---------------------------------------------------------------- 2. cross-user REST
status, body = http("GET", f"/rest/v1/accounts?select=id&id=eq.{ACC_A}", token=TB)
expect_empty("B's REST read of A's account returns no visible rows", status, body)

status, body = http("PATCH", f"/rest/v1/accounts?id=eq.{ACC_A}", token=TB,
                    body={"name": "hijacked"}, prefer="return=representation")
expect_empty("B's REST update of A's account matches zero rows", status, body)
check(sql("select name from accounts where id=%s", (ACC_A,))[0][0] == "API A Bank",
      "A's account name is unchanged after B's REST update")

status, _ = http("DELETE", f"/rest/v1/accounts?id=eq.{ACC_A}", token=TB)
check(status in (200, 204) and sql("select count(*) from accounts where id=%s", (ACC_A,))[0][0] == 1,
      f"B's REST delete of A's account deletes nothing (HTTP {status})")

status, body = http("POST", "/rest/v1/accounts", token=TB,
                    body={"user_id": A, "name": "Sneaky", "type": "cash", "opening_date": "2026-12-01"})
expect_rejected("B's REST insert of an A-owned account is rejected", status, body)

status, body = http("GET", f"/rest/v1/transactions?select=id&id=eq.{TX_A}", token=TB)
expect_empty("B's REST read of A's transaction returns no visible rows", status, body)

# ---------------------------------------------------------------- 3. cross-user RPC
before = sql("select count(*) from transactions")[0][0]
status, body = rpc(TB, "post_transaction", {
    "p_request_id": str(uuid.uuid4()), "p_type": "expense",
    "p_occurred_at": "2026-12-02T12:00:00+05:30",
    "p_entries": [{"account_id": ACC_A, "amount_paise": -500}], "p_category_id": CAT_B})
expect_rejected("B's RPC posting into A's account is rejected", status, body)
status, body = rpc(TB, "update_transaction", {
    "p_request_id": str(uuid.uuid4()), "p_id": TX_A,
    "p_occurred_at": "2026-12-02T12:00:00+05:30",
    "p_entries": [{"account_id": ACC_B, "amount_paise": -100}], "p_category_id": CAT_B})
expect_rejected("B's RPC edit of A's transaction is rejected", status, body)
status, body = rpc(TB, "void_transaction", {"p_request_id": str(uuid.uuid4()), "p_id": TX_A})
expect_rejected("B's RPC void of A's transaction is rejected", status, body)
check(sql("select count(*) from transactions")[0][0] == before,
      "rejected cross-user RPCs created no rows")

# ---------------------------------------------------------------- 4. suspension with a valid token
sql("update app_memberships set status='disabled', disabled_at=now() where user_id=%s", (B,))
status, body = http("GET", "/auth/v1/user", token=TB)
check(status == 200 and body.get("id") == B, "suspended user's token is still a valid identity")
status, body = http("GET", "/rest/v1/accounts", token=TB)
expect_empty("suspended member's REST read returns no rows", status, body)
status, body = rpc(TB, "access_state")
expect_ok("suspended member access_state responds", status, body)
check(body == "disabled", f"access_state reports disabled (got {body})")
status, body = rpc(TB, "ensure_profile")
check(status == 200 and body is False, f"ensure_profile returns false for suspended member (HTTP {status})")
status, body = rpc(TB, "post_transaction", {
    "p_request_id": str(uuid.uuid4()), "p_type": "expense",
    "p_occurred_at": "2026-12-02T12:00:00+05:30",
    "p_entries": [{"account_id": ACC_B, "amount_paise": -100}], "p_category_id": CAT_B})
expect_rejected("suspended member's RPC write is rejected", status, body)
sql("update app_memberships set status='active', disabled_at=null where user_id=%s", (B,))
status, body = http("GET", "/rest/v1/accounts", token=TB)
check(status == 200 and len(body) == 1, "re-enabled member regains REST access")

# ---------------------------------------------------------------- 5. direct ledger writes
status, body = http("POST", "/rest/v1/transactions", token=TA,
                    body={"user_id": A, "type": "expense", "occurred_at": "2026-12-02T12:00:00+05:30"})
expect_rejected("direct REST insert into transactions is rejected", status, body)
status, body = http("PATCH", f"/rest/v1/transactions?id=eq.{TX_A}", token=TA, body={"description": "x"})
expect_rejected("direct REST update of transactions is rejected", status, body)
status, body = http("DELETE", f"/rest/v1/transaction_entries?transaction_id=eq.{TX_A}", token=TA)
expect_rejected("direct REST delete of transaction entries is rejected", status, body)
check(sql("select count(*) from transaction_entries where transaction_id=%s", (TX_A,))[0][0] == 1,
      "ledger entries remain after direct-write attempts")

# ---------------------------------------------------------------- 6. registration modes
mode("closed")
E_EMAIL = f"api-closed-{SUFFIX}@example.test"
E = create_user(E_EMAIL)
TE = token_or_fail(E_EMAIL)
status, body = rpc(TE, "ensure_profile")
check(status == 200 and body is False, "closed mode refuses provisioning")
status, body = rpc(TE, "access_state")
check(body == "registration_closed", f"closed mode access_state (got {body})")
status, body = http("GET", "/rest/v1/profiles?select=id", token=TE)
expect_empty("closed-mode newcomer sees no profile rows", status, body)
status, body = http("POST", "/rest/v1/accounts", token=TE,
                    body={"user_id": E, "name": "Nope", "type": "cash", "opening_date": "2026-12-01"})
expect_rejected("closed-mode newcomer's REST insert is rejected", status, body)

mode("invite")
F_EMAIL = f"api-invite-{SUFFIX}@example.test"
sql("insert into invites(email, expires_at) values (%s, now() + interval '1 day')", (F_EMAIL,))
F = create_user(F_EMAIL)
TF = token_or_fail(F_EMAIL)
status, body = rpc(TF, "access_state")
check(body == "active", f"invited user is active (got {body})")
check(sql("select consumed_at from invites where email=%s", (F_EMAIL,))[0][0] is not None,
      "invite consumed through the API path")
G_EMAIL = f"api-noinvite-{SUFFIX}@example.test"
G = create_user(G_EMAIL)
TG = token_or_fail(G_EMAIL)
status, body = rpc(TG, "ensure_profile")
check(status == 200 and body is False, "invite mode refuses a user without an invite")
status, body = rpc(TG, "access_state")
check(body == "invite_required", f"invite mode access_state (got {body})")

mode("public")
I_EMAIL = f"api-public-{SUFFIX}@example.test"
I = create_user(I_EMAIL)
TI = token_or_fail(I_EMAIL)
status, body = rpc(TI, "access_state")
check(body == "active", f"public mode admits a confirmed user (got {body})")
H_EMAIL = f"api-unconfirmed-{SUFFIX}@example.test"
create_user(H_EMAIL, confirm=False)
status, body = sign_in(H_EMAIL)
expect_rejected("unconfirmed user cannot obtain a session token", status, body)
mode("single_owner")

# ---------------------------------------------------------------- 7. protected tables
for table in ("app_config", "app_memberships", "invites"):
    status, body = http("GET", f"/rest/v1/{table}?select=*", token=TA)
    expect_rejected(f"authenticated REST read of {table} is rejected", status, body)
status, body = http("PATCH", "/rest/v1/app_config?id=not.is.null", token=TA,
                    body={"registration_mode": "public"})
expect_rejected("authenticated mode change through REST is rejected", status, body)
check(sql("select registration_mode from app_config")[0][0] == "single_owner",
      "registration mode unchanged after rejected client update")
status, body = http("PATCH", "/rest/v1/app_memberships?user_id=eq." + A, token=TA,
                    body={"status": "disabled"})
expect_rejected("authenticated membership self-modification is rejected", status, body)
for fn, args in (("registration_mode", None),
                 ("can_register", {"p_uid": A}),
                 ("provision_user", {"p_uid": A}),
                 ("access_granted", None)):
    status, body = rpc(TA, fn, args)
    expect_rejected(f"private.{fn} is not exposed through REST RPC", status, body)

print(f"RESULT: {len(PASS)} API checks passed against isolated local Supabase")
