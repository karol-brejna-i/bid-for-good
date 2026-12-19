import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { BIDDER_A, BIDDER_B, ORGANIZER, signInWithCode } from './helpers';

const zl = (n: number) => new RegExp('(^|[^\\d])' + n + '\\s*zł');

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

test.describe.serial('M2 bidding, pause, manual close', () => {
  let ctxA: BrowserContext, ctxB: BrowserContext, ctxO: BrowserContext;
  let A: Page, B: Page, O: Page;

  test.beforeAll(async ({ browser, baseURL }) => {
    [ctxA, ctxB, ctxO] = await Promise.all([1, 2, 3].map(() => browser.newContext({ baseURL: baseURL! })));
    [A, B, O] = await Promise.all([ctxA.newPage(), ctxB.newPage(), ctxO.newPage()]);
  });
  test.afterAll(async () => { await Promise.all([ctxA.close(), ctxB.close(), ctxO.close()]); });

  const bid = async (p: Page, v: string) => {
    await p.getByLabel('Twoja oferta').fill(v);
    await p.getByRole('button', { name: 'Złóż ofertę' }).click();
  };

  test('1. bid persists and organizer sees it', async () => {
    await A.goto('/l/03');
    await expect(A.getByRole('heading', { name: 'Zaloguj się' })).toBeVisible();
    await signInWithCode(A, BIDDER_A);
    await expect(A.locator('.lot-number', { hasText: '#03' }).first()).toBeVisible();
    await bid(A, '60');
    await expect(A.locator('#bid-flash')).toContainText('Oferta przyjęta');
    await A.reload();
    await expect(A.getByTestId('main-amount')).toContainText(zl(60));
    await expect(A.getByText('Twoja ostatnia oferta')).toBeVisible();

    await O.goto('/#admin/bidding');
    await signInWithCode(O, ORGANIZER);
    await O.goto('/#admin/bidding');
    const row = O.getByRole('row').filter({ hasText: '#03' });
    await expect(row).toContainText(zl(60));
    await expect(row).toContainText(BIDDER_A);
    await row.getByRole('link', { name: 'Oferty' }).click();
    await expect(O.getByRole('row').filter({ hasText: BIDDER_A })).toContainText(zl(60));
  });

  test('2. low bid rejected, higher bid outbids A', async () => {
    await B.goto('/l/03');
    await signInWithCode(B, BIDDER_B);
    await bid(B, '60');
    await expect(B.locator('#bid-flash')).toContainText(zl(70));
    await expect(B.getByLabel('Twoja oferta')).toHaveAttribute('aria-invalid', 'true');
    await bid(B, '70');
    await expect(B.locator('#bid-flash')).toContainText('Oferta przyjęta');
    await A.reload();
    await expect(A.getByText('Przebita')).toBeVisible();
    await expect(A.getByTestId('main-amount')).toContainText(zl(70));
  });

  test('3. retry after a lost response does not double-bid', async () => {
    let first = true;
    await A.route('**/api/lots/04/bids', async (route) => {
      if (first && route.request().method() === 'POST') {
        first = false;
        await route.fetch();
        await route.abort('failed');
      } else await route.continue();
    });
    await A.goto('/#lot/04');
    await bid(A, '60');
    const retry = A.getByRole('button', { name: 'Sprawdź i ponów' });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(A.locator('#bid-flash')).toContainText('Oferta była już przyjęta');
    await A.unroute('**/api/lots/04/bids');
    const lot = await (await O.request.get('/api/admin/lots/04')).json();
    expect(lot.lot.bidCount).toBe(1);
    expect(lot.bids.length).toBe(1);
  });

  test('4. pause hides the form, resume restores bidding', async () => {
    await O.goto('/#admin/bidding');
    await O.getByRole('button', { name: 'Wstrzymaj (odwracalne)' }).click();
    await expect(O.getByRole('button', { name: 'Wznów' })).toBeVisible();
    await A.goto('/#lot/05');
    await A.reload();
    await expect(A.getByText('chwilowo wstrzymana').first()).toBeVisible();
    await expect(A.getByLabel('Twoja oferta')).toHaveCount(0);
    await O.getByRole('button', { name: 'Wznów' }).click();
    await expect(O.getByRole('button', { name: 'Wstrzymaj (odwracalne)' })).toBeVisible();
    await A.reload();
    await bid(A, '60');
    await expect(A.locator('#bid-flash')).toContainText('Oferta przyjęta');
  });

  test('5. manual close freezes amounts consistently everywhere', async () => {
    // A has lot 05 open in the browser when the organizer closes.
    await A.goto('/#lot/05');
    await expect(A.getByLabel('Twoja oferta')).toBeVisible();
    await O.goto('/#admin/bidding');
    await O.getByRole('button', { name: 'Zamknij teraz…' }).click();
    await O.getByTestId('close-scope-all').click();
    await expect(O.getByText(/Zamknięta ręcznie/)).toBeVisible();
    await expect(O.getByTestId('handoff-03')).toContainText(zl(70));
    await expect(O.getByTestId('handoff-05')).toContainText(zl(60));

    // The stale bid form is rejected.
    await bid(A, '80');
    await expect(A.locator('#bid-flash')).toContainText('Licytacja online jest zamknięta');
    await A.reload();
    await expect(A.getByLabel('Twoja oferta')).toHaveCount(0);
    await expect(A.getByText(/licytacji w stołówce od kwoty/)).toContainText(zl(60));
    await A.goto('/#lot/03');
    await A.reload();
    await expect(A.getByText(/licytacji w stołówce od kwoty/)).toContainText(zl(70));

    const csv = parseCsv(await (await O.request.get('/api/admin/exports/handoff.csv')).text());
    const amountOf = (n: string) => csv.find((r) => r[0] === n)?.[3];
    expect(amountOf('03')).toBe('70.00');
    expect(amountOf('05')).toBe('60.00');
    expect(amountOf('04')).toBe('60.00');
    expect(amountOf('01')).toBe('80.00');
    expect(csv.find((r) => r[0] === '03')?.[6]).toBe('zamrożona');
  });
});
