# API contracts

**Last updated:** 2026-12-19 16:25

Money fields ending in `Grosz` use integer **grosz**; inputs ending in `Pln` take whole złoty. API timestamps are ISO 8601 UTC; display them in Europe/Warsaw.

## Conventions

- Mutations use JSON object bodies, except raw image uploads. Signed-in requests may omit the body when the route takes no input. Mutations with a session need the `x-csrf-token` header (from `GET /api/me`); `core.js` `api()` adds it. If `Origin` is present, it must match the public origin or the request host.
- Errors: HTTP status plus `{ error: code, ...details }`. `core.errorText(data)` turns common codes into PL/EN text.
- Access: **public**, **user** (any signed-in employee), **organizer**, **owner** (system owner).
- Lot numbers are two- or three-digit strings (`"02"`). The QR and short link of a lot is `/l/<number>`, which redirects to `/#lot/<number>`.

## Public and auth

| Method and path | Access | Notes |
| --- | --- | --- |
| GET /api/health | public | `{ok: true, time}`; 503 `{ok: false, reason: "ticker_stale"}` if the scheduled-close ticker has not run for more than 15 seconds |
| GET /api/version | public | `{tag, commit, dirty}`, `Cache-Control: no-store`. `commit` is the full 40-character SHA the running build came from; `tag` is the annotated release tag (`vMAJOR.MINOR.PATCH`) at exactly that commit, or `null`; `dirty` is `false` for any image, `true` only for a local run with uncommitted changes under `app/`. All three are `null` for a local run without reliable Git metadata (never in production). See [versioning.md](versioning.md) |
| GET /api/config/public | public | `{allowedEmailDomain, loginTtlMinutes, providers {email, oidc, password}, charity {benevityUrl, shortUrl, directTransfer}, devTools, publicBaseUrl}`. `email` and `password` are booleans; `oidc` is `not_configured`, `configured` or `verified` |
| GET /api/content | public | `cause`, `rules {pl[], en[]}`, `categories [{key,pl,en}]`, `charity {benevityUrl, shortUrl, directTransfer, transferAccount}` (`directTransfer` is true when the bank transfer fallback is configured; `transferAccount` is `{recipient, account, accountDisplay}` then, otherwise null. Amounts, lot titles and the bank QR are only in `/api/me/awards`) |
| GET /api/me | public | `{signedIn: false}` or `{signedIn: true, user {id,email,name,locale}, roles[], csrf, method}`. `method` is `email_link`, `email_code`, `oidc` or `seed` (password and dev sign-ins) |
| POST /api/auth/email/start | public | `{email, returnTo?, locale?}` → `{started: true, expiresAt, resendAfterSec}` |
| GET /api/auth/email/status | public | `{state: pending/signed_in/expired/used/none}`; `pending` adds `expiresAt` and `signed_in` adds `returnTo` |
| POST /api/auth/email/code | public | `{code}` → `{signedIn: true, returnTo}` |
| POST /api/auth/password | public | `{email, password, returnTo?}` → `{signedIn: true, returnTo}`. Only existing organizers or configured bootstrap organizers. 404 when disabled, 401 `password_invalid`, 429 `too_many_requests` |
| GET /api/auth/link?t= | public | `{state: valid/invalid/used/expired}`; `valid` includes `email`, `requestedAt`, `sameDevice`, `returnTo` |
| POST /api/auth/link/confirm | public | `{token}` → `{signedIn: true, sameDevice, returnTo}` |
| GET /auth/oidc/start?returnTo= · GET /auth/oidc/callback | public | Browser redirects for optional OIDC sign-in. Start redirects to the provider; a successful callback sets the session and redirects to the validated return path |
| POST /api/auth/logout | user | `{signedOut: true}` |
| GET /qr/lot/<n>.svg · GET /qr/charity.svg | public | QR images (lot URL, Benevity or short link) |
| GET /media/<key> | public | Lot images |

## Participant

