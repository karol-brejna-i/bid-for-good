import { loadConfig } from '../src/config.ts';
import { openDb, migrate } from '../src/db/index.ts';
const cfg = loadConfig();
const db = openDb(cfg.dbFile);
console.log('Migrations up to date. Applied now: ' + (migrate(db).join(', ') || 'none'));
db.close();
