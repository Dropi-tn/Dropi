#!/usr/bin/env bash
# Run the courier app on a local Android emulator, on the GPU, against a local API and
# Metro, then check that everything answers (local testing only; no Play Store needed).
#
#   artifacts/courier/scripts/emulator.sh [up] [--build] [--test-codes] [--no-tests]
#   artifacts/courier/scripts/emulator.sh link      # give the newest real (non-demo) account courier jobs
#   artifacts/courier/scripts/emulator.sh check     # smoke test: API, Metro, app, screenshot
#   artifacts/courier/scripts/emulator.sh down      # stop what `up` started
#
# up: starts the emulator (host GPU, visible window), migrates the local database, starts the
# API (port 8787) and Metro (8081) unless they already answer, builds the debug APK if missing
# (or with --build), installs and opens it, runs the app's unit tests, then `check`. It stays
# in the foreground showing the logs; Ctrl+C stops what it started.
#   --test-codes  sign in with the Firebase Auth emulator (no SMS; codes printed by `check`)
#                 instead of a real SMS (needs google-services.json and the debug keystore
#                 registered in Firebase, see the README).
#
# Settings (environment):
#   DATABASE_URL  a throwaway local Postgres (default postgres://postgres:postgres@localhost:55432/dropi_local).
#                 Never Neon: the script refuses it.
#   PG_CONTAINER  Docker container of that Postgres, used by `link` when psql is missing (default dropi-ci-pg)
#   AVD           emulator image (default: Pixel_8_API_35 if it exists, else the first one)
#   ANDROID_HOME  Android SDK (default ~/Android/Sdk)
#   JAVA_HOME     a JDK 17 for Gradle (default: the first ~/.jdks/*17* found)
#   EMULATOR_GPU_FLAGS  default "-gpu host -feature -Vulkan" (drop -feature -Vulkan if your driver is fine)
# Logs, PIDs and emulator core dumps go to ~/.cache/dropi-courier-emulator, never the repo.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
courier="$(cd "$here/.." && pwd)"
root="$(cd "$courier/../.." && pwd)"
state="${XDG_CACHE_HOME:-$HOME/.cache}/dropi-courier-emulator"
mkdir -p "$state"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
adb="$ANDROID_HOME/platform-tools/adb"
emulator_bin="$ANDROID_HOME/emulator/emulator"
DATABASE_URL="${DATABASE_URL:-postgres://postgres:postgres@localhost:55432/dropi_local}"
API_PORT=8787
METRO_PORT=8081
AUTH_PORT=9099
APP_ID=tn.dropi.courier
PG_CONTAINER="${PG_CONTAINER:-dropi-ci-pg}" # the local throwaway Postgres (docs/engineering/testing.md)
APK="$courier/android/app/build/outputs/apk/debug/app-debug.apk"

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[1;31mxx\033[0m %s\n' "$*" >&2
  exit 1
}
answers() { curl -fsS --max-time 2 "$1" >/dev/null 2>&1; }
# Whether a command's output matches a pattern (no `| grep -q`: racy under pipefail).
matches() {
  local pattern="$1"
  shift
  grep -qE "$pattern" <<<"$("$@" 2>/dev/null)"
}
metro_runs() { matches running curl -fsS --max-time 2 "http://127.0.0.1:$METRO_PORT/status"; }

guard_database() {
  case "$DATABASE_URL" in
    *neon.tech* | *neon.build*) die "DATABASE_URL points at Neon. Use a throwaway local Postgres (see docs/engineering/testing.md)." ;;
  esac
}

# The Firebase project the app is built for (google-services.json); demo-dropi without one.
firebase_project() {
  local file="$courier/android/app/google-services.json"
  [ -f "$file" ] || file="$courier/google-services.json"
  if [ -f "$file" ]; then node -e 'process.stdout.write(require(process.argv[1]).project_info.project_id)' "$file"; else echo demo-dropi; fi
}

pick_avd() {
  local avds
  avds="$("$emulator_bin" -list-avds 2>/dev/null)" || die "No Android emulator at $emulator_bin (set ANDROID_HOME)."
  [ -n "$avds" ] || die "No emulator image. Create one in Android Studio (Device Manager)."
  if [ -n "${AVD:-}" ]; then echo "$AVD"; elif grep -qx Pixel_8_API_35 <<<"$avds"; then echo Pixel_8_API_35; else head -n1 <<<"$avds"; fi
}

