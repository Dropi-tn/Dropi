#!/usr/bin/env bash
# =============================================================================
# One-time (and safely re-runnable) bootstrap of a Firebase/GCP project so that
# GitHub Actions can deploy it through Workload Identity Federation (no keys).
#
# Run it as a project Owner, e.g. in Google Cloud Shell (shell.cloud.google.com)
# signed in with the Google account that owns the Firebase project:
#
#   bash bootstrap.sh \
#     --project dropi-tn \
#     --github-repo Dropi-tn/Dropi \
#     --github-repo-id 1475773238 \
#     --environment production=main
#
# Every step is idempotent: re-running converges to the same state, so it is
# also the way to apply changes made to this file (new API, new role, new
# GitHub environment). See docs/firebase-deployment.md.
# =============================================================================
set -euo pipefail

# --- Defaults (override with flags) -----------------------------------------
POOL_ID="github"
PROVIDER_ID="github-actions"
DEPLOYER_SA_ID="github-deployer"
RUNTIME_SA_ID="dropi-api-runtime"  # must match serviceAccount in src/function.ts
# Nightly logical backup of Postgres (#57): its own GitHub Environment, service
# account and bucket, so neither the deployer nor the backup job can use the other.
BACKUP_SA_ID="dropi-db-backup"
BACKUP_ENVIRONMENT="backup"        # GitHub Environment of .github/workflows/backup.yml
BACKUP_BRANCH="main"
BACKUP_LOCATION="europe-west1"
BACKUP_RETENTION_DAYS=30
PROOF_RETENTION_DAYS=90   # proof-of-delivery photos (retention register, #85)
FILES_LOCATION="europe-west1"   # proof and document buckets (ADR 0019), same region as the function
# Weekly restore check (#62): reads the backup bucket only, from its own Environment.
RESTORE_CHECK_SA_ID="dropi-db-restore-check"
RESTORE_CHECK_ENVIRONMENT="restore-check"   # GitHub Environment of .github/workflows/restore-check.yml
# Quarterly restore drill (#184): reads the same bucket with the same read-only SA, from
# its own Environment, which also holds a project-scoped Neon API key (never here).
RESTORE_DRILL_ENVIRONMENT="restore-drill"   # GitHub Environment of .github/workflows/restore-drill.yml
ENVIRONMENTS=()   # entries: <github-environment>=<branch>
PROJECT_ID=""
GITHUB_REPO=""
GITHUB_REPO_ID=""
ASSUME_YES="false"
HARDEN_DEFAULT_SAS="false"
BUDGET_AMOUNT=""   # optional monthly budget alert, e.g. 20USD (#130)
ALERT_EMAIL=""     # optional: uptime + error-log alerts to this address (#61)

# APIs the project needs. The deploy workflow also (re-)enables these, so an
# API added here is picked up on the next deployment.
REQUIRED_APIS=(
  firebase.googleapis.com
  firebasehosting.googleapis.com
  secretmanager.googleapis.com         # DATABASE_URL for the function
  firebaserules.googleapis.com
  firestore.googleapis.com            # email queue (Trigger Email, ADR 0011)
  firebaseextensions.googleapis.com   # Trigger Email installed as code from firebase.json (#225)
  identitytoolkit.googleapis.com       # Firebase Authentication / Identity Platform (phone sign-in, ADR 0007)
  firebaseappcheck.googleapis.com      # App Check for the web apps (#130)
  recaptchaenterprise.googleapis.com   # App Check / phone-auth reCAPTCHA provider (#130)
  cloudfunctions.googleapis.com
  run.googleapis.com
  compute.googleapis.com               # creates the default compute SA used by function builds
  cloudbuild.googleapis.com
  artifactregistry.googleapis.com
  eventarc.googleapis.com
  pubsub.googleapis.com
  cloudscheduler.googleapis.com        # scheduled functions: outbox relay, retention, reconciliation (#114)
  storage.googleapis.com
  logging.googleapis.com
  monitoring.googleapis.com           # uptime check and alert policies (#61)
  cloudbilling.googleapis.com
  cloudresourcemanager.googleapis.com
  serviceusage.googleapis.com
  iam.googleapis.com
  iamcredentials.googleapis.com
  sts.googleapis.com
)

# Least-privilege project roles for the CI deployer (see docs for rationale).
DEPLOYER_PROJECT_ROLES=(
  roles/firebasehosting.admin           # upload + release Hosting versions
  roles/cloudfunctions.admin            # create/update functions, set invoker IAM
  roles/run.admin                       # 2nd-gen functions are Cloud Run services (public invoker)
  roles/artifactregistry.admin          # function images + cleanup policy (--force)
  roles/firebaserules.admin             # Firestore security rules (deny-all, #224); Cloud Storage later
  roles/cloudscheduler.admin            # create/update/delete the Cloud Scheduler jobs of scheduled functions (#114)
  roles/firebaseextensions.admin        # install/update/remove the Trigger Email instance listed in firebase.json (#225)
  roles/serviceusage.serviceUsageAdmin  # enable APIs + generate service identities
  roles/browser                         # read project metadata/billing state/IAM policy
)

# Runtime SA: data lives in Neon PostgreSQL (secrets are granted per secret below).
# Its only project role is for the email queue: the outbox relay writes `mail`
# documents to Firestore (ADR 0011, #224). datastore.user is the smallest
# predefined role that can write documents; the deny-all rules do not apply to it.
RUNTIME_PROJECT_ROLES=(
  roles/datastore.user
)

# Firestore database used by the email queue. The first bootstrap run created the
# (default) database in eur3, a location the Trigger Email extension supports.
FIRESTORE_DATABASE="(default)"
FIRESTORE_LOCATION="eur3"
# TTL on the extension's delivery.expireAt field (TTL_EXPIRE_TYPE/VALUE = 7 days).
MAIL_COLLECTION="mail"
MAIL_TTL_FIELD="delivery.expireAt"
# Trigger Email (#225): the Secret Manager secret holding the Brevo SMTP key, named in
# extensions/firestore-send-email.env.<project> by the deploy job. Its value is typed here,
# hidden, or added later; never stored in the repository or GitHub.
EMAIL_SMTP_SECRET="firestore-send-email-SMTP_PASSWORD"
# The extension's Cloud Run service: its info logs hold recipients and rendered mail (ADR 0011 §2).
EMAIL_EXTENSION_SERVICE="ext-firestore-send-email-processqueue"

