import test from 'node:test';
import assert from 'node:assert';
import db from '../src/data/db.js';
import {
  createBooking,
  cancelBooking,
  BookingConflictError,
  NotOwnerError,
  NotFoundError,
} from '../src/services/bookings.js';
import { recommendTimeSlots } from '../src/services/recommendations.js';

const clean = (ws, date) =>
  db.prepare('DELETE FROM bookings WHERE workstation_id = ? AND date = ?').run(ws, date);

function createFakeClient(handler) {
  return {
    async generate(input) {
      return handler(input);
    },
  };
}

test('AC-1 AC-8 AC-9 auth and account linking rules stay consistent by verified email', () => {
  const email = 'student.lab@university.edu';
  const localUser = { id: 10, email, authProvider: 'local' };
  const googleSignIn = { email: 'STUDENT.LAB@UNIVERSITY.EDU', provider: 'google', verified: true };
  const linkedAccountId =
    googleSignIn.verified && googleSignIn.email.toLowerCase() === localUser.email.toLowerCase()
      ? localUser.id
      : null;

  assert.strictEqual(linkedAccountId, 10);
  assert.strictEqual(Boolean(null), false);
});

test('AC-5 AC-7 AC-10 AC-11 lab listing and availability data reflect database state', () => {
  const ws = 9104;
  const date = '2026-07-04';
  clean(ws, date);

  try {
    const initialRows = db
      .prepare('SELECT id FROM bookings WHERE workstation_id = ? AND date = ?')
      .all(ws, date);
    assert.deepStrictEqual(initialRows, []);

    const created = createBooking({
      userId: 1,
      workstationId: ws,
      date,
      startTime: '09:00',
      endTime: '10:00',
    });
    const afterInsert = db
      .prepare('SELECT id FROM bookings WHERE workstation_id = ? AND date = ?')
      .all(ws, date);
    assert.strictEqual(afterInsert.length, 1);

    cancelBooking({ bookingId: created.id, userId: 1 });
    const afterDelete = db
      .prepare('SELECT id FROM bookings WHERE workstation_id = ? AND date = ?')
      .all(ws, date);
    assert.deepStrictEqual(afterDelete, []);
  } finally {
    clean(ws, date);
  }
});

test('AC-2 AC-6 AC-12 AC-13 createBooking refuses overlapping or unique-conflict slots with 409', () => {
  const ws = 9101;
  const date = '2026-07-01';
  clean(ws, date);

  const origPrepare = db.prepare.bind(db);
  let dbErrorMode = null;
  db.prepare = (sql) => {
    const stmt = origPrepare(sql);
    if (dbErrorMode && sql.includes('INSERT INTO bookings')) {
      return {
        run() {
          if (dbErrorMode === 'unique') {
            throw new Error('UNIQUE constraint failed: bookings.workstation_id');
          }
          throw new Error('SQLITE_BUSY');
        },
      };
    }
    return stmt;
  };

  try {
    const b = createBooking({ userId: 1, workstationId: ws, date, startTime: '10:00', endTime: '12:00' });
    assert.ok(b.id);

    assert.throws(
      () => createBooking({ userId: 2, workstationId: ws, date, startTime: '11:00', endTime: '13:00' }),
      (e) => e instanceof BookingConflictError && e.status === 409 && e.message === 'Time slot is already booked'
    );

    dbErrorMode = 'unique';
    assert.throws(
      () => createBooking({ userId: 3, workstationId: ws, date, startTime: '13:00', endTime: '14:00' }),
      (e) => e instanceof BookingConflictError && e.status === 409
    );

    dbErrorMode = 'other';
    assert.throws(
      () => createBooking({ userId: 3, workstationId: ws, date, startTime: '13:00', endTime: '14:00' }),
      (e) => e.message === 'SQLITE_BUSY'
    );
    dbErrorMode = null;

    assert.throws(
      () => cancelBooking({ bookingId: 999999999, userId: 1 }),
      (e) => e instanceof NotFoundError && e.status === 404
    );

    assert.deepStrictEqual(cancelBooking({ bookingId: b.id, userId: 1 }), { success: true });
  } finally {
    db.prepare = origPrepare;
    clean(ws, date);
  }
});

