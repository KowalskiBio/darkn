#!/bin/bash
# Browser-mode auth end-to-end smoke test.
#
# Starts a private darkn-server with a fixture login file and shared account
# SQLite DB, then exercises login, per-user project isolation, sessions,
# logout, rate limiting, seeding, and legacy migration over real HTTP.
#
# Run from the repo root (or anywhere):
#   bash scripts/e2e-auth.sh
#
# This is intentionally NOT part of CI: it needs a built server binary and
# local curl/python3/sqlite support.
set -uo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d "${TMPDIR:-/tmp}/darkn-auth-e2e.XXXXXX")
PORT=$(python3 - <<'PY'
import socket
sock = socket.socket()
sock.bind(("127.0.0.1", 0))
print(sock.getsockname()[1])
sock.close()
PY
)
BASE="http://127.0.0.1:${PORT}"
ALICE_HASH='$argon2id$v=19$m=19456,t=2,p=1$ZGFya24tZHVtbXktc2FsdA$xE5cq2tuI8OGhYPCzSn2vr9bkO1ysr87yNwcoWZs5aQ'
SHARED_HASH='$argon2id$v=19$m=19456,t=2,p=1$ZGFya24tZHVtbXktc2FsdA$KCXzT/HmtPsiANrfgyhL3Orz5vcWmAbmVSsnUY7/qno'

# Per-user storage dirs are `u-<sha256("login:<name>"|"bioscom:<uid>")[0:32]>`.
storage_dir() {
  python3 -c 'import hashlib,sys; print("u-" + hashlib.sha256((sys.argv[1] + ":" + sys.argv[2]).encode()).hexdigest()[:32])' "$1" "$2"
}
ALICE_DIR=$(storage_dir login alice)
SHARED_DIR=$(storage_dir bioscom uid-7)

pass=0
fail=0
check() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    echo "PASS  $label"
    pass=$((pass + 1))
  else
    echo "FAIL  $label"
    fail=$((fail + 1))
  fi
}

json_value() {
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$1" "$2"
}

mkdir -p "$TMP/data/projects" "$TMP/dist"
printf '%s\n' '<!doctype html><title>darkn</title>' > "$TMP/dist/index.html"
printf '%s\n' '{}' > "$TMP/data/projects/legacy.json"
printf 'alice %s\n' "$ALICE_HASH" > "$TMP/logins"

python3 - "$TMP/bioscom.db" "$SHARED_HASH" <<'PY'
import sqlite3
import sys

conn = sqlite3.connect(sys.argv[1])
conn.execute(
    "CREATE TABLE users("
    "uid TEXT, email TEXT, name TEXT, password_hash TEXT, hash_version TEXT)"
)
conn.execute(
    "INSERT INTO users VALUES(?, ?, ?, ?, 'argon2id')",
    ("uid-7", "shared@example.com", "Shared User", sys.argv[2]),
)
# Two uids sharing one e-mail exercise the ambiguous-identifier path.
conn.execute(
    "INSERT INTO users VALUES(?, ?, ?, ?, 'argon2id')",
    ("uid-8", "ambiguous@example.com", "Ambiguous One", sys.argv[2]),
)
conn.execute(
    "INSERT INTO users VALUES(?, ?, ?, ?, 'argon2id')",
    ("uid-9", "ambiguous@example.com", "Ambiguous Two", sys.argv[2]),
)
conn.commit()
conn.close()
PY

echo "building darkn-server…"
if ! (cd "$ROOT/src-tauri" && cargo build -p darkn-server >/dev/null); then
  echo "FAIL  cargo build -p darkn-server"
  exit 1
fi

(
  cd "$ROOT"
  DARKN_PORT="$PORT" \
  DARKN_DATA_DIR="$TMP/data" \
  DARKN_DIST_DIR="$TMP/dist" \
  DARKN_R_SCRIPT="$ROOT/r/darkn.R" \
  DARKN_LOGINS="$TMP/logins" \
  DARKN_BIOSCOM_DB="$TMP/bioscom.db" \
  DARKN_SESSION_DB="$TMP/data/sessions.db" \
    "$ROOT/src-tauri/target/debug/darkn-server"
) >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

ready=0
for _ in $(seq 1 100); do
  if curl -fsS "$BASE/api/ping" >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  sleep 0.1
done
if [ "$ready" -ne 1 ]; then
  echo "FAIL  server did not become ready"
  cat "$TMP/server.log"
  exit 1
fi

check "legacy project moved out of projects root at startup" \
  test -f "$TMP/data/projects/_legacy/legacy.json"
check "static frontend remains public" \
  bash -c "curl -fsS '$BASE/' | grep -q darkn"

code=$(curl -sS -o "$TMP/unauth.json" -w '%{http_code}' "$BASE/api/projects")
check "unauthenticated /api/projects is 401" test "$code" = "401"
check "401 carries not-signed-in signal" \
  grep -q '"error":"not signed in"' "$TMP/unauth.json"

code=$(curl -sS -o "$TMP/no-type.json" -w '%{http_code}' \
  -d '{"user":"alice","password":"alice-pw"}' "$BASE/api/auth/login")
