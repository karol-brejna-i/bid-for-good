// Post-auction thank-you mails: who gets one, what it says, and sending it (one recipient at a time).
import { createHash } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Db } from '../db/index.ts';
import type { Mailer } from '../mail/index.ts';
import { describeError } from '../mail/index.ts';
import { donorThanksMail, editedMail, winnerThanksMail, type MailContact } from '../mail/thanks.ts';
import { HttpError } from './errors.ts';
import { totals } from './reports.ts';
import { formatAccount, transferTitle } from './transfer.ts';

export interface RecipientLot { number: string; title: { pl: string; en: string }; outcome: 'sold' | 'unsold'; pledgeGrosz: number | null; paid: boolean }
export type EmailSource = 'account' | 'lot' | 'name_match' | 'previous';
export interface Recipient {
  key: string;
  kind: 'winner' | 'donor';
  name: string;
  suggestedEmail: string | null;
  emailSource: EmailSource | null;
  lots: RecipientLot[];
  totalGrosz: number;
  dueGrosz: number;
  lastSent: { email: string; at: string; byName: string } | null;
  lastFailure: { email: string; at: string; error: string } | null;
  /** Filled in by withEdits(): the operator's saved edit, if any. */
  edited?: EditedInfo | null;
}
export interface EditedInfo { at: string; byName: string; stale: boolean }
export interface ThanksData {
  winners: Recipient[];
  donors: Recipient[];
  problems: { lotsWithoutResult: string[]; lotsWithoutDonor: string[] };
}

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const normName = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const normEmail = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const byNumber = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function firstNameOf(name: string): string | null {
  return name.trim().split(/\s+/)[0] || null;
}

interface Row {
  number: string; title_pl: string; title_en: string; category: string;
  outcome: 'sold' | 'unsold'; winner_user_id: number | null; pledge_grosz: number | null; settlement: string | null;
  donor_name: string | null; donor_email: string | null; donor_user_id: number | null;
}

/** Everything the panel shows: recipients with suggested addresses, send history and problems. */
export function buildThanks(db: Db): ThanksData {
  const rows = db.prepare(
    `SELECT l.number, l.title_pl, l.title_en, l.category, r.outcome, r.winner_user_id, r.pledge_grosz, s.status AS settlement,
            l.donor_name, l.donor_email, l.donor_user_id
     FROM lots l LEFT JOIN results r ON r.lot_id = l.id LEFT JOIN settlements s ON s.lot_id = l.id
     WHERE l.status = 'confirmed' ORDER BY l.number`).all() as unknown as (Omit<Row, 'outcome'> & { outcome: Row['outcome'] | null })[];
  const users = db.prepare('SELECT id, email, display_name FROM users').all() as { id: number; email: string; display_name: string }[];
  const userById = new Map(users.map((u) => [u.id, u]));
  const usersByName = new Map<string, number[]>();
  for (const u of users) { const n = normName(u.display_name); if (n) usersByName.set(n, [...(usersByName.get(n) ?? []), u.id]); }

  const lotsWithoutResult = rows.filter((r) => !r.outcome).map((r) => r.number);
  const withResult = rows.filter((r): r is Row => !!r.outcome);
  const lotOf = (r: Row): RecipientLot => ({
    number: r.number, title: { pl: r.title_pl, en: r.title_en || r.title_pl }, outcome: r.outcome, pledgeGrosz: r.outcome === 'sold' ? r.pledge_grosz : null,
    paid: r.outcome === 'sold' && (r.settlement === 'verified' || r.settlement === 'handed_over'),
  });

  // Winners
  const winners: Recipient[] = [];
  const wmap = new Map<number, Row[]>();
  for (const r of withResult) if (r.outcome === 'sold' && r.winner_user_id !== null) wmap.set(r.winner_user_id, [...(wmap.get(r.winner_user_id) ?? []), r]);
  for (const [uid, rs] of wmap) {
    const u = userById.get(uid);
    const lots = rs.map(lotOf);
    winners.push({
      key: 'winner:' + uid, kind: 'winner', name: u?.display_name ?? '', suggestedEmail: u?.email ?? null, emailSource: u ? 'account' : null,
      lots, totalGrosz: lots.reduce((s, l) => s + (l.pledgeGrosz ?? 0), 0), dueGrosz: lots.filter((l) => !l.paid).reduce((s, l) => s + (l.pledgeGrosz ?? 0), 0),
      lastSent: null, lastFailure: null,
    });
  }

  // Donors: union-find over shared user, email or normalized name
  const lotsWithoutDonor: string[] = [];
  const dl: Row[] = [];
  for (const r of withResult) {
    if (!r.donor_user_id && !normEmail(r.donor_email) && !normName(r.donor_name)) lotsWithoutDonor.push(r.number); else dl.push(r);
  }
  const parent = dl.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const seen = new Map<string, number>();
  dl.forEach((r, i) => {
    const ids = [r.donor_user_id ? 'u:' + r.donor_user_id : '', normEmail(r.donor_email) ? 'e:' + normEmail(r.donor_email) : '', normName(r.donor_name) ? 'n:' + normName(r.donor_name) : ''].filter(Boolean);
    for (const id of ids) { const j = seen.get(id); if (j === undefined) seen.set(id, i); else parent[find(i)] = find(j); }
  });
  const groups = new Map<number, Row[]>();
  dl.forEach((r, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), r]));
  const donors: Recipient[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => byNumber(a.number, b.number));
    const linked = g.map((r) => (r.donor_user_id ? userById.get(r.donor_user_id) : undefined)).find(Boolean);
    const lotEmail = g.map((r) => (r.donor_email ?? '').trim()).find(Boolean);
    let email: string | null = null; let source: EmailSource | null = null;
    if (linked) { email = linked.email; source = 'account'; }
    else if (lotEmail) { email = lotEmail; source = 'lot'; }
    else {
      const ids = new Set<number>();
      for (const r of g) for (const id of usersByName.get(normName(r.donor_name)) ?? []) ids.add(id);
      if (ids.size === 1) { email = userById.get([...ids][0])!.email; source = 'name_match'; }
    }
    const lots = g.map(lotOf);
    donors.push({
      key: 'donor:' + g.map((r) => r.number).join(','), kind: 'donor',
      name: linked?.display_name || g.map((r) => (r.donor_name ?? '').trim()).find(Boolean) || '',
      suggestedEmail: email, emailSource: source, lots, totalGrosz: lots.reduce((s, l) => s + (l.pledgeGrosz ?? 0), 0), dueGrosz: 0,
      lastSent: null, lastFailure: null,
    });
  }

  // History
  const sentQ = db.prepare("SELECT t.email, t.sent_at, u.display_name FROM thanks_mails t LEFT JOIN users u ON u.id = t.sent_by WHERE t.recipient_key = ? AND t.status = 'sent' ORDER BY t.sent_at DESC, t.id DESC LIMIT 1");
  const failQ = db.prepare("SELECT email, sent_at, error FROM thanks_mails WHERE recipient_key = ? AND status = 'failed' ORDER BY sent_at DESC, id DESC LIMIT 1");
  for (const r of [...winners, ...donors]) {
    const s = sentQ.get(r.key) as { email: string; sent_at: string; display_name: string | null } | undefined;
    if (s) { r.lastSent = { email: s.email, at: s.sent_at, byName: s.display_name ?? '' }; r.suggestedEmail = s.email; r.emailSource = 'previous'; }
    const f = failQ.get(r.key) as { email: string; sent_at: string; error: string | null } | undefined;
    if (f && (!s || f.sent_at > s.sent_at)) r.lastFailure = { email: f.email, at: f.sent_at, error: f.error ?? '' };
  }
  const order = (a: Recipient, b: Recipient) => a.name.localeCompare(b.name, 'pl') || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  winners.sort(order); donors.sort(order);
  return { winners, donors, problems: { lotsWithoutResult, lotsWithoutDonor } };
}

