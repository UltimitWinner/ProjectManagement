import { Hono } from 'hono';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { getNextTaskOccurrence } from '../public/task-utils.js';
import { SignalingRoom } from './signaling-room.js';

export { SignalingRoom };

const app = new Hono();

// Global Security Headers Middleware (XSS, Clickjacking, MIME sniffing, Referrer)
app.use('*', async (c, next) => {
  if (c.req.path === '/signal') return next();
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  const connectSources = c.req.path === '/documents.html'
    ? `'self' ws://127.0.0.1:4444 wss://${new URL(c.req.url).host}`
    : "'self'";
  c.header(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src ${connectSources}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';`
  );
  if (c.req.path.includes('/canvas/')) c.header('Cache-Control', 'no-store, private');
});

app.get('/signal', async c => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return c.text('WebSocket upgrade required.', 426);
  const requestUrl = new URL(c.req.url);
  const room = requestUrl.searchParams.get('room') || '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(room)) {
    return c.text('Invalid signaling room.', 400);
  }
  const origin = c.req.header('Origin');
  if (!origin || origin !== requestUrl.origin) return c.text('Signaling is same-origin only.', 403);
  const objectId = c.env.SIGNALING.idFromName(room);
  return c.env.SIGNALING.get(objectId).fetch(c.req.raw);
});

// Reject cross-origin browser requests; the app and API are same-origin.
app.use('/api/*', async (c, next) => {
  if (c.req.path === '/api/canvas/oauth/callback') return next();
  const origin = c.req.header('Origin');
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(c.req.url).origin) {
        return c.json({ error: 'Cross-origin requests are not allowed' }, 403);
      }
    } catch {
      return c.json({ error: 'Invalid request origin' }, 403);
    }
  }
  await next();
});

function generateSalt() {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  return Array.from(saltBytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, salt, pepper) {
  const enc = new TextEncoder();
  const combined = enc.encode(`${password}:${salt}:${pepper}`);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    combined,
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations: 100000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );

  return Array.from(new Uint8Array(derivedBits))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function sanitizeString(input, maxLength = 500) {
  if (typeof input !== 'string') return '';
  // Keep stored text as text. HTML escaping belongs at the rendering sink.
  return input.trim().slice(0, maxLength);
}

function sanitizeColor(input, fallback = '#38d8aa') {
  return typeof input === 'string' && /^#[\da-f]{3,8}$/i.test(input) ? input : fallback;
}

function normalizeProjectDateRange(startValue, endValue) {
  const normalize = value => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
  };
  const startDate = normalize(startValue), endDate = normalize(endValue);
  if (startDate === undefined || endDate === undefined) return { valid: false, error: 'Enter valid project start and end dates.' };
  if (startDate && endDate && endDate < startDate) return { valid: false, error: 'Project end date must be on or after its start date.' };
  return { valid: true, startDate, endDate };
}

function taskDateRangeError(task, project) {
  const startDate = project?.start_date || null, endDate = project?.end_date || null;
  if (!startDate && !endDate) return '';
  for (const [label, value] of [['Start date', task.start_date], ['Due date', task.due_date], ['Repeat end date', task.repeat_until]]) {
    if (!value) continue;
    if ((startDate && value < startDate) || (endDate && value > endDate)) {
      return `${label} must fall within the project date range${startDate ? ` starting ${startDate}` : ''}${endDate ? ` through ${endDate}` : ''}.`;
    }
  }
  if (task.open_at) {
    const date = String(task.open_at).slice(0, 10);
    if ((startDate && date < startDate) || (endDate && date > endDate)) return 'Task open date must fall within the project date range.';
  }
  return '';
}

const encodeBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
const decodeBase64Url = value => {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(normalized + '='.repeat((4 - normalized.length % 4) % 4)), char => char.charCodeAt(0));
};
const joinBytes = (...parts) => {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
};

async function hmacSha256(keyBytes, value) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, value));
}

async function sendWebPush(env, subscription, payload) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return false;
  const publicKey = decodeBase64Url(env.VAPID_PUBLIC_KEY);
  const privateD = decodeBase64Url(env.VAPID_PRIVATE_KEY);
  const clientKey = decodeBase64Url(subscription.p256dh), authSecret = decodeBase64Url(subscription.auth);
  if (publicKey.length !== 65 || privateD.length !== 32 || clientKey.length !== 65 || authSecret.length !== 16) return false;

  const endpoint = new URL(subscription.endpoint);
  const jwtHeader = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const jwtPayload = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ aud: endpoint.origin, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: env.VAPID_SUBJECT || 'mailto:admin@myplan.app' })));
  const unsignedJwt = `${jwtHeader}.${jwtPayload}`;
  const vapidKey = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', x: encodeBase64Url(publicKey.slice(1, 33)), y: encodeBase64Url(publicKey.slice(33, 65)), d: encodeBase64Url(privateD),
    ext: true, key_ops: ['sign']
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidKey, new TextEncoder().encode(unsignedJwt));
  const token = `${unsignedJwt}.${encodeBase64Url(signature)}`;

  // Web Push encrypts each message with a fresh ECDH key and the subscription's auth secret.
  const clientPublicKey = await crypto.subtle.importKey('raw', clientKey, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const serverKeyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const serverPublicKey = new Uint8Array(await crypto.subtle.exportKey('raw', serverKeyPair.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: clientPublicKey }, serverKeyPair.privateKey, 256));
  const authPrk = await hmacSha256(authSecret, sharedSecret);
  const info = joinBytes(new TextEncoder().encode('WebPush: info\0'), clientKey, serverPublicKey);
  const inputKeyMaterial = await hmacSha256(authPrk, joinBytes(info, Uint8Array.of(1)));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const contentPrk = await hmacSha256(salt, inputKeyMaterial);
  const contentKey = (await hmacSha256(contentPrk, joinBytes(new TextEncoder().encode('Content-Encoding: aes128gcm\0'), Uint8Array.of(1)))).slice(0, 16);
  const nonce = (await hmacSha256(contentPrk, joinBytes(new TextEncoder().encode('Content-Encoding: nonce\0'), Uint8Array.of(1)))).slice(0, 12);
  const aesKey = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  const plaintext = joinBytes(new TextEncoder().encode(JSON.stringify(payload)), Uint8Array.of(2));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));
  const recordHeader = new Uint8Array(86);
  recordHeader.set(salt, 0);
  new DataView(recordHeader.buffer).setUint32(16, 4096, false);
  recordHeader[20] = serverPublicKey.length;
  recordHeader.set(serverPublicKey, 21);
  const response = await fetch(subscription.endpoint, {
    method: 'POST', headers: {
      Authorization: `vapid t=${token}, k=${env.VAPID_PUBLIC_KEY}`,
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400'
    }, body: joinBytes(recordHeader, ciphertext)
  });
  if ([404, 410].includes(response.status)) {
    const error = new Error('Push subscription expired'); error.status = response.status; throw error;
  }
  return response.status === 201 || response.ok;
}

async function notifyUserByPush(env, db, userId, payload) {
  const { results = [] } = await db.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20').bind(userId).all();
  const stale = [];
  let delivered = 0;
  await Promise.all(results.map(async subscription => {
    try {
      if (await sendWebPush(env, subscription, payload)) delivered += 1;
    } catch (error) {
      if ([404, 410].includes(error?.status)) stale.push(subscription.id);
    }
  }));
  if (stale.length) {
    const placeholders = stale.map(() => '?').join(',');
    await db.prepare(`DELETE FROM push_subscriptions WHERE id IN (${placeholders})`).bind(...stale).run();
  }
  return delivered;
}

function normalizeCalendarDays(value, fallback = [0, 6]) {
  if (!Array.isArray(value)) return fallback;
  return [...new Set(value.map(Number).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))];
}

function normalizeHolidayDates(value, fallback = []) {
  if (!Array.isArray(value)) return fallback;
  return [...new Set(value.filter(date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
}

function scheduleLocalParts(timestamp, timeZone) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(timestamp)).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second, millisecond: new Date(timestamp).getUTCMilliseconds() };
}

function scheduleDateKey(parts) {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function addScheduleCalendarDays(parts, amount) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + amount));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function scheduleLocalTimeToEpoch(parts, timeZone) {
  const wallTime = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, parts.millisecond || 0);
  const offsets = new Set();
  for (const hours of [-36, -12, 0, 12, 36]) {
    const sample = wallTime + hours * 3600000;
    const shown = scheduleLocalParts(sample, timeZone);
    offsets.add(Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second) - Math.floor(sample / 1000) * 1000);
  }
  const candidates = [...offsets].map(offset => wallTime - offset);
  const exact = candidates.filter(candidate => {
    const shown = scheduleLocalParts(candidate, timeZone);
    return shown.year === parts.year && shown.month === parts.month && shown.day === parts.day
      && shown.hour === parts.hour && shown.minute === parts.minute && shown.second === parts.second;
  });
  if (exact.length) return Math.min(...exact);

  // A local time inside the spring DST gap does not exist; use the closest later wall time.
  const mapped = candidates.map(candidate => {
    const shown = scheduleLocalParts(candidate, timeZone);
    return { candidate, wall: Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second) };
  });
  const later = mapped.filter(item => item.wall >= wallTime).sort((a, b) => a.wall - b.wall || a.candidate - b.candidate)[0];
  if (later) return later.candidate;
  return mapped.sort((a, b) => b.wall - a.wall || a.candidate - b.candidate)[0]?.candidate ?? wallTime;
}

function normalizeStatusOptions(value) {
  const groups = ['todo', 'in_progress', 'done'];
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || groups.some(group => !Array.isArray(value[group]) || value[group].length > 20
      || value[group].some(label => typeof label !== 'string' || !label.trim() || label.trim().length > 60))
    || Object.keys(value).some(group => !groups.includes(group))) return null;
  const defaultLabels = { todo: 'To do', in_progress: 'Doing', done: 'Finished' };
  return Object.fromEntries(groups.map(group => {
    const labels = [...new Map(value[group].map(label => [label.trim().toLocaleLowerCase(), sanitizeString(label, 60)])).values()];
    return [group, labels.length ? labels : [defaultLabels[group]]];
  }));
}

function normalizeTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}

function normalizeLocalDateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return value;
}

function normalizeRepeatRule(body) {
  const frequency = typeof body.repeat_frequency === 'string' ? body.repeat_frequency : '';
  if (!frequency) return { valid: true, frequency: '', interval: 1, until: null };
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(frequency)) {
    return { valid: false, error: 'Choose a valid repeat frequency.' };
  }
  const interval = Number(body.repeat_interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 999) {
    return { valid: false, error: 'Repeat interval must be a whole number from 1 to 999.' };
  }
  const dateIsValid = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const anchor = body.start_date || body.due_date;
  const until = body.repeat_until;
  if (!dateIsValid(anchor)) return { valid: false, error: 'A valid start date or due date is required for repeating tasks.' };
  if (!dateIsValid(until) || until < anchor) return { valid: false, error: 'Choose a valid repeat end date on or after the task start date.' };
  return { valid: true, frequency, interval, until };
}

function emailEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function normalizedAppUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : '';
  } catch {
    return '';
  }
}

function zonedDateTime(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`
  };
}

function calendarDayDifference(fromDate, toDate) {
  return Math.round((new Date(`${toDate}T00:00:00Z`).getTime() - new Date(`${fromDate}T00:00:00Z`).getTime()) / 86400000);
}

function emailDate(dateValue, options = { weekday: 'short', month: 'short', day: 'numeric' }) {
  if (!dateValue) return '';
  return new Date(`${dateValue}T00:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}

