import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp } from '../helpers.ts';
import { UNKNOWN_IDENTITY } from '../../src/version.ts';

const SHA = '3e6933a8eb6a0123456789abcdef0123456789ab';

test('GET /api/version reports the passed identity, unauthenticated', async () => {
  const t = await startTestApp({}, { build: { tag: 'v0.1.0', commit: SHA, dirty: false } });
  try {
    const r = await fetch(t.base + '/api/version');
    assert.equal(r.status, 200);
    assert.ok(r.headers.get('content-type')!.startsWith('application/json'));
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const body = await r.json();
    assert.deepEqual(Object.keys(body), ['tag', 'commit', 'dirty']);
    assert.deepEqual(body, { tag: 'v0.1.0', commit: SHA, dirty: false });
    const h = await fetch(t.base + '/api/health').then((x) => x.json());
    assert.equal(h.ok, true);
    assert.equal(typeof h.time, 'string');
  } finally { await t.stop(); }
});

test('GET /api/version: untagged and unknown identities', async () => {
  const a = await startTestApp({}, { build: { tag: null, commit: SHA, dirty: false } });
  const b = await startTestApp();
  try {
    assert.deepEqual(await fetch(a.base + '/api/version').then((x) => x.json()), { tag: null, commit: SHA, dirty: false });
    assert.deepEqual(await fetch(b.base + '/api/version').then((x) => x.json()), UNKNOWN_IDENTITY);
    assert.deepEqual(Object.keys(await fetch(b.base + '/api/version').then((x) => x.json())), ['tag', 'commit', 'dirty']);
  } finally { await a.stop(); await b.stop(); }
});
