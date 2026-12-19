// Per-lot close: canteen lots (stage, paper) close online at canteenClosesAt, online-only lots at closesAt.
// Organizer toggles, scoped manual close, handoff freeze, results for online-only lots, time cutoffs, concurrent bids.
import { test, expect, type Page, type Browser } from '@playwright/test';
import { resetServer, signInWithCode, BIDDER_A, BIDDER_B, ORGANIZER } from './helpers.ts';

async function newPerson(browser: Browser, email: string, startAt = '/') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  await page.goto(startAt);
  await signInWithCode(page, email);
  return page;
}
async function apiCall(page: Page, method: string, path: string, data?: unknown) {
  const csrf = (await (await page.request.get('/api/me')).json()).csrf;
  const r = await page.request.fetch(path, { method, data, headers: { 'x-csrf-token': csrf } });
  return { status: r.status(), body: await r.json().catch(() => null) };
}
let seq = 0;
const bidApi = (page: Page, lot: string, amountGrosz: number) =>
  apiCall(page, 'POST', '/api/lots/' + lot + '/bids', { amountGrosz, idempotencyKey: 'plc-' + Date.now() + '-' + ++seq + '-' + Math.random().toString(36).slice(2) });
const minimum = async (page: Page, lot: string) => (await (await page.request.get('/api/lots/' + lot)).json()).lot.minimumGrosz as number;
/** Places the minimum valid bid through the API and returns the accepted amount. */
async function bidMin(page: Page, lot: string, plus = 0) {
  const amount = (await minimum(page, lot)) + plus;
  const r = await bidApi(page, lot, amount);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return amount;
}
const zl = (grosz: number) => new RegExp(String(grosz / 100) + '\\s*zł');
// The Winner column of the results list (4th).
const winnerCell = (page: Page, n: string) => page.getByRole('row', { name: new RegExp('#' + n) }).getByRole('cell').nth(3);
const handoffOf = async (org: Page, n: string) => (await apiCall(org, 'GET', '/api/admin/handoff')).body.lots.find((l: any) => l.number === n)?.handoff;