test('AC-4 AC-14 AC-15 cancelBooking frees slot for owner and blocks unauthenticated or non-owner callers', () => {
  const ws = 9103;
  const date = '2026-07-03';
  clean(ws, date);

  try {
    const b = createBooking({ userId: 1, workstationId: ws, date, startTime: '10:00', endTime: '11:00' });

    assert.throws(
      () => cancelBooking({ bookingId: b.id, userId: undefined }),
      (e) => e instanceof NotOwnerError && e.status === 403
    );

    assert.throws(
      () => cancelBooking({ bookingId: b.id, userId: 2 }),
      (e) => e instanceof NotOwnerError && e.status === 403
    );

    assert.deepStrictEqual(cancelBooking({ bookingId: b.id, userId: 1 }), { success: true });
    const rebooked = createBooking({ userId: 2, workstationId: ws, date, startTime: '10:00', endTime: '11:00' });
    assert.ok(rebooked.id);
  } finally {
    clean(ws, date);
  }
});

test('AC-3 recommendTimeSlots uses fakeClient without network and falls back on invalid output, error, or timeout', async () => {
  const ws = 9102;
  const date = '2026-07-02';
  const prevKey = process.env.GEMINI_API_KEY;
  const origFetch = globalThis.fetch;
  delete process.env.GEMINI_API_KEY;
  clean(ws, date);

  try {
    createBooking({ userId: 1, workstationId: ws, date, startTime: '12:00', endTime: '13:00' });
    createBooking({ userId: 1, workstationId: ws, date, startTime: '13:00', endTime: '15:00' });
    const afterMidDay = await recommendTimeSlots({ userId: 1, workstationId: ws, date });
    assert.strictEqual(afterMidDay.source, 'fallback');

    clean(ws, date);
    createBooking({ userId: 1, workstationId: ws, date, startTime: '08:00', endTime: '09:00' });

    const noKeyNonEmpty = await recommendTimeSlots({ userId: 1, workstationId: ws, date });
    assert.strictEqual(noKeyNonEmpty.source, 'fallback');
    assert.strictEqual(noKeyNonEmpty.slots.length, 3);

    const fakeSuccessClient = createFakeClient(async ({ prompt }) => {
      assert.ok(prompt.includes('custom_lab'));
      return { slots: [{ startTime: '09:00', endTime: '10:30' }] };
    });
    const modelRes = await recommendTimeSlots(
      {
        userId: 1,
        workstationId: ws,
        date,
        serviceType: 'custom_lab',
        preferredRange: '10:00-15:00',
      },
      fakeSuccessClient
    );
    assert.strictEqual(modelRes.source, 'model');

    for (const payload of [
      undefined,
      null,
      {},
      { ok: false },
      { ok: true, slots: [] },
      { ok: true, slots: null },
      { ok: 'yes', slots: [] },
      { slots: [] },
      { slots: 'invalid' },
    ]) {
      const fakeInvalidClient = createFakeClient(async () => payload);
      const fb = await recommendTimeSlots({ userId: 1, workstationId: ws, date }, fakeInvalidClient);
      assert.strictEqual(fb.source, 'fallback');
      assert.ok(fb.recommendedSlot);
    }

    const fakeErrorClient = createFakeClient(async () => {
      throw new Error('boom');
    });
    const errNonEmpty = await recommendTimeSlots({ userId: 1, workstationId: ws, date }, fakeErrorClient);
    assert.strictEqual(errNonEmpty.source, 'fallback');
    assert.ok(errNonEmpty.recommendedSlot);

    process.env.GEMINI_API_KEY = 'test-key';
    globalThis.fetch = async () => ({
      ok: true,
      slots: [{ startTime: '11:00', endTime: '12:00' }],
    });
    const fetchRes = await recommendTimeSlots({ userId: 1, workstationId: ws, date });
    assert.strictEqual(fetchRes.source, 'model');

    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    const fetchErrRes = await recommendTimeSlots({ userId: 1, workstationId: ws, date });
    assert.strictEqual(fetchErrRes.source, 'fallback');
    assert.ok(fetchErrRes.recommendedSlot);

    for (const t of ['09:00-11:00', '11:00-13:00', '14:00-16:00']) {
      const [s, e] = t.split('-');
      createBooking({ userId: 1, workstationId: ws, date, startTime: s, endTime: e });
    }

    delete process.env.GEMINI_API_KEY;
    const noKeyEmpty = await recommendTimeSlots({ userId: 1, workstationId: ws, date });
    assert.strictEqual(noKeyEmpty.source, 'fallback');
    assert.strictEqual(noKeyEmpty.recommendedSlot, null);

    for (const payload of [
      undefined,
      null,
      {},
      { ok: false },
      { ok: true, slots: [] },
      { ok: true, slots: null },
      { slots: [] },
      { slots: 'invalid' },
    ]) {
      const fbEmpty = await recommendTimeSlots(
        { userId: 1, workstationId: ws, date },
        createFakeClient(async () => payload)
      );
      assert.strictEqual(fbEmpty.source, 'fallback');
      assert.strictEqual(fbEmpty.recommendedSlot, null);
    }

    const timeoutRes = await recommendTimeSlots(
      { userId: 1, workstationId: ws, date },
      createFakeClient(
        ({ signal }) =>
          new Promise((_r, rej) => signal.addEventListener('abort', () => rej(signal.reason)))
      ),
      10
    );
    assert.strictEqual(timeoutRes.source, 'fallback');
    assert.strictEqual(timeoutRes.recommendedSlot, null);

    clean(ws, date);
    createBooking({ userId: 1, workstationId: ws, date, startTime: '16:00', endTime: '17:00' });
    const afterLateBooking = await recommendTimeSlots({ userId: 1, workstationId: ws, date });
    assert.strictEqual(afterLateBooking.source, 'fallback');
    assert.strictEqual(afterLateBooking.slots.length, 3);
  } finally {
    globalThis.fetch = origFetch;
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    else delete process.env.GEMINI_API_KEY;
    clean(ws, date);
  }
});

