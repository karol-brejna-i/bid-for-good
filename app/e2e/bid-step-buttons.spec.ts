// Quick bid buttons on the lot page (Stage A): step buttons fill #bid-amount, the submit button still places the bid.
// Pricing is global and frozen after the first bid, so every test resets the server and sets its own increment/opening price.
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { resetServer, signInWithCode, BIDDER_A, BIDDER_B, ORGANIZER } from './helpers';

const LOT = '81';
const amountRe = (n: number) => new RegExp('(^|[^\\d])' + n + '\\s*(PLN|zł)');

async function api(page: Page, method: string, path: string, data?: unknown) {
  const csrf = (await (await page.request.get('/api/me')).json()).csrf;
  const r = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
  return { status: r.status(), body: await r.json().catch(() => null) };
}
let seq = 0;
const bidApi = (page: Page, amountPln: number) =>
  api(page, 'POST', '/api/lots/' + LOT + '/bids', { amountGrosz: amountPln * 100, idempotencyKey: 'sb-' + Date.now() + '-' + ++seq + '-' + Math.random().toString(36).slice(2) });

async function newPerson(browser: Browser, email: string, viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.goto('/');
  await signInWithCode(page, email);
  return { ctx, page };
}

/** Resets the server, sets pricing, publishes lot 81 (no per-lot opening override) and optionally puts a competing high bid on it. */
async function setup(browser: Browser, request: any, opts: { incrementPln: number; openingPln: number; highBidPln?: number; viewport?: { width: number; height: number } }) {
  await resetServer(request);
  const org = await newPerson(browser, ORGANIZER);
  const w = await api(org.page, 'PUT', '/api/admin/window', { incrementPln: opts.incrementPln, openingPricePln: opts.openingPln });
  expect(w.status, JSON.stringify(w.body)).toBe(200);
  const c = await api(org.page, 'POST', '/api/admin/lots', { number: LOT, category: 'item', title_pl: 'Szybkie kwoty testowy fant', title_en: 'Quick amounts test lot' });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
  const s = await api(org.page, 'POST', '/api/admin/lots/' + LOT + '/status', { status: 'confirmed', version: c.body.lot.version });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const rival = await newPerson(browser, BIDDER_B);
  if (opts.highBidPln) {
    const b = await bidApi(rival.page, opts.highBidPln);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
  }
  const me = await newPerson(browser, BIDDER_A, opts.viewport);
  await me.page.goto('/#lot/' + LOT);
  await expect(me.page.locator('#bid-amount')).toBeVisible();
  return { org, rival, me: me.page, ctxs: [org.ctx, rival.ctx, me.ctx] as BrowserContext[] };
}

const quick = (p: Page) => p.getByRole('group', { name: /Szybki wybór kwoty|Quick amount/ });
const buttons = (p: Page) => p.locator('[data-action="quick-amount"]');
const submitBtn = (p: Page) => p.locator('form[data-form="bid"] button[type="submit"]');
async function expectButtons(p: Page, expected: [string, number][]) {
  await expect(quick(p)).toBeVisible();
  await expect(buttons(p)).toHaveCount(expected.length);
  for (let i = 0; i < expected.length; i++) {
    await expect(buttons(p).nth(i)).toContainText(expected[i][0]);
    await expect(buttons(p).nth(i)).toContainText(amountRe(expected[i][1]));
  }
}
/** Resolves once the lot page has re-fetched the lot (soft refresh runs every 10 s). */
const nextLotFetch = (p: Page) => p.waitForResponse((r) => new RegExp('/api/lots/' + LOT + '(\\?.*)?$').test(r.url()) && r.request().method() === 'GET', { timeout: 20_000 });

