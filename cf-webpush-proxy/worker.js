// Автономный Cloudflare Worker Web Push для PWA Круглик (GitHub Pages).
// Хранит только deviceToken-hash, push-подписку и обезличенные напоминания
// в KV (WEBPUSH_KV); шлёт VAPID-тикли по Cron Trigger. Секреты — в env Worker:
// VAPID_PUBLIC_KEY, VAPID_PRIVATE_JWK, VAPID_SUBJECT.

const ALLOWED_ORIGIN = 'https://proshletsov.github.io';
const MAX_BODY_BYTES = 64 * 1024;
const KV_PREFIX = 'webpush:';
const KV_INDEX_KEY = 'webpush_index';
const KV_CURSOR_KEY = 'webpush_cursor';
const MAX_DEVICES_IN_INDEX = 10000;
const MAX_REMINDERS = 100;
const MAX_WEBPUSH_PER_TICK = 200;
const REMINDER_HORIZON_MS = 400 * 24 * 60 * 60 * 1000;
const DEVICE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const REMINDER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const NEUTRAL_REMINDER_TEXT = 'Круглик: приближается плановая дата платежа';
const ALLOWED_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];
const RATE_LIMITS = {
  test: { limit: 5, windowSec: 10 * 60 },
  subscribe: { limit: 20, windowSec: 60 * 60 },
};
const VAPID_JWT_TTL_SECONDS = 12 * 60 * 60;
const WEBPUSH_TTL_SECONDS = 86400;
const WEBPUSH_URGENCY = 'normal';
const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
};

class EndpointError extends Error {
  constructor(description, parameters = {}, status = 400) {
    super(description);
    this.parameters = parameters;
    this.status = status;
  }
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function endpointFailure(err) {
  if (err instanceof EndpointError) {
    const status = Number.isInteger(err.status) && err.status >= 400 ? err.status : 400;
    return jsonResponse(status, {
      ok: false,
      error_code: status,
      error_type: 'ENDPOINT_ERROR',
      description: err.message,
      parameters: err.parameters || {},
    });
  }
  return jsonResponse(500, { ok: false, error_code: 500, error_type: 'INTERNAL', description: 'Ошибка сервера' });
}

function base64UrlEncode(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let out = '';
  for (let i = 0; i < data.length; i += 3) {
    const b0 = data[i];
    const b1 = i + 1 < data.length ? data[i + 1] : 0;
    const b2 = i + 2 < data.length ? data[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64URL_ALPHABET[(n >> 18) & 63];
    out += BASE64URL_ALPHABET[(n >> 12) & 63];
    if (i + 1 < data.length) out += BASE64URL_ALPHABET[(n >> 6) & 63];
    if (i + 2 < data.length) out += BASE64URL_ALPHABET[n & 63];
  }
  return out;
}

function utf8Encode(text) {
  return new TextEncoder().encode(String(text == null ? '' : text));
}

function base64UrlEncodeText(text) {
  return base64UrlEncode(utf8Encode(text));
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function timingSafeEqualHex(a, b) {
  const left = String(a || '').toLowerCase();
  const right = String(b || '').toLowerCase();
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', utf8Encode(text));
  return bytesToHex(new Uint8Array(digest));
}

function normalizeCursor(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const raw = value.offset != null ? value.offset : value.cursor;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

// Лёгкий rate-limit через Cloudflare Cache API (без записи в KV).
// При недоступном Cache API (unit-тесты/локальный запуск) проверка пропускается.
async function checkRateLimit(request, bucket) {
  const cfg = RATE_LIMITS[bucket];
  const cache =
    typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
  if (!cfg || !cache) return { ok: true, skipped: true };
  const ip = String(
    (request && request.headers && request.headers.get('CF-Connecting-IP')) || '',
  ).trim();
  if (!ip) return { ok: true, skipped: true };
  const now = Date.now();
  let origin = 'https://kruglik-push.simpsonne1.workers.dev';
  try {
    if (request && request.url) origin = new URL(request.url).origin;
  } catch (err) {
    /* fallback на публичный origin Worker */
  }
  const keyUrl =
    origin + '/__ratelimit/' + bucket + '/' + (await sha256Hex(ip));
  let count = 0;
  let resetAt = 0;
  try {
    const cached = await cache.match(keyUrl);
    if (cached) {
      try {
        const entry = await cached.json();
        if (entry && typeof entry === 'object') {
          count = Number(entry.count) || 0;
          resetAt = Number(entry.resetAt) || 0;
        }
      } catch (err) {
        count = 0;
        resetAt = 0;
      }
    }
  } catch (err) {
    count = 0;
    resetAt = 0;
  }
  if (!resetAt || resetAt <= now) {
    count = 0;
    resetAt = now + cfg.windowSec * 1000;
  }
  if (count >= cfg.limit) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((resetAt - now) / 1000)),
    };
  }
  count++;
  try {
    await cache.put(
      keyUrl,
      new Response(JSON.stringify({ count, resetAt }), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'max-age=' + cfg.windowSec,
        },
      }),
    );
  } catch (err) {
    /* fail-open: если Cache API недоступен, запрос не блокируем */
  }
  return { ok: true };
}

