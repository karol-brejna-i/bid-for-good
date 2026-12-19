import type { Router } from '../http/kit.ts';
import { Raw } from '../http/kit.ts';
import type { AppDeps } from '../app.ts';
import { createLot, handoffAmount, listLots, openingOf, requireLot, setChannel, setLineup, setLotStatus, updateLot, type LotView } from '../domain/lots.ts';
import { minimumBid } from '../domain/bids.ts';
import { closeNow, currentPhase, lotPhase, pause, resume, setSchedule } from '../domain/window.ts';
import { badRequest } from '../domain/errors.ts';
import { sniffImage } from '../storage/index.ts';
import { auctionState, imageUrl, modeOf } from './serialize.ts';
import { audit } from '../domain/audit.ts';
import type { AuctionSettings } from '../domain/settings.ts';
import type { Phase } from '../domain/window.ts';
import { csv } from './csv.ts';
import { warsawDateTime } from '../util/time.ts';
import { mailStats } from '../mail/index.ts';

export function organizerLot(db: AppDeps['db'], lot: LotView, s: AuctionSettings, _phase?: Phase) {
  const high = lot.high_user_id
    ? (db.prepare('SELECT id, display_name AS name, email FROM users WHERE id = ?').get(lot.high_user_id) as { id: number; name: string; email: string })
    : null;
  const h = handoffAmount(lot, s.openingGrosz);
  return {
    number: lot.number,
    status: lot.status,
    version: lot.version,
    category: lot.category,
    title_pl: lot.title_pl, title_en: lot.title_en,
    description_pl: lot.description_pl, description_en: lot.description_en,
    fulfillment_pl: lot.fulfillment_pl, fulfillment_en: lot.fulfillment_en,
    image: lot.image, imageUrl: imageUrl(lot.image), sample: !!lot.sample, voucher: !!lot.voucher,
    donor_name: lot.donor_name, donor_email: lot.donor_email, donor_notes: lot.donor_notes,
    opening_price_grosz: lot.opening_price_grosz, suggested_price_grosz: lot.suggested_price_grosz,
    openingGrosz: openingOf(lot, s.openingGrosz),
    highGrosz: lot.high_grosz,
    highBidder: high,
    bidCount: lot.bid_count,
    minimumGrosz: minimumBid(lot, s.openingGrosz, s.incrementGrosz),
    handoff: { amountGrosz: h.amount, source: h.source, frozen: lot.handoff_grosz !== null },
    mode: modeOf(lot), channel: lot.channel, stageOrder: lot.channel === 'online' ? null : lot.stage_order,
    outcome: lot.outcome, pledgeGrosz: lot.pledge_grosz, resultSource: lot.result_source,
    updatedAt: lot.updated_at,
    phase: lotPhase(lot, s),
  };
}

