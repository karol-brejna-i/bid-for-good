import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { HttpError } from '../domain/errors.ts';
import type { Alerter } from '../alerts/index.ts';

export interface Mail { to: string; subject: string; text: string; html?: string }
/** A single transport. send() throws when the provider refuses or cannot be reached. */
export interface Transport { send(mail: Mail): Promise<void>; kind: string }
/** What the app uses: sends through the first provider that accepts and reports which one did. */
export interface Mailer { send(mail: Mail): Promise<{ provider: string }>; kind: string; entries?: OutboxEntry[] }
export interface OutboxEntry extends Mail { at: string }

/** Development transport: keeps messages in memory (for the dev outbox page and tests) and appends them to data/mail/outbox.log. */
export function outboxTransport(cfg: Config): Transport & { entries: OutboxEntry[] } {
  const dir = join(cfg.dataDir, 'mail');
  mkdirSync(dir, { recursive: true });
  const entries: OutboxEntry[] = [];
  return {
    kind: 'outbox',
    entries,
    async send(mail) {
      const e = { ...mail, at: new Date().toISOString() };
      entries.push(e);
      if (entries.length > 500) entries.shift();
      appendFileSync(join(dir, 'outbox.log'), '\n==== ' + e.at + ' to ' + e.to + '\nSubject: ' + e.subject + '\n\n' + e.text + '\n');
    },
  };
}

