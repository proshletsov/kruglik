// Web Push (tickle, RFC 8030 / RFC 8292) для PWA на V8-изоляте tgcloud.
// JWT VAPID подписывается ES256: Web Crypto, а при отсутствии ECDSA в изоляте —
// pure-JS P-256; без Node built-ins (node:crypto, Buffer, process).

import { fetch } from 'sdk';
import { utf8Encode } from './format.js';
import { sha256Bytes } from './initdata.js';

export const VAPID_JWT_TTL_SECONDS = 12 * 60 * 60;
export const WEBPUSH_TTL_SECONDS = 86400;
export const WEBPUSH_URGENCY = 'normal';
export const ALLOWED_PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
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

function base64UrlDecodeBytes(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return new Uint8Array(0);
  const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const out = [];
  for (let i = 0; i < padded.length; i += 4) {
    const chunk = padded.slice(i, i + 4);
    const a = alphabet.indexOf(chunk[0]);
    const b = alphabet.indexOf(chunk[1]);
    const c = chunk[2] === '=' ? -1 : alphabet.indexOf(chunk[2]);
    const d = chunk[3] === '=' ? -1 : alphabet.indexOf(chunk[3]);
    if (a < 0 || b < 0 || (chunk[2] !== '=' && c < 0) || (chunk[3] !== '=' && d < 0)) {
      throw new Error('Некорректный base64url');
    }
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    out.push((n >> 16) & 255);
    if (c >= 0) out.push((n >> 8) & 255);
    if (d >= 0) out.push(n & 255);
  }
  return new Uint8Array(out);
}

function bytesToBigInt(bytes) {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex ? BigInt('0x' + hex) : 0n;
}

function bigIntTo32Bytes(value) {
  let hex = value.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  if (hex.length > 64) hex = hex.slice(hex.length - 64);
  hex = hex.padStart(64, '0');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_A = P256_P - 3n;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const P256_GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

function modP(value) {
  const r = value % P256_P;
  return r < 0n ? r + P256_P : r;
}

function modN(value) {
  const r = value % P256_N;
  return r < 0n ? r + P256_N : r;
}

function modInv(value, modulus) {
  if (value === 0n) throw new Error('Обратный элемент не существует');
  let t = 0n;
  let newT = 1n;
  let r = modulus;
  let newR = value % modulus;
  if (newR < 0n) newR += modulus;
  while (newR !== 0n) {
    const q = r / newR;
    const nextT = t - q * newT;
    t = newT;
    newT = nextT;
    const nextR = r - q * newR;
    r = newR;
    newR = nextR;
  }
  if (r !== 1n) throw new Error('Обратный элемент не существует');
  return t < 0n ? t + modulus : t;
}

function jacDouble(point) {
  const X = point[0];
  const Y = point[1];
  const Z = point[2];
  if (Z === 0n || Y === 0n) return [0n, 1n, 0n];
  const Y2 = modP(Y * Y);
  const S = modP(4n * X * Y2);
  const Z2 = modP(Z * Z);
  const Z4 = modP(Z2 * Z2);
  const M = modP(3n * X * X + P256_A * Z4);
  const X3 = modP(M * M - 2n * S);
  const Y4 = modP(Y2 * Y2);
  const Y3 = modP(M * (S - X3) - 8n * Y4);
  const Z3 = modP(2n * Y * Z);
  return [X3, Y3, Z3];
}

function jacAdd(p1, p2) {
  if (p1[2] === 0n) return p2;
  if (p2[2] === 0n) return p1;
  const X1 = p1[0];
  const Y1 = p1[1];
  const Z1 = p1[2];
  const X2 = p2[0];
  const Y2 = p2[1];
  const Z2 = p2[2];
  const Z1Z1 = modP(Z1 * Z1);
  const Z2Z2 = modP(Z2 * Z2);
  const U1 = modP(X1 * Z2Z2);
  const U2 = modP(X2 * Z1Z1);
  const S1 = modP(Y1 * Z2 * Z2Z2);
  const S2 = modP(Y2 * Z1 * Z1Z1);
  if (U1 === U2) {
    if (S1 === S2) return jacDouble(p1);
    return [0n, 1n, 0n];
  }
  const H = modP(U2 - U1);
  const R = modP(S2 - S1);
  const H2 = modP(H * H);
  const H3 = modP(H2 * H);
  const U1H2 = modP(U1 * H2);
  const X3 = modP(R * R - H3 - 2n * U1H2);
  const Y3 = modP(R * (U1H2 - X3) - S1 * H3);
  const Z3 = modP(H * Z1 * Z2);
  return [X3, Y3, Z3];
}

function scalarMul(k, x, y) {
  let result = [0n, 1n, 0n];
  let addend = [modP(x), modP(y), 1n];
  let scalar = k;
  while (scalar > 0n) {
    if (scalar & 1n) result = jacAdd(result, addend);
    addend = jacDouble(addend);
    scalar >>= 1n;
  }
  return result;
}

function pointToAffine(point) {
  if (point[2] === 0n) throw new Error('Бесконечная точка');
  const zInv = modInv(point[2], P256_P);
  const zInv2 = modP(zInv * zInv);
  const zInv3 = modP(zInv2 * zInv);
  return [modP(point[0] * zInv2), modP(point[1] * zInv3)];
}

function randomScalar() {
  for (let attempt = 0; attempt < 64; attempt++) {
    const bytes = new Uint8Array(32);
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    const n = bytesToBigInt(bytes) % (P256_N - 1n);
    if (n >= 1n) return n + 1n;
  }
  throw new Error('Не удалось сгенерировать k');
}

export function signEs256Raw(signingInput, privateJwk) {
  let jwk = privateJwk;
  if (typeof jwk === 'string') jwk = JSON.parse(jwk);
  if (!jwk || typeof jwk !== 'object' || typeof jwk.d !== 'string') {
    throw new Error('Некорректный приватный JWK');
  }
  const d = bytesToBigInt(base64UrlDecodeBytes(jwk.d)) % P256_N;
  if (d <= 0n) throw new Error('Некорректный приватный ключ');
  const hash = sha256Bytes(utf8Encode(String(signingInput || '')));
  const z = bytesToBigInt(hash);
  for (let attempt = 0; attempt < 128; attempt++) {
    const k = randomScalar();
    const point = pointToAffine(scalarMul(k, P256_GX, P256_GY));
    const r = point[0] % P256_N;
    if (r === 0n) continue;
    const s = modN(modInv(k, P256_N) * (z + r * d));
    if (s === 0n) continue;
    const rb = bigIntTo32Bytes(r);
    const sb = bigIntTo32Bytes(s);
    const out = new Uint8Array(64);
    out.set(rb, 0);
    out.set(sb, 32);
    return out;
  }
  throw new Error('Не удалось подписать ES256');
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
  let signatureBytes = null;
  if (subtle && typeof subtle.importKey === 'function' && typeof subtle.sign === 'function') {
    try {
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
      const raw = new Uint8Array(signature);
      if (raw.length === 64) signatureBytes = raw;
    } catch (err) {
      signatureBytes = null;
    }
  }
  if (!signatureBytes) {
    // В V8-изоляте tgcloud crypto.subtle не поддерживает ECDSA P-256;
    // используем совместимый pure-JS ES256 (SHA-256 уже посчитан выше).
    signatureBytes = signEs256Raw(signingInput, cfg.privateJwk);
  }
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
      redirect: 'error',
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
