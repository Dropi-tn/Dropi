# Pilot go-live checklist and record (#172)

The single gate before real customers. **Go-live** = set `booking` to `true` and `pilot_cities` to the pilot zones (set-config workflow, [firebase-deployment.md §8](../firebase-deployment.md#8-manual-deployments-and-rollback)). **Rollback** = `booking` back to `false`; orders already booked are still delivered ([pilot-ops.md](pilot-ops.md)).

Every item needs an **evidence link** (issue, PR, workflow run or the record of a drill) and is ticked by someone other than the person who did the work. Go-live is signed when every line is ticked.

State on **2026-12-11**: ✅ done · ⏳ open · 🧑 needs a person (drill, decision, sign-off).

## 1. Decisions (#52)
| | Item | Evidence | State |
|---|---|---|---|
| [ ] | Item 1, pilot scope: phases 0–2, ops-assisted | #52, #172 comment of 2026-12-08 | ✅ |
| [ ] | Item 4, Neon plan: free plan + nightly backups | #52 | ✅ |
| [ ] | Item 7, cash on delivery: fee deducted from the cash, max 500 TND | #52, #169 | ✅ |
| [ ] | Item 8, data controller: the team members; legal issues owned by firas-ben-said | #52 | ✅ |
| [ ] | Policy choices of the ops runbook (attempts, load cap, remittance cadence, fee on a return) | #198 | 🧑 |

## 2. Product
| | Item | Evidence | State |
|---|---|---|---|
| [ ] | Booking journey end to end in 3 languages | #155 | ⏳ |
| [ ] | Ops console: orders, filters, assign and status actions | #158 (API), #159 (UI) | ⏳ |
| [ ] | Tracking page `/t/:token` | #162 (UI); API #103 ✅ | ⏳ |
| [ ] | SMS for booking and delivery events | #163 (provider), #164 (worker) | ⏳ |
| [ ] | Pilot zones and the initial price table, reviewed ([pilot-pricing.md](pilot-pricing.md): sign-off, seed, activate) | #142 | 🧑 |
| [ ] | Cash on delivery recorded, daily report, remittance | #169 | ⏳ |
| [ ] | Pilot ops runbook and its walkthrough on dev | #198, [pilot-ops.md](pilot-ops.md) §9 | 🧑 |
| [ ] | Support phone set (`support_phone`) | set-config run | 🧑 |

## 3. Legal and privacy
| | Item | Evidence | State |
|---|---|---|---|
| [ ] | Terms of service final (legal and native Arabic review, placeholders filled) and published at `/terms`; acceptance recorded on every booking (`orders.terms_version`, #150) | #47, #150 | ⏳ |
| [ ] | Privacy notice final (controller review, native Arabic review, placeholders filled) and published at `/privacy`, linked from the landing forms and footer, sign-in and the booking confirmation (page and links #84; text #83) | #83, #84 | ⏳ |
| [ ] | INPDP declaration and the authorisation for transfers to the EU | #170 | 🧑 |

## 4. Security
| | Item | Evidence | State |
|---|---|---|---|
| [ ] | Production deploys only by reviewed deployers | #90 | ✅ |
| [ ] | Least-privilege `dropi_app` database role | #63 | ✅ |
| [ ] | First ops admin granted by the seed workflow | #160 | ✅ |
| [ ] | Ops hardening: masked data, audited reveal; **staff MFA enrolled and `staff_mfa_required` on** | #104 | 🧑 (enrolment + flag) |
| [ ] | Pre-pilot security review: authorization matrix, headers, secrets, rate limits | #171, [security-baseline.md](../engineering/security-baseline.md) | ✅ |
| [ ] | Content-Security-Policy enforced | #359 | ✅ |
| [ ] | Secret scanning and push protection confirmed by a repository admin | #360 | 🧑 |

## 5. Operations, monitoring, recovery
| | Item | Evidence | State |
|---|---|---|---|
| [ ] | Uptime check, error alert policy, billing budget | #61 | ⏳ |
| [ ] | Nightly backup of Neon running | #57, [backup.md](backup.md) | ⏳ |
| [ ] | Restore tested from the latest backup | #62 | 🧑 |
| [ ] | Incident runbook and a tabletop drill | #116, [incident.md](incident.md) | 🧑 |
| [ ] | Every flag off by default in production; values recorded before go-live | `GET /api/v1/config`, set-config runs | 🧑 |
| [ ] | **Kill-switch drill on production:** `booking` off → booking refused (503 `booking_disabled`) within 60 s → on again | workflow runs + times | 🧑 |
| [ ] | Smoke test green after the go-live deploy: `bash infra/smoke-test.sh https://dropi-tn.web.app 240` | deploy run | 🧑 |

## 6. Sign-off
| Role | Name | Date | Comment |
|---|---|---|---|
| Product / ops lead | | | |
| Engineering (production operator) | | | |
| Legal and privacy (#52 item 8) | | | |

After sign-off: record the go-live time and the `booking` / `pilot_cities` values here, and post the link in #172.
