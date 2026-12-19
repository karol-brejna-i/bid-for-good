import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, newKey, Client } from '../helpers.ts';

test('unauthenticated requests get 401', async () => {
  const t = await startTestApp();
  try {
    const anon = new Client(t.base);
    assert.equal((await anon.get('/api/lots')).status, 401);
    assert.equal((await anon.get('/api/lots/02')).status, 401);
    const bid = await anon.post('/api/lots/02/bids', { amountGrosz: 5000, idempotencyKey: newKey() });
    assert.equal(bid.status, 401);
    assert.equal((await anon.get('/api/admin/lots')).status, 401);
    assert.equal((await anon.get('/api/admin/exports/handoff.csv')).status, 401);
    assert.equal((await anon.get('/api/admin/audit')).status, 401);
    assert.equal((t.app.db.prepare('SELECT COUNT(*) AS n FROM bids').get() as { n: number }).n, 0);
  } finally { await t.stop(); }
});

test('drafts are hidden from participants and visible to organizers with donor fields', async () => {
  const t = await startTestApp();
  try {
    const p = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    const lots = (await p.get('/api/lots')).body.lots as any[];
    assert.equal(lots.length, 17);
    assert.ok(!lots.some((l) => l.number === '99'));
    const one = await p.get('/api/lots/99');
    assert.equal(one.status, 404);
    const adm = (await org.get('/api/admin/lots')).body.lots as any[];
    assert.equal(adm.length, 18);
    const draft = adm.find((l) => l.number === '99');
    assert.equal(draft.status, 'draft');
    assert.ok(draft.donor_name);
    assert.equal(draft.donor_email, 'auction-test-donor@' + t.cfg.allowedEmailDomain);
    assert.match(draft.donor_notes, /Notatka organizatora/);
    assert.equal((await org.get('/api/admin/lots/99')).body.lot.donor_name, draft.donor_name);
  } finally { await t.stop(); }
});

test('a withdrawn lot disappears for participants', async () => {
  const t = await startTestApp();
  try {
    const p = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await p.get('/api/lots/05')).status, 200);
    const version = (await org.get('/api/admin/lots/05')).body.lot.version;
    const w = await org.post('/api/admin/lots/05/status', { status: 'withdrawn', version });
    assert.equal(w.status, 200, w.text);
    assert.equal(w.body.lot.status, 'withdrawn');
    assert.equal((await p.get('/api/lots/05')).status, 404);
    const lots = (await p.get('/api/lots')).body.lots as any[];
    assert.equal(lots.length, 16);
    assert.ok(!lots.some((l) => l.number === '05'));
    const bid = await p.post('/api/lots/05/bids', { amountGrosz: 5000, idempotencyKey: newKey() });
    assert.equal(bid.status, 409);
    assert.equal((await org.get('/api/admin/lots/05')).body.lot.status, 'withdrawn');
  } finally { await t.stop(); }
});

test('participant payloads never contain donor data or other bidders identities', async () => {
  const t = await startTestApp();
  try {
    const a = await signIn(t, t.people.bidders[0].email);
    const b = await signIn(t, t.people.bidders[1].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await a.post('/api/lots/02/bids', { amountGrosz: 5000, idempotencyKey: newKey() })).status, 200);
    assert.equal((await b.post('/api/lots/03/bids', { amountGrosz: 5000, idempotencyKey: newKey() })).status, 200);
    // publish the draft so that its fields would be exposed if serialization leaked them
    const ver = (await org.get('/api/admin/lots/99')).body.lot.version;
    assert.equal((await org.post('/api/admin/lots/99/status', { status: 'confirmed', version: ver })).status, 200);
    const forbidden = [
      'auction-test-donor', 'Darczyńca Testowy', 'Notatka organizatora',
      ...t.people.bidders.flatMap((x) => [x.email, x.name]),
      ...t.people.organizers.map((x) => x.email),
    ];
    for (const viewer of [a, b]) {
      const bodies = [(await viewer.get('/api/lots')).text];
      for (let i = 1; i <= 17; i++) bodies.push((await viewer.get('/api/lots/' + String(i).padStart(2, '0'))).text);
      for (const text of bodies) {
        const low = text.toLowerCase();
        for (const f of forbidden) {
          if (viewer === a && f === t.people.bidders[0].email) continue; // own identity is not leaked data
          assert.ok(!low.includes(f.toLowerCase()), 'payload leaks ' + f);
        }
        // no donor-ish field names anywhere in the JSON (fixture prose may legitimately say "donor")
        const keys: string[] = [];
        const walk = (v: unknown) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } };
        walk(JSON.parse(text));
        assert.deepEqual(keys.filter((k) => /donor|notes|email/i.test(k)), [], 'donor-ish keys in payload');
      }
    }
    // the bid response is also free of identities
    const r = await b.post('/api/lots/02/bids', { amountGrosz: 6000, idempotencyKey: newKey() });
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(t.people.bidders[0].email));
    assert.ok(!/"donor/i.test(r.text));
  } finally { await t.stop(); }
});

