// Organizer panel for the post-auction thank-you mails to winners and donors.
import type { Router } from '../http/kit.ts';
import type { AppDeps } from '../app.ts';
import { audit } from '../domain/audit.ts';
import { badRequest, HttpError } from '../domain/errors.ts';
import { totals } from '../domain/reports.ts';
import { mailStats } from '../mail/index.ts';
import { buildThanks, clearOverride, contactsOf, EMAIL_RE, findRecipient, mailFor, saveOverride, sendThanks, withEdits } from '../domain/thanks.ts';

export function thanksRoutes(r: Router, deps: AppDeps) {
  const { db, cfg, mailer } = deps;

  r.get('/api/admin/thanks', 'organizer', () => ({
    mail: mailStats(db, cfg),
    auctionTotalGrosz: totals(db).pledgedGrosz,
    allowedEmailDomain: cfg.allowedEmailDomain,
    contacts: contactsOf(db),
    ...(() => { const d = buildThanks(db); return { ...d, winners: withEdits(db, cfg, d.winners), donors: withEdits(db, cfg, d.donors) }; })(),
  }));

  r.get('/api/admin/thanks/preview', 'organizer', (c) => {
    const rec = findRecipient(db, c.url.searchParams.get('key') ?? '');
    const email = (c.url.searchParams.get('email') ?? '').trim();
    const m = mailFor(db, cfg, rec);
    return { to: email || rec.suggestedEmail, ...m.effective, generated: m.generated, edited: m.edited };
  });

  r.put('/api/admin/thanks/override', 'organizer', (c) => {
    const { key, subject, text } = c.body;
    if (typeof key !== 'string' || !key) throw badRequest('invalid_field', { field: 'key' });
    const actorId = c.session!.user.id;
    // Unknown key is reported before field validation.
    findRecipient(db, key);
    if (typeof subject !== 'string') throw badRequest('invalid_field', { field: 'subject' });
    if (typeof text !== 'string') throw badRequest('invalid_field', { field: 'text' });
    const edited = saveOverride(db, cfg, actorId, key, subject, text);
    audit(db, actorId, 'thanks.override_saved', 'thanks', key, { key });
    return { edited };
  });

  r.delete('/api/admin/thanks/override', 'organizer', (c) => {
    const key = c.url.searchParams.get('key') ?? '';
    if (!key) throw badRequest('invalid_field', { field: 'key' });
    const actorId = c.session!.user.id;
    // Unknown recipient is a 404 unless an orphaned override still exists and can be cleared.
    const d = buildThanks(db);
    const known = [...d.winners, ...d.donors].some((x) => x.key === key);
    const removed = clearOverride(db, key);
    if (!known && !removed) throw new HttpError(404, 'recipient_not_found');
    if (removed) audit(db, actorId, 'thanks.override_cleared', 'thanks', key, { key });
    return { edited: null };
  });

  r.post('/api/admin/thanks/send', 'organizer', async (c) => {
    const { key, email, resend, overrideAt } = c.body;
    if (typeof key !== 'string' || !key) throw badRequest('invalid_field', { field: 'key' });
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      findRecipient(db, key);
      throw badRequest('invalid_field', { field: 'email' });
    }
    const actorId = c.session!.user.id;
    return sendThanks(db, cfg, mailer, { key, email, resend: resend === true, overrideAt: overrideAt === undefined ? undefined : typeof overrideAt === 'string' ? overrideAt : null, actorId, audit: (action, data) => audit(db, actorId, action, 'thanks', key, data) });
  });
}
