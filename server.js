import http from 'node:http';
import { recommendTimeSlots } from './src/services/recommendations.js';
import { createBooking, cancelBooking } from './src/services/bookings.js';
import {
  listCourses,
  listAllBookings,
  findBookingById,
  countBookingsForCourseSlot,
} from './src/data/bookings.js';

const port = Number(process.env.PORT || 3000);
const SLOTS = ['09:00-10:00','10:00-11:00','11:00-12:00','12:00-13:00','13:00-14:00','14:00-15:00','15:00-16:00','16:00-17:00'];

const sendJson = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c.toString('utf8');
      if (raw.length > 1_000_000) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });

const htmlPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>University Lab Booking</title>
  <style>
    :root { --bg:#f8fafc; --surface:#fff; --text:#0f172a; --muted:#475569; --accent:#1d4ed8; --danger:#b91c1c; --r:10px; }
    * { box-sizing: border-box; }
    body { margin:0; font-family:system-ui,sans-serif; background:var(--bg); color:var(--text); padding:16px; line-height:1.5; }
    main { max-width:820px; margin:0 auto; background:var(--surface); padding:24px; border-radius:var(--r); border:1px solid #cbd5e1; }
    section { margin-top:20px; padding-top:16px; border-top:1px solid #e2e8f0; }
    .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; }
    label,input,select,button { display:block; width:100%; margin-top:6px; font-size:15px; }
    input,select,button { min-height:42px; padding:8px 12px; border-radius:var(--r); border:1px solid #94a3b8; background:#fff; color:var(--text); }
    button { background:var(--accent); color:#fff; border:none; cursor:pointer; margin-top:12px; font-weight:600; }
    button.cancel-btn { background:var(--danger); width:auto; min-height:36px; margin-top:0; padding:6px 12px; font-size:14px; }
    :focus-visible { outline:3px solid #f59e0b; outline-offset:2px; }
    .card,.booking-item { border:1px solid #cbd5e1; border-radius:var(--r); padding:12px; margin-top:10px; background:#f8fafc; }
    .booking-item { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
    .muted { color:var(--muted); font-size:14px; }
    #status { margin-top:16px; padding:12px; border-radius:var(--r); background:#f1f5f9; }
  </style>
</head>
<body>
  <main>
    <h1>University Lab Booking</h1>
    <p class="muted">15 spots per course &amp; 1-hour slot. Select a course, pick a slot, book, or cancel.</p>

    <section>
      <h2>Courses &amp; 1-Hour Default Slots (Max 15 / Slot)</h2>
      <div id="courses-list" class="muted">Loading courses...</div>
    </section>

    <section>
      <h2>Book a 1-Hour Lab Slot</h2>
      <form id="booking-form">
        <div class="grid-2">
          <div><label for="course">Course</label><select id="course"></select></div>
          <div><label for="user-id">User ID</label><input id="user-id" type="number" min="1" value="1" required /></div>
        </div>
        <div class="grid-2">
          <div><label for="ws">Workstation ID</label><input id="ws" type="number" min="1" value="101" required /></div>
          <div><label for="date">Date</label><input id="date" type="date" value="2026-12-20" required /></div>
        </div>
        <div class="grid-2">
          <div>
            <label for="slot">1-Hour Slot</label>
            <select id="slot">${SLOTS.map((s) => `<option value="${s}">${s.replace('-', ' - ')}</option>`).join('')}</select>
          </div>
        </div>
        <div class="grid-2">
          <button type="submit">Confirm 1-Hour Booking</button>
          <button type="button" id="suggest-btn">Suggest Available Slots</button>
        </div>
      </form>
    </section>

    <section>
      <h2>Active Bookings (Cancel Supported)</h2>
      <div id="bookings-list" class="muted">Loading bookings...</div>
    </section>

    <div id="status" role="status" aria-live="polite">Ready. Each course slot holds up to 15 students.</div>
  </main>

  <script>
    const $ = (id) => document.getElementById(id);
    const statusEl = $('status'), coursesListEl = $('courses-list'), bookingsListEl = $('bookings-list');
    const courseSelectEl = $('course'), wsInputEl = $('ws'), dateInputEl = $('date'), slotSelectEl = $('slot'), userIdEl = $('user-id');
    let coursesCache = [];

    const esc = (v) => String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

    function applySelectedCourse() {
      const c = coursesCache.find((x) => String(x.id) === String(courseSelectEl.value));
      if (!c) return;
      wsInputEl.value = c.workstation_id;
      dateInputEl.value = c.default_date;
      const slot = c.default_start_time + '-' + c.default_end_time;
      if ([...slotSelectEl.options].some((o) => o.value === slot)) slotSelectEl.value = slot;
    }

    function renderCourses(courses) {
      coursesCache = courses;
      if (!courses.length) return void (coursesListEl.textContent = 'No courses configured yet.');
      coursesListEl.innerHTML = courses.map((c) =>
        '<div class="card"><strong>' + esc(c.code) + ' — ' + esc(c.title) + '</strong>' +
        '<div class="muted">WS #' + c.workstation_id + ' | Default: ' + esc(c.default_date) + ' (' + esc(c.default_start_time) + '-' + esc(c.default_end_time) + ') | Capacity: 15</div></div>'
      ).join('');
      courseSelectEl.innerHTML = courses.map((c) => '<option value="' + c.id + '">' + esc(c.code + ' - ' + c.title) + '</option>').join('');
      applySelectedCourse();
    }

    function renderBookings(bookings) {
      if (!bookings.length) return void (bookingsListEl.textContent = 'No active bookings yet.');
      bookingsListEl.innerHTML = bookings.map((b) =>
        '<div class="booking-item"><div><strong>#' + b.id + ' — ' + esc(b.course_name || 'General Lab') + '</strong>' +
        '<div class="muted">User #' + b.user_id + ' | WS #' + b.workstation_id + ' | ' + esc(b.date) + ' (' + esc(b.start_time) + '-' + esc(b.end_time) + ')</div></div>' +
        '<button type="button" class="cancel-btn" data-id="' + b.id + '">Cancel Booking</button></div>'
      ).join('');

      bookingsListEl.querySelectorAll('.cancel-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.id);
          const uid = Number(userIdEl.value || 1);
          statusEl.textContent = 'Cancelling booking #' + id + '...';
          try {
            const res = await fetch('/api/bookings/' + id + '?userId=' + encodeURIComponent(uid), { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) return void (statusEl.textContent = data.error || 'Could not cancel booking.');
            const left = data.remainingSpots ?? 15;
            statusEl.textContent = 'Booking #' + id + ' cancelled. ' + left + ' spots left out of 15.';
            await loadBookings();
          } catch {
            statusEl.textContent = 'Network error while cancelling booking.';
          }
        });
      });
    }

    async function loadCourses() {
      const res = await fetch('/api/courses');
      if (res.ok) renderCourses((await res.json()).courses || []);
    }

    async function loadBookings() {
      const res = await fetch('/api/bookings');
      if (res.ok) renderBookings((await res.json()).bookings || []);
    }

    courseSelectEl.addEventListener('change', applySelectedCourse);

    $('booking-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const c = coursesCache.find((x) => String(x.id) === String(courseSelectEl.value));
      const [startTime, endTime] = String(slotSelectEl.value || '09:00-10:00').split('-');
      const payload = {
        userId: Number(userIdEl.value),
        workstationId: Number(wsInputEl.value),
        courseName: c ? c.code + ' - ' + c.title : 'General Lab',
        date: dateInputEl.value,
        startTime,
        endTime,
      };
      statusEl.textContent = 'Saving 1-hour booking...';
      try {
        const res = await fetch('/api/bookings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) return void (statusEl.textContent = data.error || 'Could not create booking.');
        const left = data.remainingSpots ?? 14;
        statusEl.textContent = 'Booking #' + data.id + ' created for ' + payload.courseName + ' (' + startTime + '-' + endTime + '). ' + left + ' spots left out of 15.';
        await loadBookings();
      } catch {
        statusEl.textContent = 'Network error while creating booking.';
      }
    });

    $('suggest-btn').addEventListener('click', async () => {
      statusEl.textContent = 'Thinking and loading slots...';
      try {
        const res = await fetch('/api/recommendations?workstationId=' + encodeURIComponent(wsInputEl.value) + '&date=' + encodeURIComponent(dateInputEl.value));
        if (!res.ok) return void (statusEl.textContent = 'Could not load recommendations right now.');
        const data = await res.json();
        if (!data.slots?.length) return void (statusEl.textContent = 'No slots available for this selection.');
        const label = data.source === 'model' ? 'Model suggestion' : 'Fallback schedule (suggestion)';
        statusEl.textContent = label + ': ' + data.slots.map((s) => s.startTime + '-' + s.endTime).join(', ');
      } catch {
        statusEl.textContent = 'Network error while loading slot recommendations.';
      }
    });

    loadCourses();
    loadBookings();
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', db: 'ok' });
  }
  if (req.method === 'GET' && url.pathname === '/api/courses') {
    return sendJson(res, 200, { courses: listCourses() });
  }
  if (req.method === 'GET' && url.pathname === '/api/bookings') {
    return sendJson(res, 200, { bookings: listAllBookings() });
  }
  if (req.method === 'POST' && url.pathname === '/api/bookings') {
    try {
      const body = await readJsonBody(req);
      const userId = Number(body.userId ?? 1);
      const workstationId = Number(body.workstationId);
      const date = String(body.date || '');
      const startTime = String(body.startTime || '');
      const endTime = String(body.endTime || '');
      const courseName = String(body.courseName || 'General Lab');
      if (!workstationId || !date || !startTime || !endTime || startTime >= endTime) {
        return sendJson(res, 400, { error: 'Invalid booking fields or time range' });
      }
      return sendJson(res, 201, createBooking({ userId, workstationId, date, startTime, endTime, courseName }));
    } catch (err) {
      if (err?.status) return sendJson(res, err.status, { error: err.message });
      if (err?.message === 'Invalid JSON body') return sendJson(res, 400, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
  }
  const cancelMatch = url.pathname.match(/^\/api\/bookings\/(\d+)$/);
  if (req.method === 'DELETE' && cancelMatch) {
    try {
      const bookingId = Number(cancelMatch[1]);
      const booking = findBookingById(bookingId);
      const body = await readJsonBody(req).catch(() => ({}));
      const userId = Number(body.userId ?? url.searchParams.get('userId') ?? 1);
      const result = cancelBooking({ bookingId, userId });
      const bookedCount = booking
        ? countBookingsForCourseSlot({
            courseName: booking.course_name,
            workstationId: booking.workstation_id,
            date: booking.date,
            startTime: booking.start_time,
            endTime: booking.end_time,
          })
        : 0;
      const remainingSpots = Math.max(0, 15 - bookedCount);
      return sendJson(res, 200, { ...result, remainingSpots, capacity: 15 });
    } catch (err) {
      if (err?.status) return sendJson(res, err.status, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/recommendations') {
    try {
      const workstationId = Number(url.searchParams.get('workstationId') || 101);
      const date = url.searchParams.get('date') || '2026-12-01';
      return sendJson(res, 200, await recommendTimeSlots({ userId: 1, workstationId, date }));
    } catch (err) {
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
  }
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(htmlPage);
  }
  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(port, () => console.log(`Server listening on http://localhost:${port}`));