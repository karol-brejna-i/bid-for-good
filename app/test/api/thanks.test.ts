import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, signIn, type TestApp } from '../helpers.ts';

const TRANSFER = { TRANSFER_ACCOUNT: '91999999990000000000001234', TRANSFER_RECIPIENT: 'Fundusz Demo', TRANSFER_TITLE_PREFIX: 'Aukcja demo' };

interface LotSpec { number: string; title?: string; donorName?: string | null; donorEmail?: string | null; donorUserId?: number | null; winner?: number; pledge?: number; settlement?: 'verified' | 'handed_over' | 'pending'; unsold?: boolean; noResult?: boolean }

/** Only the given lots stay confirmed; everything else is a draft. Results are written straight to the DB. */
function setup(t: TestApp, specs: LotSpec[]) {
  const db = t.app.db;
  db.exec("UPDATE lots SET status = 'draft'");
  for (const s of specs) {
    db.prepare("UPDATE lots SET status = 'confirmed', title_pl = ?, title_en = ?, donor_name = ?, donor_email = ?, donor_user_id = ? WHERE number = ?")
      .run(s.title ?? 'Fant ' + s.number, s.title ?? 'Lot ' + s.number, s.donorName ?? null, s.donorEmail ?? null, s.donorUserId ?? null, s.number);
    if (s.noResult) continue;
    const id = (db.prepare('SELECT id FROM lots WHERE number = ?').get(s.number) as { id: number }).id;
    if (s.unsold) db.prepare("INSERT INTO results (lot_id, outcome, recorded_by, recorded_at) VALUES (?, 'unsold', 1, ?)").run(id, new Date().toISOString());
    else {
      db.prepare("INSERT INTO results (lot_id, outcome, winner_user_id, pledge_grosz, source, recorded_by, recorded_at) VALUES (?, 'sold', ?, ?, 'stage', 1, ?)").run(id, s.winner ?? null, s.pledge ?? null, new Date().toISOString());
      if (s.settlement) db.prepare("INSERT INTO settlements (lot_id, status, evidence, verified_by, verified_at, handover_at) VALUES (?, ?, 'x', 1, ?, ?)").run(id, s.settlement, new Date().toISOString(), new Date().toISOString());
    }
  }
}
const W1 = 3, W2 = 4; // bidders 1 and 2 (Alicja Testowa, Marek Przykładowy)

test('organizer only', async () => {
  const t = await startTestApp();
  try {
    assert.equal((await fetch(t.base + '/api/admin/thanks')).status, 401);
    const b = await signIn(t, t.people.bidders[0].email);
    assert.equal((await b.get('/api/admin/thanks')).status, 403);
    assert.equal((await b.get('/api/admin/thanks/preview?key=winner:3')).status, 403);
    assert.equal((await b.post('/api/admin/thanks/send', { key: 'winner:3', email: 'a@b.pl' })).status, 403);
  } finally { await t.stop(); }
});

test('winners are grouped; due excludes verified lots; lots without result reported', async () => {
  const t = await startTestApp();
  try {
    setup(t, [
      { number: '07', winner: W1, pledge: 12000, donorName: 'D1' },
      { number: '09', winner: W1, pledge: 25000, settlement: 'verified', donorName: 'D2' },
      { number: '10', winner: W2, pledge: 5050, settlement: 'pending', donorName: 'D3' },
      { number: '11', noResult: true, donorName: 'D4' },
    ]);
    const org = await signIn(t, t.people.organizers[0].email);
    const r = await org.get('/api/admin/thanks');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.auctionTotalGrosz, 42050);
    assert.equal(r.body.allowedEmailDomain, 'example.com');
    assert.deepEqual(r.body.problems.lotsWithoutResult, ['11']);
    assert.equal(r.body.winners.length, 2);
    const a = r.body.winners.find((w: any) => w.key === 'winner:' + W1);
    assert.equal(a.name, 'Alicja Testowa');
    assert.equal(a.suggestedEmail, t.people.bidders[0].email);
    assert.equal(a.emailSource, 'account');
    assert.deepEqual(a.lots.map((l: any) => [l.number, l.pledgeGrosz, l.paid, l.outcome]), [['07', 12000, false, 'sold'], ['09', 25000, true, 'sold']]);
    assert.equal(a.totalGrosz, 37000);
    assert.equal(a.dueGrosz, 12000);
    assert.equal(a.lastSent, null);
    assert.equal(r.body.winners.find((w: any) => w.key === 'winner:' + W2).dueGrosz, 5050);
  } finally { await t.stop(); }
});

