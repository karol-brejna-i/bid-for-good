import { test, expect, type Page } from '@playwright/test';
import { resetServer, signInWithCode, ORGANIZER } from './helpers';

const COMMIT = '3e6933a8eb6a0123456789abcdef0123456789ab';
const label = (page: Page) => page.locator('[data-app-version]');

async function mockVersion(page: Page, body: unknown) {
  const counter = { n: 0 };
  await page.route('**/api/version', (route) => { counter.n++; return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' }, body: JSON.stringify(body) }); });
  return counter;
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ request }) => resetServer(request));

test('tagged clean version, PL and EN', async ({ page }) => {
  await mockVersion(page, { tag: 'v0.1.0', commit: COMMIT, dirty: false });
  await page.goto('/');
  await expect(label(page)).toHaveText('Wersja v0.1.0 · 3e6933a8eb6a');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(label(page)).toHaveText('Version v0.1.0 · 3e6933a8eb6a');
  await page.getByRole('button', { name: 'Polski' }).click();
  await expect(label(page)).toHaveText('Wersja v0.1.0 · 3e6933a8eb6a');
});

test('untagged dirty version', async ({ page }) => {
  await mockVersion(page, { tag: null, commit: COMMIT, dirty: true });
  await page.goto('/');
  await expect(label(page)).toHaveText('Wersja git-3e6933a8eb6a+dirty');
});

test('failures show unavailable and do not block the UI', async ({ page }) => {
  for (const mode of ['abort', 404, 500, 'bad']) {
    await page.unroute('**/api/version').catch(() => {});
    await page.route('**/api/version', (route) => {
      if (mode === 'abort') return route.abort();
      if (mode === 'bad') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag: null, commit: null, dirty: null }) });
      return route.fulfill({ status: mode as number, contentType: 'application/json', body: '{}' });
    });
    await page.goto('/');
    await page.reload();
    await expect(label(page)).toHaveText('Wersja niedostępna');
    await expect(page.getByLabel(/Służbowy e-mail/)).toBeVisible();
  }
});

test('organizer: single request, label retained, stays signed in on failure, bare routes have no label', async ({ page }) => {
  const counter = await mockVersion(page, { tag: 'v0.1.0', commit: COMMIT, dirty: false });
  await page.goto('/');
  await signInWithCode(page, ORGANIZER);
  await page.goto('/#admin/bidding');
  await expect(label(page)).toHaveText('Wersja v0.1.0 · 3e6933a8eb6a');
  await page.goto('/#admin/catalog');
  await expect(label(page)).toHaveText('Wersja v0.1.0 · 3e6933a8eb6a');
  await page.goto('/#catalog');
  await expect(label(page)).toHaveText('Wersja v0.1.0 · 3e6933a8eb6a');
  expect(counter.n).toBe(1);

  await page.goto('/#projector');
  await expect(page.locator('[data-app-version]')).toHaveCount(0);
  await page.goto('/#print');
  await expect(page.locator('[data-app-version]')).toHaveCount(0);

  // version failure must not sign the organizer out
  await page.unroute('**/api/version');
  await page.route('**/api/version', (route) => route.abort());
  await page.goto('/#admin/bidding');
  await page.reload();
  await expect(label(page)).toHaveText('Wersja niedostępna');
  await expect(page.getByRole('button', { name: /Wyloguj/ })).toBeVisible();
});

test('footer agrees with the real /api/version', async ({ page, request }) => {
  const r = await request.get('/api/version');
  test.skip(r.status() === 404, 'backend /api/version not available yet');
  expect(r.status()).toBe(200);
  expect(r.headers()['cache-control']).toContain('no-store');
  const v = await r.json();
  const short = String(v.commit).slice(0, 12);
  const expected = 'Wersja ' + (v.tag ? v.tag + ' · ' + short : 'git-' + short) + (v.dirty ? '+dirty' : '');
  await page.goto('/');
  await expect(label(page)).toHaveText(expected);
});