| Method and path | Access | Response |
| --- | --- | --- |
| GET /api/auction | public | `Auction` |
| GET /api/contacts | user | `{contacts: [{name, email}]}`; only organizers marked as contacts |
| GET /api/lots | user | `{auction: Auction, lots: ParticipantLot[]}` (confirmed lots only) |
| GET /api/lots/<n> | user | `{auction, lot: ParticipantLot}`; 404 for drafts and withdrawn lots |
| POST /api/lots/<n>/bids | user | `{amountGrosz, idempotencyKey}` → `{accepted, replayed, bid {amountGrosz, at}, lot}` |
| GET /api/me/awards | user | `{charity {benevityUrl, shortUrl, qrUrl, directTransfer}, awards: [{number, category, title, fulfillment, imageUrl, pledgeGrosz, source, recordedAt, settlement {status, verifiedAt, handoverKind, handoverAt} or null, transfer}]}`. `transfer` is `{recipient, account, accountDisplay, amountGrosz, title, qrUrl}` while the award is unpaid and the fallback is configured, otherwise null. `title` is `<TRANSFER_TITLE_PREFIX>, nr <lot number>`. `qrUrl` is an inline `data:` SVG with the Polish bank QR (`\|PL\|account\|amount in grosze, 6 digits\|recipient\|title\|\|\|`), null above 9 999,99 zł; there is no public URL for it |
| GET /api/projector | user | `{version, auction, lot: PublicLot + {lotUrl, qrUrl} or null, charity}` (POST /api/admin/projector refuses online-only lots: 409 `lot_online_only`); send `If-None-Match` with the ETag to get 304. The ETag hashes the displayed content, so bids, results and lot changes refresh it |

`Auction`: `{phase: before_open/open/paused/closed (online-only lots and the window as a whole), opensAt, closesAt, closedAt, closedReason: scheduled/manual/null, canteenClosesAt, canteenPhase (same values, for stage/paper lots), canteenClosedAt, canteenClosedReason: scheduled/manual/null, paused, openingGrosz, incrementGrosz, maxBidGrosz, serverTime, timeZone}`. `maxBidGrosz` is the largest bid the server accepts.

`ParticipantLot`: `{number, category, title {pl,en}, description {pl,en}, fulfillment {pl,en}, imageUrl, sample, openingGrosz, highGrosz, bidCount, minimumGrosz, mode: online/stage/paper, closesAt (this lot's online close), closed, biddable, handoffGrosz (once this lot's online bidding is closed), outcome: sold/unsold/null, pledgeGrosz, you {lastBidGrosz, highest, won}}`.

`PublicLot` (projector and print): `{number, category, title, description, fulfillment, imageUrl, sample, openingGrosz, highGrosz, handoffGrosz, handoffSource: online/opening, mode: online/stage/paper, closesAt, closed, stageOrder, outcome}`. `handoffGrosz` and `handoffSource` follow the lot's own close. It never holds donor or bidder identity.

## Organizer

