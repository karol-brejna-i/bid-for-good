import type { Config } from '../config.ts';

export type Severity = 'critical' | 'warning' | 'info';
export interface Alert { key: string; severity: Severity; text: string; at: string }
/** Delivers one alert. May throw; the alerter catches and logs (without secrets). */
export interface AlertSink { kind: string; send(a: Alert): Promise<void> }

export interface Alerter {
  /** Fire-and-forget: never throws and never awaits network I/O on the caller's path. */
  notify(key: string, severity: Severity, text: string, opts?: { throttleMs?: number }): void;
  /** Resolves when every in-flight delivery has settled (tests, shutdown); totals are lifetime counts. */
  flush(timeoutMs?: number): Promise<{ sent: number; failed: number }>;
  readonly kind: string;
}

/** The part of Config the alerter reads. Structural, so it accepts Config before and after `alerts` is added to it. */
export interface AlertCfg {
  env: Config['env'];
  alerts?: { telegramBotToken: string; telegramChatId: string; telegramApiBase: string; label: string };
}

const MAX_TEXT = 600;

/** Removes anything that must not leave the app: emails, sign-in codes, tokens, credentials. Caps the length. */
export function scrub(text: string): string {
  const s = String(text)
    .replace(/\bbot\d{6,}:[A-Za-z0-9_-]{30,}/g, '<secret>')
    .replace(/(?<![\w:])\d{6,}:[A-Za-z0-9_-]{30,}/g, '<secret>')
    .replace(/\bre_[A-Za-z0-9_]{10,}/g, '<secret>')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1<secret>@')
    .replace(/([?&]t=|\btoken=)[^&\s"'<>]+/gi, '$1<token>')
    .replace(/<?[\w.+%-]+@[\w-]+(?:\.[\w-]+)+>?/g, '<email>')
    .replace(/(?<!\d)\d{6}(?!\d)/g, '<code>');
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + '…' : s;
}

const ICON: Record<Severity, string> = { critical: '🚨', warning: '⚠️', info: 'ℹ️' };
const THROTTLE_MS: Record<Severity, number> = { critical: 5 * 60_000, warning: 15 * 60_000, info: 0 };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const errName = (e: unknown) => (e instanceof Error ? e.name : 'Error');

export function telegramSink(cfg: AlertCfg, opts: { timeoutMs?: number; retryDelayMs?: number } = {}): AlertSink {
  const a = cfg.alerts;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const retryDelayMs = opts.retryDelayMs ?? 1000;
  return {
    kind: 'telegram',
    async send(alert) {
      if (!a) throw new Error('not configured');
      // The URL holds the bot token: it is never logged and never part of an error message.
      const url = `${a.telegramApiBase.replace(/\/+$/, '')}/bot${a.telegramBotToken}/sendMessage`;
      const body = JSON.stringify({
        chat_id: a.telegramChatId,
        text: `${ICON[alert.severity]} [${a.label}] ${alert.text}`,
        ...(alert.severity === 'info' ? { disable_notification: true } : {}),
      });
      // Returns null on success, else the failure (error name or status) and how long to wait before retrying.
      const attempt = async (): Promise<{ why: string; wait: number } | null> => {
        try {
          const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(timeoutMs) });
          if (res.ok) { await res.arrayBuffer().catch(() => {}); return null; }
          const raw = await res.text().catch(() => '');
          if (res.status === 429) {
            let ra = 1;
            try { ra = Number(JSON.parse(raw)?.parameters?.retry_after ?? 1); } catch { /* keep default */ }
            return { why: 'HTTP 429', wait: Math.min(Number.isFinite(ra) ? Math.max(ra, 0) : 1, 10) * 1000 };
          }
          if (res.status >= 500) return { why: 'HTTP ' + res.status, wait: retryDelayMs };
          return { why: 'HTTP ' + res.status, wait: -1 };
        } catch (e) {
          return { why: errName(e), wait: retryDelayMs };
        }
      };
      const first = await attempt();
      if (!first) return;
      if (first.wait < 0) throw new Error(first.why);
      await sleep(first.wait);
      const second = await attempt();
      if (second) throw new Error(second.why);
    },
  };
}

export function consoleSink(): AlertSink {
  return { kind: 'console', async send(a) { console.warn('[alert] ' + a.severity + ' ' + a.key + ': ' + a.text); } };
}

export function nullSink(): AlertSink & { sent: Alert[] } {
  const sent: Alert[] = [];
  return { kind: 'null', sent, async send(a) { sent.push(a); } };
}

const warsawHm = (ms: number) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

export function createAlerter(cfg: AlertCfg, opts: { sink?: AlertSink; now?: () => number } = {}): Alerter {
  const now = opts.now ?? Date.now;
  const a = cfg.alerts;
  let sink = opts.sink;
  if (!sink) {
    if (a?.telegramBotToken && a.telegramChatId) sink = telegramSink(cfg);
    else {
      sink = cfg.env === 'test' ? nullSink() : consoleSink();
      if (cfg.env === 'production') console.warn('[alert] Telegram not configured; alerts go to the log only');
    }
  }
  const s = sink;
  const state = new Map<string, { lastSent: number; suppressed: number; firstAt: number }>();
  const inflight = new Set<Promise<void>>();
  let sent = 0, failed = 0;

  function deliver(alert: Alert) {
    const p = (async () => { await s.send(alert); })().then(
      () => { sent++; },
      (e) => {
        failed++;
        try { console.error(`[alert] ${s.kind} failed: ${e instanceof Error ? e.message || e.name : errName(e)}`); } catch { /* ignore */ }
      },
    ).finally(() => inflight.delete(p));
    inflight.add(p);
  }

  return {
    kind: s.kind,
    notify(key, severity, text, o) {
      try {
        const t = now();
        const st = state.get(key);
        const window = o?.throttleMs ?? THROTTLE_MS[severity];
        if (st && window > 0 && t - st.lastSent < window) {
          if (st.suppressed++ === 0) st.firstAt = t;
          return;
        }
        let msg = scrub(text);
        if (st && st.suppressed > 0) msg += ` (+${st.suppressed} more since ${warsawHm(st.firstAt)})`;
        state.set(key, { lastSent: t, suppressed: 0, firstAt: 0 });
        deliver({ key, severity, text: msg, at: new Date(t).toISOString() });
      } catch { /* alerting must never fail the caller */ }
    },
    async flush(timeoutMs = 5000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...inflight]),
          new Promise<void>((r) => { timer = setTimeout(r, timeoutMs); }),
        ]);
      } catch { /* never rejects */ } finally { clearTimeout(timer); }
      return { sent, failed };
    },
  };
}
