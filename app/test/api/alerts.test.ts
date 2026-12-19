import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { scrub, createAlerter, telegramSink, nullSink, consoleSink, type Alert, type AlertSink } from '../../src/alerts/index.ts';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const cfgFor = (apiBase = 'http://127.0.0.1:1', env: 'test' | 'production' | 'development' = 'test') =>
  ({ env, alerts: { telegramBotToken: TOKEN, telegramChatId: '-1001', telegramApiBase: apiBase, label: 'bid-test' } });
const alert = (severity: Alert['severity'], text = 'boom'): Alert => ({ key: 'k', severity, text, at: new Date(0).toISOString() });

type Hit = { url: string; body: any };
async function fakeTelegram(handler: (n: number, hit: Hit, res: http.ServerResponse) => void) {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => { const hit = { url: req.url!, body: JSON.parse(raw || '{}') }; hits.push(hit); handler(hits.length, hit, res); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    hits, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => { server.closeAllConnections(); return new Promise<void>((r) => server.close(() => r())); },
  };
}
const ok = (res: http.ServerResponse) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); };

/** Captures console output while fn runs. */
async function capture(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const orig = { e: console.error, w: console.warn, l: console.log };
  const take = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  console.error = take; console.warn = take; console.log = take;
  try { await fn(); } finally { console.error = orig.e; console.warn = orig.w; console.log = orig.l; }
  return lines;
}

test('AC1 scrub: emails, SMTP replies, codes, tokens, bot tokens, credentials', () => {
  assert.equal(scrub('mail to zed@example.com failed'), 'mail to <email> failed');
  assert.equal(scrub('550 <x@example.com> rejected'), '550 <email> rejected');
  assert.equal(scrub('code 482913 sent'), 'code <code> sent');
  assert.equal(scrub('order 1234567 and 12345'), 'order 1234567 and 12345');
  assert.equal(scrub('GET /a?t=abc123XYZ&x=1'), 'GET /a?t=<token>&x=1');
  assert.equal(scrub('/a?x=1&t=abc.def'), '/a?x=1&t=<token>');
  assert.equal(scrub('token=s3cr3t end'), 'token=<token> end');
  assert.equal(scrub(`url https://api.telegram.org/bot${TOKEN}/sendMessage`), 'url https://api.telegram.org/<secret>/sendMessage');
  assert.equal(scrub(`raw ${TOKEN}`), 'raw <secret>');
  assert.equal(scrub('smtps://resend:re_abcDEF1234_xyz@smtp.resend.com:465'), 'smtps://<secret>@smtp.resend.com:465');
  assert.equal(scrub('key re_abcDEF1234_xyz'), 'key <secret>');
  const long = scrub('a'.repeat(2000));
  assert.equal(long.length, 600);
  assert.ok(long.endsWith('…'));
  assert.equal(scrub('x'.repeat(600)).length, 600);
});

test('AC2 throttle: same key within window suppressed, then summarised; keys independent; info unthrottled', async () => {
  let t = Date.parse('2026-12-24T10:00:00Z'); // 11:00 Warsaw
  const sink = nullSink();
  const al = createAlerter({ env: 'test' }, { sink, now: () => t });
  al.notify('db', 'critical', 'down');
  t += 60_000; al.notify('db', 'critical', 'down');
  t += 60_000; al.notify('other', 'critical', 'x');
  await al.flush();
  assert.deepEqual(sink.sent.map((a) => a.key + ':' + a.text), ['db:down', 'other:x']);
  t = Date.parse('2026-12-24T10:06:00Z');
  al.notify('db', 'critical', 'down');
  al.notify('db', 'critical', 'down'); // throttled again
  await al.flush();
  assert.equal(sink.sent.length, 3);
  assert.equal(sink.sent[2].text, 'down (+1 more since 11:01)');
  assert.equal(sink.sent[2].at, new Date(t).toISOString());

  for (let i = 0; i < 3; i++) al.notify('i', 'info', 'hi');
  al.notify('w', 'warning', 'w'); t += 10 * 60_000; al.notify('w', 'warning', 'w');
  t += 6 * 60_000; al.notify('w', 'warning', 'w');
  al.notify('c', 'critical', 'c', { throttleMs: 1000 }); t += 1001; al.notify('c', 'critical', 'c', { throttleMs: 1000 });
  await al.flush();
  const by = (k: string) => sink.sent.filter((a) => a.key === k).length;
  assert.equal(by('i'), 3);
  assert.equal(by('w'), 2);
  assert.equal(by('c'), 2);
});

