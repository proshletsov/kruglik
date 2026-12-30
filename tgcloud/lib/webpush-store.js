// Хранилище Web Push подписок PWA в KV.
// Ключ устройства: cardminder:webpush:<deviceId>, индекс: cardminder:webpush_index.
// deviceId = hex SHA-256(deviceToken), tokenHash хранится для constant-time проверки.

import { kv } from 'sdk';
import { mutateKey } from './store.js';
import { normalizeReminderList } from './reminders-store.js';
import { sha256Bytes, bytesToHex } from './initdata.js';
import { utf8Encode } from './format.js';
import { normalizePushSubscription } from './webpush.js';

export const WEBPUSH_PREFIX = 'cardminder:webpush:';
export const WEBPUSH_INDEX_KEY = 'cardminder:webpush_index';
export const MAX_DEVICES_IN_INDEX = 10000;
export const DEVICE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function isValidDeviceToken(deviceToken) {
  return DEVICE_TOKEN_RE.test(String(deviceToken == null ? '' : deviceToken).trim());
}

export function deviceIdFromToken(deviceToken) {
  const token = String(deviceToken == null ? '' : deviceToken).trim();
  if (!token) return '';
  return bytesToHex(sha256Bytes(utf8Encode(token)));
}

function resolveDeviceId(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (/^[a-f0-9]{64}$/i.test(raw)) return raw.toLowerCase();
  return deviceIdFromToken(raw);
}

export function normalizeDeviceId(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!/^[a-f0-9]{64}$/i.test(raw)) return '';
  return raw.toLowerCase();
}

export function deviceTokenKey(deviceId) {
  return WEBPUSH_PREFIX + String(deviceId);
}

async function readIndex() {
  let raw;
  try {
    raw = await kv.get(WEBPUSH_INDEX_KEY, { consistent: true });
  } catch (err) {
    raw = await kv.get(WEBPUSH_INDEX_KEY);
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map(function (value) {
      return String(value == null ? '' : value).toLowerCase();
    })
    .filter(function (value) {
      return /^[a-f0-9]{64}$/.test(value);
    });
}

async function addDeviceToIndex(deviceId) {
  const id = normalizeDeviceId(deviceId);
  if (!id) return;
  await mutateKey(WEBPUSH_INDEX_KEY, function (current) {
    const list = Array.isArray(current)
      ? current
          .map(function (value) {
            return String(value == null ? '' : value).toLowerCase();
          })
          .filter(function (value) {
            return /^[a-f0-9]{64}$/.test(value);
          })
      : [];
    if (list.includes(id)) return { result: list };
    list.push(id);
    list.sort();
    return { next: list.slice(0, MAX_DEVICES_IN_INDEX), result: list };
  });
}

async function removeDeviceFromIndex(deviceId) {
  const id = normalizeDeviceId(deviceId);
  if (!id) return;
  const current = await readIndex();
  if (!current.includes(id)) return;
  await mutateKey(WEBPUSH_INDEX_KEY, function (raw) {
    const list = Array.isArray(raw)
      ? raw
          .map(function (value) {
            return String(value == null ? '' : value).toLowerCase();
          })
          .filter(function (value) {
            return /^[a-f0-9]{64}$/.test(value);
          })
      : [];
    const next = list.filter(function (value) {
      return value !== id;
    });
    return { next: next.length ? next : [], result: next };
  });
}

export async function listDeviceIds() {
  const list = await readIndex();
  return list
    .filter(function (value, index, array) {
      return array.indexOf(value) === index;
    })
    .sort();
}

export async function getDevicePush(deviceId) {
  const id = resolveDeviceId(deviceId);
  if (!id) return null;
  let raw;
  try {
    raw = await kv.get(WEBPUSH_PREFIX + id, { consistent: true });
  } catch (err) {
    raw = await kv.get(WEBPUSH_PREFIX + id);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw;
}

export async function removeDevicePush(deviceId) {
  const id = resolveDeviceId(deviceId);
  if (!id) return false;
  let removed = false;
  try {
    removed = Boolean(await kv.delete(WEBPUSH_PREFIX + id));
  } catch (err) {
    /* ключа могло не быть */
  }
  await removeDeviceFromIndex(id);
  return removed;
}

function resolveUpsertArgs(first, second, third, fourth) {
  let deviceId = '';
  let tokenHash = '';
  let subscription = null;
  let reminders = [];
  if (first && typeof first === 'object' && !Array.isArray(first)) {
    const input = first;
    if (input.deviceToken) deviceId = deviceIdFromToken(input.deviceToken);
    else if (input.deviceId) deviceId = resolveDeviceId(input.deviceId);
    tokenHash =
      input.tokenHash != null
        ? String(input.tokenHash).trim().toLowerCase()
        : deviceId;
    subscription = input.subscription != null ? input.subscription : second;
    reminders = input.reminders != null ? input.reminders : third;
  } else {
    deviceId = resolveDeviceId(first);
    if (typeof second === 'string' && third && typeof third === 'object') {
      tokenHash = second.trim().toLowerCase();
      if (third.subscription && typeof third.subscription === 'object') {
        subscription = third.subscription;
        reminders = fourth != null ? fourth : third.reminders;
      } else {
        subscription = third;
        reminders = fourth;
      }
    } else if (second && typeof second === 'object' && second.subscription) {
      tokenHash =
        second.tokenHash != null
          ? String(second.tokenHash).trim().toLowerCase()
          : deviceId;
      subscription = second.subscription;
      reminders = third != null ? third : second.reminders;
    } else {
      tokenHash = tokenHash || deviceId;
      subscription = second;
      reminders = third;
    }
  }
  return {
    deviceId: deviceId,
    tokenHash: tokenHash || deviceId,
    subscription: subscription,
    reminders: reminders,
  };
}

export async function upsertDevicePush(first, second, third, fourth) {
  const args = resolveUpsertArgs(first, second, third, fourth);
  if (!args.deviceId) throw new Error('Некорректный deviceId');
  const subscription = normalizePushSubscription(args.subscription);
  if (!subscription) throw new Error('Некорректная push-подписка');
  const reminders = normalizeReminderList(Array.isArray(args.reminders) ? args.reminders : []);
  const record = {
    deviceId: args.deviceId,
    tokenHash: args.tokenHash,
    subscription: subscription,
    updated_at: new Date().toISOString(),
    reminders: reminders,
  };
  await mutateKey(WEBPUSH_PREFIX + args.deviceId, function () {
    return { next: record, result: record };
  });
  await addDeviceToIndex(args.deviceId);
  return record;
}