async function collectDailyDigest(db, user, preferences, localDate) {
  const userId = user.id || user.user_id;
  const defaultLookaheadDays = Number.isInteger(Number(preferences.lookahead_days))
    ? Math.min(30, Math.max(0, Number(preferences.lookahead_days))) : 7;
  const { results } = await db.prepare(`
    SELECT t.*, p.id AS calendar_project_id, p.name AS project_name,
      p.holidays_json, p.non_working_days_json, f.name AS folder_name,
      COALESCE(dpe.include_project, 1) AS digest_include_project,
      dpe.include_overdue AS project_include_overdue,
      dpe.lookahead_days AS project_lookahead_days,
      dpe.include_undated_open AS project_include_undated_open,
      dpe.weekend_delivery AS project_weekend_delivery,
      dpe.holiday_delivery AS project_holiday_delivery
    FROM projects p
    LEFT JOIN user_project_email_preferences dpe
      ON dpe.project_id = p.id AND dpe.user_id = ?
    LEFT JOIN tasks t ON t.project_id = p.id AND COALESCE(dpe.include_project, 1) = 1 AND (
      (
        t.repeat_frequency IS NOT NULL AND t.repeat_frequency != ''
        AND COALESCE(NULLIF(t.start_date, ''), NULLIF(t.due_date, '')) <= date(?, '+' || COALESCE(dpe.lookahead_days, ?) || ' days')
        AND (t.repeat_until IS NULL OR t.repeat_until >= ?)
      )
      OR (
        t.status != 'done'
        AND (
          (COALESCE(NULLIF(t.due_date, ''), NULLIF(t.start_date, '')) IS NOT NULL
            AND COALESCE(NULLIF(t.due_date, ''), NULLIF(t.start_date, '')) <= date(?, '+' || COALESCE(dpe.lookahead_days, ?) || ' days')
            AND (COALESCE(dpe.include_overdue, ?) = 1 OR COALESCE(NULLIF(t.due_date, ''), NULLIF(t.start_date, '')) >= ?))
          OR (COALESCE(dpe.include_undated_open, ?) = 1 AND NULLIF(t.due_date, '') IS NULL AND NULLIF(t.start_date, '') IS NULL)
        )
      )
    )
    LEFT JOIN folders f ON f.id = t.folder_id
    WHERE EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.project_id = p.id AND pm.user_id = ? AND pm.access_level != 'none'
    )
  `).bind(userId, localDate, defaultLookaheadDays, localDate,
    localDate, defaultLookaheadDays, preferences.include_overdue ? 1 : 0, localDate,
    preferences.include_undated_open ? 1 : 0,
    userId).all();

  const groups = { overdue: [], dueToday: [], upcoming: [], undated: [], lookaheadDays: defaultLookaheadDays, suppressEmpty: false };
  const projectInfo = new Map();
  for (const task of results || []) {
    const projectId = task.calendar_project_id;
    if (Number(task.digest_include_project) === 0) {
      groups.suppressEmpty = true;
      continue;
    }
    const projectLookaheadDays = task.project_lookahead_days === null || task.project_lookahead_days === undefined
      ? defaultLookaheadDays
      : Math.min(30, Math.max(0, Number(task.project_lookahead_days) || 0));
    const includeOverdue = task.project_include_overdue === null || task.project_include_overdue === undefined
      ? Boolean(preferences.include_overdue) : Number(task.project_include_overdue) === 1;
    const includeUndatedOpen = task.project_include_undated_open === null || task.project_include_undated_open === undefined
      ? Boolean(preferences.include_undated_open) : Number(task.project_include_undated_open) === 1;
    let holidays = [];
    try { holidays = JSON.parse(task.holidays_json || '[]'); } catch { }
    holidays = normalizeHolidayDates(holidays, []);
    let nonWorkingDays;
    try { nonWorkingDays = JSON.parse(task.non_working_days_json || '[0,6]'); } catch { nonWorkingDays = [0, 6]; }
    nonWorkingDays = normalizeCalendarDays(nonWorkingDays, [0, 6]);
    const weekday = new Date(`${localDate}T00:00:00.000Z`).getUTCDay();
    const projectIsWeekend = nonWorkingDays.includes(weekday);
    const projectIsHoliday = holidays.includes(localDate);
    if (!projectInfo.has(projectId)) {
      projectInfo.set(projectId, {
        isWeekend: projectIsWeekend,
        isHoliday: projectIsHoliday,
        lookaheadDays: projectLookaheadDays,
        includeOverdue,
        weekendDelivery: task.project_weekend_delivery || preferences.weekend_delivery || 'always',
        holidayDelivery: task.project_holiday_delivery || preferences.holiday_delivery || 'always',
        dueTodayCount: 0,
        nonWorkingDayCount: 0,
        items: []
      });
      groups.lookaheadDays = Math.max(groups.lookaheadDays, projectLookaheadDays);
    }
    if (!task.id) continue;

    const isRepeating = Boolean(task.repeat_frequency);
    if (task.status === 'done' && !isRepeating) continue;
    if (isRepeating && task.repeat_until && task.repeat_until < localDate) continue;

    let occurrenceFromDate = localDate;
    if (isRepeating && task.start_date && task.due_date) {
      const dueOffset = calendarDayDifference(task.start_date, task.due_date);
      if (dueOffset < 0) {
        const nextDueCandidate = new Date(`${localDate}T00:00:00.000Z`);
        nextDueCandidate.setUTCDate(nextDueCandidate.getUTCDate() - dueOffset);
        occurrenceFromDate = nextDueCandidate.toISOString().slice(0, 10);
      }
    }
    const occurrence = isRepeating ? getNextTaskOccurrence(task, occurrenceFromDate, holidays, nonWorkingDays) : task;
    if (!occurrence) continue;
    const dueDate = occurrence.due_date || occurrence.start_date;
    const taskInfo = projectInfo.get(projectId);
    if (!dueDate) {
      if (!isRepeating && includeUndatedOpen && task.status !== 'done') {
        const item = {
          title: task.title,
          project: task.project_name,
          projectId,
          folder: task.folder_name || '',
          dueDate: '',
          dueTime: '',
          priority: task.priority || 'medium',
          status: task.status_label || task.status || 'todo',
          repeating: false
        };
        groups.undated.push(item);
        taskInfo.items.push(item);
      }
      continue;
    }
    const daysAhead = calendarDayDifference(localDate, dueDate);
    if (isRepeating && dueDate < localDate) continue;
    const item = {
      title: task.title,
      project: task.project_name,
      projectId,
      folder: task.folder_name || '',
      dueDate,
      dueTime: occurrence.due_date ? (occurrence.due_time || '') : (occurrence.start_time || ''),
      priority: task.priority || 'medium',
      status: isRepeating ? 'Repeating' : (task.status_label || task.status || 'todo'),
      repeating: isRepeating
    };

    const dueOnProjectNonWorkingDay = isProjectNonWorkingDate(dueDate, nonWorkingDays, holidays);
    if (daysAhead === 0) taskInfo.dueTodayCount += 1;
    if (daysAhead < 0 && includeOverdue) groups.overdue.push(item);
    else if (daysAhead === 0) groups.dueToday.push(item);
    else if (daysAhead > 0 && daysAhead <= taskInfo.lookaheadDays) groups.upcoming.push(item);
    if (daysAhead < 0 ? includeOverdue : daysAhead <= taskInfo.lookaheadDays) {
      taskInfo.items.push(item);
      if (dueOnProjectNonWorkingDay) taskInfo.nonWorkingDayCount += 1;
    }
  }

  const projectModes = project => {
    const modes = [];
    if (project.isWeekend) modes.push(project.weekendDelivery);
    if (project.isHoliday) modes.push(project.holidayDelivery);
    return modes;
  };
  const excludedProjects = new Set();
  for (const [projectId, info] of projectInfo) {
    const modes = projectModes(info);
    if (modes.some(mode => mode !== 'always')) groups.suppressEmpty = true;
    if (!shouldDeliverProjectDigest(info, modes)) {
      excludedProjects.add(projectId);
    }
  }
  if (excludedProjects.size) {
    for (const key of ['overdue', 'dueToday', 'upcoming', 'undated']) {
      groups[key] = groups[key].filter(item => !excludedProjects.has(item.projectId));
    }
  }
  for (const key of ['overdue', 'dueToday', 'upcoming', 'undated']) {
    for (const item of groups[key]) delete item.projectId;
    groups[key].sort((a, b) => a.dueDate.localeCompare(b.dueDate)
      || (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99') || a.title.localeCompare(b.title));
  }
  return groups;
}

export function shouldDeliverProjectDigest(project, modes) {
  return !modes.includes('never')
    && !(modes.includes('due_today') && project.dueTodayCount === 0)
    && !(modes.includes('if_content') && project.nonWorkingDayCount === 0);
}

export function isProjectNonWorkingDate(dateValue, nonWorkingDays, holidays) {
  if (typeof dateValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) return false;
  const weekday = new Date(`${dateValue}T00:00:00.000Z`).getUTCDay();
  return nonWorkingDays.includes(weekday) || holidays.includes(dateValue);
}

function buildDailyDigestEmail(user, localDate, groups, appUrl = '') {
  const counts = {
    overdue: groups.overdue.length,
    dueToday: groups.dueToday.length,
    upcoming: groups.upcoming.length,
    undated: groups.undated.length
  };
  const total = counts.overdue + counts.dueToday + counts.upcoming;
  const dateLabel = emailDate(localDate, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const sections = [
    ['overdue', 'Overdue', '#b42318'],
    ['dueToday', 'Due today', '#b54708'],
    ['upcoming', `Coming up · next ${groups.lookaheadDays} day${groups.lookaheadDays === 1 ? '' : 's'}`, '#176b87'],
    ['undated', 'Open · no date set', '#6941c6']
  ].filter(([key]) => groups[key].length);

  const sectionHtml = sections.map(([key, heading, accent]) => `
    <tr><td style="padding:24px 28px 8px;"><h2 style="margin:0;color:${accent};font-size:16px;line-height:22px;">${heading} <span style="font-size:12px;font-weight:500;color:#667085;">${groups[key].length}</span></h2></td></tr>
    ${groups[key].map(task => `
      <tr><td style="padding:8px 28px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e4e7ec;border-radius:10px;background:#fff;">
          <tr><td style="padding:14px 16px;border-left:4px solid ${accent};">
            <div style="font-size:15px;font-weight:650;line-height:21px;color:#182230;">${emailEscape(task.title)}</div>
            <div style="padding-top:5px;font-size:12px;line-height:18px;color:#667085;">${emailEscape(task.project)}${task.folder ? ` · ${emailEscape(task.folder)}` : ''}</div>
            <div style="padding-top:10px;font-size:12px;line-height:18px;color:#344054;">${emailEscape(emailDate(task.dueDate, { month: 'short', day: 'numeric' }))}${task.dueTime ? ` · ${emailEscape(task.dueTime)}` : ''} <span style="padding-left:8px;text-transform:capitalize;color:#667085;">${emailEscape(task.priority)}</span>${task.repeating ? ' <span style="padding-left:8px;color:#176b87;">Repeating</span>' : ''}</div>
          </td></tr>
        </table>
      </td></tr>
    `).join('')}
  `).join('');
  const openLink = appUrl
    ? `<tr><td align="center" style="padding:26px 28px 10px;"><a href="${emailEscape(appUrl)}" style="display:inline-block;padding:11px 20px;border-radius:8px;background:#178c78;color:#fff;text-decoration:none;font-size:14px;font-weight:650;">Open MyPlan</a></td></tr>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f2f4f7;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#182230;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f4f7;padding:28px 12px;"><tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;border-collapse:separate;border-spacing:0;background:#fff;border:1px solid #e4e7ec;border-radius:16px;overflow:hidden;">
        <tr><td style="padding:24px 28px;background:#132a3a;color:#fff;"><div style="font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#a5f3e3;font-weight:700;">MYPLAN · DAILY DIGEST</div><h1 style="margin:11px 0 0;font-size:24px;line-height:31px;color:#fff;">Your day, at a glance</h1><div style="padding-top:5px;font-size:14px;color:#d0d5dd;">${emailEscape(dateLabel)}</div></td></tr>
        <tr><td style="padding:20px 28px 4px;"><p style="margin:0;font-size:15px;line-height:22px;color:#344054;">Hi ${emailEscape(user.name || user.username)}, here’s what needs your attention.</p></td></tr>
        <tr><td style="padding:16px 28px 0;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
          <td style="padding:12px;background:#fff5f4;border-radius:9px;text-align:center;"><div style="font-size:20px;font-weight:700;color:#b42318;">${counts.overdue}</div><div style="font-size:11px;color:#667085;">OVERDUE</div></td><td width="8"></td>
          <td style="padding:12px;background:#fffaeb;border-radius:9px;text-align:center;"><div style="font-size:20px;font-weight:700;color:#b54708;">${counts.dueToday}</div><div style="font-size:11px;color:#667085;">DUE TODAY</div></td><td width="8"></td>
          <td style="padding:12px;background:#eff8ff;border-radius:9px;text-align:center;"><div style="font-size:20px;font-weight:700;color:#176b87;">${counts.upcoming}</div><div style="font-size:11px;color:#667085;">${groups.lookaheadDays === 0 ? 'TODAY ONLY' : `NEXT ${groups.lookaheadDays} DAY${groups.lookaheadDays === 1 ? '' : 'S'}`}</div></td><td width="8"></td>
          <td style="padding:12px;background:#f4f3ff;border-radius:9px;text-align:center;"><div style="font-size:20px;font-weight:700;color:#6941c6;">${counts.undated}</div><div style="font-size:11px;color:#667085;">NO DATE</div></td>
        </tr></table></td></tr>
        ${sectionHtml || '<tr><td style="padding:30px 28px;text-align:center;color:#667085;font-size:14px;">You’re all caught up. No tasks match this digest.</td></tr>'}
        ${openLink}
        <tr><td style="padding:24px 28px 26px;text-align:center;color:#98a2b3;font-size:11px;line-height:17px;">You’re receiving this because daily digest emails are enabled for your MyPlan account.</td></tr>
      </table>
    </td></tr></table>
  </body></html>`;
  const textLines = [`MYPLAN DAILY DIGEST — ${dateLabel}`, `Hi ${user.name || user.username}, here’s what needs your attention.`,
    `Digest counts: ${counts.overdue} overdue; ${counts.dueToday} due today; ${counts.upcoming} coming up in the next ${groups.lookaheadDays} day${groups.lookaheadDays === 1 ? '' : 's'}; ${counts.undated} open with no date.`,
    `${total} dated task${total === 1 ? '' : 's'} in this digest.`, ''];
  const upcomingTextHeading = groups.lookaheadDays === 0
    ? 'COMING UP · TODAY ONLY'
    : `COMING UP · NEXT ${groups.lookaheadDays} DAY${groups.lookaheadDays === 1 ? '' : 'S'}`;
  for (const [key, heading] of [['overdue', 'OVERDUE'], ['dueToday', 'DUE TODAY'], ['upcoming', upcomingTextHeading], ['undated', 'OPEN · NO DATE SET']]) {
    if (!groups[key].length) continue;
    textLines.push(heading);
    for (const task of groups[key]) textLines.push(`• ${task.title} — ${task.project}${task.folder ? ` / ${task.folder}` : ''}${task.dueDate ? ` — ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''}` : ' — No date set'}${task.repeating ? ' — Repeating' : ''}`);
    textLines.push('');
  }
  if (appUrl) textLines.push(`Open MyPlan: ${appUrl}`);
  return { subject: `MyPlan daily digest · ${dateLabel}`, html, text: textLines.join('\n') };
}

function isEmailSenderConfigured(env) {
  return Boolean(env.GMAIL_ADDRESS && env.GMAIL_APP_PASSWORD);
}

async function sendDigestEmail(env, email, message, idempotencyKey, beforeSend) {
  const { sendGmailSmtp } = await import('./gmail-smtp.js');
  return sendGmailSmtp({
    address: env.GMAIL_ADDRESS,
    appPassword: env.GMAIL_APP_PASSWORD,
    recipient: email,
    message,
    idempotencyKey,
    beforeSend
  });
}

function localDateTimeEpoch(dateValue, timeValue, timeZone) {
  const dateMatch = String(dateValue || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = String(timeValue || '').match(/^(\d{2}):(\d{2})$/);
  if (!dateMatch || !timeMatch) return null;
  const targetLocalEpoch = Date.UTC(
    Number(dateMatch[1]), Number(dateMatch[2]) - 1, Number(dateMatch[3]),
    Number(timeMatch[1]), Number(timeMatch[2])
  );
  let candidateEpoch = targetLocalEpoch;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const local = zonedDateTime(new Date(candidateEpoch), timeZone);
    const [year, month, day] = local.date.split('-').map(Number);
    const [hour, minute] = local.time.split(':').map(Number);
    const observedLocalEpoch = Date.UTC(year, month - 1, day, hour, minute);
    const adjustment = targetLocalEpoch - observedLocalEpoch;
    if (adjustment === 0) return candidateEpoch;
    // A deadline in the DST spring gap moves forward to the first valid wall time.
    if (adjustment < 0) return candidateEpoch;
    candidateEpoch += adjustment;
  }
  return candidateEpoch;
}

function taskAlertDeadline(task, timeZone) {
  if (!task.due_date) return null;
  if (task.due_time) return localDateTimeEpoch(task.due_date, task.due_time, timeZone);
  const nextDate = new Date(`${task.due_date}T00:00:00.000Z`);
  if (Number.isNaN(nextDate.getTime())) return null;
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  return localDateTimeEpoch(nextDate.toISOString().slice(0, 10), '00:00', timeZone);
}

export function taskAlertIsEligible(task, alertType, occurrenceKey, now) {
  if (!task || task.status === 'done' || task.repeat_frequency || task.occurrence_key !== occurrenceKey) return false;
  if (alertType === 'due_soon' && Number(task.alert_due_soon) !== 1) return false;
  if (alertType === 'overdue' && Number(task.alert_overdue) !== 1) return false;
  let deadline;
  try { deadline = taskAlertDeadline(task, task.timezone || 'UTC'); } catch { return false; }
  if (!Number.isFinite(deadline)) return false;
  const remaining = deadline - now.getTime();
  if (alertType === 'due_soon') {
    const configuredMinutes = Number(task.alert_due_soon_minutes);
    const leadMinutes = [0, 5, 10, 15, 30, 60, 120, 1440].includes(configuredMinutes) ? configuredMinutes : 60;
    // Cron runs once a minute, so at-deadline alerts use a short grace window for scheduler jitter.
    return leadMinutes === 0
      ? remaining <= 0 && remaining >= -10 * 60 * 1000
      : remaining > 0 && remaining <= leadMinutes * 60 * 1000;
  }
  return remaining <= 0 && remaining >= -10 * 60 * 1000;
}

async function loadCurrentTaskAlerts(db, userId, taskIds) {
  if (!taskIds.length) return [];
  const placeholders = taskIds.map(() => '?').join(',');
  const { results } = await db.prepare(`
    SELECT t.id AS task_id, t.project_id, t.title, t.status, t.due_date, t.due_time,
      COALESCE(t.repeat_frequency, '') AS repeat_frequency,
      p.name AS project_name, f.name AS folder_name,
      t.due_date || 'T' || COALESCE(NULLIF(t.due_time, ''), 'date') AS occurrence_key,
      pref.email, pref.timezone, pref.alert_due_soon, pref.alert_due_soon_minutes, pref.alert_overdue,
      u.name, u.username, u.system_role
    FROM tasks t
    JOIN projects p ON p.id = t.project_id
    JOIN users u ON u.id = ?
    JOIN user_email_preferences pref ON pref.user_id = u.id
    LEFT JOIN folders f ON f.id = t.folder_id
    LEFT JOIN user_project_email_preferences project_pref
      ON project_pref.user_id = u.id AND project_pref.project_id = t.project_id
    WHERE t.id IN (${placeholders}) AND pref.email_enabled = 1
      AND pref.email IS NOT NULL AND pref.email != ''
      AND COALESCE(project_pref.include_project, 1) = 1
      AND t.status != 'done' AND COALESCE(t.repeat_frequency, '') = ''
      AND EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.project_id = p.id AND pm.user_id = u.id AND pm.access_level != 'none'
      )
  `).bind(userId, ...taskIds).all();
  return results || [];
}

function taskAlertLabel(alert) {
  if (alert.alertType === 'overdue') return 'Overdue';
  const minutes = Number(alert.alert_due_soon_minutes ?? 60);
  if (minutes === 0) return 'Due now';
  if (minutes === 1440) return 'Due within 1 day';
  if (minutes >= 60) return `Due within ${minutes / 60} hour${minutes === 60 ? '' : 's'}`;
  return `Due within ${minutes} minutes`;
}

function buildTaskAlertEmail(user, alerts, appUrl = '') {
  const dueSoon = alerts.filter(alert => alert.alertType === 'due_soon');
  const overdue = alerts.filter(alert => alert.alertType === 'overdue');
  const alertRows = alerts.map(alert => {
    const label = taskAlertLabel(alert);
    const accent = alert.alertType === 'overdue' ? '#b42318' : '#b54708';
    return `<tr><td style="padding:8px 24px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e4e7ec;border-radius:10px;background:#fff;"><tr><td style="padding:14px 16px;border-left:4px solid ${accent};"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:${accent};">${label}</div><div style="padding-top:5px;font-size:15px;font-weight:650;line-height:21px;color:#182230;">${emailEscape(alert.title)}</div><div style="padding-top:5px;font-size:12px;line-height:18px;color:#667085;">${emailEscape(alert.project)}${alert.folder ? ` · ${emailEscape(alert.folder)}` : ''}</div><div style="padding-top:8px;font-size:12px;color:#344054;">Due ${emailEscape(emailDate(alert.due_date, { month: 'short', day: 'numeric' }))}${alert.due_time ? ` at ${emailEscape(alert.due_time)}` : ''}</div></td></tr></table></td></tr>`;
  }).join('');
  const title = overdue.length && dueSoon.length ? 'Tasks need your attention'
    : overdue.length ? 'A task is overdue' : 'A task is due soon';
  const appLink = appUrl
    ? `<tr><td align="center" style="padding:22px 24px 8px;"><a href="${emailEscape(appUrl)}" style="display:inline-block;padding:11px 20px;border-radius:8px;background:#178c78;color:#fff;text-decoration:none;font-size:14px;font-weight:650;">Open MyPlan</a></td></tr>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f2f4f7;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#182230;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f4f7;padding:24px 12px;"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;border-collapse:separate;border-spacing:0;background:#fff;border:1px solid #e4e7ec;border-radius:16px;overflow:hidden;"><tr><td style="padding:22px 24px;background:#132a3a;color:#fff;"><div style="font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:#a5f3e3;font-weight:700;">MYPLAN · TASK ALERT</div><h1 style="margin:10px 0 0;font-size:23px;line-height:30px;color:#fff;">${title}</h1><div style="padding-top:5px;font-size:14px;color:#d0d5dd;">Hi ${emailEscape(user.name || user.username)}, here’s your task update.</div></td></tr>${alertRows}${appLink}<tr><td style="padding:20px 24px 22px;text-align:center;color:#98a2b3;font-size:11px;line-height:17px;">You can adjust task email alerts in your MyPlan email preferences.</td></tr></table></td></tr></table></body></html>`;
  const text = [title, `Hi ${user.name || user.username}, here is your task update.`, '', ...alerts.map(alert => `${taskAlertLabel(alert).toUpperCase()}: ${alert.title} - ${alert.project}${alert.folder ? ` / ${alert.folder}` : ''} - Due ${alert.due_date}${alert.due_time ? ` at ${alert.due_time}` : ''}`), '', ...(appUrl ? [`Open MyPlan: ${appUrl}`] : [])].join('\n');
  return { subject: `MyPlan task alert · ${alerts.length} task${alerts.length === 1 ? '' : 's'}`, html, text };
}

async function runTaskEmailAlertSchedule(env, now = new Date()) {
  if (!isEmailSenderConfigured(env)) return { users: 0, sent: 0, skipped: 0, failed: 0, configured: false };
  const hasEnabledAlertUser = await env.DB.prepare(`
    SELECT 1 FROM user_email_preferences
    WHERE email_enabled = 1 AND (alert_due_soon = 1 OR alert_overdue = 1)
      AND email IS NOT NULL AND email != ''
    LIMIT 1
  `).first();
  if (!hasEnabledAlertUser) return { users: 0, sent: 0, skipped: 0, failed: 0, configured: true };
  const dayBefore = new Date(now);
  dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
  const dayAfter = new Date(now);
  // Allow a 24-hour lead window plus timezone offsets when selecting candidate due dates.
  dayAfter.setUTCDate(dayAfter.getUTCDate() + 3);
  const { results } = await env.DB.prepare(`
    SELECT pref.user_id, pref.email, pref.timezone, pref.alert_due_soon, pref.alert_due_soon_minutes, pref.alert_overdue,
      pref.updated_at AS preference_updated_at, u.name, u.username, u.system_role,
      t.id AS task_id, t.project_id, t.title, t.status, t.due_date, t.due_time,
      COALESCE(t.repeat_frequency, '') AS repeat_frequency,
      p.name AS project_name, f.name AS folder_name,
      t.due_date || 'T' || COALESCE(NULLIF(t.due_time, ''), 'date') AS occurrence_key
    FROM tasks t
    JOIN projects p ON p.id = t.project_id
    JOIN user_email_preferences pref ON pref.email_enabled = 1
      AND (pref.alert_due_soon = 1 OR pref.alert_overdue = 1)
    JOIN users u ON u.id = pref.user_id
    LEFT JOIN folders f ON f.id = t.folder_id
    LEFT JOIN user_project_email_preferences project_pref
      ON project_pref.user_id = pref.user_id AND project_pref.project_id = t.project_id
    WHERE pref.email IS NOT NULL AND pref.email != ''
      AND COALESCE(project_pref.include_project, 1) = 1
      AND t.status != 'done' AND COALESCE(t.repeat_frequency, '') = ''
      AND t.due_date IS NOT NULL AND t.due_date != ''
      AND t.due_date BETWEEN ? AND ?
      AND EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.project_id = p.id AND pm.user_id = pref.user_id AND pm.access_level != 'none'
      )
      AND (
        (pref.alert_due_soon = 1 AND NOT EXISTS (
          SELECT 1 FROM email_task_alert_deliveries d
          WHERE d.user_id = pref.user_id AND d.task_id = t.id
            AND d.occurrence_key = t.due_date || 'T' || COALESCE(NULLIF(t.due_time, ''), 'date')
            AND d.alert_type = 'due_soon'
            AND (d.status IN ('sent', 'skipped') OR (d.status = 'sending' AND d.updated_at >= datetime('now', '-10 minutes')))
        )) OR
        (pref.alert_overdue = 1 AND NOT EXISTS (
          SELECT 1 FROM email_task_alert_deliveries d
          WHERE d.user_id = pref.user_id AND d.task_id = t.id
            AND d.occurrence_key = t.due_date || 'T' || COALESCE(NULLIF(t.due_time, ''), 'date')
            AND d.alert_type = 'overdue'
            AND (d.status IN ('sent', 'skipped') OR (d.status = 'sending' AND d.updated_at >= datetime('now', '-10 minutes')))
        ))
      )
    ORDER BY pref.updated_at ASC, t.due_date ASC, t.due_time ASC
    LIMIT 250
  `).bind(dayBefore.toISOString().slice(0, 10), dayAfter.toISOString().slice(0, 10)).all();

  const byUser = new Map();
  for (const task of results || []) {
    const timezone = task.timezone || 'UTC';
    let dueAt;
    try { dueAt = taskAlertDeadline(task, timezone); } catch { continue; }
    if (!Number.isFinite(dueAt)) continue;
    const minutesUntilDue = dueAt - now.getTime();
    const alerts = [];
    const configuredLead = Number(task.alert_due_soon_minutes);
    const leadMinutes = [0, 5, 10, 15, 30, 60, 120, 1440].includes(configuredLead) ? configuredLead : 60;
    const dueSoonWindow = leadMinutes === 0
      ? minutesUntilDue <= 0 && minutesUntilDue >= -10 * 60 * 1000
      : minutesUntilDue > 0 && minutesUntilDue <= leadMinutes * 60 * 1000;
    if (Number(task.alert_due_soon) === 1 && dueSoonWindow) {
      alerts.push('due_soon');
    }
    if (Number(task.alert_overdue) === 1 && minutesUntilDue <= 0 && minutesUntilDue >= -10 * 60 * 1000) {
      alerts.push('overdue');
    }
    if (!alerts.length) continue;
    let group = byUser.get(task.user_id);
    if (!group) {
      group = { user: task, tasks: [] };
      byUser.set(task.user_id, group);
    }
    for (const alertType of alerts) {
      group.tasks.push({ ...task, alertType, alert_due_soon_minutes: leadMinutes });
    }
  }

  const stats = { users: 0, sent: 0, skipped: 0, failed: 0, configured: true };
  for (const [userId, group] of byUser) {
    if (stats.users >= 10) break;
    stats.users += 1;
    const candidates = group.tasks.slice(0, 25);
    const claimStatements = candidates.map(alert => env.DB.prepare(`
      INSERT INTO email_task_alert_deliveries (
        user_id, task_id, occurrence_key, alert_type, status, attempts, updated_at
      ) VALUES (?, ?, ?, ?, 'sending', 1, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, task_id, occurrence_key, alert_type) DO UPDATE SET
        status = 'sending', attempts = email_task_alert_deliveries.attempts + 1,
        provider_error = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE (email_task_alert_deliveries.status = 'failed' AND email_task_alert_deliveries.updated_at < datetime('now', '-5 minutes'))
        OR email_task_alert_deliveries.status = 'pending'
        OR (email_task_alert_deliveries.status = 'sending' AND email_task_alert_deliveries.updated_at < datetime('now', '-10 minutes'))
      RETURNING task_id
    `).bind(userId, alert.task_id, alert.occurrence_key, alert.alertType));
    const claimResults = claimStatements.length ? await env.DB.batch(claimStatements) : [];
    const claimed = candidates.filter((alert, index) => claimResults[index]?.results?.length);
    if (!claimed.length) continue;

    const taskIds = [...new Set(claimed.map(alert => alert.task_id))];
    const currentTasks = await loadCurrentTaskAlerts(env.DB, userId, taskIds);
    const currentById = new Map(currentTasks.map(task => [task.task_id, task]));
    const sendable = [];
    const updates = [];
    for (const alert of claimed) {
      const task = currentById.get(alert.task_id);
      if (!taskAlertIsEligible(task, alert.alertType, alert.occurrence_key, now)) {
        updates.push(env.DB.prepare(`UPDATE email_task_alert_deliveries SET status = 'skipped', updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND task_id = ? AND occurrence_key = ? AND alert_type = ? AND status = 'sending'`)
          .bind(userId, alert.task_id, alert.occurrence_key, alert.alertType));
        stats.skipped += 1;
        continue;
      }
      sendable.push({ ...task, alertType: alert.alertType, occurrence_key: alert.occurrence_key });
    }
    if (updates.length) await env.DB.batch(updates);
    if (!sendable.length) continue;

    try {
      const message = buildTaskAlertEmail(sendable[0], sendable, normalizedAppUrl(env.APP_URL));
      const idempotencyKey = `myplan-task-alert/${userId}/${sendable.map(alert => `${alert.alertType}/${alert.task_id}/${alert.occurrence_key}`).sort().join('|')}`;
      let invalidOnFinalCheck = [];
      const beforeSend = async () => {
        const latestTasks = await loadCurrentTaskAlerts(env.DB, userId, taskIds);
        const latestById = new Map(latestTasks.map(task => [task.task_id, task]));
        const sendTime = new Date();
        invalidOnFinalCheck = sendable.filter(alert => !taskAlertIsEligible(
          latestById.get(alert.task_id), alert.alertType, alert.occurrence_key, sendTime
        ));
        return invalidOnFinalCheck.length === 0;
      };
      const messageId = await sendDigestEmail(env, currentTasks[0].email, message, idempotencyKey, beforeSend);
      if (!messageId) {
        const invalidKeys = new Set(invalidOnFinalCheck.map(alert => `${alert.task_id}/${alert.occurrence_key}/${alert.alertType}`));
        await env.DB.batch(sendable.map(alert => env.DB.prepare(`
          UPDATE email_task_alert_deliveries SET status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ? AND task_id = ? AND occurrence_key = ? AND alert_type = ? AND status = 'sending'
        `).bind(invalidKeys.has(`${alert.task_id}/${alert.occurrence_key}/${alert.alertType}`) ? 'skipped' : 'pending',
          userId, alert.task_id, alert.occurrence_key, alert.alertType)));
        stats.skipped += invalidOnFinalCheck.length;
        continue;
      }
      await env.DB.batch(sendable.map(alert => env.DB.prepare(`
        UPDATE email_task_alert_deliveries SET status = 'sent', provider_message_id = ?, provider_error = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND task_id = ? AND occurrence_key = ? AND alert_type = ? AND status = 'sending'
      `).bind(messageId, userId, alert.task_id, alert.occurrence_key, alert.alertType)));
      stats.sent += 1;
    } catch (error) {
      const providerError = sanitizeString(error?.message || 'Email delivery failed.', 500);
      await env.DB.batch(sendable.map(alert => env.DB.prepare(`
        UPDATE email_task_alert_deliveries SET status = 'failed', provider_error = ?, updated_at = CURRENT_TIMESTAMP
        WHERE user_id = ? AND task_id = ? AND occurrence_key = ? AND alert_type = ? AND status = 'sending'
      `).bind(providerError, userId, alert.task_id, alert.occurrence_key, alert.alertType)));
      stats.failed += 1;
      console.error(`Task alert delivery failed for account ${userId}: ${providerError}`);
    }
  }
  return stats;
}

async function runDailyDigestSchedule(env, now = new Date()) {
  if (!isEmailSenderConfigured(env)) {
    console.warn('Daily digests are enabled but GMAIL_ADDRESS or GMAIL_APP_PASSWORD is not configured.');
    return { processed: 0, sent: 0, empty: 0, failed: 0, configured: false };
  }

  const { results: preferences } = await env.DB.prepare(`
    SELECT p.*, u.name, u.username, u.system_role
    FROM user_email_preferences p
    JOIN users u ON u.id = p.user_id
    WHERE p.email_enabled = 1 AND p.daily_digest_enabled = 1
      AND p.email IS NOT NULL AND p.email != ''
    ORDER BY p.updated_at ASC
  `).all();

  const stats = { processed: 0, sent: 0, skipped: 0, failed: 0, configured: true };
  for (const preference of preferences || []) {
    if (stats.processed >= 10) break; // Allow headroom under the Workers Free subrequest limit.
    let localNow;
    try { localNow = zonedDateTime(now, preference.timezone || 'UTC'); }
    catch { continue; }
    if (localNow.time < preference.daily_digest_time) continue;

    const claim = await env.DB.prepare(`
      INSERT INTO email_digest_deliveries (user_id, local_date, status, attempts, updated_at)
      VALUES (?, ?, 'sending', 1, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id, local_date) DO UPDATE SET
        status = 'sending', attempts = email_digest_deliveries.attempts + 1,
        provider_error = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE (email_digest_deliveries.status = 'failed' AND email_digest_deliveries.updated_at < datetime('now', '-5 minutes'))
        OR (email_digest_deliveries.status = 'sending' AND email_digest_deliveries.updated_at < datetime('now', '-10 minutes'))
      RETURNING user_id
    `).bind(preference.user_id, localNow.date).first();
    if (!claim) continue;
    stats.processed += 1;

    try {
      const groups = await collectDailyDigest(env.DB, preference, preference, localNow.date);
      const digestItemCount = groups.overdue.length + groups.dueToday.length
        + groups.upcoming.length + groups.undated.length;
      if (groups.suppressEmpty && digestItemCount === 0) {
        await env.DB.prepare(`UPDATE email_digest_deliveries SET status = 'skipped', provider_error = 'No digest content for this project day', updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND local_date = ?`)
          .bind(preference.user_id, localNow.date).run();
        stats.skipped += 1;
        continue;
      }
      const message = buildDailyDigestEmail(preference, localNow.date, groups, normalizedAppUrl(env.APP_URL));
      const messageId = await sendDigestEmail(env, preference.email, message, `myplan-daily-digest/${preference.user_id}/${localNow.date}`);
      await env.DB.prepare(`UPDATE email_digest_deliveries SET status = 'sent', provider_message_id = ?, provider_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND local_date = ?`)
        .bind(messageId, preference.user_id, localNow.date).run();
      stats.sent += 1;
    } catch (error) {
      const providerError = sanitizeString(error?.message || 'Email delivery failed.', 500);
      await env.DB.prepare(`UPDATE email_digest_deliveries SET status = 'failed', provider_error = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND local_date = ?`)
        .bind(providerError, preference.user_id, localNow.date).run();
      stats.failed += 1;
      console.error(`Daily digest delivery failed for account ${preference.user_id}: ${providerError}`);
    }
  }
  return stats;
}

async function rateLimitKey(value, pepper) {
  const bytes = new TextEncoder().encode(`${pepper}:${value}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function recordLoginAttempt(db, key, limit, windowMs = 60000) {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const row = await db.prepare(`
    INSERT INTO auth_rate_limits (id, window_start_ms, attempt_count)
    VALUES (?, ?, 1)
    ON CONFLICT(id) DO UPDATE SET
      attempt_count = CASE
        WHEN auth_rate_limits.window_start_ms = excluded.window_start_ms THEN auth_rate_limits.attempt_count + 1
        ELSE 1
      END,
      window_start_ms = excluded.window_start_ms
    RETURNING attempt_count
  `).bind(key, windowStart).first();

  // Opportunistic cleanup keeps the persistent limiter table bounded.
  if (Math.random() < 0.01) {
    await db.prepare('DELETE FROM auth_rate_limits WHERE window_start_ms < ?').bind(now - windowMs * 2).run();
  }
  return Number(row?.attempt_count || 0) > limit;
}

// Table schema initialization & migration
const initializedDatabases = new WeakMap();
async function initTables(db) {
  if (initializedDatabases.has(db)) return;
  // D1 bindings can serve many requests in one isolate; share initialization work there.
  if (initializedDatabases.has(db)) return initializedDatabases.get(db);
  const initialization = initializeTables(db);
  initializedDatabases.set(db, initialization);
  try {
    await initialization;
  } catch (error) {
    initializedDatabases.delete(db);
    throw error;
  }
}

async function initializeTables(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      color TEXT DEFAULT '#38d8aa',
      default_view TEXT DEFAULT 'board',
      non_working_days_json TEXT NOT NULL DEFAULT '[0,6]',
      holidays_json TEXT NOT NULL DEFAULT '[]',
      status_options_json TEXT NOT NULL DEFAULT '{"todo":["To do"],"in_progress":["Doing"],"done":["Finished"]}',
      graded INTEGER NOT NULL DEFAULT 0,
      billing_enabled INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL DEFAULT '',
      passwordless INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL,
      system_role TEXT NOT NULL DEFAULT 'user',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_email_preferences (
      user_id TEXT PRIMARY KEY,
      email TEXT DEFAULT NULL,
      email_enabled INTEGER NOT NULL DEFAULT 0,
      daily_digest_enabled INTEGER NOT NULL DEFAULT 0,
      alert_due_soon INTEGER NOT NULL DEFAULT 0,
      alert_overdue INTEGER NOT NULL DEFAULT 0,
      daily_digest_time TEXT NOT NULL DEFAULT '08:00',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      include_overdue INTEGER NOT NULL DEFAULT 1,
      include_due_today INTEGER NOT NULL DEFAULT 1,
      include_upcoming INTEGER NOT NULL DEFAULT 1,
      lookahead_days INTEGER NOT NULL DEFAULT 7,
      include_undated_open INTEGER NOT NULL DEFAULT 0,
      weekend_delivery TEXT NOT NULL DEFAULT 'always',
      holiday_delivery TEXT NOT NULL DEFAULT 'always',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS email_digest_deliveries (
      user_id TEXT NOT NULL,
      local_date TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      provider_message_id TEXT DEFAULT NULL,
      provider_error TEXT DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, local_date),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS email_task_alert_deliveries (
      user_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      occurrence_key TEXT NOT NULL,
      alert_type TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      provider_message_id TEXT DEFAULT NULL,
      provider_error TEXT DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, task_id, occurrence_key, alert_type),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_user_email_preferences_enabled ON user_email_preferences(email_enabled, daily_digest_time)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_email_task_alert_deliveries_updated ON email_task_alert_deliveries(status, updated_at)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_project_email_preferences (
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      include_project INTEGER NOT NULL DEFAULT 1,
      include_overdue INTEGER DEFAULT NULL,
      lookahead_days INTEGER DEFAULT NULL,
      include_undated_open INTEGER DEFAULT NULL,
      weekend_delivery TEXT DEFAULT NULL,
      holiday_delivery TEXT DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, project_id),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_user_project_email_preferences_project ON user_project_email_preferences(project_id, user_id)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS project_members (
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      access_level TEXT NOT NULL DEFAULT 'none',
      PRIMARY KEY(project_id, user_id),
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      auth_method TEXT NOT NULL DEFAULT 'password',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS user_passkeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports_json TEXT NOT NULL DEFAULT '[]',
      device_type TEXT NOT NULL DEFAULT 'singleDevice',
      backed_up INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL DEFAULT 'Passkey',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_user_passkeys_user ON user_passkeys(user_id)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS webauthn_challenges (
      id TEXT PRIMARY KEY,
      user_id TEXT DEFAULT NULL,
      challenge TEXT NOT NULL,
      flow TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expiry ON webauthn_challenges(expires_at)'),
    db.prepare(`CREATE TABLE IF NOT EXISTS auth_rate_limits (
      id TEXT PRIMARY KEY,
      window_start_ms INTEGER NOT NULL,
      attempt_count INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS canvas_oauth_states (
      state_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      canvas_url TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS canvas_connections (
      user_id TEXT PRIMARY KEY,
      canvas_url TEXT NOT NULL,
      access_token_encrypted TEXT NOT NULL,
      refresh_token_encrypted TEXT,
      expires_at TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      parent_id TEXT DEFAULT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      color TEXT DEFAULT '',
      weight_percent REAL DEFAULT 0,
      sort_order INTEGER DEFAULT NULL,
      bonus_cap_enabled INTEGER NOT NULL DEFAULT 0,
      drop_lowest_count INTEGER NOT NULL DEFAULT 0,
      drop_highest_count INTEGER NOT NULL DEFAULT 0,
      grade_enabled INTEGER NOT NULL DEFAULT 0,
      target_grade REAL DEFAULT 100,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS custom_fields (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      field_type TEXT NOT NULL,
      options_json TEXT DEFAULT '[]',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      folder_id TEXT DEFAULT '',
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo',
      status_label TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'medium',
      start_date TEXT,
      due_date TEXT,
      start_time TEXT,
      due_time TEXT,
      open_at TEXT,
      progress INTEGER DEFAULT 0,
      color TEXT DEFAULT '',
      earned_points REAL DEFAULT NULL,
      max_points REAL DEFAULT NULL,
      grade REAL DEFAULT NULL,
      weight_override REAL DEFAULT NULL,
      extra_credit INTEGER NOT NULL DEFAULT 0,
      never_drop INTEGER NOT NULL DEFAULT 0,
      repeat_frequency TEXT NOT NULL DEFAULT '',
      repeat_interval INTEGER NOT NULL DEFAULT 1,
      repeat_until TEXT DEFAULT NULL,
      sort_order INTEGER DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_edited_by TEXT DEFAULT NULL,
      FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS task_dependencies (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      depends_on_task_id TEXT NOT NULL,
      type TEXT DEFAULT 'finish_to_start',
      FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY(depends_on_task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      UNIQUE(task_id, depends_on_task_id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS task_custom_values (
      task_id TEXT NOT NULL,
      custom_field_id TEXT NOT NULL,
      value TEXT,
      PRIMARY KEY(task_id, custom_field_id),
      FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY(custom_field_id) REFERENCES custom_fields(id) ON DELETE CASCADE
    )`)
  ]);

  try {
    await db.prepare("ALTER TABLE tasks ADD COLUMN folder_id TEXT DEFAULT ''").run();
  } catch (e) { }
  try {
    await db.prepare("ALTER TABLE users ADD COLUMN system_role TEXT NOT NULL DEFAULT 'user'").run();
  } catch (e) { }
  try { await db.prepare('ALTER TABLE users ADD COLUMN passwordless INTEGER NOT NULL DEFAULT 0').run(); } catch (e) { }
  try { await db.prepare("ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password'").run(); } catch (e) { }
  try {
    await db.prepare("ALTER TABLE tasks ADD COLUMN grade REAL DEFAULT NULL").run();
  } catch (e) { }
  try {
    await db.prepare("ALTER TABLE tasks ADD COLUMN sort_order INTEGER DEFAULT NULL").run();
  } catch (e) { }
  for (const [table, column, definition] of [
    ['projects', 'non_working_days_json', "TEXT NOT NULL DEFAULT '[0,6]'"],
    ['projects', 'holidays_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['projects', 'status_options_json', `TEXT NOT NULL DEFAULT '{"todo":["To do"],"in_progress":["Doing"],"done":["Finished"]}'`],
    ['projects', 'graded', 'INTEGER NOT NULL DEFAULT 0'],
    ['projects', 'billing_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['projects', 'start_date', 'TEXT DEFAULT NULL'],
    ['projects', 'end_date', 'TEXT DEFAULT NULL'],
    ['folders', 'drop_lowest_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['folders', 'drop_highest_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['folders', 'grade_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['folders', 'sort_order', 'INTEGER DEFAULT NULL'],
    ['folders', 'bonus_cap_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['tasks', 'extra_credit', 'INTEGER NOT NULL DEFAULT 0'],
    ['tasks', 'never_drop', 'INTEGER NOT NULL DEFAULT 0'],
    ['tasks', 'repeat_frequency', "TEXT NOT NULL DEFAULT ''"],
    ['tasks', 'repeat_interval', 'INTEGER NOT NULL DEFAULT 1'],
    ['tasks', 'repeat_until', 'TEXT DEFAULT NULL'],
    ['tasks', 'last_edited_by', 'TEXT DEFAULT NULL'],
    ['tasks', 'start_time', 'TEXT'],
    ['tasks', 'due_time', 'TEXT'],
    ['tasks', 'open_at', 'TEXT'],
    ['tasks', 'status_label', "TEXT NOT NULL DEFAULT ''"],
    ['tasks', 'planned_minutes', 'INTEGER DEFAULT NULL'],
    ['tasks', 'word_count_target', 'INTEGER DEFAULT NULL'],
    ['user_email_preferences', 'lookahead_days', 'INTEGER NOT NULL DEFAULT 7'],
    ['user_email_preferences', 'daily_digest_enabled', 'INTEGER NOT NULL DEFAULT 0'],
    ['user_email_preferences', 'alert_due_soon', 'INTEGER NOT NULL DEFAULT 0'],
    ['user_email_preferences', 'alert_due_soon_minutes', 'INTEGER NOT NULL DEFAULT 60'],
    ['user_email_preferences', 'alert_overdue', 'INTEGER NOT NULL DEFAULT 0'],
    ['user_email_preferences', 'include_undated_open', 'INTEGER NOT NULL DEFAULT 0'],
    ['user_email_preferences', 'weekend_delivery', "TEXT NOT NULL DEFAULT 'always'"],
    ['user_email_preferences', 'holiday_delivery', "TEXT NOT NULL DEFAULT 'always'"],
    ['project_members', 'default_view', 'TEXT DEFAULT NULL'],
  ]) {
    try { await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run(); } catch (e) { }
  }
  await db.batch([
    db.prepare('CREATE INDEX IF NOT EXISTS idx_tasks_due_alert_lookup ON tasks(due_date, status, project_id, due_time)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_tasks_project_order ON tasks(project_id, sort_order, start_date, created_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_tasks_project_updated ON tasks(project_id, updated_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_folders_project_parent_order ON folders(project_id, parent_id, sort_order, created_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_custom_fields_project_created ON custom_fields(project_id, created_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_project_members_user_project ON project_members(user_id, project_id, access_level)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_task_dependencies_depends_on ON task_dependencies(depends_on_task_id, task_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_task_custom_values_field_task ON task_custom_values(custom_field_id, task_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_time_entries_project_started ON time_entries(project_id, started_at DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_time_entries_project_user_ended ON time_entries(project_id, user_id, ended_at)'),
    // Keep username lookup and uniqueness consistent even when account names differ only by case.
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE)')
  ]);
}

// STRICT AUTHENTICATION: Returns user object or null
const bootstrapReadyDatabases = new WeakSet();
async function ensureBootstrapUser(db, env) {
  if (bootstrapReadyDatabases.has(db)) return false;
  const bootstrapCompleted = await db.prepare("SELECT value FROM app_settings WHERE key = 'bootstrap_completed'").first();
  if (bootstrapCompleted) {
    bootstrapReadyDatabases.add(db);
    return false;
  }

  const username = typeof env.BOOTSTRAP_USERNAME === 'string' ? env.BOOTSTRAP_USERNAME.trim().slice(0, 80) : '';
  const password = typeof env.BOOTSTRAP_PASSWORD === 'string' ? env.BOOTSTRAP_PASSWORD : '';
  const name = typeof env.BOOTSTRAP_NAME === 'string' && env.BOOTSTRAP_NAME.trim()
    ? env.BOOTSTRAP_NAME.trim().slice(0, 100)
    : username;
  if (!username || !password || password.length > 1024 || typeof env.APP_PEPPER !== 'string' || env.APP_PEPPER.length < 32) return false;
  const existing = await db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();

  const salt = generateSalt();
  const passwordHash = await hashPassword(password, salt, env.APP_PEPPER);
  const id = existing?.id || `usr-${generateSalt().slice(0, 12)}`;
  const userWrite = existing
    ? db.prepare("UPDATE users SET password_hash = ?, salt = ?, name = ?, system_role = 'admin' WHERE id = ?").bind(passwordHash, salt, name, id)
    : db.prepare("INSERT INTO users (id, username, password_hash, salt, name, system_role) VALUES (?, ?, ?, ?, ?, 'admin')").bind(id, username, passwordHash, salt, name);
  await db.batch([userWrite, db.prepare("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('bootstrap_completed', '1')")]);
  bootstrapReadyDatabases.add(db);
  return true;
}

function readSessionCookie(c) {
  const cookieHeader = c.req.header('Cookie') || '';
  const cookie = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith('myplan_session='));
  return cookie ? cookie.slice('myplan_session='.length) : '';
}

function writeSessionCookie(c, token, maxAge) {
  const secure = new URL(c.req.url).protocol === 'https:' ? '; Secure' : '';
  c.header('Set-Cookie', `myplan_session=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${maxAge}${secure}`);
}

async function getAuthenticatedUser(c) {
  const db = c.env.DB;
  await initTables(db);
  await ensureBootstrapUser(db, c.env);
  const token = readSessionCookie(c);

  if (!token) {
    return null;
  }

  if (token.startsWith('st_')) return null;

  const session = await db.prepare(`
    SELECT s.id as session_id, s.expires_at, s.auth_method, u.id as user_id, u.username, u.name, u.system_role
    FROM sessions s
    JOIN users u ON s.user_id = u.id
    WHERE s.id = ?
  `).bind(token).first();

  if (!session) {
    return null;
  }

  if (new Date(session.expires_at) < new Date()) {
    await db.prepare('DELETE FROM sessions WHERE id = ?').bind(token).run();
    return null;
  }

  return {
    id: session.user_id,
    userId: session.user_id,
    username: session.username,
    name: session.name,
    systemRole: session.system_role || 'user',
    authMethod: session.auth_method || 'password'
  };
}

// PROJECT-DEPENDENT PERMISSION CHECKER:
async function getProjectAccessLevel(db, projectId, user) {
  if (!user) return 'none';
  if (user.systemRole === 'admin') return 'edit';

  const member = await db.prepare(`
    SELECT access_level FROM project_members
    WHERE project_id = ? AND user_id = ?
  `).bind(projectId, user.id).first();

  if (!member) {
    return 'none';
  }

  return member.access_level || 'none';
}

function verifyProjectPermission(accessLevel, minRequired = 'view') {
  if (accessLevel === 'none') return false;
  if (minRequired === 'edit' && !['edit', 'creator'].includes(accessLevel)) return false;
  return true;
}

function normalizeCanvasBaseUrl(value, env = {}) {
  if (typeof value !== 'string' || value.length > 300) throw new Error('Enter your Canvas site URL.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('Enter a valid Canvas site URL, such as https://canvas.school.edu.'); }
  const hostname = url.hostname.toLowerCase();
  const configuredHosts = String(env.CANVAS_ALLOWED_HOSTS || '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  const allowlisted = configuredHosts.some(host => host.startsWith('*.')
    ? hostname.endsWith(host.slice(1)) && hostname !== host.slice(2)
    : hostname === host);
  const standardCanvasHost = hostname === 'canvas.instructure.com' || hostname.endsWith('.instructure.com')
    || /\.(?:edu|edu\.[a-z]{2}|ac\.[a-z]{2})$/.test(hostname);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || (url.pathname !== '/' && url.pathname !== '') || (url.port && url.port !== '443')
    || !hostname.includes('.') || /^\d+(?:\.\d+){3}$/.test(hostname)
    || hostname === 'localhost' || hostname.endsWith('.localhost')
    || /\.(?:local|internal|test|invalid|example|lan|home\.arpa)$/.test(hostname)
    || (!standardCanvasHost && !allowlisted)) {
    throw new Error('Use a public HTTPS Canvas site (such as a *.instructure.com or *.edu host). Custom domains must be added to CANVAS_ALLOWED_HOSTS.');
  }
  return url.origin;
}

function canvasBase64(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function canvasBytesFromBase64(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

async function canvasEncryptionKey(env) {
  if (typeof env.APP_PEPPER !== 'string' || env.APP_PEPPER.length < 32) {
    throw new Error('APP_PEPPER must be configured before Canvas tokens can be stored.');
  }
  const material = new TextEncoder().encode(`myplan-canvas-token:${env.APP_PEPPER}`);
  const digest = await crypto.subtle.digest('SHA-256', material);
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptCanvasToken(value, env) {
  const key = await canvasEncryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  return `${canvasBase64(iv)}.${canvasBase64(encrypted)}`;
}

async function decryptCanvasToken(value, env) {
  if (typeof value !== 'string' || !value.includes('.')) throw new Error('Stored Canvas credentials are invalid. Reconnect Canvas.');
  try {
    const [ivPart, encryptedPart] = value.split('.', 2);
    const key = await canvasEncryptionKey(env);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: canvasBytesFromBase64(ivPart) }, key, canvasBytesFromBase64(encryptedPart)
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    throw new Error('Could not unlock the stored Canvas credentials. Reconnect Canvas.');
  }
}

async function canvasStateHash(state, env) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.APP_PEPPER}:${state}`));
  return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function canvasTokenRequest(canvasUrl, parameters) {
  const response = await fetch(`${canvasUrl}/login/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(parameters)
  });
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok || !data.access_token) {
    throw new Error(response.status === 401 || response.status === 403
      ? 'Canvas rejected the OAuth request. Check the developer key and its redirect URL.'
      : 'Canvas could not complete OAuth. Check the Canvas site URL and developer key settings.');
  }
  return data;
}

async function canvasGetAccessToken(db, env, userId) {
  const connection = await db.prepare('SELECT * FROM canvas_connections WHERE user_id = ?').bind(userId).first();
  if (!connection) throw new Error('Connect a Canvas account first.');
  let accessToken = await decryptCanvasToken(connection.access_token_encrypted, env);
  const expiresAt = connection.expires_at ? Date.parse(connection.expires_at) : 0;
  if (expiresAt && expiresAt <= Date.now() + 90000) {
    if (!connection.refresh_token_encrypted) throw new Error('Canvas access token is no longer valid. Reconnect with a new token.');
    const refreshToken = await decryptCanvasToken(connection.refresh_token_encrypted, env);
    let refreshed;
    try {
      refreshed = await canvasTokenRequest(connection.canvas_url, {
        grant_type: 'refresh_token',
        client_id: env.CANVAS_CLIENT_ID,
        client_secret: env.CANVAS_CLIENT_SECRET,
        refresh_token: refreshToken
      });
    } catch {
      throw new Error('Canvas authorization expired. Connect your account again.');
    }
    accessToken = refreshed.access_token;
    const nextRefreshToken = refreshed.refresh_token || refreshToken;
    const nextExpiry = Number(refreshed.expires_in) > 0
      ? new Date(Date.now() + Number(refreshed.expires_in) * 1000).toISOString()
      : null;
    await db.prepare(`UPDATE canvas_connections SET access_token_encrypted = ?, refresh_token_encrypted = ?,
      expires_at = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?`)
      .bind(await encryptCanvasToken(accessToken, env), await encryptCanvasToken(nextRefreshToken, env), nextExpiry, userId).run();
  }
  return { connection, accessToken };
}

function canvasNextPage(linkHeader) {
  for (const segment of String(linkHeader || '').split(/,(?=\s*<)/)) {
    if (!/rel="?next"?/i.test(segment)) continue;
    const match = segment.match(/<([^>]+)>/);
    return match?.[1] || null;
  }
  return null;
}

async function canvasGetAllPages(canvasUrl, accessToken, initialUrl) {
  const items = [];
  let nextUrl = new URL(initialUrl, `${canvasUrl}/`);
  for (let page = 0; nextUrl && page < 200; page += 1) {
    if (nextUrl.origin !== canvasUrl || !nextUrl.pathname.startsWith('/api/v1/')) {
      throw new Error('Canvas returned an invalid pagination URL.');
    }
    const response = await fetch(nextUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json+canvas-string-ids'
      }
    });
    if (response.status === 401) throw new Error('Canvas authorization is no longer valid. Connect your account again.');
    if (response.status === 403) throw new Error('Canvas denied access to this course or its grades.');
    if (response.status === 429) throw new Error('Canvas is rate limiting requests. Wait a moment and retry.');
    if (!response.ok) throw new Error(`Canvas API returned HTTP ${response.status}.`);
    const result = await response.json();
    if (!Array.isArray(result)) throw new Error('Canvas returned an unexpected response.');
    items.push(...result);
    const next = canvasNextPage(response.headers.get('Link'));
    nextUrl = next ? new URL(next, canvasUrl) : null;
  }
  if (nextUrl) throw new Error('Canvas returned too many pages of results.');
  return items;
}

async function canvasGetCourses(canvasUrl, accessToken) {
  const base = new URL('/api/v1/courses', `${canvasUrl}/`);
  base.searchParams.set('enrollment_state', 'active');
  base.searchParams.append('include[]', 'term');
  base.searchParams.set('per_page', '100');
  try {
    return await canvasGetAllPages(canvasUrl, accessToken, base);
  } catch (error) {
    if (!/HTTP 403/.test(error.message)) throw error;
    const userCourses = new URL('/api/v1/users/self/courses', `${canvasUrl}/`);
    userCourses.searchParams.set('enrollment_state', 'active');
    userCourses.searchParams.append('include[]', 'term');
    userCourses.searchParams.set('per_page', '100');
    return canvasGetAllPages(canvasUrl, accessToken, userCourses);
  }
}

function canvasApiError(c, error) {
  return c.json({ error: error instanceof Error ? error.message : 'Canvas request failed.' }, 502);
}

app.get('/api/canvas/config', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  return c.json({ tokenEnabled: true });
});

app.post('/api/projects/:id/canvas/connect-token', async (c) => {
  return c.json({ error: 'Canvas token imports are temporarily disabled. Import a saved Canvas Assignments page instead.' }, 410);
  /* Token connection is paused while this Canvas instance denies current-user API access. */
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  const db = c.env.DB;
  if (!verifyProjectPermission(await getProjectAccessLevel(db, projectId, user), 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) return c.json({ error: 'APP_PEPPER must be configured as a secret of at least 32 characters.' }, 503);
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  let canvasUrl;
  try { canvasUrl = normalizeCanvasBaseUrl(body.canvas_url, c.env); } catch (error) { return c.json({ error: error.message }, 400); }
  const tokenInput = typeof body.access_token === 'string' ? body.access_token.trim() : '';
  const token = tokenInput.replace(/^Bearer\s+/i, '');
  if (!token || token.length > 4096) return c.json({ error: 'Enter a valid Canvas access token.' }, 400);
  try {
    const checkUrl = new URL('/api/v1/users/self', `${canvasUrl}/`);
    const response = await fetch(checkUrl, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!response.ok) return c.json({ error: response.status === 401
      ? 'Canvas returned 401 Unauthorized. Check that this is a current API access token for this exact Canvas site; a login/session token will not work.'
      : response.status === 403
        ? 'Canvas returned 403 Forbidden for the current-user API. Your Canvas administrator may restrict API access for personal tokens.'
        : `Canvas returned HTTP ${response.status} while checking the token.` }, 400);
    let courseCheck = await fetch(new URL('/api/v1/courses?per_page=1', `${canvasUrl}/`), { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (courseCheck.status === 403) {
      courseCheck = await fetch(new URL('/api/v1/users/self/courses?per_page=1', `${canvasUrl}/`), { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    }
    if (!courseCheck.ok) return c.json({ error: courseCheck.status === 403
      ? 'Canvas authenticated the token but denied both course-list endpoints. Your administrator may need to allow Canvas API access, or use the saved Assignments page import.'
      : `Canvas returned HTTP ${courseCheck.status} while checking course access.` }, 400);
    await db.prepare(`INSERT OR REPLACE INTO canvas_connections (user_id, canvas_url, access_token_encrypted, refresh_token_encrypted, expires_at, updated_at) VALUES (?, ?, ?, NULL, NULL, CURRENT_TIMESTAMP)`)
      .bind(user.id, canvasUrl, await encryptCanvasToken(token, c.env)).run();
    return c.json({ connected: true, canvas_url: canvasUrl });
  } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Could not connect to Canvas.' }, 502); }
});

app.post('/api/projects/:id/canvas/connect', async (c) => {
  return c.json({ error: 'Canvas OAuth has been retired. Use the access-token connection flow.' }, 410);
  /* Legacy OAuth implementation retained temporarily for existing deployments. */
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  const db = c.env.DB;
  if (!verifyProjectPermission(await getProjectAccessLevel(db, projectId, user), 'edit')) {
    return c.json({ error: 'Requires edit permission on project' }, 403);
  }
  if (!c.env.CANVAS_CLIENT_ID || !c.env.CANVAS_CLIENT_SECRET) {
    return c.json({ error: 'Canvas OAuth is not configured. Set CANVAS_CLIENT_ID and CANVAS_CLIENT_SECRET after registering a Canvas developer key.' }, 503);
  }
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) {
    return c.json({ error: 'APP_PEPPER must be configured as a secret of at least 32 characters.' }, 503);
  }
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  let canvasUrl;
  try { canvasUrl = normalizeCanvasBaseUrl(body.canvas_url, c.env); } catch (error) { return c.json({ error: error.message }, 400); }

  const state = `mp_${generateSalt()}${generateSalt()}`;
  const stateHash = await canvasStateHash(state, c.env);
  const redirectUri = new URL('/api/canvas/oauth/callback', c.req.url).toString();
  await db.prepare("DELETE FROM canvas_oauth_states WHERE datetime(created_at) < datetime('now', '-15 minutes')").run();
  await db.prepare(`INSERT INTO canvas_oauth_states (state_hash, user_id, project_id, canvas_url, redirect_uri)
    VALUES (?, ?, ?, ?, ?)`)
    .bind(stateHash, user.id, projectId, canvasUrl, redirectUri).run();

  const authUrl = new URL('/login/oauth2/auth', `${canvasUrl}/`);
  authUrl.searchParams.set('client_id', c.env.CANVAS_CLIENT_ID);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('scope', 'url:GET|/api/v1/courses url:GET|/api/v1/courses/:course_id/assignment_groups');
  return c.json({ authorization_url: authUrl.toString() });
});

app.get('/api/canvas/oauth/callback', async (c) => {
  return c.text('Canvas OAuth has been retired. Return to MyPlan and connect with an access token.', 410);
  /* Legacy OAuth callback retained temporarily for existing deployments. */
  const state = c.req.query('state') || '';
  if (!state || typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) {
    return c.text('Canvas authorization could not be verified. Return to MyPlan and try again.', 400);
  }
  const db = c.env.DB;
  await initTables(db);
  const stateHash = await canvasStateHash(state, c.env);
  const pending = await db.prepare('SELECT * FROM canvas_oauth_states WHERE state_hash = ?').bind(stateHash).first();
  await db.prepare('DELETE FROM canvas_oauth_states WHERE state_hash = ?').bind(stateHash).run();
  if (!pending || Date.now() - Date.parse(pending.created_at) > 15 * 60 * 1000) {
    return c.text('Canvas authorization expired. Return to MyPlan and try again.', 400);
  }
  if (c.req.query('error') || !c.req.query('code')) {
    const target = new URL('/', c.req.url);
    target.searchParams.set('canvas_oauth', 'denied');
    target.searchParams.set('canvas_project', pending.project_id);
    return c.redirect(target.toString(), 303);
  }

  try {
    const tokens = await canvasTokenRequest(pending.canvas_url, {
      grant_type: 'authorization_code',
      client_id: c.env.CANVAS_CLIENT_ID,
      client_secret: c.env.CANVAS_CLIENT_SECRET,
      redirect_uri: pending.redirect_uri,
      code: c.req.query('code')
    });
    const oldConnection = await db.prepare('SELECT * FROM canvas_connections WHERE user_id = ?').bind(pending.user_id).first();
    if (oldConnection) {
      try {
        const oldAccess = await decryptCanvasToken(oldConnection.access_token_encrypted, c.env);
        await fetch(`${oldConnection.canvas_url}/login/oauth2/token`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${oldAccess}` }
        });
      } catch { /* Reauthorization below replaces any credentials that could not be revoked. */ }
    }
    const expiresAt = Number(tokens.expires_in) > 0
      ? new Date(Date.now() + Number(tokens.expires_in) * 1000).toISOString()
      : null;
    await db.prepare(`INSERT OR REPLACE INTO canvas_connections
      (user_id, canvas_url, access_token_encrypted, refresh_token_encrypted, expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`)
      .bind(pending.user_id, pending.canvas_url,
        await encryptCanvasToken(tokens.access_token, c.env),
        tokens.refresh_token ? await encryptCanvasToken(tokens.refresh_token, c.env) : null,
        expiresAt).run();
    const target = new URL('/', c.req.url);
    target.searchParams.set('canvas_oauth', 'connected');
    target.searchParams.set('canvas_project', pending.project_id);
    return c.redirect(target.toString(), 303);
  } catch {
    const target = new URL('/', c.req.url);
    target.searchParams.set('canvas_oauth', 'error');
    target.searchParams.set('canvas_project', pending.project_id);
    return c.redirect(target.toString(), 303);
  }
});

app.get('/api/projects/:id/canvas/status', async (c) => {
  return c.json({ error: 'Canvas token imports are temporarily disabled.' }, 410);
  /* Legacy account status endpoint is paused with token imports. */
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  if (!verifyProjectPermission(await getProjectAccessLevel(c.env.DB, projectId, user), 'view')) return c.json({ error: 'Access denied' }, 403);
  const connection = await c.env.DB.prepare('SELECT canvas_url, expires_at FROM canvas_connections WHERE user_id = ?').bind(user.id).first();
  return c.json({ connected: Boolean(connection), canvas_url: connection?.canvas_url || '', expires_at: connection?.expires_at || null });
});

app.get('/api/projects/:id/canvas/courses', async (c) => {
  return c.json({ error: 'Canvas token imports are temporarily disabled.' }, 410);
  /* Legacy API import endpoint is paused. */
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  if (!verifyProjectPermission(await getProjectAccessLevel(c.env.DB, projectId, user), 'view')) return c.json({ error: 'Access denied' }, 403);
  try {
    const { connection, accessToken } = await canvasGetAccessToken(c.env.DB, c.env, user.id);
    const courses = await canvasGetCourses(connection.canvas_url, accessToken);
    return c.json(courses.map(course => ({
      id: String(course.id), name: course.name || course.course_code || `Course ${course.id}`,
      course_code: course.course_code || '', term: course.term?.name || '',
      apply_assignment_group_weights: Boolean(course.apply_assignment_group_weights)
    })));
  } catch (error) { return canvasApiError(c, error); }
});

app.get('/api/projects/:id/canvas/courses/:courseId/assignment-groups', async (c) => {
  return c.json({ error: 'Canvas token imports are temporarily disabled.' }, 410);
  /* Legacy API import endpoint is paused. */
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  if (!verifyProjectPermission(await getProjectAccessLevel(c.env.DB, projectId, user), 'edit')) {
    return c.json({ error: 'Requires edit permission on project' }, 403);
  }
  const courseId = c.req.param('courseId');
  if (!/^\d{1,20}$/.test(courseId)) return c.json({ error: 'Invalid Canvas course ID.' }, 400);
  try {
    const { connection, accessToken } = await canvasGetAccessToken(c.env.DB, c.env, user.id);
    const url = new URL(`/api/v1/courses/${courseId}/assignment_groups`, `${connection.canvas_url}/`);
    url.searchParams.append('include[]', 'assignments');
    url.searchParams.append('include[]', 'submission');
    url.searchParams.append('include[]', 'all_dates');
    url.searchParams.set('per_page', '100');
    const groups = await canvasGetAllPages(connection.canvas_url, accessToken, url);
    return c.json(groups);
  } catch (error) { return canvasApiError(c, error); }
});

app.delete('/api/projects/:id/canvas/connection', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  if (!verifyProjectPermission(await getProjectAccessLevel(c.env.DB, projectId, user), 'edit')) {
    return c.json({ error: 'Requires edit permission on project' }, 403);
  }
  // Remove the stored credential locally. Token revocation is managed in Canvas.
  await c.env.DB.prepare('DELETE FROM canvas_connections WHERE user_id = ?').bind(user.id).run();
  return c.json({ success: true });
});

// ----------------- Auth API Routes -----------------
app.get('/api/auth/me', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) {
    return c.json({ error: 'Unauthenticated. Login required.' }, 401);
  }
  return c.json({ user });
});

