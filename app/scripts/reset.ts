import { rmSync, existsSync } from 'node:fs';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { backupDb } from '../src/db/backup.ts';
import { diskStorage } from '../src/storage/index.ts';
import { seed, wipeActivity, setWindow, type WindowPreset } from '../src/seed.ts';
import { mayResetActivity, realBidCount } from '../src/domain/production.ts';

const cfg = loadConfig();
const prod = cfg.env === 'production';
const arg = process.argv.find((a) => a.startsWith('--window='));
const window = (arg ? arg.split('=')[1] : prod ? 'config' : 'rehearsal') as WindowPreset;
const restartHint = prod ? 'Restart the container: docker restart auction-app' : 'Restart the server if it is running: bash scripts/tmux.sh restart';

if (process.argv.includes('--keep-lots')) {
  // Keep lots, images, users, roles and content; clear bids, results, sessions, the audit log and the window state.
  if (!existsSync(cfg.dbFile)) { console.error('No database at ' + cfg.dbFile + '. Run npm run reset first.'); process.exit(1); }
  const db = openDb(cfg.dbFile);
  const decision = mayResetActivity(cfg.env, { production: process.argv.includes('--production'), force: process.argv.includes('--force') }, realBidCount(db));
  if (!decision.ok) { db.close(); console.error('Refusing to reset: ' + decision.reason); process.exit(1); }
  if (prod) {
    const b = await backupDb(cfg.dbFile, cfg.dataDir);
    console.log('Backup first: ' + b.file, b.counts);
  }
  wipeActivity(db);
  setWindow(db, cfg, window);
  const lots = (db.prepare('SELECT COUNT(*) AS n FROM lots').get() as { n: number }).n;
  db.close();
  console.log('Cleared bids, results, sessions and the bidding window in ' + cfg.dbFile + '; kept ' + lots + ' lots (window preset: ' + window + ').');
  console.log(restartHint);
  process.exit(0);
}

if (prod) { console.error('Refusing a full reset in production. Use: npm run reset:activity -- --production'); process.exit(1); }
for (const f of [cfg.dbFile, cfg.dbFile + '-wal', cfg.dbFile + '-shm']) if (existsSync(f)) rmSync(f);
if (existsSync(cfg.uploadDir)) rmSync(cfg.uploadDir, { recursive: true, force: true });
const db = openDb(cfg.dbFile);
const out = seed(db, cfg, diskStorage(cfg.uploadDir), { window });
db.close();
console.log('Reset ' + cfg.dbFile + ' and seeded ' + out.lots + ' synthetic lots (window preset: ' + window + ').');
console.log(restartHint);