export function contactsOf(db: Db): MailContact[] {
  return db.prepare("SELECT u.display_name AS name, u.email FROM users u WHERE u.contact = 1 AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role = 'organizer') ORDER BY u.display_name").all() as unknown as MailContact[];
}

export function findRecipient(db: Db, key: string): Recipient {
  const d = buildThanks(db);
  const r = [...d.winners, ...d.donors].find((x) => x.key === key);
  if (!r) throw new HttpError(404, 'recipient_not_found');
  return r;
}

export function renderThanks(db: Db, cfg: Config, r: Recipient): { subject: string; text: string; html: string } {
  const common = { firstName: firstNameOf(r.name), auctionTotalGrosz: totals(db).pledgedGrosz, contacts: contactsOf(db) };
  if (r.kind === 'donor') return donorThanksMail({ ...common, lots: r.lots.map((l) => ({ number: l.number, title: l.title, outcome: l.outcome, pledgeGrosz: l.pledgeGrosz })) });
  const t = cfg.charity.transfer;
  const unpaid = r.lots.filter((l) => !l.paid);
  return winnerThanksMail({
    ...common,
    lots: r.lots.map((l) => ({ number: l.number, title: l.title, pledgeGrosz: l.pledgeGrosz ?? 0, paid: l.paid })),
    benevityUrl: cfg.charity.benevityUrl,
    winsUrl: cfg.publicBaseUrl + '/#wins',
    transfer: t ? { recipient: t.recipient, accountDisplay: formatAccount(t.account), amountGrosz: unpaid.reduce((s, l) => s + (l.pledgeGrosz ?? 0), 0), title: transferTitle(t.titlePrefix, unpaid.map((l) => l.number).join(', ')) } : null,
  });
}

interface OverrideRow { subject: string; text: string; generated_hash: string; updated_at: string; by_name: string | null }
const hashOf = (subject: string, text: string) => createHash('sha256').update(subject + '\n' + text).digest('hex');
export const normText = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd();