function getWebAuthnContext(c) {
  const url = new URL(c.req.url);
  return { rpID: url.hostname, origin: url.origin };
}

function randomWebAuthnToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function saveWebAuthnChallenge(db, id, userId, flow, challenge) {
  await db.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').bind(Date.now()).run();
  await db.prepare('INSERT INTO webauthn_challenges (id, user_id, challenge, flow, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, userId, challenge, flow, Date.now() + 5 * 60 * 1000).run();
}

async function consumeWebAuthnChallenge(db, id, flow) {
  return db.prepare('DELETE FROM webauthn_challenges WHERE id = ? AND flow = ? AND expires_at > ? RETURNING *')
    .bind(id, flow, Date.now()).first();
}

app.get('/api/auth/passkeys', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const { results = [] } = await c.env.DB.prepare('SELECT id, name, created_at, device_type, backed_up FROM user_passkeys WHERE user_id = ? ORDER BY created_at DESC').bind(user.id).all();
  return c.json(results);
});

app.get('/api/auth/passkeys/status', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const account = await c.env.DB.prepare('SELECT passwordless FROM users WHERE id = ?').bind(user.id).first();
  return c.json({ passwordless: Number(account?.passwordless) === 1, authMethod: user.authMethod || 'legacy' });
});

app.post('/api/auth/passkeys/register/options', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Sign in with your password before adding a passkey.' }, 401);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) return c.json({ error: 'Passkey setup is not configured.' }, 503);
  const body = await c.req.json().catch(() => ({}));
  const password = typeof body.password === 'string' ? body.password : '';
  const account = await c.env.DB.prepare('SELECT password_hash, salt, passwordless FROM users WHERE id = ?').bind(user.id).first();
  const enrollmentKey = await rateLimitKey(`passkey-enroll:${user.id}`, c.env.APP_PEPPER);
  if (await recordLoginAttempt(c.env.DB, `user:${enrollmentKey}`, 8)) return c.json({ error: 'Too many passkey setup attempts. Please wait a minute and try again.' }, 429);
  if (Number(account?.passwordless) === 1) {
    if (user.authMethod !== 'passkey') return c.json({ error: 'Sign in with a passkey again before adding another passkey.' }, 403);
  } else {
    if (!password || password.length > 1024) return c.json({ error: 'Confirm your current password before adding a passkey.' }, 400);
    if (!account || !timingSafeEqual(await hashPassword(password, account.salt, c.env.APP_PEPPER), account.password_hash)) {
      return c.json({ error: 'Current password is incorrect.' }, 403);
    }
  }
  const { rpID } = getWebAuthnContext(c);
  const { results = [] } = await c.env.DB.prepare('SELECT credential_id, transports_json FROM user_passkeys WHERE user_id = ?').bind(user.id).all();
  const options = await generateRegistrationOptions({
    rpName: 'MyPlan', rpID, userName: user.username, userDisplayName: user.name,
    userID: new TextEncoder().encode(user.id), attestationType: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
    excludeCredentials: results.map(row => ({ id: row.credential_id, transports: JSON.parse(row.transports_json || '[]') }))
  });
  const challengeId = randomWebAuthnToken();
  await saveWebAuthnChallenge(c.env.DB, challengeId, user.id, 'register', options.challenge);
  return c.json({ challengeId, options });
});

