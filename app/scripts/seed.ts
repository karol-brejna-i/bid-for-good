import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { diskStorage } from '../src/storage/index.ts';
import { seed, type WindowPreset } from '../src/seed.ts';

const cfg = loadConfig();
if (cfg.env === 'production') { console.error('Refusing to seed synthetic data in production.'); process.exit(1); }
const arg = process.argv.find((a) => a.startsWith('--window='));
const window = (arg ? arg.split('=')[1] : 'rehearsal') as WindowPreset;
const db = openDb(cfg.dbFile);
const out = seed(db, cfg, diskStorage(cfg.uploadDir), { window });
db.close();
console.log('Seeded ' + out.lots + ' lots into ' + cfg.dbFile + ' (window preset: ' + window + ').');
console.log('Organizers: ' + out.people.organizers.map((p) => p.email).join(', '));
console.log('Bidders:    ' + out.people.bidders.map((p) => p.email).join(', '));
