import { createHash } from 'node:crypto';
import QRCode from 'qrcode';
import type { Router } from '../http/kit.ts';
import { Raw, redirect } from '../http/kit.ts';
import type { AppDeps } from '../app.ts';
import { notFound } from '../domain/errors.ts';
import { getSetting } from '../domain/settings.ts';
import { seed, wipe } from '../seed.ts';
import { formatAccount } from '../domain/transfer.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function lotUrl(base: string, number: string) { return base + '/l/' + number; }

async function qrSvg(text: string) {
  return QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, color: { dark: '#182C3C', light: '#FFFFFF' } });
}

export function publicRoutes(r: Router, { db, cfg, storage, mailer, health, build }: AppDeps) {
  r.get('/api/health', 'public', () => {
    db.prepare('SELECT 1').get();
    if (Date.now() - health.lastTickAt > 15_000) return new Raw(503, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify({ ok: false, reason: 'ticker_stale' }));
    return { ok: true, time: new Date().toISOString() };
  });

  r.get('/api/version', 'public', () => ({ tag: build.tag, commit: build.commit, dirty: build.dirty }));

  r.get('/api/content', 'public', () => ({
    cause: JSON.parse(getSetting(db, 'content.cause') ?? 'null'),
    rules: JSON.parse(getSetting(db, 'content.rules') ?? 'null'),
    categories: JSON.parse(getSetting(db, 'content.categories') ?? '[]'),
    charity: {
      benevityUrl: cfg.charity.benevityUrl, shortUrl: cfg.charity.shortUrl || null, directTransfer: !!cfg.charity.transfer,
      // The beneficiary's account is public (it is on their website); amounts and lot titles stay under My wins.
      transferAccount: cfg.charity.transfer ? { recipient: cfg.charity.transfer.recipient, account: cfg.charity.transfer.account, accountDisplay: formatAccount(cfg.charity.transfer.account) } : null,
    },
  }));

  // Short per-lot link used by QR codes and print: /l/02 -> the lot page (sign-in returns there).
  r.get('/l/:number', 'public', (c) => {
    if (!/^\d{2,3}$/.test(c.params.number)) throw notFound();
    return redirect('/#lot/' + c.params.number);
  });

  r.get('/qr/lot/:file', 'public', async (c) => {
    const m = /^(\d{2,3})\.svg$/.exec(c.params.file);
    if (!m) throw notFound();
    return new Raw(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' }, await qrSvg(lotUrl(cfg.publicBaseUrl, m[1])));
  });
  r.get('/qr/charity.svg', 'public', async () =>
    new Raw(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' }, await qrSvg(cfg.charity.shortUrl || cfg.charity.benevityUrl)));

  // Media: /media/<key> where key may contain one or two path segments.
  // Content-hash ETag + no-cache: a re-seeded image under the same name is never served stale.
  const media = (key: string, req: { headers: Record<string, string | string[] | undefined> }) => {
    const f = storage.get(key);
    if (!f) throw notFound();
    const etag = '"' + createHash('sha1').update(f.data).digest('hex').slice(0, 20) + '"';
    if (req.headers['if-none-match'] === etag) return new Raw(304, { etag, 'cache-control': 'no-cache' }, '');
    return new Raw(200, { 'content-type': f.type, etag, 'cache-control': 'no-cache' }, f.data);
  };
  r.get('/media/:a', 'public', (c) => media(c.params.a, c.req));
  r.get('/media/:a/:b', 'public', (c) => media(c.params.a + '/' + c.params.b, c.req));

  if (cfg.devTools) {
    // Test helper: wipe and re-seed in place. Never registered when DEV_TOOLS is off (forced off in production).
    r.post('/api/dev/reset', 'public', (c) => {
      wipe(db);
      const preset = c.body.window === 'config' ? 'config' : 'rehearsal';
      const out = seed(db, cfg, storage, { window: preset });
      if (mailer.entries) mailer.entries.length = 0;
      return { reset: true, lots: out.lots };
    });
    r.get('/api/dev/outbox', 'public', (c) => {
      const to = c.url.searchParams.get('to');
      const entries = (mailer.entries ?? []).filter((e) => !to || e.to === to.toLowerCase());
      return { entries };
    });
    r.get('/dev/outbox', 'public', () => {
      const items = [...(mailer.entries ?? [])].reverse().map((e) =>
        '<article><h2>' + esc(e.subject) + '</h2><p>' + esc(e.to) + ' · ' + esc(e.at) + '</p><pre>' +
        esc(e.text).replace(/(https?:\/\/[^\s]+)/g, '<a href="$1">$1</a>') + '</pre></article>').join('');
      return new Raw(200, { 'content-type': 'text/html; charset=utf-8' },
        '<!doctype html><meta charset="utf-8"><title>Dev outbox</title><link rel="stylesheet" href="/tokens.css"><style>body{font:16px system-ui;margin:2rem;color:#182C3C}article{border:1px solid #CDD9E2;border-radius:12px;padding:1rem;margin:1rem 0}pre{white-space:pre-wrap}</style>' +
        '<h1>Dev outbox (no real email is sent)</h1>' + (items || '<p>No messages yet.</p>'));
    });
  }
}
