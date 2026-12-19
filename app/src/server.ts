import { loadConfig } from './config.ts';
import { createApp } from './app.ts';
import { createAlerter } from './alerts/index.ts';
import { oidcStatus } from './auth/oidc.ts';
import { resolveBuildIdentity, formatIdentity, type BuildIdentity } from './version.ts';

const cfg = loadConfig();
// The alerter comes first so that a crash during startup is reported too.
const alerter = createAlerter(cfg);

let crashing = false;
async function crash(kind: string, e: unknown) {
  console.error(e);
  if (crashing) return;
  crashing = true;
  try {
    const err = e as { name?: string; message?: string } | null;
    alerter.notify('process.crash', 'critical', `${kind}: ${err?.name ?? 'Error'}: ${String(err?.message ?? e).split('\n')[0].slice(0, 200)}`);
    await alerter.flush(3000);
  } catch { /* exit regardless */ }
  process.exit(1);
}
process.on('uncaughtException', (e) => { void crash('uncaughtException', e); });
process.on('unhandledRejection', (e) => { void crash('unhandledRejection', e); });

let build: BuildIdentity = { tag: null, commit: null, dirty: null };
try { build = resolveBuildIdentity({ env: cfg.env }); } catch (e) { await crash('startup', e); }
console.log(`[auction] version=${formatIdentity(build)} commit=${build.commit ?? 'unknown'} tag=${build.tag ?? 'none'} dirty=${build.dirty ?? 'unknown'}`);

const app = await createApp(cfg, { alerter, build });
const port = await app.listen();
console.log('[auction] listening on http://' + cfg.host + ':' + port + ' (public base ' + cfg.publicBaseUrl + ')');
console.log('[auction] env=' + cfg.env + ' mail=' + cfg.mailTransport + ' oidc=' + oidcStatus(cfg, app.db) + ' db=' + cfg.dbFile);
if (cfg.mailTransport === 'outbox') console.log('[auction] dev outbox: ' + cfg.publicBaseUrl + '/dev/outbox (also ' + cfg.dataDir + '/mail/outbox.log)');
alerter.notify('app.started', 'info', `Started: env=${cfg.env} mail=${app.mailer.kind} telegram=${alerter.kind === 'telegram' ? 'on' : 'off'} version=${formatIdentity(build)}`);
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { void app.close().then(() => process.exit(0)); });
