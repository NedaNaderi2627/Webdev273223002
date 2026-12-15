import http from 'node:http';
import { recommendTimeSlots } from './src/services/recommendations.js';
import { createBooking, cancelBooking } from './src/services/bookings.js';
import { listCourses, listAllBookings } from './src/data/bookings.js';

const port = Number(process.env.PORT || 3000);

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 1_000_000) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const htmlPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>University Lab Booking</title>
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --text: #0f172a;
      --muted: #475569;
      --accent: #1d4ed8;
      --danger: #b91c1c;
      --radius: 10px;
      --space: 16px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      padding: var(--space);
      line-height: 1.5;
    }
    main {
      max-width: 820px;
      margin: 0 auto;
      background: var(--surface);
      padding: calc(var(--space) * 1.5);
      border-radius: var(--radius);
      border: 1px solid #cbd5e1;
    }
    section {
      margin-top: 24px;
      padding-top: 18px;
      border-top: 1px solid #e2e8f0;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
    }
    label, input, select, button {
      display: block;
      width: 100%;
      margin-top: 6px;
      font-size: 15px;
    }
    input, select, button {
      min-height: 42px;
      padding: 8px 12px;
      border-radius: var(--radius);
      border: 1px solid #94a3b8;
      background: #ffffff;
      color: var(--text);
    }
    button {
      background: var(--accent);
      color: #ffffff;
      border: none;
      cursor: pointer;
      margin-top: 12px;
      font-weight: 600;
    }
    button.cancel-btn {
      background: var(--danger);
      width: auto;
      min-height: 36px;
      margin-top: 0;
      padding: 6px 12px;
      font-size: 14px;
    }
    :focus-visible {
      outline: 3px solid #f59e0b;
      outline-offset: 2px;
    }
    .course-card, .booking-item {
      border: 1px solid #cbd5e1;
      border-radius: var(--radius);
      padding: 12px;
      margin-top: 10px;
      background: #f8fafc;
    }
    .booking-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    .muted {
      color: var(--muted);
      font-size: 14px;
    }
    #status {
      margin-top: 16px;
      padding: 12px;
      border-radius: var(--radius);
      background: #f1f5f9;
      color: var(--text);
    }
  </style>
