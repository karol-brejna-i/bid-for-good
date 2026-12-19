import { expect, type Page, type APIRequestContext } from '@playwright/test';

export const domain = 'example.com';
export const person = (id: string) => 'auction-test-' + id.toLowerCase() + '@' + domain;
export const BIDDER_A = person('B01');
export const BIDDER_B = person('B02');
export const ORGANIZER = person('O01');

/** Wipes and re-seeds the shared e2e server (dev tools only). Call in beforeAll so spec files are independent. */
export async function resetServer(request: APIRequestContext) {
  const r = await request.post('/api/dev/reset', { data: {} });
  if (!r.ok()) throw new Error('reset failed ' + r.status());
}

export async function latestMail(request: APIRequestContext, email: string) {
  const r = await (await request.get('/api/dev/outbox?to=' + encodeURIComponent(email))).json();
  const m = r.entries.at(-1);
  if (!m) throw new Error('no mail for ' + email);
  return { code: /\b(\d{6})\b/.exec(m.subject)![1], link: /(https?:\/\/\S+\/auth\/verify\?t=[A-Za-z0-9_-]+)/.exec(m.text)![1], count: r.entries.length };
}

/** Signs in through the real UI with the emailed code. Starts wherever the page currently is. */
export async function signInWithCode(page: Page, email: string) {
  const before = await page.request.get('/api/dev/outbox?to=' + encodeURIComponent(email)).then((r) => r.json());
  await page.getByLabel(/Służbowy e-mail|Corporate email/).fill(email);
  await page.getByRole('button', { name: /Wyślij link i kod|Send link and code/ }).click();
  await expect(page.getByRole('heading', { name: /Sprawdź pocztę|Check your mailbox/ })).toBeVisible();
  await expect.poll(async () => (await page.request.get('/api/dev/outbox?to=' + encodeURIComponent(email)).then((r) => r.json())).entries.length).toBeGreaterThan(before.entries.length);
  const { code } = await latestMail(page.request, email);
  await page.getByLabel(/6-cyfrowy kod|6-digit code/).fill(code);
  await page.getByRole('button', { name: /Zaloguj kodem|Sign in with code/ }).click();
  await expect(page.getByRole('button', { name: /Wyloguj|Sign out/ })).toBeVisible();
}
