// Direct bank transfer fallback: account checks, the Polish bank QR payload, config and the awards API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import { loadConfig } from '../../src/config.ts';
import { formatAccount, transferQrPayload, transferTitle, validPolishAccount } from '../../src/domain/transfer.ts';
import { startTestApp, signIn, newKey, type TestApp } from '../helpers.ts';

// Synthetic account with a valid checksum (bank code 99999999 does not exist). Not the beneficiary's account.
const FIXTURE_ACCOUNT = '91999999990000000000001234';
const FIXTURE = { TRANSFER_ACCOUNT: '91 9999 9999 0000 0000 0000 1234', TRANSFER_RECIPIENT: 'Fundusz Demo' };
const svg = (payload: string) => QRCode.toString(payload, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#182C3C', light: '#FFFFFF' } });
const decodeDataUrl = (u: string) => Buffer.from(u.replace(/^data:image\/svg\+xml;base64,/, ''), 'base64').toString('utf8');

test('account checksum, formatting, title and QR payload', () => {
  // Synthetic account with a valid checksum.
  assert.equal(validPolishAccount('91999999990000000000001234'), true);
  assert.equal(transferQrPayload({ account: FIXTURE_ACCOUNT, recipient: 'Fundusz Demo', title: 'Przelew pokazowy', amountGrosz: 4000 }),
    '|PL|91999999990000000000001234|004000|Fundusz Demo|Przelew pokazowy|||');
  assert.equal(validPolishAccount(FIXTURE_ACCOUNT), true);
  assert.equal(validPolishAccount('92999999990000000000001234'), false);
  assert.equal(validPolishAccount('9199999999000000000000123'), false);
  assert.equal(formatAccount(FIXTURE_ACCOUNT), '91 9999 9999 0000 0000 0000 1234');
  assert.equal(transferTitle('Aukcja demo', '07'), 'Aukcja demo, nr 07');
  assert.equal(transferQrPayload({ account: FIXTURE_ACCOUNT, recipient: 'R', title: 'T', amountGrosz: 12345 }), '|PL|' + FIXTURE_ACCOUNT + '|012345|R|T|||');
  assert.equal(transferQrPayload({ account: FIXTURE_ACCOUNT, recipient: 'R', title: 'T', amountGrosz: 999_999 })?.split('|')[3], '999999');
  assert.equal(transferQrPayload({ account: FIXTURE_ACCOUNT, recipient: 'R', title: 'T', amountGrosz: 1_000_000 }), null);
  assert.equal(transferQrPayload({ account: FIXTURE_ACCOUNT, recipient: 'R', title: 'T', amountGrosz: 0 }), null);
});

test('transfer config is off by default and rejects values that would break the QR', () => {
  const base = { NODE_ENV: 'test', DATA_DIR: '/tmp/unused' };
  assert.equal(loadConfig(base).charity.transfer, null);
  const on = loadConfig({ ...base, ...FIXTURE }).charity.transfer!;
  assert.deepEqual(on, { account: FIXTURE_ACCOUNT, recipient: 'Fundusz Demo', titlePrefix: 'Aukcja demo' });
  assert.equal(loadConfig({ ...base, TRANSFER_ACCOUNT: 'PL' + FIXTURE_ACCOUNT, TRANSFER_RECIPIENT: 'X' }).charity.transfer!.account, FIXTURE_ACCOUNT);
  assert.throws(() => loadConfig({ ...base, ...FIXTURE, TRANSFER_ACCOUNT: '92999999990000000000001234' }), /TRANSFER_ACCOUNT/);
  assert.throws(() => loadConfig({ ...base, TRANSFER_ACCOUNT: FIXTURE_ACCOUNT }), /TRANSFER_RECIPIENT/);
  assert.throws(() => loadConfig({ ...base, ...FIXTURE, TRANSFER_RECIPIENT: 'Stowarzyszenie Fundusz Demo' }), /TRANSFER_RECIPIENT/);
  assert.throws(() => loadConfig({ ...base, ...FIXTURE, TRANSFER_TITLE_PREFIX: 'Aukcja charytatywna pokazowa' }), /TRANSFER_TITLE_PREFIX/);
  assert.throws(() => loadConfig({ ...base, ...FIXTURE, TRANSFER_RECIPIENT: 'A|B' }), /TRANSFER_RECIPIENT/);
});

async function twoWins(t: TestApp) {
  const org = await signIn(t, t.people.organizers[0].email);
  const bidder = await signIn(t, t.people.bidders[0].email);
  assert.equal((await bidder.post('/api/lots/02/bids', { amountGrosz: 6000, idempotencyKey: newKey() })).status, 200);
  assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE' })).status, 200);
  const winner = t.people.bidders[2].email;
  for (const [n, pln] of [['02', 120], ['03', 150]] as const) {
    const r = await org.req('PUT', '/api/admin/results/' + n, { outcome: 'sold', winnerEmail: winner, pledgePln: pln, source: 'stage' });
    assert.equal(r.status, 200, r.text);
  }
  // Pledges are entered in whole złoty; set a non-whole amount directly to cover grosze in the QR.
  t.app.db.prepare("UPDATE results SET pledge_grosz = 12345 WHERE lot_id = (SELECT id FROM lots WHERE number = '03')").run();
  return { org, winner: await signIn(t, winner), other: bidder };
}

test('without transfer config: Benevity only, no transfer details or QR', async () => {
  const t = await startTestApp();
  try {
    const { winner } = await twoWins(t);
    const aw = await winner.get('/api/me/awards');
    assert.equal(aw.body.charity.directTransfer, false);
    assert.equal(aw.body.charity.benevityUrl, 'https://example.org/donate');
    assert.deepEqual(aw.body.awards.map((a: any) => a.transfer), [null, null]);
    assert.equal((await winner.get('/api/content')).body.charity.directTransfer, false);
    assert.equal((await winner.get('/api/content')).body.charity.transferAccount, null);
  } finally { await t.stop(); }
});

test('with transfer config: per-award details and QR agree; verified awards stop prompting', async () => {
  const t = await startTestApp(FIXTURE);
  try {
    const { org, winner, other } = await twoWins(t);
    const aw = await winner.get('/api/me/awards');
    assert.equal(aw.body.charity.directTransfer, true);
    assert.deepEqual((await other.get('/api/content')).body.charity.transferAccount, { recipient: 'Fundusz Demo', account: FIXTURE_ACCOUNT, accountDisplay: '91 9999 9999 0000 0000 0000 1234' });
    const [a02, a03] = aw.body.awards;
    for (const [a, grosz, amountField] of [[a02, 12000, '012000'], [a03, 12345, '012345']] as const) {
      const title = 'Aukcja demo, nr ' + a.number;
      assert.deepEqual({ ...a.transfer, qrUrl: undefined }, { recipient: 'Fundusz Demo', account: FIXTURE_ACCOUNT, accountDisplay: '91 9999 9999 0000 0000 0000 1234', amountGrosz: grosz, title, qrUrl: undefined });
      assert.equal(a.pledgeGrosz, grosz);
      const payload = '|PL|' + FIXTURE_ACCOUNT + '|' + amountField + '|Fundusz Demo|' + title + '|||';
      assert.equal(decodeDataUrl(a.transfer.qrUrl), await svg(payload));
    }
    // No winner name or email in the transfer data.
    const blob = JSON.stringify(aw.body.awards.map((a: any) => ({ ...a.transfer, qr: decodeDataUrl(a.transfer.qrUrl) })));
    assert.ok(!blob.includes(t.people.bidders[2].email) && !/auction-test/i.test(blob));
    // Nobody else gets it, and there is no public QR route for it.
    assert.equal((await other.get('/api/me/awards')).body.awards.length, 0);
    assert.equal((await other.get('/qr/transfer/02.svg')).status, 404);

    assert.equal((await org.post('/api/admin/settlements/02/verify', { evidence: 'Przelew TEST-0001' })).status, 200);
    const after = await winner.get('/api/me/awards');
    assert.equal(after.body.awards[0].settlement.status, 'verified');
    assert.equal(after.body.awards[0].transfer, null);
    assert.ok(after.body.awards[1].transfer);
  } finally { await t.stop(); }
});

test('an amount above the QR field keeps the text details but drops the QR', async () => {
  const t = await startTestApp(FIXTURE);
  try {
    const { winner } = await twoWins(t);
    t.app.db.prepare("UPDATE results SET pledge_grosz = 1000000 WHERE lot_id = (SELECT id FROM lots WHERE number = '02')").run();
    const a = (await winner.get('/api/me/awards')).body.awards[0];
    assert.equal(a.transfer.amountGrosz, 1_000_000);
    assert.equal(a.transfer.qrUrl, null);
  } finally { await t.stop(); }
});
