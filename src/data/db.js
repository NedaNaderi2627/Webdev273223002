import Database from 'better-sqlite3';
import path from 'node:path';
import { runMigrations } from './migrate.js';

const dbPath = process.env.DATABASE_PATH
  ? path.resolve(process.cwd(), process.env.DATABASE_PATH)
  : path.resolve(process.cwd(), 'database.sqlite');

const db = new Database(dbPath);
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

runMigrations(db);

export default db;
// R1 verified