# Secrets the function reads (firebase-functions defineSecret). Values are
# prompted for (hidden) when the secret has no version yet; never pass them as
# arguments or commit them.
FUNCTION_SECRETS=(DATABASE_URL)
# Secrets whose value is random, generated here (never typed or shown): 32 bytes, base64.
# WEBHOOK_SIGNING_KEY: master key the shop webhook secrets are derived from (#194, ADR 0021).
GENERATED_SECRETS=(WEBHOOK_SIGNING_KEY)

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
  cat <<EOF
Flags:
  --project ID               Firebase/GCP project ID (required)
  --github-repo OWNER/NAME   GitHub repository (required)
  --github-repo-id NUMBER    Numeric GitHub repository ID (required; survives renames)
                             gh api repos/OWNER/NAME --jq .id
  --environment ENV=BRANCH   GitHub Environment allowed to deploy, and the only
                             branch whose workflow runs may use it (repeatable,
                             default: production=main), e.g. development=develop
  --yes                      Do not ask for confirmation
  --harden-default-sas       Remove roles/editor from the default compute and App Engine
                             service accounts and drop unused Firestore-era roles (#92)
  --budget AMOUNT            Create (once) a monthly budget alert for this project, e.g. 20USD,
                             in the billing account's currency (#130: SMS spend guard). Needs
                             a billing role on the billing account (Billing Account
                             Administrator or Costs Manager); skipped with a warning otherwise.
  --alert-email ADDRESS      Create (once) the monitoring alerts, sent to this team address (#61):
                             an uptime check of /api/healthz every 5 min with an alert, and an
                             alert on ERROR logs of the functions. Not stored in the repository.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT_ID="$2"; shift 2 ;;
    --github-repo) GITHUB_REPO="$2"; shift 2 ;;
    --github-repo-id) GITHUB_REPO_ID="$2"; shift 2 ;;
    --environment) ENVIRONMENTS+=("$2"); shift 2 ;;
    --yes|-y) ASSUME_YES="true"; shift ;;
    --harden-default-sas) HARDEN_DEFAULT_SAS="true"; shift ;;
    --budget) BUDGET_AMOUNT="$2"; shift 2 ;;
    --alert-email) ALERT_EMAIL="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done
