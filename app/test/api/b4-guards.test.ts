import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from '../helpers.ts';
import { mayResetActivity, realBidCount } from '../../src/domain/production.ts';
import { upsertUser } from '../../src/auth/users.ts';

const no = { production: false, force: false };

test('mayResetActivity: development and test are always ok', () => {
  assert.deepEqual(mayResetActivity('development', no, 0), { ok: true });
  assert.deepEqual(mayResetActivity('test', no, 99), { ok: true });
});

test('mayResetActivity: production needs --production, then --force when real bids exist', () => {
  const a = mayResetActivity('production', no, 0);
  assert.equal(a.ok, false);
  assert.match((a as any).reason, /--production/);
  assert.equal(mayResetActivity('production', { production: false, force: true }, 0).ok, false);
  assert.deepEqual(mayResetActivity('production', { production: true, force: false }, 0), { ok: true });
  const b = mayResetActivity('production', { production: true, force: false }, 3);
  assert.equal(b.ok, false);
  assert.match((b as any).reason, /3 bid/);
  assert.deepEqual(mayResetActivity('production', { production: true, force: true }, 3), { ok: true });
});

test('realBidCount ignores synthetic bidders and counts real accounts', async () => {
  const t = await startTestApp();
  try {
    const db = t.app.db;
    const lot = db.prepare('SELECT id FROM lots ORDER BY id LIMIT 1').get() as { id: number };
    const syn = db.prepare('SELECT id FROM users WHERE synthetic = 1 LIMIT 1').get() as { id: number };
    const ins = db.prepare('INSERT INTO bids (lot_id, user_id, amount_grosz, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?)');
    assert.equal(realBidCount(db), 0);
    ins.run(lot.id, syn.id, 5000, 'k1', new Date().toISOString());
    assert.equal(realBidCount(db), 0);
    const real = upsertUser(db, 'real.person@example.com');
    assert.equal(real.synthetic ? 1 : 0, 0);
    ins.run(lot.id, real.id, 6000, 'k2', new Date().toISOString());
    assert.equal(realBidCount(db), 1);
  } finally { await t.stop(); }
});
