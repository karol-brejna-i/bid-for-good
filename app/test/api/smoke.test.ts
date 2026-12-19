import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, newKey } from '../helpers.ts';

test('smoke: sign in, list lots, bid, organizer sees it', async () => {
  const t = await startTestApp();
  try {
    const bidder = await signIn(t, t.people.bidders[0].email, '/#lot/02');
    const lots = await bidder.get('/api/lots');
    assert.equal(lots.status, 200);
    assert.equal(lots.body.auction.phase, 'open');
    assert.equal(lots.body.lots.length, 17);
    const bid = await bidder.post('/api/lots/02/bids', { amountGrosz: 5000, idempotencyKey: newKey() });
    assert.equal(bid.status, 200, bid.text);
    const org = await signIn(t, t.people.organizers[0].email);
    const lot = await org.get('/api/admin/lots/02');
    assert.equal(lot.body.lot.highGrosz, 5000);
    assert.equal(lot.body.bids[0].email, t.people.bidders[0].email);
  } finally { await t.stop(); }
});
