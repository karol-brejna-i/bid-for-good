// M3 event workflow: projector, print data, results, participation, settlement, awards, reports, roles.
import type { Router } from '../http/kit.ts';
import { Raw } from '../http/kit.ts';
import { createHash } from 'node:crypto';
import type { AppDeps } from '../app.ts';
import { getLot, handoffAmount, listLots, requireLot, type LotView } from '../domain/lots.ts';
import { currentPhase, lotPhase } from '../domain/window.ts';
import { getSetting, setSetting } from '../domain/settings.ts';
import { audit } from '../domain/audit.ts';
import { badRequest, conflict, notFound } from '../domain/errors.ts';
import { getResult, getSettlement, recordHandover, recordResult, removeParticipant, unverifyPayment, verifyPayment } from '../domain/results.ts';
import { people, totals } from '../domain/reports.ts';
import { grantRole, revokeRole, rolesOf, getUser, type Role } from '../auth/users.ts';
import { resolvePerson } from '../domain/results.ts';
import { tx } from '../db/index.ts';
import { auctionState, publicLot } from './serialize.ts';
import { lotUrl } from './public.ts';
import { csv } from './csv.ts';
import { issueVouchers } from '../domain/vouchers.ts';
import { imageUrl } from './serialize.ts';
import { warsawDateTime } from '../util/time.ts';
import QRCode from 'qrcode';
import { formatAccount, transferQrPayload, transferTitle } from '../domain/transfer.ts';

const ROLE_LABELS: Record<string, [string, string]> = {
  online_bidder: ['Licytujący online', 'Online bidder'],
  in_person_bidder: ['Licytujący na miejscu', 'In-person bidder'],
  winner: ['Zwycięzca', 'Winner'],
  donor: ['Darczyńca', 'Donor'],
  organizer: ['Organizator', 'Organizer'],
};
const SETTLEMENT_LABELS: Record<string, [string, string]> = { pending: ['Oczekuje na wpłatę', 'Awaiting payment'], verified: ['Wpłata potwierdzona', 'Payment verified'], handed_over: ['Przekazano', 'Handed over'] };