export function adminRoutes(r: Router, deps: AppDeps) {
  const { db, storage, cfg } = deps;
  const ctxState = () => currentPhase(db);
  const one = (n: string) => { const { phase, settings } = ctxState(); return { lot: organizerLot(db, requireLot(db, n), settings, phase) }; };
  const actor = (c: { session: { user: { id: number } } | null }) => c.session!.user.id;

  r.get('/api/admin/lots', 'organizer', () => {
    const { phase, settings } = ctxState();
    return { auction: auctionState(settings, phase), mail: mailStats(db, cfg), lots: listLots(db).map((l) => organizerLot(db, l, settings, phase)) };
  });
  r.get('/api/admin/lots/:number', 'organizer', (c) => {
    const base = one(c.params.number);
    const bids = db
      .prepare('SELECT b.id, b.amount_grosz AS amountGrosz, b.created_at AS at, u.display_name AS name, u.email FROM bids b JOIN users u ON u.id = b.user_id JOIN lots l ON l.id = b.lot_id WHERE l.number = ? ORDER BY b.amount_grosz DESC')
      .all(c.params.number);
    return { ...base, bids };
  });
  r.post('/api/admin/lots', 'organizer', (c) => {
    const lot = createLot(db, actor(c), c.body);
    return one(lot.number);
  });
  r.patch('/api/admin/lots/:number', 'organizer', (c) => {
    const { version, ...fields } = c.body;
    updateLot(db, actor(c), c.params.number, version, fields);
    return one(c.params.number);
  });
  r.post('/api/admin/lots/:number/status', 'organizer', (c) => {
    setLotStatus(db, actor(c), c.params.number, c.body.status, c.body.version);
    return one(c.params.number);
  });
  r.post('/api/admin/uploads', 'organizer', (c) => {
    const data = c.rawBody;
    if (!data || !data.length) throw badRequest('empty_upload');
    const ext = sniffImage(data);
    if (!ext) throw badRequest('unsupported_image');
    const key = storage.put(data, ext);
    audit(db, actor(c), 'upload.created', 'upload', key, { bytes: data.length });
    return { image: key, imageUrl: imageUrl(key) };
  }, { raw: true });

  // ---- online bidding window
  r.get('/api/admin/mail', 'organizer', () => mailStats(db, cfg));
  r.get('/api/admin/window', 'organizer', () => { const { phase, settings } = ctxState(); return auctionState(settings, phase); });
  r.put('/api/admin/window', 'organizer', (c) => {
    setSchedule(db, actor(c), c.body);
    const { phase, settings } = ctxState();
    return auctionState(settings, phase);
  });
  for (const [name, fn] of [['pause', pause], ['resume', resume], ['close', closeNow]] as const) {
    r.post('/api/admin/window/' + name, 'organizer', (c) => {
      if (name === 'close' && c.body.confirm !== 'CLOSE') throw badRequest('confirmation_required');
      if (name === 'close') closeNow(db, actor(c), c.body.scope ?? 'all');
      else fn(db, actor(c));
      const { phase, settings } = ctxState();
      return auctionState(settings, phase);
    });
  }

  r.post('/api/admin/lots/channel', 'organizer', (c) => {
    const lots = setChannel(db, actor(c), c.body.numbers, c.body.channel);
    const { phase, settings } = ctxState();
    return { lots: lots.map((l) => organizerLot(db, l, settings, phase)) };
  });

  // ---- handoff: the amounts each lot carries into the canteen
  const handoffRows = () => {
    const { phase, settings } = ctxState();
    const lots = listLots(db, "l.status = 'confirmed' AND l.channel = 'canteen'").sort((a, b) =>
      a.mode === b.mode ? (a.stage_order ?? 0) - (b.stage_order ?? 0) || a.number.localeCompare(b.number) : a.mode === 'stage' ? -1 : 1);
    return { phase, settings, lots: lots.map((l) => organizerLot(db, l, settings, phase)) };
  };
  r.get('/api/admin/handoff', 'organizer', () => {
    const { phase, settings, lots } = handoffRows();
    return { auction: auctionState(settings, phase), lots };
  });
  r.get('/api/admin/exports/handoff.csv', 'organizer', (c) => {
    const { settings, lots } = handoffRows();
    const pl = c.url.searchParams.get('lang') !== 'en';
    const rows = lots.map((l) => [
      l.number, pl ? l.title_pl : l.title_en || l.title_pl,
      l.mode === 'stage' ? (pl ? 'Scena' : 'Stage') + ' ' + (l.stageOrder ?? '') : pl ? 'Arkusz' : 'Paper',
      (l.handoff.amountGrosz / 100).toFixed(2),
      l.handoff.source === 'online' ? (pl ? 'Najwyższa oferta online' : 'Highest online bid') : pl ? 'Cena wywoławcza' : 'Opening price',
      l.bidCount,
      l.handoff.frozen ? (pl ? 'zamrożona' : 'frozen') : pl ? 'wstępna' : 'provisional',
    ]);
    const header = pl
      ? ['Nr', 'Fant', 'Tryb', 'Kwota startowa PLN', 'Źródło kwoty', 'Liczba ofert online', 'Status kwoty']
      : ['No.', 'Lot', 'Route', 'Starting amount PLN', 'Amount source', 'Online bids', 'Amount status'];
    const closed = settings.canteenClosedAt ? warsawDateTime(settings.canteenClosedAt) : '';
    const meta = [[pl ? 'Wygenerowano' : 'Generated', warsawDateTime(new Date().toISOString())], [pl ? 'Zamknięcie online' : 'Online close', closed || (pl ? 'otwarta' : 'not closed')]];
    return new Raw(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="handoff.csv"',
      'cache-control': 'no-store',
    }, csv([...meta, [], header, ...rows]));
  });
  r.put('/api/admin/lineup', 'organizer', (c) => {
    setLineup(db, actor(c), c.body.stage);
    const { lots, phase, settings } = handoffRows();
    return { auction: auctionState(settings, phase), lots };
  });

  /** Report of every sign-in email sent (newest first), with how far each request got. The page sorts and filters it. */
  r.get('/api/admin/logins', 'organizer', () => {
    const rows = db.prepare(
      `SELECT lr.id, lr.email, lr.created_at AS at, lr.expires_at, lr.approved_at, lr.approved_via, lr.claimed_at, lr.attempts,
              json_extract(a.data, '$.provider') AS provider, json_extract(a.data, '$.newUser') AS new_user,
              u.display_name AS name
         FROM login_requests lr
         LEFT JOIN audit_log a ON a.action = 'auth.email_requested' AND a.entity = 'login' AND a.entity_id = lr.id
         LEFT JOIN users u ON u.email = lr.email
        ORDER BY lr.created_at DESC LIMIT 5000`,
    ).all() as Record<string, unknown>[];
    const now = Date.now();
    return {
      logins: rows.map((x) => ({
        id: x.id, at: x.at, email: x.email, name: x.name ?? '',
        newUser: x.new_user === 1 ? true : x.new_user === 0 ? false : null,
        status: x.approved_at ? 'signed_in' : Date.parse(String(x.expires_at)) <= now ? 'expired' : 'pending',
        method: x.approved_via ?? null, provider: x.provider ?? null, failedCodes: x.attempts,
      })),
    };
  });

  r.get('/api/admin/audit', 'organizer', (c) => {
    const entity = c.url.searchParams.get('entity');
    const id = c.url.searchParams.get('id');
    const rows = entity
      ? db.prepare('SELECT a.*, u.email AS actor_email FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id WHERE entity = ? AND (? IS NULL OR entity_id = ?) ORDER BY a.id DESC LIMIT 500').all(entity, id, id)
      : db.prepare('SELECT a.*, u.email AS actor_email FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 500').all();
    return { entries: rows.map((e) => ({ ...e, data: JSON.parse(String((e as { data: string }).data ?? '{}')) })) };
  });
}
