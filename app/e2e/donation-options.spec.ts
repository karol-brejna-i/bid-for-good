// My wins: Benevity first, the direct transfer fallback second. The e2e server runs with a synthetic
// test account (playwright.config.ts), never the beneficiary's. The QR is decoded from the rendered image.
import { test, expect, type Page } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import jsQR from 'jsqr';
import { resetServer, signInWithCode, BIDDER_A, ORGANIZER } from './helpers';

const ACCOUNT = '91999999990000000000001234';
const DB = 'data/e2e-' + (process.env.E2E_PORT ?? 8140) + '/auction.db';

test.beforeAll(async ({ request }) => resetServer(request));
// Specs that run later (m2-*) expect the fresh server with bidding open; this one closes the window.
test.afterAll(async ({ request }) => resetServer(request));

/** Rasterizes the rendered QR image in the page (the CSP forbids injecting a decoder) and decodes it with jsQR here. */
async function decodeQr(page: Page, selector: string) {
  const size = 400;
  const pixels = await page.locator(selector).evaluate(async (img: HTMLImageElement, size: number) => {
    await img.decode();
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
    g.imageSmoothingEnabled = false;
    g.drawImage(img, 0, 0, size, size);
    return Array.from(g.getImageData(0, 0, size, size).data);
  }, size);
  return jsQR(Uint8ClampedArray.from(pixels), size, size)?.data ?? null;
}

test('pending winner: Benevity first, transfer fallback with matching QR; verified award stops prompting', async ({ browser }) => {
  const errors: string[] = [];
  const ctxO = await browser.newContext();
  const org = await ctxO.newPage();
  await org.goto('/');
  await signInWithCode(org, ORGANIZER);
  const h = { 'x-csrf-token': (await (await org.request.get('/api/me')).json()).csrf };
  expect((await org.request.post('/api/admin/window/close', { headers: h, data: { confirm: 'CLOSE' } })).ok()).toBeTruthy();
  for (const [n, pln] of [['02', 120], ['03', 150], ['04', 90]] as const) {
    const r = await org.request.put('/api/admin/results/' + n, { headers: h, data: { outcome: 'sold', winnerEmail: BIDDER_A, pledgePln: pln, source: 'stage' } });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  // Pledges are entered in whole złoty; a non-whole amount is set directly as a fixture.
  const db = new DatabaseSync(DB);
  db.prepare("UPDATE results SET pledge_grosz = 12345 WHERE lot_id = (SELECT id FROM lots WHERE number = '03')").run();
  db.close();
  expect((await org.request.post('/api/admin/settlements/04/verify', { headers: h, data: { evidence: 'Benevity TEST-0004' } })).ok()).toBeTruthy();

  const ctxA = await browser.newContext({ viewport: { width: 360, height: 740 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const a = await ctxA.newPage();
  a.on('pageerror', (e) => errors.push(e.message));
  await a.goto('/');
  await signInWithCode(a, BIDDER_A);
  await a.goto('/#wins');
  await expect(a.getByRole('heading', { name: 'Moje wygrane' })).toBeVisible();

  const cases = [
    { n: '02', amountText: '120,00 PLN', field: '012000' },
    { n: '03', amountText: '123,45 PLN', field: '012345' },
  ];
  for (const c of cases) {
    const card = a.locator('article', { has: a.locator('#win-' + c.n) });
    const title = 'Aukcja demo, nr ' + c.n;
    // Benevity comes first, as the primary action, with the match explanation.
    const benevity = card.getByRole('link', { name: /Wpłać przez Benevity/ });
    await expect(benevity).toHaveClass(/primary/);
    await expect(benevity).toHaveAttribute('href', 'https://example.org/donate');
    await expect(card.getByText(/Zachowaj potwierdzenie darowizny/)).toBeVisible();
    const transfer = card.getByTestId('transfer-' + c.n);
    expect(await card.evaluate((el, n) => {
      const b = el.querySelector('a.btn.primary'); const tr = el.querySelector('[data-testid="transfer-' + n + '"]');
      return !!b && !!tr && !!(b.compareDocumentPosition(tr) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, c.n)).toBe(true);
    // The fallback is collapsed until opened.
    await expect(transfer.locator('[data-transfer="account"]')).toBeHidden();
    await transfer.locator('summary').click();
    await expect(transfer.locator('[data-transfer="recipient"]')).toHaveText('Fundusz Demo');
    await expect(transfer.locator('[data-transfer="account"]')).toHaveText('91 9999 9999 0000 0000 0000 1234');
    await expect(transfer.locator('[data-transfer="amount"]')).toHaveText(c.amountText);
    await expect(transfer.locator('[data-transfer="title"]')).toHaveText(title);
    await expect(transfer.getByText('Zeskanuj w aplikacji banku')).toBeVisible();

    // The decoded QR matches the text fields.
    const decoded = await decodeQr(a, '[data-testid="transfer-' + c.n + '"] .transfer-qr img');
    expect(decoded).toBe('|PL|' + ACCOUNT + '|' + c.field + '|Fundusz Demo|' + title + '|||');

    // Copy buttons put the exact values on the clipboard.
    await transfer.getByRole('button', { name: 'Kopiuj: Numer konta' }).click();
    expect(await a.evaluate(() => navigator.clipboard.readText())).toBe(ACCOUNT);
    await expect(transfer.getByRole('status')).toHaveText('Skopiowano.');
    await transfer.getByRole('button', { name: 'Kopiuj: Tytuł przelewu' }).click();
    expect(await a.evaluate(() => navigator.clipboard.readText())).toBe(title);
  }

  // The verified award shows no payment prompt at all.
  const paid = a.locator('article', { has: a.locator('#win-04') });
  await expect(paid.getByText('Wpłata potwierdzona')).toBeVisible();
  await expect(paid.locator('a[href*="benevity" i], [data-testid^="transfer-"], .qr')).toHaveCount(0);

  const w = await a.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(w[0]).toBeLessThanOrEqual(w[1]);

  // English: same Polish title, English labels.
  await a.locator('.language button[data-value=en]').click();
  const en = a.locator('article', { has: a.locator('#win-02') });
  await expect(en.getByRole('link', { name: /Donate through Benevity/ })).toBeVisible();
  await expect(en.getByText(/Keep your donation confirmation/)).toBeVisible();
  await en.getByTestId('transfer-02').locator('summary').click();
  await expect(en.getByText('Scan in your banking app')).toBeVisible();
  await expect(en.locator('[data-transfer="title"]')).toHaveText('Aukcja demo, nr 02');

  // Rules point winners to My wins instead of an account placeholder.
  await a.goto('/#rules');
  await expect(a.getByText(/account details/)).toHaveCount(0);
  await expect(a.locator('ol a[href="#wins"]')).toHaveText('My wins');
  await a.locator('.language button[data-value=pl]').click();
  await expect(a.locator('ol a[href="#wins"]')).toHaveText('Moje wygrane');
  await expect(a.getByText(/szczegóły konta/)).toHaveCount(0);
  expect(errors).toEqual([]);
});
