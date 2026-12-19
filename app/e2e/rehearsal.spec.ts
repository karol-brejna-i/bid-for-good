// One end-to-end rehearsal of the event, as organizers would run it the day before.
// npm run rehearsal   (fresh synthetic data; about 30 s)
//
// Online pre-bidding (two employees) → stage lineup → close → lineup change after close (amounts kept)
// → projector → A4 sheet with QR → offline exports → stage result with a non-winning bidder
// → paper result reconciled against the snapshot → winner instructions → verify → handover
// → totals and the participant CSV → English UI, keyboard-only bid, phone layout.
import { test, expect, type Page, type Browser } from '@playwright/test';
import { resetServer, signInWithCode, BIDDER_A, BIDDER_B, ORGANIZER, person } from './helpers.ts';

async function newPerson(browser: Browser, email: string, startAt = '/', viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(startAt);
  await signInWithCode(page, email);
  return { page, errors };
}
async function apiCall(page: Page, method: string, path: string, data?: unknown) {
  const csrf = (await (await page.request.get('/api/me')).json()).csrf;
  const r = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
  return { status: r.status(), body: await r.json().catch(() => null), r };
}
const parseCsv = (text: string) => text.replace(/^\u{feff}/u, '').trim().split('\r\n').map((l) => l.split(','));

