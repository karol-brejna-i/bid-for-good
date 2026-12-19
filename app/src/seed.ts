// Synthetic seed data for development, tests and rehearsals. Never real employees.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db/index.ts';
import { tx } from './db/index.ts';
import type { Config } from './config.ts';
import type { ImageStorage } from './storage/index.ts';
import { grantRole, upsertUser } from './auth/users.ts';
import { setSetting, ensureAuctionSettings, SETTING_KEYS as K } from './domain/settings.ts';

/** PLN to grosz; null or a non-positive value stays NULL (the column rejects 0). */
const openingGrosz = (pln: number | null | undefined) => (pln != null && pln > 0 ? Math.round(pln * 100) : null);

const SEED_DIR = join(import.meta.dirname, '..', 'seed');

interface Fixtures {
  cause: Record<string, string>;
  rules: { pl: string[]; en: string[] };
  categories: { key: string; pl: string; en: string }[];
  lots: { number: string; title_pl: string; title_en: string; category: string; description_pl: string; description_en: string; fulfillment_pl: string; fulfillment_en: string; image: string | null; sample: boolean; opening_price_pln?: number | null; donor_name?: string | null; voucher?: boolean }[];
}

/** Synthetic accounts. The local parts are deliberately artificial so they cannot match real mailboxes. */
export function syntheticPeople(domain: string) {
  const p = (id: string, name: string) => ({ id, name, email: 'auction-test-' + id.toLowerCase() + '@' + domain });
  return {
    organizers: [p('O01', 'Iga Pokazowa'), p('O02', 'Oskar Pokazowy')],
    bidders: [p('B01', 'Alicja Testowa'), p('B02', 'Marek Przykładowy'), p('B03', 'Joanna Fikcyjna'), p('B04', 'Paweł Wzorcowy')],
  };
}

export type WindowPreset = 'rehearsal' | 'config';

/** Deletes all auction data in place (dev and test only), so a running server can be re-seeded. */
export function wipe(db: Db) {
  tx(db, () => {
    for (const table of ['thanks_overrides', 'thanks_mails', 'audit_log', 'vouchers', 'settlements', 'participation', 'results', 'handoff', 'bids', 'sessions', 'login_requests', 'user_roles', 'lots', 'settings', 'users']) {
      db.exec('DELETE FROM ' + table);
    }
  });
}

/**
 * Clears auction activity but keeps lots, users, roles and content (dev and test only):
 * bids, the canteen handoff, results, settlement, participation, sessions, sign-in requests,
 * issued voucher codes, the audit log and the bidding window state.
 */
export function wipeActivity(db: Db) {
  tx(db, () => {
    for (const table of ['audit_log', 'vouchers', 'settlements', 'participation', 'results', 'handoff', 'bids', 'sessions', 'login_requests']) {
      db.exec('DELETE FROM ' + table);
    }
    db.exec("DELETE FROM settings WHERE key LIKE 'window.%'");
  });
}

/** Sets the bidding window: open from a minute ago for 3 hours ('rehearsal'), or the configured dates. */
export function setWindow(db: Db, cfg: Config, preset: WindowPreset = 'rehearsal') {
  tx(db, () => {
    ensureAuctionSettings(db, cfg);
    if (preset === 'rehearsal') {
      const now = Date.now();
      // Rehearsal: both groups close together in 3 hours (move the canteen close earlier to rehearse per-lot close).
      setSetting(db, K.opensAt, new Date(now - 60_000).toISOString(), null);
      setSetting(db, K.canteenClosesAt, new Date(now + 3 * 3600_000).toISOString(), null);
      setSetting(db, K.closesAt, new Date(now + 3 * 3600_000).toISOString(), null);
    } else {
      setSetting(db, K.opensAt, new Date(cfg.defaults.opensAt).toISOString(), null);
      setSetting(db, K.canteenClosesAt, new Date(cfg.defaults.canteenClosesAt).toISOString(), null);
      setSetting(db, K.closesAt, new Date(cfg.defaults.closesAt).toISOString(), null);
    }
  });
}

export function seed(db: Db, cfg: Config, storage: ImageStorage, opts: { window?: WindowPreset } = {}) {
  const fx = JSON.parse(readFileSync(join(SEED_DIR, 'fixtures.json'), 'utf8')) as Fixtures;
  const images = new Set(fx.lots.flatMap((lot) => lot.image ? [lot.image] : []));
  for (const image of images) storage.putNamed(image, readFileSync(join(SEED_DIR, image)));
  const people = syntheticPeople(cfg.allowedEmailDomain);
  return tx(db, () => {
    ensureAuctionSettings(db, cfg);
    for (const o of people.organizers) {
      const u = upsertUser(db, o.email, o.name, { synthetic: true, employeeId: o.id });
      grantRole(db, u.id, 'organizer', null);
      grantRole(db, u.id, 'owner', null);
    }
    for (const b of people.bidders) upsertUser(db, b.email, b.name, { synthetic: true, employeeId: b.id });

    const at = new Date().toISOString();
    const ins = db.prepare(
      `INSERT INTO lots (number, status, category, title_pl, title_en, description_pl, description_en, fulfillment_pl, fulfillment_en, image, sample, voucher, opening_price_grosz, donor_name, created_at, updated_at)
       VALUES (?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(number) DO NOTHING`,
    );
    for (const l of fx.lots) {
      ins.run(l.number, l.category, l.title_pl, l.title_en, l.description_pl, l.description_en, l.fulfillment_pl, l.fulfillment_en, l.image, l.sample ? 1 : 0, (l.voucher ?? l.category === 'service') ? 1 : 0, openingGrosz(l.opening_price_pln), l.donor_name ?? null, at, at);
    }
    // One draft with restricted donor fields to rehearse publication and exercise access controls.
    db.prepare(
      `INSERT INTO lots (number, status, category, title_pl, title_en, description_pl, description_en, donor_name, donor_email, donor_notes, sample, created_at, updated_at)
       VALUES ('99', 'draft', 'service', 'Szkic: pokaz gotowania', 'Draft: cooking demonstration', 'Przykładowy szkic do sprawdzenia publikacji.', 'Sample draft for rehearsing publication.', 'Darczyńca Testowy', ?, 'Notatka organizatora: tylko do wglądu organizatorów.', 1, ?, ?) ON CONFLICT(number) DO NOTHING`,
    ).run('auction-test-donor@' + cfg.allowedEmailDomain, at, at);
    // Synthetic lots rehearse the canteen route (paper); tests and rehearsals switch some to online-only.
    db.prepare("UPDATE lots SET channel = 'canteen'").run();
    // Put one rehearsal lot on stage.
    db.prepare("UPDATE lots SET mode = 'stage', stage_order = 1 WHERE number = '02' AND mode = 'paper'").run();

    setSetting(db, 'content.cause', JSON.stringify(fx.cause), null);
    setSetting(db, 'content.rules', JSON.stringify(fx.rules), null);
    setSetting(db, 'content.categories', JSON.stringify(fx.categories), null);

    setWindow(db, cfg, opts.window ?? 'rehearsal');
    return { people, lots: fx.lots.length + 1 };
  });
}