test('donors: union-find grouping and email suggestion priority', async () => {
  const t = await startTestApp();
  try {
    const b3 = t.people.bidders[2]; // Joanna Fikcyjna
    setup(t, [
      // email on one lot + same name (different case/spacing) on another -> one recipient
      { number: '03', winner: W1, pledge: 30000, donorName: 'Dana Sample', donorEmail: 'Dana@Example.com' },
      { number: '16', unsold: true, donorName: '  dana   SAMPLE ' },
      // linked account beats lot email
      { number: '04', winner: W1, pledge: 1000, donorName: 'x', donorUserId: 5, donorEmail: 'other@example.com' },
      // unique name match with a user
      { number: '05', winner: W2, pledge: 2000, donorName: 'Paweł Wzorcowy' },
      // ambiguous name
      { number: '06', winner: W2, pledge: 2000, donorName: 'Marek Dwa' },
      // no donor at all
      { number: '08', winner: W2, pledge: 2000 },
    ]);
    t.app.db.prepare("INSERT INTO users (email, display_name, created_at) VALUES ('m1@example.com', 'Marek Dwa', 'x'), ('m2@example.com', 'marek dwa', 'x')").run();
    const org = await signIn(t, t.people.organizers[0].email);
    const r = await org.get('/api/admin/thanks');
    const d = r.body.donors as any[];
    assert.deepEqual(r.body.problems.lotsWithoutDonor, ['08']);
    assert.equal(d.length, 4);
    const ad = d.find((x) => x.key === 'donor:03,16');
    assert.ok(ad);
    assert.equal(ad.suggestedEmail, 'Dana@Example.com');
    assert.equal(ad.emailSource, 'lot');
    assert.equal(ad.totalGrosz, 30000);
    assert.deepEqual(ad.lots.map((l: any) => [l.number, l.outcome, l.pledgeGrosz]), [['03', 'sold', 30000], ['16', 'unsold', null]]);
    assert.equal(ad.dueGrosz, 0);
    const acc = d.find((x) => x.key === 'donor:04');
    assert.equal(acc.suggestedEmail, b3.email); assert.equal(acc.emailSource, 'account'); assert.equal(acc.name, 'Joanna Fikcyjna');
    const nm = d.find((x) => x.key === 'donor:05');
    assert.equal(nm.suggestedEmail, t.people.bidders[3].email); assert.equal(nm.emailSource, 'name_match');
    const amb = d.find((x) => x.key === 'donor:06');
    assert.equal(amb.suggestedEmail, null); assert.equal(amb.emailSource, null);
    // sorted by name
    const names = d.map((x) => x.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'pl')));
  } finally { await t.stop(); }
});