app.post('/api/auth/passkeys/register/verify', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.challengeId !== 'string' || !body.response || typeof body.name !== 'string') return c.json({ error: 'Invalid passkey response' }, 400);
  const challenge = await consumeWebAuthnChallenge(c.env.DB, body.challengeId, 'register');
  if (!challenge || challenge.user_id !== user.id) return c.json({ error: 'Passkey setup expired. Please try again.' }, 400);
  try {
    const { rpID, origin } = getWebAuthnContext(c);
    const verification = await verifyRegistrationResponse({ response: body.response, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    if (!verification.verified || !verification.registrationInfo) return c.json({ error: 'Passkey verification failed.' }, 400);
    const info = verification.registrationInfo;
    const id = crypto.randomUUID();
    await c.env.DB.prepare(`INSERT INTO user_passkeys (id, user_id, credential_id, public_key, counter, transports_json, device_type, backed_up, name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, user.id, info.credential.id,
      Array.from(info.credential.publicKey).join(','), info.credential.counter,
      JSON.stringify(body.response.response?.transports || []), info.credentialDeviceType,
      info.credentialBackedUp ? 1 : 0, sanitizeString(body.name, 80) || 'Passkey').run();
    return c.json({ success: true });
  } catch (error) {
    console.error('Passkey registration verification failed', error);
    return c.json({ error: 'Could not verify or save this passkey.' }, 400);
  }
});

app.delete('/api/auth/passkeys/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const body = await c.req.json().catch(() => ({}));
  const password = typeof body.password === 'string' ? body.password : '';
  const db = c.env.DB;
  const account = await db.prepare('SELECT password_hash, salt, passwordless FROM users WHERE id = ?').bind(user.id).first();
  if (Number(account?.passwordless) === 1) {
    const count = await db.prepare('SELECT COUNT(*) AS count FROM user_passkeys WHERE user_id = ?').bind(user.id).first();
    if (user.authMethod !== 'passkey' || Number(count?.count) <= 1) return c.json({ error: 'Sign in with a passkey to manage credentials. A passkey-only account must keep at least one passkey.' }, 403);
  } else if (!password || !account || !timingSafeEqual(await hashPassword(password, account.salt, c.env.APP_PEPPER), account.password_hash)) {
    return c.json({ error: 'Confirm your current password to remove a passkey.' }, 403);
  }
  await db.prepare('DELETE FROM user_passkeys WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).run();
  return c.json({ success: true });
});

app.post('/api/auth/passkeys/login/options', async c => {
  const db = c.env.DB;
  await initTables(db);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) return c.json({ error: 'Passkey sign-in is not configured.' }, 503);
  const body = await c.req.json().catch(() => ({}));
  const username = typeof body.username === 'string' ? body.username.trim().slice(0, 80) : '';
  if (!username) return c.json({ error: 'Enter your username first.' }, 400);
  const clientIp = c.req.header('cf-connecting-ip') || 'local-client';
  const ipKey = await rateLimitKey(`ip:${clientIp}`, c.env.APP_PEPPER);
  const usernameKey = await rateLimitKey(`username:${username.toLowerCase()}`, c.env.APP_PEPPER);
  const ipLimited = await recordLoginAttempt(db, `ip:${ipKey}`, 20);
  const userLimited = await recordLoginAttempt(db, `user:${usernameKey}`, 10);
  if (ipLimited || userLimited) return c.json({ error: 'Too many sign-in attempts. Please wait a minute and try again.' }, 429);
  const user = await db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();
  const creds = user ? await db.prepare('SELECT credential_id, transports_json FROM user_passkeys WHERE user_id = ?').bind(user.id).all() : { results: [] };
  if (!user || !creds.results.length) return c.json({ error: 'Unable to continue with those account details. Check the username or use password sign-in.' }, 404);
  const { rpID } = getWebAuthnContext(c);
  const options = await generateAuthenticationOptions({
    rpID, userVerification: 'required',
    allowCredentials: creds.results.map(row => ({ id: row.credential_id, transports: JSON.parse(row.transports_json || '[]') }))
  });
  const challengeId = randomWebAuthnToken();
  await saveWebAuthnChallenge(db, challengeId, user.id, 'login', options.challenge);
  return c.json({ challengeId, options });
});

app.post('/api/auth/passkeys/login/verify', async c => {
  const db = c.env.DB;
  await initTables(db);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) return c.json({ error: 'Passkey sign-in is not configured.' }, 503);
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.challengeId !== 'string' || !body.response) return c.json({ error: 'Invalid passkey response' }, 400);
  const challenge = await consumeWebAuthnChallenge(db, body.challengeId, 'login');
  if (!challenge?.user_id) return c.json({ error: 'Passkey sign-in expired. Please try again.' }, 400);
  try {
    const row = await db.prepare('SELECT * FROM user_passkeys WHERE credential_id = ? AND user_id = ?').bind(body.response.id, challenge.user_id).first();
    if (!row) return c.json({ error: 'Passkey not found for this account.' }, 401);
    const { rpID, origin } = getWebAuthnContext(c);
    const verification = await verifyAuthenticationResponse({
      response: body.response, expectedChallenge: challenge.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: row.credential_id, publicKey: new Uint8Array(row.public_key.split(',').map(Number)), counter: Number(row.counter), transports: JSON.parse(row.transports_json || '[]') }
    });
    if (!verification.verified) return c.json({ error: 'Passkey sign-in could not be verified.' }, 401);
    const authUser = await db.prepare('SELECT id, username, name, system_role FROM users WHERE id = ?').bind(challenge.user_id).first();
    if (!authUser) return c.json({ error: 'Account not found.' }, 401);
    await db.prepare('UPDATE user_passkeys SET counter = ?, backed_up = ? WHERE id = ?').bind(verification.authenticationInfo.newCounter, verification.authenticationInfo.credentialBackedUp ? 1 : 0, row.id).run();
    const tokenBytes = new Uint8Array(32);
    crypto.getRandomValues(tokenBytes);
    const token = 'sess_' + Array.from(tokenBytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
    const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
    await db.prepare("INSERT INTO sessions (id, user_id, expires_at, auth_method) VALUES (?, ?, ?, 'passkey')").bind(token, authUser.id, expiresAt).run();
    writeSessionCookie(c, token, 7 * 86400);
    return c.json({ user: { id: authUser.id, username: authUser.username, name: authUser.name, systemRole: authUser.system_role || 'user' } });
  } catch (error) {
    console.error('Passkey login verification failed', error);
    return c.json({ error: 'Passkey sign-in could not be verified.' }, 401);
  }
});

app.get('/api/personal-lists', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const { results = [] } = await c.env.DB.prepare(`SELECT id, title, list_type, items_json, position, revision, updated_at
    FROM personal_lists WHERE user_id = ? ORDER BY position ASC, updated_at DESC`).bind(user.id).all();
  return c.json(results.map(row => {
    let items = [];
    try { items = JSON.parse(row.items_json); } catch { /* Invalid legacy content is shown as an empty list. */ }
    return { ...row, items: Array.isArray(items) ? items : [] };
  }));
});

app.post('/api/personal-lists', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const body = await c.req.json().catch(() => ({}));
  const title = sanitizeString(body.title || '', 120);
  const listType = body.list_type === 'shopping' ? 'shopping' : body.list_type === 'tasks' ? 'tasks' : null;
  if (!title || !listType) return c.json({ error: 'A title and valid list type are required' }, 400);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS count FROM personal_lists WHERE user_id = ?').bind(user.id).first();
  if (Number(count?.count || 0) >= 100) return c.json({ error: 'You have reached the 100-list limit.' }, 400);
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO personal_lists (id, user_id, title, list_type) VALUES (?, ?, ?, ?)').bind(id, user.id, title, listType).run();
  return c.json({ id, title, list_type: listType, items: [], position: 0, revision: 1 }, 201);
});

app.put('/api/personal-lists/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const current = await c.env.DB.prepare('SELECT id, revision FROM personal_lists WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).first();
  if (!current) return c.json({ error: 'List not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const title = sanitizeString(body.title || '', 120);
  if (!title || !Array.isArray(body.items) || body.items.length > 500 || Number(body.revision) !== Number(current.revision)) {
    return c.json({ error: Number(body.revision) !== Number(current.revision) ? 'This list changed on another device. Reload before saving.' : 'Invalid list update' }, Number(body.revision) !== Number(current.revision) ? 409 : 400);
  }
  const items = [];
  for (const item of body.items) {
    if (!item || typeof item.id !== 'string' || typeof item.title !== 'string') return c.json({ error: 'Invalid list item' }, 400);
    const itemTitle = sanitizeString(item.title, 200);
    if (!itemTitle) continue;
    const listItem = { id: item.id.slice(0, 80), title: itemTitle, checked: item.checked === true, position: Number.isFinite(Number(item.position)) ? Math.max(0, Math.floor(Number(item.position))) : items.length };
    if (item.task_id !== undefined) {
      if (typeof item.task_id !== 'string' || !item.task_id) return c.json({ error: 'Invalid linked task.' }, 400);
      listItem.task_id = item.task_id;
    }
    items.push(listItem);
  }
  const linkedTaskIds = [...new Set(items.map(item => item.task_id).filter(Boolean))];
  if (linkedTaskIds.length) {
    const placeholders = linkedTaskIds.map(() => '?').join(',');
    const { results: linkedTasks = [] } = await c.env.DB.prepare(`SELECT id, project_id FROM tasks WHERE id IN (${placeholders})`)
      .bind(...linkedTaskIds).all();
    const taskProjects = new Map(linkedTasks.map(task => [task.id, task.project_id]));
    if (taskProjects.size !== linkedTaskIds.length) return c.json({ error: 'A linked task no longer exists.' }, 400);
    for (const projectId of new Set(taskProjects.values())) {
      if (!verifyProjectPermission(await getProjectAccessLevel(c.env.DB, projectId, user), 'view')) {
        return c.json({ error: 'You no longer have access to a linked task project.' }, 403);
      }
    }
  }
  const updated = await c.env.DB.prepare(`UPDATE personal_lists SET title = ?, items_json = ?, revision = revision + 1, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ? AND revision = ?`).bind(title, JSON.stringify(items), current.id, user.id, current.revision).run();
  if (!updated.meta?.changes) return c.json({ error: 'This list changed on another device. Reload before saving.' }, 409);
  return c.json({ success: true, revision: Number(current.revision) + 1 });
});

app.delete('/api/personal-lists/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const deleted = await c.env.DB.prepare('DELETE FROM personal_lists WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).run();
  if (!deleted.meta?.changes) return c.json({ error: 'List not found' }, 404);
  return c.json({ success: true });
});

app.get('/api/goals', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const { results: goals = [] } = await c.env.DB.prepare(`SELECT id, title, goal_type, unit, target_value, created_at, updated_at
    FROM user_goals WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100`).bind(user.id).all();
  if (!goals.length) return c.json([]);
  const placeholders = goals.map(() => '?').join(',');
  const { results: entryRows = [] } = await c.env.DB.prepare(`SELECT id, goal_id, numeric_value, boolean_value, recorded_at FROM (
      SELECT id, goal_id, numeric_value, boolean_value, recorded_at,
        ROW_NUMBER() OVER (PARTITION BY goal_id ORDER BY recorded_at DESC, id DESC) AS row_number
      FROM user_goal_entries WHERE user_id = ? AND goal_id IN (${placeholders})
    ) WHERE row_number <= 50 ORDER BY recorded_at DESC`).bind(user.id, ...goals.map(goal => goal.id)).all();
  const entriesByGoal = new Map();
  for (const entry of entryRows) {
    const entries = entriesByGoal.get(entry.goal_id) || [];
    entries.push({ id: entry.id, numeric_value: entry.numeric_value, boolean_value: entry.boolean_value, recorded_at: entry.recorded_at });
    entriesByGoal.set(entry.goal_id, entries);
  }
  return c.json(goals.map(goal => ({ ...goal, entries: entriesByGoal.get(goal.id) || [] })));
});

app.post('/api/goals', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const body = await c.req.json().catch(() => ({}));
  const title = sanitizeString(body.title, 120);
  const goalType = body.goal_type;
  const unit = sanitizeString(body.unit || '', 30);
  const target = body.target_value === '' || body.target_value === null || body.target_value === undefined ? null : Number(body.target_value);
  if (!title || !['number', 'boolean'].includes(goalType) || (goalType === 'number' && target !== null && !Number.isFinite(target))) {
    return c.json({ error: 'Enter a title, a supported goal type, and a valid numeric target when applicable.' }, 400);
  }
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS count FROM user_goals WHERE user_id = ?').bind(user.id).first();
  if (Number(count?.count || 0) >= 100) return c.json({ error: 'You have reached the 100 remote-goal limit.' }, 400);
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO user_goals (id, user_id, title, goal_type, unit, target_value) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, user.id, title, goalType, goalType === 'number' ? unit : '', goalType === 'number' ? target : null).run();
  return c.json({ id, title, goal_type: goalType, unit: goalType === 'number' ? unit : '', target_value: goalType === 'number' ? target : null, entries: [] }, 201);
});

app.post('/api/goals/:id/entries', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB;
  const goal = await db.prepare('SELECT goal_type FROM user_goals WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).first();
  if (!goal) return c.json({ error: 'Goal not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const id = crypto.randomUUID();
  if (goal.goal_type === 'number') {
    const value = Number(body.value);
    if (body.value === '' || body.value === null || !Number.isFinite(value) || Math.abs(value) > 1e15) return c.json({ error: 'Enter a valid numeric measurement.' }, 400);
    await db.prepare('INSERT INTO user_goal_entries (id, goal_id, user_id, numeric_value, boolean_value) VALUES (?, ?, ?, ?, NULL)')
      .bind(id, c.req.param('id'), user.id, value).run();
  } else {
    if (typeof body.value !== 'boolean') return c.json({ error: 'Record a true or false check-in.' }, 400);
    await db.prepare('INSERT INTO user_goal_entries (id, goal_id, user_id, numeric_value, boolean_value) VALUES (?, ?, ?, NULL, ?)')
      .bind(id, c.req.param('id'), user.id, body.value ? 1 : 0).run();
  }
  await db.prepare('UPDATE user_goals SET updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).run();
  return c.json({ success: true, id }, 201);
});

app.delete('/api/goals/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const deleted = await c.env.DB.prepare('DELETE FROM user_goals WHERE id = ? AND user_id = ?').bind(c.req.param('id'), user.id).run();
  if (!deleted.meta?.changes) return c.json({ error: 'Goal not found' }, 404);
  return c.json({ success: true });
});

app.get('/api/notifications/preferences', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const row = await c.env.DB.prepare('SELECT * FROM user_email_preferences WHERE user_id = ?').bind(user.id).first();
  const { results: projectPreferences } = await c.env.DB.prepare(`
    SELECT p.id AS project_id, p.name AS project_name,
      COALESCE(dpe.include_project, 1) AS include_project,
      dpe.include_overdue, dpe.lookahead_days, dpe.include_undated_open,
      dpe.weekend_delivery, dpe.holiday_delivery
    FROM projects p
    LEFT JOIN user_project_email_preferences dpe
      ON dpe.project_id = p.id AND dpe.user_id = ?
    WHERE EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.project_id = p.id AND pm.user_id = ? AND pm.access_level != 'none'
    )
    ORDER BY p.name COLLATE NOCASE ASC
  `).bind(user.id, user.id).all();
  return c.json({
    hasSaved: Boolean(row),
    senderConfigured: isEmailSenderConfigured(c.env),
    preferences: row ? {
      email: row.email || '',
      email_enabled: Boolean(row.email_enabled),
      daily_digest_enabled: Boolean(row.daily_digest_enabled),
      alert_due_soon: Boolean(row.alert_due_soon),
      alert_due_soon_minutes: row.alert_due_soon_minutes == null ? 60 : Number(row.alert_due_soon_minutes),
      alert_overdue: Boolean(row.alert_overdue),
      daily_digest_time: row.daily_digest_time || '08:00',
      timezone: row.timezone || 'UTC',
      include_overdue: Boolean(row.include_overdue),
      lookahead_days: Number.isInteger(Number(row.lookahead_days)) ? Number(row.lookahead_days) : 7,
      include_undated_open: Boolean(row.include_undated_open),
      weekend_delivery: row.weekend_delivery || 'always',
      holiday_delivery: row.holiday_delivery || 'always'
    } : {
      email: '', email_enabled: false, daily_digest_enabled: false,
      alert_due_soon: false, alert_due_soon_minutes: 60, alert_overdue: false, daily_digest_time: '08:00', timezone: 'UTC',
      include_overdue: true, lookahead_days: 7, include_undated_open: false,
      weekend_delivery: 'always', holiday_delivery: 'always'
    },
    project_preferences: (projectPreferences || []).map(project => ({
      project_id: project.project_id,
      project_name: project.project_name,
      include_project: Number(project.include_project) !== 0,
      include_overdue: project.include_overdue == null ? null : Number(project.include_overdue) === 1,
      lookahead_days: project.lookahead_days == null ? null : Number(project.lookahead_days),
      include_undated_open: project.include_undated_open == null ? null : Number(project.include_undated_open) === 1,
      weekend_delivery: project.weekend_delivery || 'inherit',
      holiday_delivery: project.holiday_delivery || 'inherit'
    }))
  });
});

app.get('/api/notifications/status', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB;
  const results = await db.batch([
    db.prepare(`SELECT email_enabled, daily_digest_enabled, alert_due_soon, alert_overdue
      FROM user_email_preferences WHERE user_id = ?`).bind(user.id),
    db.prepare(`SELECT
        (SELECT COUNT(*) FROM email_digest_deliveries WHERE user_id = ? AND status = 'failed' AND updated_at >= datetime('now', '-7 days'))
        + (SELECT COUNT(*) FROM email_task_alert_deliveries WHERE user_id = ? AND status = 'failed' AND updated_at >= datetime('now', '-7 days')) AS failed_count`).bind(user.id, user.id),
    db.prepare('SELECT COUNT(*) AS subscription_count FROM push_subscriptions WHERE user_id = ?').bind(user.id)
  ]);
  const preferences = results[0]?.results?.[0] || {};
  return c.json({
    email_enabled: Boolean(preferences.email_enabled),
    daily_digest_enabled: Boolean(preferences.daily_digest_enabled),
    alert_due_soon: Boolean(preferences.alert_due_soon),
    alert_overdue: Boolean(preferences.alert_overdue),
    failed_count: Number(results[1]?.results?.[0]?.failed_count || 0),
    push_enabled: Number(results[2]?.results?.[0]?.subscription_count || 0) > 0
  });
});

app.put('/api/notifications/preferences', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const email_enabled = body.email_enabled === true || body.email_enabled === 1 || body.email_enabled === 'true';
  const daily_digest_enabled = body.daily_digest_enabled === true || body.daily_digest_enabled === 1 || body.daily_digest_enabled === 'true';
  const alert_due_soon = body.alert_due_soon === true || body.alert_due_soon === 1 || body.alert_due_soon === 'true';
  const alert_due_soon_minutes = Number(body.alert_due_soon_minutes ?? 60);
  if (![0, 5, 10, 15, 30, 60, 120, 1440].includes(alert_due_soon_minutes)) {
    return c.json({ error: 'Choose a valid task reminder lead time.' }, 400);
  }
  const alert_overdue = body.alert_overdue === true || body.alert_overdue === 1 || body.alert_overdue === 'true';
  const email = sanitizeString(body.email || '', 254).toLowerCase();
  if (email_enabled && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: 'Enter a valid email address to receive MyPlan emails.' }, 400);
  }
  const submittedDigestTime = typeof body.daily_digest_time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(body.daily_digest_time)
    ? body.daily_digest_time : null;
  if (daily_digest_enabled && !submittedDigestTime) return c.json({ error: 'Choose a valid daily send time.' }, 400);
  const daily_digest_time = submittedDigestTime || '08:00';
  const timezone = sanitizeString(body.timezone || 'UTC', 100);
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date()); }
  catch { return c.json({ error: 'Choose a valid time zone.' }, 400); }

  const include_overdue = body.include_overdue === true || body.include_overdue === 1 || body.include_overdue === 'true' ? 1 : 0;
  const lookahead_days = Number(body.lookahead_days);
  if (!Number.isInteger(lookahead_days) || lookahead_days < 0 || lookahead_days > 30) {
    return c.json({ error: 'Choose a look-ahead window from 0 to 30 days.' }, 400);
  }
  const include_undated_open = body.include_undated_open === true || body.include_undated_open === 1 || body.include_undated_open === 'true' ? 1 : 0;
  const validDeliveryModes = ['always', 'never', 'due_today', 'if_content'];
  const weekend_delivery = validDeliveryModes.includes(body.weekend_delivery) ? body.weekend_delivery : null;
  const holiday_delivery = validDeliveryModes.includes(body.holiday_delivery) ? body.holiday_delivery : null;
  if (!weekend_delivery || !holiday_delivery) {
    return c.json({ error: 'Choose valid weekend and holiday delivery options.' }, 400);
  }

  let projectPreferences;
  if (body.project_preferences !== undefined) {
    if (!Array.isArray(body.project_preferences) || body.project_preferences.length > 500) {
      return c.json({ error: 'Project email settings must be a list of at most 500 projects.' }, 400);
    }
    const { results: accessibleProjects } = await c.env.DB.prepare(`
      SELECT p.id FROM projects p
      WHERE EXISTS (
        SELECT 1 FROM project_members pm
        WHERE pm.project_id = p.id AND pm.user_id = ? AND pm.access_level != 'none'
      )
    `).bind(user.id).all();
    const accessibleIds = new Set((accessibleProjects || []).map(project => project.id));
    const seenProjectIds = new Set();
    projectPreferences = [];
    const nullableBoolean = value => {
      if (value === null || value === undefined || value === 'inherit') return null;
      if (value === true || value === 1 || value === 'true') return 1;
      if (value === false || value === 0 || value === 'false') return 0;
      return undefined;
    };
    for (const item of body.project_preferences) {
      const projectId = typeof item?.project_id === 'string' ? item.project_id : '';
      if (!projectId || !accessibleIds.has(projectId) || seenProjectIds.has(projectId)) {
        return c.json({ error: 'Project settings contain an inaccessible or duplicate project.' }, 400);
      }
      seenProjectIds.add(projectId);
      const includeProject = item.include_project === false || item.include_project === 0 || item.include_project === 'false' ? 0 : 1;
      const includeOverdue = nullableBoolean(item.include_overdue);
      const includeUndatedOpen = nullableBoolean(item.include_undated_open);
      if (includeOverdue === undefined || includeUndatedOpen === undefined) {
        return c.json({ error: 'Choose valid per-project task inclusion options.' }, 400);
      }
      let projectLookaheadDays = null;
      if (item.lookahead_days !== null && item.lookahead_days !== undefined && item.lookahead_days !== '' && item.lookahead_days !== 'inherit') {
        projectLookaheadDays = Number(item.lookahead_days);
        if (!Number.isInteger(projectLookaheadDays) || projectLookaheadDays < 0 || projectLookaheadDays > 30) {
          return c.json({ error: 'Per-project look-ahead must be from 0 to 30 days.' }, 400);
        }
      }
      const projectWeekend = item.weekend_delivery || 'inherit';
      const projectHoliday = item.holiday_delivery || 'inherit';
      if (!['inherit', ...validDeliveryModes].includes(projectWeekend) || !['inherit', ...validDeliveryModes].includes(projectHoliday)) {
        return c.json({ error: 'Choose valid per-project weekend and holiday delivery options.' }, 400);
      }
      projectPreferences.push({
        projectId,
        includeProject,
        includeOverdue,
        lookaheadDays: projectLookaheadDays,
        includeUndatedOpen,
        weekendDelivery: projectWeekend === 'inherit' ? null : projectWeekend,
        holidayDelivery: projectHoliday === 'inherit' ? null : projectHoliday
      });
    }
  }

  const statements = [c.env.DB.prepare(`
    INSERT INTO user_email_preferences (
      user_id, email, email_enabled, daily_digest_enabled, alert_due_soon, alert_due_soon_minutes, alert_overdue, daily_digest_time, timezone,
      include_overdue, lookahead_days, include_undated_open, weekend_delivery, holiday_delivery, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      email = excluded.email,
      email_enabled = excluded.email_enabled,
      daily_digest_enabled = excluded.daily_digest_enabled,
      alert_due_soon = excluded.alert_due_soon,
      alert_due_soon_minutes = excluded.alert_due_soon_minutes,
      alert_overdue = excluded.alert_overdue,
      daily_digest_time = excluded.daily_digest_time,
      timezone = excluded.timezone,
      include_overdue = excluded.include_overdue,
      lookahead_days = excluded.lookahead_days,
      include_undated_open = excluded.include_undated_open,
      weekend_delivery = excluded.weekend_delivery,
      holiday_delivery = excluded.holiday_delivery,
      updated_at = CURRENT_TIMESTAMP
  `).bind(user.id, email || null, email_enabled ? 1 : 0, daily_digest_enabled ? 1 : 0,
    alert_due_soon ? 1 : 0, alert_due_soon_minutes, alert_overdue ? 1 : 0, daily_digest_time, timezone,
    include_overdue, lookahead_days, include_undated_open, weekend_delivery, holiday_delivery)];
  if (projectPreferences) {
    statements.push(c.env.DB.prepare('DELETE FROM user_project_email_preferences WHERE user_id = ?').bind(user.id));
    for (const project of projectPreferences) {
      statements.push(c.env.DB.prepare(`
        INSERT INTO user_project_email_preferences (
          user_id, project_id, include_project, include_overdue, lookahead_days,
          include_undated_open, weekend_delivery, holiday_delivery, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `).bind(user.id, project.projectId, project.includeProject, project.includeOverdue,
        project.lookaheadDays, project.includeUndatedOpen, project.weekendDelivery, project.holidayDelivery));
    }
  }
  await c.env.DB.batch(statements);

  return c.json({ success: true, senderConfigured: isEmailSenderConfigured(c.env) });
});

app.post('/api/auth/register', async (c) => {
  const db = c.env.DB;
  await initTables(db);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) {
    return c.json({ error: 'Password service is not configured.' }, 503);
  }
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Invalid registration payload' }, 400);
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || username.length > 80 || !name || name.length > 100 || !password || password.length > 1024) {
    return c.json({ error: 'Username, name, and password are required. Usernames may be up to 80 characters and names up to 100.' }, 400);
  }

  // Apply the same IP and normalized-username throttles as login so public registration cannot be used to flood D1.
  const clientIp = c.req.header('cf-connecting-ip') || 'local-client';
  const ipKey = await rateLimitKey(`ip:${clientIp}`, c.env.APP_PEPPER);
  const usernameKey = await rateLimitKey(`username:${username.toLowerCase()}`, c.env.APP_PEPPER);
  const ipLimited = await recordLoginAttempt(db, `ip:${ipKey}`, 20);
  const userLimited = await recordLoginAttempt(db, `user:${usernameKey}`, 10);
  if (ipLimited || userLimited) return c.json({ error: 'Too many attempts. Please wait a minute and try again.' }, 429);

  const salt = generateSalt();
  const passwordHash = await hashPassword(password, salt, c.env.APP_PEPPER);
  const id = `usr-${generateSalt().slice(0, 12)}`;
  try {
    await db.prepare("INSERT INTO users (id, username, password_hash, salt, name, system_role) VALUES (?, ?, ?, ?, ?, 'user')")
      .bind(id, username, passwordHash, salt, name).run();
  } catch {
    return c.json({ error: 'That username is already in use.' }, 409);
  }

  // Sign in immediately after registration so the new account can proceed to create a project.
  const tokenBytes = new Uint8Array(32);
  crypto.getRandomValues(tokenBytes);
  const token = 'sess_' + Array.from(tokenBytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
  const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
  await db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(token, id, expiresAt).run();
  writeSessionCookie(c, token, 7 * 86400);
  return c.json({ user: { id, username, name, systemRole: 'user' } }, 201);
});

app.post('/api/auth/login', async (c) => {
  const db = c.env.DB;
  await initTables(db);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) {
    return c.json({ error: 'APP_PEPPER must be configured as a secret of at least 32 characters.' }, 503);
  }
  await ensureBootstrapUser(db, c.env);

  let body;
  try {
    body = await c.req.json();
  } catch (e) {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return c.json({ error: 'Invalid login payload' }, 400);
  }

  const username = typeof body.username === 'string' ? body.username.trim().slice(0, 80) : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!username || !password || password.length > 1024) {
    return c.json({ error: 'Username and password required' }, 400);
  }

  const clientIp = c.req.header('cf-connecting-ip') || 'local-client';
  const ipKey = await rateLimitKey(`ip:${clientIp}`, c.env.APP_PEPPER);
  const usernameKey = await rateLimitKey(`username:${username.toLowerCase()}`, c.env.APP_PEPPER);
  const ipLimited = await recordLoginAttempt(db, `ip:${ipKey}`, 20);
  const userLimited = await recordLoginAttempt(db, `user:${usernameKey}`, 10);
  if (ipLimited || userLimited) {
    return c.json({ error: 'Too many login attempts. Please wait a minute and try again.' }, 429);
  }

  const user = await db.prepare('SELECT id, username, name, system_role, password_hash, salt, passwordless FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();

  if (!user) {
    await hashPassword(password, 'dummysalt12345678', c.env.APP_PEPPER);
    return c.json({ error: 'Invalid username or password' }, 401);
  }

  const computedHash = await hashPassword(password, user.salt, c.env.APP_PEPPER);
  if (Number(user.passwordless) === 1 || !timingSafeEqual(computedHash, user.password_hash)) {
    return c.json({ error: 'Invalid username or password' }, 401);
  }

  const tokenBytes = new Uint8Array(32);
  crypto.getRandomValues(tokenBytes);
  const token = 'sess_' + Array.from(tokenBytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
  const expiresAt = new Date(Date.now() + 7 * 86400000).toISOString();
  await db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(token, user.id, expiresAt).run();

  writeSessionCookie(c, token, 7 * 86400);
  return c.json({
    user: {
      id: user.id,
      username: user.username,
      name: user.name,
      systemRole: user.system_role || 'user'
    }
  });
});

app.post('/api/auth/logout', async (c) => {
  const db = c.env.DB;
  const token = readSessionCookie(c);
  if (token && !token.startsWith('st_')) {
    await db.prepare('DELETE FROM sessions WHERE id = ?').bind(token).run();
  }
  writeSessionCookie(c, '', 0);
  return c.json({ success: true });
});

app.post('/api/auth/change-password', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) {
    return c.json({ error: 'Password service is not configured.' }, 503);
  }
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const currentPassword = typeof body?.current_password === 'string' ? body.current_password : '';
  const newPassword = typeof body?.new_password === 'string' ? body.new_password : '';
  if (!newPassword || newPassword.length > 1024) {
    return c.json({ error: 'New password is required and must be 1024 characters or fewer.' }, 400);
  }
  const db = c.env.DB;
  const account = await db.prepare('SELECT password_hash, salt FROM users WHERE id = ?').bind(user.id).first();
  if (!account || !timingSafeEqual(await hashPassword(currentPassword, account.salt, c.env.APP_PEPPER), account.password_hash)) {
    return c.json({ error: 'Current password is incorrect.' }, 403);
  }
  const salt = generateSalt();
  const passwordHash = await hashPassword(newPassword, salt, c.env.APP_PEPPER);
  const sessionToken = readSessionCookie(c);
  await db.batch([
    db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').bind(passwordHash, salt, user.id),
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, sessionToken)
  ]);
  return c.json({ success: true });
});

app.post('/api/auth/passwordless', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) return c.json({ error: 'Password service is not configured.' }, 503);
  const body = await c.req.json().catch(() => ({}));
  const db = c.env.DB;
  const account = await db.prepare('SELECT password_hash, salt, passwordless FROM users WHERE id = ?').bind(user.id).first();
  if (!account) return c.json({ error: 'Account not found.' }, 404);

  if (body.enabled === true) {
    if (Number(account.passwordless) === 1) return c.json({ success: true, passwordless: true });
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || !timingSafeEqual(await hashPassword(password, account.salt, c.env.APP_PEPPER), account.password_hash)) {
      return c.json({ error: 'Enter your current password to switch to passkey-only sign-in.' }, 403);
    }
    const passkeys = await db.prepare('SELECT COUNT(*) AS count FROM user_passkeys WHERE user_id = ?').bind(user.id).first();
    if (Number(passkeys?.count) < 1) return c.json({ error: 'Add a passkey before removing password sign-in.' }, 400);
    const randomBytes = new Uint8Array(32);
    crypto.getRandomValues(randomBytes);
    const secretPassword = Array.from(randomBytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const salt = generateSalt();
    const passwordHash = await hashPassword(secretPassword, salt, c.env.APP_PEPPER);
    await db.batch([
      db.prepare('UPDATE users SET password_hash = ?, salt = ?, passwordless = 1 WHERE id = ?').bind(passwordHash, salt, user.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id)
    ]);
    writeSessionCookie(c, '', 0);
    return c.json({ success: true, passwordless: true, signedOut: true });
  }

  if (body.enabled === false) {
    if (Number(account.passwordless) !== 1) return c.json({ success: true, passwordless: false });
    if (user.authMethod !== 'passkey') return c.json({ error: 'Sign in with a passkey before adding password sign-in.' }, 403);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || password.length > 1024) return c.json({ error: 'Enter a new password of 1024 characters or fewer.' }, 400);
    const salt = generateSalt();
    const passwordHash = await hashPassword(password, salt, c.env.APP_PEPPER);
    await db.prepare('UPDATE users SET password_hash = ?, salt = ?, passwordless = 0 WHERE id = ?').bind(passwordHash, salt, user.id).run();
    return c.json({ success: true, passwordless: false });
  }
  return c.json({ error: 'Choose whether passkey-only sign-in should be enabled.' }, 400);
});

app.post('/api/admin/users', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (user.systemRole !== 'admin') return c.json({ error: 'System administrator access required' }, 403);

  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) {
    return c.json({ error: 'APP_PEPPER must be configured as a secret of at least 32 characters.' }, 503);
  }
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Invalid user payload' }, 400);

  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const systemRole = body.system_role === 'admin' ? 'admin' : 'user';
  if (!username || username.length > 80 || !name || name.length > 100) {
    return c.json({ error: 'Username (1–80 characters) and full name (1–100 characters) are required.' }, 400);
  }
  if (!password || password.length > 1024) {
    return c.json({ error: 'Password is required and must be 1024 characters or fewer.' }, 400);
  }

  const salt = generateSalt();
  const passwordHash = await hashPassword(password, salt, c.env.APP_PEPPER);
  const id = `usr-${generateSalt().slice(0, 12)}`;
  try {
    await c.env.DB.prepare(`
      INSERT INTO users (id, username, password_hash, salt, name, system_role)
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(id, username, passwordHash, salt, name, systemRole).run();
  } catch {
    return c.json({ error: 'That username is already in use.' }, 409);
  }
  return c.json({ id, username, name, system_role: systemRole }, 201);
});

app.get('/api/admin/users', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (user.systemRole !== 'admin') return c.json({ error: 'System administrator access required' }, 403);
  const { results } = await c.env.DB.prepare('SELECT id, username, name, system_role FROM users ORDER BY username ASC').all();
  return c.json((results || []).map(account => ({
    userId: account.id,
    username: account.username,
    name: account.name,
    systemRole: account.system_role || 'user',
  })));
});

app.put('/api/admin/users/:id/role', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (user.systemRole !== 'admin') return c.json({ error: 'System administrator access required' }, 403);

  const targetId = c.req.param('id');
  const target = await c.env.DB.prepare('SELECT id, system_role FROM users WHERE id = ?').bind(targetId).first();
  if (!target) return c.json({ error: 'User not found' }, 404);
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const systemRole = body?.system_role;
  if (!['admin', 'user'].includes(systemRole)) return c.json({ error: 'Role must be admin or user.' }, 400);

  if (target.system_role === 'admin' && systemRole !== 'admin') {
    const { count } = await c.env.DB.prepare("SELECT count(*) AS count FROM users WHERE system_role = 'admin'").first();
    if (Number(count) <= 1) return c.json({ error: 'The last system administrator cannot be demoted.' }, 409);
  }
  await c.env.DB.prepare('UPDATE users SET system_role = ? WHERE id = ?').bind(systemRole, targetId).run();
  return c.json({ success: true, userId: targetId, system_role: systemRole });
});

