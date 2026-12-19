// Online backup of the SQLite database (safe while the server runs; WAL-aware), with an integrity check.
import { backup, DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export async function backupDb(dbFile: string, dataDir: string, target?: string) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = target ?? join(dataDir, 'backups', 'auction-' + stamp + '.db');
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(dbFile);
  const pages = await backup(db, file);
  db.close();
  const check = new DatabaseSync(file, { readOnly: true });
  const integrity = (check.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
  const counts = check.prepare('SELECT (SELECT COUNT(*) FROM lots) AS lots, (SELECT COUNT(*) FROM bids) AS bids, (SELECT COUNT(*) FROM results) AS results').get();
  check.close();
  if (integrity !== 'ok') throw new Error('Backup integrity check failed: ' + integrity);
  return { file, pages, integrity, counts };
}
