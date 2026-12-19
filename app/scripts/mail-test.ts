// Sends one test email through a configured provider and counts it.
// Usage: npm run mail:test -- <to> [--provider=primary|fallback]
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { failoverMailer, outboxTransport, smtpTransport, type Transport } from '../src/mail/index.ts';
import { testMail } from '../src/mail/templates.ts';

const cfg = loadConfig();
const to = process.argv.slice(2).find((a) => !a.startsWith('--'));
const provider = (process.argv.find((a) => a.startsWith('--provider='))?.split('=')[1] ?? 'primary') as 'primary' | 'fallback';
if (!to || !to.includes('@')) { console.error('Usage: npm run mail:test -- <to> [--provider=primary|fallback]'); process.exit(1); }
let transport: Transport;
if (cfg.mailTransport === 'outbox') transport = outboxTransport(cfg);
else {
  const url = provider === 'fallback' ? cfg.smtpFallbackUrl : cfg.smtpUrl;
  if (!url) { console.error((provider === 'fallback' ? 'SMTP_FALLBACK_URL' : 'SMTP_URL') + ' is not set.'); process.exit(1); }
  transport = await smtpTransport(cfg, url, 'smtp');
}
const db = openDb(cfg.dbFile);
const name = cfg.mailTransport === 'outbox' ? 'outbox' : provider;
const t0 = Date.now();
try {
  await failoverMailer(db, [{ name, transport, dailyLimit: null }]).send({ to, ...testMail({ provider: name, publicBaseUrl: cfg.publicBaseUrl }) });
  console.log('Sent a test email to ' + to + ' through ' + name + ' from ' + cfg.mailFrom + ' in ' + (Date.now() - t0) + ' ms. Check arrival, spam folder and link rewriting.');
} catch {
  console.error('Sending through ' + name + ' failed. See the [mail] line above for the SMTP reply.');
  process.exitCode = 1;
} finally { db.close(); }
