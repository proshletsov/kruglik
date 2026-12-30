// Web Push (tickle, RFC 8030 / RFC 8292) для PWA на V8-изоляте tgcloud.
// JWT VAPID подписывается ES256 через глобальный Web Crypto API (crypto.subtle),
// без Node built-ins (node:crypto, Buffer, process).

import { fetch } from 'sdk';
import { utf8Encode } from './format.js';

export const VAPID_JWT_TTL_SECONDS = 12 * 60 * 60;
export const WEBPUSH_TTL_SECONDS = 86400;
export const WEBPUSH_URGENCY = 'normal';
export const ALLOWED_PUSH_HOST_SUFFIXES = [
  'googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(bytes) {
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

function base64UrlEncodeText(text) {
  return base64UrlEncode(utf8Encode(text));
}

function parseHttpsEndpoint(endpoint) {
  const raw = String(endpoint == null ? '' : endpoint).trim();
  if (!raw) return null;
  if (typeof URL === 'function') {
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
  // Fallback для изолята без глобального URL.
  const match = /^https:\/\/([^/?#]+)([^?#]*)?(\?[^#]*)?(#.*)?$/i.exec(raw);
  if (!match) return null;
  const authority = match[1];
  if (authority.includes('@') || authority.startsWith('[')) return null;
  const colon = authority.lastIndexOf(':');
  let hostname = authority;
  if (colon >= 0) {
    const port = authority.slice(colon + 1);
    if (port !== '443') return null;
    hostname = authority.slice(0, colon);
  }
  hostname = hostname.toLowerCase();
  if (!hostname || hostname.endsWith('.')) return null;
  return { origin: 'https://' + hostname, hostname };
}

export function isAllowedPushEndpoint(endpoint) {
  const parsed = parseHttpsEndpoint(endpoint);
  if (!parsed) return false;
  return ALLOWED_PUSH_HOST_SUFFIXES.some(function (suffix) {
    return parsed.hostname === suffix || parsed.hostname.endsWith('.' + suffix);
  });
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
    src.publicKey != null
      ? src.publicKey
      : src.public_key != null
        ? src.public_key
        : src.VAPID_PUBLIC_KEY != null
          ? src.VAPID_PUBLIC_KEY
          : '',
  ).trim();
  const subject = String(
    src.subject != null
      ? src.subject
      : src.VAPID_SUBJECT != null
        ? src.VAPID_SUBJECT
        : '',
  ).trim();
  let privateJwk =
    src.privateJwk != null
      ? src.privateJwk
      : src.private_jwk != null
        ? src.private_jwk
        : src.VAPID_PRIVATE_JWK != null
          ? src.VAPID_PRIVATE_JWK
          : '';
  if (typeof privateJwk === 'string') {
    const text = privateJwk.trim();
    if (!text) {
      privateJwk = null;
    } else {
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

export async function buildVapidJwt(endpoint, config, options = {}) {
  if (!isAllowedPushEndpoint(endpoint)) {
    throw new Error('Некорректный push-endpoint');
  }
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
    options &&
    Number.isFinite(Number(options.ttlSeconds)) &&
    Number(options.ttlSeconds) > 0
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
  if (signatureBytes.length !== 64) {
    throw new Error('Некорректная длина подписи ES256');
  }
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
      headers: {
        Authorization: 'vapid t=' + jwt + ', k=' + cfg.publicKey,
        TTL: String(WEBPUSH_TTL_SECONDS),
        Urgency: WEBPUSH_URGENCY,
      },
    });
    const status = Number(response && response.status) || 0;
    return {
      ok: status >= 200 && status < 300,
      status,
      gone: status === 404 || status === 410,
    };
  } catch (err) {
    return { ok: false, status: 0, gone: false };
  }
}