test.describe.serial('event rehearsal', () => {
  let org: Page, alice: Page, marek: Page;
  const errors: string[][] = [];

  test.beforeAll(async ({ request, browser }) => {
    await resetServer(request);
    const o = await newPerson(browser, ORGANIZER);
    const a = await newPerson(browser, BIDDER_A, '/l/02');
    const m = await newPerson(browser, BIDDER_B, '/l/05');
    org = o.page; alice = a.page; marek = m.page;
    errors.push(o.errors, a.errors, m.errors);
  });

  test('1. online pre-bidding on a stage lot (02) and a paper lot (05)', async () => {
    // Alice came from the QR of lot 02 and is back on it after sign-in.
    await expect(alice.getByRole('heading', { level: 1 })).toHaveText(/Lekcja kaligrafii/);
    for (const [page, lot, amount] of [[alice, '02', '60'], [marek, '02', '80'], [marek, '05', '50'], [alice, '05', '70']] as const) {
      await page.goto('/#lot/' + lot);
      await page.getByLabel('Twoja oferta').fill(amount);
      await page.getByRole('button', { name: 'Złóż ofertę' }).click();
      await expect(page.locator('#bid-flash')).toContainText('Oferta przyjęta');
    }
    await alice.goto('/#lot/02');
    await expect(alice.getByText('Przebita')).toBeVisible();
  });

  test('2. lineup before the close, then close, then a lineup change keeps the amounts', async () => {
    expect((await apiCall(org, 'PUT', '/api/admin/lineup', { stage: ['02', '03'] })).status).toBe(200);
    await org.goto('/#admin/bidding');
    await org.getByRole('button', { name: 'Zamknij teraz…' }).click();
    await org.getByTestId('close-scope-all').click();
    await expect(org.getByText('Zamknięta ręcznie')).toBeVisible();
    const before = (await apiCall(org, 'GET', '/api/admin/handoff')).body.lots.map((l: any) => [l.number, l.handoff.amountGrosz]);
    expect(Object.fromEntries(before)['02']).toBe(8000);
    expect(Object.fromEntries(before)['05']).toBe(7000);
    expect((await apiCall(org, 'PUT', '/api/admin/lineup', { stage: ['03', '02'] })).status).toBe(200);
    const after = (await apiCall(org, 'GET', '/api/admin/handoff')).body.lots.map((l: any) => [l.number, l.handoff.amountGrosz]);
    expect(Object.fromEntries(after)).toEqual(Object.fromEntries(before));
    // Participants see the same start amount and no bid form.
    await alice.goto('/#lot/05');
    await expect(alice.getByText(/przechodzi do licytacji w stołówce od kwoty 70/)).toBeVisible();
    await expect(alice.getByLabel('Twoja oferta')).toHaveCount(0);
  });

  test('3. projector shows the stage lot; A4 sheet for the paper lot has a QR that resolves to the lot', async () => {
    const projector = await org.context().newPage();
    await projector.goto('/#projector');
    await org.goto('/#admin/show');
    await org.getByRole('row', { name: /#02/ }).getByRole('button', { name: /Pokaż na ekranie/ }).click();
    await expect(projector.getByText('Lekcja kaligrafii')).toBeVisible({ timeout: 2500 });
    await expect(projector.getByText(/80\s*zł/).first()).toBeVisible();
    await projector.close();

    const sheet = await org.context().newPage();
    await sheet.goto('/#print/lot/05');
    const qr = sheet.locator('img[src="/qr/lot/05.svg"]');
    await expect(qr).toBeVisible();
    await expect(sheet.getByText(/\/l\/05$/)).toBeVisible();
    await expect(sheet.getByText(/70\s*zł/).first()).toBeVisible();
    const svg = await sheet.request.get('/qr/lot/05.svg');
    expect(svg.headers()['content-type']).toContain('image/svg+xml');
    const redirect = await sheet.request.get('/l/05', { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    expect(redirect.headers()['location']).toBe('/#lot/05');
    await sheet.emulateMedia({ media: 'print' });
    await expect(sheet.locator('.print-toolbar')).toBeHidden();
    await sheet.close();
  });

  test('4. offline handoff: CSV and snapshot carry the same amounts as the app', async () => {
    const csv = await (await org.request.get('/api/admin/exports/handoff.csv')).text();
    const rows = parseCsv(csv);
    const header = rows.findIndex((r) => r[0] === 'Nr');
    const amounts = Object.fromEntries(rows.slice(header + 1).map((r) => [r[0], r[3]]));
    expect(amounts['02']).toBe('80.00');
    expect(amounts['05']).toBe('70.00');
    const snap = await (await org.request.get('/api/admin/exports/snapshot.json')).json();
    const s = Object.fromEntries(snap.lots.map((l: any) => [l.number, l.handoffGrosz]));
    expect(s['02']).toBe(8000);
    expect(s['05']).toBe(7000);
  });

  test('5. stage result with a non-winning bidder (UI) and a reconciled paper result', async () => {
    await org.goto('/#admin/result/02');
    await org.getByLabel(/E-mail służbowy zwycięzcy/).fill(person('B03'));
    await org.getByLabel(/Deklarowana kwota/).fill('150');
    await org.getByRole('button', { name: /Dodaj licytującego/ }).click();
    await org.getByLabel(/E-mail licytującego/).fill(BIDDER_B);
    await org.getByRole('button', { name: /Zapisz wynik/ }).click();
    await expect(org.getByRole('row', { name: /#02/ })).toContainText('Sprzedano');

    // Paper station lost Wi-Fi and started from an old printout (60 zł) instead of 70 zł.
    const noNote = await apiCall(org, 'PUT', '/api/admin/results/05', { outcome: 'sold', winnerEmail: BIDDER_A, pledgePln: 90, source: 'paper', startPlnUsed: 60, participants: [{ email: person('B04') }] });
    expect(noNote.body.error).toBe('reconciliation_note_required');
    const ok = await apiCall(org, 'PUT', '/api/admin/results/05', { outcome: 'sold', winnerEmail: BIDDER_A, pledgePln: 90, source: 'paper', startPlnUsed: 60, reconciliationNote: 'Arkusz z wydruku sprzed zamknięcia; kwota końcowa powyżej 70 zł, wynik ważny.', participants: [{ email: person('B04') }] });
    expect(ok.status).toBe(200);
    // A retried submission does not duplicate anything.
    const retry = await apiCall(org, 'PUT', '/api/admin/results/05', { outcome: 'sold', winnerEmail: BIDDER_A, pledgePln: 90, source: 'paper', startPlnUsed: 60, reconciliationNote: 'Arkusz z wydruku sprzed zamknięcia; kwota końcowa powyżej 70 zł, wynik ważny.', participants: [{ email: person('B04') }] });
    expect(retry.body.lot.result.version).toBe(1);
    expect(retry.body.lot.participants).toHaveLength(2);
    expect((await apiCall(org, 'PUT', '/api/admin/results/04', { outcome: 'unsold' })).status).toBe(200);
  });

  test('6. the winner sees the pledge and Benevity; handover needs verification', async () => {
    await alice.goto('/#wins');
    const card = alice.locator('article').filter({ hasText: '#05' });
    await expect(card).toContainText('90');
    // The primary Benevity button (the QR is a second link to the same profile).
    await expect(card.getByRole('link', { name: /Wpłać przez Benevity/ })).toHaveAttribute('href', 'https://example.org/donate');
    await expect(card.getByText(/Oczekuje na weryfikację organizatora/)).toBeVisible();

    const early = await apiCall(org, 'POST', '/api/admin/settlements/05/handover', { kind: 'physical' });
    expect(early.body.error).toBe('payment_not_verified');
    await org.goto('/#admin/settlement');
    const settle = org.getByTestId('settle-05');
    await settle.getByLabel(/Potwierdzenie lub numer/).fill('Benevity TEST-REH-05');
    await settle.getByRole('button', { name: /Potwierdź wpłatę/ }).click();
    const settle2 = org.getByTestId('settle-05');
    await settle2.getByLabel(/^Rodzaj/).selectOption('physical');
    await settle2.getByRole('button', { name: /Zapisz wydanie/ }).click();
    await expect(org.getByTestId('settle-05')).toContainText(/Przekazano/);
    await alice.reload();
    await expect(alice.locator('article').filter({ hasText: '#05' }).getByText(/Przekazano/).first()).toBeVisible();
  });

  test('7. totals and the participant CSV (one row per person, all roles, Polish characters)', async () => {
    const sum = (await apiCall(org, 'GET', '/api/admin/reports/summary')).body.totals;
    expect(sum).toMatchObject({ soldLots: 2, unsoldLots: 1, pledgedGrosz: 24000, verifiedGrosz: 9000, pendingSettlements: 1, handedOver: 1 });
    const r = await org.request.get('/api/admin/exports/people.csv');
    const buf = await r.body();
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.toString('utf8');
    const lines = text.split('\r\n');
    const marekRows = lines.filter((l) => l.includes(BIDDER_B));
    expect(marekRows).toHaveLength(1);
    expect(marekRows[0]).toContain('Marek Przykładowy');
    expect(marekRows[0]).toMatch(/Licytujący online; Licytujący na miejscu/);
    expect(lines.filter((l) => l.includes(BIDDER_A))[0]).toMatch(/Zwycięzca/);
    expect(text).toContain('Paweł Wzorcowy');
  });

  test('8. English UI, keyboard-only bidding, phone layout', async ({ browser, request }) => {
    // English labels on the organizer and participant views.
    await org.goto('/#admin/reports');
    await org.getByRole('button', { name: 'English' }).click();
    await expect(org.getByRole('heading', { name: 'Reports' })).toBeVisible();
    await org.getByRole('button', { name: 'Polski' }).click();
    // Keyboard-only bid and phone layout need an open window: start a fresh rehearsal round.
    await resetServer(request);
    const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
    const p = await phone.newPage();
    await p.goto('/l/06');
    await signInWithCode(p, BIDDER_A);
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Etui na okulary');
    expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await p.getByLabel('Twoja oferta').focus();
    await p.keyboard.type('55');
    await p.keyboard.press('Enter');
    await expect(p.locator('#bid-flash')).toContainText('Oferta przyjęta');
    await p.getByRole('button', { name: 'English' }).click();
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Glasses case');
    await expect(p.getByText('Your latest bid')).toBeVisible();
    await phone.close();
  });

  test.afterAll(() => {
    expect(errors.flat()).toEqual([]);
  });
});
