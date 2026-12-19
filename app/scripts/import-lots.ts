// Usage: npm run import-lots -- <dir> [--dry-run]
import { resolve } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { diskStorage } from '../src/storage/index.ts';
import { importLots } from '../src/domain/import.ts';
import { HttpError } from '../src/domain/errors.ts';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const dir = args.find((a) => !a.startsWith('--'));
if (!dir) { console.error('Usage: npm run import-lots -- <dir> [--dry-run]'); process.exit(2); }

const cfg = loadConfig();
const db = openDb(cfg.dbFile);
try {
  const r = importLots(db, diskStorage(cfg.uploadDir), resolve(dir), { dryRun });
  console.log((dryRun ? 'DRY RUN (nothing written) - ' : 'Imported - ') + 'from ' + resolve(dir));
  const line = (label: string, xs: string[]) => console.log(label.padEnd(14) + String(xs.length).padStart(3) + (xs.length ? '  ' + xs.join(', ') : ''));
  line('created', r.created);
  line('updated', r.updated);
  line('unchanged', r.unchanged);
  line('images', r.images);
  line('not in folder', r.notInFolder);
  for (const w of r.warnings) console.log('WARNING: ' + w);
} catch (e) {
  if (e instanceof HttpError && e.code === 'import_invalid') {
    console.error('Import rejected, nothing written:');
    for (const m of (e.details.errors as string[])) console.error('  - ' + m);
    process.exitCode = 1;
  } else throw e;
} finally {
  db.close();
}