function throwRateLimited(message, result) {
  throw new EndpointError(
    message,
    { code: 'RATE_LIMITED', retry_after: result && result.retryAfterSec ? result.retryAfterSec : 60 },
    429,
  );
}

function parseHttpsEndpoint(endpoint) {
  const raw = String(endpoint == null ? '' : endpoint).trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch (err) {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  const hostname = String(url.hostname || '').toLowerCase();
  if (!hostname || hostname.endsWith('.')) return null;
  return { origin: url.origin, hostname };
}

function isAllowedPushEndpoint(endpoint) {
  const parsed = parseHttpsEndpoint(endpoint);
  if (!parsed) return false;
  return ALLOWED_PUSH_HOST_SUFFIXES.some(
    (suffix) => parsed.hostname === suffix || parsed.hostname.endsWith('.' + suffix),
  );
}

export function normalizePushSubscription(subscription) {
  if (!subscription || typeof subscription !== 'object' || Array.isArray(subscription)) {
    return null;
  }
  const endpoint = String(subscription.endpoint || '').trim();
  if (!endpoint || endpoint.length > 4096 || !isAllowedPushEndpoint(endpoint)) return null;
  const keys =
    subscription.keys && typeof subscription.keys === 'object' ? subscription.keys : {};
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (!p256dh || !auth || p256dh.length > 2048 || auth.length > 2048) return null;
  return { endpoint, keys: { p256dh, auth } };
}

export function normalizeWebPushConfig(config) {
  const src = config && typeof config === 'object' ? config : {};
  const publicKey = String(
    src.publicKey != null ? src.publicKey : src.VAPID_PUBLIC_KEY != null ? src.VAPID_PUBLIC_KEY : '',
  ).trim();
  const subject = String(
    src.subject != null ? src.subject : src.VAPID_SUBJECT != null ? src.VAPID_SUBJECT : '',
  ).trim();
  let privateJwk =
    src.privateJwk != null
      ? src.privateJwk
      : src.VAPID_PRIVATE_JWK != null
        ? src.VAPID_PRIVATE_JWK
        : '';
  if (typeof privateJwk === 'string') {
    const text = privateJwk.trim();
    if (!text) privateJwk = null;
    else {
      try {
        privateJwk = JSON.parse(text);
      } catch (err) {
        privateJwk = null;
      }
    }
  }
  if (!privateJwk || typeof privateJwk !== 'object' || Array.isArray(privateJwk)) {
    privateJwk = null;
  }
  return { publicKey, privateJwk, subject };
}

function workerPushConfig(env) {
  const cfg = normalizeWebPushConfig({
    publicKey: env && env.VAPID_PUBLIC_KEY,
    privateJwk: env && env.VAPID_PRIVATE_JWK,
    subject: env && env.VAPID_SUBJECT,
  });
  return cfg.publicKey && cfg.privateJwk && cfg.subject ? cfg : null;
}

export async function buildVapidJwt(endpoint, config, options = {}) {
  if (!isAllowedPushEndpoint(endpoint)) throw new Error('Некорректный push-endpoint');
  const parsed = parseHttpsEndpoint(endpoint);
  const cfg = normalizeWebPushConfig(config);
  if (!cfg.publicKey || !cfg.privateJwk || !cfg.subject) {
    throw new Error('Web Push VAPID не настроен');
  }
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.sign !== 'function') {
    throw new Error('Web Crypto API недоступен');
  }
  const nowMs =
    options && Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const ttlSeconds =
    options && Number.isFinite(Number(options.ttlSeconds)) && Number(options.ttlSeconds) > 0
      ? Math.floor(Number(options.ttlSeconds))
      : VAPID_JWT_TTL_SECONDS;
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const header = base64UrlEncodeText(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = base64UrlEncodeText(
    JSON.stringify({ aud: parsed.origin, exp, sub: cfg.subject }),
  );
  const signingInput = header + '.' + payload;
  const key = await subtle.importKey(
    'jwk',
    cfg.privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const signature = await subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    utf8Encode(signingInput),
  );
  const signatureBytes = new Uint8Array(signature);
  if (signatureBytes.length !== 64) throw new Error('Некорректная длина подписи ES256');
  return signingInput + '.' + base64UrlEncode(signatureBytes);
}

export async function sendWebPush(subscription, config, options = {}) {
  const normalized = normalizePushSubscription(subscription);
  const cfg = normalizeWebPushConfig(config);
  if (!normalized || !cfg.publicKey || !cfg.privateJwk || !cfg.subject) {
    return { ok: false, status: 0, gone: false };
  }
  let jwt;
  try {
    jwt = await buildVapidJwt(normalized.endpoint, cfg, options);
  } catch (err) {
    return { ok: false, status: 0, gone: false };
  }
  try {
    const response = await fetch(normalized.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'vapid t=' + jwt + ', k=' + cfg.publicKey,
        TTL: String(WEBPUSH_TTL_SECONDS),
        Urgency: WEBPUSH_URGENCY,
      },
    });
    const status = Number(response && response.status) || 0;
    return { ok: status >= 200 && status < 300, status, gone: status === 404 || status === 410 };
  } catch (err) {
    return { ok: false, status: 0, gone: false };
  }
}