app.delete('/api/admin/users/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (user.systemRole !== 'admin') return c.json({ error: 'System administrator access required' }, 403);

  const targetId = c.req.param('id');
  if (targetId === user.id) return c.json({ error: 'You cannot remove your own account.' }, 400);
  const target = await c.env.DB.prepare('SELECT id, system_role FROM users WHERE id = ?').bind(targetId).first();
  if (!target) return c.json({ error: 'User not found' }, 404);
  if (target.system_role === 'admin') {
    const { count } = await c.env.DB.prepare("SELECT count(*) AS count FROM users WHERE system_role = 'admin'").first();
    if (Number(count) <= 1) return c.json({ error: 'The last system administrator cannot be removed.' }, 409);
  }
  await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(targetId).run();
  return c.json({ success: true });
});

app.delete('/api/auth/account', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (user.systemRole === 'admin') return c.json({ error: 'System administrator accounts must be removed by another administrator.' }, 403);
  if (typeof c.env.APP_PEPPER !== 'string' || c.env.APP_PEPPER.length < 32) return c.json({ error: 'Password service is not configured.' }, 503);
  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const password = typeof body?.password === 'string' ? body.password : '';
  const account = await c.env.DB.prepare('SELECT password_hash, salt FROM users WHERE id = ?').bind(user.id).first();
  if (!account || !password || !timingSafeEqual(await hashPassword(password, account.salt, c.env.APP_PEPPER), account.password_hash)) {
    return c.json({ error: 'Password is incorrect.' }, 403);
  }

  // Membership rows cascade with the account; only projects with no membership rows at all are orphaned.
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
    c.env.DB.prepare(`DELETE FROM projects WHERE NOT EXISTS (
      SELECT 1 FROM project_members pm WHERE pm.project_id = projects.id
    )`)
  ]);
  writeSessionCookie(c, '', 0);
  return c.json({ success: true });
});

// ----------------- Projects API (Filtered by user project membership) -----------------
app.get('/api/user/preferences', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const { results } = await c.env.DB.prepare('SELECT preference_key, preference_value FROM user_preferences WHERE user_id = ?')
    .bind(user.id).all();
  return c.json(Object.fromEntries((results || []).map(row => [row.preference_key, row.preference_value])));
});

app.put('/api/user/preferences/:key', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const key = c.req.param('key');
  if (!['default_project', 'project_order'].includes(key)) return c.json({ error: 'Unsupported preference' }, 400);
  const body = await c.req.json().catch(() => null);
  const value = body?.value;
  if (typeof value !== 'string' || value.length > 4000) return c.json({ error: 'Invalid preference value' }, 400);
  if (key === 'default_project' && value === '') {
    await c.env.DB.prepare('DELETE FROM user_preferences WHERE user_id = ? AND preference_key = ?').bind(user.id, key).run();
    return c.json({ success: true });
  }
  if (key === 'default_project') {
    const access = await getProjectAccessLevel(c.env.DB, value, user);
    if (!access || access === 'none') return c.json({ error: 'Project is not available to this account' }, 403);
  } else {
    let ids;
    try { ids = JSON.parse(value); } catch { return c.json({ error: 'Project order must be valid JSON' }, 400); }
    if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== 'string' || id.length > 100)) {
      return c.json({ error: 'Invalid project order' }, 400);
    }
    const allowed = await c.env.DB.prepare("SELECT project_id FROM project_members WHERE user_id = ? AND access_level != 'none'")
      .bind(user.id).all();
    const allowedIds = new Set((allowed.results || []).map(row => row.project_id));
    if (ids.some(id => !allowedIds.has(id)) || new Set(ids).size !== ids.length) return c.json({ error: 'Project order contains an unavailable project' }, 400);
  }
  await c.env.DB.prepare(`INSERT INTO user_preferences (user_id, preference_key, preference_value, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(user_id, preference_key)
    DO UPDATE SET preference_value = excluded.preference_value, updated_at = CURRENT_TIMESTAMP`)
    .bind(user.id, key, value).run();
  return c.json({ success: true });
});

app.get('/api/projects', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const query = db.prepare(`
    SELECT p.*, pm.access_level as user_access_level
    FROM projects p
    JOIN project_members pm ON p.id = pm.project_id
    WHERE pm.user_id = ? AND pm.access_level != 'none'
    ORDER BY p.created_at ASC
  `).bind(user.id);

  const { results } = await query.all();
  return c.json(results || []);
});

app.get('/api/admin/projects', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  if (user.systemRole !== 'admin') return c.json({ error: 'System administrator access required' }, 403);

  const { results } = await c.env.DB.prepare('SELECT id, name FROM projects ORDER BY name COLLATE NOCASE ASC').all();
  return c.json(results || []);
});

app.get('/api/permission-projects', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const query = user.systemRole === 'admin'
    ? c.env.DB.prepare("SELECT id, name, 'edit' AS user_access_level FROM projects ORDER BY name COLLATE NOCASE ASC")
    : c.env.DB.prepare(`
      SELECT p.id, p.name, pm.access_level AS user_access_level
      FROM projects p
      JOIN project_members pm ON pm.project_id = p.id
      WHERE pm.user_id = ? AND pm.access_level IN ('edit', 'creator')
      ORDER BY p.name COLLATE NOCASE ASC
    `).bind(user.id);
  const { results } = await query.all();
  return c.json(results || []);
});

app.post('/api/projects', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const body = await c.req.json();
  const id = 'proj-' + generateSalt().substring(0, 8);
  const name = sanitizeString(body.name || 'New Project', 100);
  const description = sanitizeString(body.description || '', 500);
  const color = sanitizeColor(body.color);
  const default_view = ['board', 'list', 'gantt', 'folder', 'time'].includes(body.default_view) ? body.default_view : 'folder';
  const nonWorkingDays = normalizeCalendarDays(body.non_working_days, [0, 6]);
  const holidays = normalizeHolidayDates(body.holidays, []);
  const projectDates = normalizeProjectDateRange(body.start_date, body.end_date);
  if (!projectDates.valid) return c.json({ error: projectDates.error }, 400);
  const statusOptions = body.status_options === undefined
    ? { todo: ['To do'], in_progress: ['Doing'], done: ['Finished'] }
    : normalizeStatusOptions(body.status_options);
  if (!statusOptions) return c.json({ error: 'Each status group must contain up to 20 non-empty labels of 60 characters or fewer.' }, 400);
  const graded = body.graded === true || body.graded === 1 || body.graded === '1' || body.graded === 'true' ? 1 : 0;
  const billingEnabled = body.billing_enabled === true || body.billing_enabled === 1 || body.billing_enabled === '1' || body.billing_enabled === 'true' ? 1 : 0;

  await db.batch([
    db.prepare('INSERT INTO projects (id, name, description, color, default_view, non_working_days_json, holidays_json, status_options_json, graded, billing_enabled, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, name, description, color, default_view, JSON.stringify(nonWorkingDays), JSON.stringify(holidays), JSON.stringify(statusOptions), graded, billingEnabled, projectDates.startDate, projectDates.endDate),
    db.prepare('INSERT INTO project_members (project_id, user_id, access_level) VALUES (?, ?, ?)').bind(id, user.id, 'creator')
  ]);

  return c.json({ id, name, description, color, default_view, graded, billing_enabled: billingEnabled, start_date: projectDates.startDate, end_date: projectDates.endDate, non_working_days_json: JSON.stringify(nonWorkingDays), holidays_json: JSON.stringify(holidays), status_options_json: JSON.stringify(statusOptions), user_access_level: 'creator' }, 201);
});

app.get('/api/projects/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);

  if (!verifyProjectPermission(access, 'view')) {
    return c.json({ error: 'Access denied: You do not have permissions for this project' }, 403);
  }

  const project = await db.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId).first();
  const memberPref = await db.prepare('SELECT default_view FROM project_members WHERE project_id = ? AND user_id = ?').bind(projectId, user.id).first();
  return c.json({ ...project, user_access_level: access, user_default_view: memberPref?.default_view || null });
});

app.put('/api/projects/:id/default-view', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) {
    return c.json({ error: 'Access denied' }, 403);
  }

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const requested = body?.default_view;
  const validViews = ['folder', 'board', 'list', 'gantt', 'time'];
  const userDefaultView = validViews.includes(requested) ? requested : null;

  await db.prepare(`
    INSERT INTO project_members (project_id, user_id, access_level, default_view)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(project_id, user_id) DO UPDATE SET default_view = excluded.default_view
  `).bind(projectId, user.id, access, userDefaultView).run();

  return c.json({ success: true, user_default_view: userDefaultView });
});

function projectTasksStatement(db, projectId) {
  // Aggregate relations in SQL so project views need one task query instead of per-task follow-ups.
  return db.prepare(`
    SELECT t.*, editor.name AS last_edited_by_name, editor.username AS last_edited_by_username,
      COALESCE((SELECT json_group_array(td.depends_on_task_id)
        FROM task_dependencies td WHERE td.task_id = t.id), '[]') AS dependencies_json,
      COALESCE((SELECT json_group_object(tcv.custom_field_id, tcv.value)
        FROM task_custom_values tcv WHERE tcv.task_id = t.id), '{}') AS custom_values_json,
      COALESCE((SELECT SUM(MAX(0, (julianday(COALESCE(te.ended_at, CURRENT_TIMESTAMP)) - julianday(te.started_at)) * 86400))
        FROM time_entries te WHERE te.task_id = t.id), 0) AS actual_seconds
    FROM tasks t
    LEFT JOIN users editor ON editor.id = t.last_edited_by
    WHERE t.project_id = ?
    ORDER BY CASE WHEN t.sort_order IS NULL THEN 1 ELSE 0 END,
      t.sort_order ASC, t.start_date ASC, t.created_at ASC
  `).bind(projectId);
}

function mapProjectTaskRows(rows = []) {
  return rows.map(task => {
    let dependencies = [];
    let customValues = {};
    try { dependencies = JSON.parse(task.dependencies_json || '[]'); } catch { }
    try { customValues = JSON.parse(task.custom_values_json || '{}'); } catch { }
    const { dependencies_json, custom_values_json, ...taskData } = task;
    return { ...taskData, dependencies, custom_values: customValues };
  });
}

function mapProjectFieldRows(rows = []) {
  return rows.map(field => {
    let options = [];
    try { options = JSON.parse(field.options_json || '[]'); } catch { }
    return { ...field, options };
  });
}

app.get('/api/projects/:id/workspace', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  // Check access before loading any project data; the browser's project list is not an authorization boundary.
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Access denied' }, 403);

  const results = await db.batch([
    db.prepare('SELECT * FROM projects WHERE id = ?').bind(projectId),
    db.prepare(`SELECT * FROM folders WHERE project_id = ?
      ORDER BY CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END, sort_order ASC, created_at ASC`).bind(projectId),
    db.prepare('SELECT * FROM custom_fields WHERE project_id = ? ORDER BY created_at ASC').bind(projectId),
    projectTasksStatement(db, projectId)
  ]);
  const project = results[0]?.results?.[0];
  if (!project) return c.json({ error: 'Project not found' }, 404);

  return c.json({
    project: { ...project, user_access_level: access },
    folders: results[1]?.results || [],
    customFields: mapProjectFieldRows(results[2]?.results || []),
    tasks: mapProjectTaskRows(results[3]?.results || [])
  });
});

app.put('/api/projects/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const access = await getProjectAccessLevel(db, id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Unauthorized: Requires edit access on project' }, 403);

  const body = await c.req.json();
  const name = sanitizeString(body.name || 'Project', 100);
  const description = sanitizeString(body.description || '', 500);
  const color = sanitizeColor(body.color);
  const existingProject = await db.prepare('SELECT default_view, non_working_days_json, holidays_json, status_options_json, graded, billing_enabled, start_date, end_date FROM projects WHERE id = ?').bind(id).first();
  if (!existingProject) return c.json({ error: 'Project not found' }, 404);
  const canEditProjectDefaultView = user.systemRole === 'admin' || access === 'creator';
  const default_view = canEditProjectDefaultView && ['board', 'list', 'gantt', 'folder', 'time'].includes(body.default_view)
    ? body.default_view
    : (existingProject.default_view || 'folder');
  let existingDays = [0, 6];
  let existingHolidays = [];
  try { existingDays = JSON.parse(existingProject.non_working_days_json || '[0,6]'); } catch { }
  try { existingHolidays = JSON.parse(existingProject.holidays_json || '[]'); } catch { }
  const nonWorkingDays = normalizeCalendarDays(body.non_working_days, existingDays);
  const holidays = normalizeHolidayDates(body.holidays, existingHolidays);
  const projectDates = normalizeProjectDateRange(body.start_date === undefined ? existingProject.start_date : body.start_date, body.end_date === undefined ? existingProject.end_date : body.end_date);
  if (!projectDates.valid) return c.json({ error: projectDates.error }, 400);
  let existingStatusOptions;
  try { existingStatusOptions = JSON.parse(existingProject.status_options_json || '{"todo":[],"in_progress":[],"done":[]}'); } catch { existingStatusOptions = { todo: [], in_progress: [], done: [] }; }
  const cleanedStatusOptions = normalizeStatusOptions(body.status_options === undefined ? existingStatusOptions : body.status_options);
  if (!cleanedStatusOptions) {
    return c.json({ error: 'Each status group must contain up to 20 non-empty labels of 60 characters or fewer.' }, 400);
  }
  const graded = body.graded === undefined
    ? Number(existingProject.graded) || 0
    : body.graded === true || body.graded === 1 || body.graded === '1' || body.graded === 'true' ? 1 : 0;
  const billingEnabled = body.billing_enabled === undefined
    ? Number(existingProject.billing_enabled) || 0
    : body.billing_enabled === true || body.billing_enabled === 1 || body.billing_enabled === '1' || body.billing_enabled === 'true' ? 1 : 0;

  await db.prepare(`UPDATE projects
    SET name = ?, description = ?, color = ?, default_view = ?, non_working_days_json = ?, holidays_json = ?, status_options_json = ?, graded = ?, billing_enabled = ?, start_date = ?, end_date = ?
    WHERE id = ?`).bind(
    name, description, color, default_view, JSON.stringify(nonWorkingDays), JSON.stringify(holidays), JSON.stringify(cleanedStatusOptions), graded, billingEnabled, projectDates.startDate, projectDates.endDate, id
  ).run();
  return c.json({ success: true });
});

app.delete('/api/projects/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const access = await getProjectAccessLevel(db, id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Unauthorized: Requires edit access on project' }, 403);

  await db.prepare('DELETE FROM projects WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

// ----------------- Project Members & Permissions API -----------------
app.get('/api/projects/:id/members', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const isAdmin = user.systemRole === 'admin';
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!isAdmin && !verifyProjectPermission(access, 'edit')) return c.json({ error: 'Project edit access required' }, 403);
  const project = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first();
  if (!project) return c.json({ error: 'Project not found' }, 404);

  const { results: users } = await db.prepare('SELECT id, username, name, system_role FROM users ORDER BY username ASC').all();
  const { results: members } = await db.prepare('SELECT user_id, access_level FROM project_members WHERE project_id = ?').bind(projectId).all();

  const memberMap = new Map((members || []).map(m => [m.user_id, m.access_level]));

  const response = (users || []).map(u => ({
    userId: u.id,
    username: u.username,
    name: u.name,
    systemRole: u.system_role || 'user',
    accessLevel: memberMap.get(u.id) || 'none'
  })).filter(member => isAdmin || access === 'creator' || member.accessLevel !== 'none');

  return c.json(response);
});

app.post('/api/projects/:id/viewers', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const isAdmin = user.systemRole === 'admin';
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!isAdmin && !verifyProjectPermission(access, 'edit')) return c.json({ error: 'Project edit access required' }, 403);
  const project = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first();
  if (!project) return c.json({ error: 'Project not found' }, 404);

  const { username: rawUsername } = await c.req.json();
  const username = sanitizeString(rawUsername, 80);
  if (!username) return c.json({ error: 'Enter a username.' }, 400);
  const target = await db.prepare('SELECT id, username, name, system_role FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();
  if (!target) return c.json({ error: 'No account exists with that username.' }, 404);
  if (!isAdmin && target.system_role === 'admin') return c.json({ error: 'System administrators retain global edit access and cannot be managed as viewers.' }, 403);

  const current = await db.prepare('SELECT access_level FROM project_members WHERE project_id = ? AND user_id = ?').bind(projectId, target.id).first();
  if (!isAdmin && current?.access_level === 'creator') {
    return c.json({ error: 'Only a system administrator can change creator access.' }, 403);
  }
  if (current?.access_level === 'edit') return c.json({ error: 'That user is already an editor. Editors cannot change editor access.' }, 403);
  if (current?.access_level === 'view') return c.json({ error: 'That user already has view access.' }, 409);

  await db.prepare(`
    INSERT OR REPLACE INTO project_members (project_id, user_id, access_level)
    VALUES (?, ?, 'view')
  `).bind(projectId, target.id).run();

  return c.json({ success: true, user: { userId: target.id, username: target.username, name: target.name, systemRole: target.system_role || 'user', accessLevel: 'view' } });
});

app.post('/api/projects/:id/members', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const isAdmin = user.systemRole === 'admin';
  const projectAccess = await getProjectAccessLevel(db, projectId, user);
  if (!isAdmin && projectAccess !== 'creator') return c.json({ error: 'Project creator access required' }, 403);
  const project = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first();
  if (!project) return c.json({ error: 'Project not found' }, 404);

  const body = await c.req.json();
  const username = sanitizeString(body.username || '', 80);
  const accessLevel = body.access_level;
  const allowedLevels = isAdmin ? ['none', 'view', 'edit', 'creator'] : ['none', 'view', 'edit'];
  if (!username) return c.json({ error: 'Enter a username.' }, 400);
  if (!allowedLevels.includes(accessLevel)) return c.json({ error: 'Choose a valid project access level.' }, 400);

  const target = await db.prepare('SELECT id, username, name, system_role FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();
  if (!target) return c.json({ error: 'No account exists with that username.' }, 404);
  if (!isAdmin && target.system_role === 'admin') {
    return c.json({ error: 'System administrators retain global access and cannot be managed by a project creator.' }, 403);
  }
  const current = await db.prepare('SELECT access_level FROM project_members WHERE project_id = ? AND user_id = ?').bind(projectId, target.id).first();
  if (!isAdmin && current?.access_level === 'creator') {
    return c.json({ error: 'Only a system administrator can change creator access.' }, 403);
  }

  await db.prepare(`
    INSERT INTO project_members (project_id, user_id, access_level) VALUES (?, ?, ?)
    ON CONFLICT(project_id, user_id) DO UPDATE SET access_level = excluded.access_level
  `).bind(projectId, target.id, accessLevel).run();
  return c.json({ success: true, projectId, user: { userId: target.id, username: target.username, name: target.name }, access_level: accessLevel });
});

