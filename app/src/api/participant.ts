import type { Router } from '../http/kit.ts';
import type { AppDeps } from '../app.ts';
import { listLots, getLot } from '../domain/lots.ts';
import { placeBid, userLastBids } from '../domain/bids.ts';
import { currentPhase } from '../domain/window.ts';
import { notFound } from '../domain/errors.ts';
import { auctionState, participantLot } from './serialize.ts';

export function participantRoutes(r: Router, { db }: AppDeps) {
  r.get('/api/auction', 'public', () => {
    const { phase, settings } = currentPhase(db);
    return auctionState(settings, phase);
  });

  // Organizers chosen as contacts. Signed-in only: staff emails are not public.
  r.get('/api/contacts', 'user', () => ({
    contacts: db.prepare("SELECT u.display_name AS name, u.email FROM users u WHERE u.contact = 1 AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role = 'organizer') ORDER BY u.display_name").all(),
  }));

  r.get('/api/lots', 'user', (c) => {
    const { phase, settings } = currentPhase(db);
    const me = c.session!.user.id;
    const own = userLastBids(db, me);
    const lots = listLots(db, "l.status = 'confirmed'").map((l) => participantLot(l, settings, phase, me, own.get(l.id) ?? null));
    return { auction: auctionState(settings, phase), lots };
  });

  r.get('/api/lots/:number', 'user', (c) => {
    const { phase, settings } = currentPhase(db);
    const lot = getLot(db, c.params.number);
    // Drafts and withdrawn lots do not exist for participants.
    if (!lot || lot.status !== 'confirmed') throw notFound('lot_not_found');
    const me = c.session!.user.id;
    return { auction: auctionState(settings, phase), lot: participantLot(lot, settings, phase, me, userLastBids(db, me).get(lot.id) ?? null) };
  });

  r.post('/api/lots/:number/bids', 'user', (c) => {
    const me = c.session!.user.id;
    const out = placeBid(db, { userId: me, lotNumber: c.params.number, amountGrosz: c.body.amountGrosz, idempotencyKey: c.body.idempotencyKey });
    const { phase, settings } = currentPhase(db);
    return {
      accepted: true,
      replayed: out.replayed,
      bid: { amountGrosz: out.bid.amount_grosz, at: out.bid.created_at },
      lot: participantLot(out.lot, settings, phase, me, userLastBids(db, me).get(out.lot.id) ?? null),
    };
  });
}