| Method and path | Body | Notes |
| --- | --- | --- |
| GET /api/admin/lots · GET /api/admin/lots/<n> | | `OrganizerLot` (with donor fields, `version`, `highBidder`, `handoff {amountGrosz, source, frozen}`, `mode: online/stage/paper`, `channel: online/canteen`, `stageOrder` (null for online lots), per-lot `phase`); the single-lot form adds `bids[]` |
| POST /api/admin/lots | `{number, category, title_pl, …, voucher?}` | Creates a Draft; `voucher` defaults to `category === 'service'` |
| PATCH /api/admin/lots/<n> | `{version, title_pl?, title_en?, description_*?, fulfillment_*?, category?, image?, opening_price_pln? (null = default), suggested_price_pln?, donor_name?, donor_email?, donor_notes?, voucher? (boolean)}` | Returns 409 `stale_version`; prices lock after the first bid or the close (`price_locked_after_first_bid`, `price_locked_after_close`) |
| POST /api/admin/lots/<n>/status | `{status: draft/confirmed/withdrawn, version}` | Publication |
| POST /api/admin/uploads | raw image bytes (`content-type: image/*`) | `{image, imageUrl}`; JPEG, PNG or WebP, at most 6 MB |
| GET /api/admin/window · PUT /api/admin/window | `{opensAt?, canteenClosesAt?, closesAt?, openingPricePln?, incrementPln?}` | ISO with offset. Needs opens < canteenClosesAt <= closesAt (`closes_before_opens`, `canteen_close_after_online_close`); moving only `closesAt` before the canteen close pulls it along; a closed canteen close can't move (`canteen_closed`) |
| POST /api/admin/window/pause · /resume · /close | close needs `{confirm: "CLOSE", scope?: "canteen"/"all"}` (default `all`) | Close is final. `canteen` closes stage/paper lots only (409 `canteen_already_closed` on repeat); `all` closes everything. Bad scope: 400 `invalid_scope` |
| POST /api/admin/lots/channel | `{numbers: ["12"], channel: online/canteen}` | All or nothing. Returns `{lots: OrganizerLot[]}`. 409 `canteen_closed` (to canteen after its close), `lot_closed` (closed lot leaves the canteen). Moving a lot online drops it from the lineup |
| GET /api/admin/handoff · PUT /api/admin/lineup | `{stage: ["05","02"]}` | Canteen lots only: handoff and lineup return `channel = canteen` lots. Stage lots in order; the others go on paper; an online-only lot gives 409 `lot_online_only`. Amounts never change |
| POST /api/admin/projector | `{number}` or `{number: null}` | Picks the lot on the stage display |
| GET /api/admin/print | | `{auction, generatedAt, lots: PublicLot + {lotUrl, qrUrl, startGrosz}, charity}` (canteen lots only) |
| GET /api/admin/results | | `{auction: Auction, lots: ResultLot[]}` (confirmed lots only) |
| GET /api/admin/results/<n> | | `{lot: ResultLot}` |
| PUT /api/admin/results/<n> | `{outcome: sold/unsold, winnerEmail, winnerName?, pledgePln, source: online/stage/paper, note?, startPlnUsed?, reconciliationNote?, participants?: [{email, name?}], version (when correcting)}` | Returns `{unchanged, lot: ResultLot}`. The lot's own online bidding must be closed (409 `window_not_closed`). A correction needs `version` and `note`, and is blocked once payment is verified. An identical retry is a no-op |
| POST /api/admin/results/online-winners | `{}` | Records sold (source `online`, winner = online leader, pledge = handoff amount) for every confirmed online-only lot that is closed and has no result. Returns `{recorded, noBids, skipped}` (skipped: already has a result, or not closed yet). One transaction; audit `results.online_winners_recorded` only when something was recorded |
| DELETE /api/admin/results/<n>/participants/<userId> | | Removes a mistaken participant; returns `{lot: ResultLot}` |
| GET /api/admin/people?q= | | Person lookup by name or email (at least 2 characters) |
| POST /api/admin/settlements/<n>/verify | `{evidence}` | pending → verified |
| POST /api/admin/settlements/<n>/unverify | `{reason}` | verified → pending |
| POST /api/admin/settlements/<n>/handover | `{kind: physical/service_intro, note?}` | Needs verified; 409 `payment_not_verified` |
| GET /api/admin/settlements/<n>/introduction?lang= | | `{text}`, the donor–winner introduction |
| POST /api/admin/vouchers | `{numbers?: string[]}` | Issues (first call) or reuses each lot's voucher code. Without `numbers`: every confirmed lot with `voucher`. Any time, no result or payment needed. `{cause:{name}, vouchers:[{number, code, issuedAt, category, title, description, fulfillment, imageUrl, donorName, winnerName \| null}]}`. Organizer only; names the donor and winner, never emails. 409 `lot_not_confirmed`, 400 `invalid_lot_numbers` |
| GET /api/admin/reports/summary | | `{auction, totals, people[]}` |
| GET /api/admin/exports/handoff.csv · results.csv · people.csv (`?lang=en`) | | UTF-8 with a BOM and CRLF line endings. `handoff.csv` lists canteen lots only and its meta line shows the canteen close |
| GET /api/admin/exports/snapshot.json | | JSON attachment `{generatedAt, auction: Auction, lots: (PublicLot + {onlineLeader})[]}`. Includes all confirmed lots; `onlineLeader` is `{id, name, email, employeeId}` or null |
| GET /api/admin/mail | | `{day, providers: [{name, sent, failed, limit, lastError}], fallbackConfigured, warning}`; counts use the Warsaw calendar day; `limit` and `lastError` are nullable |
| GET /api/admin/logins | | `{logins: [{id, at, email, name, newUser, status, method, provider, failedCodes}]}`; latest 5,000 email sign-in requests. `status` is `pending`, `signed_in` or `expired`; `method` is `link`, `code` or null, and `newUser` and `provider` can be null |
| GET /api/admin/thanks | | Post-auction thank-you mails: `{mail (mail stats), auctionTotalGrosz, allowedEmailDomain, contacts [{name, email}] (organizer contacts; the payment-confirmation line of the winner mail needs at least one), winners: Recipient[], donors: Recipient[], problems {lotsWithoutResult[], lotsWithoutDonor[]}}`. `Recipient`: `{key ("winner:<userId>" or "donor:<lot numbers>"), kind, name, suggestedEmail, emailSource: account/lot/name_match/previous/null, lots [{number, title {pl,en}, outcome, pledgeGrosz, paid}], totalGrosz, dueGrosz, lastSent {email, at, byName} or null, lastFailure {email, at, error} or null, edited {at, byName, stale} or null}` (`stale`: the generated mail changed since the edit was saved). Organizer only |
| GET /api/admin/thanks/preview?key=&email= | | `{to, subject, text, html, generated {subject, text, html}, edited {at, byName, stale} or null}`; `subject/text/html` are the EFFECTIVE mail (the saved edit if any, else the generated bilingual one); `to` is `email`, else the suggestion, else null. 404 `recipient_not_found` |
| PUT /api/admin/thanks/override | `{key, subject, text}` | Saves an edited subject and text for one recipient: `{edited: {at, byName, stale}}`. Identical to the generated mail: the edit is removed and `{edited: null}` returned. 404 `recipient_not_found`; 400 `invalid_field` (`field: subject`: 1-300 chars, one line; `field: text`: 1-20000 chars). Audited as `thanks.override_saved` (key only). Organizer only |
| DELETE /api/admin/thanks/override?key= | | Removes the edit (idempotent): `{edited: null}`. Audited as `thanks.override_cleared`. Organizer only |
| POST /api/admin/thanks/send | `{key, email, resend?, overrideAt?}` | Sends ONE mail: `{key, email, status: sent/skipped/failed, provider?}`. `skipped` when already sent and `resend` is not true. 400 `invalid_field` (`field: email`), 404 `recipient_not_found`, 409 `send_in_progress`, 503 `mail_unavailable` (a failed row is recorded). Sends the saved edit when there is one (`thanks_mails.edited = 1`, `edited: true` in the audit data). `overrideAt` is the `edited.at` the operator reviewed (null for none; missing counts as null); when it differs from the current edit (including: missing/non-null while there is none, or null/missing while there is one): 409 `override_changed`, nothing sent. When the saved edit is stale (the generated mail changed since it was saved): 409 `override_stale`, nothing sent and nothing recorded; re-save the edit or restore the generated text. Every attempt is stored in `thanks_mails` (no body) and audited as `thanks.sent` / `thanks.failed` |
| GET /api/admin/audit?entity=&id= | | Last 500 entries |
| GET /api/admin/users · POST /api/admin/users `{email, name}` · POST /api/admin/users/<id>/roles `{role: organizer/owner, grant: bool}` | owner only | User list includes `contact`; at least two owners remain |
| POST /api/admin/users/<id>/contact | `{contact: boolean}` | Owner only. Returns `{user: {id, contact}}`. 400 `invalid_contact`, 404 `user_not_found`, 409 `not_organizer` when enabling for a non-organizer |