app.put('/api/projects/:id/members/:userId', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const targetUserId = c.req.param('userId');
  const isAdmin = user.systemRole === 'admin';

  const project = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first();
  if (!project) return c.json({ error: 'Project not found' }, 404);
  const target = await db.prepare('SELECT id, system_role FROM users WHERE id = ?').bind(targetUserId).first();
  if (!target) return c.json({ error: 'User not found' }, 404);

  const { access_level } = await c.req.json();
  if (!['none', 'view', 'edit', 'creator'].includes(access_level)) {
    return c.json({ error: 'Invalid access level. Must be none, view, edit, or creator.' }, 400);
  }

  if (!isAdmin) {
    const projectAccess = await getProjectAccessLevel(db, projectId, user);
    if (!verifyProjectPermission(projectAccess, 'edit')) return c.json({ error: 'Project edit access required' }, 403);
    const current = await db.prepare('SELECT access_level FROM project_members WHERE project_id = ? AND user_id = ?').bind(projectId, targetUserId).first();
    if (target.system_role === 'admin' || current?.access_level === 'creator') {
      return c.json({ error: 'Only a system administrator can change system administrator or creator access.' }, 403);
    }
    if (projectAccess === 'creator') {
      if (access_level === 'creator') return c.json({ error: 'Only a system administrator can assign creator access.' }, 403);
    } else if (current?.access_level !== 'view' || access_level !== 'none') {
      return c.json({ error: 'Editors may only remove view access from existing viewers.' }, 403);
    }
  }

  await db.prepare(`
    INSERT OR REPLACE INTO project_members (project_id, user_id, access_level)
    VALUES (?, ?, ?)
  `).bind(projectId, targetUserId, access_level).run();
  if (access_level === 'view' || access_level === 'none') {
    await db.prepare('DELETE FROM project_member_rates WHERE project_id = ? AND user_id = ?').bind(projectId, targetUserId).run();
  }

  return c.json({ success: true, projectId, targetUserId, access_level });
});

// ----------------- Folders & Nested Subfolders API -----------------
app.get('/api/projects/:id/folders', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Access denied' }, 403);

  const { results } = await db.prepare(`
    SELECT * FROM folders WHERE project_id = ?
    ORDER BY CASE WHEN sort_order IS NULL THEN 1 ELSE 0 END, sort_order ASC, created_at ASC
  `).bind(projectId).all();
  return c.json(results || []);
});

app.patch('/api/projects/:id/folders/order', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const parentId = body?.parent_id || null;
  const folderIds = body?.folder_ids;
  if (!Array.isArray(folderIds) || folderIds.length === 0 || folderIds.some(id => typeof id !== 'string' || !id)
    || new Set(folderIds).size !== folderIds.length) {
    return c.json({ error: 'folder_ids must be a non-empty array of unique folder IDs.' }, 400);
  }

  const { results: projectFolders } = await db.prepare('SELECT id, parent_id FROM folders WHERE project_id = ?').bind(projectId).all();
  const existingIds = new Set((projectFolders || []).filter(folder => (folder.parent_id || null) === parentId).map(folder => folder.id));
  if (parentId && !(projectFolders || []).some(folder => folder.id === parentId)) {
    return c.json({ error: 'Parent folder must belong to this project.' }, 400);
  }
  if (folderIds.length !== existingIds.size || folderIds.some(id => !existingIds.has(id))) {
    return c.json({ error: 'folder_ids must include every sibling folder exactly once.' }, 400);
  }

  await db.batch(folderIds.map((id, index) => db.prepare(
    'UPDATE folders SET sort_order = ? WHERE id = ? AND project_id = ?'
  ).bind(index, id, projectId)));
  return c.json({ success: true });
});

app.post('/api/projects/:id/folders', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const body = await c.req.json();
  const id = 'fld-' + generateSalt().substring(0, 8);
  const name = sanitizeString(body.name || 'New Folder', 100);
  const parent_id = body.parent_id ? String(body.parent_id) : null;
  const description = sanitizeString(body.description || '', 500);
  const projectSettings = await db.prepare('SELECT color, graded FROM projects WHERE id = ?').bind(projectId).first();
  const color = sanitizeColor(body.color, projectSettings?.color || '#38d8aa');
  const requestedWeight = Number(body.weight_percent);
  const weight_percent = Number.isFinite(requestedWeight) ? Math.max(0, requestedWeight) : 0;
  const requestedDropLowest = Number(body.drop_lowest_count);
  const drop_lowest_count = Number.isFinite(requestedDropLowest) ? Math.max(0, Math.floor(requestedDropLowest)) : 0;
  const requestedDropHighest = Number(body.drop_highest_count);
  const drop_highest_count = Number.isFinite(requestedDropHighest) ? Math.max(0, Math.floor(requestedDropHighest)) : 0;
  const target_grade = Number(body.target_grade) || 100;
  const bonus_cap_enabled = body.bonus_cap_enabled === true || body.bonus_cap_enabled === 1
    || body.bonus_cap_enabled === '1' || body.bonus_cap_enabled === 'true' ? 1 : 0;
  const grade_enabled = body.grade_enabled === undefined
    ? Number(projectSettings?.graded) || 0
    : body.grade_enabled === true || body.grade_enabled === 1 || body.grade_enabled === '1' || body.grade_enabled === 'true' ? 1 : 0;

  await db.prepare(`
    INSERT INTO folders (id, project_id, parent_id, name, description, color, weight_percent, drop_lowest_count, drop_highest_count, target_grade, bonus_cap_enabled, grade_enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(id, projectId, parent_id, name, description, color, weight_percent, drop_lowest_count, drop_highest_count, target_grade, bonus_cap_enabled, grade_enabled).run();

  return c.json({ id, project_id: projectId, parent_id, name, description, color, weight_percent, drop_lowest_count, drop_highest_count, target_grade, bonus_cap_enabled, grade_enabled }, 201);
});

app.put('/api/folders/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const folder = await db.prepare('SELECT project_id, parent_id, color, bonus_cap_enabled, grade_enabled FROM folders WHERE id = ?').bind(id).first();
  if (!folder) return c.json({ error: 'Folder not found' }, 404);

  const access = await getProjectAccessLevel(db, folder.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const body = await c.req.json();
  const name = sanitizeString(body.name || 'Folder', 100);
  const parent_id = body.parent_id ? String(body.parent_id) : null;
  const description = sanitizeString(body.description || '', 500);
  const projectColor = await db.prepare('SELECT color FROM projects WHERE id = ?').bind(folder.project_id).first();
  const color = sanitizeColor(body.color, folder.color || projectColor?.color || '#38d8aa');
  const requestedWeight = Number(body.weight_percent);
  const weight_percent = Number.isFinite(requestedWeight) ? Math.max(0, requestedWeight) : 0;
  const requestedDropLowest = Number(body.drop_lowest_count);
  const drop_lowest_count = Number.isFinite(requestedDropLowest) ? Math.max(0, Math.floor(requestedDropLowest)) : 0;
  const requestedDropHighest = Number(body.drop_highest_count);
  const drop_highest_count = Number.isFinite(requestedDropHighest) ? Math.max(0, Math.floor(requestedDropHighest)) : 0;
  const target_grade = Number(body.target_grade) || 100;
  const bonus_cap_enabled = body.bonus_cap_enabled === undefined
    ? Number(folder.bonus_cap_enabled) || 0
    : body.bonus_cap_enabled === true || body.bonus_cap_enabled === 1
      || body.bonus_cap_enabled === '1' || body.bonus_cap_enabled === 'true' ? 1 : 0;
  const grade_enabled = body.grade_enabled === undefined
    ? Number(folder.grade_enabled) || 0
    : body.grade_enabled === true || body.grade_enabled === 1 || body.grade_enabled === '1' || body.grade_enabled === 'true' ? 1 : 0;

  if (parent_id === id) {
    return c.json({ error: 'A folder cannot be its own parent' }, 400);
  }

  // Guard against circular ancestry (e.g. making a grandparent a child of its own grandchild)
  if (parent_id) {
    let check = parent_id;
    const visited = new Set([id]);
    while (check) {
      if (visited.has(check)) {
        return c.json({ error: 'Circular folder nesting detected' }, 400);
      }
      visited.add(check);
      const row = await db.prepare('SELECT parent_id FROM folders WHERE id = ?').bind(check).first();
      check = row?.parent_id || null;
    }
  }

  await db.prepare(`
    UPDATE folders
    SET name = ?, parent_id = ?, description = ?, color = ?, weight_percent = ?, drop_lowest_count = ?, drop_highest_count = ?, target_grade = ?, bonus_cap_enabled = ?, grade_enabled = ?,
        sort_order = CASE WHEN parent_id IS NOT ? THEN NULL ELSE sort_order END
    WHERE id = ?
  `).bind(name, parent_id, description, color, weight_percent, drop_lowest_count, drop_highest_count, target_grade, bonus_cap_enabled, grade_enabled, parent_id, id).run();

  return c.json({ success: true });
});

app.delete('/api/folders/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const folder = await db.prepare('SELECT project_id FROM folders WHERE id = ?').bind(id).first();
  if (!folder) return c.json({ error: 'Folder not found' }, 404);

  const access = await getProjectAccessLevel(db, folder.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const { results: allFolders } = await db.prepare('SELECT id, parent_id FROM folders WHERE project_id = ?').bind(folder.project_id).all();
  const childrenByParent = new Map();
  for (const row of allFolders || []) {
    const parent = row.parent_id || '';
    if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
    childrenByParent.get(parent).push(row.id);
  }
  const subtree = [];
  const pending = [id];
  while (pending.length) {
    const folderId = pending.pop();
    subtree.push(folderId);
    pending.push(...(childrenByParent.get(folderId) || []));
  }
  await db.batch(subtree.map(folderId => db.prepare('DELETE FROM folders WHERE id = ?').bind(folderId)));
  return c.json({ success: true });
});

// ----------------- Custom Fields API Routes -----------------
app.get('/api/projects/:id/fields', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Access denied' }, 403);

  const { results } = await db.prepare('SELECT * FROM custom_fields WHERE project_id = ? ORDER BY created_at ASC').bind(projectId).all();
  return c.json((results || []).map(f => ({ ...f, options: JSON.parse(f.options_json || '[]') })));
});

app.post('/api/projects/:id/fields', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const body = await c.req.json();
  const id = 'cf-' + generateSalt().substring(0, 8);
  const name = sanitizeString(body.name || '', 100);
  const field_type = ['text', 'number', 'select', 'date', 'checkbox'].includes(body.field_type) ? body.field_type : 'text';
  const cleanOptions = Array.isArray(body.options) ? body.options.map(opt => sanitizeString(String(opt), 100)).filter(Boolean) : [];
  const optionsJson = JSON.stringify(cleanOptions);

  await db.prepare('INSERT INTO custom_fields (id, project_id, name, field_type, options_json) VALUES (?, ?, ?, ?, ?)').bind(
    id, projectId, name, field_type, optionsJson
  ).run();

  return c.json({ id, project_id: projectId, name, field_type, options: cleanOptions }, 201);
});

app.put('/api/fields/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const field = await db.prepare('SELECT project_id FROM custom_fields WHERE id = ?').bind(id).first();
  if (!field) return c.json({ error: 'Field not found' }, 404);

  const access = await getProjectAccessLevel(db, field.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const body = await c.req.json();
  const name = sanitizeString(body.name || '', 100);
  const field_type = ['text', 'number', 'select', 'date', 'checkbox'].includes(body.field_type) ? body.field_type : 'text';
  const cleanOptions = Array.isArray(body.options) ? body.options.map(opt => sanitizeString(String(opt), 100)).filter(Boolean) : [];
  const optionsJson = JSON.stringify(cleanOptions);

  await db.prepare('UPDATE custom_fields SET name = ?, field_type = ?, options_json = ? WHERE id = ?').bind(
    name, field_type, optionsJson, id
  ).run();

  return c.json({ success: true });
});

app.delete('/api/fields/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const field = await db.prepare('SELECT project_id FROM custom_fields WHERE id = ?').bind(id).first();
  if (!field) return c.json({ error: 'Field not found' }, 404);

  const access = await getProjectAccessLevel(db, field.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  await db.prepare('DELETE FROM custom_fields WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

// ----------------- Tasks API Routes -----------------
app.get('/api/projects/:id/time-entries', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(c.env.DB, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const since = c.req.query('since');
  const sinceClause = since ? ' AND COALESCE(e.updated_at, e.created_at, e.started_at) > ?' : '';
  const stmt = c.env.DB.prepare(`SELECT e.*, COALESCE(e.folder_id, t.folder_id) AS resolved_folder_id,
    u.name AS user_name, creator.name AS created_by_name,
    editor.name AS edited_by_name, t.title AS task_title,
    COALESCE(f.name, tf.name) AS folder_name, COALESCE(f.color, tf.color) AS folder_color
    FROM time_entries e JOIN users u ON u.id = e.user_id
    LEFT JOIN users creator ON creator.id = e.created_by LEFT JOIN users editor ON editor.id = e.edited_by
    LEFT JOIN tasks t ON t.id = e.task_id LEFT JOIN folders f ON f.id = e.folder_id
    LEFT JOIN folders tf ON tf.id = t.folder_id
    WHERE e.project_id = ?${sinceClause} ORDER BY e.started_at DESC LIMIT 500`);
  const { results } = await (since ? stmt.bind(projectId, since) : stmt.bind(projectId)).all();
  return c.json(results || []);
});

app.get('/api/projects/:id/time-entries/running', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(c.env.DB, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const { results } = await c.env.DB.prepare(`SELECT id, title, started_at FROM time_entries
    WHERE project_id = ? AND user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 5`).bind(projectId, user.id).all();
  return c.json(results || []);
});

app.get('/api/projects/:id/time-entries/running-tasks', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), access = await getProjectAccessLevel(c.env.DB, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const { results } = await c.env.DB.prepare(`SELECT task_id, started_at FROM time_entries
    WHERE project_id = ? AND task_id IS NOT NULL AND ended_at IS NULL`).bind(projectId).all();
  return c.json(results || []);
});

app.post('/api/projects/:id/time-entries', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);
  const body = await c.req.json().catch(() => null);
  const startedAt = typeof body?.started_at === 'string' ? Date.parse(body.started_at) : NaN;
  const endedAt = body?.ended_at == null ? null : Date.parse(body.ended_at);
  if (!Number.isFinite(startedAt) || (endedAt !== null && (!Number.isFinite(endedAt) || endedAt < startedAt))) return c.json({ error: 'Valid start and end times are required' }, 400);
  const assignedUser = typeof body.user_id === 'string' ? body.user_id : user.id;
  const member = await db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND access_level != 'none'").bind(projectId, assignedUser).first();
  if (!member) return c.json({ error: 'Time entries can only be assigned to project members' }, 400);
  if (body.ended_at == null && await db.prepare('SELECT 1 FROM time_entries WHERE project_id = ? AND user_id = ? AND ended_at IS NULL LIMIT 1').bind(projectId, assignedUser).first()) {
    return c.json({ error: 'This person already has a running timer in this project' }, 409);
  }
  const taskId = body.task_id || null;
  let folderId = body.folder_id || null;
  if (taskId) {
    const task = await db.prepare('SELECT id, folder_id FROM tasks WHERE id = ? AND project_id = ?').bind(taskId, projectId).first();
    if (!task || (folderId && task.folder_id !== folderId)) return c.json({ error: 'Task or folder does not belong to this project' }, 400);
    folderId ||= task.folder_id;
  }
  if (folderId && !await db.prepare('SELECT 1 FROM folders WHERE id = ? AND project_id = ?').bind(folderId, projectId).first()) return c.json({ error: 'Folder does not belong to this project' }, 400);
  const id = crypto.randomUUID();
  const billable = body.billable === undefined ? 1 : (body.billable ? 1 : 0);
  await db.prepare(`INSERT INTO time_entries (id, project_id, user_id, task_id, folder_id, title, notes, tags, started_at, ended_at, billable, created_by, edited_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, projectId, assignedUser, taskId, folderId, sanitizeString(body.title || '', 200), sanitizeString(body.notes || '', 4000), sanitizeString(body.tags || '', 500),
      new Date(startedAt).toISOString(), endedAt === null ? null : new Date(endedAt).toISOString(), billable, user.id, user.id).run();
  return c.json({ id }, 201);
});

app.post('/api/projects/:id/time-entries/import', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);
  const body = await c.req.json().catch(() => null);
  if (!Array.isArray(body?.entries) || body.entries.length > 200) return c.json({ error: 'Import up to 200 entries at a time' }, 400);
  const folderRows = await db.prepare('SELECT id FROM folders WHERE project_id = ?').bind(projectId).all();
  const taskRows = await db.prepare('SELECT id, folder_id FROM tasks WHERE project_id = ?').bind(projectId).all();
  const folderIds = new Set((folderRows.results || []).map(row => row.id));
  const taskMap = new Map((taskRows.results || []).map(row => [row.id, row.folder_id]));
  const statements = [];
  for (const item of body.entries) {
    const start = Date.parse(item.started_at), end = item.ended_at ? Date.parse(item.ended_at) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return c.json({ error: 'Every imported row needs valid start and end times' }, 400);
    const taskId = item.task_id || null;
    let folderId = item.folder_id || null;
    if (taskId && (!taskMap.has(taskId) || (folderId && taskMap.get(taskId) !== folderId))) return c.json({ error: 'Imported task or folder does not match this project' }, 400);
    if (taskId) folderId ||= taskMap.get(taskId);
    if (folderId && !folderIds.has(folderId)) return c.json({ error: 'Imported folder does not belong to this project' }, 400);
    statements.push(db.prepare(`INSERT INTO time_entries (id, project_id, user_id, task_id, folder_id, title, notes, tags, started_at, ended_at, billable, created_by, edited_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), projectId, user.id, taskId, folderId, sanitizeString(item.title || '', 200), sanitizeString(item.notes || '', 4000), sanitizeString(item.tags || '', 500), new Date(start).toISOString(), new Date(end).toISOString(), item.billable === 0 || item.billable === false ? 0 : 1, user.id, user.id));
  }
  if (statements.length) await db.batch(statements);
  return c.json({ imported: statements.length }, 201);
});

app.put('/api/time-entries/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id');
  const entry = await db.prepare('SELECT * FROM time_entries WHERE id = ?').bind(id).first();
  if (!entry) return c.json({ error: 'Time entry not found' }, 404);
  const access = await getProjectAccessLevel(db, entry.project_id, user);
  const canEditAnyEntry = verifyProjectPermission(access, 'edit');
  if (!canEditAnyEntry && (entry.user_id !== user.id || !verifyProjectPermission(access, 'view'))) return c.json({ error: 'You can only edit your own time entries.' }, 403);
  const body = await c.req.json().catch(() => null);
  const startedAt = Date.parse(body?.started_at || entry.started_at);
  const endedAt = body?.ended_at == null ? null : Date.parse(body.ended_at);
  if (!Number.isFinite(startedAt) || (endedAt !== null && (!Number.isFinite(endedAt) || endedAt < startedAt))) return c.json({ error: 'Valid start and end times are required' }, 400);
  const userId = body.user_id || entry.user_id;
  if (!canEditAnyEntry && userId !== user.id) return c.json({ error: 'You can only assign your own time entries.' }, 403);
  if (!await db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND access_level != 'none'").bind(entry.project_id, userId).first()) return c.json({ error: 'User is not a project member' }, 400);
  if (endedAt === null && await db.prepare('SELECT 1 FROM time_entries WHERE project_id = ? AND user_id = ? AND ended_at IS NULL AND id != ? LIMIT 1').bind(entry.project_id, userId, id).first()) {
    return c.json({ error: 'This person already has a running timer in this project' }, 409);
  }
  const taskId = body.task_id === undefined ? entry.task_id : (body.task_id || null);
  let folderId = body.folder_id === undefined ? entry.folder_id : (body.folder_id || null);
  if (taskId) {
    const task = await db.prepare('SELECT folder_id FROM tasks WHERE id = ? AND project_id = ?').bind(taskId, entry.project_id).first();
    if (!task || (folderId && task.folder_id !== folderId)) return c.json({ error: 'Task or folder does not belong to this project' }, 400);
    folderId ||= task.folder_id;
  }
  if (folderId && !await db.prepare('SELECT 1 FROM folders WHERE id = ? AND project_id = ?').bind(folderId, entry.project_id).first()) return c.json({ error: 'Folder does not belong to this project' }, 400);
  await db.prepare(`UPDATE time_entries SET user_id = ?, task_id = ?, folder_id = ?, title = ?, notes = ?, tags = ?, started_at = ?, ended_at = ?, billable = ?, edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .bind(userId, taskId, folderId, sanitizeString(body.title ?? entry.title, 200), sanitizeString(body.notes ?? entry.notes, 4000), sanitizeString(body.tags ?? entry.tags ?? '', 500),
      new Date(startedAt).toISOString(), endedAt === null ? null : new Date(endedAt).toISOString(), body.billable === undefined ? (entry.billable ?? 1) : (body.billable ? 1 : 0), user.id, id).run();
  return c.json({ success: true });
});

app.delete('/api/time-entries/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const entry = await c.env.DB.prepare('SELECT project_id, schedule_assignment_id FROM time_entries WHERE id = ?').bind(c.req.param('id')).first();
  if (!entry) return c.json({ error: 'Time entry not found' }, 404);
  const access = await getProjectAccessLevel(c.env.DB, entry.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);
  if (entry.schedule_assignment_id) {
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM time_entries WHERE id = ?').bind(c.req.param('id')),
      c.env.DB.prepare(`UPDATE project_schedule_assignments SET time_entry_id = NULL, completed_at = NULL, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(user.id, entry.schedule_assignment_id)
    ]);
  } else await c.env.DB.prepare('DELETE FROM time_entries WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ success: true });
});

app.get('/api/projects/:id/billing', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const projectSettings = await db.prepare('SELECT billing_enabled FROM projects WHERE id = ?').bind(projectId).first();
  if (!Number(projectSettings?.billing_enabled)) return c.json({ enabled: false, currency: 'USD', rates: [], expenses: [], billedTime: [] });
  const canViewRates = ['edit', 'creator'].includes(access);
  const results = await db.batch([
    db.prepare('SELECT currency FROM project_billing_settings WHERE project_id = ?').bind(projectId),
    db.prepare(`SELECT r.user_id, r.hourly_rate, u.name FROM project_member_rates r JOIN users u ON u.id = r.user_id
      JOIN project_members pmem ON pmem.project_id = r.project_id AND pmem.user_id = r.user_id
      WHERE r.project_id = ? AND pmem.access_level IN ('edit', 'creator')`).bind(projectId),
    db.prepare(`SELECT e.*, u.name AS person_name FROM project_expenses e JOIN users u ON u.id = e.user_id WHERE e.project_id = ? ORDER BY e.incurred_on DESC LIMIT 1000`).bind(projectId),
    db.prepare(`SELECT te.*, ${canViewRates ? 'pm.hourly_rate' : 'NULL AS hourly_rate'}, CASE WHEN ${canViewRates ? 'te.billable = 1' : '0'} THEN MAX(0, julianday(COALESCE(te.ended_at, CURRENT_TIMESTAMP)) - julianday(te.started_at)) * 86400 / 3600 * COALESCE(pm.hourly_rate, 0) ELSE 0 END AS amount
      FROM time_entries te JOIN project_members pmem ON pmem.project_id = te.project_id AND pmem.user_id = te.user_id
      LEFT JOIN project_member_rates pm ON pm.project_id = te.project_id AND pm.user_id = te.user_id AND pmem.access_level IN ('edit', 'creator')
      WHERE te.project_id = ?`).bind(projectId)
  ]);
  return c.json({ enabled: true, currency: results[0]?.results?.[0]?.currency || 'USD', rates: canViewRates ? (results[1]?.results || []) : [], expenses: results[2]?.results || [], billedTime: results[3]?.results || [] });
});

app.put('/api/projects/:id/billing', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  const projectSettings = await db.prepare('SELECT billing_enabled FROM projects WHERE id = ?').bind(projectId).first();
  if (!Number(projectSettings?.billing_enabled)) return c.json({ error: 'Enable Billing in Project Settings first.' }, 400);
  const body = await c.req.json().catch(() => null);
  const currency = typeof body?.currency === 'string' && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null;
  if (!currency || !Array.isArray(body.rates) || body.rates.length > 200) return c.json({ error: 'Provide a three-letter currency and a list of member rates.' }, 400);
  const existingCurrency = await db.prepare('SELECT currency FROM project_billing_settings WHERE project_id = ?').bind(projectId).first();
  if (existingCurrency && existingCurrency.currency !== currency && await db.prepare('SELECT 1 FROM project_expenses WHERE project_id = ? LIMIT 1').bind(projectId).first()) {
    return c.json({ error: 'Project currency cannot be changed after expenses have been recorded.' }, 400);
  }
  const members = await db.prepare('SELECT user_id, access_level FROM project_members WHERE project_id = ?').bind(projectId).all();
  const memberIds = new Set((members.results || []).filter(row => row.access_level !== 'none').map(row => row.user_id));
  const billableMemberIds = new Set((members.results || []).filter(row => ['edit', 'creator'].includes(row.access_level)).map(row => row.user_id));
  const statements = [db.prepare(`INSERT INTO project_billing_settings (project_id, currency) VALUES (?, ?)
    ON CONFLICT(project_id) DO UPDATE SET currency = excluded.currency`).bind(projectId, currency)];
  for (const rate of body.rates) {
    const amount = Number(rate.hourly_rate);
    if (!memberIds.has(rate.user_id) || !billableMemberIds.has(rate.user_id) || !Number.isFinite(amount) || amount < 0) return c.json({ error: 'Rates may only be set for non-viewer project members and must be valid non-negative amounts.' }, 400);
    statements.push(db.prepare(`INSERT INTO project_member_rates (project_id, user_id, hourly_rate, updated_by, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(project_id, user_id) DO UPDATE SET hourly_rate = excluded.hourly_rate, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
      .bind(projectId, rate.user_id, amount, user.id));
  }
  for (const member of (members.results || []).filter(row => !billableMemberIds.has(row.user_id))) {
    statements.push(db.prepare('DELETE FROM project_member_rates WHERE project_id = ? AND user_id = ?').bind(projectId, member.user_id));
  }
  await db.batch(statements);
  return c.json({ success: true });
});

app.get('/api/projects/:id/budgets', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const projectSettings = await db.prepare('SELECT billing_enabled FROM projects WHERE id = ?').bind(projectId).first();
  if (!Number(projectSettings?.billing_enabled)) return c.json({ error: 'Billing is not enabled for this project.' }, 403);
  const results = await db.batch([
    db.prepare('SELECT budget_amount FROM project_budget_settings WHERE project_id = ?').bind(projectId),
    db.prepare(`SELECT b.folder_id, b.budget_amount, f.name, f.parent_id FROM folder_budgets b
      JOIN folders f ON f.id = b.folder_id WHERE b.project_id = ? ORDER BY f.name`).bind(projectId)
  ]);
  return c.json({ project_budget: results[0]?.results?.[0]?.budget_amount ?? 0, folders: results[1]?.results || [] });
});

