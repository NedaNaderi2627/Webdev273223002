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

export function insertBooking({ userId, workstationId, date, startTime, endTime, courseName = 'General Lab' }) {
  const stmt = db.prepare(`
    INSERT INTO bookings (user_id, workstation_id, course_name, date, start_time, end_time)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(userId, workstationId, courseName, date, startTime, endTime);
  return {
    id: result.lastInsertRowid,
    userId,
    workstationId,
    courseName,
    date,
    startTime,
    endTime,
  };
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

export function listAllBookings() {
  return db
    .prepare(
      `SELECT id, user_id, workstation_id, course_name, date, start_time, end_time
       FROM bookings
       ORDER BY date ASC, start_time ASC, id DESC`
    )
    .all();
}

export function findBookingById(bookingId) {
  return db
    .prepare(
      `SELECT id, user_id, workstation_id, course_name, date, start_time, end_time
       FROM bookings
       WHERE id = ?`
    )
    .get(bookingId);
}

export function deleteBookingById(bookingId) {
  return db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId);
}

export function countBookingsForCourseSlot({ courseName, workstationId, date, startTime, endTime }) {
  if (courseName && courseName !== 'General Lab') {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM bookings
         WHERE course_name = ? AND date = ? AND start_time = ? AND end_time = ?`
      )
      .get(courseName, date, startTime, endTime);
    return Number(row?.count ?? 0);
  }

  const row = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM bookings
       WHERE workstation_id = ? AND date = ? AND start_time = ? AND end_time = ?`
    )
    .get(workstationId, date, startTime, endTime);
  return Number(row?.count ?? 0);
}