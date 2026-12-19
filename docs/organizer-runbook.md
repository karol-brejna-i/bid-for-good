# Organizer runbook

**Last updated:** 2026-12-19 16:25

The organizers configure when online bidding opens and when each group of lots closes:

- **Canteen close:** online bidding ends for the **canteen lots** (mode **Scena** or **Arkusz**). Their amounts freeze, and bidding can continue in person from the frozen online amount.
- **Online-only close:** online bidding ends for the **online-only lots** (mode **Online**). These lots are not part of the in-person auction.

New and imported lots are **online-only** until you move them to the canteen. The UI is Polish-first; labels are quoted in Polish with the English in brackets. All times are Warsaw time.

## 1. Roles and access

1. Every signed-in participant can bid. Sign-in email addresses must match the configured `ALLOWED_EMAIL_DOMAIN` exactly.
2. **Organizer** can manage the catalog, bidding window, lineup, results, settlement and exports.
3. **Owner** (system owner) can additionally grant and revoke roles. Keep **at least two owners**; the app refuses to remove the last two.
4. Grant roles under **Organizatorzy** (Organizers): add the person (**Dodaj osobę**, Add person) if they have not signed in yet, then use **Nadaj rolę organizatora** (Grant organizer) or **Nadaj rolę właściciela** (Grant owner). Only owners see this page.
5. **Logowania** (Logins) shows the latest 5,000 email sign-in requests: when, to whom, new or returning account, status, and method. Sort by the column buttons and filter by text, status or account. If Telegram alerts are configured, the configured chat receives a silent notification when a sign-in email is delivered (new or returning account, without the address).
6. Check before the event that all four organizers and the settlement coordinator can sign in and see the organizer menu.
7. Donor details, bidder identities, settlement evidence and the audit trail are organizer-only. Never show the organizer screens on the projector.

Organizer roles do not automatically share contact details. As an owner, open **Organizator → Organizatorzy** and click **Pokaż jako kontakt** (Show as contact) next to each designated organizer. Verify their names and email links under **Zasady → Kontakt** (Rules → Contact) while signed in. No redeploy is needed, and signed-out visitors cannot see the addresses.

## 2. Before the event

### Catalog (Katalog i darczyńcy, Catalog and donors)
1. Check every lot: number, Polish and English title and description, fulfillment terms (**Warunki realizacji**), category, photo, donor details.
2. Publication status: **Szkic** (Draft, invisible to participants), **Potwierdzony** (Confirmed, visible and biddable), **Wycofany** (Withdrawn). Use **Potwierdź i opublikuj** (Confirm and publish) on the lot's edit page. Save form changes first.
3. A lot with bids cannot go back to Draft: withdraw it instead. A lot with a result cannot be changed.
4. If you get "Someone else changed this lot", use **Wczytaj ponownie** (Reload the lot) and redo the edit.
5. Prices: the default opening price and increment are set under **Licytacja online**; a lot can override its opening price (**Nadpisz cenę wywoławczą**). **Prices lock after the first bid** (and after the close), so settle them before opening bidding.

### Bidding window (Licytacja online, Online bidding)
1. Set three times, in Warsaw time: **Otwarcie** (Opens), **Zamknięcie fantów na stołówkę** (Canteen lots close) and **Zamknięcie fantów tylko online** (Online-only lots close). The order must be: opening, then canteen close, then online-only close (the two closes may be equal). Press **Zapisz ustawienia** (Save settings).
2. Confirm the page shows both closes as intended (lines **Fanty na stołówkę** and **Fanty tylko online**). After the canteen close its field is locked.
3. **Set each lot's mode** in the **Tryb** column of the lot table on the same page: **Online**, **Scena** or **Arkusz**. Use the button in the **Akcje** column (**→ stołówka** / **→ online**) to move a lot between online-only and the canteen. This works until that lot's close. After the canteen close no lot can join the canteen, and canteen lots cannot leave it. Moving a lot out of the canteen removes it from the lineup; moving it back puts it on paper. Moving between **Scena** and **Arkusz** (lineup) still works after the close and keeps the amounts. A lot that already has a result cannot be moved.
4. Pause and resume (section 3) apply to all lots.