test('participants calling organizer endpoints get 403', async () => {
  const t = await startTestApp();
  try {
    const p = await signIn(t, t.people.bidders[0].email);
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/admin/lots'],
      ['GET', '/api/admin/lots/02'],
      ['POST', '/api/admin/lots', { title_pl: 'x', title_en: 'x' }],
      ['PATCH', '/api/admin/lots/02', { version: 1, title_en: 'hacked' }],
      ['POST', '/api/admin/lots/99/status', { status: 'confirmed', version: 1 }],
      ['POST', '/api/admin/window/close', { confirm: 'CLOSE' }],
      ['POST', '/api/admin/window/pause', {}],
      ['PUT', '/api/admin/window', { closesAt: new Date(Date.now() + 1000).toISOString() }],
      ['GET', '/api/admin/window'],
      ['PUT', '/api/admin/lineup', { stage: ['05'] }],
      ['GET', '/api/admin/handoff'],
      ['GET', '/api/admin/exports/handoff.csv'],
      ['GET', '/api/admin/audit'],
    ];
    for (const [method, path, body] of calls) {
      const r = await p.req(method, path, body);
      assert.equal(r.status, 403, method + ' ' + path + ' -> ' + r.status + ' ' + r.text);
      assert.equal(r.body.error, 'organizer_only');
    }
    // nothing changed
    const st = (await p.get('/api/auction')).body;
    assert.equal(st.phase, 'open');
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await org.get('/api/admin/lots/02')).body.lot.version, 1);
    assert.equal((await org.get('/api/admin/lots/99')).body.lot.status, 'draft');
  } finally { await t.stop(); }
});

test('CSRF: missing token, foreign origin and non-JSON bodies are rejected', async () => {
  const t = await startTestApp();
  try {
    const p = await signIn(t, t.people.bidders[0].email);
    const path = '/api/lots/02/bids';
    const body = () => ({ amountGrosz: 5000, idempotencyKey: newKey() });
    const noToken = await p.req('POST', path, body(), { 'x-csrf-token': '' });
    assert.equal(noToken.status, 403);
    const wrongToken = await p.req('POST', path, body(), { 'x-csrf-token': 'not-the-token' });
    assert.equal(wrongToken.status, 403);
    const foreign = await p.req('POST', path, body(), { origin: 'http://evil.example' });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.body.error, 'bad_origin');
    const notJson = await p.req('POST', path, Buffer.from('amountGrosz=5000'), { 'content-type': 'text/plain' });
    assert.equal(notJson.status, 415);
    const form = await p.req('POST', path, Buffer.from('amountGrosz=5000'), { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(form.status, 415);
    assert.equal((t.app.db.prepare('SELECT COUNT(*) AS n FROM bids').get() as { n: number }).n, 0);
    // the same request with the right token and an allowed origin works
    const ok = await p.req('POST', path, body(), { origin: t.base });
    assert.equal(ok.status, 200, ok.text);
  } finally { await t.stop(); }
});

test('organizer publishes a draft; participants then see it; stale versions are rejected', async () => {
  const t = await startTestApp();
  try {
    const p = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await p.get('/api/lots/99')).status, 404);
    const v = (await org.get('/api/admin/lots/99')).body.lot.version;
    const pub = await org.post('/api/admin/lots/99/status', { status: 'confirmed', version: v });
    assert.equal(pub.status, 200, pub.text);
    assert.equal(pub.body.lot.status, 'confirmed');
    assert.equal(pub.body.lot.version, v + 1);
    const seen = await p.get('/api/lots/99');
    assert.equal(seen.status, 200);
    assert.equal(seen.body.lot.number, '99');
    assert.equal((await p.get('/api/lots')).body.lots.length, 18);
    assert.equal((await p.post('/api/lots/99/bids', { amountGrosz: 5000, idempotencyKey: newKey() })).status, 200);

    // optimistic concurrency
    const v2 = (await org.get('/api/admin/lots/02')).body.lot.version;
    const ok = await org.patch('/api/admin/lots/02', { version: v2, title_en: 'Edited title' });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.lot.version, v2 + 1);
    const stale = await org.patch('/api/admin/lots/02', { version: v2, title_en: 'Overwrite from stale form' });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, 'stale_version');
    assert.equal(stale.body.version, v2 + 1);
    assert.equal((await org.get('/api/admin/lots/02')).body.lot.title_en, 'Edited title');
    const staleStatus = await org.post('/api/admin/lots/02/status', { status: 'withdrawn', version: v2 });
    assert.equal(staleStatus.status, 409);
    assert.equal(staleStatus.body.error, 'stale_version');
  } finally { await t.stop(); }
});

test('donor names and notes stay out of every participant, projector and public payload, including real-looking names', async () => {
  const t = await startTestApp();
  try {
    const secret = 'Zzyzx Realdonor';
    t.app.db.prepare("UPDATE lots SET donor_name = ?, donor_notes = ? WHERE number IN ('01', '02')").run(secret, 'Notatka ' + secret);
    const p = await signIn(t, t.people.bidders[0].email);
    const org = await signIn(t, t.people.organizers[0].email);
    assert.equal((await org.post('/api/admin/projector', { number: '01' })).status, 200);
    const paths = ['/api/lots', '/api/lots/01', '/api/lots/02', '/api/projector', '/api/me', '/api/auction'];
    for (const path of paths) {
      const r = await p.get(path);
      assert.ok(!JSON.stringify(r.body).includes('Zzyzx'), 'participant ' + path + ' must not leak donor data');
    }
    const anon = await signIn(t, t.people.bidders[1].email);
    assert.ok(!JSON.stringify((await anon.get('/api/projector')).body).includes('Zzyzx'));
    assert.ok(JSON.stringify((await org.get('/api/admin/lots/01')).body).includes('Zzyzx'), 'organizer still sees the donor');
  } finally { await t.stop(); }
});
