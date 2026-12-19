// One-button bid on catalog cards (Stage B): "Licytuj 70 PLN" -> inline "Potwierdź: 70 PLN" / "Anuluj".
// Pricing is global and frozen after the first bid, so every test resets the server and sets its own increment/opening price.
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { resetServer, signInWithCode, BIDDER_A, BIDDER_B, ORGANIZER } from './helpers';

const LOT = '81';
const LOT2 = '82';
const amountRe = (n: number) => new RegExp('(^|[^\\d])' + n + '\\s*(PLN|zł)');

async function api(page: Page, method: string, path: string, data?: unknown) {
  const csrf = (await (await page.request.get('/api/me')).json()).csrf;
  const r = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
  return { status: r.status(), body: await r.json().catch(() => null) };
}
let seq = 0;
const bidApi = (page: Page, amountPln: number, lot = LOT) =>
  api(page, 'POST', '/api/lots/' + lot + '/bids', { amountGrosz: amountPln * 100, idempotencyKey: 'cb-' + Date.now() + '-' + ++seq + '-' + Math.random().toString(36).slice(2) });

async function newPerson(browser: Browser, email: string, viewport = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.goto('/');
  await signInWithCode(page, email);
  return { ctx, page };
}

/** Resets the server, sets pricing, publishes the lots, puts a rival high bid on each (when given) and opens the catalog as bidder A. */
async function setup(browser: Browser, request: any, opts: { highBidPln?: number; lots?: string[]; viewport?: { width: number; height: number } } = {}) {
  const lots = opts.lots ?? [LOT];
  await resetServer(request);
  const org = await newPerson(browser, ORGANIZER);
  const w = await api(org.page, 'PUT', '/api/admin/window', { incrementPln: 10, openingPricePln: 50 });
  expect(w.status, JSON.stringify(w.body)).toBe(200);
  for (const n of lots) {
    const c = await api(org.page, 'POST', '/api/admin/lots', { number: n, category: 'item', title_pl: 'Karta testowa ' + n, title_en: 'Card test lot ' + n });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const s = await api(org.page, 'POST', '/api/admin/lots/' + n + '/status', { status: 'confirmed', version: c.body.lot.version });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
  }
  const rival = await newPerson(browser, BIDDER_B);
  if (opts.highBidPln) for (const n of lots) {
    const b = await bidApi(rival.page, opts.highBidPln, n);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
  }
  const me = await newPerson(browser, BIDDER_A, opts.viewport);
  await me.page.goto('/#catalog');
  await expect(card(me.page, lots[0])).toBeVisible();
  return { org, rival, me: me.page, ctxs: [org.ctx, rival.ctx, me.ctx] as BrowserContext[] };
}

const card = (p: Page, n: string) => p.locator('article.lot-card').filter({ hasText: '#' + n + ' ·' });
const cardBid = (p: Page, n = LOT) => card(p, n).locator('[data-action="card-bid"]');
const confirmBtn = (p: Page, n = LOT) => card(p, n).locator('[data-action="card-bid-confirm"]');
const cancelBtn = (p: Page, n = LOT) => card(p, n).locator('[data-action="card-bid-cancel"]');
const status = (p: Page, n = LOT) => p.locator('[data-testid="card-status-' + n + '"]');
const bidCount = async (s: { org: { page: Page } }, n = LOT) => (await api(s.org.page, 'GET', '/api/admin/lots/' + n)).body.bids.length as number;
/** Resolves on the next catalog (list) fetch; the catalog soft-refreshes every 15 s. */
const nextCatalogFetch = (p: Page) => p.waitForResponse((r) => /\/api\/lots(\?.*)?$/.test(r.url()) && r.request().method() === 'GET', { timeout: 25_000 });

async function expectIdle(p: Page, minPln: number, n = LOT) {
  await expect(cardBid(p, n)).toBeVisible();
  await expect(cardBid(p, n)).toContainText(amountRe(minPln));
  await expect(cardBid(p, n)).toContainText('Licytuj');
  await expect(confirmBtn(p, n)).toHaveCount(0);
  await expect(cancelBtn(p, n)).toHaveCount(0);
}

