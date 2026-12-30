# Firebase deployment (GitHub Actions)

Dropi is deployed to Firebase entirely from GitHub Actions. After a one-time
bootstrap, the day-to-day workflow is:

1. Change variables in **GitHub → Settings → Environments** if needed.
2. Merge to `main`, then an allowed deployer (repository variable `PROD_DEPLOYERS`) runs **Actions → Deploy — production** (manual since #90).
3. GitHub Actions builds, validates, deploys, smoke-tests and reports the result.

No Firebase CLI login, service-account key or local deployment step is needed.

---

## 1. Architecture

```mermaid
flowchart LR
  user([Browser]) -->|https://dropi-tn.web.app| hosting[Firebase Hosting<br/>dist/hosting]
  hosting -->|"/api/** rewrite"| fn["Cloud Function (2nd gen) `api`<br/>europe-west1 · Express app"]
  hosting -->|"everything else"| index[index.html]
  fn -->|"DATABASE_URL (Secret Manager), pooled, TLS"| pg[(Neon PostgreSQL 18<br/>eu-central-1)]
  gha[GitHub Actions] -->|OIDC → Workload Identity Federation| deployer[github-deployer SA]
  deployer -->|firebase deploy| hosting & fn
  gha -->|"drizzle migrate (DATABASE_URL_DIRECT)"| pg
  fn -.->|"email queue only (ADR 0011)"| fs[(Firestore default<br/>eur3 · deny-all rules)]
```

| Piece | Source | Firebase / GCP service |
|---|---|---|
| Landing page (static, FR/AR) | `artifacts/dropi` (Vite build → `dist/public`) | Firebase Hosting (`/`) |
| Customer app (React, `/app`) | `artifacts/web` (Vite build → `dist`) | Firebase Hosting (`/app`, `/web-assets`) |
| API: `/api/healthz`, `/api/readyz`, `POST /api/waitlist`, `/api/seller-guide.pdf` | `artifacts/api-server` (Express 5). `src/function.ts` wraps it, `build.mjs --target=firebase` bundles it to `dist-firebase/` | Cloud Functions 2nd gen (`api`, `europe-west1`) |
| Waitlist data | `lib/db` (Drizzle schema), `lib/db/migrations` (committed SQL) | Neon PostgreSQL (outside Google Cloud), table `waitlist_signups` |
| Database credentials | `DATABASE_URL` | Google Secret Manager (function) + GitHub Environment secret (migrations) |
| Email queue (Trigger Email, ADR 0011) | `firestore.rules` (deny all client access), `firestore.indexes.json` (empty) | Firestore `(default)` database in `eur3`, collections `mail` and `mail_templates`; TTL on `mail.delivery.expireAt` |
| Deploy config | `firebase.json` | — |
| Project infrastructure (APIs, service accounts, IAM, WIF) | `infra/bootstrap.sh` | IAM, Workload Identity Federation |

Design decisions:

- **Same-origin API.** Hosting rewrites `/api/**` to the function, so the page keeps
  calling `fetch("/api/waitlist")`. You don't need CORS or an API URL.
- **PostgreSQL on Neon.** The API uses Drizzle (`lib/db`). Schema changes are committed
  migrations, applied by the deploy job *before* the new code goes live, and must be
  expand-only (`docs/adr/0002-migrations-expand-contract.md`). The function connects with
  Neon's **pooled** URL from Secret Manager; migrations use the **direct** URL. The
  connection string never reaches the browser: the page only calls `/api`.
- **Lazy database connection.** `lib/db` opens its pool on first use (max 2 connections per
  instance × `maxInstances: 5`). The Firebase CLI loads the bundle at deploy time without
  secrets, so an import-time connection would break deploys (CI checks this).
- **The project ID is never committed.** There's no `.firebaserc`. The workflows pass
  `--project "$GCP_PROJECT_ID"` from the GitHub Environment, and the function
  uses `serviceAccount: "dropi-api-runtime@"`, which expands to the current project.
- **Cost guards.** The function has `maxInstances: 5`, 256 MiB and a 30 s timeout. Old function
  container images are cleaned up automatically (`--force` sets the Artifact
  Registry cleanup policy).
- **Firestore is only the email queue** (ADR 0011, #224), not an application database
  (ADR 0003). Its rules deny every client read and write; only server identities (the
  runtime SA and the Trigger Email extension) write, and they bypass rules. Queued mail
  expires through a TTL policy on `delivery.expireAt` created by the bootstrap.
- **Not used, so not configured:** Firebase Authentication, App Check,
  Realtime Database. See §10 to add them.

### Files

```
.github/
  actions/setup-workspace/     pnpm + Node 22 + frozen install            (composite)
  actions/build-and-verify/    typecheck, tests, builds, config validation (composite)
  actions/setup-firebase-cli/  pinned firebase-tools                      (composite)
  workflows/ci.yml             pull requests
  workflows/_deploy.yml        reusable deploy job (all environments)
  workflows/deploy-production.yml   manual production deploy (PROD_DEPLOYERS)
  workflows/grant-role.yml          manual, audited staff/courier role changes (PROD_DEPLOYERS, #160)
  workflows/set-config.yml          manual, audited feature-flag changes (PROD_DEPLOYERS, #75)
  actions/require-prod-operator/    shared guard: PROD_DEPLOYERS, main, typed confirmation
infra/
  bootstrap.sh                 one-time / idempotent GCP + WIF provisioning
  validate-firebase-config.mjs firebase.json ↔ built artifacts consistency checks (incl. CSP hashes)
  smoke-test.sh                read-only post-deploy checks
  report-smoke-failure.sh      opens/updates the issue when the post-deploy smoke test fails (#70)
  emulator-test.sh             full-stack test: emulators (Hosting + function) -> Postgres
  firestore-rules-test/        Firestore rules test in the emulator (npm ci from its lockfile)
lib/db/migrations/             committed SQL migrations (drizzle-kit)
firebase.json
firestore.rules                deny-all rules (email queue, ADR 0011)
firestore.indexes.json         no indexes
```

---

## 2. How GitHub Actions authenticates (Workload Identity Federation)

There are no long-lived keys anywhere.

1. The deploy job declares `permissions: id-token: write` and runs in a GitHub
   Environment (`production`).
2. GitHub issues a short-lived OIDC token with claims such as
   `repository_id`, `environment` and `ref`.
3. `google-github-actions/auth` exchanges the token with the Workload Identity
   Pool `github`, provider `github-actions`, in the Firebase project.
4. The provider **only accepts tokens from repository ID `1475773238`**
   (`Dropi-tn/Dropi`). The ID is checked rather than the name, so the repo
   can be renamed or transferred (it was moved from a personal account to the
   `Dropi-tn` org without any change), while a deleted-and-recreated repo with the
   same name is rejected.
5. Only the identity `deploy_target = "production:refs/heads/main"` may
   impersonate the `github-deployer` service account. That means a job running in
   the `production` Environment **and** triggered from `main`. A workflow on another
   branch that claims `environment: production` gets no credentials, even
   if GitHub's own branch rules for the Environment aren't available on your plan.
6. The action writes a temporary credentials file that the Firebase CLI and `gcloud`
   use for the rest of the job. Tokens expire after 1 hour and are masked in logs.

**When WIF isn't possible** (for example a CI system without OIDC), the fallback is a
JSON key for `github-deployer`, stored in a GitHub **Secret** `GCP_SA_KEY` and
passed as `credentials_json:` to the auth action. Avoid it here: every
operation this pipeline needs works with WIF.

---

## 3. One-time setup

You need two things:

- **(A)** The Google account that owns the Firebase project `dropi-tn` (Owner role).
- **(B)** A **repository admin** of `Dropi-tn/Dropi`. Collaborators with
  *Write* access can't create Environments or variables.

### A. Bootstrap Google Cloud (in Cloud Shell; your laptop isn't touched)

1. In a browser profile signed in with your **personal** Google account (the
   one that owns `dropi-tn`), open <https://shell.cloud.google.com/>.
   Your work account and local `gcloud` setup are unaffected.
2. Get the script into Cloud Shell. Either:
   - open `infra/bootstrap.sh` on GitHub → **Raw** → copy, then in Cloud Shell run
     `cat > bootstrap.sh`, paste, and press `Ctrl-D`, or
   - use Cloud Shell's **⋮ → Upload** menu to upload `infra/bootstrap.sh`.
3. Run:

   ```bash
   gcloud config set project dropi-tn
   bash bootstrap.sh \
     --project dropi-tn \
     --github-repo Dropi-tn/Dropi \
     --github-repo-id 1475773238 \
     --environment production=main
   ```

   The script asks for confirmation. Then it:
   - enables the required APIs (`REQUIRED_APIS` in the script)
   - checks that the project is on the Blaze plan
   - creates the default Hosting site `dropi-tn` if it's missing
   - creates the Secret Manager secret `DATABASE_URL` and **prompts (hidden) for its value**
     the first time: paste Neon's *pooled* connection string. Grants read access to the
     function's runtime SA and admin on that one secret to the deployer.
   - creates `WEBHOOK_SIGNING_KEY` with a **generated** random value (32 bytes from
     `openssl rand`, never shown or typed; `GENERATED_SECRETS` in the script), with the same
     access. It is the master key shop webhook secrets are derived from (#194, ADR 0021).
     Rotating it changes every shop's webhook secret: don't, unless it leaked.
   - creates the service accounts and IAM bindings (§4)
   - creates the WIF pool and provider, and binds the `production` Environment on `main`.

   It ends by printing the three variable values for step B. It's safe to
   re-run at any time: every step is idempotent.

### B. Configure GitHub (repository admin)

**Settings → Environments → New environment → `production`**

- *Deployment branches and tags*: **Selected branches → `main`** (if available on your plan).
- *Required reviewers*: add yourself, if you want a manual approval click before each
  production deploy (if available on your plan).
- *Environment variables*: use the values printed by the bootstrap (§5).

Or with the GitHub CLI, as the repo admin:

```bash
gh api -X PUT repos/Dropi-tn/Dropi/environments/production
gh variable set GCP_PROJECT_ID                 -R Dropi-tn/Dropi --env production --body 'dropi-tn'
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER -R Dropi-tn/Dropi --env production --body 'projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/providers/github-actions'
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT     -R Dropi-tn/Dropi --env production --body 'github-deployer@dropi-tn.iam.gserviceaccount.com'
```

> GitHub plan note: for **private** repositories, Environment protection
> rules (required reviewers, branch policies) depend on the repo owner's GitHub
> plan. The pipeline doesn't rely on them. Production is already guarded by the
> workflow (runs only from `main`, typed confirmation for manual runs, commit must
> be on `main`) and by Google IAM (credentials only for `production` + `main`).

> **Status (2026-12-05):** steps A and B are done for `production`: the
> `production` Environment exists with its three variables, the secrets
> `DATABASE_URL` / `DATABASE_URL_DIRECT`, and a deployment branch policy that allows only
> `main`. The first bootstrap run created a Firestore database that is no longer used
> (free while empty); **re-run the bootstrap once** to add the Secret Manager secret. No required reviewers are configured, so merges
> to `main` deploy automatically.

### C. First deployment

Merge the PR that introduced this setup into `main`. **Actions → Deploy —
production** runs and reports the URL. Or trigger it by hand (§7).

---

### D. Firebase Authentication (console only, #128)

The Identity Toolkit configuration can't be deployed by the Firebase CLI, so these
settings are made once in the Firebase console (**Authentication**) by a project Owner.
Their APIs (`identitytoolkit`, `firebaseappcheck`, `recaptchaenterprise`) are in
`REQUIRED_APIS`. Applied to `dropi-tn` on 2026-12-09.

| Setting | Where | Value |
|---|---|---|
| Identity Platform | Settings → Upgrade | upgraded (decision 2026-12-08, #52); needed for the SMS region policy and staff MFA |
| Phone provider | Sign-in method → Phone | enabled |
| Google and Email/Password providers (ADR 0016, #303) | Sign-in method → Google; Email/Password | enabled (email link sign-in off). Keep **one account per email address** (User account linking, default). Templates → set the sender name and French text of the password-reset and verification emails |
| SMS region policy | Settings → SMS region policy | **Allow** list: Tunisia (TN) only (SMS-pumping defence, #130) |
| Authorized domains | Settings → Authorized domains | `localhost`, `dropi-tn.firebaseapp.com`, `dropi-tn.web.app` (add the custom domain when bought, #199) |
| Staff MFA: TOTP (#104) | Not in the console UI: enable it once with the Identity Toolkit API (below) | TOTP enabled, 5 adjacent intervals (SMS second factor stays off). Applied 2026-12-12; the config check on that day showed it had not been applied on 2026-12-09 |
| Password policy (#374, ASVS 6.2.1) | Settings → Password policy | **Require enforcement**, minimum length **8**, no character-class rules (ASVS 6.2.5). Common passwords (6.2.4) are not checked: Firebase has no list; accepted risk in the [security baseline](engineering/security-baseline.md) (F6). Applied 2026-12-12: a 7-character sign-up answers `PASSWORD_DOES_NOT_MEET_REQUIREMENTS` |
| Test phone number | Sign-in method → Phone → Phone numbers for testing | `+216 20000001`, code `123456`: no SMS is sent, used for manual checks |

The API needs no extra IAM to verify ID tokens (public keys). Check from any machine
(the web API key is public by design; it is served at `/__/firebase/init.json`):

```bash
KEY=$(curl -s https://dropi-tn.web.app/__/firebase/init.json | python3 -c 'import json,sys;print(json.load(sys.stdin)["apiKey"])')
curl -s "https://identitytoolkit.googleapis.com/v1/projects?key=$KEY"          # authorizedDomains
# Test number: a session is returned without a real reCAPTCHA token and no SMS is sent
curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=$KEY" \
  -H 'content-type: application/json' -d '{"phoneNumber":"+21620000001","recaptchaToken":"test"}'
```

Enable TOTP for staff MFA (#104), as a project Owner, then check it:

```bash
curl -s -X PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/dropi-tn/config?updateMask=mfa" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "X-Goog-User-Project: dropi-tn" -H 'content-type: application/json' \
  -d '{"mfa":{"providerConfigs":[{"state":"ENABLED","totpProviderConfig":{"adjacentIntervals":5}}]}}'
curl -s "https://identitytoolkit.googleapis.com/admin/v2/projects/dropi-tn/config" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "X-Goog-User-Project: dropi-tn" | grep -A6 '"mfa"'
```
Password policy (#374), the same way, then check that a 7-character password is refused (`PASSWORD_DOES_NOT_MEET_REQUIREMENTS`) with a throwaway address, and delete nothing else:

```bash
curl -s -X PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/dropi-tn/config?updateMask=passwordPolicyConfig" \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "X-Goog-User-Project: dropi-tn" -H 'content-type: application/json' \
  -d '{"passwordPolicyConfig":{"passwordPolicyEnforcementState":"ENFORCE","passwordPolicyVersions":[{"customStrengthOptions":{"minPasswordLength":8}}]}}'
curl -s -X POST "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$KEY" -H 'content-type: application/json' \
  -d '{"email":"policy-check-'$RANDOM'@example.com","password":"Abc1234","returnSecureToken":false}' | grep -o '"message": "[A-Z_]*'
```

Enrolment is optional until the `staff_mfa_required` flag is on (§8, *Turning a feature flag on or off*).

CI and local tests use the **Auth emulator** (`firebase emulators:exec --only auth`), never this project.

**Abuse protection (#130).** Phone sign-in SMS are billed per message, so SMS pumping is the main cost risk:
- **SMS region policy**: Tunisia only (table above). The API also refuses to create or move an account to a non-`+216` number (`403 phone_country_not_supported`).
- **App Check on the API**: every `/api/v1` request in the deployed function must carry a valid `X-Firebase-AppCheck` token, or it gets `401 app_check_required` / `app_check_failed`. It's off in tests and emulators; `APP_CHECK_ENFORCE=true|false` overrides. The post-deploy smoke test checks it.
- **App Check registration**: a console step, to do when the web app ships (#131/#133):
  1. Go to **App Check → Apps**.
  2. Register the web app with **reCAPTCHA Enterprise** (create the site key for `dropi-tn.web.app` and `dropi-tn.firebaseapp.com`). Put the site key in the GitHub Environment variable **`APP_CHECK_SITE_KEY`** and redeploy, so the customer app sends App Check tokens. The Expo courier app uses Play Integrity (ADR 0014).
  3. Watch the **Authentication** metrics until almost every request is verified.
  4. Then go to **App Check → APIs → Identity Toolkit → Enforce**, so Firebase refuses to send SMS to unverified clients.
  Don't enforce before the app sends App Check tokens: sign-in would stop working.
- **Firebase's own limits**: Identity Platform rate-limits verification codes per phone number and per IP by itself. On the API side, `POST /api/v1/me` (sign-in provisioning) allows 30 calls per hour per IP address (429 `rate_limited` beyond, #119 limiter), and the waitlist has its own limits (#120).
- **Budget alert**: run `bash bootstrap.sh … --budget 20USD` once, using the billing account's currency. It creates a monthly project budget that e-mails the billing admins at 50 %, 90 % and 100 %, and at a forecast of 100 %. It needs Billing Account Administrator or Costs Manager on the billing account; otherwise create it in **Billing → Budgets & alerts**.
- **Uptime and error alerts (#61)**: run `bash bootstrap.sh … --alert-email <team address>` once (the address is a flag, never committed). It creates an e-mail notification channel, an uptime check of `https://<project>.web.app/api/healthz` every 5 minutes with an alert when it fails from more than one region, and an alert on `severity>=ERROR` logs of the `api`, `smsrelay`, `retentionpurge`, `cashclosecheck` and `outboxsweep` functions (at most one e-mail per 5 minutes). The script only creates a missing policy: on a project where *API or job ERROR logs* already exists, edit its filter in *Monitoring → Alerting* to add `cashclosecheck` and `outboxsweep`, or delete the policy and rerun the script. Check: `gcloud monitoring uptime list-configs --project dropi-tn`; trigger a test with an error report, `curl -X POST https://<project>.web.app/api/client-errors -H "Content-Type: application/json" -d '{"kind":"error","message":"alert test","surface":"landing"}'` (#197), and expect the e-mail within 10 minutes. Uncaught errors in the landing page, `/app` and `/ops` raise the same alert. The Neon usage alert is set in the Neon console (*Settings → Billing*).

### E. Courier Android app (#173)
Console steps for the Owner, once the courier app ships to testers ([artifacts/courier/README.md](../artifacts/courier/README.md)). There is no `dropi-tn-dev` (see §6): the app is tested on `dropi-tn` with Firebase **test phone numbers**. Flags are global (ADR 0012): `courier_app` must be **on** for testers to get past the "not open yet" screen, and the `courier` role (granted only to testers) is what limits who gets in.
1. **Firebase console → Project settings → Add app → Android**, package `tn.dropi.courier`. Download `google-services.json`; it goes into the GitHub Environment variable `COURIER_GOOGLE_SERVICES_JSON` (not the repository).
2. Create the upload key offline (`keytool`, command in the README) and the GitHub Environment **`courier-release`** (branch `main` only, required reviewer) with the variables and secrets listed in the README.
3. **App Check → Apps → the Android app → Manage debug tokens**: add a token; put it in the `courier-release` secret `COURIER_APP_CHECK_DEBUG_TOKEN` (pilot without Play, ADR 0024, PR #438). Rotate it by adding a new one, rebuilding, and deleting the old one.
4. Add the **SHA-256** of the upload key to the Firebase Android app (phone sign-in on Android needs it): `keytool -list -v -keystore upload.keystore -alias upload`.
5. Run *Courier app (Android)* with *release* on `main`, then **App Distribution → Releases**: upload `app-release.apk` (from the run's artifact, kept 1 day), to the tester group `couriers`. Free; no Play account. Later, for Play: Play App Signing, the AAB, Play's SHA-256, and App Check Play Integrity instead of the debug token.
6. Grant `courier` to each tester (§8, *Granting staff and courier roles*) and turn on `courier_app` (§8, *Turning a feature flag on or off*); only accounts with the role get past the sign-in.

## 4. Service accounts and IAM

| Service account | Used by | Roles (project-level unless noted) | Why |
|---|---|---|---|
| `github-deployer@dropi-tn.iam.gserviceaccount.com` | GitHub Actions deploy job (via WIF only; no keys) | `roles/firebasehosting.admin` | upload and release Hosting versions |
| | | `roles/cloudfunctions.admin` | create/update functions; the CLI checks `cloudfunctions.functions.setIamPolicy` for HTTPS functions |
| | | `roles/run.admin` | 2nd-gen functions are Cloud Run services; making `api` publicly invokable sets Run IAM |
| | | `roles/artifactregistry.admin` | function images; `--force` sets the image cleanup policy |
| | | `roles/firebaserules.admin` | release the deny-all Firestore rules (`--only …,firestore:rules`, #224). Storage rules are not deployed: no Firebase Storage bucket exists (ADR 0019 §5 amendment). No Firestore data or index role: the CLI's database check is read-only and the rules release needs only this role. The email template sync (#227) will need `roles/datastore.user`: not granted yet, see [Email templates](#email-templates-227) |
| | | `roles/cloudscheduler.admin` | create, update and delete the Cloud Scheduler job of each scheduled function (`onSchedule`, #114). The job calls the function with an OIDC token of `dropi-api-runtime`, which the deployer may already act as |
| | | `roles/secretmanager.admin` **on secret `DATABASE_URL` only** | the CLI verifies/grants the runtime SA's access on every deploy |
| | | `roles/firebaseextensions.admin` | install, update and remove the Trigger Email instance listed in `firebase.json` (`--only …,extensions`, #225). The extension's own service account, function and role (`datastore.user`) are created by the Firebase Extensions service agent, not by the deployer |
| | | `roles/secretmanager.admin` **on secret `firestore-send-email-SMTP_PASSWORD` only** | on an extensions deploy the CLI grants the Firebase Extensions service agent access to the SMTP key (#225). The deployer never reads the value in a workflow step |
| | | `roles/serviceusage.serviceUsageAdmin` | the CLI calls `generateServiceIdentity` for 2nd-gen functions; the workflow re-enables required APIs |
| | | `roles/browser` | read project metadata, billing state (Blaze check) and IAM policy (CLI pre-checks) |
| | | `roles/iam.serviceAccountUser` **on `dropi-api-runtime`, the default compute SA and (if it exists) the App Engine default SA `<project>@appspot.gserviceaccount.com` only** (the CLI checks the latter before every functions deploy) | deploy functions that run as or build with those accounts |
| | | `roles/iam.workloadIdentityUser` **on itself**, for `principalSet://…/attribute.deploy_target/production:refs/heads/main` | lets only the production job impersonate it |
| `dropi-api-runtime@dropi-tn.iam.gserviceaccount.com` | the `api` function at runtime | `roles/secretmanager.secretAccessor` **on secret `DATABASE_URL` only** | read the Neon connection string |
| | | `roles/datastore.user` | write `mail` documents to the Firestore email queue (outbox relay, ADR 0011). The smallest predefined role that writes documents; it also reads them, which the status sync (#228) needs. Firestore holds only the queue |
| | | `roles/storage.objectCreator` and `roles/storage.objectViewer` **on buckets `dropi-tn-proofs` and `dropi-tn-courier-docs` only** (ADR 0019, #105) | store and read proof photos and courier documents through the API. It can't delete or overwrite objects: purging is the lifecycle rule (proofs: 90 days) or the retention job (#115). The deployer has no Storage data role. Both buckets are private (uniform access, public access prevented) |
| `dropi-db-backup@dropi-tn.iam.gserviceaccount.com` | the nightly backup job (`backup.yml`, #57), via WIF from the GitHub Environment `backup` on `main` only | `roles/storage.objectCreator` **on bucket `dropi-tn-db-backups` only** | upload one dump per night. It can't read, list, overwrite or delete objects, and has no project role. Runbook: [runbooks/backup.md](runbooks/backup.md) |
| `dropi-db-restore-check@dropi-tn.iam.gserviceaccount.com` | the weekly restore check (`restore-check.yml`, #62) and the quarterly restore drill (`restore-drill.yml`, #184), via WIF from the GitHub Environments `restore-check` and `restore-drill` on `main` only | `roles/storage.objectViewer` **on bucket `dropi-tn-db-backups` only** | read and list the dumps to restore the newest into a throwaway Postgres in the runner. It can't write or delete objects, and has no project role or database access |
| `<PROJECT_NUMBER>-compute@developer.gserviceaccount.com` (Google-managed default) | Cloud Build for 2nd-gen functions | `roles/cloudbuild.builds.builder` | newer projects no longer grant this by default, so builds fail without it |
| | | `roles/eventarc.eventReceiver` | receives the Eventarc events of the Trigger Email function's Firestore trigger. An extensions deploy checks it and would otherwise try to grant it with `setIamPolicy`, which the deployer can't (#225) |

The deployer has **no** Owner, Editor or IAM-admin rights and can't change project IAM, so IAM
changes always go through `infra/bootstrap.sh`, run by an Owner. **However**, it may act as the
default compute and App Engine service accounts, which Google creates with `roles/editor`
(verified with the *IAM report* workflow, `.github/workflows/iam-report.yml`, on 2026-12-06).
Until `bash bootstrap.sh … --harden-default-sas` has been run, a compromised deploy credential
could therefore act as a project Editor (#92). Re-run the IAM report afterwards to confirm.

---

## 5. GitHub variables and secrets

All values are **Environment variables** (Settings → Environments → *env* →
Variables). None of them is sensitive: knowing them doesn't grant access, because
access is decided by the WIF/IAM bindings above. Using variables keeps them visible in logs
for debugging.

| Name | Scope | Required | Example | Where to get it |
|---|---|---|---|---|
| `GCP_PROJECT_ID` | Environment | yes | `dropi-tn` | Firebase console → ⚙ Project settings → *Project ID* |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | Environment | yes | `projects/123456789/locations/global/workloadIdentityPools/github/providers/github-actions` | printed by `bootstrap.sh`, or `gcloud iam workload-identity-pools providers describe github-actions --workload-identity-pool=github --location=global --project dropi-tn --format='value(name)'` |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | Environment | yes | `github-deployer@dropi-tn.iam.gserviceaccount.com` | printed by `bootstrap.sh` |
| `APP_URL` | Environment | no | `https://dropi.tn` | only if you attach a custom domain; defaults to `https://<GCP_PROJECT_ID>.web.app` (used for the environment link and smoke tests) |
| `APP_CHECK_SITE_KEY` | Environment | for sign-in | `6Lc…` | public reCAPTCHA Enterprise site key of the web app registered in App Check (§3 D). Built into the customer app. Without it the deploy warns, and `/api/v1` calls from the app get 401 `app_check_required` |
| `FIREBASE_APP_ID` | Environment | for sign-in | `1:324597913182:web:…` | public ID of the `dropi-web` Firebase web app (Project settings → Your apps). App Check needs it; built into the customer app because Hosting's `/__/firebase/init.json` omits it unless the app is linked to the site |
| `GCP_BACKUP_SERVICE_ACCOUNT`, `BACKUP_BUCKET` | Environment `backup` only | for backups | `dropi-db-backup@dropi-tn.iam.gserviceaccount.com`, `dropi-tn-db-backups` | printed by `bootstrap.sh`; the `backup` environment also needs `GCP_PROJECT_ID` and `GCP_WORKLOAD_IDENTITY_PROVIDER` ([runbooks/backup.md](runbooks/backup.md)) |
| `GCP_RESTORE_CHECK_SERVICE_ACCOUNT`, `BACKUP_BUCKET` | Environment `restore-check` only | for the restore check (#62) | `dropi-db-restore-check@dropi-tn.iam.gserviceaccount.com`, `dropi-tn-db-backups` | printed by `bootstrap.sh`; also `GCP_PROJECT_ID` and `GCP_WORKLOAD_IDENTITY_PROVIDER`; no secrets |
| the same four, plus `NEON_PROJECT_ID` and secret **`NEON_API_KEY`** (optional `NEON_PARENT_BRANCH`, `NEON_DATABASE`, `NEON_ROLE`) | Environment `restore-drill` only (main) | for the quarterly restore drill (#184) | | printed by `bootstrap.sh`. The key is a **project-scoped** Neon API key (Neon console → Settings → API keys → *Project-scoped*): it can create and delete branches of this project only; rotate it after each drill if it was shown to anyone |
| `EMAIL_EXTENSION` | Environment | no | `off` | `on` deploys Trigger Email with each release (#225); unset or `off` leaves it out. Turn it on only after the SMTP key has a value in Secret Manager ([Trigger Email](#trigger-email-225)) |
| `EMAIL_SMTP_LOGIN` | Environment | with `EMAIL_EXTENSION=on` | `8a1b2c001@smtp-brevo.com` | Brevo → SMTP & API → SMTP login (not the account password, ADR 0018 / ADR 0024) |
| `EMAIL_FROM` | Environment | with `EMAIL_EXTENSION=on` | `Dropi <team@example.com>` | the sender verified in Brevo (one team mailbox until a domain is bought, ADR 0024) |
| `EMAIL_REPLY_TO` | Environment | no | `team@example.com` | a monitored mailbox for replies |
| `PROD_DEPLOYERS` | Repository | yes | `Bouchiba43,firas-ben-said` | GitHub logins allowed to run *Deploy — production* (#90) |

**Secrets** (Settings → Environments → *env* → Secrets):

| Name | Where | Used by | Value |
|---|---|---|---|
| `DATABASE_URL_DIRECT` | GitHub Environment secret | the deploy job's migrate step **only** | Neon *direct* connection string (host without `-pooler`) |
| `DATABASE_URL` | GitHub Environment secret | **source of truth** for the runtime credential; synced to Secret Manager by the deploy job (ADR 0008) | Neon *pooled* connection string for the least-privilege role `dropi_app` (#63) |
| `DATABASE_URL_BACKUP` | GitHub Environment secret (`backup`) | the nightly backup job only (#57) | Neon *direct* connection string for the read-only role `dropi_backup` |
| `DATABASE_URL` | **Google Secret Manager** (`dropi-tn`) | the `api` function at runtime (`defineSecret`) | copy of the GitHub secret, updated by the deploy job only when it changes |

Never commit a connection string and never put it in client code. **Rotation (ADR 0008):** change
the role's password in Neon (or `ALTER ROLE … PASSWORD` as the owner), update the matching GitHub
secret (`DATABASE_URL` for `dropi_app`, `DATABASE_URL_DIRECT` for the owner/migrator), then deploy
(run *Deploy — production*). The deploy job copies `DATABASE_URL` into
Secret Manager and the function pins the new version. Disable old versions with
`gcloud secrets versions disable <N> --secret=DATABASE_URL --project dropi-tn`. Step-by-step: [runbooks/secret-rotation.md](runbooks/secret-rotation.md); for a suspected leak, start with [runbooks/incident.md](runbooks/incident.md). The test steps never receive the Neon URL: the integration tests empty their
tables and run only against CI's throwaway Postgres.

The deploy job validates these variables **before doing anything** and fails
with a message naming the missing or malformed variable and the Environment.

---

## 6. Environments

| GitHub Environment | Firebase project | Branch | Workflow | Status |
|---|---|---|---|---|
| `production` | `dropi-tn` | `main` | `deploy-production.yml` | active |

There is **no development project** (decision 2026-12-08): new features are tested in CI (emulators, Postgres service), then released to production behind feature flags (default off), with Stripe test mode and Firebase test phone numbers. Each environment, if one is added later, has its own project ID, deployer identity and protection rules.
Each one's variables live in its own GitHub Environment. All environments share
the same reusable job (`_deploy.yml`), so adding one doesn't duplicate logic.

---

## 7. How deployments work

### Pull requests: `ci.yml`
1. shellcheck on `infra/*.sh`
2. `pnpm install --frozen-lockfile`
3. check that the generated API clients (`lib/api-client-react`, `lib/api-zod`) match
   `lib/api-spec/openapi.yaml`
4. unit tests (`pnpm run test`: vitest + supertest in `artifacts/api-server/test`; the waitlist
   *contract tests* pin the public HTTP behaviour), then `pnpm run build` (typecheck plus every package)
5. build the functions bundle, then `infra/validate-firebase-config.mjs`
   (rewrites ↔ exported functions ↔ regions ↔ runtime, Hosting output, rules and indexes, no
   committed project IDs)
6. migrations: drift check (schema changed without a migration fails), then applied twice
   to an empty Postgres 18 (the second run must be a no-op); the vitest integration suite runs
   against that database
7. **full stack under the Firebase emulators**: Hosting → rewrite → function → CI Postgres,
   including the upsert, then the Playwright suite (`e2e/`, #71: the landing page in fr/ar/en and on
   a phone; no JS errors or CSP violations, the waitlist form really POSTs) and customer-app
   sign-in in headless Chrome. Offline (`demo-dropi`), no cloud credentials. On failure the
   Playwright report and traces are uploaded as an artifact.
8. **Firestore rules test** in the Firestore emulator (`infra/firestore-rules-test`):
   unauthenticated and signed-in clients, even ones claiming an admin role, can't read
   or write `mail`, `mail_templates` or any other path.

CI also runs on every push to `main`.

PRs never receive cloud credentials. Preview channels are intentionally not
enabled: with only one Firebase project, a preview would share the production
API and data. See §10 to enable them safely with a dev project.

### Production: `deploy-production.yml`
**Manual only** (#90): run from `main` by a GitHub user listed in the repository variable `PROD_DEPLOYERS` (currently Bouchiba43, firas-ben-said), with `confirm = production`. Merging to `main` alone deploys nothing.

1. **Guard job.** Must run from `main`, by a user in `PROD_DEPLOYERS`, with `production` typed in *confirm*.
2. **Deploy job** (`_deploy.yml`, in the `production` Environment, which applies its protection rules):
   1. validate the Environment variables (fail fast)
   2. check out the requested commit and verify it's on `main`
   3. build and verify (same composite action as CI)
   4. authenticate with WIF
   5. **refuse to delete functions** (#200): compare the functions the bundle exports with
      the deployed ones (`firebase functions:list`); if any deployed function would be
      deleted by `--force`, stop before migrations unless `delete_functions` lists exactly
      those names. Fails closed if the list can't be read
   6. ensure the required APIs are enabled
   7. **apply database migrations** to Neon (`DATABASE_URL_DIRECT`); a failure stops the deploy
      before any code changes
   8. `firebase deploy --only hosting,functions,firestore:rules --force --non-interactive`, plus `extensions` when `EMAIL_EXTENSION=on` (Trigger Email, [below](#trigger-email-225))
   9. **smoke test the live URL** (read-only): page, SPA fallback, `/api/healthz`,
      `/api/readyz` (a real `SELECT 1` on Neon), validation of `POST /api/waitlist` (400),
      and the PDF endpoint
   10. when `EMAIL_EXTENSION=on`: **sync the email templates** (`src/cli/sync-email-templates.ts`, #227) into
       Firestore `mail_templates` ([below](#email-templates-227))
   11. job summary: environment, project, commit, URL, status, rollback hint
   10. **if the smoke test failed** (#70): a separate job, the only one with `issues: write`,
       opens an issue *"Smoke test failed after deploying production <sha>"* with the run URL,
       commit, failing checks and the rollback command (`infra/report-smoke-failure.sh`). A rerun
       of the same deployment comments on that open issue instead of opening another. Nothing is
       rolled back automatically: migrations may already have run, so a person decides (§8).
3. Only one production deploy runs at a time. A deploy in progress is never cancelled.
4. The environment's URL appears on the PR and commit, and in **Code → Deployments**.

---

## 8. Manual deployments and rollback

From the GitHub UI: **Actions → Deploy — production → Run workflow**, with
*Use workflow from* `main`. Set `ref` and type `production` in *confirm*.

From the CLI:

```bash
# Redeploy the current main
gh workflow run deploy-production.yml -R Dropi-tn/Dropi --ref main -f ref=main -f confirm=production

# Roll back to an earlier commit (must be on main)
gh workflow run deploy-production.yml -R Dropi-tn/Dropi --ref main -f ref=<good-commit-sha> -f confirm=production

# Follow it
gh run watch -R Dropi-tn/Dropi
```

Rolling back by redeploying a commit restores the Hosting files and the function code
together. The migrate step is a no-op on rollback (migrations are never undone), which is
why every migration must be expand-only: old code must keep working on the newer schema.
**Functions removed by a rollback (#200):** `--force` deletes functions that don't exist in the redeployed commit, including **scheduled functions and their Cloud Scheduler jobs** (#114, #44 R1). The deploy job therefore stops before migrations when a function would be deleted, and names them. If that is really intended (rolling back past the commit that added a worker stops that worker until `main` is redeployed), run the workflow again with **`delete_functions`** set to exactly those names, comma-separated. Prefer a fix forward, or a revert commit on `main` that keeps the worker, when the worker must keep running. To find the last good commit, see
`git log origin/main` or the summaries of past successful runs.

**Instant Hosting-only rollback** (seconds, no build): Firebase console →
Hosting → *Release history* → ⋮ → **Roll back**. The function isn't rolled back.

**Data isn't rolled back.** For data recovery use Neon's point-in-time restore (create a
branch at a timestamp, verify it, then restore; writes after that time are lost). The
history window depends on the Neon plan (short on the free plan); see the backup issue.

---

### Trigger Email (#225)
Trigger Email (`firebase/firestore-send-email`, [ADR 0011](adr/0011-email-trigger-email-outbox-relay.md)) is installed **as code**: `firebase.json` `extensions` pins its version, `extensions/firestore-send-email.env` holds the fixed parameters (database `(default)` in `eur3`, collections `mail` and `mail_templates`, 7-day TTL), and the deploy job writes the account values to `extensions/firestore-send-email.env.<project>` (never committed). Never install or reconfigure it in the console: with `extensions` in the deploy, `--force` removes any instance `firebase.json` doesn't list. The `delete_functions` guard (#200) ignores its function (`ext-firestore-send-email-processqueue`): it only counts functions the CLI manages (label `deployment-tool=cli-firebase…`), the only ones `--force` deletes on a functions deploy.

Turning it on (once, after #117 gives a Brevo account and a verified sender):
1. **Owner, Cloud Shell:** re-run `infra/bootstrap.sh`. It enables the Extensions API, gives the deployer the two roles above and the default compute SA `roles/eventarc.eventReceiver`, creates the secret `firestore-send-email-SMTP_PASSWORD` and asks for the Brevo SMTP key (hidden input; Enter skips), and adds the log exclusion `trigger-email-info` (the extension's info logs hold recipients and content). To add the key later: `printf %s "$KEY" | gcloud secrets versions add firestore-send-email-SMTP_PASSWORD --data-file=- --project dropi-tn`.
2. **Repository admin:** in Environment `production`, set `EMAIL_SMTP_LOGIN`, `EMAIL_FROM`, optionally `EMAIL_REPLY_TO`, then `EMAIL_EXTENSION=on` (§5).
3. **Deployer:** run *Deploy — production*. The deploy log shows the extension instance created; then check the Cloud Run service name `ext-firestore-send-email-processqueue` matches the log exclusion (bootstrap `EMAIL_EXTENSION_SERVICE`).
4. **Test:** with the `email` runtime flag still off, write one test document to `mail` (`to` = a team inbox, `message.subject`/`message.text`) in the console and check it arrives and gets `delivery.state = SUCCESS`; then delete it. Turn the `email` flag on only after that (ADR 0024: low-stakes mail first).

#### Email templates (#227)
The templates Trigger Email renders live in [`artifacts/api-server/email-templates/`](../artifacts/api-server/email-templates/README.md) (Handlebars, one per locale: `waitlist_confirm_fr`, `_ar`, `_en`, plus the `layout` partial). When `EMAIL_EXTENSION=on`, the deploy job runs `src/cli/sync-email-templates.ts` after the smoke test: it renders every template with its sample data (a broken template fails the step), then creates or updates each `mail_templates/<name>` document. It **never deletes** a document (queued mail may still name a template the repo dropped) and doesn't write a document that is already identical, so re-running a deploy is a no-op. A rollback deploy syncs the older commit's templates (older commits without the script are skipped). The step prints template names and counts only. Preview locally with `--dry-run` (needs ADC for the project; it writes nothing).

**Permission (follow-up, not yet granted):** writing documents needs a Firestore data role on the deployer, `roles/datastore.user`, which it doesn't have today (§4: its only Firestore role is `firebaserules.admin`). Until an Owner adds it to `DEPLOYER_PROJECT_ROLES` in `infra/bootstrap.sh` and re-runs bootstrap, the sync step fails with *Permission denied on Firestore mail_templates* once `EMAIL_EXTENSION=on`. Do this before step 2 of *Turning it on*. Least-privilege note: `datastore.user` lets the deployer read and write every Firestore document, which today means only the email queue (`mail`, 7-day TTL, personal data) and `mail_templates`; IAM conditions can't narrow it to one collection.

Rotating the SMTP key: add a new secret version (command above) and redeploy. **Rollback / turning it off:** set the `email` flag off first (the relay stops writing `mail`). To remove the extension, set `"extensions": {}` in `firebase.json` in a PR (keep the key: the CLI only deploys targets whose key is present, so deleting it would skip extensions and leave Trigger Email installed) and deploy with `EMAIL_EXTENSION=on` once (the `--force` deploy then uninstalls it), then set it to `off`. Setting `EMAIL_EXTENSION=off` alone leaves the installed instance running unchanged.

### Granting staff and courier roles (#160)

Roles are never granted over HTTP (ADR 0007). Use **Actions → Grant or remove a role — production** (`grant-role.yml`), run by a user in `PROD_DEPLOYERS`, from `main`, typing `production`:
1. The person signs in once in the app with their phone number. This creates their Dropi user (`POST /api/v1/me`).
2. Copy their **User UID** from Firebase console → Authentication → Users.
3. Run the workflow with the uid, the role (`ops`, `support`, `admin` or `courier`) and `grant` or `remove`.

The job connects as `dropi_app` (Environment secret `DATABASE_URL`). It writes the role and an `audit_events` row with your GitHub login in one transaction. With `ops` or `admin`, the person's home screen in the app then shows an **Ops console** link (`/ops`, price tables today, #141). Re-running changes nothing, and removing a role ends the person's sessions (#97). The log shows ids only. The guard is the shared action `.github/actions/require-prod-operator`, also used by the production deploy.

### Turning a feature flag on or off (#75)

Flags live in the `runtime_config` table (ADR 0012); a missing row means the default (every flag off, no pilot city). Use **Actions → Set a feature flag — production** (`set-config.yml`), run by a user in `PROD_DEPLOYERS`, typing `production`:
- **key**: `booking`, `online_payment`, `shop_cod`, `auto_dispatch`, `live_map`, `courier_app`, `email`, `sms`, `sms_daily_cap`, `webhooks`, `shop_payouts`, `retention_apply`, `pilot_cities`, `support_phone`, `support_whatsapp`, `staff_mfa_required`, `pilot_cash`, `courier_cash`, `max_cod_millimes`, `pickup_windows`, `pickup_days`, `pickup_slot_capacity`, `change_cutoff_minutes`, `client_min_version` or `client_latest_version`;
- **value**: JSON (`true`, `false`, `["tunis","ariana"]`, `"+21671000000"`), or `default` to delete the row.

The support contact (#167) is `support_phone`, a Tunisian number in E.164 (JSON string, with the quotes). Set `support_whatsapp` to `true` if that number answers on WhatsApp. The customer app shows the contact in its footer and next to errors, and shows nothing while it is unset.

**Native app versions (#181, ADR 0014 §9):** `client_min_version` and `client_latest_version` map an app name to a version, for example `{"courier":"1.4.0"}` (the whole map is replaced). Requests from an app below `client_min_version` get **426** and the app asks for an update; `client_latest_version` only suggests one. **Never raise the minimum during a shift (E3):** raise it between shifts, after the new version is on the couriers' phones. Queued actions (with `Idempotency-Key`) are still accepted, so nothing done offline is lost. **Rollback: lower the minimum** (or `default` to remove it).

**Pilot cash (#169):** `pilot_cash` set to `true` opens the ops cash endpoints (collection, remittance, daily report); `max_cod_millimes` (default `500000` = 500 TND) caps cash on delivery at booking.

**Cash in the ledger (#180, E2):** `courier_cash` set to `true` makes every recorded collection post its ledger journal, opens the courier's own cash recording and the daily closes (declared by one person, confirmed by another), and turns on the evening check `cashCloseCheck` (21:30 Tunis), which fails, and so alerts (#61), when a courier still holds cash without a confirmed close. Turn it on at the start of a day, with `pilot_cash` on; collections recorded before were not posted, so the first closes start from what was posted since. Procedure: [pilot-ops §5a](runbooks/pilot-ops.md#5a-daily-close-per-courier-180).

**Staff MFA (#104):** `staff_mfa_required` set to `true` makes the API refuse `ops`, `support` and `admin` routes (`403 mfa_required`) unless the person signed in with their authenticator app. Turn it on only after TOTP is enabled (§3 D) and every staff member has enrolled: the ops console guides them (`/ops` shows *Authenticator app*), and `/app/sign-in` then asks for the 6-digit code. **Rollback:** set it to `false`. A staff member who loses their phone: an Owner removes the second factor in Firebase console → Authentication → Users (the person then enrolls again).

The value is checked against the registry before anything is written. The change and an `audit_events` row (`config.set`, from/to, your GitHub login) are written in one transaction, and re-running changes nothing. Every instance applies the change within **60 s**, so a flag set to `false` is the kill switch. Client-visible values are served by `GET /api/v1/config`.

## 9. Troubleshooting

| Symptom (in the Actions log) | Cause | Fix |
|---|---|---|
| `Variable GCP_… is not set in GitHub Environment 'production'` | Environment variables missing | §3B / §5 |
| An issue *Smoke test failed after deploying production …* was opened | The release is live but a post-deploy check failed (#70) | Follow the issue: check the site, roll back with the last good SHA if users are affected (§8), then close it with a note |
| `google-github-actions/auth` → `Permission 'iam.serviceAccounts.getAccessToken' denied` or `unauthorized_client` | WIF binding doesn't match: wrong Environment name, workflow not run from `main`, repo ID changed, or the bootstrap wasn't run | Re-run `bootstrap.sh` with `--environment production=main`. Check the run used *Use workflow from: main* |
| `The given credential is rejected by the attribute condition` | Token came from another repository (fork, or a re-created repo with a new ID) | Re-run the bootstrap with the right `--github-repo-id` (`gh api repos/OWNER/NAME --jq .id`) |
| `Cloud Functions deployment requires the pay-as-you-go (Blaze) billing plan` | Billing is disabled | Upgrade in Firebase console → Usage and billing |
| `Error generating the service identity for pubsub/eventarc` | Deployer lacks Service Usage Admin | Re-run the bootstrap |
| Build fails with `… does not have storage.objects.get access` or a Cloud Build permission error | Default compute SA lacks `roles/cloudbuild.builds.builder` | Re-run the bootstrap |
| `Missing permissions required for functions deploy … iam.serviceAccounts.ActAs` | Deployer can't act as `dropi-api-runtime`, the compute SA or `<project>@appspot.gserviceaccount.com` | Re-run the bootstrap |
| `HTTP Error: 404, … Hosting site not found` | Default Hosting site missing | Re-run the bootstrap (it creates the site) |
| `Missing secret DATABASE_URL_DIRECT` | GitHub Environment secret not set | §5 |
| Migrate step fails (`password authentication failed`, `ENOTFOUND`) | wrong/rotated `DATABASE_URL_DIRECT` | update the secret (direct URL, no `-pooler`) |
| Deploy: `Secret DATABASE_URL … not found` / `Permission denied on secret` | Secret Manager secret missing or deployer lacks admin on it | Re-run the bootstrap (it prompts for the value) |
| Smoke test `/api/readyz` → 503 | Function can't reach Neon: bad/rotated `DATABASE_URL` secret, or Neon is down/suspended past the timeout | Check Neon; update the secret and redeploy. Check the function logs: `gcloud functions logs read api --region europe-west1 --project dropi-tn` (or Firebase console → Functions → Logs) |
| Smoke test times out on `/api/healthz` | Function failed to start | Function logs (above). Reproduce locally with the emulator test (below) |
| `hosting rewrite … uses region X but function api deploys to Y` | `firebase.json` and `src/function.ts` disagree | Make them match (both `europe-west1`) |
| `Commit … is not on branch 'main'` | A manual run with a `ref` from another branch | Merge it first, or pick a commit on `main` |
| `ERR_PNPM_OUTDATED_LOCKFILE` | `package.json` changed without updating `pnpm-lock.yaml` | Run `pnpm install` locally and commit the lockfile |

Re-running `infra/bootstrap.sh` is always safe. It's the fix for most
permission or "not found" errors.

### Reproduce CI locally

```bash
docker run -d --name dropi-pg -p 55432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=dropi_test postgres:18
export DATABASE_URL=postgres://postgres:postgres@localhost:55432/dropi_test   # throwaway DB only!
pnpm install --frozen-lockfile
pnpm --filter @workspace/db run migrate
pnpm run test                                   # unit + Postgres integration tests
PORT=5173 BASE_PATH=/ NODE_ENV=production pnpm run build
pnpm --filter @workspace/api-server run build:firebase
npm install --omit=dev --prefix artifacts/api-server/dist-firebase
node infra/validate-firebase-config.mjs
printf 'DATABASE_URL=%s\n' "$DATABASE_URL" > artifacts/api-server/dist-firebase/.secret.local
# Full stack + browser check (needs firebase-tools and Google Chrome; no login required):
node infra/emulator-firebase-config.mjs        # enforcing CSP + Auth emulator origin (#359)
firebase --config firebase.emulator.json emulators:exec --project demo-dropi --only auth,hosting,functions \
  "bash infra/emulator-test.sh && pnpm --filter @workspace/e2e exec playwright test"
# Auth emulator tests (no Java needed; DATABASE_URL = throwaway DB, as dropi_app like CI):
firebase emulators:exec --project demo-dropi --only auth "pnpm --filter @workspace/api-server exec vitest run emulator.test"
# Firestore rules (needs Java 21 for the emulator):
npm ci --prefix infra/firestore-rules-test
firebase emulators:exec --project demo-dropi --only firestore "npm test --prefix infra/firestore-rules-test"
```

For local API development: `DATABASE_URL=<local or Neon dev-branch URL> PORT=8080 pnpm --filter @workspace/api-server run dev`.
Never point local tests at the production database: the integration tests empty tables.

---

## 10. Extending

### Add an environment later (e.g. staging) — currently not planned

1. Create a Firebase project (Blaze) and bootstrap it in Cloud Shell:
   `bash bootstrap.sh --project <id> --github-repo Dropi-tn/Dropi --github-repo-id 1475773238 --environment staging=<branch>`
2. Create the GitHub Environment with the three printed variables and its secrets.
3. Copy `deploy-production.yml` to `deploy-<env>.yml`, change the environment name, source branch and guard. The deploy logic stays in `_deploy.yml`.

### PR preview channels (once a dev project exists)

Add a job to `ci.yml` that runs in a `preview` Environment, authenticates against the
**dev** project (bootstrap with `--environment preview=<branch>`, or give it a
separate Hosting-only service account) and runs
`firebase hosting:channel:deploy pr-${{ github.event.pull_request.number }} --expires 7d`.
Keep previews off the production project: Hosting previews share that project's
functions and data.

### Add a Firebase service

| Service | Steps |
|---|---|
| Cloud Storage | Done (#105, ADR 0019): `storage.rules` is deny-all (the validator rejects any other rule), buckets `<project>-proofs` and `<project>-courier-docs` are created by the bootstrap, files move only through the API. No `firebase/storage` in any client. The rules are **not deployed**: there is no Firebase Storage bucket (ADR 0019 §5 amendment, enforced by the validator). Re-run the bootstrap to create the buckets. |
| Authentication | Done for phone sign-in: see [§3 D](#d-firebase-authentication-console-only-128). Another provider: enable it in the console (the Identity Toolkit config isn't deployable via the Firebase CLI) and record it in §3 D. |
| Secrets for the function | Add the name to `FUNCTION_SECRETS` in `infra/bootstrap.sh` and re-run it (it creates the secret, prompts for the value and sets IAM). Use `defineSecret("NAME")` and `secrets: [...]` in `src/function.ts`. |
| Scheduled functions | Enabled (#114): `cloudscheduler.googleapis.com` and `roles/cloudscheduler.admin` are in the bootstrap. Export `onSchedule({ schedule, timeZone: "Africa/Tunis", secrets: [databaseUrl] }, …)` from `src/function.ts`; the region comes from `setGlobalOptions`. The validator fails a scheduled function outside `europe-west1`, without `timeZone` or without the `DATABASE_URL` secret. Check after the deploy: `gcloud scheduler jobs list --location europe-west1 --project dropi-tn`. Each new function is a rollback risk, see the `--force` warning in §8. |
| A database table/column | Change `lib/db/src/schema`, run `pnpm --filter @workspace/db run generate`, commit the migration. Expand-only; drops/renames ship a release later (ADR 0002). |

In every case, update `infra/bootstrap.sh`, re-run it once as Owner, and commit
the config. CI picks up new APIs automatically.

---

## 11. Migration notes

- **Existing signups in Replit's PostgreSQL aren't copied to Neon automatically.** Export
  them (`pg_dump --data-only -t waitlist_signups "$REPLIT_DATABASE_URL"`) and import into Neon
  after the first migration, then compare counts; tracked as a GitHub issue.
- `scripts/post-merge.sh` and the Replit config (`.replit`, `artifacts/*/.replit-artifact`)
  only matter on Replit. Delete them once Replit is retired.
- A Firestore `(default)` database exists in `dropi-tn` from an earlier iteration. It's unused
  and empty; delete it (Firebase console → Firestore → ⋮ → Delete database) to remove any
  doubt about its access rules.
- Functions run on Node 22 (`nodejs22`), and CI uses Node 22 so tests run on the same
  runtime that serves production. Replit's dev environment uses Node 24; the code
  supports both. To move to Node 24, change `runtime` in `firebase.json`,
  `engines` in `build.mjs` and `node-version` in `setup-workspace`, all together
  (the validator fails if the first two disagree).

## 12. Teardown (temporary project)

The quickest full cleanup is to delete the project: Firebase console → Project settings →
*Delete project*. To keep the project but stop deployments: delete the GitHub
`production` Environment, then
`gcloud iam workload-identity-pools delete github --location=global --project dropi-tn`.