check "login without JSON content type is 415" test "$code" = "415"

curl -sS -D "$TMP/alice.headers" -c "$TMP/alice.cookies" \
  -H 'Content-Type: application/json' \
  -d '{"user":"alice","password":"alice-pw"}' \
  "$BASE/api/auth/login" > "$TMP/alice-login.json"
check "login-file user signs in" grep -q '"ok":true' "$TMP/alice-login.json"
check "login response carries identity" \
  bash -c "grep -q '\"user\":\"alice\"' '$TMP/alice-login.json' && grep -q '\"name\":\"alice\"' '$TMP/alice-login.json'"
check "session cookie is HttpOnly" grep -qi '^Set-Cookie: .*HttpOnly' "$TMP/alice.headers"
check "session cookie is SameSite=Lax" grep -qi '^Set-Cookie: .*SameSite=Lax' "$TMP/alice.headers"
check "session cookie lasts seven days" grep -qi '^Set-Cookie: .*Max-Age=604800' "$TMP/alice.headers"
check "session cookie is not Secure on plain HTTP" \
  bash -c "! grep -qi '^Set-Cookie: .*Secure' '$TMP/alice.headers'"

curl -sS -b "$TMP/alice.cookies" "$BASE/api/auth/me" > "$TMP/alice-me.json"
check "auth/me returns the session identity" \
  bash -c "grep -q '\"user\":\"alice\"' '$TMP/alice-me.json'"

curl -sS -b "$TMP/alice.cookies" -D "$TMP/projects.headers" -o /dev/null \
  "$BASE/api/projects"
check "authenticated API responses are Cache-Control: no-store" \
  grep -qi '^Cache-Control: no-store' "$TMP/projects.headers"

check "first login seeds a welcome project" \
  bash -c "ls '$TMP/data/projects/$ALICE_DIR/'*.json >/dev/null 2>&1"
check "seed marker recorded" test -f "$TMP/data/projects/$ALICE_DIR/.seeded"
check "welcome project name is built in" \
  bash -c "grep -q 'Welcome to darkn' '$TMP/data/projects/$ALICE_DIR/'*.json"

python3 - "$TMP/alice.headers" "$TMP/data/sessions.db" <<'PY'
import re
import sqlite3
import sys
import time

headers = open(sys.argv[1]).read()
match = re.search(r"darkn_session=([0-9a-f]+)", headers)
assert match, "no session token in Set-Cookie"
token = match.group(1)
conn = sqlite3.connect(sys.argv[2])
rows = conn.execute(
    "SELECT token_hash, user, display_name, cred_hash, expires_at "
    "FROM sessions WHERE user='alice'"
).fetchall()
assert len(rows) == 1, rows
stored_hash, user, display_name, cred_hash, expires_at = rows[0]
assert user == "alice" and display_name == "alice", rows
assert len(token) == 64, token
assert len(stored_hash) == 64 and stored_hash != token, stored_hash
assert len(cred_hash) == 64 and not cred_hash.startswith("$argon2"), cred_hash
assert abs(expires_at - (time.time() + 7 * 24 * 60 * 60)) < 60, expires_at
legacy = conn.execute(
    "SELECT name FROM sqlite_master "
    "WHERE type='table' AND name='session_credentials'"
).fetchone()
assert legacy is None, legacy
PY
check "session table stores only token/credential hashes with a 7-day expiry" test "$?" -eq 0

curl -sS -D "$TMP/secure.headers" -o /dev/null \
  -H 'X-Forwarded-Proto: https' -H 'Content-Type: application/json' \
  -d '{"user":"shared@example.com","password":"shared-pw"}' \
  "$BASE/api/auth/login"
check "session cookie is Secure behind an HTTPS proxy header" \
  grep -qi '^Set-Cookie: .*Secure' "$TMP/secure.headers"

curl -sS -b "$TMP/alice.cookies" -H 'Content-Type: application/json' \
  -d '{"name":"E2E Project"}' "$BASE/api/create_project" > "$TMP/create.json"
python3 - "$TMP/create.json" "$TMP/save-body.json" <<'PY'
import json
import sys

project = json.load(open(sys.argv[1]))["result"]
json.dump({"project": project}, open(sys.argv[2], "w"))
PY
curl -sS -b "$TMP/alice.cookies" -H 'Content-Type: application/json' \
  --data-binary "@$TMP/save-body.json" "$BASE/api/save_project" > "$TMP/save.json"
SAVED_NAME=$(json_value "$TMP/save.json" path)
check "save returns a server-side file name" test -n "$SAVED_NAME"

curl -sS -b "$TMP/alice.cookies" "$BASE/api/projects" > "$TMP/alice-projects.json"
check "list includes the saved project" \
  bash -c "grep -q '$SAVED_NAME' '$TMP/alice-projects.json'"
check "saved project file is under the user directory" \
  test -f "$TMP/data/projects/$ALICE_DIR/$SAVED_NAME"

curl -sS -b "$TMP/alice.cookies" -H 'Content-Type: application/json' \
  -d "{\"name\":\"$SAVED_NAME\"}" "$BASE/api/load_project" > "$TMP/load.json"
