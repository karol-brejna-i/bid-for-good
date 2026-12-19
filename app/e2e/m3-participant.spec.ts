import { test, expect } from '@playwright/test';
import { resetServer, signInWithCode, BIDDER_A, BIDDER_B, ORGANIZER } from './helpers';

test.beforeAll(async ({ request }) => resetServer(request));

test('auction logo loads on catalog and cause pages', async ({ page }) => {
  await page.goto('/');
  await signInWithCode(page, BIDDER_A);
  for (const viewport of [{ width: 1280, height: 800 }, { width: 360, height: 740 }]) {
    await page.setViewportSize(viewport);
    for (const hash of ['#catalog', '#cause']) {
      await page.goto('/' + hash);
      const logo = page.locator('.cause-logo');
      await expect(logo).toBeVisible();
      await expect(logo).toHaveAttribute('src', '/assets/auction-icon.svg');
      await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0 && img.naturalWidth === img.naturalHeight)).toBe(true);
      const size = await logo.boundingBox();
      expect(size).not.toBeNull();
      expect(Math.abs(size!.width - size!.height)).toBeLessThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    }
  }
});

async function noOverflow(page, hash: string) {
  await page.goto('/' + hash);
  await page.locator('main').waitFor();
  await page.waitForTimeout(300);
  const w = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(w[0], hash).toBeLessThanOrEqual(w[1]);
}

test('winner flow, public pages, keyboard and mobile', async ({ browser }) => {
  const errors: string[] = [];
  const ctxO = await browser.newContext();
  const org = await ctxO.newPage();
  await org.goto('/');
  await signInWithCode(org, ORGANIZER);
  const csrf = (await (await org.request.get('/api/me')).json()).csrf;
  const h = { 'x-csrf-token': csrf };
  expect((await org.request.post('/api/admin/window/close', { headers: h, data: { confirm: 'CLOSE' } })).ok()).toBeTruthy();
  const put = await org.request.put('/api/admin/results/02', { headers: h, data: { outcome: 'sold', winnerEmail: BIDDER_A, pledgePln: 120, source: 'stage' } });
  expect(put.ok(), await put.text()).toBeTruthy();

  const ctxA = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const a = await ctxA.newPage();
  a.on('pageerror', (e) => errors.push(e.message));
  await a.goto('/');
  // keyboard: skip link first, then language buttons
  await a.locator('a.skip').waitFor({ state: 'attached' });
  // On first load nothing is focused, so the first Tab reaches the skip link; further Tabs reach the language buttons.
  await a.locator('main h1').waitFor();
  await a.keyboard.press('Tab');
  await expect(a.locator('a.skip')).toBeFocused();
  let reached = false;
  for (let i = 0; i < 8 && !reached; i++) {
    await a.keyboard.press('Tab');
    reached = await a.locator('.language button[data-value=pl]').evaluate((el) => el === document.activeElement);
  }
  expect(reached).toBe(true);
  await signInWithCode(a, BIDDER_A);
  await a.goto('/#wins');
  await expect(a.getByRole('heading', { name: /Moje wygrane/ })).toBeVisible();
  await expect(a.locator('article').filter({ hasText: '120' })).toBeVisible();
  const donation = a.getByRole('link', { name: /Wpłać przez Benevity/ });
  await expect(donation).toHaveAttribute('href', 'https://example.org/donate');
  await expect(donation).toHaveAttribute('target', '_blank');
  await expect(a.getByText(/Oczekuje na weryfikację organizatora/).first()).toBeVisible();
  await a.locator('.language button[data-value=en]').focus();
  await expect(a.locator('.language button[data-value=en]')).toBeFocused();

  for (const hash of ['#catalog', '#lot/02', '#wins', '#cause', '#rules']) {
    await a.goto('/' + hash);
    await a.locator('main h1').waitFor();
    await a.waitForTimeout(300);
    const w = await a.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    expect(w[0], hash).toBeLessThanOrEqual(w[1]);
  }

  await a.goto('/#cause');
  await expect(a.getByRole('heading', { name: 'Wpłaty przez Benevity' })).toBeVisible();
  await a.locator('.language button[data-value=en]').click();
  await expect(a.getByRole('heading', { name: 'Donations through Benevity' })).toBeVisible();
  await expect(a.locator('img[src="/qr/charity.svg"]')).toBeVisible();
  // The QR is tappable (a phone showing this page cannot scan it) and opens the same profile as the link.
  const qrHref = await a.locator('a.qr-link').getAttribute('href');
  expect(qrHref).toBe('https://example.org/donate');
  await expect(a.getByRole('link', { name: /Open the Benevity profile/ })).toHaveAttribute('href', qrHref!);
  await expect(a.getByText('Keep your donation confirmation.')).toBeVisible();
  await expect(a.getByRole('link', { name: /Beneficiary website/ })).toHaveAttribute('href', 'https://example.org/');
  await expect(a.locator('.cause-registry')).toContainText('KRSDEMO-KRS');
  await expect(a.locator('.cause-registry')).toContainText('NIPDEMO-NIP');
  await expect(a.locator('.cause-registry')).toContainText('REGONDEMO-REGON');
  // Public account details, no transfer QR (the e2e server uses a synthetic account).
  const ct = a.getByTestId('cause-transfer');
  await expect(ct.locator('[data-transfer="account"]')).toHaveText('91 9999 9999 0000 0000 0000 1234');
  await expect(ct.locator('[data-transfer="recipient"]')).toHaveText('Fundusz Demo');
  await expect(ct.locator('a[href="#wins"]')).toBeVisible();
  await expect(ct.locator('img')).toHaveCount(0);
  await a.goto('/#rules');
  await expect(a.getByRole('heading', { name: 'Auction rules' })).toBeVisible();
  await expect(a.getByText(/three times/).first()).toBeVisible();
  await a.goto('/#wins');
  await expect(a.getByRole('heading', { name: 'My wins' })).toBeVisible();
  await expect(a.getByText('Awaiting organizer verification').first()).toBeVisible();

  // public pages without sign-in
  const anon = await browser.newPage();
  anon.on('pageerror', (e) => errors.push(e.message));
  await anon.goto('/#cause');
  await expect(anon.getByRole('heading', { level: 1 })).toBeVisible();
  await anon.goto('/#rules');
  await expect(anon.getByRole('heading', { name: /Zasady i regulamin|Auction rules/ })).toBeVisible();

  const ctxB = await browser.newContext();
  const b = await ctxB.newPage();
  b.on('pageerror', (e) => errors.push(e.message));
  await b.goto('/');
  await signInWithCode(b, BIDDER_B);
  await b.goto('/#wins');
  await expect(b.getByText('Brak wygranych przedmiotów na tym koncie.')).toBeVisible();
  expect(errors).toEqual([]);
});