export function eventRoutes(r: Router, deps: AppDeps) {
  const { db, cfg } = deps;
  const actor = (c: { session: { user: { id: number } } | null }) => c.session!.user.id;
  const userBrief = (id: number | null) => {
    if (!id) return null;
    const u = getUser(db, id);
    return u ? { id: u.id, name: u.display_name, email: u.email, employeeId: u.employee_id } : null;
  };
  const charity = () => ({ benevityUrl: cfg.charity.benevityUrl, shortUrl: cfg.charity.shortUrl || null, qrUrl: '/qr/charity.svg', directTransfer: !!cfg.charity.transfer });

  // ---- projector (public lot fields only; ~1 s polling from up to ~30 clients)
  r.get('/api/projector', 'user', (c) => {
    const { phase, settings } = currentPhase(db);
    const n = getSetting(db, 'projector.lot');
    const lot = n ? getLot(db, n) : null;
    const { serverTime: _t, ...auction } = auctionState(settings, phase);
    const payload = {
      auction,
      lot: lot && lot.status === 'confirmed' ? { ...publicLot(lot, settings, phase), lotUrl: lotUrl(cfg.publicBaseUrl, lot.number), qrUrl: '/qr/lot/' + lot.number + '.svg' } : null,
      charity: charity(),
    };
    // The ETag is a hash of what the display shows, so a new bid or result also refreshes it.
    const body = JSON.stringify(payload);
    const version = createHash('sha1').update(body).digest('base64url').slice(0, 16);
    const etag = '"' + version + '"';
    if (c.req.headers['if-none-match'] === etag) return new Raw(304, { etag, 'cache-control': 'no-cache' }, '');
    return new Raw(200, { 'content-type': 'application/json; charset=utf-8', etag, 'cache-control': 'no-cache' }, JSON.stringify({ version, ...payload }));
  });
  r.post('/api/admin/projector', 'organizer', (c) => {
    const n = c.body.number;
    if (n !== null) {
      if (typeof n !== 'string') throw badRequest('invalid_lot_number');
      const lot = requireLot(db, n);
      if (lot.status !== 'confirmed') throw conflict('lot_not_confirmed');
      if (lot.channel === 'online') throw conflict('lot_online_only');
    }
    tx(db, () => {
      setSetting(db, 'projector.lot', n ?? '', actor(c));
      setSetting(db, 'projector.version', String(Date.now()), actor(c));
      audit(db, actor(c), 'projector.shown', 'lot', n ?? null);
    });
    return { number: n };
  });
  // Bump the projector version when amounts it shows can change (results, close).
  const bumpProjector = () => setSetting(db, 'projector.version', String(Date.now()), null);

  // ---- print data (A4 sheets, run of show): public fields + handoff amount + lot URL
  r.get('/api/admin/print', 'organizer', () => {
    const { phase, settings } = currentPhase(db);
    // Every confirmed lot, online-only ones included: any lot can be printed at any time.
    const lots = listLots(db, "l.status = 'confirmed'").map((l) => {
      const p = publicLot(l, settings);
      return { ...p, lotUrl: lotUrl(cfg.publicBaseUrl, l.number), qrUrl: '/qr/lot/' + l.number + '.svg', startGrosz: p.handoffGrosz ?? l.high_grosz ?? p.openingGrosz };
    });
    return { auction: auctionState(settings, phase), generatedAt: new Date().toISOString(), lots, charity: charity() };
  });

  // ---- results and participation
  const resultView = (lot: LotView) => {
    const res = getResult(db, lot.id);
    const st = getSettlement(db, lot.id);
    const parts = db.prepare("SELECT u.id, u.display_name AS name, u.email, u.employee_id AS employeeId, p.created_at AS at FROM participation p JOIN users u ON u.id = p.user_id WHERE p.lot_id = ? AND p.kind = 'in_person' ORDER BY p.created_at").all(lot.id);
    return {
      number: lot.number, title_pl: lot.title_pl, title_en: lot.title_en, category: lot.category, mode: lot.mode, stageOrder: lot.stage_order,
      fulfillment_pl: lot.fulfillment_pl, fulfillment_en: lot.fulfillment_en,
      donor: { name: lot.donor_name, email: lot.donor_email },
      onlineLeader: userBrief(lot.high_user_id), onlineHighGrosz: lot.high_grosz,
      result: res ? { outcome: res.outcome, winner: userBrief(res.winner_user_id), pledgeGrosz: res.pledge_grosz, source: res.source, note: res.note, recordedBy: userBrief(res.recorded_by), recordedAt: res.recorded_at, version: res.version, startGroszUsed: res.start_grosz_used, reconciliationNote: res.reconciliation_note } : null,
      settlement: st ? { status: st.status, evidence: st.evidence, verifiedBy: userBrief(st.verified_by), verifiedAt: st.verified_at, handoverKind: st.handover_kind, handoverNote: st.handover_note, handoverBy: userBrief(st.handover_by), handoverAt: st.handover_at, version: st.version } : null,
      participants: parts,
    };
  };
  const withStart = (lot: LotView) => {
    const { phase, settings } = currentPhase(db);
    const p = publicLot(lot, settings, phase);
    return { ...resultView(lot), mode: p.mode, closed: p.closed, closesAt: p.closesAt, startGrosz: p.handoffGrosz, startSource: p.handoffSource };
  };
  r.get('/api/admin/results', 'organizer', () => {
    const { phase, settings } = currentPhase(db);
    return { auction: auctionState(settings, phase), lots: listLots(db, "l.status = 'confirmed'").map(withStart) };
  });
  // Bulk: record the online leader as the winner of every closed online-only lot that has no result yet.
  r.post('/api/admin/results/online-winners', 'organizer', (c) => {
    const out = tx(db, () => {
      const { settings } = currentPhase(db);
      const recorded: string[] = [], noBids: string[] = [], skipped: string[] = [];
      for (const lot of listLots(db, "l.status = 'confirmed' AND l.channel = 'online'")) {
        if (lotPhase(lot, settings) !== 'closed' || getResult(db, lot.id)) { skipped.push(lot.number); continue; }
        if (lot.high_user_id === null) { noBids.push(lot.number); continue; }
        const winner = getUser(db, lot.high_user_id)!;
        recordResult(db, cfg, actor(c), lot.number, { outcome: 'sold', source: 'online', winnerEmail: winner.email, winnerName: winner.display_name, pledgePln: handoffAmount(lot, settings.openingGrosz).amount / 100 });
        recorded.push(lot.number);
      }
      if (recorded.length) audit(db, actor(c), 'results.online_winners_recorded', 'results', null, { recorded });
      return { recorded, noBids, skipped };
    });
    if (out.recorded.length) bumpProjector();
    return out;
  });
  r.get('/api/admin/results/:number', 'organizer', (c) => {
    const lot = withStart(requireLot(db, c.params.number));
    return { lot };
  });
  r.put('/api/admin/results/:number', 'organizer', (c) => {
    const out = recordResult(db, cfg, actor(c), c.params.number, c.body);
    bumpProjector();
    return { unchanged: out.unchanged, lot: withStart(requireLot(db, c.params.number)) };
  });
  r.delete('/api/admin/results/:number/participants/:userId', 'organizer', (c) => {
    removeParticipant(db, actor(c), c.params.number, Number(c.params.userId));
    return { lot: withStart(requireLot(db, c.params.number)) };
  });
  r.get('/api/admin/people', 'organizer', (c) => {
    const q = (c.url.searchParams.get('q') ?? '').trim().toLowerCase();
    if (q.length < 2) return { people: [] };
    const like = '%' + q.replace(/[%_]/g, '') + '%';
    return { people: db.prepare('SELECT id, display_name AS name, email, employee_id AS employeeId FROM users WHERE lower(email) LIKE ? OR lower(display_name) LIKE ? ORDER BY display_name LIMIT 20').all(like, like) };
  });

  // ---- settlement
  r.post('/api/admin/settlements/:number/verify', 'organizer', (c) => { verifyPayment(db, actor(c), c.params.number, c.body.evidence); return { lot: withStart(requireLot(db, c.params.number)) }; });
  r.post('/api/admin/settlements/:number/unverify', 'organizer', (c) => { unverifyPayment(db, actor(c), c.params.number, c.body.reason); return { lot: withStart(requireLot(db, c.params.number)) }; });
  r.post('/api/admin/settlements/:number/handover', 'organizer', (c) => { recordHandover(db, actor(c), c.params.number, c.body.kind, c.body.note); return { lot: withStart(requireLot(db, c.params.number)) }; });
  r.get('/api/admin/settlements/:number/introduction', 'organizer', (c) => {
    const lot = requireLot(db, c.params.number);
    const v = resultView(lot);
    if (!v.result || v.result.outcome !== 'sold') throw conflict('no_pledge');
    if (!v.settlement || v.settlement.status === 'pending') throw conflict('payment_not_verified');
    const pl = c.url.searchParams.get('lang') !== 'en';
    const w = v.result.winner!;
    const textPl = 'Temat: Aukcja charytatywna – fant #' + lot.number + ' „' + lot.title_pl + '”\n\n' +
      'Dzień dobry,\n\nłączymy darczyńcę i zwycięzcę fantu #' + lot.number + '.\n' +
      '- Darczyńca: ' + (lot.donor_name ?? '—') + ' <' + (lot.donor_email ?? '—') + '>\n' +
      '- Zwycięzca: ' + w.name + ' <' + w.email + '>\n' +
      '- Darowizna potwierdzona: ' + warsawDateTime(v.settlement.verifiedAt) + '\n' +
      '- Uzgodnione warunki realizacji: ' + (lot.fulfillment_pl || '—') + '\n\nProsimy o kontakt i ustalenie terminu. Dziękujemy za udział w aukcji!';
    const textEn = 'Subject: Charity auction – lot #' + lot.number + ' "' + (lot.title_en || lot.title_pl) + '"\n\n' +
      'Hello,\n\nwe are introducing the donor and the winner of lot #' + lot.number + '.\n' +
      '- Donor: ' + (lot.donor_name ?? '—') + ' <' + (lot.donor_email ?? '—') + '>\n' +
      '- Winner: ' + w.name + ' <' + w.email + '>\n' +
      '- Donation verified: ' + warsawDateTime(v.settlement.verifiedAt) + '\n' +
      '- Agreed fulfillment terms: ' + (lot.fulfillment_en || lot.fulfillment_pl || '—') + '\n\nPlease get in touch to agree a date. Thank you for taking part!';
    return { text: pl ? textPl : textEn };
  });

  // ---- vouchers: printable at any time. Organizer-only payload: it names the donor and the winner.
  r.post('/api/admin/vouchers', 'organizer', (c) => {
    const cause = JSON.parse(getSetting(db, 'content.cause') ?? 'null') as { name?: string } | null;
    return {
      cause: { name: cause?.name ?? '' },
      vouchers: issueVouchers(db, actor(c), c.body.numbers).map(({ lot, code, issuedAt }) => {
        const res = lot.outcome === 'sold' ? getResult(db, lot.id) : null;
        return {
          number: lot.number, code, issuedAt, category: lot.category,
          title: { pl: lot.title_pl, en: lot.title_en }, description: { pl: lot.description_pl, en: lot.description_en },
          fulfillment: { pl: lot.fulfillment_pl, en: lot.fulfillment_en }, imageUrl: imageUrl(lot.image),
          donorName: lot.donor_name, winnerName: res?.winner_user_id ? (userBrief(res.winner_user_id)?.name || null) : null,
        };
      }),
    };
  });

  // ---- participant: own awards only
  // Direct transfer details for one unpaid award. The QR is inlined (no public URL carries winner-specific data).
  const transferFor = async (number: string, amountGrosz: number | null) => {
    const t = cfg.charity.transfer;
    if (!t || amountGrosz === null) return null;
    const title = transferTitle(t.titlePrefix, number);
    const payload = transferQrPayload({ account: t.account, recipient: t.recipient, title, amountGrosz });
    const qr = payload ? 'data:image/svg+xml;base64,' + Buffer.from(await QRCode.toString(payload, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#182C3C', light: '#FFFFFF' } })).toString('base64') : null;
    return { recipient: t.recipient, account: t.account, accountDisplay: formatAccount(t.account), amountGrosz, title, qrUrl: qr };
  };

  r.get('/api/me/awards', 'user', async (c) => {
    const me = actor(c);
    const rows = db.prepare("SELECT l.number FROM results r JOIN lots l ON l.id = r.lot_id WHERE r.winner_user_id = ? AND r.outcome = 'sold' ORDER BY l.number").all(me) as { number: string }[];
    const awards = rows.map(({ number }) => {
      const lot = requireLot(db, number);
      const res = getResult(db, lot.id)!;
      const st = getSettlement(db, lot.id);
      return {
        number, category: lot.category, title: { pl: lot.title_pl, en: lot.title_en }, fulfillment: { pl: lot.fulfillment_pl, en: lot.fulfillment_en },
        imageUrl: lot.image ? '/media/' + lot.image : null, pledgeGrosz: res.pledge_grosz, source: res.source, recordedAt: res.recorded_at,
        // Evidence and who verified stay organizer-only.
        settlement: st ? { status: st.status, verifiedAt: st.verified_at, handoverKind: st.handover_kind, handoverAt: st.handover_at } : null,
      };
    });
    // Payment details only while the donation is unverified; settled awards never prompt payment again.
    const withTransfer = await Promise.all(awards.map(async (a) => ({
      ...a, transfer: a.settlement && a.settlement.status !== 'pending' ? null : await transferFor(a.number, a.pledgeGrosz),
    })));
    return { charity: charity(), awards: withTransfer };
  });

  // ---- reports and exports
  r.get('/api/admin/reports/summary', 'organizer', () => {
    const { phase, settings } = currentPhase(db);
    return { auction: auctionState(settings, phase), totals: totals(db), people: people(db) };
  });
  const csvResponse = (name: string, body: string) => new Raw(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + name + '"', 'cache-control': 'no-store' }, body);
  r.get('/api/admin/exports/people.csv', 'organizer', (c) => {
    const pl = c.url.searchParams.get('lang') !== 'en';
    const header = pl ? ['Imię i nazwisko', 'E-mail służbowy', 'ID pracownika', 'Role', 'Pierwsza aktywność (czas Warszawy)', 'Fanty', 'Godziny wolontariatu'] : ['Name', 'Corporate email', 'Employee ID', 'Roles', 'First activity (Warsaw time)', 'Lots', 'Volunteer hours'];
    const rows = people(db).map((p) => [p.name, p.email, p.employeeId, p.roles.map((x) => ROLE_LABELS[x][pl ? 0 : 1]).join('; '), warsawDateTime(p.firstAt), p.lots.join(' '), '']);
    audit(db, actor(c), 'export.people', 'export', null, { rows: rows.length });
    return csvResponse('participants.csv', csv([header, ...rows]));
  });
  r.get('/api/admin/exports/results.csv', 'organizer', (c) => {
    const pl = c.url.searchParams.get('lang') !== 'en';
    const header = pl ? ['Nr', 'Fant', 'Kwota startowa PLN', 'Wynik', 'Zwycięzca', 'E-mail', 'Kwota darowizny PLN', 'Źródło', 'Status wpłaty', 'Potwierdzono', 'Przekazano'] : ['No.', 'Lot', 'Starting amount PLN', 'Outcome', 'Winner', 'Email', 'Pledge PLN', 'Source', 'Payment status', 'Verified', 'Handed over'];
    const rows = listLots(db, "l.status = 'confirmed'").map(withStart).map((v) => [
      v.number, pl ? v.title_pl : v.title_en || v.title_pl, v.startGrosz !== null ? (v.startGrosz / 100).toFixed(2) : '',
      v.result ? (v.result.outcome === 'sold' ? (pl ? 'Sprzedano' : 'Sold') : pl ? 'Nie sprzedano' : 'Unsold') : pl ? 'Brak wyniku' : 'No result',
      v.result?.winner?.name ?? '', v.result?.winner?.email ?? '', v.result?.pledgeGrosz ? (v.result.pledgeGrosz / 100).toFixed(2) : '',
      v.result?.source ?? '', v.settlement ? SETTLEMENT_LABELS[v.settlement.status][pl ? 0 : 1] : '', warsawDateTime(v.settlement?.verifiedAt ?? null), warsawDateTime(v.settlement?.handoverAt ?? null),
    ]);
    audit(db, actor(c), 'export.results', 'export', null, { rows: rows.length });
    return csvResponse('results.csv', csv([header, ...rows]));
  });
  r.get('/api/admin/exports/snapshot.json', 'organizer', (c) => {
    const { phase, settings } = currentPhase(db);
    audit(db, actor(c), 'export.snapshot', 'export', null);
    return new Raw(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="handoff-snapshot.json"', 'cache-control': 'no-store' }, JSON.stringify({
      generatedAt: new Date().toISOString(), auction: auctionState(settings, phase),
      lots: listLots(db, "l.status = 'confirmed'").map((l) => ({ ...publicLot(l, settings), onlineLeader: userBrief(l.high_user_id) })),
    }, null, 2));
  });

  // ---- organizer roles (system owners only). At least two owners must remain.
  r.get('/api/admin/users', 'owner', () => ({
    users: (db.prepare('SELECT id, display_name AS name, email, employee_id AS employeeId, synthetic, last_login_at AS lastLoginAt, contact FROM users ORDER BY display_name').all() as { id: number }[])
      .map((u) => ({ ...u, contact: (u as { contact?: number }).contact === 1, roles: rolesOf(db, u.id) })),
  }));
  r.post('/api/admin/users/:id/contact', 'owner', (c) => {
    const id = Number(c.params.id);
    if (typeof c.body.contact !== 'boolean') throw badRequest('invalid_contact');
    const contact = c.body.contact;
    if (!getUser(db, id)) throw notFound('user_not_found');
    tx(db, () => {
      if (contact && !rolesOf(db, id).includes('organizer')) throw conflict('not_organizer');
      db.prepare('UPDATE users SET contact = ? WHERE id = ?').run(contact ? 1 : 0, id);
      audit(db, actor(c), 'user.contact', 'user', id, { contact });
    });
    return { user: { id, contact } };
  });
  r.post('/api/admin/users', 'owner', (c) => {
    const u = tx(db, () => resolvePerson(db, cfg, c.body.email, c.body.name, 'email'));
    return { user: { id: u.id, email: u.email, name: u.display_name, roles: rolesOf(db, u.id) } };
  });
  r.post('/api/admin/users/:id/roles', 'owner', (c) => {
    const id = Number(c.params.id);
    const role = c.body.role as Role;
    if (role !== 'organizer' && role !== 'owner') throw badRequest('invalid_role');
    const u = getUser(db, id);
    if (!u) throw notFound('user_not_found');
    tx(db, () => {
      if (c.body.grant === true) {
        grantRole(db, id, role, actor(c));
        if (role === 'owner') grantRole(db, id, 'organizer', actor(c));
      } else {
        const owners = (db.prepare("SELECT COUNT(*) AS n FROM user_roles WHERE role = 'owner'").get() as { n: number }).n;
        const isOwner = rolesOf(db, id).includes('owner');
        if ((role === 'owner' || role === 'organizer') && isOwner && owners <= 2) throw conflict('at_least_two_owners');
        revokeRole(db, id, role, actor(c));
        if (role === 'organizer') revokeRole(db, id, 'owner', actor(c));
      }
    });
    return { user: { id, roles: rolesOf(db, id) } };
  });
}