pick_java() {
  if [ -n "${JAVA_HOME:-}" ] && grep -q ' 17\.' <<<"$("$JAVA_HOME/bin/javac" -version 2>&1)"; then return; fi
  local jdk
  for jdk in "$HOME"/.jdks/*17* /usr/lib/jvm/java-17*; do
    if [ -x "$jdk/bin/javac" ]; then
      export JAVA_HOME="$jdk"
      return
    fi
  done
  die "Gradle needs a JDK 17 (set JAVA_HOME)."
}

# Runs a command in the background with its log and PID in $state; remembers it for `down`.
start_bg() {
  local name="$1"
  shift
  (cd "$state" && exec "$@") >"$state/$name.log" 2>&1 &
  echo $! >"$state/$name.pid"
  say "$name started (log: $state/$name.log)"
}

wait_for() {
  local what="$1" url="$2" tries="${3:-90}"
  for _ in $(seq "$tries"); do
    if answers "$url"; then return 0; fi
    sleep 2
  done
  die "$what did not answer at $url (see the logs in $state)."
}

boot_emulator() {
  if matches '^emulator-.*device$' "$adb" devices; then
    say "An emulator is already running."
  else
    local avd
    avd="$(pick_avd)"
    # The emulator crashes under Wayland with the GPU on; xcb works. Its core dumps land in $state.
    # shellcheck disable=SC2086 # EMULATOR_GPU_FLAGS is a list of flags
    QT_QPA_PLATFORM=xcb start_bg emulator "$emulator_bin" -avd "$avd" ${EMULATOR_GPU_FLAGS:--gpu host -feature -Vulkan} -no-snapshot-load
    say "Booting $avd on the GPU (the window opens in a moment)..."
  fi
  "$adb" wait-for-device
  until [ "$("$adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
  say "Emulator ready."
}

start_api() {
  local project="$1" test_codes="$2"
  if answers "http://127.0.0.1:$API_PORT/api/healthz"; then
    say "API already answers on :$API_PORT (reused; restart it yourself to change its settings)."
    return
  fi
  guard_database
  say "Migrating the local database..."
  (cd "$root" && DATABASE_URL="$DATABASE_URL" pnpm --filter @workspace/db run migrate >"$state/migrate.log" 2>&1) ||
    die "Migration failed (is the local Postgres running? see $state/migrate.log)"
  local extra=()
  [ "$test_codes" = 1 ] && extra=("FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:$AUTH_PORT")
  start_bg api env PORT="$API_PORT" DATABASE_URL="$DATABASE_URL" GCLOUD_PROJECT="$project" APP_CHECK_ENFORCE=false \
    "${extra[@]}" pnpm --dir "$root/artifacts/api-server" run dev
  wait_for API "http://127.0.0.1:$API_PORT/api/healthz"
  say "API ready on :$API_PORT."
}

start_auth_emulator() {
  local project="$1"
  if answers "http://127.0.0.1:$AUTH_PORT/"; then
    say "Auth emulator already answers on :$AUTH_PORT."
    return
  fi
  start_bg auth firebase emulators:start --only auth --project "$project" --config "$root/firebase.json"
  wait_for "Auth emulator" "http://127.0.0.1:$AUTH_PORT/"
}

start_metro() {
  local test_codes="$1"
  if metro_runs; then
    say "Metro already runs on :$METRO_PORT (reused)."
    return
  fi
  local extra=()
  [ "$test_codes" = 1 ] && extra=("EXPO_PUBLIC_AUTH_EMULATOR=localhost:$AUTH_PORT")
  # No CI=1: it turns off file watching, and the phone would keep running a stale bundle.
  start_bg metro env EXPO_PUBLIC_API_BASE_URL="http://localhost:$API_PORT" "${extra[@]}" \
    pnpm --dir "$courier" run start --port "$METRO_PORT"
  for _ in $(seq 90); do
    if metro_runs; then
      say "Metro ready on :$METRO_PORT."
      return
    fi
    sleep 2
  done
  die "Metro did not start (see $state/metro.log)."
}

build_apk() {
  local force="$1"
  if [ "$force" = 0 ] && [ -f "$APK" ]; then
    say "Using the existing debug APK (--build to rebuild after native changes)."
    return
  fi
  [ -f "$courier/android/app/google-services.json" ] || warn "android/app/google-services.json is missing: real SMS sign-in will fail (see the README)."
  pick_java
  say "Building the debug APK with $JAVA_HOME (a few minutes the first time)..."
  (cd "$courier/android" && ./gradlew assembleDebug -Porg.gradle.java.installations.paths="$JAVA_HOME" \
    -Porg.gradle.java.installations.auto-detect=false >"$state/gradle.log" 2>&1) || die "Build failed (see $state/gradle.log)."
}

install_and_open() {
  local test_codes="$1"
  say "Installing the app..."
  if ! "$adb" install -r "$APK" >"$state/install.log" 2>&1; then
    # A build signed with another key cannot replace the installed one.
    "$adb" uninstall "$APP_ID" >/dev/null 2>&1 || true
    "$adb" install "$APK" >>"$state/install.log" 2>&1 || die "Install failed (see $state/install.log)."
  fi
  "$adb" reverse "tcp:$METRO_PORT" "tcp:$METRO_PORT" >/dev/null
  "$adb" reverse "tcp:$API_PORT" "tcp:$API_PORT" >/dev/null
  [ "$test_codes" = 1 ] && "$adb" reverse "tcp:$AUTH_PORT" "tcp:$AUTH_PORT" >/dev/null
  "$adb" shell am force-stop "$APP_ID"
  "$adb" logcat -c || true # `check` reads only this run's log
  "$adb" shell am start -a android.intent.action.VIEW \
    -d "exp+dropi-courier://expo-development-client/?url=http%3A%2F%2Flocalhost%3A$METRO_PORT" "$APP_ID" >/dev/null
  say "App opened on the emulator."
}

check() {
  local failed=0
  ok() { printf '  \033[32mok\033[0m   %s\n' "$*"; }
  ko() {
    printf '  \033[31mFAIL\033[0m %s\n' "$*"
    failed=1
  }
  say "Smoke test"
  if matches 'device$' "$adb" devices; then ok "emulator connected"; else ko "no emulator (adb devices)"; fi
  if answers "http://127.0.0.1:$API_PORT/api/healthz"; then ok "API answers on :$API_PORT"; else ko "API down on :$API_PORT"; fi
  if metro_runs; then ok "Metro runs on :$METRO_PORT"; else ko "Metro down on :$METRO_PORT"; fi
  if matches "tcp:$API_PORT" "$adb" reverse --list; then ok "phone reaches the API (adb reverse)"; else ko "adb reverse tcp:$API_PORT missing"; fi
  sleep 3
  if [ -n "$("$adb" shell pidof "$APP_ID" 2>/dev/null | tr -d '\r')" ]; then ok "app running ($APP_ID)"; else ko "app not running (crashed? $adb logcat -d | grep -i dropi)"; fi
  if matches "FATAL EXCEPTION|ReactNativeJS.*(Error|undefined is not)" "$adb" logcat -d; then
    ko "errors in the app log (see: $adb logcat -d | grep -E 'FATAL|ReactNativeJS')"
  else
    ok "no crash or JS error in the recent log"
  fi
  local shot
  shot="$state/screen-$(date +%H%M%S).png"
  if "$adb" exec-out screencap -p >"$shot" 2>/dev/null && [ -s "$shot" ]; then ok "screenshot: $shot"; fi
  if answers "http://127.0.0.1:$AUTH_PORT/"; then
    say "Test sign-in codes (Auth emulator):"
    curl -fsS "http://127.0.0.1:$AUTH_PORT/emulator/v1/projects/$(firebase_project)/verificationCodes" | node -e \
      'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const c of JSON.parse(s).verificationCodes??[])console.log(`  ${c.phoneNumber}  ${c.code}`)})'
  fi
  return "$failed"
}

link() {
  guard_database
  local uid
  uid="$(cd "$root" && DATABASE_URL="$DATABASE_URL" pnpm --silent --filter @workspace/api-server exec tsx --input-type=module -e '
    import { pool } from "@workspace/db";
    const { rows } = await pool.query("select firebase_uid from users where firebase_uid not like $$demo-%$$ and deleted_at is null order by created_at desc limit 1");
    process.stdout.write(rows[0]?.firebase_uid ?? "");
    await pool.end();')"
  [ -n "$uid" ] || die "No account yet: sign in on the emulator first."
  say "Giving the newest account courier jobs and demo data..."
  local path="$PATH"
  if ! command -v psql >/dev/null && matches "^$PG_CONTAINER\$" docker ps --format '{{.Names}}'; then
    # No Postgres client here: use the one in the local throwaway container, which needs
    # the seed files at the same path and sees the database on its own port 5432.
    say "No psql on this machine: using the one in the $PG_CONTAINER container."
    docker exec "$PG_CONTAINER" mkdir -p "$root/lib/db/seed"
    docker cp "$root/lib/db/seed/." "$PG_CONTAINER:$root/lib/db/seed/" >/dev/null
    mkdir -p "$state/bin"
    cat >"$state/bin/psql" <<EOS
#!/usr/bin/env bash
url="\$(sed -E 's#@(localhost|127\.0\.0\.1):[0-9]+/#@localhost:5432/#' <<<"\$1")"; shift # any host port (#584)
exec docker exec -i "$PG_CONTAINER" psql "\$url" "\$@"
EOS
    chmod +x "$state/bin/psql"
    path="$state/bin:$PATH"
  fi
  PATH="$path" DATABASE_URL_DIRECT="$DATABASE_URL" "$root/infra/seed-demo.sh" --apply --owner-uid "$uid"
  say "Done. In the app, pull to refresh the job list."
}

down() {
  local name pid
  for name in metro api auth emulator; do
    [ -f "$state/$name.pid" ] || continue
    pid="$(cat "$state/$name.pid")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      say "stopped $name"
    fi
    rm -f "$state/$name.pid"
  done
  rm -f "$state"/core.* 2>/dev/null || true
}

up() {
  local build=0 test_codes=0 tests=1 arg
  for arg in "$@"; do
    case "$arg" in
      --build) build=1 ;;
      --test-codes) test_codes=1 ;;
      --no-tests) tests=0 ;;
      *) die "Unknown option $arg (see the top of $0)" ;;
    esac
  done
  command -v pnpm >/dev/null || die "pnpm is missing."
  [ -x "$adb" ] || die "adb not found at $adb (set ANDROID_HOME)."
  local project
  project="$(firebase_project)"
  trap 'echo; down; exit 0' INT TERM
  boot_emulator
  [ "$test_codes" = 1 ] && start_auth_emulator "$project"
  start_api "$project" "$test_codes"
  start_metro "$test_codes"
  build_apk "$build"
  install_and_open "$test_codes"
  if [ "$tests" = 1 ]; then
    say "Running the app's unit tests..."
    (cd "$courier" && pnpm --silent run test 2>&1 | tail -n 4) || warn "Unit tests failed."
  fi
  check || warn "Some checks failed: see above."
  cat <<EOF

Next:
  1. Sign in on the emulator with your number ($([ "$test_codes" = 1 ] && echo "code: '$0 check' lists it" || echo "real SMS")).
  2. Run '$0 link' to give that account courier jobs, then pull to refresh in the app.
  3. Offline test: '$adb shell svc wifi disable; $adb shell svc data disable', act, then enable them again.
Showing the logs; Ctrl+C stops what this script started.
EOF
  local logs=()
  for name in api metro; do [ -f "$state/$name.log" ] && [ -f "$state/$name.pid" ] && logs+=("$state/$name.log"); done
  if [ "${#logs[@]}" -gt 0 ]; then tail -n 0 -f "${logs[@]}"; else while sleep 3600; do :; done; fi
}

cmd="${1:-up}"
case "$cmd" in
  up) [ $# -gt 0 ] && shift; up "$@" ;;
  -h | --help) sed -n '2,27p' "$0" ;;
  --*) up "$@" ;;
  link) link ;;
  check) check ;;
  down) down ;;
  *) die "Unknown command $cmd (up, link, check, down)" ;;
esac