test('sink choice and kind', () => {
  assert.equal(createAlerter({ env: 'test' }).kind, 'null');
  assert.equal(createAlerter(cfgFor()).kind, 'telegram');
  assert.equal(createAlerter({ env: 'development' }).kind, 'console');
  assert.equal(createAlerter({ env: 'test' }, { sink: consoleSink() }).kind, 'console');
});

test('production without Telegram logs once and keeps running', async () => {
  const lines = await capture(async () => {
    const al = createAlerter({ env: 'production', alerts: { telegramBotToken: '', telegramChatId: '', telegramApiBase: '', label: 'x' } });
    assert.equal(al.kind, 'console');
    al.notify('a', 'info', 'hello');
    await al.flush();
  });
  assert.equal(lines.filter((l) => l.includes('Telegram not configured; alerts go to the log only')).length, 1);
  assert.ok(lines.some((l) => l === '[alert] info a: hello'));
});

test('AC3 telegram: payload, icon, label, disable_notification only for info', async () => {
  const srv = await fakeTelegram((_, __, res) => ok(res));
  try {
    const sink = telegramSink(cfgFor(srv.base));
    await sink.send(alert('critical', 'db down'));
    await sink.send(alert('warning', 'slow'));
    await sink.send(alert('info', 'fyi'));
    assert.equal(srv.hits[0].url, `/bot${TOKEN}/sendMessage`);
    assert.deepEqual(srv.hits[0].body, { chat_id: '-1001', text: '🚨 [bid-test] db down' });
    assert.deepEqual(srv.hits[1].body, { chat_id: '-1001', text: '⚠️ [bid-test] slow' });
    assert.deepEqual(srv.hits[2].body, { chat_id: '-1001', text: 'ℹ️ [bid-test] fyi', disable_notification: true });
  } finally { await srv.close(); }
});

test('AC3 telegram: one retry on 500, then gives up without leaking the token', async () => {
  const srv = await fakeTelegram((n, _, res) => { if (n === 1) { res.writeHead(500); res.end('oops'); } else ok(res); });
  try {
    await telegramSink(cfgFor(srv.base), { retryDelayMs: 10 }).send(alert('critical'));
    assert.equal(srv.hits.length, 2);
  } finally { await srv.close(); }
  const bad = await fakeTelegram((_, __, res) => { res.writeHead(500); res.end(); });
  try {
    const lines = await capture(async () => {
      const al = createAlerter(cfgFor(bad.base), { sink: telegramSink(cfgFor(bad.base), { retryDelayMs: 10 }) });
      al.notify('k', 'critical', 'x');
      assert.deepEqual(await al.flush(), { sent: 0, failed: 1 });
    });
    assert.equal(bad.hits.length, 2);
    assert.deepEqual(lines, ['[alert] telegram failed: HTTP 500']);
    await assert.rejects(telegramSink(cfgFor(bad.base), { retryDelayMs: 1 }).send(alert('info')), (e: Error) => e.message === 'HTTP 500');
  } finally { await bad.close(); }
});

test('AC3 telegram: 4xx is not retried; network error retried once, error has no URL', async () => {
  const srv = await fakeTelegram((_, __, res) => { res.writeHead(400); res.end('{}'); });
  try {
    await assert.rejects(telegramSink(cfgFor(srv.base), { retryDelayMs: 1 }).send(alert('info')), /HTTP 400/);
    assert.equal(srv.hits.length, 1);
  } finally { await srv.close(); }
  const lines = await capture(async () => {
    const al = createAlerter(cfgFor(), { sink: telegramSink(cfgFor('http://127.0.0.1:1'), { retryDelayMs: 1 }) });
    al.notify('k', 'critical', 'x');
    assert.equal((await al.flush()).failed, 1);
  });
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(TOKEN) && !lines[0].includes('127.0.0.1'));
});

