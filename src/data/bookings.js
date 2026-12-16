import db from './db.js';

const bookingColumns = db.prepare(`PRAGMA table_info(bookings)`).all();
if (!bookingColumns.some((col) => col.name === 'student_id')) {
  db.exec(`ALTER TABLE bookings ADD COLUMN student_id TEXT`);
}
if (!bookingColumns.some((col) => col.name === 'student_email')) {
  db.exec(`ALTER TABLE bookings ADD COLUMN student_email TEXT`);
}

export function listCourses() {
  return db
    .prepare(
      `SELECT id, code, title, workstation_id, default_date, default_start_time, default_end_time
       FROM courses
       ORDER BY id ASC`
    )
    .all();
}

export function listAllBookings() {
  return db
    .prepare(
      `SELECT id, user_id, student_id, student_email, workstation_id, course_name, date, start_time, end_time
       FROM bookings
       ORDER BY id DESC`
    )
    .all();
}

export function listBookingsByStudent(studentId) {
  const normalized = String(studentId ?? '').trim();
  if (!normalized) return [];
  return db
    .prepare(
      `SELECT id, user_id, student_id, student_email, workstation_id, course_name, date, start_time, end_time
       FROM bookings
       WHERE TRIM(COALESCE(student_id, CAST(user_id AS TEXT))) = ?
       ORDER BY date ASC, start_time ASC, id DESC`
    )
    .all(normalized);
}

export function listBookingsByWorkstationAndDate(workstationId, date) {
  return db
    .prepare(
      `SELECT id, user_id, student_id, student_email, workstation_id, course_name, date, start_time, end_time
       FROM bookings
       WHERE workstation_id = ? AND date = ?
       ORDER BY start_time ASC, id ASC`
    )
    .all(workstationId, date);
}

export function countBookingsForCourseSlot({ courseName, date, startTime, endTime }) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM bookings
       WHERE course_name = ? AND date = ? AND start_time = ? AND end_time = ?`
    )
    .get(courseName, date, startTime, endTime);
  return Number(row?.count ?? 0);
}

export function countBookingsForDate(date) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM bookings
       WHERE date = ?`
    )
    .get(date);
  return Number(row?.count ?? 0);
}

export function hasUserBookingInSlot({ userId, studentId, courseName = 'General Lab', date, startTime, endTime }) {
  if (!courseName || courseName === 'General Lab') {
    return false;
  }
  const normalizedStudent = String(studentId ?? '').trim();
  if (normalizedStudent) {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM bookings
         WHERE TRIM(COALESCE(student_id, CAST(user_id AS TEXT))) = ?
           AND course_name = ?
           AND date = ?
           AND start_time < ?
           AND end_time > ?`
      )
      .get(normalizedStudent, courseName, date, endTime, startTime);
    return Number(row?.count ?? 0) > 0;
  }
  if (!userId) {
    return false;
  }
  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM bookings
       WHERE user_id = ? AND course_name = ? AND date = ? AND start_time < ? AND end_time > ?`
    )
    .get(userId, courseName, date, endTime, startTime);
  return Number(row?.count ?? 0) > 0;
}

export function findBookingById(bookingId) {
  return (
    db
      .prepare(
        `SELECT id, user_id, student_id, student_email, workstation_id, course_name, date, start_time, end_time
         FROM bookings
         WHERE id = ?`
      )
      .get(bookingId) || null
  );
}

export function insertBooking({
  userId,
  studentId = null,
  studentEmail = null,
  workstationId,
  date,
  startTime,
  endTime,
  courseName = 'General Lab',
}) {
  const numericUserId = Number.isFinite(Number(userId)) && Number(userId) > 0 ? Number(userId) : 0;
  const info = db
    .prepare(
      `INSERT INTO bookings (user_id, student_id, student_email, workstation_id, course_name, date, start_time, end_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      numericUserId,
      studentId ? String(studentId).trim() : null,
      studentEmail ? String(studentEmail).trim() : null,
      workstationId,
      courseName,
      date,
      startTime,
      endTime
    );
  return findBookingById(info.lastInsertRowid);
}

export function deleteBookingById(bookingId) {
  const info = db.prepare(`DELETE FROM bookings WHERE id = ?`).run(bookingId);
  return info.changes > 0;
}

export function clearAllBookings() {
  db.exec(`DELETE FROM bookings`);
}

export { db };