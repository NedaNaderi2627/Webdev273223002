import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import db from './src/data/db.js';
import { recommendTimeSlots } from './src/services/recommendations.js';
import { createBooking, cancelBooking } from './src/services/bookings.js';
import {
  listCourses,
  listBookingsByStudent,
  findBookingById,
  countBookingsForCourseSlot,
  countBookingsForDate,
} from './src/data/bookings.js';

const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SLOTS = [
  '09:00-10:00',
  '10:00-11:00',
  '11:00-12:00',
  '12:00-13:00',
  '13:00-14:00',
  '14:00-15:00',
  '15:00-16:00',
  '16:00-17:00',
];

const oauthStates = new Map();

const sendJson = (res, code, data, extraHeaders = {}) => {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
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
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map[key] = decodeURIComponent(val);
  }
  return map;
}

function makeSessionCookie(sessionId, maxAgeSec = Math.floor(SESSION_TTL_MS / 1000)) {
  const parts = [
    `sid=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isProduction) parts.push('Secure');
  return parts.join('; ');
}

function clearSessionCookie() {
  const parts = ['sid=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isProduction) parts.push('Secure');
  return parts.join('; ');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !String(storedHash).includes(':')) return false;
  const [salt, keyHex] = String(storedHash).split(':');
  const expected = Buffer.from(keyHex, 'hex');
  const actual = crypto.scryptSync(String(password), salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function createUserSession(userId) {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.prepare(
    'INSERT INTO sessions (id, user_id, expires_at, revoked_at) VALUES (?, ?, ?, NULL)'
  ).run(sessionId, userId, expiresAt);
  return { sessionId, expiresAt };
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req);
  const sid = cookies.sid;
  if (!sid) return null;

  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.revoked_at,
              u.id, u.email, u.display_name, u.student_id, u.role, u.email_verified
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(sid);

  if (!row || row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name || row.email.split('@')[0],
    studentId: row.student_id || String(row.id),
    role: row.role || 'student',
    emailVerified: Boolean(row.email_verified),
    sessionId: row.session_id,
  };
}

function revokeUserSession(req) {
  const cookies = parseCookies(req);
  if (!cookies.sid) return;
  db.prepare("UPDATE sessions SET revoked_at = datetime('now') WHERE id = ?").run(cookies.sid);
}

function linkOrCreateGoogleUser({ googleSub, email, emailVerified, name }) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const existingOauth = db
    .prepare('SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?')
    .get('google', googleSub);

  if (existingOauth) {
    return db
      .prepare('SELECT id, email, display_name, student_id, role FROM users WHERE id = ?')
      .get(existingOauth.user_id);
  }

  let user = normalizedEmail
    ? db
        .prepare('SELECT id, email, display_name, student_id, role FROM users WHERE email = ?')
        .get(normalizedEmail)
    : null;

  if (!user) {
    const fallbackEmail = normalizedEmail || `google_${googleSub}@oauth.local`;
    const info = db
      .prepare(
        `INSERT INTO users (email, password_hash, display_name, student_id, role, email_verified)
         VALUES (?, NULL, ?, NULL, 'student', ?)`
      )
      .run(fallbackEmail, name || fallbackEmail.split('@')[0], emailVerified ? 1 : 0);

    user = db
      .prepare('SELECT id, email, display_name, student_id, role FROM users WHERE id = ?')
      .get(info.lastInsertRowid);
  }

  if (emailVerified) {
    db.prepare(
      `INSERT OR IGNORE INTO oauth_accounts (user_id, provider, provider_user_id, email, email_verified)
       VALUES (?, 'google', ?, ?, 1)`
    ).run(user.id, googleSub, normalizedEmail || null);
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(user.id);
  }

  return user;
}

function postJsonHttps(urlStr, headers, bodyObj) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = JSON.stringify(bodyObj);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c.toString('utf8')));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, json: null, raw });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getJsonHttps(urlStr, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'GET',
        headers,
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c.toString('utf8')));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, json: null, raw });
          }
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function sendBookingConfirmationEmail({ to, studentId, courseName, date, startTime, endTime }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM || 'Lab Booking <onboarding@resend.dev>';
  if (!apiKey) {
    return Promise.reject(new Error('Email service is not configured (missing RESEND_API_KEY)'));
  }

  const payload = JSON.stringify({
    from,
    to: [to],
    subject: `Lab Booking Confirmed: ${courseName}`,
    html: `<p>Student ID: <strong>${studentId}</strong></p>
           <p>Course: <strong>${courseName}</strong></p>
           <p>Date: <strong>${date}</strong></p>
           <p>Time: <strong>${startTime} - ${endTime}</strong></p>`,
  });

  return new Promise((resolve, reject) => {
    const req = https.request(
      'https://api.resend.com/emails',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk.toString('utf8');
        });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(true);
          } else {
            reject(new Error(`Email provider error (${res.statusCode}): ${body}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

const htmlPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>University Lab Booking</title>
  <style>
    :root { --bg:#eef5f2; --surface:#ffffff; --text:#0f172a; --muted:#475569; --accent:#0f766e; --accent-hover:#115e59; --danger:#b91c1c; --border:#cbd5e1; --r:12px; }
    body.dark { --bg:#0b1220; --surface:#111827; --text:#f8fafc; --muted:#94a3b8; --accent:#14b8a6; --accent-hover:#0d9488; --danger:#dc2626; --border:#334155; }
    * { box-sizing: border-box; }
    body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); padding:16px; line-height:1.5; }
    .topbar { max-width:820px; margin:0 auto 14px auto; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:8px; font-weight:700; font-size:20px; }
    .dot { width:10px; height:10px; border-radius:999px; background:#e11d48; display:inline-block; }
    .theme-btn { width:auto; margin:0; padding:8px 14px; border-radius:999px; border:1px solid var(--border); background:var(--surface); color:var(--text); cursor:pointer; font-size:14px; font-weight:600; }
    .auth-wrap { max-width:440px; margin:24px auto; background:var(--surface); padding:28px; border-radius:16px; border:1px solid var(--border); box-shadow:0 8px 24px rgba(15,23,42,0.06); }
    .auth-wrap h1 { margin:0 0 18px 0; font-size:28px; }
    main { max-width:820px; margin:0 auto; background:var(--surface); padding:24px; border-radius:var(--r); border:1px solid var(--border); }
    section { margin-top:20px; padding-top:16px; border-top:1px solid var(--border); }
    .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; }
    label,input,select,button { display:block; width:100%; margin-top:6px; font-size:15px; }
    input,select,button { min-height:44px; padding:8px 12px; border-radius:10px; border:1px solid var(--border); background:var(--surface); color:var(--text); }
    .btn-primary { background:var(--accent); color:#fff; border:none; cursor:pointer; margin-top:14px; font-weight:600; }
    .btn-primary:hover { background:var(--accent-hover); }
    .btn-google { background:var(--surface); color:var(--text); border:1px solid var(--border); cursor:pointer; margin-top:12px; font-weight:600; text-decoration:none; display:flex; align-items:center; justify-content:center; min-height:44px; border-radius:10px; }
    .btn-secondary { background:#1d4ed8; color:#fff; border:none; cursor:pointer; margin-top:12px; font-weight:600; }
    .btn-logout { width:auto; margin:0; padding:6px 14px; min-height:36px; background:transparent; color:var(--text); border:1px solid var(--border); cursor:pointer; font-size:14px; }
    button.cancel-btn { background:var(--danger); color:#fff; border:none; cursor:pointer; width:auto; min-height:36px; margin-top:0; padding:6px 12px; font-size:14px; }
    .auth-toggle { margin-top:14px; text-align:center; }
    .link-btn { background:none; border:none; color:var(--accent); text-decoration:underline; cursor:pointer; display:inline; width:auto; min-height:auto; padding:0; margin:0; font-weight:600; }
    :focus-visible { outline:3px solid #f59e0b; outline-offset:2px; }
    .card,.booking-item { border:1px solid var(--border); border-radius:var(--r); padding:12px; margin-top:10px; background:rgba(148,163,184,0.08); }
    .booking-item { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
    .muted { color:var(--muted); font-size:14px; }
    .header-row { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
    #status { margin-top:16px; padding:12px; border-radius:var(--r); background:rgba(148,163,184,0.14); }
    .hidden { display:none !important; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="brand"><span class="dot" aria-hidden="true"></span><span>University Lab Booking</span></div>
    <button type="button" id="theme-toggle" class="theme-btn">Use dark theme</button>
  </div>

  <div id="auth-gate" class="auth-wrap">
    <h1 id="auth-title">Sign In</h1>
    <form id="auth-form">
      <div id="register-fields" class="hidden">
        <label for="auth-name">Full Name</label>
        <input id="auth-name" type="text" placeholder="Your name" />
        <label for="auth-student-id">Student ID</label>
        <input id="auth-student-id" type="text" placeholder="e.g. 273223002" />
      </div>
      <label for="auth-email">Email</label>
      <input id="auth-email" type="email" autocomplete="email" required />
      <label for="auth-password">Password</label>
      <input id="auth-password" type="password" autocomplete="current-password" required />
      <button type="submit" id="auth-submit" class="btn-primary">Sign In</button>
    </form>

    <a id="google-signin-link" href="/api/auth/google" class="btn-google">Continue with Google</a>

    <div class="auth-toggle">
      <span id="auth-switch-text" class="muted">Need an account?</span>
      <button type="button" id="auth-switch-btn" class="link-btn">Create one</button>
    </div>
    <div id="auth-status" class="muted" role="status" aria-live="polite" style="margin-top:12px;"></div>
  </div>

  <main id="app-shell" class="hidden">
    <div class="header-row">
      <div>
        <h1 style="margin:0;">University Lab Booking</h1>
        <p id="user-banner" class="muted" style="margin:4px 0 0 0;">15 spots per course &amp; 1-hour slot.</p>
      </div>
      <button type="button" id="logout-btn" class="btn-logout">Sign Out</button>
    </div>

    <section>
      <h2>Courses &amp; 1-Hour Default Slots (Max 15 / Slot)</h2>
      <div id="courses-list" class="muted">Loading courses...</div>
    </section>

    <section>
      <h2>Book a 1-Hour Lab Slot</h2>
      <form id="booking-form">
        <div class="grid-2">
          <div><label for="course">Course</label><select id="course"></select></div>
          <div><label for="ws">Workstation ID</label><input id="ws" type="number" min="1" value="101" required /></div>
        </div>
        <div class="grid-2">
          <div><label for="date">Date</label><input id="date" type="date" value="2026-12-20" required /></div>
          <div>
            <label for="slot">1-Hour Slot</label>
            <select id="slot">${SLOTS.map((s) => `<option value="${s}">${s.replace('-', ' - ')}</option>`).join('')}</select>
          </div>
        </div>
        <div id="availability-info" class="muted" style="margin-top:10px;">Checking availability...</div>
        <div class="grid-2">
          <button type="submit" class="btn-secondary">Confirm 1-Hour Booking</button>
          <button type="button" id="suggest-btn" class="btn-secondary">Suggest Available Slots</button>
        </div>
      </form>
    </section>

    <section>
      <h2>My Bookings</h2>
      <div id="bookings-list" class="muted">Loading your bookings...</div>
    </section>

    <div id="status" role="status" aria-live="polite">Ready.</div>
  </main>

  <script>
    const $ = (id) => document.getElementById(id);
    const authGateEl = $('auth-gate'), appShellEl = $('app-shell');
    const authFormEl = $('auth-form'), authTitleEl = $('auth-title'), authSubmitEl = $('auth-submit');
    const registerFieldsEl = $('register-fields'), authSwitchTextEl = $('auth-switch-text'), authSwitchBtnEl = $('auth-switch-btn');
    const authStatusEl = $('auth-status'), userBannerEl = $('user-banner');
    const statusEl = $('status'), coursesListEl = $('courses-list'), bookingsListEl = $('bookings-list');
    const courseSelectEl = $('course'), wsInputEl = $('ws'), dateInputEl = $('date'), slotSelectEl = $('slot');
    const availEl = $('availability-info'), themeBtnEl = $('theme-toggle');

    let isRegisterMode = false;
    let currentUser = null;
    let coursesCache = [];

    const esc = (v) => String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

    function updateThemeLabel() {
      const dark = document.body.classList.contains('dark');
      themeBtnEl.textContent = dark ? 'Use light theme' : 'Use dark theme';
    }

    themeBtnEl.addEventListener('click', () => {
      document.body.classList.toggle('dark');
      updateThemeLabel();
    });
    updateThemeLabel();

    authSwitchBtnEl.addEventListener('click', () => {
      isRegisterMode = !isRegisterMode;
      authTitleEl.textContent = isRegisterMode ? 'Create Account' : 'Sign In';
      authSubmitEl.textContent = isRegisterMode ? 'Create Account' : 'Sign In';
      registerFieldsEl.classList.toggle('hidden', !isRegisterMode);
      authSwitchTextEl.textContent = isRegisterMode ? 'Already have an account?' : 'Need an account?';
      authSwitchBtnEl.textContent = isRegisterMode ? 'Sign In' : 'Create one';
      authStatusEl.textContent = '';
    });

    authFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('auth-email').value.trim();
      const password = $('auth-password').value;
      const endpoint = isRegisterMode ? '/api/auth/register' : '/api/auth/login';
      const body = { email, password };
      if (isRegisterMode) {
        body.displayName = $('auth-name').value.trim();
        body.studentId = $('auth-student-id').value.trim();
      }
      authStatusEl.textContent = isRegisterMode ? 'Creating account...' : 'Signing in...';
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) {
          authStatusEl.textContent = data.error || 'Authentication failed.';
          return;
        }
        await bootSession();
      } catch {
        authStatusEl.textContent = 'Network error during authentication.';
      }
    });

    $('logout-btn').addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST' });
      currentUser = null;
      appShellEl.classList.add('hidden');
      authGateEl.classList.remove('hidden');
      authStatusEl.textContent = 'Signed out.';
    });

    function getSelectedCourseName() {
      const c = coursesCache.find((x) => String(x.id) === String(courseSelectEl.value));
      return c ? c.code + ' - ' + c.title : 'General Lab';
    }

    function applySelectedCourse() {
      const c = coursesCache.find((x) => String(x.id) === String(courseSelectEl.value));
      if (!c) return;
      wsInputEl.value = c.workstation_id;
      dateInputEl.value = c.default_date;
      const slot = c.default_start_time + '-' + c.default_end_time;
      if ([...slotSelectEl.options].some((o) => o.value === slot)) slotSelectEl.value = slot;
      loadAvailability();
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
      if (!bookings.length) {
        bookingsListEl.textContent = 'You have no bookings yet.';
        return;
      }
      bookingsListEl.innerHTML = bookings.map((b) =>
        '<div class="booking-item"><div><strong>#' + b.id + ' — ' + esc(b.course_name || 'General Lab') + '</strong>' +
        '<div class="muted">Student ID: ' + esc(b.student_id || b.user_id) + ' | WS #' + b.workstation_id + ' | ' + esc(b.date) + ' (' + esc(b.start_time) + '-' + esc(b.end_time) + ')</div></div>' +
        '<button type="button" class="cancel-btn" data-id="' + b.id + '">Cancel Booking</button></div>'
      ).join('');

      bookingsListEl.querySelectorAll('.cancel-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.id);
          statusEl.textContent = 'Cancelling booking #' + id + '...';
          try {
            const res = await fetch('/api/bookings/' + id, { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) return void (statusEl.textContent = data.error || 'Could not cancel booking.');
            const left = data.remainingSpots ?? 15;
            statusEl.textContent = 'Booking #' + id + ' cancelled. ' + left + ' spots left out of 15 in this slot.';
            await loadBookings();
            await loadAvailability();
          } catch {
            statusEl.textContent = 'Network error while cancelling booking.';
          }
        });
      });
    }

    async function loadAvailability() {
      const date = dateInputEl.value;
      const [startTime, endTime] = String(slotSelectEl.value || '09:00-10:00').split('-');
      const courseName = getSelectedCourseName();
      if (!date) return;
      try {
        const params = new URLSearchParams({ date, startTime, endTime, courseName });
        const res = await fetch('/api/availability?' + params.toString());
        if (!res.ok) return;
        const data = await res.json();
        availEl.textContent =
          'Free spots on ' + data.date + ' (' + startTime + '-' + endTime + '): ' +
          data.slotRemainingSpots + ' / ' + data.capacity + ' in this slot | ' +
          data.dayRemainingSpots + ' total free spots across the day.';
      } catch {
        availEl.textContent = 'Could not check free spots right now.';
      }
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
    dateInputEl.addEventListener('change', loadAvailability);
    slotSelectEl.addEventListener('change', loadAvailability);

    $('booking-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const [startTime, endTime] = String(slotSelectEl.value || '09:00-10:00').split('-');
      const payload = {
        workstationId: Number(wsInputEl.value),
        courseName: getSelectedCourseName(),
        date: dateInputEl.value,
        startTime,
        endTime,
      };
      statusEl.textContent = 'Saving booking...';
      try {
        const res = await fetch('/api/bookings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) return void (statusEl.textContent = data.error || 'Could not create booking.');
        const left = data.remainingSpots ?? 14;
        const emailNote = data.emailSent ? ' Confirmation email sent.' : '';
        statusEl.textContent = 'Booking #' + data.id + ' created for ' + payload.courseName + ' (' + startTime + '-' + endTime + '). ' + left + ' spots left out of 15.' + emailNote;
        await loadBookings();
        await loadAvailability();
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

    async function bootSession() {
      const params = new URLSearchParams(window.location.search);
      const authErr = params.get('authError');
      if (authErr) {
        authStatusEl.textContent = authErr;
      }

      const res = await fetch('/api/auth/me');
      if (!res.ok) {
        authGateEl.classList.remove('hidden');
        appShellEl.classList.add('hidden');
        return;
      }
      const data = await res.json();
      currentUser = data.user;
      authGateEl.classList.add('hidden');
      appShellEl.classList.remove('hidden');
      userBannerEl.textContent = 'Signed in as ' + currentUser.email + ' (ID: ' + currentUser.studentId + ') — 15 spots per course & 1-hour slot.';
      await Promise.all([loadCourses(), loadBookings()]);
    }

    bootSession();
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    try {
      db.prepare('SELECT 1 AS ok').get();
      return sendJson(res, 200, { status: 'ok', db: 'ok' });
    } catch {
      return sendJson(res, 503, { status: 'error', db: 'unavailable' });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/me') {
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Not authenticated' });
    return sendJson(res, 200, { user });
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/register') {
    try {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const displayName = String(body.displayName || '').trim() || email.split('@')[0];
      const studentId = String(body.studentId || '').trim() || null;

      if (!email || !email.includes('@')) {
        return sendJson(res, 400, { error: 'Valid email is required' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'Password must be at least 6 characters' });
      }

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        return sendJson(res, 409, { error: 'An account with this email already exists' });
      }

      const passwordHash = hashPassword(password);
      const info = db
        .prepare(
          `INSERT INTO users (email, password_hash, display_name, student_id, role, email_verified)
           VALUES (?, ?, ?, ?, 'student', 1)`
        )
        .run(email, passwordHash, displayName, studentId);

      const userId = info.lastInsertRowid;
      if (!studentId) {
        db.prepare('UPDATE users SET student_id = ? WHERE id = ?').run(String(userId), userId);
      }

      const { sessionId } = createUserSession(userId);
      const user = db
        .prepare('SELECT id, email, display_name, student_id, role FROM users WHERE id = ?')
        .get(userId);

      return sendJson(
        res,
        201,
        {
          user: {
            id: user.id,
            email: user.email,
            displayName: user.display_name,
            studentId: user.student_id || String(user.id),
            role: user.role,
          },
        },
        { 'Set-Cookie': makeSessionCookie(sessionId) }
      );
    } catch (err) {
      if (err?.message === 'Invalid JSON body') return sendJson(res, 400, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Could not create account' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    try {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      const user = db
        .prepare('SELECT id, email, password_hash, display_name, student_id, role FROM users WHERE email = ?')
        .get(email);

      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJson(res, 401, { error: 'Invalid email or password' });
      }

      const { sessionId } = createUserSession(user.id);
      return sendJson(
        res,
        200,
        {
          user: {
            id: user.id,
            email: user.email,
            displayName: user.display_name || user.email.split('@')[0],
            studentId: user.student_id || String(user.id),
            role: user.role,
          },
        },
        { 'Set-Cookie': makeSessionCookie(sessionId) }
      );
    } catch (err) {
      if (err?.message === 'Invalid JSON body') return sendJson(res, 400, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Login failed' });
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    revokeUserSession(req);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/google') {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const baseUrl = process.env.APP_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    const redirectUri = process.env.GOOGLE_REDIRECT_URI || `${baseUrl}/api/auth/google/callback`;

    if (!clientId || !process.env.GOOGLE_CLIENT_SECRET) {
      res.writeHead(302, {
        Location: '/?authError=' + encodeURIComponent('Google OAuth is not configured on the server.'),
      });
      return res.end();
    }

    const state = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    oauthStates.set(state, { codeVerifier, redirectUri, createdAt: Date.now() });

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    res.writeHead(302, { Location: authUrl.toString() });
    return res.end();
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/google/callback') {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const stateEntry = state ? oauthStates.get(state) : null;
    if (state) oauthStates.delete(state);

    if (!code || !stateEntry || Date.now() - stateEntry.createdAt > 10 * 60 * 1000) {
      res.writeHead(302, {
        Location: '/?authError=' + encodeURIComponent('Invalid or expired Google OAuth state.'),
      });
      return res.end();
    }

    try {
      const tokenRes = await postJsonHttps(
        'https://oauth2.googleapis.com/token',
        {},
        {
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          code,
          code_verifier: stateEntry.codeVerifier,
          redirect_uri: stateEntry.redirectUri,
          grant_type: 'authorization_code',
        }
      );

      const accessToken = tokenRes.json?.access_token;
      if (!accessToken) {
        res.writeHead(302, {
          Location: '/?authError=' + encodeURIComponent('Google token exchange failed.'),
        });
        return res.end();
      }

      const profileRes = await getJsonHttps('https://openidconnect.googleapis.com/v1/userinfo', {
        Authorization: `Bearer ${accessToken}`,
      });

      const profile = profileRes.json || {};
      if (!profile.sub) {
        res.writeHead(302, {
          Location: '/?authError=' + encodeURIComponent('Could not read Google profile.'),
        });
        return res.end();
      }

      const user = linkOrCreateGoogleUser({
        googleSub: String(profile.sub),
        email: profile.email,
        emailVerified: Boolean(profile.email_verified),
        name: profile.name,
      });

      const { sessionId } = createUserSession(user.id);
      res.writeHead(302, {
        Location: '/',
        'Set-Cookie': makeSessionCookie(sessionId),
      });
      return res.end();
    } catch (err) {
      console.error(err);
      res.writeHead(302, {
        Location: '/?authError=' + encodeURIComponent('Google sign-in error.'),
      });
      return res.end();
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/courses') {
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required' });
    return sendJson(res, 200, { courses: listCourses() });
  }

  if (req.method === 'GET' && url.pathname === '/api/availability') {
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required' });
    const date = String(url.searchParams.get('date') || '');
    const startTime = String(url.searchParams.get('startTime') || '09:00');
    const endTime = String(url.searchParams.get('endTime') || '10:00');
    const courseName = String(url.searchParams.get('courseName') || 'General Lab');
    const capacity = 15;
    const slotBooked = countBookingsForCourseSlot({ courseName, date, startTime, endTime });
    const dayBooked = countBookingsForDate(date);
    return sendJson(res, 200, {
      date,
      startTime,
      endTime,
      courseName,
      capacity,
      slotRemainingSpots: Math.max(0, capacity - slotBooked),
      dayRemainingSpots: Math.max(0, capacity * SLOTS.length - dayBooked),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/bookings') {
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required' });
    const lookupKey = user.studentId || String(user.id);
    return sendJson(res, 200, { bookings: listBookingsByStudent(lookupKey) });
  }

  if (req.method === 'POST' && url.pathname === '/api/bookings') {
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required' });

    try {
      const body = await readJsonBody(req);
      const studentId = user.studentId || String(user.id);
      const studentEmail = user.email;
      const userId = Number(user.id);
      const workstationId = Number(body.workstationId);
      const date = String(body.date || '');
      const startTime = String(body.startTime || '');
      const endTime = String(body.endTime || '');
      const courseName = String(body.courseName || 'General Lab');

      if (!workstationId || !date || !startTime || !endTime || startTime >= endTime) {
        return sendJson(res, 400, { error: 'Invalid booking fields or time range' });
      }

      const created = createBooking({
        userId,
        studentId,
        studentEmail,
        workstationId,
        date,
        startTime,
        endTime,
        courseName,
      });

      let emailSent = false;
      try {
        await sendBookingConfirmationEmail({
          to: studentEmail,
          studentId,
          courseName,
          date,
          startTime,
          endTime,
        });
        emailSent = true;
      } catch (mailErr) {
        console.warn('Confirmation email skipped/failed:', mailErr.message);
      }

      return sendJson(res, 201, { ...created, emailSent });
    } catch (err) {
      if (err?.status) return sendJson(res, err.status, { error: err.message });
      if (err?.message === 'Invalid JSON body') return sendJson(res, 400, { error: err.message });
      console.error(err);
      return sendJson(res, 500, { error: 'Something went wrong on our side' });
    }
  }

  const cancelMatch = url.pathname.match(/^\/api\/bookings\/(\d+)$/);
  if (req.method === 'DELETE' && cancelMatch) {
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required' });

    try {
      const bookingId = Number(cancelMatch[1]);
      const booking = findBookingById(bookingId);
      const result = cancelBooking({
        bookingId,
        userId: user.id,
        studentId: user.studentId,
      });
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
    const user = getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required' });
    try {
      const workstationId = Number(url.searchParams.get('workstationId') || 101);
      const date = url.searchParams.get('date') || '2026-12-01';
      return sendJson(res, 200, await recommendTimeSlots({ userId: user.id, workstationId, date }));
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