`ResultLot`: `{number, title_pl, title_en, category, mode, stageOrder, fulfillment_pl, fulfillment_en, donor {name, email}, onlineLeader {id,name,email,employeeId} or null, onlineHighGrosz, closed, closesAt, startGrosz, startSource, result {outcome, winner, pledgeGrosz, source, note, recordedBy, recordedAt, version, startGroszUsed, reconciliationNote} or null, settlement {status, evidence, verifiedBy, verifiedAt, handoverKind, handoverNote, handoverBy, handoverAt, version} or null, participants [{id, name, email, employeeId, at}]}`.

## Front-end extension points (`public/js/core.js`)

- `registerRoute(name, render, {auth: 'public'|'user'|'organizer', bare})` takes the first hash segment. `render(parts)` returns an HTML string or a Promise of one.
- `registerAdminSection(key, labelFn, render, order)` comes from `organizer/shell.js` and adds a section under `#admin/<key>`.
- `onAction(name, fn)` handles `data-action`, and `onForm(name, fn(form, formData))` handles `data-form`. Use `every(ms, fn)` for page timers; they are cleared on navigation.
- Helpers: `t(pl, en)`, `tr({pl,en})`, `esc`, `amount(grosz)`, `parseAmount`, `dateTime`, `note`, `flash`, `message`, `heading`, `badge`, `button`, `link`, `submit`, `table`, `selectOptions`, `photo`, `categoryName`, `participantPage`, `foot` (footer with the version label), `versionLabel`, `loadVersion`, `formError`, `api`/`get`/`post`, `errorText`, `render`, `softRefresh`, `go`.
- Each surface has its own stylesheet, `public/css/<surface>.css`, already linked from `index.html`.
