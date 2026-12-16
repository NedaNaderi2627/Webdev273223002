CREATE TABLE IF NOT EXISTS schema_migrations (
version TEXT PRIMARY KEY,
applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
id INTEGER PRIMARY KEY AUTOINCREMENT,
email TEXT NOT NULL UNIQUE COLLATE NOCASE,
password_hash TEXT,
display_name TEXT,
student_id TEXT,
role TEXT NOT NULL DEFAULT 'student',
email_verified INTEGER NOT NULL DEFAULT 0,
created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS oauth_accounts (
id INTEGER PRIMARY KEY AUTOINCREMENT,
user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
provider TEXT NOT NULL,
provider_user_id TEXT NOT NULL,
email TEXT,
email_verified INTEGER NOT NULL DEFAULT 0,
created_at TEXT NOT NULL DEFAULT (datetime('now')),
UNIQUE (provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
id TEXT PRIMARY KEY,
user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
expires_at TEXT NOT NULL,
revoked_at TEXT,
created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS labs (
id INTEGER PRIMARY KEY AUTOINCREMENT,
code TEXT NOT NULL UNIQUE,
name TEXT NOT NULL,
location TEXT NOT NULL DEFAULT 'Main Building',
capacity INTEGER NOT NULL DEFAULT 15
);

CREATE TABLE IF NOT EXISTS workstations (
id INTEGER PRIMARY KEY,
lab_id INTEGER REFERENCES labs(id) ON DELETE SET NULL,
label TEXT NOT NULL,
is_active INTEGER NOT NULL DEFAULT 1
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

CREATE TABLE IF NOT EXISTS bookings (
id INTEGER PRIMARY KEY AUTOINCREMENT,
user_id INTEGER NOT NULL,
student_id TEXT,
student_email TEXT,
workstation_id INTEGER NOT NULL,
course_name TEXT NOT NULL DEFAULT 'General Lab',
date TEXT NOT NULL,
start_time TEXT NOT NULL,
end_time TEXT NOT NULL,
created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bookings_ws_date_time
ON bookings (workstation_id, date, start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_bookings_course_slot
ON bookings (course_name, date, start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_sessions_user_expires
ON sessions (user_id, expires_at);
