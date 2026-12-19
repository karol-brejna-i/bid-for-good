import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { ORGANIZER, resetServer, signInWithCode } from './helpers';

test.beforeAll(async ({ request }) => resetServer(request));

test.describe.serial('M3 stage, print, run of show', () => {
  let ctx: BrowserContext, org: Page, stage: Page;
  const errors: string[] = [];
  let csrf = '';
  const api = (method: 'post' | 'put', path: string, data: unknown) =>
    org.request[method](path, { data, headers: { 'x-csrf-token': csrf } });

  test.beforeAll(async ({ browser, baseURL }) => {
    ctx = await browser.newContext({ baseURL: baseURL! });
    org = await ctx.newPage();
    org.on('pageerror', (e) => errors.push('org: ' + e.message));
    await org.goto('/');
    await signInWithCode(org, ORGANIZER);
    csrf = (await (await org.request.get('/api/me')).json()).csrf;
  });
  test.afterAll(async () => { await ctx.close(); });

  test('organizer picks lot 03, then 05; projector follows within 2 s and shows no donor data', async () => {
    stage = await ctx.newPage();
    stage.on('pageerror', (e) => errors.push('stage: ' + e.message));
    stage.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED/.test(m.text())) errors.push('stage console: ' + m.text()); });
    await stage.setViewportSize({ width: 1920, height: 1080 });
    await stage.goto('/#projector');
    await expect(stage.locator('.stage')).toBeVisible();
    await expect(stage.locator('.site-head')).toHaveCount(0);

    await org.goto('/#admin/show');
    await expect(org.getByRole('heading', { name: 'Projektor i druk' })).toBeVisible();
    await expect(org.getByRole('link', { name: 'Otwórz projektor' })).toHaveAttribute('target', '_blank');
    await org.getByRole('row', { name: /#03/ }).getByRole('button', { name: /Pokaż na ekranie/ }).click();
    await expect(org.getByRole('row', { name: /#03/ }).getByText('Na ekranie')).toBeVisible();
    await expect(stage.locator('.stage .lot-number')).toContainText('#03', { timeout: 2500 });

    await org.getByRole('row', { name: /#05/ }).getByRole('button', { name: /Pokaż na ekranie/ }).click();
    await expect(stage.locator('.stage .lot-number')).toContainText('#05', { timeout: 2500 });
    await expect(stage.locator('.stage .big-amount')).toContainText('zł');
    await expect(stage.locator('.stage-footer img.qr')).toHaveAttribute('src', '/qr/charity.svg');
    const body = (await stage.locator('body').innerText()).toLowerCase();
    expect(body).not.toContain('@');
    const adm = await (await org.request.get('/api/admin/lots/05')).json();
    for (const v of [adm.lot.donor_name, adm.lot.donor_email]) if (v) expect(body).not.toContain(String(v).toLowerCase());

    for (const [w, h] of [[1920, 1080], [1280, 720]]) {
      await stage.setViewportSize({ width: w, height: h });
      const fit = await stage.evaluate(() => ({ sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth }));
      expect(fit.sh, w + 'x' + h + ' vertical').toBeLessThanOrEqual(fit.ih);
      expect(fit.sw, w + 'x' + h + ' horizontal').toBeLessThanOrEqual(fit.iw);
    }
    await stage.screenshot({ path: 'test-results/stage-1280.png' });

    await stage.goto('/?lang=en#projector');
    await expect(stage.getByText('Opening price').first()).toBeVisible();
    // clearing the screen shows the welcome state
    await api('post', '/api/admin/projector', { number: null });
    await expect(stage.locator('.stage .lot-number')).toHaveCount(0, { timeout: 2500 });
  });

  test('projector shows an offline indicator when polls fail', async () => {
    await stage.goto('/#projector');
    await expect(stage.locator('.stage')).toBeVisible();
    await stage.route('**/api/projector', (r) => r.abort());
    await expect(stage.locator('#stage-offline')).toBeVisible({ timeout: 3000 });
    await expect(stage.locator('#stage-offline')).toContainText(/offline/);
    await stage.unroute('**/api/projector');
    await expect(stage.locator('#stage-offline')).toBeHidden({ timeout: 3000 });
  });

  test('A4 sheet for lot 02: QR, URL, 14 rows, toolbar hidden in print', async () => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push('print: ' + e.message));
    await p.goto('/#print/lot/02');
    const sheet = p.locator('.print-sheet');
    await expect(sheet).toHaveCount(1);
    await expect(sheet.locator('img.qr')).toHaveAttribute('src', '/qr/lot/02.svg');
    const url = (await sheet.locator('.lot-url').innerText()).trim();
    expect(url).toMatch(/\/l\/02$/);
    await expect(sheet.locator('tbody tr')).toHaveCount(14);
    await expect(sheet).toContainText('Dobrowolna aukcja charytatywna. Wygrywa najwyższa oferta.');
    await expect(p.locator('.print-toolbar')).toBeVisible();
    await p.emulateMedia({ media: 'print' });
    await expect(p.locator('.print-toolbar')).toBeHidden();
    await p.emulateMedia({ media: 'screen' });

    const qr = await ctx.request.get('/qr/lot/02.svg');
    expect(qr.headers()['content-type']).toContain('image/svg+xml');
    const hop = await ctx.request.get(url.replace(/^https?:\/\/[^/]+/, ''), { maxRedirects: 0 });
    expect(hop.status()).toBeGreaterThanOrEqual(300);
    expect(hop.headers()['location']).toMatch(/#lot\/02$/);

    await p.goto('/#print/all');
    await expect(p.locator('.print-sheet')).toHaveCount(17);
    await p.goto('/#print/run');
    await expect(p.getByRole('heading', { name: 'Kolejność sceny' })).toBeVisible();
    await expect(p.getByText('Prowadzący wywołuje najwyższą ofertę trzy razy')).toBeVisible();
    await p.close();
  });

  test('admin show section exposes print links and fallback exports', async () => {
    await org.goto('/#admin/show');
    for (const href of ['/api/admin/exports/handoff.csv', '/api/admin/exports/results.csv', '/api/admin/exports/snapshot.json']) {
      await expect(org.locator('a[href="' + href + '"]')).toBeVisible();
      expect((await org.request.get(href)).ok()).toBe(true);
    }
    await expect(org.getByText(/Procedura awaryjna/)).toBeVisible();
  });

  test('load: 30 projector pollers see an organizer change within 2 s', async () => {
    const N = 30;
    const seen: (number | null)[] = Array(N).fill(null);
    let target = '';
    let t0 = 0;
    let stop = false;
    const cookie = (await ctx.cookies()).map((c) => c.name + '=' + c.value).join('; ');
    const loops = Array.from({ length: N }, (_, i) => (async () => {
      let etag = '';
      while (!stop) {
        const r = await fetch(new URL('/api/projector', org.url()).href, { headers: { cookie, ...(etag ? { 'if-none-match': etag } : {}) } });
        if (r.status === 200) {
          etag = r.headers.get('etag') ?? '';
          const d = await r.json();
          if (target && d.lot?.number === target && seen[i] === null) seen[i] = Date.now() - t0;
        }
        await new Promise((res) => setTimeout(res, 1000));
      }
    })());
    await org.waitForTimeout(3000);
    target = '07';
    t0 = Date.now();
    expect((await api('post', '/api/admin/projector', { number: '07' })).ok()).toBe(true);
    await expect.poll(() => seen.every((s) => s !== null), { timeout: 5000, intervals: [100] }).toBe(true);
    await org.waitForTimeout(4000); // keep polling for ~10 s total to exercise 304s
    stop = true;
    await Promise.all(loops);
    const max = Math.max(...(seen as number[]));
    console.log('LOAD: ' + N + ' pollers, max observed latency ' + max + ' ms');
    expect(max).toBeLessThan(2000);

    // 30 real projector pages
    const pages: Page[] = [];
    for (let i = 0; i < 30; i++) { const pg = await ctx.newPage(); await pg.goto('/#projector'); pages.push(pg); }
    const t1 = Date.now();
    await api('post', '/api/admin/projector', { number: '09' });
    const lat = await Promise.all(pages.map(async (pg) => {
      await expect(pg.locator('.stage .lot-number')).toContainText('#09', { timeout: 4000 });
      return Date.now() - t1;
    }));
    console.log('LOAD: 30 pages, max observed latency ' + Math.max(...lat) + ' ms');
    expect(Math.max(...lat)).toBeLessThan(2500);
    await Promise.all(pages.map((pg) => pg.close()));
  });

  test('no page errors', async () => { expect(errors).toEqual([]); });
});