test('preview: bilingual, escaped HTML, reminder and transfer lines for unpaid lots only', async () => {
  const t = await startTestApp(TRANSFER);
  try {
    setup(t, [
      { number: '07', winner: W1, pledge: 12000, donorName: 'D1', title: 'Juice' },
      { number: '09', winner: W1, pledge: 25000, settlement: 'verified', donorName: 'D2', title: 'Cake <3 on order' },
      { number: '10', winner: W2, pledge: 5000, settlement: 'handed_over', donorName: 'D3' },
    ]);
    const org = await signIn(t, t.people.organizers[0].email);
    const p = await org.get('/api/admin/thanks/preview?key=winner:' + W1 + '&email=' + encodeURIComponent('edited@example.com'));
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.to, 'edited@example.com');
    assert.match(p.body.subject, /^Gratulacje!.* \/ Congratulations/);
    assert.match(p.body.text, /^Cześć!$/m);
    assert.match(p.body.text, /Gratulacje! Na aukcji charytatywnej zdobywasz:/);
    assert.ok(!p.body.text.includes('Odbiór') && !p.body.text.includes('Pickup'));
    assert.match(p.body.text, /Hi Alicja,/);
    assert.match(p.body.text, /Delikatne przypomnienie o wpłacie/);
    assert.match(p.body.text, /A gentle reminder about your donation/);
    assert.match(p.body.text, /#07 Juice: 120 zł/);
    assert.match(p.body.text, /#07 Juice: PLN 120/);
    assert.match(p.body.text, /Razem: 370 zł/);
    assert.match(p.body.text, /Cake <3 on order/);
    assert.match(p.body.text, /Aukcja demo, nr 07/);
    assert.ok(!p.body.text.includes('nr 09'));
    assert.match(p.body.text, /91 9999 9999 0000 0000 0000 1234/);
    assert.match(p.body.html, /Cake &lt;3 on order/);
    assert.ok(!p.body.html.includes('<3'));
    assert.match(p.body.html, /<a href=/);
    assert.equal(p.body.to, 'edited@example.com');
    // default to = suggested
    const p2 = await org.get('/api/admin/thanks/preview?key=winner:' + W1);
    assert.equal(p2.body.to, t.people.bidders[0].email);
    // everything paid: no reminder block
    const paid = await org.get('/api/admin/thanks/preview?key=winner:' + W2);
    assert.ok(!paid.body.text.includes('Delikatne przypomnienie'));
    assert.ok(!paid.body.text.includes('gentle reminder'));
    assert.match(paid.body.text, /Twoja wpłata jest już potwierdzona/);
    assert.match(paid.body.text, /already verified/);
    assert.equal((await org.get('/api/admin/thanks/preview?key=winner:999')).status, 404);
  } finally { await t.stop(); }
});

test('no transfer block when the bank transfer is not configured; donor preview', async () => {
  const t = await startTestApp();
  try {
    setup(t, [
      { number: '07', winner: W1, pledge: 12000, donorName: 'Dana Sample', title: 'Juice' },
      { number: '16', unsold: true, donorName: 'Dana Sample', title: 'Chair' },
    ]);
    const org = await signIn(t, t.people.organizers[0].email);
    const w = await org.get('/api/admin/thanks/preview?key=winner:' + W1);
    assert.ok(!w.body.text.includes('Numer konta'));
    assert.match(w.body.text, /Benevity/);
    assert.ok(!w.body.text.includes('Pytania?'));
    const d = await org.get('/api/admin/thanks/preview?key=donor:07,16');
    assert.match(d.body.subject, /Dziękujemy za Twój fant.* \/ Thank you for your gift/);
    assert.match(d.body.text, /Oto jak poszły:/);
    assert.match(d.body.text, /#07 Juice: wylicytowany za 120 zł/);
    assert.match(d.body.text, /#16 Chair: tym razem bez nabywcy/);
    assert.match(d.body.text, /#16 Chair: not sold this time/);
    assert.match(d.body.text, /Bidders pledged PLN 120 for your lots/);
    assert.equal(d.body.to, null);
    const orgEmail = t.people.organizers[0].email;
    t.app.db.prepare('UPDATE users SET contact = 1 WHERE email = ?').run(orgEmail);
    // Contacts appear in the winner mail only (the donor mail has no contacts line).
    const c = await org.get('/api/admin/thanks/preview?key=winner:' + W1);
    // A payment is due: the contacts appear as the address for the payment confirmation, not as a separate questions line.
    assert.match(c.body.text, /prześlij, proszę, potwierdzenie .* do organizatorów: /);
    assert.match(c.body.text, /please email the confirmation .* to the organizers: /);
    assert.ok(!c.body.text.includes('Pytania?'));
    assert.ok(!c.body.text.includes('mailto:'));
    assert.equal(c.body.text.split(orgEmail).length - 1, 2); // once in the PL block, once in the EN block
    const dc = await org.get('/api/admin/thanks/preview?key=donor:07,16');
    assert.ok(!dc.body.text.includes('Pytania?') && !dc.body.text.includes('Co dalej'));
    assert.match(dc.body.text, /Dziękujemy za fanty przekazane/);
  } finally { await t.stop(); }
});

test('send: outbox, thanks_mails row, audit; second send skipped; resend; previous address', async () => {
  const t = await startTestApp();
  try {
    setup(t, [{ number: '07', winner: W1, pledge: 12000, donorName: 'D1' }]);
    const org = await signIn(t, t.people.organizers[0].email);
    const key = 'winner:' + W1;
    const s = await org.post('/api/admin/thanks/send', { key, email: '  edited@example.com ' });
    assert.equal(s.status, 200, s.text);
    assert.equal(s.body.status, 'sent'); assert.equal(s.body.email, 'edited@example.com');
    const out = t.app.mailer.entries!.filter((e) => e.to === 'edited@example.com');
    assert.equal(out.length, 1);
    assert.match(out[0].subject, / \/ /);
    assert.match(out[0].text, /^Cześć!$/m); assert.match(out[0].text, /Hi Alicja/);
    const rows = t.app.db.prepare('SELECT * FROM thanks_mails').all() as any[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent'); assert.equal(rows[0].recipient_key, key); assert.equal(rows[0].kind, 'winner');
    assert.deepEqual(JSON.parse(rows[0].lots), ['07']);
    assert.equal(rows[0].provider, 'outbox');
    assert.ok(!Object.values(rows[0]).some((v) => typeof v === 'string' && v.includes('Cześć')));
    const au = t.app.db.prepare("SELECT * FROM audit_log WHERE action = 'thanks.sent'").all() as any[];
    assert.equal(au.length, 1); assert.equal(au[0].entity, 'thanks'); assert.equal(au[0].entity_id, key);
    assert.equal(JSON.parse(au[0].data).email, 'edited@example.com');

    const again = await org.post('/api/admin/thanks/send', { key, email: 'edited@example.com' });
    assert.equal(again.body.status, 'skipped');
    assert.equal(t.app.mailer.entries!.filter((e) => e.to === 'edited@example.com').length, 1);

    const re = await org.post('/api/admin/thanks/send', { key, email: 'edited@example.com', resend: true });
    assert.equal(re.body.status, 'sent');
    assert.equal(t.app.mailer.entries!.filter((e) => e.to === 'edited@example.com').length, 2);

    const list = await org.get('/api/admin/thanks');
    const w = list.body.winners[0];
    assert.equal(w.suggestedEmail, 'edited@example.com'); assert.equal(w.emailSource, 'previous');
    assert.equal(w.lastSent.email, 'edited@example.com'); assert.equal(w.lastSent.byName, 'Iga Pokazowa');
    assert.equal(w.lastFailure, null);
  } finally { await t.stop(); }
});

test('send validation, unknown key and failure recording', async () => {
  const t = await startTestApp();
  try {
    setup(t, [{ number: '07', winner: W1, pledge: 12000, donorName: 'D1' }]);
    const org = await signIn(t, t.people.organizers[0].email);
    const key = 'winner:' + W1;
    for (const email of ['nope', 'a@b', 'a b@c.pl', '', undefined]) {
      const r = await org.post('/api/admin/thanks/send', { key, email });
      assert.equal(r.status, 400); assert.equal(r.body.error, 'invalid_field'); assert.equal(r.body.field, 'email');
    }
    const unk = await org.post('/api/admin/thanks/send', { key: 'winner:999', email: 'a@b.pl' });
    assert.equal(unk.status, 404); assert.equal(unk.body.error, 'recipient_not_found');
    assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM thanks_mails').get()!.n, 0);

    // Mailer failure: 503, a failed row, shown as lastFailure
    const orig = t.app.mailer.send;
    t.app.mailer.send = async () => { throw Object.assign(new Error('boom'), { responseCode: 550, response: '550 rejected' }); };
    const f = await org.post('/api/admin/thanks/send', { key, email: 'x@example.com' });
    t.app.mailer.send = orig;
    assert.equal(f.status, 503); assert.equal(f.body.error, 'mail_unavailable');
    const row = t.app.db.prepare('SELECT status, error FROM thanks_mails').get() as any;
    assert.equal(row.status, 'failed'); assert.match(row.error, /550/);
    assert.equal(t.app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'thanks.failed'").get()!.n, 1);
    const w = (await org.get('/api/admin/thanks')).body.winners[0];
    assert.equal(w.lastSent, null); assert.equal(w.lastFailure.email, 'x@example.com');
    // A failure does not count as sent: next send goes out.
    assert.equal((await org.post('/api/admin/thanks/send', { key, email: 'x@example.com' })).body.status, 'sent');
  } finally { await t.stop(); }
});

test('concurrent send for the same key: 409 send_in_progress', async () => {
  const t = await startTestApp();
  try {
    setup(t, [{ number: '07', winner: W1, pledge: 12000, donorName: 'D1' }]);
    const org = await signIn(t, t.people.organizers[0].email);
    const orig = t.app.mailer.send.bind(t.app.mailer);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    t.app.mailer.send = async (m) => { await gate; return orig(m); };
    const first = org.post('/api/admin/thanks/send', { key: 'winner:' + W1, email: 'a@example.com' });
    await new Promise((r) => setTimeout(r, 100));
    const second = await org.post('/api/admin/thanks/send', { key: 'winner:' + W1, email: 'a@example.com' });
    assert.equal(second.status, 409); assert.equal(second.body.error, 'send_in_progress');
    release();
    assert.equal((await first).body.status, 'sent');
    t.app.mailer.send = orig;
  } finally { await t.stop(); }
});

test('override: save, effective preview, validation, identical text clears, delete, stale flag', async () => {
  const t = await startTestApp();
  try {
    setup(t, [{ number: '07', winner: W1, pledge: 12000, donorName: 'D1' }]);
    const org = await signIn(t, t.people.organizers[0].email);
    const key = 'winner:' + W1;
    const url = '/api/admin/thanks/override';
    const gen = (await org.get('/api/admin/thanks/preview?key=' + key)).body;
    assert.equal(gen.edited, null);
    assert.deepEqual(gen.generated.text, gen.text);

    assert.equal((await org.put(url, { key: 'winner:999', subject: 's', text: 't' })).status, 404);
    for (const subject of ['', '   ', 'a\nb', 'x'.repeat(301)]) {
      const r = await org.put(url, { key, subject, text: 'ok' });
      assert.equal(r.status, 400); assert.equal(r.body.error, 'invalid_field'); assert.equal(r.body.field, 'subject');
    }
    for (const text of ['', '  \n ', 'x'.repeat(20001)]) {
      const r = await org.put(url, { key, subject: 's', text });
      assert.equal(r.status, 400); assert.equal(r.body.field, 'text');
    }

    const body = gen.text + '\n\nP.S. I <3 you, see https://example.com/x?a=1&b=2, or mail a@example.com.';
    const s = await org.put(url, { key, subject: 'My subject', text: body });
    assert.equal(s.status, 200, s.text);
    assert.equal(s.body.edited.stale, false); assert.equal(s.body.edited.byName, 'Iga Pokazowa');
    const p = (await org.get('/api/admin/thanks/preview?key=' + key)).body;
    assert.equal(p.subject, 'My subject'); assert.equal(p.text, body);
    assert.equal(p.generated.subject, gen.subject); assert.equal(p.generated.text, gen.text);
    assert.match(p.html, /I &lt;3 you/);
    assert.ok(!p.html.includes('<3'));
    assert.match(p.html, /<a href="https:\/\/example\.com\/x\?a=1&amp;b=2"/);
    assert.match(p.html, /<a href="mailto:a@example\.com"/);
    const list = (await org.get('/api/admin/thanks')).body;
    assert.equal(list.winners[0].edited.stale, false);
    assert.deepEqual(list.contacts, []);

    // data changes after the edit -> stale
    const lotId = (t.app.db.prepare("SELECT id FROM lots WHERE number = '07'").get() as { id: number }).id;
    t.app.db.prepare("INSERT INTO settlements (lot_id, status, evidence, verified_by, verified_at) VALUES (?, 'verified', 'x', 1, ?)").run(lotId, new Date().toISOString());
    assert.equal((await org.get('/api/admin/thanks')).body.winners[0].edited.stale, true);
    assert.equal((await org.get('/api/admin/thanks/preview?key=' + key)).body.edited.stale, true);

    // audit has no body
    const au = t.app.db.prepare("SELECT data FROM audit_log WHERE action = 'thanks.override_saved'").all() as any[];
    assert.equal(au.length, 1); assert.deepEqual(JSON.parse(au[0].data), { key });

    // delete is idempotent
    const gen2 = (await org.get('/api/admin/thanks/preview?key=' + key)).body.generated;
    assert.deepEqual((await org.req('DELETE', url + '?key=' + key)).body, { edited: null });
    assert.deepEqual((await org.req('DELETE', url + '?key=' + key)).body, { edited: null });
    assert.equal((await org.get('/api/admin/thanks/preview?key=' + key)).body.edited, null);
    assert.equal(t.app.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'thanks.override_cleared'").get()!.n, 1);
    assert.equal((await org.req('DELETE', url + '?key=nope')).status, 404);

    // saving the generated text clears the override
    await org.put(url, { key, subject: 'Other', text: 'Other' });
    const same = await org.put(url, { key, subject: gen2.subject, text: gen2.text });
    assert.equal(same.status, 200); assert.equal(same.body.edited, null);
    assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM thanks_overrides').get()!.n, 0);
  } finally { await t.stop(); }
});

test('override: send uses the edited mail, records edited, guards overrideAt; participants are refused', async () => {
  const t = await startTestApp();
  try {
    setup(t, [{ number: '07', winner: W1, pledge: 12000, donorName: 'D1' }]);
    const org = await signIn(t, t.people.organizers[0].email);
    const b = await signIn(t, t.people.bidders[0].email);
    assert.equal((await b.put('/api/admin/thanks/override', { key: 'winner:' + W1, subject: 's', text: 't' })).status, 403);
    assert.equal((await b.req('DELETE', '/api/admin/thanks/override?key=winner:' + W1)).status, 403);
    const key = 'winner:' + W1;
    const text = 'Hello <3\n\nSee https://example.com/pay for more.';
    const saved = await org.put('/api/admin/thanks/override', { key, subject: 'Edited subject', text });
    const at = saved.body.edited.at;

    const stale = await org.post('/api/admin/thanks/send', { key, email: 'e@example.com', overrideAt: '2000-01-01T00:00:00.000Z' });
    assert.equal(stale.status, 409); assert.equal(stale.body.error, 'override_changed');
    const none = await org.post('/api/admin/thanks/send', { key, email: 'e@example.com', overrideAt: null });
    assert.equal(none.status, 409);
    assert.equal(t.app.mailer.entries!.filter((e) => e.to === 'e@example.com').length, 0);
    assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM thanks_mails').get()!.n, 0);

    const ok = await org.post('/api/admin/thanks/send', { key, email: 'e@example.com', overrideAt: at });
    assert.equal(ok.body.status, 'sent', ok.text);
    const out = t.app.mailer.entries!.filter((e) => e.to === 'e@example.com');
    assert.equal(out.length, 1);
    assert.equal(out[0].subject, 'Edited subject'); assert.equal(out[0].text, text);
    assert.match(out[0].html!, /Hello &lt;3/); assert.ok(!out[0].html!.includes('<3'));
    assert.match(out[0].html!, /<a href="https:\/\/example\.com\/pay"/);
    assert.equal((t.app.db.prepare('SELECT edited FROM thanks_mails').get() as any).edited, 1);
    const au = JSON.parse((t.app.db.prepare("SELECT data FROM audit_log WHERE action = 'thanks.sent'").get() as any).data);
    assert.equal(au.edited, true);
    assert.ok(!Object.values(t.app.db.prepare('SELECT * FROM audit_log').all().map((r: any) => r.data)).some((d) => String(d).includes('Hello')));

    // not edited: edited = 0, overrideAt null accepted
    await org.req('DELETE', '/api/admin/thanks/override?key=' + key);
    const plain = await org.post('/api/admin/thanks/send', { key, email: 'e@example.com', resend: true, overrideAt: null });
    assert.equal(plain.body.status, 'sent');
    assert.equal((t.app.db.prepare('SELECT edited FROM thanks_mails ORDER BY id DESC LIMIT 1').get() as any).edited, 0);
  } finally { await t.stop(); }
});

test('override: stale override is refused by the server; re-saving clears staleness; overrideAt is strict', async () => {
  const t = await startTestApp();
  try {
    setup(t, [{ number: '07', winner: W1, pledge: 12000, donorName: 'D1' }]);
    const org = await signIn(t, t.people.organizers[0].email);
    const key = 'winner:' + W1;
    const send = (extra: Record<string, unknown>) => org.post('/api/admin/thanks/send', { key, email: 'e@example.com', ...extra });
    const outbox = () => t.app.mailer.entries!.filter((e) => e.to === 'e@example.com').length;
    const rows = () => Number(t.app.db.prepare('SELECT COUNT(*) AS n FROM thanks_mails').get()!.n);

    const saved = await org.put('/api/admin/thanks/override', { key, subject: 'Edited', text: 'Edited text' });
    const at = saved.body.edited.at;
    // overrideAt missing while an override exists
    const missing = await send({});
    assert.equal(missing.status, 409); assert.equal(missing.body.error, 'override_changed');

    // data changes after the edit -> stale
    const lotId = (t.app.db.prepare("SELECT id FROM lots WHERE number = '07'").get() as { id: number }).id;
    t.app.db.prepare("INSERT INTO settlements (lot_id, status, evidence, verified_by, verified_at) VALUES (?, 'verified', 'x', 1, ?)").run(lotId, new Date().toISOString());
    const refused = await send({ overrideAt: at });
    assert.equal(refused.status, 409); assert.equal(refused.body.error, 'override_stale');
    assert.equal(outbox(), 0); assert.equal(rows(), 0);

    // re-saving refreshes the hash; the send then works with the new overrideAt
    await new Promise((r) => setTimeout(r, 5));
    const again = await org.put('/api/admin/thanks/override', { key, subject: 'Edited', text: 'Edited text' });
    assert.equal(again.body.edited.stale, false);
    const ok = await send({ overrideAt: again.body.edited.at });
    assert.equal(ok.body.status, 'sent', ok.text);
    assert.equal(outbox(), 1); assert.equal(rows(), 1);

    // no override: a non-null overrideAt is refused, null/missing accepted
    await org.req('DELETE', '/api/admin/thanks/override?key=' + key);
    const bad = await send({ resend: true, overrideAt: at });
    assert.equal(bad.status, 409); assert.equal(bad.body.error, 'override_changed');
    assert.equal(outbox(), 1);
    assert.equal((await send({ resend: true })).body.status, 'sent');
    assert.equal(outbox(), 2);
  } finally { await t.stop(); }
});
