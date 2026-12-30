// Обработка очереди Web Push из cron tasks/runReminders.
// Хранилище и отправка — в webpush-store.js/webpush.js; здесь только тик рассылки.

import { kv } from 'sdk';
import {
  listDeviceIds,
  getDevicePush,
  upsertDevicePush,
  removeDevicePush,
} from './webpush-store.js';
import { sendWebPush } from './webpush.js';
import { VAPID_PUBLIC_KEY, VAPID_PRIVATE_JWK, VAPID_SUBJECT } from './config.js';

export const MAX_WEBPUSH_PER_TICK = 200;
export const WEBPUSH_CURSOR_KEY = 'cardminder:webpush_cursor';

function normalizeCursor(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const raw = value.offset != null ? value.offset : value.cursor;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

async function readCursor() {
  try {
    return normalizeCursor(await kv.get(WEBPUSH_CURSOR_KEY, { consistent: true }));
  } catch (err) {
    try {
      return normalizeCursor(await kv.get(WEBPUSH_CURSOR_KEY));
    } catch (err2) {
      return 0;
    }
  }
}

async function writeCursor(offset) {
  try {
    await kv.set(WEBPUSH_CURSOR_KEY, { offset });
    return true;
  } catch (err) {
    return false;
  }
}

export async function runWebPushReminders(options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const maxPerTick =
    Number.isFinite(Number(options.maxPerTick)) && Number(options.maxPerTick) > 0
      ? Math.floor(Number(options.maxPerTick))
      : MAX_WEBPUSH_PER_TICK;
  const webpushConfig = options.config || {
    publicKey: VAPID_PUBLIC_KEY,
    privateJwk: VAPID_PRIVATE_JWK,
    subject: VAPID_SUBJECT,
  };

  let webpushChecked = 0;
  let webpushSent = 0;
  let webpushErrors = 0;
  let webpushSkipped = 0;
  let webpushRemoved = 0;
  let deviceIds = [];
  try {
    deviceIds = await listDeviceIds();
  } catch (err) {
    webpushErrors++;
    console.warn('runReminders: webpush index read failed', {
      error: err?.message || String(err),
    });
  }
  const cursor = await readCursor();
  const total = deviceIds.length;
  const start = total ? ((cursor % total) + total) % total : 0;
  const ordered = total ? deviceIds.slice(start).concat(deviceIds.slice(0, start)) : [];
  for (const deviceId of ordered) {
    if (webpushChecked >= maxPerTick) {
      webpushSkipped++;
      continue;
    }
    webpushChecked++;
    let record = null;
    try {
      record = await getDevicePush(deviceId);
    } catch (err) {
      webpushErrors++;
      console.warn('runReminders: webpush read failed', {
        deviceId,
        error: err?.message || String(err),
      });
      continue;
    }
    if (!record || !record.subscription) {
      try {
        await removeDevicePush(deviceId);
        webpushRemoved++;
      } catch (err) {
        webpushErrors++;
      }
      continue;
    }
    const reminders = Array.isArray(record.reminders) ? record.reminders : [];
    const due = reminders.filter(
      (r) => r && Number.isFinite(Number(r.at)) && Number(r.at) <= nowMs,
    );
    if (!due.length) continue;
    const pending = reminders.filter(
      (r) => r && Number.isFinite(Number(r.at)) && Number(r.at) > nowMs,
    );
    const result = await sendWebPush(record.subscription, webpushConfig);
    if (result.ok) {
      webpushSent++;
      try {
        if (pending.length) {
          await upsertDevicePush({
            deviceId,
            tokenHash: record.tokenHash || deviceId,
            subscription: record.subscription,
            reminders: pending,
          });
        } else {
          await removeDevicePush(deviceId);
          webpushRemoved++;
        }
      } catch (err) {
        webpushErrors++;
        console.warn('runReminders: webpush save failed', {
          deviceId,
          error: err?.message || String(err),
        });
      }
    } else if (result.gone) {
      try {
        await removeDevicePush(deviceId);
        webpushRemoved++;
      } catch (err) {
        webpushErrors++;
      }
    } else {
      webpushErrors++;
      console.warn('runReminders: webpush send failed', {
        deviceId,
        status: result.status,
      });
    }
  }
  const nextOffset = total ? (start + webpushChecked) % total : 0;
  if (!(await writeCursor(nextOffset))) webpushErrors++;
  return {
    checked: webpushChecked,
    sent: webpushSent,
    errors: webpushErrors,
    skipped: webpushSkipped,
    removed: webpushRemoved,
  };
}
