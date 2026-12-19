// Lot import: upserts the content of lots from a folder (fixtures.json + lots/ images). Idempotent; never deletes.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Db } from '../db/index.ts';
import { tx } from '../db/index.ts';
import type { ImageStorage } from '../storage/index.ts';
import { badRequest } from './errors.ts';
import { audit } from './audit.ts';
import { getSetting, setSetting } from './settings.ts';

export interface ImportReport { dryRun: boolean; created: string[]; updated: string[]; unchanged: string[]; images: string[]; warnings: string[]; notInFolder: string[] }

interface FixtureLot {
  number: string; title_pl: string; title_en: string; category: string;
  description_pl?: string; description_en?: string; fulfillment_pl?: string; fulfillment_en?: string;
  image?: string | null; sample?: boolean; opening_price_pln?: number | null; donor_name?: string | null; voucher?: boolean;
}
interface Fixtures { cause?: unknown; rules?: unknown; categories?: { key: string }[]; lots: FixtureLot[] }

interface Row {
  title_pl: string; title_en: string; description_pl: string; description_en: string; fulfillment_pl: string; fulfillment_en: string;
  category: string; image: string | null; sample: number; donor_name: string | null; opening_price_grosz: number | null; voucher: number;
}
const CONTENT_FIELDS = ['title_pl', 'title_en', 'description_pl', 'description_en', 'fulfillment_pl', 'fulfillment_en', 'category', 'image', 'sample', 'donor_name', 'opening_price_grosz', 'voucher'] as const;

const grosz = (pln: number | null | undefined) => (pln != null && pln > 0 ? Math.round(pln * 100) : null);
const nonEmpty = (s: unknown): s is string => typeof s === 'string' && s.trim() !== '';

