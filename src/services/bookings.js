import {
  insertBooking,
  listBookingsByWorkstationAndDate,
  findBookingById,
  deleteBookingById,
  countBookingsForCourseSlot,
  hasUserBookingInSlot,
} from '../data/bookings.js';

export const DEFAULT_COURSE_CAPACITY = 15;

export class BookingConflictError extends Error {
  constructor(message = 'Time slot is already booked') {
    super(message);
    this.name = 'BookingConflictError';
    this.status = 409;
  }
}

export class NotOwnerError extends Error {
  constructor(message = 'Unauthorized to cancel this booking') {
    super(message);
    this.name = 'NotOwnerError';
    this.status = 403;
  }
}

export class NotFoundError extends Error {
  constructor(message = 'Booking not found') {
    super(message);
    this.name = 'NotFoundError';
    this.status = 404;
  }
}

function hasTimeOverlap(startA, endA, startB, endB) {
  return startA < endB && endA > startB;
}

export function createBooking({
  userId,
  workstationId,
  date,
  startTime,
  endTime,
  courseName = 'General Lab',
  capacity = DEFAULT_COURSE_CAPACITY,
}) {
  const isCourseBooking = Boolean(courseName && courseName !== 'General Lab');

  if (isCourseBooking && hasUserBookingInSlot({ userId, courseName, date, startTime, endTime })) {
    throw new BookingConflictError('Time slot is already booked');
  }

  if (isCourseBooking) {
    const bookedForCourseSlot = countBookingsForCourseSlot({
      courseName,
      date,
      startTime,
      endTime,
    });
    if (bookedForCourseSlot >= capacity) {
      throw new BookingConflictError('Time slot is already booked');
    }
  } else {
    const existing = listBookingsByWorkstationAndDate(workstationId, date);
    const conflict = existing.some((row) =>
      hasTimeOverlap(startTime, endTime, row.start_time, row.end_time)
    );
    if (conflict) {
      throw new BookingConflictError();
    }
  }

  try {
    const created = insertBooking({ userId, workstationId, date, startTime, endTime, courseName });
    const bookedAfter = isCourseBooking
      ? countBookingsForCourseSlot({ courseName, date, startTime, endTime })
      : 1;
    const remainingSpots = Math.max(0, capacity - bookedAfter);
    return {
      ...created,
      capacity,
      remainingSpots,
    };
  } catch (error) {
    if (error.message && error.message.includes('UNIQUE constraint failed')) {
      throw new BookingConflictError();
    }
    throw error;
  }
}

export function cancelBooking({ bookingId, userId }) {
  const booking = findBookingById(bookingId);

  if (!booking) {
    throw new NotFoundError();
  }

  if (booking.user_id !== userId) {
    throw new NotOwnerError();
  }

  deleteBookingById(bookingId);
  return { success: true };
}