/** SMTP transport (nodemailer). The URL carries the credentials for the configured relay. */
export async function smtpTransport(cfg: Config, url: string, kind: string): Promise<Transport> {
  const nodemailer = await import('nodemailer');
  const transport = nodemailer.createTransport(url, { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  return {
    kind,
    async send(mail) {
      await transport.sendMail({
        from: cfg.mailFrom, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html,
        headers: { 'Auto-Submitted': 'auto-generated' },
      });
    },
  };
}

/** Calendar day in Europe/Warsaw (YYYY-MM-DD). */
export function warsawDay(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Short, secret-free description of a send failure (SMTP code and the first line of the reply). */
export function describeError(e: unknown): string {
  const err = e as { responseCode?: number; code?: string; response?: string; message?: string };
  const reason = String(err.response ?? err.message ?? 'unknown').split('\n')[0].slice(0, 160);
  return (reason.startsWith(String(err.responseCode ?? '\0')) ? reason : [err.responseCode, err.code, reason].filter(Boolean).join(' '));
}

function bump(db: Db, provider: string, field: 'sent' | 'failed', error: string | null) {
  const at = new Date().toISOString();
  db.prepare(
    `INSERT INTO mail_counts (day, provider, sent, failed, last_error, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(day, provider) DO UPDATE SET ${field} = ${field} + 1, last_error = COALESCE(excluded.last_error, last_error), updated_at = excluded.updated_at`,
  ).run(warsawDay(), provider, field === 'sent' ? 1 : 0, field === 'failed' ? 1 : 0, error, at);
}

export interface Provider { name: string; transport: Transport; dailyLimit: number | null }

/**
 * Sends through the providers in order. A provider that has reached its daily limit is skipped when
 * another one is configured after it; a refusal or connection failure moves on to the next provider.
 * Every attempt is counted per Warsaw day. When every provider fails, the caller gets 503 mail_unavailable.
 */
export function failoverMailer(db: Db, providers: Provider[], alerter?: Alerter): Mailer {
  const entries = providers.map((p) => (p.transport as { entries?: OutboxEntry[] }).entries).find(Boolean);
  return {
    kind: providers.map((p) => p.transport.kind).join('+'),
    entries,
    async send(mail) {
      const day = warsawDay();
      const errors: string[] = [];
      for (let i = 0; i < providers.length; i++) {
        const p = providers[i];
        const last = i === providers.length - 1;
        if (!last && p.dailyLimit !== null) {
          const row = db.prepare('SELECT sent FROM mail_counts WHERE day = ? AND provider = ?').get(day, p.name) as { sent: number } | undefined;
          if ((row?.sent ?? 0) >= p.dailyLimit) continue;
        }
        try {
          await p.transport.send(mail);
          bump(db, p.name, 'sent', null);
          if (alerter && errors.length) alerter.notify('mail.failover', 'warning', 'Mail failover: ' + errors.join('; ') + '; delivered via ' + p.name);
          // Read right after bump with no await in between, so concurrent sends each see their own count.
          if (alerter && p.dailyLimit !== null) quotaAlerts(alerter, p, sentToday(db, day, p.name) - 1, i < providers.length - 1);
          return { provider: p.name };
        } catch (e) {
          const why = describeError(e);
          errors.push(p.name + ' refused: ' + why);
          bump(db, p.name, 'failed', why);
          console.error('[mail] ' + p.name + ' (' + p.transport.kind + ') refused: ' + why);
        }
      }
      alerter?.notify('mail.unavailable', 'critical', 'Sign-ins are failing: all mail providers refused. ' + errors.join('; '));
      throw new HttpError(503, 'mail_unavailable');
    },
  };
}

function sentToday(db: Db, day: string, provider: string): number {
  return ((db.prepare('SELECT sent FROM mail_counts WHERE day = ? AND provider = ?').get(day, provider) as { sent: number } | undefined)?.sent ?? 0);
}

/** Alerts when this send took the provider's counter across 80 % or 100 % of its daily limit (restart-safe and race-free: the count comes from the DB right after the bump). */
function quotaAlerts(alerter: Alerter, p: Provider, before: number, hasLater: boolean) {
  const limit = p.dailyLimit as number;
  const after = before + 1;
  const t80 = Math.ceil(0.8 * limit);
  if (before < limit && after >= limit) {
    alerter.notify('mail.quota100', hasLater ? 'warning' : 'critical', `Mail provider ${p.name} reached its daily limit (${after}/${limit}); ` + (hasLater ? 'new mail goes to the fallback' : 'no fallback configured, sign-ins will fail'));
  } else if (before < t80 && after >= t80) {
    alerter.notify('mail.quota80', 'warning', `Mail provider ${p.name} at ${after}/${limit} of its daily limit`);
  }
}

/** Builds the app mailer from config: outbox in development, or SMTP primary plus optional SMTP fallback. */
export async function createMailer(cfg: Config, db: Db, alerter?: Alerter): Promise<Mailer> {
  if (cfg.mailTransport === 'outbox') return failoverMailer(db, [{ name: 'outbox', transport: outboxTransport(cfg), dailyLimit: null }], alerter);
  if (!cfg.smtpUrl) throw new Error('SMTP_URL is required for MAIL_TRANSPORT=smtp');
  const providers: Provider[] = [{ name: 'primary', transport: await smtpTransport(cfg, cfg.smtpUrl, 'smtp'), dailyLimit: cfg.mailDailyLimitPrimary }];
  if (cfg.smtpFallbackUrl) providers.push({ name: 'fallback', transport: await smtpTransport(cfg, cfg.smtpFallbackUrl, 'smtp'), dailyLimit: null });
  return failoverMailer(db, providers, alerter);
}

export interface MailStats {
  day: string;
  providers: { name: string; sent: number; failed: number; limit: number | null; lastError: string | null }[];
  fallbackConfigured: boolean;
  warning: boolean; // primary at or above 80 % of its daily limit
}

export function mailStats(db: Db, cfg: Config): MailStats {
  const day = warsawDay();
  const rows = db.prepare('SELECT provider, sent, failed, last_error FROM mail_counts WHERE day = ?').all(day) as { provider: string; sent: number; failed: number; last_error: string | null }[];
  const names = cfg.mailTransport === 'outbox' ? ['outbox'] : ['primary', ...(cfg.smtpFallbackUrl ? ['fallback'] : [])];
  const providers = names.map((name) => {
    const r = rows.find((x) => x.provider === name);
    return { name, sent: r?.sent ?? 0, failed: r?.failed ?? 0, limit: name === 'primary' ? cfg.mailDailyLimitPrimary : null, lastError: r?.last_error ?? null };
  });
  const primary = providers.find((p) => p.name === 'primary');
  return { day, providers, fallbackConfigured: !!cfg.smtpFallbackUrl, warning: !!primary && primary.sent >= 0.8 * cfg.mailDailyLimitPrimary };
}
