// Online backup of the SQLite database (safe while the server runs; WAL-aware).
// Usage: npm run backup [-- target-file]. Default: <DATA_DIR>/backups/auction-YYYYMMDD-HHMMSS.db
import { loadConfig } from '../src/config.ts';
import { backupDb } from '../src/db/backup.ts';

const cfg = loadConfig();
const out = await backupDb(cfg.dbFile, cfg.dataDir, process.argv[2]);
console.log('Backup written to ' + out.file + ' (' + out.pages + ' pages, integrity ' + out.integrity + ')', out.counts);