### Stage lineup (Scena – kolejność, Stage lineup)
1. Choose which confirmed lots go on stage (**Dodaj na scenę**) and their order (**Wyżej** / **Niżej**). The other canteen lots go on paper sheets. Online-only lots do not appear here.
2. Amounts show as **wstępna** (provisional) until the close. The lineup never changes amounts.

### Offline kit (Projektor i druk, Projector and print)
The handoff list, lineup, projector and the canteen CSV cover **canteen lots only**. The A4 sheets cover every lot, online-only ones included (they show the highest online bid so far). The JSON snapshot contains everything.
1. Print **Wszystkie arkusze A4** (All A4 sheets) and **Kolejność sceny** (Run of show) at any time. The sheets carry no working-copy mark, but a sheet printed before the canteen close shows the amount at that moment, so reprint after the canteen close.
2. Download **Lista na salę (CSV)** (handoff CSV) and **Pełna kopia (JSON)** (snapshot JSON). Keep them on a laptop that works offline and on a USB stick. (The CSV lists canteen lots only; the snapshot JSON has all lots.)
3. Keep the printed kit at the MC table and the paper station.

### Backups
1. Take a backup before opening bidding, right after the canteen close, after the final close and after results are entered. For a Docker deployment, the host operator can run `docker exec auction-app node scripts/backup.ts`. See [backup and restore](deployment.md#back-up-and-restore).
2. Backups are copied off the Docker volume by the nightly job into `/srv/auction/backups` on the host. Keep a copy elsewhere too.
3. *Local test copy only:* `npm run backup` writes `data/backups/auction-YYYYMMDD-HHMMSS.db`.

### Rehearsal
1. Run `npm run rehearsal` the day before, **on a test copy of the project only**.
2. **Never run it against the live database.** It wipes and recreates data (it starts a fresh synthetic database and resets it between steps). Do not point `DATA_DIR` or `DB_FILE` at live data when running it.
3. It covers online bids, lineup, close, projector, A4 sheet, exports, stage and paper results, settlement, totals. Read through it to practise the same clicks on the live app, with the exception of anything destructive.
4. Rehearse the offline procedure (section 5) once with the whole team.

## 3. The closes

1. **Scheduled close.** Each close happens by itself at its time. Just after the canteen close, check **Licytacja online**: the line **Fanty na stołówkę** must show **Zamknięta o czasie** (Closed on schedule). Just after the online-only close, the **Fanty tylko online** line must show it too.
2. **Pause** (**Wstrzymaj (odwracalne)**, Pause (reversible)) stops new bids on **all lots**; **Wznów** (Resume) restarts them. Use it for a problem, not as a close.
3. **Close now**: **Zamknij teraz…** (Close now…) offers two scopes. Both are **final and cannot be reopened**:
   - **Zamknij fanty na stołówkę** (Close canteen lots): freezes the canteen lots' amounts now. Online-only lots keep bidding until their own close.
   - **Zamknij wszystko** (Close everything): closes every lot, including the online-only ones. After the canteen is closed, only this option is offered.
4. **What participants see.** Each lot shows which close applies to it: canteen lots "Online do ..., potem licytacja na stołówce" (online until ..., then bidding at the canteen) and, after the canteen close, "Licytacja online zamknięta — dalej na stołówce"; online-only lots "Licytacja online do ..." and then "Licytacja zakończona". A bid on a closed lot is refused with "Licytacja online tego fantu jest już zamknięta"; paused: "Licytacja online jest wstrzymana". Canteen lots continue on stage or paper from the last online high bid (or the opening price if nobody bid).
5. **What freezes.** The canteen close freezes each confirmed canteen lot's start amount. Check in the **Kwoty online** table (and under **Scena – kolejność**) that every canteen lot carries the **zamrożona** (frozen) badge, not **wstępna**. Online-only lots are frozen at their own close.
6. **Right after the canteen close** export **Lista na salę (CSV)** and **Pełna kopia (JSON)**, reprint the A4 sheets and run of show, and take a backup (section 2, Backups).
7. Changing the lineup after the close never changes the frozen amounts.
8. After the final close (or **Zamknij wszystko**), take another backup and export the snapshot JSON again.

## 4. In the canteen

1. Projector laptop: sign in with an organizer or any employee account (the projector page needs a signed-in user), then open **Projektor** (the **Otwórz projektor** link under **Projektor i druk**). Use fullscreen. Add `?lang=en` to the address for English.
2. On the organizer laptop open **Projektor i druk** (Projector and print) and press **Pokaż na ekranie** (Show on screen) for the current lot. **Wyczyść ekran** (Clear the screen) returns to the welcome screen. The display polls every second; it should update within about two seconds.
3. The screen shows the lot, photo, starting amount and the charity QR. No bidder or donor identity is ever shown.
4. The MC calls the highest bid **three times** before declaring a winner. For each lot, one organizer keeps the winner and the other bidders (name, corporate email or employee ID) on the printed bid sheet.
5. Canteen lots on paper run from the printed sheets: write bids, tick **sprzedano / nie sprzedano** (sold / unsold), winner and amount.
6. Watch the small "offline" line at the bottom of the projector. See section 5 if it appears.

## 5. Offline recovery

1. If Wi-Fi or the app fails, **keep going on paper**: use the printed A4 sheets and run of show, with the latest handoff CSV or snapshot JSON for any lot you need to look up. Do not stop the event.
2. Keep every paper record: winner, amount, other bidders, signatures.
3. When the app is back, enter results (section 6).
4. If a sheet started from an amount different from the authoritative snapshot (for example a sheet printed before the close), enter the **amount actually used** and a **reconciliation note**. The app requires both.
5. Compare each lot against the snapshot (**Kwota startowa** in **Wyniki**) before publishing results. Resolve differences first.
6. If the cutoff snapshot was never exported or is stale, the closed online bids in the app are authoritative.

## 6. Recording results (Wyniki, Results)

Results open **per lot, after that lot's own close**: canteen lots after the canteen close, online-only lots after the online-only close. Press **Wpisz wynik** (Record result) per lot.

**The Zwycięzca (Winner) column** in the **Wyniki** list shows only the winner of a saved **Sprzedano** (Sold) result. It shows **—** for a lot with no result yet and for an unsold lot, even when someone leads online. The online leader is not the winner until a result is saved: a stage or paper winner can be someone else. The online leader is still shown in **Wpisz wynik** (the starting-amount note).

**Canteen results while online-only lots are still bidding.** This is the normal event-day order:
1. After the canteen close (scheduled, or **Zamknij teraz…** → **Zamknij fanty na stołówkę**), the canteen lots' amounts are frozen (**zamrożona**). Online-only lots keep taking bids until their own close.
2. Run the live round (section 4). Then open **Wyniki** and enter each canteen lot with **Wpisz wynik**, as below. Use source **Scena** or **Kartki**. Do not wait for the online-only close.
3. Online-only lots show no **Wpisz wynik** yet (409 `window_not_closed`). Their results open at the online-only close.
4. **Zapisz zwycięzców online** only touches closed online-only lots with bids. It never changes canteen lots, so it is safe to press after the canteen results are in.
5. A canteen lot nobody bid on, online or live, needs **Nie sprzedano** by hand.

### Recording online-only winners in bulk

1. **Check the online bids.** In **Licytacja online** (Online bidding), **Prowadzi** (Leader) in the **Kwoty online** (Online amounts) table shows who placed the highest accepted bid. That bid is already saved. Closing bidding freezes the amount but does not record a sale.
2. **Record the results.** After the online-only close, press **Zapisz zwycięzców online** (Record online winners) in **Licytacja online**, above **Kwoty online**. For each closed online-only lot with a bid and no result yet, this saves a **Sprzedano** (Sold) result in the app's `results` table, separate from the bid history. It records the top online bidder as the winner, the winning bid as the pledged amount, and online as the result source. This also creates a pending payment entry in **Wpłaty i odbiór** (section 7).
3. **Check Wyniki.** The existing lot row changes from **Brak wyniku** (No result) to **Sprzedano** with the pledged amount, and **Wpisz wynik** becomes **Popraw wynik** (Correct result). No new lot row or separate winners list appears. If your version still shows **Prowadzi online** instead of **Zwycięzca**, that column still shows the online leader, not the saved winner; open **Popraw wynik** to see who won.
4. **Review the counts.** The confirmation reports how many results were recorded, had no bids, or were skipped. The action is audited and can be run again without overwriting existing results. Canteen lots are never changed. For online-only lots with no bids, use **Wpisz wynik** and choose **Nie sprzedano** (Unsold).

### Entering or correcting a result by hand

1. **Outcome**: **Sprzedano** (Sold) or **Nie sprzedano** (Unsold).
2. **Źródło wyniku** (Source): **Scena** (Stage), **Kartki** (Paper) or **Oferta online bez przebicia** (Unbeaten online bid). The last one needs the online leader as winner, and the pledge must equal the starting amount.
3. **Winner corporate email** (name optional) and **Deklarowana kwota** (Pledged amount). The pledge cannot be below the starting amount.
4. **Pozostali licytujący na sali** (Other in-person bidders): add everyone who bid but did not win (**Dodaj licytującego**). They count in participation reporting. Remove mistakes with **Usuń**.
5. If the room started from a different amount than shown: fill **Kwota startowa faktycznie użyta** and the **Wyjaśnienie różnicy** (reconciliation note).
6. **Corrections** (**Popraw wynik**): a reason in **Powód korekty** is required. Corrections are **blocked after payment is verified**; first use **Cofnij potwierdzenie** (Undo verification) under **Wpłaty i odbiór**, then correct.
7. "Someone else changed this result": reload the page and retry. An identical retry is harmless.
8. **Open policies** (organizers decide, then record the decision in the note field): an unbeaten online winner who is absent; ties or unreadable paper entries. Decide as a team before the event.

## 7. Verification and handover (Wpłaty i odbiór, Settlement and pickup)

1. A sold lot creates a pending pledge (**Oczekuje na wpłatę**). Under **Moje wygrane** (My wins) winners see the amount and the configured donation link.
2. When the direct transfer fallback is configured (`TRANSFER_ACCOUNT`, `TRANSFER_RECIPIENT`), winners also see a collapsed **Inna możliwość: przelew bankowy** (Alternative: bank transfer) with the recipient, account number, amount, the title `<TRANSFER_TITLE_PREFIX>, nr <lot number>` and a bank QR. Match a direct transfer to its lot by that title. Without the configuration the fallback is hidden.
3. Check the payment through the approved process, then enter the confirmation or receipt reference (Benevity receipt or the bank transfer reference) and press **Potwierdź wpłatę** (Verify payment). The reference is required. Once verified, the winner no longer sees payment instructions.
4. **Handover only after verification.** Under **Przekazanie** choose **Wydanie przedmiotu** (Physical handover) or **Przedstawienie darczyńcy i zwycięzcy** (Service introduction).
5. Service lots: press **Pokaż treść przedstawienia** (Show introduction), **Kopiuj** (Copy) the text and send it to donor and winner; then **Zapisz przedstawienie**.
6. Mistaken verification: **Cofnij potwierdzenie** with a reason (**Powód cofnięcia**). The lot returns to pending.
7. Status flow: **Oczekuje na wpłatę**, **Wpłata potwierdzona** (Payment verified), **Przekazano** (Handed over).

### Vouchers (Bony)

Lots fulfilled later (services, and items made to order such as the cake or the rolls) get a printed gift voucher for the winner. The **Drukuj bon dla zwycięzcy** tick box on the lot form controls which lots are in the set; services are ticked by default.

1. Print at any time: **Drukuj bon** (Print voucher) on a settlement card, **Bon** next to a lot in **Projektor i druk**, or **Wszystkie bony** (All vouchers) for the whole set. Once a result is recorded the winner's name is printed; before that the **Dla** (For) line is blank, to be filled in by hand.
2. Two styles, switched with **Wersja czarno-biała** / **Wersja ozdobna** on the print page:
   - **Festive** (default): print from Chrome or Edge, A4 portrait, margins **None**, **Background graphics** on. Two vouchers per sheet; cut along the dashed line.
   - **Black and white** (**Bony do druku czarno-białego** in Projektor i druk, or `#voucher/compact`): A6 cards, four per A4 landscape sheet, black on white with no illustration. Any printer and default settings work. Cut along the dashed lines.
3. Sign the **Organizator** line and hand the voucher to the winner. The donor keeps the stub with the code when the service is delivered.
4. Every reprint keeps the lot's code (for example `AUK26-03-7KQ4`). The first print is recorded in the audit log (`voucher.issued`).

## 8. Exports and reporting (Raporty, Reports)

1. **Raporty** shows the totals: confirmed lots, sold, unsold, awaiting result, pledged total, verified total, pending settlements, handed over, unique participants. They are driven by recorded outcomes and participation, so some are zero until results are in.
2. CSV downloads: `results.csv`, `people.csv`, `handoff.csv` (PL or EN headers, `?lang=en`). All are UTF-8 with BOM and CRLF, so Excel shows Polish letters correctly.
3. `people.csv` has one row per person with all of their roles (bidder, donor, organizer, winner) and the first activity time. **Volunteer hours are left blank**; they are determined outside the app.
4. `snapshot.json` is the full copy for offline use and archiving.

## 9. After the event

1. Finish verification and handover for all sold lots, then export `results.csv`, `people.csv` and `snapshot.json`.
2. Run a final `npm run backup` and copy it off the host.
3. Retention: no automatic purge exists. Follow the agreed records policy for secure storage and removal of exports, backups, the database and `data/uploads`.

## 9a. Thank-you mails to winners and donors (Podziękowania, Thank-you mails)

Send these once, after the auction, when results are entered and payments are mostly verified. One bilingual (PL + EN) mail goes to each winner (congratulations, list of lots, gentle payment reminder with the transfer details for unpaid lots) and to each donor (their lots and the money raised).

1. **Check the data first.** In **Wyniki** every lot has a result (sold or unsold), and in **Wpłaty i odbiór** the verified payments are up to date. Unpaid lots are what the reminder lists; people who have already paid get no transfer block for those lots.
2. Open **Podziękowania**. Read the notes at the top: lots without a result or without a donor are listed there and appear in no mail.
3. **Check every address.** Winners use their account address. Donor addresses come from the account, the lot card, an earlier send, or a match by name. Addresses marked **dopasowano po nazwisku – sprawdź** (matched by name) are guesses: confirm them. Correct any address directly in the field; a warning shows for addresses outside the corporate domain.
4. Use **Podgląd i edycja** (Preview and edit) on a few rows to read the final text. You can change the subject and text there and press **Zapisz zmiany** (Save changes); the edit is saved on the server, visible to other organizers, and is what gets sent (the row shows **edytowano**, the confirmation lists it as edited). **Przywróć wygenerowaną treść** (Restore generated text) drops the edit. Unsaved changes must be saved or discarded (**Odrzuć zmiany**) before closing. If the lots, amounts or payments change after an edit, the row shows **dane się zmieniły – sprawdź** (data changed – check): the edited text may now be out of date, so review it or restore the generated text. If someone else changes a mail while you are sending, that send is refused (`override_changed`): reload and review again.
   The payment-confirmation line in winner mails needs at least one organizer marked as a contact (**Organizatorzy**). Without one the panel shows a warning and the mails will not say where to send the confirmation.
5. Press **Przejrzyj i wyślij (N)** for winners or donors, check the list name -> address, then **Wyślij N**. Mails go one at a time; sending stops if the mail service is unavailable. Nothing is sent before this confirmation.
6. **Quota.** The panel shows today's mails against the configured primary limit. If the selection exceeds the remaining quota, split the send across days or use the approved fallback provider.
7. **Resend only on purpose.** Rows already sent are unchecked. Checking one again sends a second copy (marked as a resend in the confirmation). Failed rows show the reason and can be retried.

## 10. Troubleshooting

| Problem | What to do |
| --- | --- |
| Cannot sign in | The email domain must match `ALLOWED_EMAIL_DOMAIN` exactly (no subdomains). By default the emailed link is single use and expires after 30 minutes; the 6-digit code allows five attempts. Request a new link if expired. |
| "Someone else changed this lot/result" (stale version) | Reload the page or press **Wczytaj ponownie**, then redo the change. |
| Prices cannot be changed | Prices lock after the first bid and after the close. |
| Bid refused | Check the lot's mode (**Tryb**) and its close: a canteen lot stops taking online bids at the canteen close, an online-only lot at the online-only close. Also check the phase (not open yet, paused or closed) on **Licytacja online**. |
| Cannot move a lot to the canteen | The canteen close has passed, or the lot is closed or has a result. After the canteen close canteen lots cannot leave it either. |
| Sign-in emails not arriving | See the counter **E-maile logowania dziś** in **Licytacja online** (free tier 100 per day, warning at 80 %). If mail is down, people already signed in stay signed in (sessions last 72 h); others cannot sign in until it recovers, so fall back to paper bidding. |
| Projector not updating | Check the "offline" line on the projector and the canteen network; reload the page; check **Pokaż na ekranie** selection. Use paper if needed. |
| Server not responding | Ask the host operator to check container status and logs. For a local copy, run `bash scripts/tmux.sh status`, then `restart`. |
| Data damaged or lost | Follow [backup and restore](deployment.md#back-up-and-restore). |
| Handover refused | Payment must be verified first. |
| Result correction refused | Undo verification first (section 6). |

## Go-live checklist

1. Import the real lots, with a **dry run first** (see [catalog import](deployment.md#import-the-event-catalog)). Imported lots are online-only.
2. Set each lot's mode (section 2, Bidding window) and check the catalog (section 2).
3. Take a backup.
4. Check that the organizers can sign in and see the organizer menu. Confirm at least two owners.
5. Set the window: opening, canteen close, online-only close (section 2).
6. Rehearse bidding in a separate demo environment, not against the production catalog.
7. Verify the schedule and open bidding.

## Rollback

If the app fails or the data is wrong, see [rollback](deployment.md#rollback).
1. Keep going on **paper sheets plus the canteen CSV** (section 5). The event does not stop.
2. Ask the host operator to restore the last good backup. Give its timestamp and describe what went wrong.
3. After a restore, check lot, bid and user counts in the organizer UI, and re-enter anything done after the backup from the paper records.

## Open decisions that affect operations

1. **Reopening a closed lot group**: there is no reopen for either scope (**Zamknij fanty na stołówkę** or **Zamknij wszystko**). Agree whether this is acceptable.
2. **Online-only lots after the final close**: results are recorded with **Zapisz zwycięzców online** (lots without bids by hand as unsold); settlement then runs as usual (section 7). Confirm who does this and by when.
3. **Absent unbeaten online winner**: does the bid still win?
4. **Paper ties and unreadable entries**: who adjudicates and how it is recorded.
5. **Floor bidder identification**: current rule is corporate email (or employee ID on paper); who may see it.
6. **Payment deadline and re-offer** if a winner does not pay.
7. **Retention period** from the corporate records policy.
8. **Identity (OIDC or email only)**: choose the providers and test sign-in on the devices and networks people will use.
