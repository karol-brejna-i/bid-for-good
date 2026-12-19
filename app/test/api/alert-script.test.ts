import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const APP = resolve(import.meta.dirname, '../..');
const TOKEN = '123456:' + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'.slice(0, 35);

async function fake(getUpdates: unknown) {
  const calls: { url: string; body: string }[] = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url ?? '', body });
      res.setHeader('content-type', 'application/json');
      res.end(req.url?.endsWith('/getUpdates') ? JSON.stringify(getUpdates) : JSON.stringify({ ok: true, result: { message_id: 1 } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  return { calls, base: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => { srv.close(() => r()); srv.closeAllConnections(); }) };
}

function run(args: string[], extra: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'alert-script-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('TELEGRAM_')) env[k] = v;
  Object.assign(env, { NODE_ENV: 'test', DATA_DIR: dir, ...extra });
  return new Promise<{ code: number | null; out: string }>((res) => {
    const p = spawn(process.execPath, ['scripts/alert-test.ts', ...args], { cwd: APP, env });
    let out = '';
    p.stdout.on('data', (c) => (out += c));
    p.stderr.on('data', (c) => (out += c));
    p.on('close', (code) => { rmSync(dir, { recursive: true, force: true }); res({ code, out }); });
  });
}

test('alert-test sends one message and never prints the token', async () => {
  const f = await fake({});
  try {
    const r = await run([], { TELEGRAM_API_BASE: f.base, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '42' });
    assert.equal(r.code, 0, r.out);
    const sends = f.calls.filter((c) => c.url.endsWith('/sendMessage'));
    assert.equal(sends.length, 1);
    assert.equal(String(JSON.parse(sends[0].body).chat_id), "42");
    assert.ok(!r.out.includes(TOKEN) && !r.out.includes(TOKEN.split(':')[1]));
  } finally { await f.close(); }
});

test('alert-test --discover prints every chat', async () => {
  const f = await fake({ ok: true, result: [
    { update_id: 1, message: { chat: { id: 111, type: 'private', first_name: 'Ann' } } },
    { update_id: 2, message: { chat: { id: -222, type: 'group', title: 'Auction ops' } } },
    { update_id: 3, message: { chat: { id: 111, type: 'private', first_name: 'Ann' } } },
  ] });
  try {
    const r = await run(['--discover'], { TELEGRAM_API_BASE: f.base, TELEGRAM_BOT_TOKEN: TOKEN });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /chat_id=111 type=private name=Ann/);
    assert.match(r.out, /chat_id=-222 type=group name=Auction ops/);
    assert.equal(r.out.match(/chat_id=111/g)?.length, 1);
    assert.ok(!r.out.includes(TOKEN));
  } finally { await f.close(); }
});

test('alert-test without token and chat id fails with a clear message', async () => {
  const r = await run([], {});
  assert.notEqual(r.code, 0);
  assert.match(r.out, /TELEGRAM_BOT_TOKEN/);
  assert.match(r.out, /TELEGRAM_CHAT_ID/);
});