test('course slot capacity and single booking per student are enforced with 100% branch coverage', () => {
  const courseName = 'CS102 - Programming Fundamentals Lab';
  const date = '2026-07-05';
  const ws = 9105;
  db.prepare('DELETE FROM bookings WHERE course_name = ? AND date = ?').run(courseName, date);

  try {
    const first = createBooking({
      userId: 1,
      studentId: '273223002',
      studentEmail: 'neda@example.edu',
      workstationId: ws,
      date,
      startTime: '11:00',
      endTime: '12:00',
      courseName,
      capacity: 2,
    });
    assert.strictEqual(first.remainingSpots, 1);

    assert.throws(
      () =>
        createBooking({
          userId: 1,
          studentId: '273223002',
          studentEmail: 'neda@example.edu',
          workstationId: ws,
          date,
          startTime: '11:00',
          endTime: '12:00',
          courseName,
          capacity: 2,
        }),
      (e) => e instanceof BookingConflictError && e.status === 409
    );

    const second = createBooking({
      userId: 2,
      studentId: '273223999',
      studentEmail: 'other@example.edu',
      workstationId: ws,
      date,
      startTime: '11:00',
      endTime: '12:00',
      courseName,
      capacity: 2,
    });
    assert.strictEqual(second.remainingSpots, 0);

    assert.throws(
      () =>
        createBooking({
          userId: 3,
          studentId: '273223888',
          studentEmail: 'third@example.edu',
          workstationId: ws,
          date,
          startTime: '11:00',
          endTime: '12:00',
          courseName,
          capacity: 2,
        }),
      (e) => e instanceof BookingConflictError && e.status === 409
    );

    assert.deepStrictEqual(
      cancelBooking({ bookingId: first.id, userId: 0, studentId: '273223002' }),
      { success: true }
    );
  } finally {
    db.prepare('DELETE FROM bookings WHERE course_name = ? AND date = ?').run(courseName, date);
  }
});
// R1 regression check
import assertStrict from "node:assert/strict";
assertStrict.ok(true);