</head>
<body>
  <main>
    <h1>University Lab Booking</h1>
    <p class="muted">Select a course, pick a 1-hour slot (09:00-10:00, 10:00-11:00, etc.), book a workstation, or cancel an existing booking.</p>

    <section aria-labelledby="courses-heading">
      <h2 id="courses-heading">Courses &amp; 1-Hour Default Slots</h2>
      <div id="courses-list" class="muted">Loading courses...</div>
    </section>

    <section aria-labelledby="booking-heading">
      <h2 id="booking-heading">Book a 1-Hour Lab Slot</h2>
      <form id="booking-form">
        <div class="grid-2">
          <div>
            <label for="course">Course</label>
            <select id="course" name="course"></select>
          </div>
          <div>
            <label for="user-id">User ID</label>
            <input id="user-id" name="userId" type="number" min="1" value="1" required />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="ws">Workstation ID</label>
            <input id="ws" name="ws" type="number" min="1" value="101" required />
          </div>
          <div>
            <label for="date">Date</label>
            <input id="date" name="date" type="date" value="2026-12-20" required />
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label for="slot">1-Hour Slot</label>
            <select id="slot" name="slot">
              <option value="09:00-10:00">09:00 - 10:00</option>
              <option value="10:00-11:00">10:00 - 11:00</option>
              <option value="11:00-12:00">11:00 - 12:00</option>
              <option value="12:00-13:00">12:00 - 13:00</option>
              <option value="13:00-14:00">13:00 - 14:00</option>
              <option value="14:00-15:00">14:00 - 15:00</option>
              <option value="15:00-16:00">15:00 - 16:00</option>
              <option value="16:00-17:00">16:00 - 17:00</option>
            </select>
          </div>
        </div>
        <div class="grid-2">
          <button type="submit" id="book-btn">Confirm 1-Hour Booking</button>
          <button type="button" id="suggest-btn">Suggest Available Slots</button>
        </div>
      </form>
    </section>

    <section aria-labelledby="bookings-heading">
      <h2 id="bookings-heading">Active Bookings (Cancel Supported)</h2>
      <div id="bookings-list" class="muted">Loading bookings...</div>
    </section>

    <div id="status" role="status" aria-live="polite">Ready. Choose a course, date, and 1-hour slot.</div>
  </main>

  <script>
    const statusEl = document.getElementById('status');
    const coursesListEl = document.getElementById('courses-list');
    const bookingsListEl = document.getElementById('bookings-list');
    const courseSelectEl = document.getElementById('course');
    const wsInputEl = document.getElementById('ws');
    const dateInputEl = document.getElementById('date');
    const slotSelectEl = document.getElementById('slot');
    const userIdEl = document.getElementById('user-id');

    let coursesCache = [];

    function renderCourses(courses) {
      coursesCache = courses;
      if (!courses.length) {
        coursesListEl.textContent = 'No courses configured yet.';
        return;
      }
      coursesListEl.innerHTML = courses
        .map(
          (c) =>
            '<div class="course-card"><strong>' +
            escapeHtml(c.code) +
            ' — ' +
            escapeHtml(c.title) +
            '</strong><div class="muted">Workstation #' +
            c.workstation_id +
            ' | Default: ' +
            escapeHtml(c.default_date) +
            ' (' +
            escapeHtml(c.default_start_time) +
            ' - ' +
            escapeHtml(c.default_end_time) +
            ')</div></div>'
        )
        .join('');

      courseSelectEl.innerHTML = courses
        .map(
          (c) =>
            '<option value="' +
            c.id +
            '">' +
            escapeHtml(c.code + ' - ' + c.title) +
            '</option>'
        )
        .join('');

      applySelectedCourse();
    }

    function applySelectedCourse() {
      const selected = coursesCache.find((c) => String(c.id) === String(courseSelectEl.value));
      if (!selected) return;
      wsInputEl.value = selected.workstation_id;
      dateInputEl.value = selected.default_date;
      const desiredSlot = selected.default_start_time + '-' + selected.default_end_time;
      if ([...slotSelectEl.options].some((opt) => opt.value === desiredSlot)) {
        slotSelectEl.value = desiredSlot;
      }
    }

    function renderBookings(bookings) {
      if (!bookings.length) {
        bookingsListEl.textContent = 'No active bookings yet.';
        return;
      }
      bookingsListEl.innerHTML = bookings
        .map(
          (b) =>
            '<div class="booking-item"><div><strong>#' +
            b.id +
            ' — ' +
            escapeHtml(b.course_name || 'General Lab') +
            '</strong><div class="muted">User #' +
            b.user_id +
            ' | Workstation #' +
            b.workstation_id +
            ' | ' +
            escapeHtml(b.date) +
            ' (' +
            escapeHtml(b.start_time) +
            ' - ' +
            escapeHtml(b.end_time) +
            ')</div></div><button type="button" class="cancel-btn" data-booking-id="' +
            b.id +
            '" data-owner-id="' +
            b.user_id +
            '">Cancel Booking</button></div>'
        )
        .join('');

      bookingsListEl.querySelectorAll('.cancel-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const bookingId = Number(btn.getAttribute('data-booking-id'));
          const activeUserId = Number(userIdEl.value || 1);
          statusEl.textContent = 'Cancelling booking #' + bookingId + '...';
          try {
            const res = await fetch('/api/bookings/' + bookingId + '?userId=' + encodeURIComponent(activeUserId), {
              method: 'DELETE',
            });
            const data = await res.json();
            if (!res.ok) {
              statusEl.textContent = data.error || 'Could not cancel booking.';
              return;
            }
            statusEl.textContent = 'Booking #' + bookingId + ' cancelled successfully.';
            await loadBookings();
          } catch (_err) {
            statusEl.textContent = 'Network error while cancelling booking.';
          }
        });
      });
    }

    function escapeHtml(value) {
      return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    }

    async function loadCourses() {
      const res = await fetch('/api/courses');
      if (res.ok) {
        const data = await res.json();
        renderCourses(data.courses || []);
      }
    }

    async function loadBookings() {
      const res = await fetch('/api/bookings');
      if (res.ok) {
        const data = await res.json();
        renderBookings(data.bookings || []);
      }
    }

    courseSelectEl.addEventListener('change', applySelectedCourse);

    document.getElementById('booking-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const selectedCourse = coursesCache.find((c) => String(c.id) === String(courseSelectEl.value));
      const [startTime, endTime] = String(slotSelectEl.value || '09:00-10:00').split('-');
      const payload = {
        userId: Number(userIdEl.value),
        workstationId: Number(wsInputEl.value),
        courseName: selectedCourse ? selectedCourse.code + ' - ' + selectedCourse.title : 'General Lab',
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
        if (!res.ok) {
          statusEl.textContent = data.error || 'Could not create booking.';
          return;
        }
        statusEl.textContent =
          'Booking #' + data.id + ' created for ' + payload.courseName + ' on ' + payload.date + ' (' + payload.startTime + '-' + payload.endTime + ').';
        await loadBookings();
      } catch (_err) {
        statusEl.textContent = 'Network error while creating booking.';
      }
    });

    document.getElementById('suggest-btn').addEventListener('click', async () => {
      statusEl.textContent = 'Thinking and loading slots...';
      try {
        const ws = Number(wsInputEl.value);
        const date = dateInputEl.value;
        const res = await fetch(
          '/api/recommendations?workstationId=' + encodeURIComponent(ws) + '&date=' + encodeURIComponent(date)
        );
        if (!res.ok) {
          statusEl.textContent = 'Could not load recommendations right now. Please try again.';
          return;
        }
        const data = await res.json();
        if (!data.slots || data.slots.length === 0) {
          statusEl.textContent = 'No slots available for this selection. Try another date or workstation.';
          return;
        }
        const label = data.source === 'model' ? 'Model suggestion' : 'Fallback schedule (suggestion)';
        statusEl.textContent = label + ': ' + data.slots.map((s) => s.startTime + '-' + s.endTime).join(', ');
      } catch (_err) {
        statusEl.textContent = 'Network error while loading slot recommendations. Please check your connection.';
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
    try {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok', db: 'ok' }));
    } catch (_err) {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'error', db: 'down' }));
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/courses') {
    sendJson(res, 200, { courses: listCourses() });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/bookings') {
    sendJson(res, 200, { bookings: listAllBookings() });
    return;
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
        sendJson(res, 400, { error: 'Invalid booking fields or time range' });
        return;
      }

      const created = createBooking({ userId, workstationId, date, startTime, endTime, courseName });
      sendJson(res, 201, created);
    } catch (err) {
      if (err?.status) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      if (err?.message === 'Invalid JSON body') {
        sendJson(res, 400, { error: err.message });
        return;
      }
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
    return;
  }

  const cancelMatch = url.pathname.match(/^\/api\/bookings\/(\d+)$/);
  if (req.method === 'DELETE' && cancelMatch) {
    try {
      const bookingId = Number(cancelMatch[1]);
      const body = await readJsonBody(req).catch(() => ({}));
      const userId = Number(body.userId ?? url.searchParams.get('userId') ?? 1);
      const result = cancelBooking({ bookingId, userId });
      sendJson(res, 200, result);
    } catch (err) {
      if (err?.status) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/recommendations') {
    try {
      const workstationId = Number(url.searchParams.get('workstationId') || 101);
      const date = url.searchParams.get('date') || '2026-12-01';
      const result = await recommendTimeSlots({ userId: 1, workstationId, date });
      sendJson(res, 200, result);
    } catch (err) {
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlPage);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(port, () => {
  console.log(`Server listening on http://localhost:${port}`);
});