test.describe('quick bid buttons on the lot page (Stage A)', () => {
  let ctxs: BrowserContext[] = [];
  test.afterEach(async () => { await Promise.all(ctxs.map((c) => c.close())); ctxs = []; });

  test('1. increment 10, high bid 60: +10/70, +20/80, +50/110; tapping +20 fills 80 and the bid is placed', async ({ browser, request }) => {
    const s = await setup(browser, request, { incrementPln: 10, openingPln: 50, highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await expectButtons(p, [['+10', 70], ['+20', 80], ['+50', 110]]);
    await expect(submitBtn(p)).toHaveText(/^\s*Złóż ofertę\s*$/);

    await buttons(p).nth(1).click();
    await expect(p.locator('#bid-amount')).toHaveValue('80');
    await expect(buttons(p).nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(buttons(p).nth(0)).not.toHaveAttribute('aria-pressed', 'true');
    await expect(buttons(p).nth(2)).not.toHaveAttribute('aria-pressed', 'true');
    await expect(submitBtn(p)).toHaveText(amountRe(80));
    await expect(submitBtn(p)).toContainText('Złóż ofertę:');

    // Pressing the same button again keeps the amount (not cumulative).
    await buttons(p).nth(1).click();
    await expect(p.locator('#bid-amount')).toHaveValue('80');

    await submitBtn(p).click();
    await expect(p.locator('#bid-flash')).toContainText('Oferta przyjęta');
    const lot = await api(s.org.page, 'GET', '/api/admin/lots/' + LOT);
    expect(lot.body.bids[0].amountGrosz).toBe(8000);
    expect(lot.body.bids.length).toBe(2);
    // After an accepted bid the buttons offer the next amounts.
    await expectButtons(p, [['+10', 90], ['+20', 100], ['+50', 130]]);
  });

  test('2. increment 5: +5/+10/+25', async ({ browser, request }) => {
    const s = await setup(browser, request, { incrementPln: 5, openingPln: 50, highBidPln: 60 });
    ctxs = s.ctxs;
    await expectButtons(s.me, [['+5', 65], ['+10', 70], ['+25', 85]]);
  });

  test('3. no bids, opening 50, increment 10: 50 (opening price), 60, 70', async ({ browser, request }) => {
    const s = await setup(browser, request, { incrementPln: 10, openingPln: 50 });
    ctxs = s.ctxs;
    const p = s.me;
    await expect(quick(p)).toBeVisible();
    await expect(buttons(p)).toHaveCount(3);
    await expect(buttons(p).nth(0)).toContainText(amountRe(50));
    await expect(buttons(p).nth(0)).toContainText(/Cena wywoławcza|Opening price/);
    await expect(buttons(p).nth(1)).toContainText(amountRe(60));
    await expect(buttons(p).nth(2)).toContainText(amountRe(70));
    await buttons(p).nth(0).click();
    await expect(p.locator('#bid-amount')).toHaveValue('50');
    await expect(submitBtn(p)).toHaveText(amountRe(50));
  });

  test('4. a filled amount survives a soft refresh while the input is not focused', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const s = await setup(browser, request, { incrementPln: 10, openingPln: 50, highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await buttons(p).nth(1).click();
    await expect(p.locator('#bid-amount')).toHaveValue('80');
    // The tap leaves focus on the button, not on the input. Wait for the 10 s refresh to re-fetch and re-render.
    await expect(p.locator('#bid-amount')).not.toBeFocused();
    await nextLotFetch(p);
    await p.waitForTimeout(500);
    await expect(p.locator('#bid-amount')).toHaveValue('80');
    await expect(buttons(p).nth(1)).toHaveAttribute('aria-pressed', 'true');
    await expect(submitBtn(p)).toHaveText(amountRe(80));
    await expect(p.locator('#bid-hint')).toHaveCount(0);
  });

  test('5. another bidder outbids the filled amount: hint, new amounts, stale submit gives bid_too_low', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const s = await setup(browser, request, { incrementPln: 10, openingPln: 50, highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await buttons(p).nth(1).click();
    await expect(p.locator('#bid-amount')).toHaveValue('80');
    await expect(p.locator('#bid-hint')).toHaveCount(0);

    const b = await bidApi(s.rival.page, 90);
    expect(b.status, JSON.stringify(b.body)).toBe(200);

    await nextLotFetch(p);
    await expect(p.locator('#bid-hint')).toBeVisible({ timeout: 5_000 });
    await expect(p.locator('#bid-hint')).toContainText('Ktoś podbił — minimalna oferta to');
    await expect(p.locator('#bid-hint')).toContainText(amountRe(100));
    // The input is not changed on the user's behalf; buttons are recomputed from the new high bid.
    await expect(p.locator('#bid-amount')).toHaveValue('80');
    await expectButtons(p, [['+10', 100], ['+20', 110], ['+50', 140]]);
    for (let i = 0; i < 3; i++) await expect(buttons(p).nth(i)).not.toHaveAttribute('aria-pressed', 'true');

    // The server stays the final word on the stale amount.
    await submitBtn(p).click();
    await expect(p.locator('#bid-flash')).toContainText('Oferta jest za niska');
    await expect(p.locator('#bid-flash')).toContainText(amountRe(100));
    const lot = await api(s.org.page, 'GET', '/api/admin/lots/' + LOT);
    expect(lot.body.bids.length).toBe(2);
  });

  test('6. buttons above auction.maxBidGrosz are not offered', async ({ browser, request }) => {
    const s = await setup(browser, request, { incrementPln: 10, openingPln: 50, highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    // Mock the lot response with a 105 PLN cap: 70 and 80 fit, 110 does not.
    await p.route(new RegExp('/api/lots/' + LOT + '(\\?.*)?$'), async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const json = await res.json();
      json.auction.maxBidGrosz = 10500;
      await route.fulfill({ response: res, json });
    });
    await p.reload();
    await expect(p.locator('#bid-amount')).toBeVisible();
    await expect(buttons(p)).toHaveCount(2);
    await expect(buttons(p).nth(0)).toContainText(amountRe(70));
    await expect(buttons(p).nth(1)).toContainText(amountRe(80));
    await expect(quick(p)).not.toContainText(amountRe(110));
  });

  test('7. buttons stay on a single row at 360 px width and are at least 44 px tall', async ({ browser, request }) => {
    const s = await setup(browser, request, { incrementPln: 10, openingPln: 50, highBidPln: 60, viewport: { width: 360, height: 740 } });
    ctxs = s.ctxs;
    const p = s.me;
    await expect(buttons(p)).toHaveCount(3);
    const boxes = [];
    for (let i = 0; i < 3; i++) boxes.push((await buttons(p).nth(i).boundingBox())!);
    for (const b of boxes) {
      expect(b).toBeTruthy();
      expect(Math.abs(b.y - boxes[0].y)).toBeLessThanOrEqual(1);
      expect(b.height).toBeGreaterThanOrEqual(44);
    }
    expect(boxes[0].x).toBeLessThan(boxes[1].x);
    expect(boxes[1].x).toBeLessThan(boxes[2].x);
    const w = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    expect(w[0]).toBeLessThanOrEqual(w[1]);
  });
});
