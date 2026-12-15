import db from './db.js';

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
      `SELECT id, user_id, workstation_id, course_name, date, start_time, end_time
       FROM bookings
       ORDER BY id DESC`
    )
    .all();
}

export function listBookingsByWorkstationAndDate(workstationId, date) {
  return db
    .prepare(
      `SELECT id, user_id, workstation_id, course_name, date, start_time, end_time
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

export function hasUserBookingInSlot({ userId, courseName = 'General Lab', date, startTime, endTime }) {
  if (!userId || !courseName || courseName === 'General Lab') {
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
        `SELECT id, user_id, workstation_id, course_name, date, start_time, end_time
         FROM bookings
         WHERE id = ?`
      )
      .get(bookingId) || null
  );
}

export function insertBooking({ userId, workstationId, date, startTime, endTime, courseName = 'General Lab' }) {
  const info = db
    .prepare(
      `INSERT INTO bookings (user_id, workstation_id, course_name, date, start_time, end_time)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(userId, workstationId, courseName, date, startTime, endTime);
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