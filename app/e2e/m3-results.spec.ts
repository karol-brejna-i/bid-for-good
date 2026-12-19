import { test, expect, type Page } from '@playwright/test';
import { resetServer, signInWithCode, person, BIDDER_A, BIDDER_B, ORGANIZER } from './helpers';

test.beforeAll(async ({ request }) => resetServer(request));

test('M3 results, settlement and reports', async ({ browser }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  const open = async (email: string) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await signInWithCode(page, email);
    return page;
  };
  const bid = async (page: Page, lot: string, pln: number) => {
    const r = await page.request.post('/api/lots/' + lot + '/bids', {
      data: { amountGrosz: pln * 100, idempotencyKey: crypto.randomUUID() },
      headers: { 'x-csrf-token': (await (await page.request.get('/api/me')).json()).csrf },
    });
    expect(r.ok(), 'bid ' + lot + ' ' + pln).toBeTruthy();
  };

  const a = await open(BIDDER_A);
  const b = await open(BIDDER_B);
  const org = await open(ORGANIZER);
  const csrf = async () => (await (await org.request.get('/api/me')).json()).csrf as string;
  // The Winner column of the results list (4th): only a saved sold result, never the online leader.
  const winnerCell = (n: string) => org.getByRole('row', { name: new RegExp('#' + n) }).getByRole('cell').nth(3);

  await test.step('online bids, then close', async () => {
    await bid(a, '02', 60);
    await bid(b, '02', 70);
    await bid(a, '03', 50);
    // 04 gets an online leader too, so marking it unsold proves the Winner column never falls back to them.
    await bid(a, '04', (await (await a.request.get('/api/lots/04')).json()).lot.minimumGrosz / 100);
    const r = await org.request.post('/api/admin/window/close', { data: { confirm: 'CLOSE' }, headers: { 'x-csrf-token': await csrf() } });
    expect(r.ok()).toBeTruthy();
  });

  await test.step('results list', async () => {
    await org.goto('/#admin/results');
    await expect(org.getByRole('heading', { name: /^(Wyniki|Results)$/ })).toBeVisible();
    await expect(org.getByRole('link', { name: /Wpisz wynik|Record result/ }).first()).toBeVisible();
    await expect(org.getByRole('row', { name: /#02/ })).toContainText('70');
    await expect(org.getByRole('columnheader', { name: /^(Zwycięzca|Winner)$/ })).toBeVisible();
    await expect(org.getByRole('columnheader', { name: /Prowadzi online|Online leader/ })).toHaveCount(0);
    // 02 has an online leader (B) but no saved result yet.
    await expect(winnerCell('02')).toHaveText('—');
    await expect(org.getByRole('row', { name: /#02/ })).not.toContainText(BIDDER_B);
  });

  await test.step('02 sold on stage with a non-winning participant', async () => {
    await org.goto('/#admin/result/02');
    await expect(org.getByTestId('start-info')).toContainText(/70/);
    await org.getByLabel(/E-mail służbowy zwycięzcy|Winner corporate email/).fill(person('B03'));
    await org.getByLabel(/Deklarowana kwota|Pledged amount/).fill('120');
    await org.getByRole('button', { name: /Dodaj licytującego|Add a bidder/ }).click();
    await org.getByLabel(/E-mail licytującego|Bidder email/).fill(person('B04'));
    await org.getByLabel(/Imię i nazwisko licytującego|Bidder name/).fill('Paweł Wzorcowy');
    await org.getByRole('button', { name: /Zapisz wynik|Save result/ }).click();
    await expect(org.getByRole('row', { name: /#02/ })).toContainText(/Sprzedano|Sold/);
    // The stage winner (B03) differs from the online leader (B); only the stage winner is shown.
    await expect(winnerCell('02')).toContainText(person('B03'));
    await expect(org.getByRole('row', { name: /#02/ })).not.toContainText(BIDDER_B);
    await org.goto('/#admin/result/02');
    await expect(org.getByTestId('participants')).toContainText(person('B04'));
    await expect(org.getByTestId('current-result')).toContainText(/120/);
  });

  await test.step('03 sold via online source prefills', async () => {
    await org.goto('/#admin/result/03');
    await org.getByLabel(/Źródło wyniku|Result source/).selectOption('online');
    await expect(org.getByLabel(/E-mail służbowy zwycięzcy|Winner corporate email/)).toHaveValue(BIDDER_A);
    await expect(org.getByLabel(/Deklarowana kwota|Pledged amount/)).toHaveValue('50');
    await org.getByRole('button', { name: /Zapisz wynik|Save result/ }).click();
    await expect(org.getByRole('row', { name: /#03/ })).toContainText(/Sprzedano|Sold/);
    await expect(winnerCell('03')).toContainText(BIDDER_A);
  });

  await test.step('04 unsold', async () => {
    await org.goto('/#admin/result/04');
    await org.getByLabel(/^(Wynik|Outcome)/).selectOption('unsold');
    await org.getByRole('button', { name: /Zapisz wynik|Save result/ }).click();
    await expect(org.getByRole('row', { name: /#04/ })).toContainText(/Nie sprzedano|Unsold/);
    await expect(winnerCell('04')).toHaveText('—');
    await expect(org.getByRole('row', { name: /#04/ })).not.toContainText(BIDDER_A);
  });

  await test.step('05 below start shows the minimum', async () => {
    await org.goto('/#admin/result/05');
    await org.getByLabel(/E-mail służbowy zwycięzcy|Winner corporate email/).fill(person('B03'));
    await org.getByLabel(/Deklarowana kwota|Pledged amount/).fill('1');
    await org.getByRole('button', { name: /Zapisz wynik|Save result/ }).click();
    await expect(org.getByRole('alert').filter({ hasText: /Minimum|minimum/ })).toContainText(/30/);
  });

  await test.step('handover before verification is refused', async () => {
    await org.goto('/#admin/settlement');
    const card = org.getByTestId('settle-02');
    await expect(card.getByRole('button', { name: /Zapisz wydanie|Record handover|Zapisz przedstawienie|Record introduction/ })).toBeDisabled();
    await expect(card).toContainText(/Najpierw potwierdź wpłatę|Verify the payment first/);
    const r = await org.request.post('/api/admin/settlements/02/handover', { data: { kind: 'physical' }, headers: { 'x-csrf-token': await csrf() } });
    expect(r.status()).toBe(409);
    expect((await r.json()).error).toBe('payment_not_verified');
  });

  await test.step('verify 02, correction is blocked, then handover', async () => {
    const card = org.getByTestId('settle-02');
    await card.getByLabel(/Potwierdzenie lub numer|Confirmation note/).fill('TEST-REF-1');
    await card.getByRole('button', { name: /Potwierdź wpłatę|Verify payment/ }).click();
    await expect(org.getByTestId('settle-02')).toContainText('TEST-REF-1');
    await expect(org.getByTestId('settle-02')).toContainText(/Wpłata potwierdzona|Payment verified/);

    await org.goto('/#admin/result/02');
    await expect(org.getByText(/Wpłata została już potwierdzona|Payment is already verified/)).toBeVisible();
    const put = await org.request.put('/api/admin/results/02', {
      data: { outcome: 'sold', winnerEmail: person('B03'), pledgePln: 130, source: 'stage', note: 'fix', version: 1 },
      headers: { 'x-csrf-token': await csrf() },
    });
    expect(put.status()).toBe(409);
    expect((await put.json()).error).toBe('settlement_in_progress');

    await org.goto('/#admin/settlement');
    const c2 = org.getByTestId('settle-02');
    await c2.getByLabel(/^(Rodzaj|Kind)/).selectOption('physical');
    await c2.getByRole('button', { name: /Zapisz wydanie|Record handover|Zapisz przedstawienie|Record introduction/ }).click();
    await expect(org.getByTestId('settle-02')).toContainText(/Przekazano|Przedstawiono|Handed over|Introduction made/);
    const intro = org.getByTestId('settle-02').getByRole('button', { name: /Pokaż treść przedstawienia|Show introduction/ });
    if (await intro.count()) {
      await intro.click();
      await expect(org.getByTestId('settle-02').getByRole('textbox', { name: /Treść przedstawienia|Introduction text/ })).toContainText(person('B03'));
    }
  });

  await test.step('reports', async () => {
    await org.goto('/#admin/reports');
    await expect(org.getByTestId('stat-soldLots')).toHaveText('2');
    await expect(org.getByTestId('stat-unsoldLots')).toHaveText('1');
    await expect(org.getByTestId('stat-pledgedGrosz')).toContainText(/170/);
    await expect(org.getByTestId('stat-verifiedGrosz')).toContainText(/120/);
    await expect(org.getByRole('cell', { name: 'Paweł Wzorcowy' })).toBeVisible();
    await expect(org.getByTestId('dl-people.csv-en')).toBeVisible();
  });

  await test.step('people.csv', async () => {
    const res = await org.request.get('/api/admin/exports/people.csv');
    expect(res.ok()).toBeTruthy();
    const buf = await res.body();
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.toString('utf8');
    expect(text).toContain('Paweł Wzorcowy');
    const rows = text.split(/\r\n/).filter((l) => l.includes(BIDDER_A));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/Licytujący online/);
    expect(rows[0]).toMatch(/Zwycięzca/);
    const en = await org.request.get('/api/admin/exports/people.csv?lang=en');
    expect(await en.text()).toContain('Online bidder');
  });

  expect(errors).toEqual([]);
});
