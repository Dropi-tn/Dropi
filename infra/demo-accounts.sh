#!/usr/bin/env bash
# Firebase sign-in accounts for the demo, one per role (docs/runbooks/demo-data.md).
#
#   infra/demo-accounts.sh status            # which accounts and test numbers exist
#   infra/demo-accounts.sh create            # create or update them (asks for the passphrase)
#   infra/demo-accounts.sh remove            # delete them and the courier test number
#
# Each account uses the uid 'demo-login-<role>' that lib/db/seed/demo.sql gives roles and
# demo data to, an email '<role>@dropi.test' (reserved domain: no mail can ever be sent
# to anyone), a password, and a phone '+216 00…' (unallocated in Tunisia) already set
# on the account, so signing in skips the phone check (ADR 0016). The courier signs in
# by phone in the app: its number is a Firebase test number with a fixed code, no SMS.
#
# The passphrase is a credential: never commit it or put it in an issue. Give it with
# DEMO_PASSWORD or type it at the prompt. Run as a project Owner (gcloud auth).
# Settings: FIREBASE_PROJECT (default dropi-tn), COURIER_TEST_CODE (default 123456).
set -euo pipefail

project="${FIREBASE_PROJECT:-dropi-tn}"
api="https://identitytoolkit.googleapis.com"
courier_phone="+21600200001"
code="${COURIER_TEST_CODE:-123456}"
# role|phone (must match lib/db/seed/demo.sql)
accounts=(
  "customer|+21600100000"
  "shop|+21600300000"
  "courier|$courier_phone"
  "support|+21600500001"
  "ops|+21600500002"
  "admin|+21600500003"
)

token="$(gcloud auth print-access-token)"
call() { # method path [json]
  curl -sS -X "$1" "$api$2" -H "Authorization: Bearer $token" -H "x-goog-user-project: $project" \
    -H "Content-Type: application/json" ${3:+--data-binary "$3"}
}
json() { node -e "$1" "${@:2}"; }

status() {
  local row role
  for row in "${accounts[@]}"; do
    role="${row%%|*}"
    call POST "/v1/projects/$project/accounts:lookup" "{\"localId\":[\"demo-login-$role\"]}" |
      json 'const r=JSON.parse(require("fs").readFileSync(0));const u=(r.users||[])[0];console.log(process.argv[1].padEnd(9), u?`${u.email}  phone ${u.phoneNumber??"-"}`:"missing")' "$role"
  done
  call GET "/admin/v2/projects/$project/config" |
    json 'const c=JSON.parse(require("fs").readFileSync(0));console.log("test numbers:", Object.keys(c.signIn?.phoneNumber?.testPhoneNumbers??{}).join(", ")||"none")'
}

# Adds (or with "remove", drops) the courier's test number, keeping the others.
test_number() {
  local current body
  current="$(call GET "/admin/v2/projects/$project/config")"
  body="$(json 'const c=JSON.parse(process.argv[1]);const t={...(c.signIn?.phoneNumber?.testPhoneNumbers??{})};
    if(process.argv[2]==="remove") delete t[process.argv[3]]; else t[process.argv[3]]=process.argv[4];
    console.log(JSON.stringify({signIn:{phoneNumber:{testPhoneNumbers:t}}}))' "$current" "$1" "$courier_phone" "$code")"
  current="$(call PATCH "/admin/v2/projects/$project/config?updateMask=signIn.phoneNumber.testPhoneNumbers" "$body")"
  if grep -q '"error"' <<<"$current"; then
    echo "test number: $(json 'console.log(JSON.parse(process.argv[1]).error.message)' "$current")" >&2
    exit 1
  fi
}

create() {
  local password="${DEMO_PASSWORD:-}" row role phone body out
  if [ -z "$password" ]; then
    read -r -s -p "Passphrase for the demo accounts: " password
    echo
  fi
  [ "${#password}" -ge 12 ] || { echo "Use a passphrase of 12 characters or more." >&2; exit 1; }
  for row in "${accounts[@]}"; do
    role="${row%%|*}"
    phone="${row#*|}"
    # The passphrase goes through the environment, never the command line (visible in ps).
    body="$(PW="$password" json 'console.log(JSON.stringify({localId:`demo-login-${process.argv[1]}`,email:`${process.argv[1]}@dropi.test`,password:process.env.PW,phoneNumber:process.argv[2],emailVerified:true,displayName:`Demo ${process.argv[1]}`}))' "$role" "$phone")"
    out="$(call POST "/v1/projects/$project/accounts" "$body")"
    if grep -q '"error"' <<<"$out"; then # exists: bring it back in line
      out="$(call POST "/v1/projects/$project/accounts:update" "$body")"
    fi
    if grep -q '"error"' <<<"$out"; then
      echo "$role: $(json 'console.log(JSON.parse(process.argv[1]).error.message)' "$out")" >&2
      exit 1
    fi
    echo "ok  $role@dropi.test"
  done
  # Firebase refuses a test number that an account already holds: free the courier's phone,
  # add the number, then give the phone back (a phone sign-in then lands on this account).
  call POST "/v1/projects/$project/accounts:update" '{"localId":"demo-login-courier","deleteProvider":["phone"]}' >/dev/null
  test_number add
  out="$(call POST "/v1/projects/$project/accounts:update" "{\"localId\":\"demo-login-courier\",\"phoneNumber\":\"$courier_phone\"}")"
  if grep -q '"error"' <<<"$out"; then
    echo "courier phone: $(json 'console.log(JSON.parse(process.argv[1]).error.message)' "$out")" >&2
    exit 1
  fi
  echo "ok  courier test number ${courier_phone} (code $code)"
}

remove() {
  local row
  for row in "${accounts[@]}"; do
    call POST "/v1/projects/$project/accounts:delete" "{\"localId\":\"demo-login-${row%%|*}\"}" >/dev/null
  done
  test_number remove
  echo "Removed the Firebase accounts and the test number. Take the data down with infra/seed-demo.sh --remove."
}

case "${1:-status}" in
  status) status ;;
  create) create ;;
  remove) remove ;;
  *) sed -n '2,6p' "$0"; exit 1 ;;
esac
