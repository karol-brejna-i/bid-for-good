import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestApp, signIn, newKey } from '../helpers.ts';
import { importLots } from '../../src/domain/import.ts';
import { HttpError } from '../../src/domain/errors.ts';

const lot = (n: string, extra: Record<string, unknown> = {}) => ({
  number: n, title_pl: 'Tytuł ' + n, title_en: 'Title ' + n, category: 'item', description_pl: 'Opis', description_en: 'Desc',
  fulfillment_pl: 'Wydanie', fulfillment_en: 'Handover', image: 'lots/' + n + '.webp', sample: false, opening_price_pln: null, donor_name: 'Donor ' + n, ...extra,
});

function folder(lots: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'import-'));
  mkdirSync(join(dir, 'lots'));
  const mk = (ls: Record<string, unknown>[]) => { for (const l of ls) if (l.image && !String(l.image).includes('missing') && !String(l.image).includes('..') && !existsSync(join(dir, String(l.image)))) writeFileSync(join(dir, String(l.image)), Buffer.from('img-' + l.number)); };
  const write = (ls: Record<string, unknown>[]) => { mk(ls); writeFileSync(join(dir, 'fixtures.json'), JSON.stringify({ categories: [{ key: 'item', pl: 'Fant', en: 'Item' }], lots: ls, ...extra })); };
  mk(lots); write(lots);
  return { dir, write, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const count = (db: any, sql: string) => (db.prepare(sql).get() as { n: number }).n;
const rejects = (fn: () => unknown) => { try { fn(); } catch (e) { assert.ok(e instanceof HttpError && e.code === 'import_invalid'); return e.details.errors as string[]; } assert.fail('expected import_invalid'); };

test('dry run writes nothing; first import creates; second is unchanged; edits are updates', async () => {
  const t = await startTestApp();
  const f = folder([lot('70'), lot('71')]);
  try {
    const db = t.app.db;
    const lotsBefore = count(db, 'SELECT COUNT(*) AS n FROM lots'), auditBefore = count(db, 'SELECT COUNT(*) AS n FROM audit_log');
    const dry = importLots(db, t.app.storage, f.dir, { dryRun: true });
    assert.deepEqual(dry.created, ['70', '71']);
    assert.equal(dry.dryRun, true);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM lots'), lotsBefore);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM audit_log'), auditBefore);
    assert.equal(t.app.storage.get('lots/70.webp'), null);

    const r1 = importLots(db, t.app.storage, f.dir);
    assert.deepEqual(r1.created, ['70', '71']);
    assert.deepEqual(r1.images, ['lots/70.webp', 'lots/71.webp']);
    assert.ok(r1.notInFolder.includes('02'));
    assert.equal((db.prepare("SELECT status FROM lots WHERE number = '70'").get() as { status: string }).status, 'confirmed');
    assert.deepEqual(t.app.storage.get('lots/70.webp')!.data, Buffer.from('img-70'));
    const a = db.prepare("SELECT data FROM audit_log WHERE action = 'lots.imported'").all() as { data: string }[];
    assert.equal(a.length, 1);
    assert.equal(JSON.parse(a[0].data).created, 2);

    const auditMid = count(db, 'SELECT COUNT(*) AS n FROM audit_log');
    const r2 = importLots(db, t.app.storage, f.dir);
    assert.deepEqual([r2.created, r2.updated, r2.images], [[], [], []]);
    assert.deepEqual(r2.unchanged, ['70', '71']);

    f.write([lot('70', { title_en: 'Edited' }), lot('71')]);
    const r3 = importLots(db, t.app.storage, f.dir);
    assert.deepEqual(r3.updated, ['70']);
    assert.deepEqual(r3.unchanged, ['71']);
    assert.equal((db.prepare("SELECT title_en FROM lots WHERE number = '70'").get() as { title_en: string }).title_en, 'Edited');
    assert.ok(auditMid < count(db, 'SELECT COUNT(*) AS n FROM audit_log'));

    // Changed image bytes are re-copied.
    writeFileSync(join(f.dir, 'lots/71.webp'), Buffer.from('new'));
    assert.deepEqual(importLots(db, t.app.storage, f.dir).images, ['lots/71.webp']);
  } finally { f.done(); await t.stop(); }
});

test('sample flag follows the fixtures; settings written only when changed; mode and stage untouched', async () => {
  const t = await startTestApp();
  const f = folder([lot('70', { sample: true }), lot('71', { sample: false }), lot('02', { sample: false })], { cause: { name: 'X' } });
  try {
    const db = t.app.db;
    importLots(db, t.app.storage, f.dir);
    const s = (n: string) => (db.prepare('SELECT sample FROM lots WHERE number = ?').get(n) as { sample: number }).sample;
    assert.deepEqual([s('70'), s('71'), s('02')], [1, 0, 0]);
    const l2 = db.prepare("SELECT mode, stage_order, status FROM lots WHERE number = '02'").get() as any;
    assert.deepEqual({ ...l2 }, { mode: 'stage', stage_order: 1, status: 'confirmed' });
    assert.equal((db.prepare("SELECT value FROM settings WHERE key = 'content.cause'").get() as { value: string }).value, '{"name":"X"}');
    f.write([lot('70', { sample: false }), lot('71', { sample: true })]);
    importLots(db, t.app.storage, f.dir);
    assert.deepEqual([s('70'), s('71')], [0, 1]);
  } finally { f.done(); await t.stop(); }
});

