// Production bootstrap: migrations, default settings and the window from config, then lots from a folder.
// Usage: npm run bootstrap -- <lots-dir> [--dry-run]     (the folder holds fixtures.json and optional images in lots/)
// Safe to repeat: the import is idempotent and existing settings are kept. No accounts are created;
// organizers come from BOOTSTRAP_ORGANIZERS when they first sign in.
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { ensureAuctionSettings } from '../src/domain/settings.ts';
import { diskStorage } from '../src/storage/index.ts';
import { importLots } from '../src/domain/import.ts';

const cfg = loadConfig();
const dir = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!dir) { console.error('Usage: npm run bootstrap -- <lots-dir> [--dry-run]'); process.exit(1); }
const dryRun = process.argv.includes('--dry-run');
const db = openDb(cfg.dbFile);
try {
  if (!dryRun) ensureAuctionSettings(db, cfg);
  const r = importLots(db, diskStorage(cfg.uploadDir), dir, { dryRun });
  console.log((dryRun ? '[dry run] ' : '') + 'Lots created ' + r.created.length + ', updated ' + r.updated.length + ', unchanged ' + r.unchanged.length + ', images ' + r.images.length + '.');
  for (const w of r.warnings) console.log('warning: ' + w);
  if (r.notInFolder.length) console.log('In the database but not in the folder (kept): ' + r.notInFolder.join(', '));
  console.log('Organizers on first sign-in: ' + (cfg.bootstrapOrganizers.join(', ') || '(none: set BOOTSTRAP_ORGANIZERS)'));
} catch (e) {
  const err = e as { code?: string; details?: { errors?: string[] }; message?: string };
  console.error('Bootstrap failed: ' + (err.details?.errors?.join('\n  ') ?? err.message));
  process.exitCode = 1;
} finally { db.close(); }