app.put('/api/projects/:id/budgets', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  const projectSettings = await db.prepare('SELECT billing_enabled FROM projects WHERE id = ?').bind(projectId).first();
  if (!Number(projectSettings?.billing_enabled)) return c.json({ error: 'Enable Billing in Project Settings first.' }, 400);
  const body = await c.req.json().catch(() => null), projectBudget = Number(body?.project_budget);
  if (!Number.isFinite(projectBudget) || projectBudget < 0 || projectBudget > 1000000000 || !Array.isArray(body?.folders) || body.folders.length > 500) {
    return c.json({ error: 'Provide a non-negative project budget and up to 500 folder allocations.' }, 400);
  }
  const projectFolders = await db.prepare('SELECT id FROM folders WHERE project_id = ?').bind(projectId).all();
  const folderIds = new Set((projectFolders.results || []).map(folder => folder.id));
  const seen = new Set(), statements = [
    db.prepare(`INSERT INTO project_budget_settings (project_id, budget_amount, updated_by, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(project_id) DO UPDATE SET budget_amount = excluded.budget_amount, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`)
      .bind(projectId, projectBudget, user.id),
    db.prepare('DELETE FROM folder_budgets WHERE project_id = ?').bind(projectId)
  ];
  for (const allocation of body.folders) {
    const amount = Number(allocation.budget_amount);
    if (!folderIds.has(allocation.folder_id) || seen.has(allocation.folder_id) || !Number.isFinite(amount) || amount < 0 || amount > 1000000000) {
      return c.json({ error: 'Each folder allocation must have a unique project folder and a non-negative amount.' }, 400);
    }
    seen.add(allocation.folder_id);
    statements.push(db.prepare(`INSERT INTO folder_budgets (project_id, folder_id, budget_amount, updated_by, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`).bind(projectId, allocation.folder_id, amount, user.id));
  }
  await db.batch(statements);
  return c.json({ success: true });
});

app.get('/api/push/public-key', async c => c.json({ publicKey: c.env.VAPID_PUBLIC_KEY || null }));

app.post('/api/push/subscriptions', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const body = await c.req.json().catch(() => null), endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh, auth = body?.keys?.auth;
  let validEndpoint = false;
  try { validEndpoint = new URL(endpoint).protocol === 'https:'; } catch { }
  if (!validEndpoint || typeof p256dh !== 'string' || p256dh.length > 256 || typeof auth !== 'string' || auth.length > 128) {
    return c.json({ error: 'A valid HTTPS push subscription is required.' }, 400);
  }
  await c.env.DB.prepare(`INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh,
    auth = excluded.auth, user_agent = excluded.user_agent, updated_at = CURRENT_TIMESTAMP`)
    .bind(crypto.randomUUID(), user.id, endpoint, p256dh, auth, sanitizeString(c.req.header('user-agent') || '', 300)).run();
  return c.json({ success: true }, 201);
});

app.delete('/api/push/subscriptions', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const body = await c.req.json().catch(() => null);
  if (typeof body?.endpoint !== 'string') return c.json({ error: 'A subscription endpoint is required.' }, 400);
  await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').bind(user.id, body.endpoint).run();
  return c.json({ success: true });
});

app.post('/api/projects/:id/expenses', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  const projectSettings = await db.prepare('SELECT billing_enabled FROM projects WHERE id = ?').bind(projectId).first();
  if (!Number(projectSettings?.billing_enabled)) return c.json({ error: 'Enable Billing in Project Settings first.' }, 400);
  const body = await c.req.json().catch(() => null), amount = Number(body?.amount);
  const date = typeof body?.incurred_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.incurred_on) ? body.incurred_on : null;
  const configuredCurrency = await db.prepare('SELECT currency FROM project_billing_settings WHERE project_id = ?').bind(projectId).first();
  const currency = configuredCurrency?.currency || 'USD';
  if (body?.currency && body.currency !== currency) return c.json({ error: `Expense currency must match the project currency (${currency}).` }, 400);
  const memberId = body?.user_id || user.id;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000 || !date) return c.json({ error: 'Enter a positive amount and a valid date.' }, 400);
  if (!await db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND access_level != 'none'").bind(projectId, memberId).first()) return c.json({ error: 'Person must be a project member.' }, 400);
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO project_expenses (id, project_id, user_id, amount, currency, category, description, incurred_on, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, projectId, memberId, amount, currency, sanitizeString(body.category || 'Other', 80), sanitizeString(body.description || '', 500), date, user.id).run();
  return c.json({ id }, 201);
});

app.delete('/api/expenses/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id');
  const expense = await db.prepare('SELECT project_id FROM project_expenses WHERE id = ?').bind(id).first();
  if (!expense) return c.json({ error: 'Expense not found' }, 404);
  const access = await getProjectAccessLevel(db, expense.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  await db.prepare('DELETE FROM project_expenses WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

app.get('/api/projects/:id/timesheets', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const week = c.req.query('week') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || new Date(`${week}T00:00:00Z`).getUTCDay() !== 1) return c.json({ error: 'Provide a valid Monday week-start date.' }, 400);
  const all = ['edit', 'creator'].includes(access);
  const query = `SELECT s.*, u.name AS person_name, reviewer.name AS reviewer_name,
      (SELECT COALESCE(SUM(MAX(0, julianday(COALESCE(te.ended_at, CURRENT_TIMESTAMP)) - julianday(te.started_at)) * 86400), 0)
       FROM time_entries te WHERE te.project_id = s.project_id AND te.user_id = s.user_id AND te.started_at >= s.week_start AND te.started_at < date(s.week_start, '+7 days')) AS seconds
    FROM project_timesheets s JOIN users u ON u.id = s.user_id LEFT JOIN users reviewer ON reviewer.id = s.reviewed_by
    WHERE s.project_id = ? AND s.week_start = ? ${all ? '' : 'AND s.user_id = ?'} ORDER BY u.name`;
  const statement = db.prepare(query);
  const result = all ? await statement.bind(projectId, week).all() : await statement.bind(projectId, week, user.id).all();
  return c.json(result.results || []);
});

app.post('/api/projects/:id/timesheets/:week/submit', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), week = c.req.param('week'), db = c.env.DB;
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || new Date(`${week}T00:00:00Z`).getUTCDay() !== 1) return c.json({ error: 'Invalid Monday week start.' }, 400);
  await db.prepare(`INSERT INTO project_timesheets (id, project_id, user_id, week_start, status, submitted_at)
    VALUES (?, ?, ?, ?, 'submitted', CURRENT_TIMESTAMP)
    ON CONFLICT(project_id, user_id, week_start) DO UPDATE SET status = 'submitted', submitted_at = CURRENT_TIMESTAMP, reviewed_by = NULL, reviewed_at = NULL, reviewer_note = ''`)
    .bind(crypto.randomUUID(), projectId, user.id, week).run();
  return c.json({ success: true });
});

app.put('/api/timesheets/:id/review', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id'), body = await c.req.json().catch(() => null);
  const sheet = await db.prepare('SELECT project_id, user_id, week_start FROM project_timesheets WHERE id = ?').bind(id).first();
  if (!sheet) return c.json({ error: 'Timesheet not found' }, 404);
  const access = await getProjectAccessLevel(db, sheet.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  if (!['approved', 'rejected'].includes(body?.status)) return c.json({ error: 'Choose approved or rejected.' }, 400);
  await db.prepare(`UPDATE project_timesheets SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, reviewer_note = ? WHERE id = ?`)
    .bind(body.status, user.id, sanitizeString(body.note || '', 1000), id).run();
  const note = sanitizeString(body.note || '', 400);
  const notified = body.status === 'rejected' ? await notifyUserByPush(c.env, db, sheet.user_id, {
    title: 'Timesheet returned', body: `Your week starting ${sheet.week_start} needs changes.${note ? ` ${note}` : ''}`,
    url: '/', tag: `timesheet-${id}`
  }) : 0;
  return c.json({ success: true, notified });
});

app.delete('/api/timesheets/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id');
  const sheet = await db.prepare('SELECT project_id FROM project_timesheets WHERE id = ?').bind(id).first();
  if (!sheet) return c.json({ error: 'Timesheet not found' }, 404);
  const access = await getProjectAccessLevel(db, sheet.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires editor or owner access to remove timesheets.' }, 403);
  await db.prepare('DELETE FROM project_timesheets WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

app.get('/api/projects/:id/schedule', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), access = await getProjectAccessLevel(c.env.DB, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Project access required' }, 403);
  const { results } = await c.env.DB.prepare(`SELECT a.*, u.name AS person_name, t.title AS task_title, f.name AS folder_name
    FROM project_schedule_assignments a JOIN users u ON u.id = a.user_id LEFT JOIN tasks t ON t.id = a.task_id LEFT JOIN folders f ON f.id = a.folder_id
    WHERE a.project_id = ? ORDER BY a.starts_at LIMIT 2000`).bind(projectId).all();
  return c.json(results || []);
});

app.post('/api/projects/:id/schedule', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const projectId = c.req.param('id'), db = c.env.DB, access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  const body = await c.req.json().catch(() => null), start = Date.parse(body?.starts_at), end = Date.parse(body?.ends_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return c.json({ error: 'Schedule needs a valid start and end time.' }, 400);
  const timeZone = body.time_zone || 'UTC';
  let baseLocal, endLocal;
  try {
    baseLocal = scheduleLocalParts(start, timeZone);
    endLocal = scheduleLocalParts(end, timeZone);
  } catch { return c.json({ error: 'Choose a valid time zone for the schedule.' }, 400); }
  if (!await db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND access_level != 'none'").bind(projectId, body.user_id).first()) return c.json({ error: 'Person must be a project member.' }, 400);
  const taskId = body.task_id || null;
  let folderId = body.folder_id || null;
  if (taskId) {
    const task = await db.prepare('SELECT folder_id FROM tasks WHERE id = ? AND project_id = ?').bind(taskId, projectId).first();
    if (!task) return c.json({ error: 'Task must belong to this project.' }, 400);
    if (folderId && folderId !== task.folder_id) return c.json({ error: 'Choose either a task or one of its folders.' }, 400);
    folderId = task.folder_id || null;
  }
  if (folderId && !await db.prepare('SELECT 1 FROM folders WHERE id = ? AND project_id = ?').bind(folderId, projectId).first()) return c.json({ error: 'Folder must belong to this project.' }, 400);
  const project = await db.prepare('SELECT start_date, end_date, holidays_json, non_working_days_json FROM projects WHERE id = ?').bind(projectId).first();
  const firstDay = scheduleDateKey(baseLocal), lastDay = scheduleDateKey(endLocal);
  if ((project.start_date && firstDay < project.start_date) || (project.end_date && lastDay > project.end_date)) return c.json({ error: 'Schedule dates must fall within the project date range.' }, 400);
  const frequency = body.repeat_frequency || '';
  const interval = Number(body.repeat_interval || 1);
  const until = body.repeat_until || '';
  const repeatEndDate = normalizeProjectDateRange(until, until);
  if (frequency && !['daily', 'weekly', 'monthly', 'yearly'].includes(frequency)) return c.json({ error: 'Choose a valid repeat frequency.' }, 400);
  if (frequency && (!Number.isInteger(interval) || interval < 1 || interval > 999 || !repeatEndDate.valid || !until || until < firstDay
    || (project.start_date && until < project.start_date) || (project.end_date && until > project.end_date))) return c.json({ error: 'Choose a valid repeat interval and an end date within the project range.' }, 400);
  let repeatDays = [];
  if (frequency === 'weekly') {
    if (body.repeat_days === undefined) repeatDays = [new Date(Date.UTC(baseLocal.year, baseLocal.month - 1, baseLocal.day)).getUTCDay()];
    else if (!Array.isArray(body.repeat_days)) return c.json({ error: 'Choose one or more weekdays for the weekly schedule.' }, 400);
    else repeatDays = normalizeCalendarDays(body.repeat_days, []);
    if (!repeatDays.length) return c.json({ error: 'Choose one or more weekdays for the weekly schedule.' }, 400);
    repeatDays.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  }
  const duration = end - start;
  const occurrences = frequency ? [] : [{ start, end }];
  if (frequency) {
    let holidays = [], nonWorkingDays = [0, 6];
    try { holidays = JSON.parse(project.holidays_json || '[]'); } catch { }
    try { nonWorkingDays = normalizeCalendarDays(JSON.parse(project.non_working_days_json || '[0,6]'), [0, 6]); } catch { }
    const holidaySet = new Set(holidays);
    const baseDate = { year: baseLocal.year, month: baseLocal.month, day: baseLocal.day };
    const addOccurrence = date => {
      const occurrenceDate = scheduleDateKey(date);
      const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
      if (holidaySet.has(occurrenceDate) || nonWorkingDays.includes(weekday)) return null;
      const occurrenceStart = scheduleLocalTimeToEpoch({ ...date, hour: baseLocal.hour, minute: baseLocal.minute, second: baseLocal.second, millisecond: baseLocal.millisecond }, timeZone);
      const occurrenceEnd = occurrenceStart + duration;
      if (project.end_date && scheduleDateKey(scheduleLocalParts(occurrenceEnd, timeZone)) > project.end_date) return 'outside-project';
      occurrences.push({ start: occurrenceStart, end: occurrenceEnd });
      return occurrences.length > 500 ? 'too-many' : null;
    };
    // Materialize each occurrence as its own editable row; only completion creates tracked time.
    if (frequency === 'weekly') {
      const baseWeekday = new Date(Date.UTC(baseDate.year, baseDate.month - 1, baseDate.day)).getUTCDay();
      const firstWeek = addScheduleCalendarDays(baseDate, -((baseWeekday + 6) % 7));
      const [untilYear, untilMonth, untilDay] = until.split('-').map(Number);
      const untilDayUtc = Date.UTC(untilYear, untilMonth - 1, untilDay);
      const firstWeekUtc = Date.UTC(firstWeek.year, firstWeek.month - 1, firstWeek.day);
      const maxCycle = Math.min(5200, Math.floor((untilDayUtc - firstWeekUtc) / (interval * 7 * 86400000)));
      for (let cycle = 0; cycle <= maxCycle; cycle += 1) {
        const weekIndex = cycle * interval;
        const weekStart = addScheduleCalendarDays(firstWeek, weekIndex * 7);
        for (const weekday of repeatDays) {
          const day = addScheduleCalendarDays(weekStart, (weekday + 6) % 7);
          if (scheduleDateKey(day) < scheduleDateKey(baseDate)) continue;
          if (scheduleDateKey(day) > until) break;
          const result = addOccurrence(day);
          if (result === 'outside-project') return c.json({ error: 'A repeated schedule occurrence would end outside the project date range.' }, 400);
          if (result === 'too-many') return c.json({ error: 'Repeating schedules are limited to 500 occurrences. Choose a nearer end date.' }, 400);
        }
      }
      if (maxCycle === 5200 && firstWeekUtc + (maxCycle + 1) * interval * 7 * 86400000 <= untilDayUtc) return c.json({ error: 'Repeating schedules are limited to 500 occurrences. Choose a nearer end date.' }, 400);
    } else {
      for (let index = 0; index <= 500; index += 1) {
        let next = { ...baseDate };
        if (frequency === 'daily') next = addScheduleCalendarDays(baseDate, index * interval);
        if (frequency === 'monthly' || frequency === 'yearly') {
          const targetMonth = baseDate.month - 1 + (frequency === 'monthly' ? index * interval : 0);
          const targetYear = baseDate.year + (frequency === 'yearly' ? index * interval : Math.floor(targetMonth / 12));
          const month = ((targetMonth % 12) + 12) % 12;
          const lastDay = new Date(Date.UTC(targetYear, month + 1, 0)).getUTCDate();
          next = { year: targetYear, month: month + 1, day: Math.min(baseDate.day, lastDay) };
        }
        if (scheduleDateKey(next) > until) break;
        const result = addOccurrence(next);
        if (result === 'outside-project') return c.json({ error: 'A repeated schedule occurrence would end outside the project date range.' }, 400);
        if (result === 'too-many') return c.json({ error: 'Repeating schedules are limited to 500 occurrences. Choose a nearer end date.' }, 400);
        if (index === 500 && scheduleDateKey(next) <= until) return c.json({ error: 'Repeating schedules are limited to 500 occurrences. Choose a nearer end date.' }, 400);
      }
    }
  }
  if (!occurrences.length) return c.json({ error: 'No schedule occurrences fall on a working day before the repeat end date.' }, 400);
  const seriesId = frequency ? crypto.randomUUID() : null;
  const statements = occurrences.map(occurrence => {
    const id = crypto.randomUUID();
    return db.prepare(`INSERT INTO project_schedule_assignments (id, project_id, user_id, task_id, folder_id, title, starts_at, ends_at, notes, created_by, updated_by, series_id, repeat_frequency, repeat_interval, repeat_until, billable, repeat_days_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, projectId, body.user_id, taskId, folderId, sanitizeString(body.title || '', 200), new Date(occurrence.start).toISOString(), new Date(occurrence.end).toISOString(), sanitizeString(body.notes || '', 1000), user.id, user.id, seriesId, frequency, frequency ? interval : 1, frequency ? until : null, body.billable === false || body.billable === 0 ? 0 : 1, JSON.stringify(repeatDays));
  });
  for (let index = 0; index < statements.length; index += 50) await db.batch(statements.slice(index, index + 50));
  return c.json({ created: occurrences.length, series_id: seriesId }, 201);
});

app.put('/api/schedule/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id');
  const assignment = await db.prepare('SELECT * FROM project_schedule_assignments WHERE id = ?').bind(id).first();
  if (!assignment) return c.json({ error: 'Assignment not found' }, 404);
  if (assignment.completed_at) return c.json({ error: 'This occurrence is already completed; edit its time entry instead.' }, 409);
  const access = await getProjectAccessLevel(db, assignment.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);
  const body = await c.req.json().catch(() => null), start = Date.parse(body?.starts_at), end = Date.parse(body?.ends_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return c.json({ error: 'Schedule needs a valid start and end time.' }, 400);
  const userId = body.user_id || assignment.user_id;
  if (!await db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND access_level != 'none'").bind(assignment.project_id, userId).first()) return c.json({ error: 'Person must be a project member.' }, 400);
  const taskId = body.task_id || null;
  let folderId = body.folder_id || null;
  if (taskId) {
    const task = await db.prepare('SELECT folder_id FROM tasks WHERE id = ? AND project_id = ?').bind(taskId, assignment.project_id).first();
    if (!task) return c.json({ error: 'Task must belong to this project.' }, 400);
    folderId = task.folder_id || null;
  }
  if (folderId && !await db.prepare('SELECT 1 FROM folders WHERE id = ? AND project_id = ?').bind(folderId, assignment.project_id).first()) return c.json({ error: 'Folder must belong to this project.' }, 400);
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(assignment.project_id).first();
  const startDay = new Date(start).toISOString().slice(0, 10), endDay = new Date(end).toISOString().slice(0, 10);
  if ((projectDates.start_date && startDay < projectDates.start_date) || (projectDates.end_date && endDay > projectDates.end_date)) return c.json({ error: 'Schedule dates must fall within the project date range.' }, 400);
  await db.prepare(`UPDATE project_schedule_assignments SET user_id = ?, task_id = ?, folder_id = ?, title = ?, starts_at = ?, ends_at = ?, notes = ?, billable = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .bind(userId, taskId, folderId, sanitizeString(body.title || '', 200), new Date(start).toISOString(), new Date(end).toISOString(), sanitizeString(body.notes || '', 1000), body.billable === undefined ? (assignment.billable ?? 1) : body.billable === false || body.billable === 0 ? 0 : 1, user.id, id).run();
  return c.json({ success: true });
});

app.post('/api/schedule/:id/complete', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id');
  const assignment = await db.prepare('SELECT * FROM project_schedule_assignments WHERE id = ?').bind(id).first();
  if (!assignment) return c.json({ error: 'Assignment not found' }, 404);
  const access = await getProjectAccessLevel(db, assignment.project_id, user);
  if (assignment.user_id !== user.id && !verifyProjectPermission(access, 'edit')) return c.json({ error: 'Only the assigned person or a project editor can complete this schedule.' }, 403);
  if (assignment.time_entry_id) return c.json({ success: true, time_entry_id: assignment.time_entry_id });
  const title = sanitizeString(assignment.title || '', 200) || (assignment.task_id
    ? (await db.prepare('SELECT title FROM tasks WHERE id = ?').bind(assignment.task_id).first())?.title || 'Scheduled work'
    : assignment.folder_id ? (await db.prepare('SELECT name FROM folders WHERE id = ?').bind(assignment.folder_id).first())?.name || 'Scheduled work' : 'Scheduled work');
  const entryId = crypto.randomUUID();
  // The unique schedule_assignment_id makes repeated clicks idempotent before marking the assignment done.
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO time_entries (id, project_id, user_id, task_id, folder_id, title, notes, tags, started_at, ended_at, billable, created_by, edited_by, schedule_assignment_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)`)
      .bind(entryId, assignment.project_id, assignment.user_id, assignment.task_id, assignment.folder_id, title, assignment.notes || '', assignment.starts_at, assignment.ends_at, assignment.billable === 0 ? 0 : 1, user.id, user.id, id),
    db.prepare(`UPDATE project_schedule_assignments SET time_entry_id = COALESCE(time_entry_id, (SELECT id FROM time_entries WHERE schedule_assignment_id = ?)), completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP), updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
      .bind(id, user.id, id)
  ]);
  const saved = await db.prepare('SELECT time_entry_id FROM project_schedule_assignments WHERE id = ?').bind(id).first();
  return c.json({ success: true, time_entry_id: saved?.time_entry_id || entryId }, 201);
});

app.delete('/api/schedule/:id', async c => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB, id = c.req.param('id'), item = await db.prepare('SELECT project_id FROM project_schedule_assignments WHERE id = ?').bind(id).first();
  if (!item) return c.json({ error: 'Assignment not found' }, 404);
  const access = await getProjectAccessLevel(db, item.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit access on project' }, 403);
  await db.prepare('DELETE FROM project_schedule_assignments WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

app.get('/api/projects/:id/tasks', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'view')) return c.json({ error: 'Access denied' }, 403);

  const since = c.req.query('since');
  if (since) {
    const { results } = await db.prepare(`
      SELECT t.*,
        (SELECT json_group_array(td.depends_on_task_id) FROM task_dependencies td WHERE td.task_id = t.id) AS dependencies_json,
        (SELECT json_group_object(tcv.custom_field_id, tcv.value) FROM task_custom_values tcv WHERE tcv.task_id = t.id) AS custom_values_json
      FROM tasks t
      WHERE t.project_id = ? AND t.updated_at > ?
      ORDER BY t.sort_order ASC, t.start_date ASC, t.created_at ASC
    `).bind(projectId, since).all();
    return c.json(mapProjectTaskRows(results || []));
  }
  const { results } = await projectTasksStatement(db, projectId).all();
  return c.json(mapProjectTaskRows(results || []));
});

app.patch('/api/projects/:id/tasks/order', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const taskIds = body?.task_ids;
  const statuses = body?.statuses || {};
  const statusLabels = body?.status_labels || {};
  if (!Array.isArray(taskIds) || taskIds.some(id => typeof id !== 'string') || new Set(taskIds).size !== taskIds.length) {
    return c.json({ error: 'task_ids must be an array of unique task IDs.' }, 400);
  }

  const { results: projectTasks } = await db.prepare('SELECT id, sort_order, status, status_label, start_date, due_date, open_at, repeat_until FROM tasks WHERE project_id = ?').bind(projectId).all();
  const projectStatusRow = await db.prepare('SELECT status_options_json FROM projects WHERE id = ?').bind(projectId).first();
  let configuredStatuses = {};
  try { configuredStatuses = JSON.parse(projectStatusRow?.status_options_json || '{}'); } catch { }
  const existingTasks = new Map((projectTasks || []).map(task => [task.id, task]));
  const existingIds = new Set(existingTasks.keys());
  if (taskIds.length !== existingIds.size || taskIds.some(id => !existingIds.has(id))) {
    return c.json({ error: 'task_ids must include every task in this project exactly once.' }, 400);
  }
  if (!statuses || typeof statuses !== 'object' || Array.isArray(statuses)
    || Object.entries(statuses).some(([id, status]) => !existingIds.has(id) || !['todo', 'in_progress', 'done'].includes(status))) {
    return c.json({ error: 'statuses must map project task IDs to valid task statuses.' }, 400);
  }
  if (!statusLabels || typeof statusLabels !== 'object' || Array.isArray(statusLabels)
    || Object.entries(statusLabels).some(([id, label]) => !existingIds.has(id) || typeof label !== 'string' || label.trim().length > 60)) {
    return c.json({ error: 'status_labels must map project task IDs to labels of 60 characters or fewer.' }, 400);
  }
  const phaseChangedIds = new Set([...Object.keys(statuses), ...Object.keys(statusLabels)]);
  if (phaseChangedIds.size) {
    const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(projectId).first();
    for (const taskId of phaseChangedIds) {
      const dateError = taskDateRangeError(existingTasks.get(taskId), projectDates);
      if (dateError) return c.json({ error: dateError }, 400);
    }
  }

  const editedTaskIds = new Set(taskIds.filter((id, index) => {
    const existing = existingTasks.get(id);
    const nextStatus = Object.hasOwn(statuses, id) ? statuses[id] : existing.status;
    const nextStatusLabel = Object.hasOwn(statusLabels, id)
      ? sanitizeString(statusLabels[id], 60)
      : (Object.hasOwn(statuses, id) && nextStatus !== existing.status ? '' : existing.status_label);
    return existing.sort_order === null || Number(existing.sort_order) !== index
      || nextStatus !== existing.status || nextStatusLabel !== existing.status_label;
  }));
  const updates = [];
  for (const [index, id] of taskIds.entries()) {
    const existing = existingTasks.get(id);
    const nextStatus = Object.hasOwn(statuses, id) ? statuses[id] : existing.status;
    const candidate = Object.hasOwn(statusLabels, id) ? sanitizeString(statusLabels[id], 60)
      : Object.hasOwn(statuses, id) && nextStatus !== existing.status ? '' : existing.status_label;
    const nextLabel = candidate && configuredStatuses[nextStatus]?.includes(candidate)
      ? candidate : configuredStatuses[nextStatus]?.[0];
    if (!nextLabel) return c.json({ error: 'Every workflow phase needs at least one configured custom status.' }, 400);
    updates.push(db.prepare(`UPDATE tasks SET sort_order = ?, status = ?, status_label = ?,
      last_edited_by = CASE WHEN ? = 1 THEN ? ELSE last_edited_by END,
      updated_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE updated_at END WHERE id = ? AND project_id = ?`)
      .bind(index, nextStatus, nextLabel, editedTaskIds.has(id) ? 1 : 0, user.id, editedTaskIds.has(id) ? 1 : 0, id, projectId));
  }
  await db.batch(updates);

  return c.json({ success: true });
});

app.patch('/api/tasks/:id/folder', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);
  const db = c.env.DB;
  const taskId = c.req.param('id');
  const task = await db.prepare('SELECT id, project_id, start_date, due_date, open_at, repeat_until FROM tasks WHERE id = ?').bind(taskId).first();
  if (!task) return c.json({ error: 'Task not found' }, 404);
  const access = await getProjectAccessLevel(db, task.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const folderId = sanitizeString(body?.folder_id || '', 50);
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(task.project_id).first();
  const dateError = taskDateRangeError(task, projectDates);
  if (dateError) return c.json({ error: dateError }, 400);
  if (folderId) {
    const folder = await db.prepare('SELECT id FROM folders WHERE id = ? AND project_id = ?').bind(folderId, task.project_id).first();
    if (!folder) return c.json({ error: 'The destination folder must belong to this project.' }, 400);
  }

  // Append in the destination folder so the move is visible immediately in its existing task order.
  await db.prepare(`UPDATE tasks SET folder_id = ?, sort_order = (
    SELECT COALESCE(MAX(sort_order), -1) + 1 FROM tasks WHERE project_id = ? AND folder_id = ?
  ), last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?`)
    .bind(folderId, task.project_id, folderId, user.id, taskId, task.project_id).run();
  return c.json({ success: true, folder_id: folderId });
});

