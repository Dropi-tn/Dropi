# Pilot usability test: plan, script and report template (#168)

Goal: check the pilot journey with real people before real orders. Targets: **at least 80 % task success** and **booking in 3 minutes or less**. This page is the plan. The sessions need a person to recruit and moderate them (owner: @Bouchiba43, decision of 2026-12-08). The report and the issues that come out of it close #168.

It builds on the booking-flow test in [booking-flow.md](booking-flow.md#moderated-test-acceptance-criterion-of-149) (#149). That one used the prototype; this one uses the **real app** (`/app`, booking #151, changes #154) and the **tracking page** (`/t/:token`, #162).

## Participants
| Group | How many | Profile | Must include |
|---|---|---|---|
| Senders | 5 | People who sell on social media or send parcels to family | ≥ 2 sessions in Tunisian Arabic, ≥ 1 on a low-end Android phone |
| Recipients | 3 | Anyone who receives parcels; at least one over 50 | ≥ 1 in Arabic with **TalkBack** on (a screen-reader user if possible) |

Recruit through the waitlist and personal networks. Don't use Dropi staff. Give a small thank-you (a voucher), the same for everyone.

**Consent and privacy.** Read the consent text below before you start. Write notes, not recordings. Record the screen or audio only when the participant agrees out loud, keep the files off the repository, and delete them once the report is posted. Participants use **made-up** names, phone numbers and addresses (the moderator gives them a card), never their own. Report quotes are anonymous ("S3, AR, Android").

> « Nous testons l'application, pas vous. Il n'y a pas de bonne ou de mauvaise réponse. Dites à voix haute ce que vous pensez. Vous pouvez arrêter quand vous voulez. Nous prenons des notes ; nous n'enregistrons que si vous êtes d'accord. Rien de ce que vous saisissez n'est réel. »
>
> The moderator translates this into Derja for Arabic sessions.

## Setup: no dev project, so a local stack (no real data, no SMS)
There is no dev Firebase project ([firebase-deployment.md §10](../firebase-deployment.md#10-extending)), and sessions must never create orders in production. Run the full stack on the moderator's laptop with the emulators, which is the CI recipe in [testing.md](../engineering/testing.md). Connect the participant's Android phone over USB so that `127.0.0.1` on the phone reaches the laptop:

```bash
# laptop: throwaway Postgres + emulators (testing.md), then for each phone:
adb reverse tcp:5000 tcp:5000    # Hosting (the app, /t and /api)
adb reverse tcp:9099 tcp:9099    # Auth emulator (sign-in)
# on the phone, in Chrome: http://127.0.0.1:5000/app
```

- **Sign-in.** Phone sign-in on the Auth emulator sends no SMS. The moderator reads the code out like an SMS would. Get it with `curl -s http://127.0.0.1:9099/emulator/v1/projects/demo-dropi/verificationCodes` (the emulator UI is off in `firebase.json`).
- **Saved addresses.** Before the session, sign in once on the phone with the participant's card number and save one pickup address ("Maison"). Task 1 then adds the family address.
- **Tracking link (recipient tasks).** Links normally come by SMS (#164). For the session, issue one for an existing order in the **local** database. Only the hash is stored, as in `issueTrackingToken()`:
  ```bash
  ORDER=<order id from the ops console or psql>
  TOKEN=$(node -e "console.log(require('crypto').randomBytes(16).toString('base64url'))")
  HASH=$(node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" "$TOKEN")
  psql "$DATABASE_URL" -c "insert into tracking_tokens (token_hash, order_id) values ('$HASH', '$ORDER')"   # throwaway DB only
  echo "http://127.0.0.1:5000/t/$TOKEN"
  ```
  Move the order through its statuses from the ops console (`/ops`, *Orders*) during the task, so the participant sees the page update.
- **TalkBack.** *Settings → Accessibility → TalkBack*, with the phone language set to Arabic. Practise the basic gestures with the participant first, unless they already use TalkBack.
- Clear the browser data between participants.

## Script: senders (about 25 min, think aloud)
| # | Task (read out in the session's language) | Measures | Success |
|---|---|---|---|
| S1 | « Envoyez une paire de chaussures depuis chez vous à votre sœur, à La Marsa, demain matin. Elle vous paie 85 DT à la livraison. » | time from *Envoyer un colis* to the confirmation screen; errors; help needed | booked with the right address, slot and COD amount, **in 3 min or less**, without help |
| S2 | « Votre sœur ne sera pas là demain matin. Changez pour l'après-midi. » | time; whether they find *Changer le créneau* | rescheduled without help |
| S3 | « Où est votre colis maintenant ? Combien allez-vous recevoir ? » | understanding of the order status and of COD | correct answer in their own words |
| S4 | Debrief: « Qu'est-ce qui était le moins clair ? » · « Le prix vous paraît-il juste ? » · « Recommanderiez-vous Dropi à un ami ? Pourquoi ? » | quotes | — |

## Script: recipients (about 15 min)
| # | Task | Measures | Success |
|---|---|---|---|
| R1 | Show the link as it would arrive by SMS: « Vous avez reçu ce message. Que se passe-t-il avec votre colis ? » | status understood; the progress steps read correctly in RTL | correct status in their own words |
| R2 | The moderator moves the order to *En route*: « Quand le livreur arrivera-t-il ? Que devez-vous préparer ? » | slot, code hint, COD amount | mentions the slot, the code and the amount |
| R3 | « Vous avez un problème avec la livraison. Que faites-vous ? » | finds the call/WhatsApp contact | reaches the contact block |
| R4 (TalkBack) | R1–R3 with TalkBack | every element is announced, order is logical, status updates are announced | finishes with no blocker |

## Metrics and pass mark
- **Task success:** completed without help ÷ attempts, per task and overall. Pass: **≥ 80 %**.
- **Booking time (S1):** median and maximum. Pass: **median ≤ 3:00**.
- **Severity per problem:** 1 = blocks the task, 2 = slows or confuses, 3 = cosmetic. Every severity-1 or severity-2 problem becomes an issue (label `ux`, linked to #168) before the pilot opens.

## Findings template (one comment per session on #168)
```
Session N: sender | recipient · FR | AR | EN · device (model, Android version) · TalkBack yes/no
S1 time m:ss · completed: yes / with help / no · errors:
S2 completed: yes / with help / no
S3 correct: yes / partly / no; quote:
R1–R3 correct: …; R4 blockers:
Top 3 problems (severity 1-3):
Quotes worth keeping (anonymous):
```

## Report (closes #168)
Post it on #168 once all sessions are done:
1. Participants table (anonymous).
2. Success per task, plus the S1 times. Pass or fail against the targets.
3. Problems ranked by severity × frequency, each with its new issue number.
4. Decision: ready for the pilot, or what must be fixed first (it feeds the go-live checklist, [go-live.md](../runbooks/go-live.md)).