test.describe('one-button bid on catalog cards (Stage B)', () => {
  let ctxs: BrowserContext[] = [];
  test.afterEach(async () => { await Promise.all(ctxs.map((c) => c.close())); ctxs = []; });

  test('7. high bid 60, increment 10: "Licytuj 70 PLN", tap, confirm places a 70 PLN bid', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await expectIdle(p, 70);
    const idleBox = (await cardBid(p).boundingBox())!;

    await cardBid(p).click();
    await expect(cardBid(p)).toHaveCount(0);
    await expect(confirmBtn(p)).toBeVisible();
    await expect(confirmBtn(p)).toContainText('Potwierdź:');
    await expect(confirmBtn(p)).toContainText(amountRe(70));
    await expect(cancelBtn(p)).toHaveText(/Anuluj/);
    await expect(confirmBtn(p)).toBeFocused();
    await expect(status(p)).toHaveAttribute('role', 'status');
    // The confirm button must not sit where "Licytuj" was.
    const cb = (await confirmBtn(p).boundingBox())!;
    const overlap = !(cb.x + cb.width <= idleBox.x || idleBox.x + idleBox.width <= cb.x || cb.y + cb.height <= idleBox.y || idleBox.y + idleBox.height <= cb.y);
    const sameSpot = Math.abs(cb.x - idleBox.x) <= 2 && Math.abs(cb.y - idleBox.y) <= 2 && Math.abs(cb.width - idleBox.width) <= 2;
    expect(sameSpot && overlap).toBe(false);
    expect(await bidCount(s)).toBe(1);

    await confirmBtn(p).click();
    await expect(status(p)).toContainText('Oferta przyjęta');
    await expect(status(p)).toContainText(amountRe(70));
    await expect(card(p, LOT)).toContainText('Prowadzisz');
    await expect(cardBid(p)).toHaveCount(0);
    await expect(confirmBtn(p)).toHaveCount(0);
    const lot = await api(s.org.page, 'GET', '/api/admin/lots/' + LOT);
    expect(lot.body.bids.length).toBe(2);
    expect(lot.body.bids[0].amountGrosz).toBe(7000);
  });

  test('8a. Anuluj returns the card to "Licytuj 70" without a bid', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await cardBid(p).click();
    await expect(confirmBtn(p)).toBeVisible();
    await cancelBtn(p).click();
    await expectIdle(p, 70);
    expect(await bidCount(s)).toBe(1);
  });

  test('8b. Esc returns the card to "Licytuj 70" without a bid', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await cardBid(p).click();
    await expect(confirmBtn(p)).toBeVisible();
    await p.keyboard.press('Escape');
    await expectIdle(p, 70);
    expect(await bidCount(s)).toBe(1);
  });

  test('8c. the confirmation cancels itself after about 8 s without a bid', async ({ browser, request }) => {
    test.setTimeout(60_000);
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await cardBid(p).click();
    await expect(confirmBtn(p)).toBeVisible();
    await p.waitForTimeout(4_000);
    await expect(confirmBtn(p)).toBeVisible(); // still open well before the timeout
    await expect(confirmBtn(p)).toHaveCount(0, { timeout: 12_000 });
    await expectIdle(p, 70);
    expect(await bidCount(s)).toBe(1);
  });

  test('8d. opening a second card\'s confirmation cancels the first', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60, lots: [LOT, LOT2] });
    ctxs = s.ctxs;
    const p = s.me;
    await cardBid(p, LOT).click();
    await expect(confirmBtn(p, LOT)).toBeVisible();
    await cardBid(p, LOT2).click();
    await expect(confirmBtn(p, LOT2)).toBeVisible();
    await expect(confirmBtn(p, LOT)).toHaveCount(0);
    await expectIdle(p, 70, LOT);
    await expect(p.locator('[data-action="card-bid-confirm"]')).toHaveCount(1);
    expect(await bidCount(s, LOT)).toBe(1);
    expect(await bidCount(s, LOT2)).toBe(1);
  });

  test('9a. another bid while the confirmation is open: next refresh resets the card with "Cena się zmieniła"', async ({ browser, request }) => {
    test.setTimeout(90_000);
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    // The confirmation lasts ~8 s and the refresh runs every 15 s: open it late in the cycle so a refresh lands while it is open.
    const fetched = nextCatalogFetch(p);
    await p.reload();
    await fetched;
    await expectIdle(p, 70);
    await p.waitForTimeout(7_500);
    await cardBid(p).click();
    await expect(confirmBtn(p)).toBeVisible();
    const b = await bidApi(s.rival.page, 70);
    expect(b.status, JSON.stringify(b.body)).toBe(200);

    await nextCatalogFetch(p);
    await expectIdle(p, 80);
    await expect(card(p, LOT)).toContainText('Cena się zmieniła');
    expect(await bidCount(s)).toBe(2);
  });

  test('9b. stale confirm racing the refresh shows the bid_too_low text on the card and a new "Licytuj 80"', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    await cardBid(p).click();
    await expect(confirmBtn(p)).toBeVisible();
    const b = await bidApi(s.rival.page, 70);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    await confirmBtn(p).click(); // before the next refresh, with the stale 70 PLN amount
    await expect(status(p)).toContainText('Oferta jest za niska');
    await expect(status(p)).toContainText(amountRe(80));
    await expect(status(p)).toContainText('Ktoś mógł właśnie podbić cenę.');
    await expectIdle(p, 80);
    expect(await bidCount(s)).toBe(2);
  });

  test('10. network failure on confirm: "Nie wiemy…" + lot link; "Sprawdź i ponów" completes the same bid once with the same key', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60 });
    ctxs = s.ctxs;
    const p = s.me;
    const keys: string[] = [];
    p.on('request', (r) => { if (r.method() === 'POST' && /\/api\/lots\/[^/]+\/bids$/.test(r.url())) keys.push(r.postDataJSON().idempotencyKey); });
    await p.route('**/api/lots/*/bids', (route) => route.request().method() === 'POST' ? route.abort('failed') : route.continue());

    await cardBid(p).click();
    await confirmBtn(p).click();
    await expect(status(p)).toContainText('Nie wiemy, czy oferta dotarła.');
    const lotLink = status(p).locator('a[href="#lot/' + LOT + '"]');
    await expect(lotLink).toBeVisible();
    expect(keys.length).toBe(1);
    expect(keys[0]).toBeTruthy();

    await p.unroute('**/api/lots/*/bids');
    await lotLink.click();
    await expect(p).toHaveURL(new RegExp('#lot/' + LOT + '$'));
    const retry = p.getByRole('button', { name: /Sprawdź i ponów/ });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(p.locator('#bid-flash')).toContainText('Oferta przyjęta');

    expect(keys.length).toBe(2);
    expect(keys[1]).toBe(keys[0]);
    const lot = await api(s.org.page, 'GET', '/api/admin/lots/' + LOT);
    expect(lot.body.bids.length).toBe(2);
    expect(lot.body.bids.filter((x: any) => x.amountGrosz === 7000).length).toBe(1);
  });

  test.describe('11. no card-bid button', () => {
    test('closed lot', async ({ browser, request }) => {
      const s = await setup(browser, request, { highBidPln: 60 });
      ctxs = s.ctxs;
      const c = await api(s.org.page, 'POST', '/api/admin/window/close', { confirm: 'CLOSE' });
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      await s.me.reload();
      await expect(card(s.me, LOT)).toBeVisible();
      await expect(cardBid(s.me)).toHaveCount(0);
      await expect(s.me.locator('[data-action="card-bid"]')).toHaveCount(0);
    });

    test('paused auction', async ({ browser, request }) => {
      const s = await setup(browser, request, { highBidPln: 60 });
      ctxs = s.ctxs;
      const c = await api(s.org.page, 'POST', '/api/admin/window/pause', {});
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      await s.me.reload();
      await expect(card(s.me, LOT)).toBeVisible();
      await expect(cardBid(s.me)).toHaveCount(0);
    });

    test('not-yet-open auction', async ({ browser, request }) => {
      const s = await setup(browser, request); // no bids, so the window times can still move
      ctxs = s.ctxs;
      const now = Date.now();
      const iso = (ms: number) => new Date(now + ms).toISOString();
      const c = await api(s.org.page, 'PUT', '/api/admin/window', { opensAt: iso(3_600_000), canteenClosesAt: iso(7_200_000), closesAt: iso(10_800_000) });
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      await s.me.reload();
      await expect(card(s.me, LOT)).toBeVisible();
      await expect(cardBid(s.me)).toHaveCount(0);
    });

    test('lot where the user already leads', async ({ browser, request }) => {
      const s = await setup(browser, request, { highBidPln: 60 });
      ctxs = s.ctxs;
      await expect(cardBid(s.me)).toBeVisible();
      const b = await bidApi(s.me, 70);
      expect(b.status, JSON.stringify(b.body)).toBe(200);
      await s.me.reload();
      await expect(card(s.me, LOT)).toContainText('Prowadzisz');
      await expect(cardBid(s.me)).toHaveCount(0);
    });
  });

  test('12. at 360 px confirm and cancel share a row, are at least 44 px tall, and nothing overflows horizontally', async ({ browser, request }) => {
    const s = await setup(browser, request, { highBidPln: 60, viewport: { width: 360, height: 740 } });
    ctxs = s.ctxs;
    const p = s.me;
    const idle = (await cardBid(p).boundingBox())!;
    expect(idle.height).toBeGreaterThanOrEqual(44);
    await cardBid(p).click();
    await expect(confirmBtn(p)).toBeVisible();
    await expect(cancelBtn(p)).toBeVisible();
    const a = (await confirmBtn(p).boundingBox())!;
    const b = (await cancelBtn(p).boundingBox())!;
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
    expect(a.height).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(a.x + a.width).toBeLessThanOrEqual(360);
    expect(b.x + b.width).toBeLessThanOrEqual(360);
    const w = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    expect(w[0]).toBeLessThanOrEqual(w[1]);
  });
});
