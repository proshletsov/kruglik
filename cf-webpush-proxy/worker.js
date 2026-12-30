// Cloudflare Worker: CORS-прокси для PWA Web Push (GitHub Pages -> tgcloud).
// Секреты: BOT_TOKEN (Telegram bot token) и TGCLOUD_WEBPUSH_URL (полный URL /api/webpush).
// В коде секретов нет; Worker сам подписывает свежий initData через HMAC-SHA256.

const ALLOWED_ORIGIN = 'https://proshletsov.github.io';
const MAX_BODY_BYTES = 64 * 1024;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
};

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

async function hmacSha256(keyBytes, messageBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, messageBytes));
}

export async function buildInitData(botToken, nowMs = Date.now()) {
  const encoder = new TextEncoder();
  const authDate = String(Math.floor(nowMs / 1000));
  const user = JSON.stringify({ id: 1, first_name: 'Kruglik', username: 'kruglik_webpush' });
  const dataCheckString = `auth_date=${authDate}\nuser=${user}`;
  const secret = await hmacSha256(encoder.encode('WebAppData'), encoder.encode(String(botToken)));
  const hash = bytesToHex(await hmacSha256(secret, encoder.encode(dataCheckString)));
  const params = new URLSearchParams();
  params.set('auth_date', authDate);
  params.set('user', user);
  params.set('hash', hash);
  return params.toString();
}

async function readBody(request) {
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

export default {
  async fetch(request, env) {
    if (request.headers.get('Origin') !== ALLOWED_ORIGIN) {
      return new Response('Forbidden', { status: 403 });
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'POST') {
      return jsonResponse(405, { ok: false, error: 'method_not_allowed' });
    }
    if (!env.BOT_TOKEN || !env.TGCLOUD_WEBPUSH_URL) {
      return jsonResponse(500, { ok: false, error: 'proxy_not_configured' });
    }
    const body = await readBody(request);
    if (body === null) return jsonResponse(413, { ok: false, error: 'payload_too_large' });

    try {
      const initData = await buildInitData(env.BOT_TOKEN);
      const upstream = await fetch(env.TGCLOUD_WEBPUSH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'TMA ' + base64Utf8(initData),
        },
        body,
      });
      const text = await upstream.text();
      return new Response(text, {
        status: upstream.status,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': upstream.headers.get('Content-Type') || 'application/json; charset=utf-8',
        },
      });
    } catch (err) {
      return jsonResponse(502, { ok: false, error: 'upstream_unavailable' });
    }
  },
};