test('AC3 telegram: 429 honours retry_after once', async () => {
  const srv = await fakeTelegram((n, _, res) => {
    if (n === 1) { res.writeHead(429, { 'content-type': 'application/json' }); res.end('{"ok":false,"parameters":{"retry_after":1}}'); } else ok(res);
  });
  try {
    const t0 = Date.now();
    await telegramSink(cfgFor(srv.base), { retryDelayMs: 5 }).send(alert('critical'));
    assert.equal(srv.hits.length, 2);
    assert.ok(Date.now() - t0 >= 900, 'waited about retry_after seconds, not retryDelayMs');
  } finally { await srv.close(); }
  const twice = await fakeTelegram((_, __, res) => { res.writeHead(429); res.end('{"parameters":{"retry_after":0}}'); });
  try {
    await assert.rejects(telegramSink(cfgFor(twice.base)).send(alert('critical')), /HTTP 429/);
    assert.equal(twice.hits.length, 2);
  } finally { await twice.close(); }
});

test('AC3 telegram: hanging server is cut at the timeout; default timeout is 5000', async () => {
  const srv = await fakeTelegram(() => { /* never answers */ });
  try {
    const t0 = Date.now();
    const lines = await capture(async () => {
      const al = createAlerter(cfgFor(srv.base), { sink: telegramSink(cfgFor(srv.base), { timeoutMs: 100, retryDelayMs: 10 }) });
      al.notify('k', 'critical', 'x');
      assert.deepEqual(await al.flush(3000), { sent: 0, failed: 1 });
    });
    assert.equal(srv.hits.length, 2);
    assert.ok(Date.now() - t0 < 2500);
    assert.deepEqual(lines, ['[alert] telegram failed: TimeoutError']);
  } finally { await srv.close(); }
  const seen: number[] = [];
  const orig = AbortSignal.timeout;
  AbortSignal.timeout = ((ms: number) => { seen.push(ms); return orig.call(AbortSignal, ms); }) as typeof AbortSignal.timeout;
  const ok1 = await fakeTelegram((_, __, res) => ok(res));
  try { await telegramSink(cfgFor(ok1.base)).send(alert('info')); } finally { AbortSignal.timeout = orig; await ok1.close(); }
  assert.deepEqual(seen, [5000]);
});

test('AC4 notify is synchronous and never throws: sync throw, reject, hang', async () => {
  const sinks: AlertSink[] = [
    { kind: 'sync', send: () => { throw new Error('sync boom'); } },
    { kind: 'rej', send: async () => { throw new Error('rejected'); } },
    { kind: 'hang', send: () => new Promise<void>(() => {}) },
  ];
  const lines = await capture(async () => {
    for (const sink of sinks) {
      const al = createAlerter({ env: 'test' }, { sink });
      assert.equal(al.notify('k', 'critical', 'secret text user@example.com'), undefined);
      const t0 = Date.now();
      const r = await al.flush(sink.kind === 'hang' ? 50 : 1000);
      assert.deepEqual(r, { sent: 0, failed: sink.kind === 'hang' ? 0 : 1 });
      assert.ok(Date.now() - t0 < 900);
    }
  });
  assert.deepEqual(lines, ['[alert] sync failed: sync boom', '[alert] rej failed: rejected']);
});

test('flush counts sent deliveries and works with nothing in flight', async () => {
  const al = createAlerter({ env: 'test' }, { sink: nullSink() });
  assert.deepEqual(await al.flush(), { sent: 0, failed: 0 });
  al.notify('a', 'info', 'x'); al.notify('a', 'info', 'y');
  assert.deepEqual(await al.flush(), { sent: 2, failed: 0 });
});

test('notify scrubs text before it reaches the sink', async () => {
  const sink = nullSink();
  const al = createAlerter({ env: 'test' }, { sink });
  al.notify('m', 'warning', '550 <x@example.com> rejected, code 123456');
  await al.flush();
  assert.equal(sink.sent[0].text, '550 <email> rejected, code <code>');
});
