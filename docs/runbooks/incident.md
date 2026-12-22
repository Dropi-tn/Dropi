# Runbook: security incidents and personal-data breaches

Use this when something is wrong with **security or personal data**: a leaked secret, unauthorised access, data shown to the wrong person, a compromised account (staff, GitHub, Google Cloud, Neon), or a lost device holding production access. For a plain outage (the API is down, a deploy broke), use the rollback in [firebase-deployment.md §8](../firebase-deployment.md#8-manual-deployments-and-rollback) and come back here only if data or access was affected.

Principles: **contain first, then investigate, then notify.** Write everything down as you go, with UTC times. Never paste secrets, personal data or full logs into chat, issues or this repository.

## 1. Severity

| Level | Examples | Response |
|---|---|---|
| **SEV1: critical** | Customers' personal data (phones, addresses, recipients) read or exported by someone unauthorised; `DATABASE_URL` / `DATABASE_URL_DIRECT` leaked publicly; a Google Cloud Owner, GitHub admin or Neon account taken over; production changed by someone not in `PROD_DEPLOYERS` | Start now, day or night. Incident lead + a second person. Notification assessment (§5) within 24 h |
| **SEV2: high** | A secret exposed to a limited audience (private chat, a screenshot shared with one person); a staff account (ops, support, admin role) used by someone else; an access-control bug letting a user see another user's object, not yet shown to be exploited | Start the same day. Contain within 4 h |
| **SEV3: low** | A suspicious event with no evidence of access (a failed attack, a scanner hitting the API, a dependency advisory with no exploit path) | Handle in working hours as a normal issue |

When unsure, pick the higher level; it can be lowered later.

## 2. Roles and contacts

| Role | Who | Responsibility |
|---|---|---|
| Incident lead | first team member who confirms the incident, until handed over | runs the checklist, decides, keeps the timeline |
| Production operator | anyone in `PROD_DEPLOYERS` (#90) | deploys, rollbacks, flags, role removal |
| Google Cloud / Firebase Owner | a project Owner of `dropi-tn` | IAM changes, Secret Manager, disabling service-account keys |
| Neon owner | the Neon project owner | password resets, point-in-time restore |
| Privacy / legal contact | *to be named by the team* | INPDP and user notification (§5) |

Contact details (phone numbers) are kept **outside the repository**, in the team's private contact list. Keep at least two people who can each act as Production operator and Google Cloud Owner.

## 3. First hour checklist

1. **Open a private record.** Create a GitHub issue titled `Incident YYYY-MM-DD: <short neutral title>` with the label `incident` (create it once if missing). Don't put secrets, personal data or exploit details in it. If the incident itself is sensitive, keep the details in a private document and only link to it.
2. **Name the incident lead** and set the severity (§1).
3. **Contain** (§4), the matching row first.
4. **Preserve evidence.** Don't delete logs, rows or accounts. Note the time window and the request ids (`X-Request-Id`, the `requestId` in error bodies, Cloud Logging's `httpRequest` entries). Cloud Logging keeps logs for 30 days by default: export what you need before then.
5. **Start the timeline**: when it started, when it was detected and by whom, each action with its UTC time.

## 4. Containment

| Situation | Action |
|---|---|
| Database credential exposed | Rotate it now: [secret-rotation.md](secret-rotation.md). `dropi_app` first if it's the runtime URL, then redeploy |
| A feature is leaking data or being abused | Turn its flag off with **Set a feature flag — production** ([§8 of the deployment runbook](../firebase-deployment.md#turning-a-feature-flag-on-or-off-75)). Every instance applies it within 60 s |
| A bad release | Roll back to the last good commit ([§8](../firebase-deployment.md#8-manual-deployments-and-rollback)). A rollback past a worker stops the deploy until you confirm the function deletion (#200) |
| A staff account (ops, support, admin, courier) misused | For a courier: offboard them with `POST /api/v1/ops/couriers/{courierId}/deactivation` ([pilot-ops §7](pilot-ops.md#7-courier-vetting-checklist-decision-52-item-16)), which also removes the role and ends the sessions. Otherwise remove the role with **Grant or remove a role — production** ([§8](../firebase-deployment.md#granting-staff-and-courier-roles-160)). Removing a role also ends that person's sessions (ADR 0007). Disable the account in Firebase console → Authentication if needed |
| Customer sessions must end | Revocation is enforced in Postgres (`users.tokens_valid_after`, ADR 0007): a value later than a token's sign-in time refuses it on the next request. For one user or all users, the Neon owner sets it to `now()` in the SQL editor and records an `audit_events` row with reason `manual`; note the exact statement in the incident record |
| GitHub account or workflow compromised | Remove the person from `PROD_DEPLOYERS` and the org, revoke their tokens, check recent workflow runs and Environment secret changes |
| Google Cloud account compromised | The Owner removes the account's IAM bindings, checks the IAM report (`iam-report.yml`) and Cloud Audit Logs for changes since the start |
| Neon account compromised | Reset the account password and both role passwords ([secret-rotation.md](secret-rotation.md)) |
| Data was changed or deleted | Don't restore over production. Create a Neon branch at a time before the incident (or restore a nightly dump into one, [backup.md](backup.md)), compare, then decide ([§8](../firebase-deployment.md#8-manual-deployments-and-rollback), *Data isn't rolled back*) |

After containment, confirm it worked: smoke test green, `/api/readyz` ok, the leaked credential refused, the account blocked.

## 5. Notification

**Assess within 24 h for SEV1** (and for SEV2 once access is confirmed), and record the assessment in the incident record even when the answer is "no notification needed".

Decide with the privacy/legal contact:
- **INPDP** (Instance nationale de protection des données personnelles): Dropi processes personal data under Organic Law No. 2004-63 (see the [privacy notice](../privacy/notice.md) and the [retention register](../privacy/retention.md)). **The legal obligation and deadline for notifying a breach must be confirmed by the privacy/legal contact before the pilot**; until then, assume the INPDP is informed without undue delay of any SEV1 involving customers' personal data.
- **Affected users**: when the breach is likely to harm them (phone numbers or addresses exposed, an account taken over). Tell them what happened, what data, what Dropi did and what they can do.
- **Processors** (Google Cloud/Firebase, Neon, Twilio once live): when the incident involves their service, through their support or security contact.

What was stored where, and for how long, is in the [retention register](../privacy/retention.md): use it to list the data concerned.

### Template: users (FR first, then AR and EN, reviewed before sending)

> **Objet : Incident de sécurité concernant votre compte Dropi**
>
> Le `<date>`, nous avons découvert `<ce qui s'est passé, en une phrase>`. Les données concernées sont : `<liste : numéro de téléphone, adresses enregistrées…>`. Vos `<données non concernées, par ex. informations de paiement>` ne sont pas concernées.
>
> Nous avons `<mesures prises>`. Par précaution, `<ce que l'utilisateur peut faire, par ex. se méfier des appels se présentant comme Dropi>`.
>
> Pour toute question : `<contact support>`. Nous vous prions de nous excuser pour cet incident.

> **Subject: Security incident affecting your Dropi account**
>
> On `<date>`, we discovered `<what happened, one sentence>`. The data concerned is: `<list>`. Your `<data not concerned>` is not affected.
>
> We have `<actions taken>`. As a precaution, `<what the user can do>`.
>
> Questions: `<support contact>`. We apologise for this incident.

The Arabic version is written from the French one and reviewed by a native speaker, like the app catalogs.

### Template: INPDP (to be completed with the privacy/legal contact)

- Controller: Dropi, `<legal entity and address>`, contact `<name, role>`.
- Nature of the incident, date and time it started, date and time it was detected.
- Categories and approximate number of people and records concerned.
- Likely consequences for the people concerned.
- Measures taken to contain it and to prevent it happening again.
- Whether and how the people concerned were informed.

## 6. Recovery and close

1. Fix the root cause in a normal PR (one issue, one branch), with a test that would have caught it.
2. Deploy, then verify that the containment steps that are temporary (a flag off, a role removed) can be undone safely.
3. **Post-incident review within 5 working days**: timeline, root cause, what worked, what didn't, follow-up issues with owners. No blame. Link the follow-ups from the incident issue, then close it.
4. If a secret was rotated, add a line to the [rotation log](secret-rotation.md#rotation-log).

## 7. Drills

Run a tabletop drill **before the pilot and then twice a year**, and after any big change to infrastructure or roles. One person reads a scenario minute by minute; the others say what they'd do using only this runbook. Record in the issue (#116 for the first one): date, participants, scenario, time to containment, gaps found and the follow-up issues.

Suggested scenarios:
1. A screenshot posted in a team chat shows the full `DATABASE_URL`.
2. A customer reports seeing another customer's saved address in the app.
3. A support staff member's phone is stolen while signed in.
4. A production deploy was started by a GitHub account nobody recognises.
