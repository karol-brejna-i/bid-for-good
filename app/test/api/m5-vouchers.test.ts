import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, newKey } from '../helpers.ts';

test('vouchers: organizer only, printable before a result, stable code, winner name after the result', async () => {
  const t = await startTestApp();
  try {
    const bidder = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await bidder.post('/api/admin/vouchers', {})).status, 403);

    // Default selection: confirmed lots flagged for a voucher (services plus made-to-order items).
    const all = await org.post('/api/admin/vouchers', {});
    assert.equal(all.status, 200, all.text);
    const numbers = all.body.vouchers.map((v: { number: string }) => v.number);
    assert.ok(numbers.includes('03') && numbers.includes('09') && numbers.includes('12'));
    assert.ok(!numbers.includes('01'), 'plain items are not in the default set');
    assert.ok(!numbers.includes('99'), 'drafts are never printed');
    const v03 = all.body.vouchers.find((v: { number: string }) => v.number === '03');
    assert.match(v03.code, /^AUK\d{2}-03-[2-9A-HJKMNP-Z]{4}$/);
    assert.equal(v03.winnerName, null);
    assert.equal(v03.donorName, 'Darczyńca Testowy 03');
    assert.ok(!JSON.stringify(all.body).includes('donor_email') && !JSON.stringify(all.body).includes('@'), 'no email addresses on vouchers');
    assert.ok(all.body.cause.name);

    // Any confirmed lot can be printed on request; drafts and bad input are rejected.
    assert.equal((await org.post('/api/admin/vouchers', { numbers: ['01'] })).status, 200);
    assert.equal((await org.post('/api/admin/vouchers', { numbers: ['99'] })).body.error, 'lot_not_confirmed');
    assert.equal((await org.post('/api/admin/vouchers', { numbers: [] })).status, 400);
    assert.equal((await org.post('/api/admin/vouchers', { numbers: ['77'] })).status, 404);

    // Record a sold result; the reprint keeps the code and now names the winner.
    assert.equal((await bidder.post('/api/lots/03/bids', { amountGrosz: 5000, idempotencyKey: newKey() })).status, 200);
    assert.equal((await org.post('/api/admin/window/close', { confirm: 'CLOSE' })).status, 200);
    const rec = await org.req('PUT', '/api/admin/results/03', { outcome: 'sold', winnerEmail: t.people.bidders[0].email, pledgePln: 50, source: 'online' });
    assert.equal(rec.status, 200, rec.text);
    const again = await org.post('/api/admin/vouchers', { numbers: ['03'] });
    assert.equal(again.body.vouchers[0].code, v03.code);
    assert.equal(again.body.vouchers[0].winnerName, t.people.bidders[0].name);

    const auditRows = await org.get('/api/admin/audit');
    const issued = JSON.stringify(auditRows.body).match(/voucher\.issued/g) ?? [];
    assert.ok(issued.length >= numbers.length, 'each first issue is audited once');
  } finally { await t.stop(); }
});

test('voucher flag: defaults from category on create and can be changed', async () => {
  const t = await startTestApp();
  try {
    const org = await signIn(t, t.people.organizers[0].email);
    const created = await org.post('/api/admin/lots', { number: '50', category: 'service', title_pl: 'Usługa testowa' });
    assert.equal(created.status, 200, created.text);
    assert.equal(created.body.lot.voucher, true);
    const upd = await org.req('PATCH', '/api/admin/lots/50', { version: created.body.lot.version, voucher: false });
    assert.equal(upd.status, 200, upd.text);
    assert.equal(upd.body.lot.voucher, false);
    assert.equal((await org.req('PATCH', '/api/admin/lots/50', { version: upd.body.lot.version, voucher: 'yes' })).status, 400);
  } finally { await t.stop(); }
});