[[ ${#ENVIRONMENTS[@]} -eq 0 ]] && ENVIRONMENTS=(production=main)
for entry in "${ENVIRONMENTS[@]}"; do
  [[ "$entry" =~ ^[A-Za-z0-9_-]+=[A-Za-z0-9._/-]+$ ]] \
    || { echo "ERROR: --environment must look like NAME=BRANCH (got '$entry')" >&2; exit 2; }
done

log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[32m✔\033[0m %s\n' "$*"; }
warn() { printf '    \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

[[ -n "$PROJECT_ID" ]]     || die "--project is required"
[[ -n "$GITHUB_REPO" ]]    || die "--github-repo is required (e.g. Dropi-tn/Dropi)"
[[ "$GITHUB_REPO_ID" =~ ^[0-9]+$ ]] || die "--github-repo-id must be the numeric repository ID (gh api repos/$GITHUB_REPO --jq .id)"
[[ "$GITHUB_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "--github-repo must look like OWNER/NAME"
command -v gcloud >/dev/null || die "gcloud CLI not found (use Google Cloud Shell)"
command -v curl   >/dev/null || die "curl not found"
command -v openssl >/dev/null || die "openssl not found (generates WEBHOOK_SIGNING_KEY)"

GC=(gcloud --quiet --project "$PROJECT_ID")

# --- 0. Preflight -----------------------------------------------------------
log "Preflight"
ACCOUNT="$(gcloud config get-value account 2>/dev/null || true)"
[[ -n "$ACCOUNT" ]] || die "No active gcloud account. Run: gcloud auth login"
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)' 2>/dev/null)" \
  || die "Cannot access project '$PROJECT_ID' as $ACCOUNT. Check the project ID and that this account is an Owner."
ok "account: $ACCOUNT"
ok "project: $PROJECT_ID (number $PROJECT_NUMBER)"
ok "repo:    $GITHUB_REPO (id $GITHUB_REPO_ID)"
ok "envs:    ${ENVIRONMENTS[*]}"

if [[ "$ASSUME_YES" != "true" ]]; then
  read -r -p "Apply bootstrap to '$PROJECT_ID' as $ACCOUNT? [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]] || die "Aborted by user"
fi

# --- 1. APIs ----------------------------------------------------------------
log "Enabling required APIs (idempotent; may take a minute)"
# The Service Usage API accepts at most 20 services per call.
for ((i = 0; i < ${#REQUIRED_APIS[@]}; i += 20)); do
  "${GC[@]}" services enable "${REQUIRED_APIS[@]:i:20}"
done
ok "${#REQUIRED_APIS[@]} APIs enabled"

BILLING="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingEnabled)' 2>/dev/null || true)"
if [[ "$BILLING" != "True" ]]; then
  die "Billing is not enabled on $PROJECT_ID. Cloud Functions requires the Blaze plan: https://console.firebase.google.com/project/$PROJECT_ID/usage/details"
fi
ok "billing enabled (Blaze)"

TOKEN="$(gcloud auth print-access-token)"
api() { # api METHOD URL [JSON]  -> prints body, returns non-zero on HTTP >= 400
  local method="$1" url="$2" data="${3:-}" out code
  out="$(mktemp)"
  code="$(curl -sS -o "$out" -w '%{http_code}' -X "$method" \
    -H "Authorization: Bearer $TOKEN" -H "x-goog-user-project: $PROJECT_ID" \
    -H 'Content-Type: application/json' ${data:+--data "$data"} "$url")"
  cat "$out"; rm -f "$out"
  [[ "$code" -lt 400 ]]
}

# --- 2. Firebase project + Hosting site --------------------------------------
log "Checking Firebase is enabled on the project"
api GET "https://firebase.googleapis.com/v1beta1/projects/$PROJECT_ID" >/dev/null \
  || die "Firebase is not enabled on $PROJECT_ID. Add Firebase to the project at https://console.firebase.google.com/"
ok "Firebase project found"

log "Ensuring default Hosting site '$PROJECT_ID' exists"
if api GET "https://firebasehosting.googleapis.com/v1beta1/projects/$PROJECT_ID/sites/$PROJECT_ID" >/dev/null 2>&1; then
  ok "site exists: https://$PROJECT_ID.web.app"
else
  api POST "https://firebasehosting.googleapis.com/v1beta1/projects/$PROJECT_ID/sites?siteId=$PROJECT_ID" '{}' >/dev/null \
    || die "Could not create Hosting site '$PROJECT_ID'. Open Hosting once in the Firebase console and re-run."
  ok "site created: https://$PROJECT_ID.web.app"
fi

# --- 4. Service accounts ------------------------------------------------------
ensure_sa() { # ensure_sa ID DISPLAY_NAME
  local email="$1@$PROJECT_ID.iam.gserviceaccount.com"
  if ! "${GC[@]}" iam service-accounts describe "$email" >/dev/null 2>&1; then
    "${GC[@]}" iam service-accounts create "$1" --display-name="$2"
    # IAM is eventually consistent: wait until the new SA is visible.
    for _ in $(seq 1 20); do
      "${GC[@]}" iam service-accounts describe "$email" >/dev/null 2>&1 && break
      sleep 3
    done
  fi
  ok "$email"
}
grant_project_role() { # grant_project_role MEMBER ROLE
  "${GC[@]}" projects add-iam-policy-binding "$PROJECT_ID" \
    --member="$1" --role="$2" --condition=None >/dev/null
  ok "$2 -> $1"
}

DEPLOYER_SA="$DEPLOYER_SA_ID@$PROJECT_ID.iam.gserviceaccount.com"
RUNTIME_SA="$RUNTIME_SA_ID@$PROJECT_ID.iam.gserviceaccount.com"
COMPUTE_SA="$PROJECT_NUMBER-compute@developer.gserviceaccount.com"
# The Firebase CLI checks iam.serviceAccounts.actAs on the App Engine default SA
# before any functions deploy (even 2nd gen), if that SA exists in the project.
APPENGINE_SA="$PROJECT_ID@appspot.gserviceaccount.com"

log "Ensuring service accounts"
ensure_sa "$DEPLOYER_SA_ID" "GitHub Actions deployer"
ensure_sa "$RUNTIME_SA_ID"  "Dropi API runtime (Cloud Functions)"

log "Granting deployer project roles"
for role in "${DEPLOYER_PROJECT_ROLES[@]}"; do
  grant_project_role "serviceAccount:$DEPLOYER_SA" "$role"
done

log "Granting runtime project roles"
for role in "${RUNTIME_PROJECT_ROLES[@]+"${RUNTIME_PROJECT_ROLES[@]}"}"; do
  grant_project_role "serviceAccount:$RUNTIME_SA" "$role"
done

log "Waiting for the default compute service account (created by the Compute Engine API)"
for i in $(seq 1 40); do
  "${GC[@]}" iam service-accounts describe "$COMPUTE_SA" >/dev/null 2>&1 && break
  [[ $i -eq 40 ]] && die "$COMPUTE_SA does not exist. Open https://console.cloud.google.com/compute?project=$PROJECT_ID once to initialise Compute Engine, then re-run."
  sleep 5
done
ok "$COMPUTE_SA"

log "Allowing the deployer to deploy functions that run as the runtime/build SAs"
ACT_AS_SAS=("$RUNTIME_SA" "$COMPUTE_SA")
if "${GC[@]}" iam service-accounts describe "$APPENGINE_SA" >/dev/null 2>&1; then
  ACT_AS_SAS+=("$APPENGINE_SA")
fi
for sa in "${ACT_AS_SAS[@]}"; do
  "${GC[@]}" iam service-accounts add-iam-policy-binding "$sa" \
    --member="serviceAccount:$DEPLOYER_SA" --role=roles/iam.serviceAccountUser >/dev/null
  ok "roles/iam.serviceAccountUser on $sa"
done

log "Granting Cloud Build permissions to the default compute SA (2nd-gen function builds)"
grant_project_role "serviceAccount:$COMPUTE_SA" roles/cloudbuild.builds.builder
# Trigger Email (#225): an extensions deploy checks that the default compute SA can receive
# Eventarc events (the extension's Firestore trigger), and otherwise tries to grant it
# itself with setIamPolicy, which the deployer can't do. Granted here once.
grant_project_role "serviceAccount:$COMPUTE_SA" roles/eventarc.eventReceiver

# --- 4b. Function secrets (Secret Manager) -------------------------------------
log "Ensuring function secrets in Secret Manager"
for secret in "${FUNCTION_SECRETS[@]}" "${GENERATED_SECRETS[@]}"; do
  if ! "${GC[@]}" secrets describe "$secret" >/dev/null 2>&1; then
    "${GC[@]}" secrets create "$secret" --replication-policy=user-managed --locations=europe-west1 >/dev/null
    ok "created secret $secret"
  fi
  if [[ -z "$("${GC[@]}" secrets versions list "$secret" --filter='state=ENABLED' --format='value(name)' --limit=1)" ]]; then
    if [[ " ${GENERATED_SECRETS[*]} " == *" $secret "* ]]; then
      openssl rand -base64 32 | tr -d '\n' | "${GC[@]}" secrets versions add "$secret" --data-file=- >/dev/null
    else
      [[ -t 0 ]] || die "Secret $secret has no value and stdin is not a terminal. Re-run interactively."
      read -rsp "    Value for $secret (input hidden): " value; echo
      [[ -n "$value" ]] || die "Empty value for $secret"
      printf %s "$value" | "${GC[@]}" secrets versions add "$secret" --data-file=- >/dev/null
      unset value
    fi
    ok "stored a version of $secret"
  else
    ok "$secret has a value (to rotate: gcloud secrets versions add $secret --data-file=- --project $PROJECT_ID, then redeploy)"
  fi
  # Runtime reads the value; the deployer must read/update the secret's IAM
  # policy (the Firebase CLI verifies access on every deploy). Scoped to this
  # secret only. The deployer already holds the DB URL via GitHub for migrations.
  "${GC[@]}" secrets add-iam-policy-binding "$secret" \
    --member="serviceAccount:$RUNTIME_SA" --role=roles/secretmanager.secretAccessor >/dev/null
  "${GC[@]}" secrets add-iam-policy-binding "$secret" \
    --member="serviceAccount:$DEPLOYER_SA" --role=roles/secretmanager.admin >/dev/null
  ok "$secret: accessor -> runtime SA, admin (this secret only) -> deployer"
done

# --- 4c. Hardening of default service accounts (opt-in, #92) -------------------
# The deployer may act as the default compute SA (Cloud Build) and the App Engine
# default SA (CLI pre-check). Google grants both roles/editor by default, which
# would let a compromised deploy credential act as a project Editor. Builds only
# need roles/cloudbuild.builds.builder (granted above); the function runs as the
# dedicated runtime SA. Google's own service agents (…@cloudservices…) are untouched.
if [[ "$HARDEN_DEFAULT_SAS" == "true" ]]; then
  log "Hardening default service accounts (removing roles/editor)"
  APPENGINE_SA="$PROJECT_ID@appspot.gserviceaccount.com"
  remove_binding() { # remove_binding MEMBER ROLE
    if "${GC[@]}" projects get-iam-policy "$PROJECT_ID" --format=json \
         | grep -q "\"$1\""; then
      "${GC[@]}" projects remove-iam-policy-binding "$PROJECT_ID" --member="$1" --role="$2" --condition=None >/dev/null 2>&1 \
        && ok "removed $2 from $1" || ok "$2 not bound to $1 (nothing to do)"
    fi
  }
  remove_binding "serviceAccount:$COMPUTE_SA" roles/editor
  remove_binding "serviceAccount:$APPENGINE_SA" roles/editor
  # Firestore-era leftover (the app database is Neon, ADR 0003). The runtime SA keeps
  # roles/datastore.user, granted above for the email queue (#224).
  remove_binding "serviceAccount:$DEPLOYER_SA" roles/datastore.indexAdmin
fi

# --- 4d. Firestore email queue (ADR 0011, #224) --------------------------------
# Firestore holds only the Trigger Email queue (`mail`, `mail_templates`). Client
# access is denied by firestore.rules, which the deploy workflow releases.
log "Ensuring the Firestore database $FIRESTORE_DATABASE (email queue)"
if DB_LOCATION="$("${GC[@]}" firestore databases describe --database="$FIRESTORE_DATABASE" --format='value(locationId)' 2>/dev/null)"; then
  ok "database $FIRESTORE_DATABASE exists in $DB_LOCATION"
  [[ "$DB_LOCATION" == "$FIRESTORE_LOCATION" ]] \
    || warn "database is in $DB_LOCATION, expected $FIRESTORE_LOCATION: check the Trigger Email DATABASE_REGION before installing the extension (ADR 0011)"
else
  "${GC[@]}" firestore databases create --database="$FIRESTORE_DATABASE" \
    --location="$FIRESTORE_LOCATION" --type=firestore-native >/dev/null
  ok "created database $FIRESTORE_DATABASE in $FIRESTORE_LOCATION"
fi

log "Ensuring the TTL policy $MAIL_COLLECTION.$MAIL_TTL_FIELD (queued mail deleted after expiry)"
TTL_STATE="$("${GC[@]}" firestore fields ttls list --database="$FIRESTORE_DATABASE" \
  --collection-group="$MAIL_COLLECTION" --format='value(name.basename(),ttlConfig.state)' 2>/dev/null \
  | awk -v f="$MAIL_TTL_FIELD" '$1 == f { print $2 }')"
if [[ "$TTL_STATE" == "ACTIVE" || "$TTL_STATE" == "CREATING" ]]; then
  ok "TTL policy on $MAIL_TTL_FIELD is $TTL_STATE"
else
  # --async: building the policy can take a while; the list command shows progress.
  "${GC[@]}" firestore fields ttls update "$MAIL_TTL_FIELD" --database="$FIRESTORE_DATABASE" \
    --collection-group="$MAIL_COLLECTION" --enable-ttl --async >/dev/null
  ok "TTL policy on $MAIL_TTL_FIELD requested (check: gcloud firestore fields ttls list --project $PROJECT_ID)"
fi

# --- 4d'. Trigger Email: SMTP key secret and log exclusion (#225, ADR 0011) ------
log "Ensuring the Trigger Email SMTP key secret $EMAIL_SMTP_SECRET"
if ! "${GC[@]}" secrets describe "$EMAIL_SMTP_SECRET" >/dev/null 2>&1; then
  "${GC[@]}" secrets create "$EMAIL_SMTP_SECRET" --replication-policy=user-managed --locations=europe-west1 >/dev/null
  ok "created secret $EMAIL_SMTP_SECRET (no value yet)"
fi
if [[ -z "$("${GC[@]}" secrets versions list "$EMAIL_SMTP_SECRET" --filter='state=ENABLED' --format='value(name)' --limit=1)" ]]; then
  # Optional: the Brevo account may not exist yet (#117). The deploy installs Trigger Email
  # only once EMAIL_EXTENSION is `on`, which needs a value here first.
  value=""
  if [[ -t 0 ]]; then
    read -rsp "    Brevo SMTP key for $EMAIL_SMTP_SECRET (input hidden; Enter to skip): " value; echo
  fi
  if [[ -n "$value" ]]; then
    printf %s "$value" | "${GC[@]}" secrets versions add "$EMAIL_SMTP_SECRET" --data-file=- >/dev/null
    ok "stored a version of $EMAIL_SMTP_SECRET"
  else
    warn "$EMAIL_SMTP_SECRET has no value: keep EMAIL_EXTENSION off until it has one (docs/firebase-deployment.md, Trigger Email)"
  fi
  unset value
else
  ok "$EMAIL_SMTP_SECRET has a value (to rotate: gcloud secrets versions add $EMAIL_SMTP_SECRET --data-file=- --project $PROJECT_ID, then redeploy)"
fi
# The Firebase CLI grants the Extensions service agent access to this secret on deploy, so
# the deployer administers this one secret. Not the runtime SA: the API never reads it.
"${GC[@]}" secrets add-iam-policy-binding "$EMAIL_SMTP_SECRET" \
  --member="serviceAccount:$DEPLOYER_SA" --role=roles/secretmanager.admin >/dev/null
ok "$EMAIL_SMTP_SECRET: admin (this secret only) -> deployer"

# The extension logs every message (recipient, rendered content) at info level before
# sending. Drop its logs below WARNING from the _Default bucket; its errors stay (ADR 0011 §2).
EXCLUSION="trigger-email-info"
if "${GC[@]}" logging sinks describe _Default --format='value(exclusions[].name)' 2>/dev/null | tr ';' '\n' | grep -qx "$EXCLUSION"; then
  ok "log exclusion $EXCLUSION exists"
else
  "${GC[@]}" logging sinks update _Default \
    --add-exclusion="name=$EXCLUSION,filter=resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$EMAIL_EXTENSION_SERVICE\" AND severity<WARNING" >/dev/null
  ok "log exclusion $EXCLUSION added (Trigger Email logs below WARNING are not stored)"
fi

# --- 4e. Budget alert (opt-in, #130) ------------------------------------------
# Phone sign-in SMS are billed per message; a budget alert is the last line of
# defence against SMS pumping (after the TN-only region policy and App Check).
if [[ -n "$BUDGET_AMOUNT" ]]; then
  log "Ensuring a monthly budget alert of $BUDGET_AMOUNT"
  [[ "$BUDGET_AMOUNT" =~ ^[0-9]+(\.[0-9]+)?[A-Z]{3}$ ]] || die "--budget must look like 20USD or 50EUR"
  BUDGET_NAME="$PROJECT_ID monthly budget"
  BILLING_ACCOUNT="$("${GC[@]}" billing projects describe "$PROJECT_ID" --format='value(billingAccountName)' 2>/dev/null | sed 's|^billingAccounts/||')"
  if [[ -z "$BILLING_ACCOUNT" ]]; then
    warn "could not read the billing account of $PROJECT_ID; budget skipped"
  elif ! "${GC[@]}" services enable billingbudgets.googleapis.com >/dev/null 2>&1; then
    warn "could not enable billingbudgets.googleapis.com; budget skipped"
  elif EXISTING="$("${GC[@]}" billing budgets list --billing-account="$BILLING_ACCOUNT" \
        --filter="displayName=\"$BUDGET_NAME\"" --format='value(name)' 2>/dev/null)"; then
    if [[ -n "$EXISTING" ]]; then
      ok "budget '$BUDGET_NAME' already exists (change the amount in the console: Billing > Budgets & alerts)"
    elif "${GC[@]}" billing budgets create --billing-account="$BILLING_ACCOUNT" \
        --display-name="$BUDGET_NAME" --budget-amount="$BUDGET_AMOUNT" \
        --filter-projects="projects/$PROJECT_ID" --calendar-period=month \
        --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 \
        --threshold-rule=percent=1.0 --threshold-rule=percent=1.0,basis=forecasted-spend >/dev/null; then
      ok "budget '$BUDGET_NAME' created: e-mails to billing admins at 50%, 90%, 100% and forecast 100%"
    else
      warn "budget creation failed (needs Billing Account Administrator or Costs Manager); create it in the console"
    fi
  else
    warn "no permission to list budgets on billing account $BILLING_ACCOUNT; create it in the console"
  fi
fi

# --- 4e2. Uptime check and alerts (opt-in, #61) -------------------------------
# One e-mail channel, an uptime check of the API health endpoint every 5 minutes
# with an alert, and an alert on ERROR logs of the functions (2nd gen functions log
# as Cloud Run services). Matched by display name, so re-running is safe; change
# thresholds in the console (Monitoring > Alerting). Paging is out of scope.
if [[ -n "$ALERT_EMAIL" ]]; then
  log "Ensuring the monitoring alerts (to $ALERT_EMAIL)"
  [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[a-z]{2,}$ ]] || die "--alert-email must be an e-mail address"
  MON="https://monitoring.googleapis.com/v3/projects/$PROJECT_ID"
  # find_named LIST_URL COLLECTION DISPLAY_NAME -> prints the resource name, or nothing
  find_named() {
    api GET "$1?pageSize=200" | python3 -c '
import json, sys
items = json.load(sys.stdin).get(sys.argv[1], [])
print(next((i["name"] for i in items if i.get("displayName") == sys.argv[2]), ""))' "$2" "$3"
  }
  # create_named LIST_URL COLLECTION JSON -> prints the created resource name
  create_named() { api POST "$1" "$3" | python3 -c 'import json, sys; print(json.load(sys.stdin)["name"])'; }

  CHANNEL_NAME="Dropi team e-mail"
  CHANNEL="$(find_named "$MON/notificationChannels" notificationChannels "$CHANNEL_NAME")"
  if [[ -z "$CHANNEL" ]]; then
    CHANNEL="$(create_named "$MON/notificationChannels" notificationChannels \
      "{\"type\":\"email\",\"displayName\":\"$CHANNEL_NAME\",\"labels\":{\"email_address\":\"$ALERT_EMAIL\"}}")"
    ok "notification channel created (confirm the address in the console if asked)"
  else
    ok "notification channel '$CHANNEL_NAME' exists (change the address in the console)"
  fi

  UPTIME_NAME="API health ($PROJECT_ID.web.app/api/healthz)"
  UPTIME="$(find_named "$MON/uptimeCheckConfigs" uptimeCheckConfigs "$UPTIME_NAME")"
  if [[ -z "$UPTIME" ]]; then
    UPTIME="$(create_named "$MON/uptimeCheckConfigs" uptimeCheckConfigs "{
      \"displayName\":\"$UPTIME_NAME\",
      \"monitoredResource\":{\"type\":\"uptime_url\",\"labels\":{\"project_id\":\"$PROJECT_ID\",\"host\":\"$PROJECT_ID.web.app\"}},
      \"httpCheck\":{\"path\":\"/api/healthz\",\"port\":443,\"useSsl\":true,\"validateSsl\":true,\"requestMethod\":\"GET\",
                    \"acceptedResponseStatusCodes\":[{\"statusValue\":200}]},
      \"period\":\"300s\",\"timeout\":\"10s\"}")"
    ok "uptime check created: https://$PROJECT_ID.web.app/api/healthz every 5 min"
  else
    ok "uptime check '$UPTIME_NAME' exists"
  fi
  CHECK_ID="${UPTIME##*/}"

  POLICY_UPTIME="API health check failing"
  if [[ -z "$(find_named "$MON/alertPolicies" alertPolicies "$POLICY_UPTIME")" ]]; then
    create_named "$MON/alertPolicies" alertPolicies "{
      \"displayName\":\"$POLICY_UPTIME\",\"combiner\":\"OR\",\"notificationChannels\":[\"$CHANNEL\"],
      \"conditions\":[{\"displayName\":\"/api/healthz fails from more than one region\",\"conditionThreshold\":{
        \"filter\":\"metric.type=\\\"monitoring.googleapis.com/uptime_check/check_passed\\\" AND metric.label.check_id=\\\"$CHECK_ID\\\" AND resource.type=\\\"uptime_url\\\"\",
        \"aggregations\":[{\"alignmentPeriod\":\"1200s\",\"perSeriesAligner\":\"ALIGN_NEXT_OLDER\",\"crossSeriesReducer\":\"REDUCE_COUNT_FALSE\",\"groupByFields\":[\"resource.label.*\"]}],
        \"comparison\":\"COMPARISON_GT\",\"thresholdValue\":1,\"duration\":\"60s\",\"trigger\":{\"count\":1}}}]}" >/dev/null
    ok "alert policy '$POLICY_UPTIME' created"
  else
    ok "alert policy '$POLICY_UPTIME' exists"
  fi

  POLICY_ERRORS="API or job ERROR logs"
  if [[ -z "$(find_named "$MON/alertPolicies" alertPolicies "$POLICY_ERRORS")" ]]; then
    create_named "$MON/alertPolicies" alertPolicies "{
      \"displayName\":\"$POLICY_ERRORS\",\"combiner\":\"OR\",\"notificationChannels\":[\"$CHANNEL\"],
      \"conditions\":[{\"displayName\":\"severity>=ERROR in the api function or a scheduled job\",\"conditionMatchedLog\":{
        \"filter\":\"resource.type=\\\"cloud_run_revision\\\" AND resource.labels.service_name=(\\\"api\\\" OR \\\"smsrelay\\\" OR \\\"retentionpurge\\\" OR \\\"cashclosecheck\\\" OR \\\"outboxsweep\\\") AND severity>=ERROR\"}}],
      \"alertStrategy\":{\"notificationRateLimit\":{\"period\":\"300s\"},\"autoClose\":\"1800s\"}}" >/dev/null
    ok "alert policy '$POLICY_ERRORS' created (at most one e-mail per 5 min)"
  else
    ok "alert policy '$POLICY_ERRORS' exists"
  fi
fi

# --- 4f. Nightly database backup bucket (#57) ----------------------------------
# Dumps hold personal data: EU location, uniform access, public access prevented,
# deleted after BACKUP_RETENTION_DAYS. The backup SA may only create objects in this
# bucket: it can't read, list, overwrite or delete them, so a leaked backup
# credential can neither read old dumps nor destroy them.
BACKUP_SA="$BACKUP_SA_ID@$PROJECT_ID.iam.gserviceaccount.com"
BACKUP_BUCKET="gs://$PROJECT_ID-db-backups"
log "Ensuring the database backup bucket $BACKUP_BUCKET"
ensure_sa "$BACKUP_SA_ID" "Nightly database backup (GitHub Actions)"
if ! "${GC[@]}" storage buckets describe "$BACKUP_BUCKET" >/dev/null 2>&1; then
  "${GC[@]}" storage buckets create "$BACKUP_BUCKET" --location="$BACKUP_LOCATION" \
    --uniform-bucket-level-access --public-access-prevention >/dev/null
  ok "created $BACKUP_BUCKET in $BACKUP_LOCATION"
fi
lifecycle_file="$(mktemp)"
printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":%d}}]}\n' "$BACKUP_RETENTION_DAYS" >"$lifecycle_file"
"${GC[@]}" storage buckets update "$BACKUP_BUCKET" --uniform-bucket-level-access \
  --public-access-prevention --lifecycle-file="$lifecycle_file" >/dev/null
rm -f "$lifecycle_file"
ok "uniform access, public access prevented, objects deleted after $BACKUP_RETENTION_DAYS days"
"${GC[@]}" storage buckets add-iam-policy-binding "$BACKUP_BUCKET" \
  --member="serviceAccount:$BACKUP_SA" --role=roles/storage.objectCreator >/dev/null
ok "roles/storage.objectCreator on $BACKUP_BUCKET only -> $BACKUP_SA"
RESTORE_CHECK_SA="$RESTORE_CHECK_SA_ID@$PROJECT_ID.iam.gserviceaccount.com"
ensure_sa "$RESTORE_CHECK_SA_ID" "Weekly backup restore check (GitHub Actions)"
"${GC[@]}" storage buckets add-iam-policy-binding "$BACKUP_BUCKET" \
  --member="serviceAccount:$RESTORE_CHECK_SA" --role=roles/storage.objectViewer >/dev/null
ok "roles/storage.objectViewer on $BACKUP_BUCKET only -> $RESTORE_CHECK_SA (read, never write or delete)"

# --- 4g. File buckets (ADR 0019, #105) -----------------------------------------
# Proof photos and courier documents. Private: EU, uniform access, public access
# prevented. Files move only through the API; the runtime SA may create and read
# objects in these two buckets and nowhere else. It can't delete or overwrite:
# purging is the lifecycle rule or a scheduled job (#115) with its own review. The
# deployer gets no Storage data role.
PROOFS_BUCKET="gs://$PROJECT_ID-proofs"
DOCS_BUCKET="gs://$PROJECT_ID-courier-docs"
log "Ensuring the file buckets $PROOFS_BUCKET and $DOCS_BUCKET"
for bucket in "$PROOFS_BUCKET" "$DOCS_BUCKET"; do
  if ! "${GC[@]}" storage buckets describe "$bucket" >/dev/null 2>&1; then
    "${GC[@]}" storage buckets create "$bucket" --location="$FILES_LOCATION" \
      --uniform-bucket-level-access --public-access-prevention >/dev/null
    ok "created $bucket in $FILES_LOCATION"
  fi
  "${GC[@]}" storage buckets update "$bucket" --uniform-bucket-level-access --public-access-prevention >/dev/null
  for role in roles/storage.objectCreator roles/storage.objectViewer; do
    "${GC[@]}" storage buckets add-iam-policy-binding "$bucket" \
      --member="serviceAccount:$RUNTIME_SA" --role="$role" >/dev/null
  done
  ok "$bucket: private, objectCreator + objectViewer on this bucket only -> $RUNTIME_SA"
done
lifecycle_file="$(mktemp)"
printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":%d}}]}\n' "$PROOF_RETENTION_DAYS" >"$lifecycle_file"
"${GC[@]}" storage buckets update "$PROOFS_BUCKET" --lifecycle-file="$lifecycle_file" >/dev/null
rm -f "$lifecycle_file"
ok "$PROOFS_BUCKET: objects deleted after $PROOF_RETENTION_DAYS days"
# No lifecycle on the documents bucket: documents are kept until 90 days after the
# courier's offboarding (docs/privacy/retention.md, #176), which an age rule can't
# express. The scheduled purge (#115) deletes them.
ok "$DOCS_BUCKET: no age rule; documents are purged 90 days after offboarding (#115)"

# --- 5. Workload Identity Federation -----------------------------------------
log "Ensuring Workload Identity Pool '$POOL_ID'"
if ! "${GC[@]}" iam workload-identity-pools describe "$POOL_ID" --location=global >/dev/null 2>&1; then
  "${GC[@]}" iam workload-identity-pools create "$POOL_ID" --location=global \
    --display-name="GitHub Actions"
fi
ok "pool: $POOL_ID"

PROVIDER_ARGS=(
  --location=global
  --workload-identity-pool="$POOL_ID"
  --display-name="GitHub Actions OIDC"
  --issuer-uri="https://token.actions.githubusercontent.com"
  # attribute.deploy_target = "<environment>:<ref>", e.g. "production:refs/heads/main".
  # Binding on it means a token is only usable when the job runs in that GitHub
  # Environment AND the workflow was triggered from that branch, independently
  # of whether GitHub Environment branch protection is available on your plan.
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment,attribute.ref=assertion.ref,attribute.deploy_target=assertion.environment + ':' + assertion.ref"
  # Only tokens minted for THIS repository (by immutable numeric ID) are accepted.
  --attribute-condition="assertion.repository_id == '$GITHUB_REPO_ID'"
)
log "Ensuring OIDC provider '$PROVIDER_ID' (restricted to repo id $GITHUB_REPO_ID)"
if "${GC[@]}" iam workload-identity-pools providers describe "$PROVIDER_ID" \
     --location=global --workload-identity-pool="$POOL_ID" >/dev/null 2>&1; then
  "${GC[@]}" iam workload-identity-pools providers update-oidc "$PROVIDER_ID" "${PROVIDER_ARGS[@]}" >/dev/null
  ok "provider updated"
else
  "${GC[@]}" iam workload-identity-pools providers create-oidc "$PROVIDER_ID" "${PROVIDER_ARGS[@]}" >/dev/null
  ok "provider created"
fi

POOL_RESOURCE="projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL_ID"
log "Allowing GitHub Environment(s) to impersonate the deployer"
for entry in "${ENVIRONMENTS[@]}"; do
  env="${entry%%=*}"; branch="${entry#*=}"
  # Only jobs that run in this GitHub Environment (and therefore pass its
  # protection rules) AND were triggered from this branch get credentials.
  "${GC[@]}" iam service-accounts add-iam-policy-binding "$DEPLOYER_SA" \
    --role=roles/iam.workloadIdentityUser \
    --member="principalSet://iam.googleapis.com/$POOL_RESOURCE/attribute.deploy_target/$env:refs/heads/$branch" >/dev/null
  ok "environment '$env' on branch '$branch' -> $DEPLOYER_SA"
done

log "Allowing the '$BACKUP_ENVIRONMENT' GitHub Environment to impersonate the backup SA (#57)"
"${GC[@]}" iam service-accounts add-iam-policy-binding "$BACKUP_SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL_RESOURCE/attribute.deploy_target/$BACKUP_ENVIRONMENT:refs/heads/$BACKUP_BRANCH" >/dev/null
ok "environment '$BACKUP_ENVIRONMENT' on branch '$BACKUP_BRANCH' -> $BACKUP_SA"

log "Allowing the '$RESTORE_CHECK_ENVIRONMENT' GitHub Environment to impersonate the restore-check SA (#62)"
"${GC[@]}" iam service-accounts add-iam-policy-binding "$RESTORE_CHECK_SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL_RESOURCE/attribute.deploy_target/$RESTORE_CHECK_ENVIRONMENT:refs/heads/$BACKUP_BRANCH" >/dev/null
ok "environment '$RESTORE_CHECK_ENVIRONMENT' on branch '$BACKUP_BRANCH' -> $RESTORE_CHECK_SA"

log "Allowing the '$RESTORE_DRILL_ENVIRONMENT' GitHub Environment to impersonate the restore-check SA (#184)"
"${GC[@]}" iam service-accounts add-iam-policy-binding "$RESTORE_CHECK_SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL_RESOURCE/attribute.deploy_target/$RESTORE_DRILL_ENVIRONMENT:refs/heads/$BACKUP_BRANCH" >/dev/null
ok "environment '$RESTORE_DRILL_ENVIRONMENT' on branch '$BACKUP_BRANCH' -> $RESTORE_CHECK_SA (read the dump only)"

# --- 6. Output ----------------------------------------------------------------
WIF_PROVIDER="$POOL_RESOURCE/providers/$PROVIDER_ID"
log "Done. Configure these GitHub Environment variables (not secrets; none are sensitive):"
for entry in "${ENVIRONMENTS[@]}"; do
  env="${entry%%=*}"
  cat <<EOF

  Environment: $env
    GCP_PROJECT_ID                  = $PROJECT_ID
    GCP_WORKLOAD_IDENTITY_PROVIDER  = $WIF_PROVIDER
    GCP_DEPLOY_SERVICE_ACCOUNT      = $DEPLOYER_SA

  Or, as a repository admin, with the GitHub CLI:
    gh api -X PUT repos/$GITHUB_REPO/environments/$env >/dev/null
    gh variable set GCP_PROJECT_ID                 -R $GITHUB_REPO --env $env --body '$PROJECT_ID'
    gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER -R $GITHUB_REPO --env $env --body '$WIF_PROVIDER'
    gh variable set GCP_DEPLOY_SERVICE_ACCOUNT     -R $GITHUB_REPO --env $env --body '$DEPLOYER_SA'
EOF
done
cat <<EOF

  Environment: $BACKUP_ENVIRONMENT (nightly database backup, #57; see docs/runbooks/backup.md)
    GCP_PROJECT_ID                  = $PROJECT_ID
    GCP_WORKLOAD_IDENTITY_PROVIDER  = $WIF_PROVIDER
    GCP_BACKUP_SERVICE_ACCOUNT      = $BACKUP_SA
    BACKUP_BUCKET                   = ${BACKUP_BUCKET#gs://}
    secret DATABASE_URL_BACKUP      = direct (non-pooled) URL of the dropi_backup role

  Or, as a repository admin, with the GitHub CLI:
    gh api -X PUT repos/$GITHUB_REPO/environments/$BACKUP_ENVIRONMENT >/dev/null
    gh variable set GCP_PROJECT_ID                 -R $GITHUB_REPO --env $BACKUP_ENVIRONMENT --body '$PROJECT_ID'
    gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER -R $GITHUB_REPO --env $BACKUP_ENVIRONMENT --body '$WIF_PROVIDER'
    gh variable set GCP_BACKUP_SERVICE_ACCOUNT     -R $GITHUB_REPO --env $BACKUP_ENVIRONMENT --body '$BACKUP_SA'
    gh variable set BACKUP_BUCKET                  -R $GITHUB_REPO --env $BACKUP_ENVIRONMENT --body '${BACKUP_BUCKET#gs://}'
    gh secret set DATABASE_URL_BACKUP              -R $GITHUB_REPO --env $BACKUP_ENVIRONMENT   # paste the URL when prompted

  Environment: $RESTORE_CHECK_ENVIRONMENT (weekly backup restore check, #62; no secrets)
    gh api -X PUT repos/$GITHUB_REPO/environments/$RESTORE_CHECK_ENVIRONMENT >/dev/null
    gh variable set GCP_PROJECT_ID                    -R $GITHUB_REPO --env $RESTORE_CHECK_ENVIRONMENT --body '$PROJECT_ID'
    gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER    -R $GITHUB_REPO --env $RESTORE_CHECK_ENVIRONMENT --body '$WIF_PROVIDER'
    gh variable set GCP_RESTORE_CHECK_SERVICE_ACCOUNT -R $GITHUB_REPO --env $RESTORE_CHECK_ENVIRONMENT --body '$RESTORE_CHECK_SA'
    gh variable set BACKUP_BUCKET                     -R $GITHUB_REPO --env $RESTORE_CHECK_ENVIRONMENT --body '${BACKUP_BUCKET#gs://}'
    Restrict its deployment branches to main (Settings -> Environments -> restore-check).

  Environment: $RESTORE_DRILL_ENVIRONMENT (quarterly restore drill, #184; secret: a project-scoped Neon API key)
    gh api -X PUT repos/$GITHUB_REPO/environments/$RESTORE_DRILL_ENVIRONMENT >/dev/null
    gh variable set GCP_PROJECT_ID                    -R $GITHUB_REPO --env $RESTORE_DRILL_ENVIRONMENT --body '$PROJECT_ID'
    gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER    -R $GITHUB_REPO --env $RESTORE_DRILL_ENVIRONMENT --body '$WIF_PROVIDER'
    gh variable set GCP_RESTORE_CHECK_SERVICE_ACCOUNT -R $GITHUB_REPO --env $RESTORE_DRILL_ENVIRONMENT --body '$RESTORE_CHECK_SA'
    gh variable set BACKUP_BUCKET                     -R $GITHUB_REPO --env $RESTORE_DRILL_ENVIRONMENT --body '${BACKUP_BUCKET#gs://}'
    gh variable set NEON_PROJECT_ID                   -R $GITHUB_REPO --env $RESTORE_DRILL_ENVIRONMENT --body '<Neon project id>'
    gh secret set NEON_API_KEY                        -R $GITHUB_REPO --env $RESTORE_DRILL_ENVIRONMENT   # project-scoped key, paste when prompted
    Optional: NEON_PARENT_BRANCH (default main), NEON_DATABASE (neondb), NEON_ROLE (neondb_owner).
    Restrict its deployment branches to main.
EOF
echo
