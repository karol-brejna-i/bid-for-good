// Sends a test alert, or helps find the Telegram chat id.
// Usage: npm run alert:test -- [--discover] [--severity=critical|warning|info] [--text=...]
// Never prints the bot token or a URL containing it.
const args = process.argv.slice(2);
const opt = (name: string) => args.find((a) => a.startsWith('--' + name + '='))?.slice(name.length + 3);

async function discover(): Promise<number> {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? '';
  if (!token) { console.error('TELEGRAM_BOT_TOKEN is not set.'); return 1; }
  const base = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
  let body: any;
  try {
    const res = await fetch(`${base}/bot${token}/getUpdates`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) { console.error('getUpdates failed: HTTP ' + res.status); return 1; }
    body = await res.json();
  } catch (err) {
    console.error('getUpdates failed: ' + (err instanceof Error ? err.name : 'error'));
    return 1;
  }
  const chats = new Map<string, string>();
  for (const u of Array.isArray(body?.result) ? body.result : []) {
    const m = u.message ?? u.edited_message ?? u.channel_post ?? u.my_chat_member;
    const c = m?.chat;
    if (c?.id === undefined || chats.has(String(c.id))) continue;
    chats.set(String(c.id), `chat_id=${c.id} type=${c.type ?? '?'} name=${c.first_name ?? c.title ?? c.username ?? '?'}`);
  }
  if (!chats.size) console.log('No chats yet: send a message to the bot first, then re-run.');
  else for (const line of chats.values()) console.log(line);
  return 0;
}

async function send(): Promise<number> {
  const { loadConfig } = await import('../src/config.ts');
  const { createAlerter } = await import('../src/alerts/index.ts');
  const cfg = loadConfig();
  const missing = [
    !cfg.alerts.telegramBotToken && 'TELEGRAM_BOT_TOKEN',
    !cfg.alerts.telegramChatId && 'TELEGRAM_CHAT_ID',
  ].filter(Boolean);
  if (missing.length) { console.error('Cannot send: missing ' + missing.join(' and ') + '. Set it in the environment (.env or docker --env-file).'); return 1; }
  const severity = (opt('severity') ?? 'critical') as 'critical' | 'warning' | 'info';
  if (!['critical', 'warning', 'info'].includes(severity)) { console.error('--severity must be critical, warning or info.'); return 1; }
  const host = (await import('node:os')).hostname();
  const when = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
  const alerter = createAlerter(cfg);
  alerter.notify('alert.test', severity, opt('text') ?? `Test alert from ${host} at ${when}`);
  const r = await alerter.flush(15_000);
  if (r.sent >= 1 && r.failed === 0) { console.log('Test alert delivered via ' + alerter.kind + '.'); return 0; }
  console.error('delivery failed (see the [alert] log line above)');
  return 1;
}

process.exitCode = await (args.includes('--discover') ? discover() : send());