export function isValidDeviceToken(deviceToken) {
  return DEVICE_TOKEN_RE.test(String(deviceToken == null ? '' : deviceToken).trim());
}

export async function deviceIdFromToken(deviceToken) {
  const token = String(deviceToken == null ? '' : deviceToken).trim();
  return token ? sha256Hex(token) : '';
}

export function normalizeReminderList(input, nowMs = Date.now()) {
  if (!Array.isArray(input)) return [];
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const seen = new Set();
  const out = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const at = Number(item.at);
    if (!Number.isFinite(at) || at <= 0) continue;
    if (at < now - 60 * 1000) continue;
    if (at > now + REMINDER_HORIZON_MS) continue;
    const rawId = item.id != null ? String(item.id) : '';
    let id;
    if (rawId) {
      if (!REMINDER_ID_RE.test(rawId)) continue;
      id = rawId;
    } else {
      id = `r-${Math.round(at)}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, at: Math.round(at), text: NEUTRAL_REMINDER_TEXT });
    if (out.length >= MAX_REMINDERS) break;
  }
  out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

async function readKvJson(kv, key) {
  const raw = await kv.get(key);
  if (raw == null) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch (err) {
      return null;
    }
  }
  return raw;
}

async function writeKvJson(kv, key, value) {
  await kv.put(key, JSON.stringify(value));
}

function normalizeIndex(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const id = String(item == null ? '' : item).trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  out.sort();
  return out;
}

async function readIndex(kv) {
  return normalizeIndex(await readKvJson(kv, KV_INDEX_KEY));
}

async function writeIndex(kv, ids) {
  await writeKvJson(kv, KV_INDEX_KEY, normalizeIndex(ids).slice(0, MAX_DEVICES_IN_INDEX));
}

async function addToIndex(kv, deviceId) {
  const list = await readIndex(kv);
  if (!list.includes(deviceId)) list.push(deviceId);
  await writeIndex(kv, list);
}

async function removeFromIndex(kv, deviceId) {
  const list = await readIndex(kv);
  if (!list.includes(deviceId)) return;
  await writeIndex(
    kv,
    list.filter((item) => item !== deviceId),
  );
}

function deviceKey(deviceId) {
  return KV_PREFIX + deviceId;
}

async function getDevicePush(kv, deviceId) {
  const raw = await readKvJson(kv, deviceKey(deviceId));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw;
}

async function removeDevicePush(kv, deviceId) {
  try {
    await kv.delete(deviceKey(deviceId));
  } catch (err) {
    /* ключа могло не быть */
  }
  await removeFromIndex(kv, deviceId);
}

async function upsertDevicePush(kv, data) {
  const record = {
    deviceId: data.deviceId,
    tokenHash: data.tokenHash || data.deviceId,
    subscription: data.subscription,
    updated_at: new Date().toISOString(),
    reminders: data.reminders,
  };
  await writeKvJson(kv, deviceKey(record.deviceId), record);
  await addToIndex(kv, record.deviceId);
  return record;
}

async function readLimitedBody(request) {
  const length = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      try {
        await reader.cancel();
      } catch (err) {
        /* поток уже закрыт */
      }
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function parseWebPushInput(bytes) {
  const text = new TextDecoder().decode(bytes).trim();
  if (!text) return {};
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (err) {
    throw new EndpointError('Некорректный JSON в теле запроса', { code: 'BAD_JSON' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new EndpointError('Ожидается JSON-объект', { code: 'BAD_BODY' });
  }
  return payload;
}

async function handleWebPush(payload, env, pushConfig, request) {
  const kv = env.WEBPUSH_KV;
  const deviceToken = String(payload.deviceToken == null ? '' : payload.deviceToken).trim();
  if (!deviceToken) throw new EndpointError('Нужен токен устройства', { code: 'UNAUTHORIZED' });
  if (!isValidDeviceToken(deviceToken)) {
    throw new EndpointError('Некорректный токен устройства', { code: 'BAD_DEVICE_TOKEN' });
  }
  const deviceId = await deviceIdFromToken(deviceToken);
  const existing = await getDevicePush(kv, deviceId);
  if (existing && !timingSafeEqualHex(existing.tokenHash, deviceId)) {
    throw new EndpointError('Неверный токен устройства', { code: 'UNAUTHORIZED' });
  }
  if (payload.unsubscribe === true) {
    await removeDevicePush(kv, deviceId);
    return { ok: true, unsubscribed: true };
  }
  const subscription = normalizePushSubscription(payload.subscription);
  if (!subscription) {
    throw new EndpointError('Некорректная push-подписка', { code: 'BAD_SUBSCRIPTION' });
  }
  const isNewDevice = !existing;
  if (isNewDevice) {
    const index = await readIndex(kv);
    if (index.length >= MAX_DEVICES_IN_INDEX) {
      throw new EndpointError('Достигнут лимит устройств', { code: 'INDEX_FULL' }, 429);
    }
  }
  if (payload.test === true) {
    const limited = await checkRateLimit(request, 'test');
    if (!limited.ok) throwRateLimited('Слишком много тестовых Web Push запросов', limited);
    const sent = await sendWebPush(subscription, pushConfig);
    if (!sent.ok) {
      throw new EndpointError('Не удалось отправить тестовый Web Push', {
        code: sent.gone ? 'WEBPUSH_GONE' : 'WEBPUSH_SEND_FAILED',
      });
    }
    return { ok: true, test: true, sent: 1 };
  }
  if (!Array.isArray(payload.reminders)) {
    throw new EndpointError('Поле reminders должно быть массивом', { code: 'BAD_REMINDERS' });
  }
  const reminders = normalizeReminderList(payload.reminders, Date.now());
  if (isNewDevice) {
    const limited = await checkRateLimit(request, 'subscribe');
    if (!limited.ok) throwRateLimited('Слишком много новых подписок', limited);
  }
  const record = await upsertDevicePush(kv, {
    deviceId,
    tokenHash: deviceId,
    subscription,
    reminders,
  });
  return { ok: true, count: record.reminders.length };
}

async function handleFetch(request, env) {
  if (request.headers.get('Origin') !== ALLOWED_ORIGIN) {
    return new Response('Forbidden', { status: 403 });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'method_not_allowed' });
  }
  const pushConfig = workerPushConfig(env);
  if (!env || !env.WEBPUSH_KV || !pushConfig) {
    return jsonResponse(500, { ok: false, error: 'worker_not_configured' });
  }
  const body = await readLimitedBody(request);
  if (body === null) return jsonResponse(413, { ok: false, error: 'payload_too_large' });
  try {
    const payload = parseWebPushInput(body);
    const result = await handleWebPush(payload, env, pushConfig, request);
    return jsonResponse(200, { ok: true, result });
  } catch (err) {
    return endpointFailure(err);
  }
}

export async function scheduled(event, env, ctx) {
  const nowMs =
    event && Number.isFinite(Number(event.scheduledTime)) ? Number(event.scheduledTime) : Date.now();
  const summary = {
    checked: 0,
    sent: 0,
    errors: 0,
    skipped: 0,
    removed: 0,
    at: new Date(nowMs).toISOString(),
  };
  const kv = env && env.WEBPUSH_KV;
  const pushConfig = workerPushConfig(env);
  if (!kv || !pushConfig) {
    summary.errors++;
    return summary;
  }
  let ids = [];
  try {
    ids = await readIndex(kv);
  } catch (err) {
    summary.errors++;
    return summary;
  }
  let cursor = 0;
  try {
    cursor = normalizeCursor(await readKvJson(kv, KV_CURSOR_KEY));
  } catch (err) {
    summary.errors++;
  }
  const total = ids.length;
  const start = total ? ((cursor % total) + total) % total : 0;
  const ordered = total ? ids.slice(start).concat(ids.slice(0, start)) : [];
  const keptIndex = [];
  let processed = 0;
  for (const deviceId of ordered) {
    if (summary.checked >= MAX_WEBPUSH_PER_TICK) {
      summary.skipped++;
      keptIndex.push(deviceId);
      continue;
    }
    summary.checked++;
    processed++;
    let record = null;
    try {
      record = await getDevicePush(kv, deviceId);
    } catch (err) {
      summary.errors++;
      keptIndex.push(deviceId);
      continue;
    }
    if (!record || !record.subscription) {
      try {
        await kv.delete(deviceKey(deviceId));
        summary.removed++;
      } catch (err) {
        summary.errors++;
        keptIndex.push(deviceId);
      }
      continue;
    }
    const reminders = Array.isArray(record.reminders) ? record.reminders : [];
    const due = reminders.filter(
      (r) => r && Number.isFinite(Number(r.at)) && Number(r.at) <= nowMs,
    );
    if (!due.length) {
      keptIndex.push(deviceId);
      continue;
    }
    const pending = reminders.filter(
      (r) => r && Number.isFinite(Number(r.at)) && Number(r.at) > nowMs,
    );
    const result = await sendWebPush(record.subscription, pushConfig, { nowMs });
    if (result.ok) {
      summary.sent++;
      if (pending.length) {
        try {
          await writeKvJson(kv, deviceKey(deviceId), {
            ...record,
            reminders: pending,
            updated_at: new Date().toISOString(),
          });
          keptIndex.push(deviceId);
        } catch (err) {
          summary.errors++;
          keptIndex.push(deviceId);
        }
      } else {
        try {
          await kv.delete(deviceKey(deviceId));
          summary.removed++;
        } catch (err) {
          summary.errors++;
          keptIndex.push(deviceId);
        }
      }
    } else if (result.gone) {
      try {
        await kv.delete(deviceKey(deviceId));
        summary.removed++;
      } catch (err) {
        summary.errors++;
        keptIndex.push(deviceId);
      }
    } else {
      summary.errors++;
      keptIndex.push(deviceId);
    }
  }
  try {
    await writeIndex(kv, keptIndex);
  } catch (err) {
    summary.errors++;
  }
  try {
    const nextOffset = total ? (start + processed) % total : 0;
    await writeKvJson(kv, KV_CURSOR_KEY, { offset: nextOffset });
  } catch (err) {
    summary.errors++;
  }
  return summary;
}

export default {
  fetch: handleFetch,
  scheduled,
};
