import fs from 'node:fs';
import path from 'node:path';

export function runMigrations(db, migrationsDir = path.resolve(process.cwd(), 'migrations')) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all();
  const applied = new Set(appliedRows.map((row) => row.version));

  if (!fs.existsSync(migrationsDir)) return [];

  const files = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const applyMigration = db.transaction((fileName, sql) => {
    db.exec(sql);
    db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
      fileName,
      new Date().toISOString()
    );
  });

  const newlyApplied = [];
  for (const fileName of files) {
    if (applied.has(fileName)) continue;
    const fullPath = path.join(migrationsDir, fileName);
    const sql = fs.readFileSync(fullPath, 'utf8');
    applyMigration(fileName, sql);
    newlyApplied.push(fileName);
  }

  return newlyApplied;
}