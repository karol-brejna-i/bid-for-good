// Dev helper: screenshots key pages of a running dev server (resets its data!).
// Usage: node scripts/shot.ts [baseUrl] [outDir]
import { chromium, type Page } from '@playwright/test';
const base = process.argv[2] ?? 'http://127.0.0.1:8130';
const out = process.argv[3] ?? '/tmp/auction-shots';
const browser = await chromium.launch();
const errors: string[] = [];
await fetch(base + '/api/dev/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

async function signedIn(email: string, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, locale: 'pl-PL', timezoneId: 'Europe/Warsaw' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(email + ': ' + e));
  await page.goto(base + '/');
  await page.getByLabel(/Służbowy e-mail/).fill(email);
  await page.getByRole('button', { name: /Wyślij link i kod/ }).click();
  await page.waitForTimeout(300);
  const r = await (await fetch(base + '/api/dev/outbox?to=' + email)).json();
  await page.getByLabel(/6-cyfrowy kod/).fill(/(\d{6})/.exec(r.entries.at(-1).subject)![1]);
  await page.getByRole('button', { name: /Zaloguj kodem/ }).click();
  await page.waitForTimeout(500);
  return page;
}
async function shot(page: Page, hash: string, name: string, full = true) {
  await page.goto(base + '/' + hash);
  await page.waitForTimeout(700);
  await page.screenshot({ path: out + '/' + name + '.png', fullPage: full });
}
const api = async (page: Page, method: string, path: string, data?: unknown) => {
  const csrf = (await (await page.request.get(base + '/api/me')).json()).csrf;
  return page.request.fetch(base + path, { method, headers: { 'x-csrf-token': csrf }, data });
};
const a = await signedIn('auction-test-b01@example.com');
const b = await signedIn('auction-test-b02@example.com');
const o = await signedIn('auction-test-o01@example.com');
await api(a, 'POST', '/api/lots/02/bids', { amountGrosz: 6000, idempotencyKey: 'shot-key-000000000001' });
await api(b, 'POST', '/api/lots/02/bids', { amountGrosz: 7000, idempotencyKey: 'shot-key-000000000002' });
await api(a, 'POST', '/api/lots/03/bids', { amountGrosz: 5000, idempotencyKey: 'shot-key-000000000003' });
await shot(o, '#admin/catalog', 'o1-catalog');
await shot(o, '#admin/edit/02', 'o2-edit');
await shot(o, '#admin/bidding', 'o3-bidding');
await api(o, 'POST', '/api/admin/window/close', { confirm: 'CLOSE' });
await shot(o, '#admin/stage', 'o4-stage');
await shot(o, '#admin/show', 'o5-show');
await api(o, 'POST', '/api/admin/projector', { number: '02' });
const p = await o.context().newPage();
await p.setViewportSize({ width: 1920, height: 1080 });
await p.goto(base + '/#projector'); await p.waitForTimeout(1500);
await p.screenshot({ path: out + '/p1-projector.png' });
await shot(o, '#print/lot/02', 'p2-sheet');
await shot(o, '#print/run', 'p3-run');
await shot(o, '#admin/results', 'o6-results');
await shot(o, '#admin/result/02', 'o7-result-form');
await api(o, 'PUT', '/api/admin/results/02', { outcome: 'sold', winnerEmail: 'auction-test-b01@example.com', pledgePln: 120, source: 'stage', participants: [{ email: 'auction-test-b02@example.com' }] });
await shot(o, '#admin/settlement', 'o8-settlement');
await shot(o, '#admin/reports', 'o9-reports');
await shot(a, '#wins', 'a1-wins');
const m = await signedIn('auction-test-b03@example.com', { width: 360, height: 740 });
await shot(m, '#catalog', 'm1-catalog-mobile', false);
await shot(m, '#lot/05', 'm2-lot-mobile', false);
console.log(JSON.stringify({ errors }));
await browser.close();