test('opening price is kept when the lot has bids, with a warning; no users are created', async () => {
  const t = await startTestApp();
  const f = folder([lot('02', { opening_price_pln: 77 })]);
  try {
    const db = t.app.db;
    const bidder = await signIn(t, t.people.bidders[0].email);
    const bid = await bidder.post('/api/lots/02/bids', { amountGrosz: 5000, idempotencyKey: newKey() });
    assert.equal(bid.status, 200, bid.text);
    const price = () => (db.prepare("SELECT opening_price_grosz AS p FROM lots WHERE number = '02'").get() as { p: number | null }).p;
    const before = price();
    const users = count(db, 'SELECT COUNT(*) AS n FROM users'), bids = count(db, 'SELECT COUNT(*) AS n FROM bids');
    const r = importLots(db, t.app.storage, f.dir);
    assert.equal(price(), before);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /lot 02/);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM users'), users);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM bids'), bids);
    // Without bids the price does change.
    f.write([lot('70', { opening_price_pln: 12.5 })]);
    importLots(db, t.app.storage, f.dir);
    f.write([lot('70', { opening_price_pln: 20 })]);
    importLots(db, t.app.storage, f.dir);
    assert.equal((db.prepare("SELECT opening_price_grosz AS p FROM lots WHERE number = '70'").get() as { p: number }).p, 2000);
  } finally { f.done(); await t.stop(); }
});

test('validation errors are all listed and nothing is written', async () => {
  const t = await startTestApp();
  const f = folder([lot('70')]);
  try {
    const db = t.app.db;
    f.write([lot('70'), lot('70'), lot('7x', { image: null }), lot('72', { title_pl: '', image: null }), lot('73', { category: 'nope', image: null }), lot('74', { image: 'lots/missing.webp' }), lot('75', { image: '../x.webp' })]);
    const before = count(db, 'SELECT COUNT(*) AS n FROM lots'), audits = count(db, 'SELECT COUNT(*) AS n FROM audit_log');
    const errs = rejects(() => importLots(db, t.app.storage, f.dir));
    assert.equal(errs.length, 6, errs.join('\n'));
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM lots'), before);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM audit_log'), audits);
    assert.equal(t.app.storage.get('lots/70.webp'), null);
    rmSync(join(f.dir, 'fixtures.json'));
    rejects(() => importLots(db, t.app.storage, f.dir));
  } finally { f.done(); await t.stop(); }
});

test('the standalone demo catalog passes import validation in dry run', async () => {
  const t = await startTestApp();
  try {
    const dir = join(import.meta.dirname, '..', '..', 'seed');
    assert.ok(existsSync(join(dir, 'fixtures.json')));
    const lotsBefore = count(t.app.db, 'SELECT COUNT(*) AS n FROM lots');
    const r = importLots(t.app.db, t.app.storage, dir, { dryRun: true });
    assert.equal(r.created.length + r.updated.length + r.unchanged.length, JSON.parse(readFileSync(join(dir, 'fixtures.json'), 'utf8')).lots.length);
    assert.equal(count(t.app.db, 'SELECT COUNT(*) AS n FROM lots'), lotsBefore);
  } finally { await t.stop(); }
});

test('voucher: defaults by category, explicit values honoured, re-import without the field keeps organizer choice', async () => {
  const t = await startTestApp();
  const cats = { categories: [{ key: 'item', pl: 'Fant', en: 'Item' }, { key: 'service', pl: 'Usługa', en: 'Service' }] };
  const f = folder([lot('80'), lot('81', { category: 'service' }), lot('82', { voucher: true }), lot('83', { category: 'service', voucher: false })], cats);
  try {
    const db = t.app.db;
    const v = (n: string) => (db.prepare('SELECT voucher FROM lots WHERE number = ?').get(n) as { voucher: number }).voucher;
    importLots(db, t.app.storage, f.dir);
    assert.deepEqual(['80', '81', '82', '83'].map(v), [0, 1, 1, 0]);

    // organizer changes two lots; a re-import that does not mention voucher leaves them alone
    db.prepare("UPDATE lots SET voucher = 1 WHERE number = '80'").run();
    db.prepare("UPDATE lots SET voucher = 0 WHERE number = '81'").run();
    f.write([lot('80'), lot('81', { category: 'service' })]);
    const r = importLots(db, t.app.storage, f.dir);
    assert.deepEqual(r.updated, []);
    assert.deepEqual(r.unchanged, ['80', '81']);
    assert.deepEqual([v('80'), v('81')], [1, 0]);

    // an explicit value wins again, and counts as a change
    f.write([lot('80', { voucher: false }), lot('81', { category: 'service', voucher: true })]);
    const r2 = importLots(db, t.app.storage, f.dir);
    assert.deepEqual(r2.updated, ['80', '81']);
    assert.deepEqual([v('80'), v('81')], [0, 1]);
    assert.deepEqual(importLots(db, t.app.storage, f.dir).updated, []);
  } finally { f.done(); await t.stop(); }
});
