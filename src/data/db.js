import Database from 'better-sqlite3';
import path from 'path';

const dbPath = path.resolve(process.cwd(), 'database.sqlite');
const db = new Database(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    workstation_id INTEGER NOT NULL,
    course_name TEXT DEFAULT 'General Lab',
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS courses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    workstation_id INTEGER NOT NULL,
    default_date TEXT NOT NULL,
    default_start_time TEXT NOT NULL,
    default_end_time TEXT NOT NULL
  );
`);

const columns = db.prepare(`PRAGMA table_info(bookings)`).all();
if (!columns.some((col) => col.name === 'course_name')) {
  db.exec(`ALTER TABLE bookings ADD COLUMN course_name TEXT DEFAULT 'General Lab'`);
}

const existingCourses = db.prepare(`SELECT COUNT(*) AS count FROM courses`).get();
if (existingCourses.count === 0) {
  const insertCourse = db.prepare(`
    INSERT INTO courses (code, title, workstation_id, default_date, default_start_time, default_end_time)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const seedCourses = [
    ['PAR101', 'Parallel Programming Lab', 101, '2026-12-20', '09:00', '10:00'],
    ['FIP201', 'FIP Lab', 102, '2026-12-20', '10:00', '11:00'],
    ['CS102', 'Programming Fundamentals Lab', 103, '2026-12-21', '11:00', '12:00'],
    ['DB202', 'Database Systems Lab', 104, '2026-12-21', '14:00', '15:00'],
  ];

  for (const row of seedCourses) {
    insertCourse.run(...row);
  }
}

export default db;