app.post('/api/projects/:id/tasks/bulk-delete', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON payload' }, 400);
  }
  const taskIds = body?.task_ids;
  if (!Array.isArray(taskIds) || taskIds.length === 0 || taskIds.length > 50
    || taskIds.some(id => typeof id !== 'string' || !id) || new Set(taskIds).size !== taskIds.length) {
    return c.json({ error: 'task_ids must contain 1 to 50 unique task IDs per batch.' }, 400);
  }

  const placeholders = taskIds.map(() => '?').join(', ');
  const { results } = await db.prepare(`SELECT id FROM tasks WHERE project_id = ? AND id IN (${placeholders})`)
    .bind(projectId, ...taskIds).all();
  if ((results || []).length !== taskIds.length) {
    return c.json({ error: 'Every selected task must belong to this project.' }, 400);
  }

  await db.batch([
    db.prepare(`DELETE FROM task_dependencies WHERE task_id IN (${placeholders}) OR depends_on_task_id IN (${placeholders})`)
      .bind(...taskIds, ...taskIds),
    db.prepare(`DELETE FROM task_custom_values WHERE task_id IN (${placeholders})`).bind(...taskIds),
    db.prepare(`DELETE FROM tasks WHERE project_id = ? AND id IN (${placeholders})`).bind(projectId, ...taskIds)
  ]);
  return c.json({ success: true, deleted: taskIds.length });
});

function prepareTaskInsert(db, projectId, body, id, editorId) {
  const repeat = normalizeRepeatRule(body);
  if (!repeat.valid) return { error: repeat.error };
  const title = sanitizeString(body.title || 'Untitled Task', 200);
  const description = sanitizeString(body.description || '', 2000);
  const folderId = sanitizeString(body.folder_id || '', 50);
  const status = ['todo', 'in_progress', 'done'].includes(body.status) ? body.status : 'todo';
  const priority = ['none', 'low', 'medium', 'high', 'urgent'].includes(body.priority) ? body.priority : 'medium';
  const progress = Math.max(0, Math.min(100, Number(body.progress) || 0));
  const plannedMinutes = Number.isInteger(Number(body.planned_minutes)) && Number(body.planned_minutes) >= 0 ? Math.min(1000000, Number(body.planned_minutes)) : null;
  const wordCountTarget = Number.isInteger(Number(body.word_count_target)) && Number(body.word_count_target) >= 0 ? Math.min(10000000, Number(body.word_count_target)) : null;
  const extraCredit = body.extra_credit === true || body.extra_credit === 1 || body.extra_credit === '1' || body.extra_credit === 'true' ? 1 : 0;
  const neverDrop = body.never_drop === true || body.never_drop === 1 || body.never_drop === '1' || body.never_drop === 'true' ? 1 : 0;
  return {
    title,
    description,
    statement: db.prepare(`
      INSERT INTO tasks (id, project_id, folder_id, title, description, status, status_label, priority, start_date, due_date, start_time, due_time, open_at, progress, color, earned_points, max_points, grade, weight_override, extra_credit, never_drop, repeat_frequency, repeat_interval, repeat_until, planned_minutes, word_count_target, last_edited_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id, projectId, folderId, title, description, status, sanitizeString(body.status_label || '', 60), priority,
      body.start_date || null, body.due_date || null, normalizeTime(body.start_time), normalizeTime(body.due_time),
      normalizeLocalDateTime(body.open_at), progress, sanitizeString(body.color || '', 20),
      body.earned_points !== undefined && body.earned_points !== '' && body.earned_points !== null ? Number(body.earned_points) : null,
      body.max_points !== undefined && body.max_points !== '' && body.max_points !== null ? Number(body.max_points) : null,
      body.grade !== undefined && body.grade !== '' && body.grade !== null ? Number(body.grade) : null,
      body.weight_override !== undefined && body.weight_override !== '' && body.weight_override !== null ? Number(body.weight_override) : null,
      extraCredit, neverDrop, repeat.frequency, repeat.interval, repeat.until, plannedMinutes, wordCountTarget, editorId
    )
  };
}

async function resolveProjectTaskStatus(db, projectId, status, label) {
  const project = await db.prepare('SELECT status_options_json FROM projects WHERE id = ?').bind(projectId).first();
  let options = {};
  try { options = JSON.parse(project?.status_options_json || '{}'); } catch { }
  if (!['todo', 'in_progress', 'done'].includes(status) || !Array.isArray(options[status])) return null;
  if (typeof label === 'string' && options[status].includes(label)) return label;
  return typeof label === 'string' && !label ? options[status][0] || null : null;
}

function appendTaskRelatedWrites(db, taskId, body, statements) {
  if (Array.isArray(body.dependencies)) {
    for (const dependencyId of body.dependencies) {
      if (dependencyId && dependencyId !== taskId) {
        const dependencyKey = 'dep-' + generateSalt().substring(0, 8);
        statements.push(db.prepare('INSERT OR IGNORE INTO task_dependencies (id, task_id, depends_on_task_id) VALUES (?, ?, ?)')
          .bind(dependencyKey, taskId, dependencyId));
      }
    }
  }
  if (body.custom_values && typeof body.custom_values === 'object' && !Array.isArray(body.custom_values)) {
    for (const [fieldId, value] of Object.entries(body.custom_values)) {
      if (value !== undefined && value !== null) {
        statements.push(db.prepare('INSERT OR REPLACE INTO task_custom_values (task_id, custom_field_id, value) VALUES (?, ?, ?)')
          .bind(taskId, fieldId, sanitizeString(String(value), 500)));
      }
    }
  }
}

app.post('/api/projects/:id/tasks/bulk-create', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const taskBodies = body?.tasks;
  if (!Array.isArray(taskBodies) || taskBodies.length === 0 || taskBodies.length > 50
    || taskBodies.some(task => !task || typeof task !== 'object' || Array.isArray(task))) {
    return c.json({ error: 'tasks must contain 1 to 50 task objects per batch.' }, 400);
  }

  const tasks = [];
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(projectId).first();
  const taskIds = taskBodies.map(() => 'task-' + generateSalt().substring(0, 8));
  const newTaskIds = new Set(taskIds);
  const folderIds = [...new Set(taskBodies.map(task => sanitizeString(task.folder_id || '', 50)).filter(Boolean))];
  if (folderIds.length) {
    const placeholders = folderIds.map(() => '?').join(',');
    const { results = [] } = await db.prepare(`SELECT id FROM folders WHERE project_id = ? AND id IN (${placeholders})`)
      .bind(projectId, ...folderIds).all();
    if (results.length !== folderIds.length) return c.json({ error: 'Every task folder must belong to this project.' }, 400);
  }
  const dependencyIds = new Set();
  const customFieldIds = new Set();
  for (const taskBody of taskBodies) {
    if (taskBody.dependencies !== undefined) {
      if (!Array.isArray(taskBody.dependencies) || taskBody.dependencies.length > 100
        || taskBody.dependencies.some(depId => typeof depId !== 'string' || !depId)) {
        return c.json({ error: 'Dependencies must be tasks in this project.' }, 400);
      }
      taskBody.dependencies.forEach(depId => { if (!newTaskIds.has(depId)) dependencyIds.add(depId); });
    }
    if (taskBody.custom_values !== undefined) {
      if (!taskBody.custom_values || typeof taskBody.custom_values !== 'object' || Array.isArray(taskBody.custom_values)
        || Object.keys(taskBody.custom_values).length > 100) return c.json({ error: 'Custom values must be a valid project field map.' }, 400);
      Object.keys(taskBody.custom_values).forEach(fieldId => customFieldIds.add(fieldId));
    }
  }
  if (dependencyIds.size > 500 || customFieldIds.size > 500) return c.json({ error: 'Related task data exceeds the batch limit.' }, 400);
  if (dependencyIds.size) {
    const ids = [...dependencyIds];
    const placeholders = ids.map(() => '?').join(',');
    const { results = [] } = await db.prepare(`SELECT id FROM tasks WHERE project_id = ? AND id IN (${placeholders})`)
      .bind(projectId, ...ids).all();
    if (results.length !== ids.length) return c.json({ error: 'Every dependency must belong to this project or this batch.' }, 400);
  }
  if (customFieldIds.size) {
    const ids = [...customFieldIds];
    const placeholders = ids.map(() => '?').join(',');
    const { results = [] } = await db.prepare(`SELECT id FROM custom_fields WHERE project_id = ? AND id IN (${placeholders})`)
      .bind(projectId, ...ids).all();
    if (results.length !== ids.length) return c.json({ error: 'Every custom field must belong to this project.' }, 400);
  }
  // Keep batches bounded for D1; task rows go first so related writes can reference them.
  const taskStatements = [];
  const relatedStatements = [];
  for (let index = 0; index < taskBodies.length; index++) {
    const taskBody = taskBodies[index];
    const dateError = taskDateRangeError(taskBody, projectDates);
    if (dateError) return c.json({ error: dateError }, 400);
    const id = taskIds[index];
    const prepared = prepareTaskInsert(db, projectId, taskBody, id, user.id);
    if (prepared.error) return c.json({ error: prepared.error }, 400);
    tasks.push({ id, title: prepared.title, description: prepared.description });
    taskStatements.push(prepared.statement);
    appendTaskRelatedWrites(db, id, taskBody, relatedStatements);
  }

  const statements = [...taskStatements, ...relatedStatements];
  for (let index = 0; index < statements.length; index += 50) {
    await db.batch(statements.slice(index, index + 50));
  }
  return c.json({ tasks }, 201);
});

app.patch('/api/projects/:id/tasks/bulk-dependencies', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const updates = body?.tasks;
  if (!Array.isArray(updates) || updates.length === 0 || updates.length > 50
    || updates.some(item => !item || typeof item.task_id !== 'string' || !item.task_id
      || !Array.isArray(item.dependencies) || item.dependencies.some(id => typeof id !== 'string' || !id))
    || new Set(updates.map(item => item.task_id)).size !== updates.length) {
    return c.json({ error: 'tasks must contain 1 to 50 unique task dependency updates.' }, 400);
  }

  const taskIds = [...new Set(updates.flatMap(item => [item.task_id, ...item.dependencies]))];
  if (taskIds.length > 500) return c.json({ error: 'A dependency update batch may reference at most 500 tasks.' }, 400);
  // Validate every referenced task against this project before changing dependency rows.
  const placeholders = taskIds.map(() => '?').join(',');
  const { results } = await db.prepare(`SELECT id FROM tasks WHERE project_id = ? AND id IN (${placeholders})`)
    .bind(projectId, ...taskIds).all();
  const existingIds = new Set((results || []).map(task => task.id));
  if (existingIds.size !== taskIds.length) return c.json({ error: 'Every task and dependency must belong to this project.' }, 400);
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(projectId).first();
  const editableTasks = new Set(updates.map(item => item.task_id));
  const { results: datedTasks } = await db.prepare(`SELECT id, start_date, due_date, open_at, repeat_until FROM tasks
    WHERE project_id = ? AND id IN (${[...editableTasks].map(() => '?').join(',')})`).bind(projectId, ...editableTasks).all();
  for (const task of datedTasks || []) {
    const dateError = taskDateRangeError(task, projectDates);
    if (dateError) return c.json({ error: dateError }, 400);
  }

  const statements = [];
  for (const item of updates) {
    statements.push(db.prepare('UPDATE tasks SET last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?')
      .bind(user.id, item.task_id, projectId));
    statements.push(db.prepare('DELETE FROM task_dependencies WHERE task_id = ?').bind(item.task_id));
    for (const dependencyId of new Set(item.dependencies)) {
      if (dependencyId === item.task_id) continue;
      const dependencyKey = 'dep-' + generateSalt().substring(0, 8);
      statements.push(db.prepare('INSERT OR IGNORE INTO task_dependencies (id, task_id, depends_on_task_id) VALUES (?, ?, ?)')
        .bind(dependencyKey, item.task_id, dependencyId));
    }
  }
  for (let index = 0; index < statements.length; index += 50) {
    await db.batch(statements.slice(index, index + 50));
  }
  return c.json({ success: true, updated: updates.length });
});

app.post('/api/projects/:id/tasks', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const projectId = c.req.param('id');
  const access = await getProjectAccessLevel(db, projectId, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const body = await c.req.json();
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(projectId).first();
  const dateError = taskDateRangeError(body, projectDates);
  if (dateError) return c.json({ error: dateError }, 400);
  const statusGroup = ['todo', 'in_progress', 'done'].includes(body.status) ? body.status : 'todo';
  const statusLabel = await resolveProjectTaskStatus(db, projectId, statusGroup, sanitizeString(body.status_label || '', 60));
  if (!statusLabel) return c.json({ error: 'Choose a status configured for this project.' }, 400);
  body.status_label = statusLabel;
  const id = 'task-' + generateSalt().substring(0, 8);
  const prepared = prepareTaskInsert(db, projectId, body, id, user.id);
  if (prepared.error) return c.json({ error: prepared.error }, 400);
  await prepared.statement.run();
  const relatedWrites = [];
  appendTaskRelatedWrites(db, id, body, relatedWrites);
  if (relatedWrites.length) await db.batch(relatedWrites);

  return c.json({ id, ...body, title: prepared.title, description: prepared.description }, 201);
});

app.put('/api/tasks/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const task = await db.prepare('SELECT project_id, start_date, due_date, open_at, repeat_frequency, repeat_interval, repeat_until FROM tasks WHERE id = ?').bind(id).first();
  if (!task) return c.json({ error: 'Task not found' }, 404);

  const access = await getProjectAccessLevel(db, task.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const body = await c.req.json();
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(task.project_id).first();
  const dateError = taskDateRangeError({ ...task, ...body }, projectDates);
  if (dateError) return c.json({ error: dateError }, 400);
  const statusGroup = ['todo', 'in_progress', 'done'].includes(body.status) ? body.status : 'todo';
  const statusLabel = await resolveProjectTaskStatus(db, task.project_id, statusGroup, sanitizeString(body.status_label || '', 60));
  if (!statusLabel) return c.json({ error: 'Choose a status configured for this project.' }, 400);
  body.status_label = statusLabel;
  const repeat = normalizeRepeatRule({
    ...task,
    ...body,
    repeat_frequency: body.repeat_frequency === undefined ? task.repeat_frequency : body.repeat_frequency,
    repeat_interval: body.repeat_interval === undefined ? task.repeat_interval : body.repeat_interval,
    repeat_until: body.repeat_until === undefined ? task.repeat_until : body.repeat_until
  });
  if (!repeat.valid) return c.json({ error: repeat.error }, 400);
  if (body.folder_id) {
    const folder = await db.prepare('SELECT id FROM folders WHERE id = ? AND project_id = ?')
      .bind(String(body.folder_id), task.project_id).first();
    if (!folder) return c.json({ error: 'The folder must belong to this project.' }, 400);
  }
  if (Array.isArray(body.dependencies)) {
    if (body.dependencies.length > 100 || body.dependencies.some(depId => typeof depId !== 'string' || !depId)) {
      return c.json({ error: 'Dependencies must be tasks in this project.' }, 400);
    }
    const dependencyIds = [...new Set(body.dependencies)].filter(depId => depId !== id);
    if (dependencyIds.length) {
      const placeholders = dependencyIds.map(() => '?').join(',');
      const { results } = await db.prepare(`SELECT id FROM tasks WHERE project_id = ? AND id IN (${placeholders})`)
        .bind(task.project_id, ...dependencyIds).all();
      if ((results || []).length !== dependencyIds.length) {
        return c.json({ error: 'Every dependency must belong to this project.' }, 400);
      }
    }
  }
  if (body.custom_values !== undefined) {
    if (!body.custom_values || typeof body.custom_values !== 'object' || Array.isArray(body.custom_values)
      || Object.keys(body.custom_values).length > 100) {
      return c.json({ error: 'Custom values must be a valid project field map.' }, 400);
    }
    const customFieldIds = Object.keys(body.custom_values);
    if (customFieldIds.some(cfId => !cfId || cfId.length > 50)) {
      return c.json({ error: 'Custom field IDs must be valid.' }, 400);
    }
    if (customFieldIds.length) {
      const placeholders = customFieldIds.map(() => '?').join(',');
      const { results } = await db.prepare(`SELECT id FROM custom_fields WHERE project_id = ? AND id IN (${placeholders})`)
        .bind(task.project_id, ...customFieldIds).all();
      if ((results || []).length !== customFieldIds.length) {
        return c.json({ error: 'Every custom field must belong to this project.' }, 400);
      }
    }
  }
  const title = sanitizeString(body.title || 'Untitled Task', 200);
  const description = sanitizeString(body.description || '', 2000);
  const folder_id = sanitizeString(body.folder_id || '', 50);
  const status = ['todo', 'in_progress', 'done'].includes(body.status) ? body.status : 'todo';
  const priority = ['none', 'low', 'medium', 'high', 'urgent'].includes(body.priority) ? body.priority : 'medium';
  const progress = Math.max(0, Math.min(100, Number(body.progress) || 0));
  const plannedMinutes = Number.isInteger(Number(body.planned_minutes)) && Number(body.planned_minutes) >= 0 ? Math.min(1000000, Number(body.planned_minutes)) : null;
  const wordCountTarget = Number.isInteger(Number(body.word_count_target)) && Number(body.word_count_target) >= 0 ? Math.min(10000000, Number(body.word_count_target)) : null;
  const extra_credit = body.extra_credit === true || body.extra_credit === 1 || body.extra_credit === '1' || body.extra_credit === 'true' ? 1 : 0;
  const never_drop = body.never_drop === true || body.never_drop === 1 || body.never_drop === '1' || body.never_drop === 'true' ? 1 : 0;

  await db.prepare(`
    UPDATE tasks
    SET title = ?, description = ?, folder_id = ?, status = ?, status_label = ?, priority = ?, start_date = ?, due_date = ?, start_time = ?, due_time = ?, open_at = ?, progress = ?, color = ?, planned_minutes = ?, word_count_target = ?,
        earned_points = ?, max_points = ?, grade = ?, weight_override = ?, extra_credit = ?, never_drop = ?,
        repeat_frequency = ?, repeat_interval = ?, repeat_until = ?, last_edited_by = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).bind(
    title,
    description,
    folder_id,
    status,
    sanitizeString(body.status_label || '', 60),
    priority,
    body.start_date || null,
    body.due_date || null,
    normalizeTime(body.start_time),
    normalizeTime(body.due_time),
    normalizeLocalDateTime(body.open_at),
    progress,
    sanitizeString(body.color || '', 20),
    plannedMinutes,
    wordCountTarget,
    body.earned_points !== undefined && body.earned_points !== '' && body.earned_points !== null ? Number(body.earned_points) : null,
    body.max_points !== undefined && body.max_points !== '' && body.max_points !== null ? Number(body.max_points) : null,
    body.grade !== undefined && body.grade !== '' && body.grade !== null ? Number(body.grade) : null,
    body.weight_override !== undefined && body.weight_override !== '' && body.weight_override !== null ? Number(body.weight_override) : null,
    extra_credit,
    never_drop,
    repeat.frequency,
    repeat.interval,
    repeat.until,
    user.id,
    id
  ).run();

  const relatedWrites = [];
  if (Array.isArray(body.dependencies)) {
    relatedWrites.push(db.prepare('DELETE FROM task_dependencies WHERE task_id = ?').bind(id));
    for (const depId of body.dependencies) {
      if (depId && depId !== id) {
        const depKey = 'dep-' + generateSalt().substring(0, 8);
        relatedWrites.push(db.prepare('INSERT OR IGNORE INTO task_dependencies (id, task_id, depends_on_task_id) VALUES (?, ?, ?)').bind(depKey, id, depId));
      }
    }
  }

  if (body.custom_values && typeof body.custom_values === 'object') {
    for (const [cfId, val] of Object.entries(body.custom_values)) {
      if (val === null || val === '') {
        relatedWrites.push(db.prepare('DELETE FROM task_custom_values WHERE task_id = ? AND custom_field_id = ?').bind(id, cfId));
      } else {
        relatedWrites.push(db.prepare('INSERT OR REPLACE INTO task_custom_values (task_id, custom_field_id, value) VALUES (?, ?, ?)').bind(id, cfId, sanitizeString(String(val), 500)));
      }
    }
  }
  if (relatedWrites.length) await db.batch(relatedWrites);

  return c.json({ success: true });
});

app.patch('/api/tasks/:id/field', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const task = await db.prepare('SELECT project_id, start_date, due_date, open_at, repeat_until FROM tasks WHERE id = ?').bind(id).first();
  if (!task) return c.json({ error: 'Task not found' }, 404);
  const access = await getProjectAccessLevel(db, task.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  let body;
  try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON payload' }, 400); }
  const field = body?.field;
  const value = body?.value;
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(task.project_id).first();
  if (field !== 'start_date' && field !== 'due_date') {
    const dateError = taskDateRangeError(task, projectDates);
    if (dateError) return c.json({ error: dateError }, 400);
  }

  // Inline edits are restricted to one validated field so a stale list row cannot overwrite other task changes.
  if (field === 'custom_value') {
    const customFieldId = sanitizeString(body.custom_field_id || '', 50);
    const customField = await db.prepare('SELECT id FROM custom_fields WHERE id = ? AND project_id = ?')
      .bind(customFieldId, task.project_id).first();
    if (!customField) return c.json({ error: 'Custom field not found in this project.' }, 400);
    const statements = [db.prepare('UPDATE tasks SET last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(user.id, id)];
    if (value === null || value === '') {
      statements.push(db.prepare('DELETE FROM task_custom_values WHERE task_id = ? AND custom_field_id = ?').bind(id, customFieldId));
    } else {
      statements.push(db.prepare('INSERT OR REPLACE INTO task_custom_values (task_id, custom_field_id, value) VALUES (?, ?, ?)')
        .bind(id, customFieldId, sanitizeString(String(value), 500)));
    }
    await db.batch(statements);
    return c.json({ success: true });
  }

  if (field === 'dependencies') {
    if (!Array.isArray(value) || value.length > 100 || value.some(depId => typeof depId !== 'string' || !depId)) {
      return c.json({ error: 'Dependencies must be a list of tasks in this project.' }, 400);
    }
    const dependencyIds = [...new Set(value)].filter(depId => depId !== id);
    if (dependencyIds.length) {
      const placeholders = dependencyIds.map(() => '?').join(',');
      const { results } = await db.prepare(`SELECT id FROM tasks WHERE project_id = ? AND id IN (${placeholders})`)
        .bind(task.project_id, ...dependencyIds).all();
      if ((results || []).length !== dependencyIds.length) return c.json({ error: 'Every dependency must belong to this project.' }, 400);
    }
    const statements = [
      db.prepare('DELETE FROM task_dependencies WHERE task_id = ?').bind(id),
      db.prepare('UPDATE tasks SET last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(user.id, id)
    ];
    for (const dependencyId of dependencyIds) {
      statements.push(db.prepare('INSERT INTO task_dependencies (id, task_id, depends_on_task_id) VALUES (?, ?, ?)')
        .bind(`dep-${generateSalt().substring(0, 8)}`, id, dependencyId));
    }
    await db.batch(statements);
    return c.json({ success: true });
  }

  const columnByField = {
    title: 'title', status: 'status', folder_id: 'folder_id', priority: 'priority',
    start_date: 'start_date', due_date: 'due_date', earned_points: 'earned_points',
    max_points: 'max_points', grade: 'grade', progress: 'progress'
  };
  const column = columnByField[field];
  if (!column) return c.json({ error: 'This task field cannot be edited here.' }, 400);

  let cleanValue = value;
  if (field === 'title') {
    cleanValue = sanitizeString(value, 200);
    if (!cleanValue) return c.json({ error: 'Task name is required.' }, 400);
  } else if (field === 'status') {
    const [statusGroup, ...labelParts] = String(value || '').split('::');
    const statusLabel = labelParts.join('::');
    if (!['todo', 'in_progress', 'done'].includes(statusGroup) || !statusLabel) return c.json({ error: 'Choose a project status.' }, 400);
    const project = await db.prepare('SELECT status_options_json FROM projects WHERE id = ?').bind(task.project_id).first();
    let options = {};
    try { options = JSON.parse(project?.status_options_json || '{}'); } catch { }
    if (!Array.isArray(options[statusGroup]) || !options[statusGroup].includes(statusLabel)) return c.json({ error: 'That status is not available in this project.' }, 400);
    await db.prepare('UPDATE tasks SET status = ?, status_label = ?, last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(statusGroup, statusLabel, user.id, id).run();
    return c.json({ success: true, field, value });
  } else if (field === 'priority') {
    if (!['none', 'low', 'medium', 'high', 'urgent'].includes(value)) return c.json({ error: 'Invalid task priority.' }, 400);
  } else if (field === 'folder_id') {
    cleanValue = sanitizeString(value || '', 50);
    if (cleanValue) {
      const folder = await db.prepare('SELECT id FROM folders WHERE id = ? AND project_id = ?').bind(cleanValue, task.project_id).first();
      if (!folder) return c.json({ error: 'The folder must belong to this project.' }, 400);
    }
  } else if (field === 'start_date' || field === 'due_date') {
    cleanValue = value === '' || value === null ? null : value;
    if (cleanValue !== null) {
      const date = new Date(`${cleanValue}T00:00:00.000Z`);
      if (typeof cleanValue !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cleanValue)
        || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== cleanValue) {
        return c.json({ error: 'Enter a valid calendar date.' }, 400);
      }
    }
    const dateError = taskDateRangeError({ ...task, [field]: cleanValue }, projectDates);
    if (dateError) return c.json({ error: dateError }, 400);
  } else if (field === 'progress') {
    const number = Number(value);
    if (!Number.isFinite(number)) return c.json({ error: 'Completion must be a number from 0 to 100.' }, 400);
    cleanValue = Math.max(0, Math.min(100, number));
  } else {
    cleanValue = value === '' || value === null ? null : Number(value);
    if (cleanValue !== null && !Number.isFinite(cleanValue)) return c.json({ error: 'Enter a valid number.' }, 400);
  }

  await db.prepare(`UPDATE tasks SET ${column} = ?, ${field === 'status' ? "status_label = ''," : ''}
    last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .bind(cleanValue, user.id, id).run();
  return c.json({ success: true, field, value: cleanValue });
});

app.patch('/api/tasks/:id/status', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const task = await db.prepare('SELECT project_id, start_date, due_date, open_at, repeat_until FROM tasks WHERE id = ?').bind(id).first();
  if (!task) return c.json({ error: 'Task not found' }, 404);

  const access = await getProjectAccessLevel(db, task.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  const { status } = await c.req.json();
  if (!['todo', 'in_progress', 'done'].includes(status)) {
    return c.json({ error: 'Invalid task status' }, 400);
  }
  const projectDates = await db.prepare('SELECT start_date, end_date FROM projects WHERE id = ?').bind(task.project_id).first();
  const dateError = taskDateRangeError(task, projectDates);
  if (dateError) return c.json({ error: dateError }, 400);

  await db.prepare('UPDATE tasks SET status = ?, last_edited_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(status, user.id, id).run();
  return c.json({ success: true, status });
});

app.delete('/api/tasks/:id', async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: 'Authentication required' }, 401);

  const db = c.env.DB;
  const id = c.req.param('id');
  const task = await db.prepare('SELECT project_id FROM tasks WHERE id = ?').bind(id).first();
  if (!task) return c.json({ error: 'Task not found' }, 404);

  const access = await getProjectAccessLevel(db, task.project_id, user);
  if (!verifyProjectPermission(access, 'edit')) return c.json({ error: 'Requires edit permission on project' }, 403);

  await db.prepare('DELETE FROM tasks WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

export default {
  fetch: (request, env, executionContext) => app.fetch(request, env, executionContext),
  async scheduled(controller, env) {
    const scheduledAt = Number(controller?.scheduledTime) || Date.now();
    const stats = await runDailyDigestSchedule(env, new Date(scheduledAt));
    const alertStats = await runTaskEmailAlertSchedule(env, new Date(scheduledAt));
    console.log('Email schedule completed:', JSON.stringify({ digest: stats, taskAlerts: alertStats }));
  }
};