check "load returns the saved project" \
  bash -c "grep -q '\"name\":\"E2E Project\"' '$TMP/load.json'"

# Shared account DB login by email and uid.
curl -sS -c "$TMP/shared.cookies" -H 'Content-Type: application/json' \
  -d '{"user":"shared@example.com","password":"shared-pw"}' \
  "$BASE/api/auth/login" > "$TMP/shared-login.json"
check "shared account signs in by email" \
  bash -c "grep -q '\"user\":\"bioscom:uid-7\"' '$TMP/shared-login.json' && grep -q '\"name\":\"Shared User\"' '$TMP/shared-login.json'"
curl -sS -b "$TMP/shared.cookies" "$BASE/api/projects" > "$TMP/shared-projects.json"
check "shared user has a separate project directory" \
  test -d "$TMP/data/projects/$SHARED_DIR"
check "shared user cannot see the login-file user's project" \
  bash -c "! grep -q '$SAVED_NAME' '$TMP/shared-projects.json'"

curl -sS -H 'Content-Type: application/json' \
  -d '{"user":"uid-7","password":"shared-pw"}' \
  "$BASE/api/auth/login" > "$TMP/uid-login.json"
check "shared account signs in by uid" \
  bash -c "grep -q '\"user\":\"bioscom:uid-7\"' '$TMP/uid-login.json'"

# Ambiguous shared identifier: two uids share one e-mail.
code=$(curl -sS -o "$TMP/ambiguous.json" -w '%{http_code}' \
  -H 'Content-Type: application/json' \
  -d '{"user":"ambiguous@example.com","password":"shared-pw"}' \
  "$BASE/api/auth/login")
check "ambiguous shared identifier is rejected" test "$code" = "401"
check "ambiguous shared identifier has the generic error" \
  grep -q '"error":"invalid username or password"' "$TMP/ambiguous.json"

# Login-file credential change revokes an existing session without a restart.
cp "$TMP/logins" "$TMP/logins.saved"
curl -sS -c "$TMP/revoke.cookies" -H 'Content-Type: application/json' \
  -d '{"user":"alice","password":"alice-pw"}' \
  "$BASE/api/auth/login" > /dev/null
printf 'alice %s\n' "$SHARED_HASH" > "$TMP/logins"
code=$(curl -sS -b "$TMP/revoke.cookies" -o "$TMP/revoked.json" \
  -w '%{http_code}' "$BASE/api/projects")
check "login-file hash change revokes the session" test "$code" = "401"
check "revoked session gets the not-signed-in signal" \
  grep -q '"error":"not signed in"' "$TMP/revoked.json"
cp "$TMP/logins.saved" "$TMP/logins"
code=$(curl -sS -b "$TMP/alice.cookies" -o /dev/null -w '%{http_code}' \
  "$BASE/api/projects")
check "restoring the login file revives the original session" test "$code" = "200"

code=$(curl -sS -o "$TMP/bad-login.json" -w '%{http_code}' \
  -H 'Content-Type: application/json' \
  -d '{"user":"alice","password":"wrong"}' "$BASE/api/auth/login")
check "bad password is 401" test "$code" = "401"
check "bad password has one generic error" \
  grep -q '"error":"invalid username or password"' "$TMP/bad-login.json"

for _ in 1 2 3 4 5; do
  curl -sS -o /dev/null -H 'Content-Type: application/json' \
    -d '{"user":"ratelimit@example.com","password":"bad"}' \
    "$BASE/api/auth/login"
done
code=$(curl -sS -o "$TMP/rate.json" -w '%{http_code}' \
  -H 'Content-Type: application/json' \
  -d '{"user":"ratelimit@example.com","password":"bad"}' \
  "$BASE/api/auth/login")
check "sixth failure in a minute is rate limited" test "$code" = "429"

curl -sS -b "$TMP/alice.cookies" -D "$TMP/logout.headers" \
  -X POST "$BASE/api/auth/logout" > "$TMP/logout.json"
check "logout succeeds" grep -q '"ok":true' "$TMP/logout.json"
check "logout clears the cookie" \
  grep -qi '^Set-Cookie: darkn_session=;' "$TMP/logout.headers"
check "cleared cookie has Max-Age=0" \
  grep -qi '^Set-Cookie: .*Max-Age=0' "$TMP/logout.headers"
code=$(curl -sS -b "$TMP/alice.cookies" -o "$TMP/after-logout.json" \
  -w '%{http_code}' "$BASE/api/projects")
check "old session is rejected after logout" test "$code" = "401"
python3 - "$TMP/data/sessions.db" <<'PY'
import sqlite3
import sys

conn = sqlite3.connect(sys.argv[1])
count = conn.execute(
    "SELECT count(*) FROM sessions WHERE user='alice'"
).fetchone()[0]
assert count == 0, count
PY
check "logout deletes the server-side session row" test "$?" -eq 0

echo "----"
echo "passed: $pass   failed: $fail"
if [ "$fail" -ne 0 ]; then
  echo "server log:"
  cat "$TMP/server.log"
fi
[ "$fail" -eq 0 ]