export function getOverride(db: Db, key: string): OverrideRow | null {
  return (db.prepare('SELECT o.subject, o.text, o.generated_hash, o.updated_at, u.display_name AS by_name FROM thanks_overrides o LEFT JOIN users u ON u.id = o.updated_by WHERE o.recipient_key = ?').get(key) as OverrideRow | undefined) ?? null;
}

type Mail = { subject: string; text: string; html: string };
function editedInfo(o: OverrideRow | null, generated: Mail): EditedInfo | null {
  return o ? { at: o.updated_at, byName: o.by_name ?? '', stale: hashOf(generated.subject, generated.text) !== o.generated_hash } : null;
}

/** Generated mail, the operator's override (if any) and the effective mail (override wins). */
export function mailFor(db: Db, cfg: Config, r: Recipient): { generated: Mail; edited: EditedInfo | null; effective: Mail; overrideAt: string | null } {
  const generated = renderThanks(db, cfg, r);
  const o = getOverride(db, r.key);
  return { generated, edited: editedInfo(o, generated), effective: o ? editedMail(o.subject, o.text) : generated, overrideAt: o?.updated_at ?? null };
}

export function withEdits(db: Db, cfg: Config, rs: Recipient[]): Recipient[] {
  return rs.map((r) => ({ ...r, edited: mailFor(db, cfg, r).edited }));
}

export function saveOverride(db: Db, cfg: Config, actorId: number, key: string, subjectIn: string, textIn: string): EditedInfo | null {
  const r = findRecipient(db, key);
  const subject = subjectIn.trim();
  const text = normText(textIn);
  if (!subject || subject.length > 300 || /[\r\n]/.test(subject)) throw new HttpError(400, 'invalid_field', { field: 'subject' });
  if (!text.trim() || text.length > 20000) throw new HttpError(400, 'invalid_field', { field: 'text' });
  const gen = renderThanks(db, cfg, r);
  if (subject === gen.subject && text === normText(gen.text)) { clearOverride(db, key); return null; }
  db.prepare('INSERT INTO thanks_overrides (recipient_key, subject, text, generated_hash, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(recipient_key) DO UPDATE SET subject = excluded.subject, text = excluded.text, generated_hash = excluded.generated_hash, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
    .run(key, subject, text, hashOf(gen.subject, gen.text), actorId, new Date().toISOString());
  return editedInfo(getOverride(db, key), gen);
}

export function clearOverride(db: Db, key: string): boolean {
  return Number(db.prepare('DELETE FROM thanks_overrides WHERE recipient_key = ?').run(key).changes) > 0;
}

const inFlight = new Set<string>();

export interface SendResult { key: string; email: string; status: 'sent' | 'skipped' | 'failed'; provider?: string; error?: string }

export async function sendThanks(db: Db, cfg: Config, mailer: Mailer, o: { key: string; email: string; resend: boolean; overrideAt?: string | null; actorId: number; audit: (action: string, data: Record<string, unknown>) => void }): Promise<SendResult> {
  const r = findRecipient(db, o.key);
  const email = o.email.trim();
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'invalid_field', { field: 'email' });
  if (inFlight.has(o.key)) throw new HttpError(409, 'send_in_progress');
  inFlight.add(o.key);
  try {
    if (r.lastSent && !o.resend) return { key: o.key, email, status: 'skipped' };
    const m = mailFor(db, cfg, r);
    // Strict: the caller must name the override version it reviewed (null = none). Missing counts as null.
    if ((o.overrideAt ?? null) !== m.overrideAt) throw new HttpError(409, 'override_changed');
    // An override written against older data is never sent; the operator re-saves or restores the generated text.
    if (m.edited?.stale) throw new HttpError(409, 'override_stale');
    const mail = m.effective;
    const edited = m.edited !== null;
    const lots = r.lots.map((l) => l.number);
    const insert = db.prepare('INSERT INTO thanks_mails (kind, recipient_key, email, lots, status, provider, error, sent_by, sent_at, edited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    let provider: string;
    try {
      ({ provider } = await mailer.send({ to: email, ...mail }));
    } catch (e) {
      const error = describeError(e);
      insert.run(r.kind, o.key, email, JSON.stringify(lots), 'failed', null, error, o.actorId, new Date().toISOString(), edited ? 1 : 0);
      o.audit('thanks.failed', { email, lots, resend: o.resend, edited, error });
      throw new HttpError(503, 'mail_unavailable');
    }
    // Delivered: a failure to record it must not be reported as a failed send (a retry would mail the person twice).
    try {
      insert.run(r.kind, o.key, email, JSON.stringify(lots), 'sent', provider, null, o.actorId, new Date().toISOString(), edited ? 1 : 0);
      o.audit('thanks.sent', { email, lots, resend: o.resend, edited });
    } catch (e) {
      console.error('[thanks] sent to recipient ' + o.key + ' but could not record it: ' + (e as Error).message);
    }
    return { key: o.key, email, status: 'sent', provider };
  } finally {
    inFlight.delete(o.key);
  }
}