export function importLots(db: Db, storage: ImageStorage, dir: string, opts: { dryRun?: boolean; actor?: number | null } = {}): ImportReport {
  const dryRun = !!opts.dryRun;
  const errors: string[] = [];
  const file = join(dir, 'fixtures.json');
  let fx: Fixtures | null = null;
  try { fx = JSON.parse(readFileSync(file, 'utf8')) as Fixtures; } catch (e) { errors.push('cannot read ' + file + ': ' + (e as Error).message); }
  if (fx && !Array.isArray(fx.lots)) { errors.push('fixtures.json has no "lots" array'); fx = null; }
  if (!fx) throw badRequest('import_invalid', { errors });

  const catKeys = Array.isArray(fx.categories) ? new Set(fx.categories.map((c) => c.key)) : null;
  const root = resolve(dir);
  const images = new Map<string, Buffer>(); // storage key -> bytes
  const seen = new Set<string>();
  for (const [i, l] of fx.lots.entries()) {
    const tag = 'lot #' + (i + 1) + (l?.number ? ' (' + l.number + ')' : '');
    if (!l || typeof l !== 'object') { errors.push(tag + ': not an object'); continue; }
    if (typeof l.number !== 'string' || !/^\d{2,3}$/.test(l.number)) errors.push(tag + ': number must be a 2-3 digit string');
    else if (seen.has(l.number)) errors.push(tag + ': duplicate number');
    else seen.add(l.number);
    for (const f of ['title_pl', 'title_en', 'category'] as const) if (!nonEmpty(l[f])) errors.push(tag + ': ' + f + ' is required');
    if (catKeys && nonEmpty(l.category) && !catKeys.has(l.category)) errors.push(tag + ': unknown category "' + l.category + '"');
    if (l.opening_price_pln != null && (typeof l.opening_price_pln !== 'number' || l.opening_price_pln < 0)) errors.push(tag + ': opening_price_pln must be a non-negative number');
    if (l.voucher !== undefined && typeof l.voucher !== 'boolean') errors.push(tag + ': voucher must be true or false');
    if (l.image) {
      const p = resolve(root, l.image);
      if (!/^lots\/[A-Za-z0-9_.-]+$/.test(l.image) || !p.startsWith(join(root, 'lots') + sep)) errors.push(tag + ': image must be lots/<file>, got "' + l.image + '"');
      else if (!existsSync(p) || !statSync(p).isFile()) errors.push(tag + ': image file missing: ' + l.image);
      else if (!images.has(l.image)) images.set(l.image, readFileSync(p));
    }
  }
  if (errors.length) throw badRequest('import_invalid', { errors });

  const report: ImportReport = { dryRun, created: [], updated: [], unchanged: [], images: [], warnings: [], notInFolder: [] };
  const run = () => {
    const at = new Date().toISOString();
    const write = !dryRun;
    for (const l of fx.lots) {
      const want: Row = {
        title_pl: l.title_pl, title_en: l.title_en, description_pl: l.description_pl ?? '', description_en: l.description_en ?? '',
        fulfillment_pl: l.fulfillment_pl ?? '', fulfillment_en: l.fulfillment_en ?? '', category: l.category, image: l.image || null,
        sample: l.sample ? 1 : 0, donor_name: l.donor_name ?? null, opening_price_grosz: grosz(l.opening_price_pln),
        voucher: (l.voucher ?? l.category === 'service') ? 1 : 0,
      };
      const cur = db.prepare('SELECT id, ' + CONTENT_FIELDS.join(', ') + ' FROM lots WHERE number = ?').get(l.number) as (Row & { id: number }) | undefined;
      if (!cur) {
        report.created.push(l.number);
        if (write) {
          db.prepare(`INSERT INTO lots (number, status, category, title_pl, title_en, description_pl, description_en, fulfillment_pl, fulfillment_en, image, sample, voucher, opening_price_grosz, donor_name, created_at, updated_at)
            VALUES (?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(l.number, want.category, want.title_pl, want.title_en, want.description_pl, want.description_en, want.fulfillment_pl, want.fulfillment_en, want.image, want.sample, want.voucher, want.opening_price_grosz, want.donor_name, at, at);
        }
        continue;
      }
      // voucher is organizer-editable: only compare/update it when the folder sets it explicitly.
      const changed = CONTENT_FIELDS.filter((f) => (f !== 'voucher' || l.voucher !== undefined) && cur[f] !== want[f]);
      const priceIdx = changed.indexOf('opening_price_grosz');
      if (priceIdx >= 0) {
        const bids = (db.prepare('SELECT COUNT(*) AS n FROM bids WHERE lot_id = ?').get(cur.id) as { n: number }).n;
        if (bids > 0) {
          changed.splice(priceIdx, 1);
          report.warnings.push('lot ' + l.number + ': has ' + bids + ' bid(s), opening price left at ' + cur.opening_price_grosz + ' grosz (folder says ' + want.opening_price_grosz + ')');
        }
      }
      if (!changed.length) { report.unchanged.push(l.number); continue; }
      report.updated.push(l.number);
      if (write) {
        db.prepare('UPDATE lots SET ' + changed.map((f) => f + ' = ?').join(', ') + ', updated_at = ?, version = version + 1 WHERE id = ?')
          .run(...changed.map((f) => want[f]), at, cur.id);
      }
    }
    const inFolder = new Set(fx.lots.map((l) => l.number));
    for (const r of db.prepare('SELECT number FROM lots ORDER BY number').all() as { number: string }[]) if (!inFolder.has(r.number)) report.notInFolder.push(r.number);

    for (const [key, bytes] of images) {
      const existing = storage.get(key);
      if (existing && existing.data.equals(bytes)) continue;
      report.images.push(key);
      if (write) storage.putNamed(key, bytes);
    }
    const content: [string, unknown][] = [['content.cause', fx.cause], ['content.rules', fx.rules], ['content.categories', fx.categories]];
    const settingsChanged: string[] = [];
    for (const [key, val] of content) {
      if (val === undefined) continue;
      const json = JSON.stringify(val);
      if (getSetting(db, key) === json) continue;
      settingsChanged.push(key);
      if (write) setSetting(db, key, json, opts.actor ?? null, at);
    }
    if (write) {
      audit(db, opts.actor ?? null, 'lots.imported', 'lots', null, {
        created: report.created.length, updated: report.updated.length, unchanged: report.unchanged.length,
        images: report.images.length, warnings: report.warnings.length, notInFolder: report.notInFolder.length, settings: settingsChanged,
      });
    }
  };
  if (dryRun) {
    // Nothing is written; run the same comparison logic with writes disabled.
    run();
  } else {
    tx(db, run);
  }
  return report;
}
