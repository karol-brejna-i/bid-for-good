// Payload shapes. Participant and projector payloads are built from an explicit allowlist so
// donor identity, donor notes and other bidders' identities can never leak into them.
import type { LotView } from '../domain/lots.ts';
import { handoffAmount, openingOf } from '../domain/lots.ts';
import { MAX_BID_GROSZ, minimumBid } from '../domain/bids.ts';
import type { AuctionSettings } from '../domain/settings.ts';
import { lotClosesAt, lotPhase, phaseOf, type Phase } from '../domain/window.ts';

export const modeOf = (lot: Pick<LotView, 'channel' | 'mode'>): 'online' | 'stage' | 'paper' => (lot.channel === 'online' ? 'online' : lot.mode);

export const imageUrl = (key: string | null) => (key ? '/media/' + key : null);

export interface ParticipantLot {
  number: string;
  category: string;
  title: { pl: string; en: string };
  description: { pl: string; en: string };
  fulfillment: { pl: string; en: string };
  imageUrl: string | null;
  sample: boolean;
  openingGrosz: number;
  highGrosz: number | null;
  bidCount: number;
  minimumGrosz: number;
  mode: 'online' | 'stage' | 'paper';
  closesAt: string; // this lot's online close (canteen close for stage/paper lots)
  closed: boolean;
  biddable: boolean;
  handoffGrosz: number | null; // set once this lot's online bidding is closed
  outcome: 'sold' | 'unsold' | null;
  pledgeGrosz: number | null;
  you: { lastBidGrosz: number | null; highest: boolean; won: boolean };
}

export function participantLot(lot: LotView, s: AuctionSettings, _phase: Phase, viewerId: number, ownLast: number | null): ParticipantLot {
  const phase = lotPhase(lot, s);
  return {
    number: lot.number,
    category: lot.category,
    title: { pl: lot.title_pl, en: lot.title_en },
    description: { pl: lot.description_pl, en: lot.description_en },
    fulfillment: { pl: lot.fulfillment_pl, en: lot.fulfillment_en },
    imageUrl: imageUrl(lot.image),
    sample: !!lot.sample,
    openingGrosz: openingOf(lot, s.openingGrosz),
    highGrosz: lot.high_grosz,
    bidCount: lot.bid_count,
    minimumGrosz: minimumBid(lot, s.openingGrosz, s.incrementGrosz),
    mode: modeOf(lot),
    closesAt: lotClosesAt(lot, s),
    closed: phase === 'closed',
    biddable: phase === 'open' && lot.status === 'confirmed' && !lot.outcome,
    handoffGrosz: phase === 'closed' ? handoffAmount(lot, s.openingGrosz).amount : null,
    outcome: lot.outcome,
    pledgeGrosz: lot.outcome === 'sold' ? lot.pledge_grosz : null,
    you: { lastBidGrosz: ownLast, highest: lot.high_user_id === viewerId, won: lot.outcome === 'sold' && lot.winner_user_id === viewerId },
  };
}

/** Projector and print: public lot fields only, no viewer-specific data. */
export function publicLot(lot: LotView, s: AuctionSettings, _phase?: Phase) {
  const phase = lotPhase(lot, s);
  const h = handoffAmount(lot, s.openingGrosz);
  return {
    number: lot.number,
    category: lot.category,
    title: { pl: lot.title_pl, en: lot.title_en },
    description: { pl: lot.description_pl, en: lot.description_en },
    fulfillment: { pl: lot.fulfillment_pl, en: lot.fulfillment_en },
    imageUrl: imageUrl(lot.image),
    sample: !!lot.sample,
    openingGrosz: openingOf(lot, s.openingGrosz),
    highGrosz: lot.high_grosz,
    handoffGrosz: phase === 'closed' ? h.amount : null,
    handoffSource: phase === 'closed' ? h.source : null,
    mode: modeOf(lot),
    closesAt: lotClosesAt(lot, s),
    closed: phase === 'closed',
    stageOrder: lot.stage_order,
    outcome: lot.outcome,
  };
}

export function auctionState(s: AuctionSettings, phase: Phase) {
  return {
    phase,
    opensAt: s.opensAt,
    closesAt: s.closesAt,
    closedAt: phase === 'closed' ? (s.closedAt ?? s.closesAt) : null,
    closedReason: phase === 'closed' ? (s.closedReason ?? 'scheduled') : null,
    canteenClosesAt: s.canteenClosesAt,
    canteenPhase: phaseOf(s, new Date(), 'canteen'),
    canteenClosedAt: s.canteenClosedAt,
    canteenClosedReason: s.canteenClosedReason,
    paused: s.state === 'paused',
    openingGrosz: s.openingGrosz,
    incrementGrosz: s.incrementGrosz,
    maxBidGrosz: MAX_BID_GROSZ,
    serverTime: new Date().toISOString(),
    timeZone: 'Europe/Warsaw',
  };
}