test.describe.serial('per-lot close: toggles, scoped close, results', () => {
  let org: Page, alice: Page, marek: Page;
  let high01 = 0, high12 = 0;

  test.beforeAll(async ({ request, browser }) => {
    await resetServer(request);
    org = await newPerson(browser, ORGANIZER);
    alice = await newPerson(browser, BIDDER_A);
    marek = await newPerson(browser, BIDDER_B);
  });

  test('1. organizer moves lots 12 and 13 to online-only; participants see the matching close text', async () => {
    await org.goto('/#admin/bidding');
    for (const n of ['12', '13']) {
      await expect(org.getByTestId('mode-' + n)).not.toHaveText('Online');
      await org.getByTestId('channel-' + n).click();
      await expect(org.getByTestId('mode-' + n)).toHaveText('Online');
    }
    await expect(org.getByTestId('mode-01')).not.toHaveText('Online');
    // After the toggle the button offers the way back.
    await expect(org.getByTestId('channel-12')).toContainText('stołówka');

    await alice.goto('/#catalog');
    const card12 = alice.locator('article.lot-card').filter({ hasText: '#12' });
    const card01 = alice.locator('article.lot-card').filter({ hasText: '#01' });
    await expect(card12.locator('.lot-close')).toContainText(/Licytacja online do/);
    await expect(card12.locator('.lot-close')).not.toContainText('potem licytacja na stołówce');
    await expect(card01.locator('.lot-close')).toContainText('potem licytacja na stołówce');
    await alice.goto('/#lot/12');
    await expect(alice.getByTestId('lot-close')).toContainText(/^Licytacja online do/);
    await expect(alice.getByTestId('lot-close')).not.toContainText('stołówce');
    await alice.goto('/#lot/01');
    await expect(alice.getByTestId('lot-close')).toContainText('potem licytacja na stołówce');
  });

  test('2. canteen close by scope: 01 and handoff freeze, 12 stays biddable, handoff lists skip 12 and 13', async () => {
    // Online bids before the close: alice then marek on 01 and 12.
    await bidMin(alice, '01');
    high01 = await bidMin(marek, '01');
    await bidMin(alice, '12');
    high12 = await bidMin(marek, '12');

    await org.goto('/#admin/bidding');
    await expect(org.getByTestId('handoff-01').locator('..')).toContainText('wstępna');
    await org.getByRole('button', { name: 'Zamknij teraz…' }).click();
    await org.getByTestId('close-scope-canteen').click();
    await expect(org.getByTestId('phase-canteen')).toContainText('zamknięte ręcznie');
    await expect(org.getByTestId('phase-canteen')).toContainText('Zamknięta');
    await expect(org.getByTestId('phase-online')).toContainText('zamknięcie');
    await expect(org.getByTestId('phase-online')).toContainText('Otwarta');
    // Online-only lots are not frozen.
    await expect(org.getByTestId('handoff-01').locator('..')).toContainText('zamrożona');

    // Participant: no form on 01, still a form on 12 and a bid goes through the UI.
    await alice.goto('/#lot/01');
    await alice.reload();
    await expect(alice.getByLabel('Twoja oferta')).toHaveCount(0);
    await expect(alice.getByText(/przechodzi do licytacji w stołówce od kwoty/)).toContainText(zl(high01));
    await alice.goto('/#lot/12');
    await alice.reload();
    await expect(alice.getByLabel('Twoja oferta')).toBeVisible();
    high12 = await minimum(alice, '12');
    await alice.getByLabel('Twoja oferta').fill(String(high12 / 100));
    await alice.getByRole('button', { name: 'Złóż ofertę' }).click();
    await expect(alice.locator('#bid-flash')).toContainText('Oferta przyjęta');
    // A stale form on 01 is refused by the server.
    expect((await bidApi(marek, '01', high01 + 10000)).body.error).toBe('window_closed');

    // Handoff: 01 frozen at the highest online bid, no online-only lots anywhere.
    const h = await handoffOf(org, '01');
    expect(h.amountGrosz).toBe(high01);
    expect(h.frozen).toBe(true);
    const numbers = (await apiCall(org, 'GET', '/api/admin/handoff')).body.lots.map((l: any) => l.number);
    expect(numbers).not.toContain('12');
    expect(numbers).not.toContain('13');
    await org.reload();
    await expect(org.getByTestId('handoff-01')).toContainText(zl(high01));
    await expect(org.getByTestId('handoff-01').locator('..')).toContainText('zamrożona');
    await expect(org.getByTestId('handoff-12').locator('..')).toContainText('wstępna');
    await org.goto('/#print/all');
    await expect(org.getByRole('heading', { level: 1 }).filter({ hasText: 'Fant 01' }).or(org.locator('.print-sheet').first())).toBeVisible();
    await expect(org.locator('.print-sheet[aria-label$="#01"]')).toHaveCount(1);
    // A4 sheets cover every lot, online-only ones included (the handoff list and CSV stay canteen-only).
    await expect(org.locator('.print-sheet[aria-label$="#12"]')).toHaveCount(1);
    await expect(org.locator('.print-sheet[aria-label$="#13"]')).toHaveCount(1);
    await expect(org.locator('.print-sheet[aria-label$="#01"]')).toContainText(zl(high01));
    const csv = await (await org.request.get('/api/admin/exports/handoff.csv')).text();
    expect(csv).toMatch(/^"?01"?,/m);
    expect(csv).not.toMatch(/^"?12"?,/m);
    expect(csv).not.toMatch(/^"?13"?,/m);
  });

  test('3. after the canteen close, 12 cannot move to the canteen', async () => {
    await org.goto('/#admin/bidding');
    await expect(org.getByTestId('mode-12')).toHaveText('Online');
    await expect(org.getByTestId('channel-12')).toHaveCount(0);
    const r = await apiCall(org, 'POST', '/api/admin/lots/channel', { numbers: ['12'], channel: 'canteen' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('canteen_closed');
    // The closed canteen lot has no toggle either.
    await expect(org.getByTestId('channel-01')).toHaveCount(0);
  });

  test('4. concurrent minimum bids on 12 after the canteen close: exactly one is accepted', async () => {
    const min = await minimum(alice, '12');
    const [a, b] = await Promise.all([bidApi(alice, '12', min), bidApi(marek, '12', min)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error).toBe('bid_too_low');
    high12 = min;
    const leaderEmail = a.status === 200 ? BIDDER_A : BIDDER_B;
    leader12 = leaderEmail;
  });

  test('5. close all: nobody can bid on 12; online winners are recorded; 13 stays without a result', async () => {
    await org.goto('/#admin/bidding');
    await org.getByRole('button', { name: 'Zamknij teraz…' }).click();
    // The canteen is already closed, so only "everything" is offered.
    await expect(org.getByTestId('close-scope-canteen')).toHaveCount(0);
    await org.getByTestId('close-scope-all').click();
    await expect(org.getByTestId('phase-online')).toContainText('zamknięte ręcznie');
    await expect(org.getByRole('button', { name: 'Zapisz zwycięzców online' })).toBeVisible();

    await alice.goto('/#lot/12');
    await alice.reload();
    await expect(alice.getByLabel('Twoja oferta')).toHaveCount(0);
    expect((await bidApi(marek, '12', high12 + 100000)).body.error).toBe('window_closed');

    // Closed, with an online leader but no saved result: the Winner column stays empty.
    await org.goto('/#admin/results');
    await expect(org.getByRole('columnheader', { name: 'Zwycięzca' })).toBeVisible();
    await expect(winnerCell(org, '12')).toHaveText('—');
    await expect(org.getByRole('row', { name: /#12/ })).not.toContainText(leader12);
    await org.goto('/#admin/bidding');

    await org.getByRole('button', { name: 'Zapisz zwycięzców online' }).click();
    await expect(org.getByText(/Zapisano zwycięzców online: 1 · bez ofert: 1/)).toBeVisible();
    await org.goto('/#admin/results');
    const row12 = org.getByRole('row', { name: /#12/ });
    await expect(row12).toContainText('Sprzedano');
    await expect(row12).toContainText(leader12);
    await expect(winnerCell(org, '12')).toContainText(leader12);
    await expect(row12).toContainText(zl(high12));
    await expect(org.getByRole('row', { name: /#13/ })).toContainText('Brak wyniku');
    await expect(winnerCell(org, '13')).toHaveText('—');
    const r13 = (await apiCall(org, 'GET', '/api/admin/results/13')).body.lot;
    expect(r13.result).toBeFalsy();
    // The result for 12 is visible to participants.
    await alice.goto('/#lot/12');
    await alice.reload();
    await expect(alice.getByText('Sprzedano').first()).toBeVisible();
  });
});
let leader12 = '';

test.describe.serial('per-lot close: cutoff times', () => {
  let org: Page, alice: Page, marek: Page;

  test.beforeAll(async ({ request, browser }) => {
    await resetServer(request);
    org = await newPerson(browser, ORGANIZER);
    alice = await newPerson(browser, BIDDER_A);
    marek = await newPerson(browser, BIDDER_B);
  });

  test('6. canteenClosesAt and closesAt cut off 01 and 12 at their own times', async () => {
    expect((await apiCall(org, 'POST', '/api/admin/lots/channel', { numbers: ['12', '13'], channel: 'online' })).status).toBe(200);
    const t0 = Date.now();
    const put = await apiCall(org, 'PUT', '/api/admin/window', { canteenClosesAt: new Date(t0 + 3000).toISOString(), closesAt: new Date(t0 + 6000).toISOString() });
    expect(put.status, JSON.stringify(put.body)).toBe(200);

    const a01 = await bidMin(alice, '01');
    const a12 = await bidMin(alice, '12');
    expect(Date.now()).toBeLessThan(t0 + 2800);

    await new Promise((r) => setTimeout(r, Math.max(0, t0 + 3500 - Date.now())));
    const late01 = await bidApi(marek, '01', a01 + 10000);
    expect(late01.status).toBe(409);
    expect(late01.body.error).toBe('window_closed');
    const mid12 = await bidMin(marek, '12');
    expect(mid12).toBeGreaterThan(a12);
    expect(Date.now()).toBeLessThan(t0 + 5800);

    await new Promise((r) => setTimeout(r, Math.max(0, t0 + 6500 - Date.now())));
    const late12 = await bidApi(alice, '12', mid12 + 10000);
    expect(late12.status).toBe(409);
    expect(late12.body.error).toBe('window_closed');

    const h01 = await handoffOf(org, '01');
    expect(h01.amountGrosz).toBe(a01);
    expect(h01.frozen).toBe(true);
    const lots = (await apiCall(org, 'GET', '/api/admin/lots')).body.lots as any[];
    const l12 = lots.find((l) => l.number === '12');
    expect(l12.handoff.amountGrosz).toBe(mid12);
    expect(l12.handoff.frozen).toBe(true);
    expect(lots.find((l) => l.number === '01').handoff.amountGrosz).toBe(a01);
    const w = (await apiCall(org, 'GET', '/api/admin/window')).body;
    expect(w.canteenPhase).toBe('closed');
    expect(w.phase).toBe('closed');
  });
});
