# Local quick start

**Last updated:** 2026-12-19 16:04

How to run the auction app on your machine, sign in with the test accounts, and try the main scenarios. All data is synthetic and no real email is sent.

## 1. Start the app

You need Node.js 24 or later. Run `npm start` after resetting, or use tmux for separate server and mail-log sessions:

```sh
cd app
npm ci                      # first time only
npm run reset               # fresh database: 17 confirmed sample lots, test accounts, bidding open for 3 hours
bash scripts/tmux.sh start  # tmux sessions: bid-app (server) and bid-app-mail (mail log)
```

- Check it is running: `bash scripts/tmux.sh status`
- Watch the server log: `tmux attach -t bid-app` (detach with `Ctrl-b d`)
- Stop it: `bash scripts/tmux.sh stop`

### Bidding closes by itself after 3 hours

After a reset, online bidding is open for 3 hours and then closes on its own. A closed auction can't be reopened in the UI, because closing freezes the canteen handoff list. Restarting the server doesn't help either, since the state is stored in the database (`app/data/`). To open bidding again, reset the data with one of these commands:

| Command                                                                             | What it clears                                                                                           | What it keeps                                                |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `bash scripts/tmux.sh stop && npm run reset:activity && bash scripts/tmux.sh start` | Bids, the canteen list, results, payments, sessions, sign-in codes, the audit log and the bidding window | Lots and their images, including your edits, users and roles |
| `bash scripts/tmux.sh stop && npm run reset && bash scripts/tmux.sh start`          | Everything                                                                                               | Nothing. It reloads the sample lots and test accounts        |

Both commands open bidding for another 3 hours, starting now. Afterwards, sign in again with a new code.

## 2. Sign in

Locally the app sends no real email. Each sign-in message goes to a **test outbox** that you open in the browser.

1. Open <http://127.0.0.1:8130> and click a lot or **Zaloguj się**. The **Służbowy e-mail** screen opens.
2. Enter a test address, for example `auction-test-b01@example.com`, then click **Wyślij link i kod**.
3. Open the outbox at <http://127.0.0.1:8130/dev/outbox>, or click **Skrzynka testowa ↗** in the dark bar at the top of the app.
4. The newest message has the 6-digit code in its subject and a sign-in link in its body. Use either one:
   - type the code under **Albo wpisz 6-cyfrowy kod z wiadomości** and click **Zaloguj kodem**, or
   - open the link and click **Potwierdzam, to ja**. If you open it in another browser, the first tab signs in by itself within a few seconds.

A code is valid for 30 minutes and works once. If it fails, request a new one.

The same messages appear in `tmux attach -t bid-app-mail` and in `app/data/mail/outbox.log`.

### Test accounts

| Account                                                     | Role                                          |
| ----------------------------------------------------------- | --------------------------------------------- |
| `auction-test-b01@example.com` … `auction-test-b04@example.com` | Bidders                                       |
| `auction-test-o01@example.com`, `auction-test-o02@example.com`  | Organizers. They get the **Organizator** link |

Any other `@example.com` address also works and creates a new bidder with the default local config. Addresses from other domains are rejected.

## 3. Try the basic scenarios

### Bid on a lot (participant)

1. Sign in as `auction-test-b01@example.com` and open lot #02: <http://127.0.0.1:8130/l/02>.
2. Enter an amount at or above the minimum shown, then click **Złóż ofertę**. You should see **Oferta przyjęta**.
3. In a private window, sign in as `auction-test-b02@example.com` and bid higher on the same lot.
4. Back in the first window, after a refresh your bid shows as **Przebita** (outbid).

**Zasady** has the bidding rules and **Cel aukcji** has the charity details. The **PL** and **EN** buttons at the top switch the language.

### Run the event (organizer)

Sign in as `auction-test-o01@example.com` and click **Organizator**. The sections are:

| Section                 | What to try                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Licytacja online**    | **Wstrzymaj (odwracalne)** pauses bidding and **Wznów** resumes it. **Zamknij teraz…** closes online bidding for good and freezes the canteen handoff list |
| **Katalog i darczyńcy** | Edit a lot, or confirm the draft lot #13                                                                                                                   |
| **Scena – kolejność**   | Reorder the stage lots and choose the one **Na scenie**                                                                                                    |
| **Projektor i druk**    | Open the stage display (<http://127.0.0.1:8130/#projector>) and the A4 bidding sheets (<http://127.0.0.1:8130/#print>)                                     |
| **Wyniki**              | **Wpisz wynik** records the winner and final amount after the live bidding                                                                                 |
| **Wpłaty i odbiór**     | **Potwierdź wpłatę**, then **Zapisz wydanie** for pickup                                                                                                   |
| **Raporty**             | Download the results and settlement CSV files                                                                                                              |

Once a result is recorded, the winning bidder sees it under **Moje wygrane**.

**Zamknij teraz…** cannot be undone. To get an open auction back, use `npm run reset:activity` (see step 1).

## 4. Run the automated checks (optional)

```sh
npm test            # API tests
npm run rehearsal   # the full event rehearsal in a headless browser
```

The first browser test run needs `npx playwright install chromium`.
