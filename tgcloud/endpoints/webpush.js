// POST /api/webpush — регистрация PWA-устройства и обезличенных напоминаний.
// Принимает JSON-строку/объект (в т.ч. Content-Type: text/plain;charset=UTF-8
// как simple request без CORS-preflight).
// Zero-Knowledge: на сервер уходят только deviceToken, subscription и даты/время.

import { EndpointError } from 'sdk';
import { VAPID_PUBLIC_KEY, VAPID_PRIVATE_JWK, VAPID_SUBJECT } from '../lib/config.js';
import { timingSafeEqualHex } from '../lib/initdata.js';
import { normalizePushSubscription, sendWebPush } from '../lib/webpush.js';
import {
  deviceIdFromToken,
  getDevicePush,
  isValidDeviceToken,
  removeDevicePush,
  upsertDevicePush,
} from '../lib/webpush-store.js';
import { normalizeReminderList } from '../lib/reminders-store.js';

export function parseWebPushInput(rawInput) {
  let payload = rawInput;
  if (typeof payload === 'string') {
    const text = payload.trim();
    if (!text) return {};
    try {
      payload = JSON.parse(text);
    } catch (err) {
      throw new EndpointError('Некорректный JSON в теле запроса', { code: 'BAD_JSON' });
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new EndpointError('Ожидается JSON-объект', { code: 'BAD_BODY' });
  }
  return payload;
}

function webPushConfig() {
  return {
    publicKey: VAPID_PUBLIC_KEY,
    privateJwk: VAPID_PRIVATE_JWK,
    subject: VAPID_SUBJECT,
  };
}

export default async function (rawInput) {
  const payload = parseWebPushInput(rawInput);
  const deviceToken = String(payload.deviceToken == null ? '' : payload.deviceToken).trim();
  if (!deviceToken) {
    throw new EndpointError('Нужен токен устройства', { code: 'UNAUTHORIZED' });
  }
  if (!isValidDeviceToken(deviceToken)) {
    throw new EndpointError('Некорректный токен устройства', { code: 'BAD_DEVICE_TOKEN' });
  }
  const deviceId = deviceIdFromToken(deviceToken);
  const existing = await getDevicePush(deviceId);
  if (existing && !timingSafeEqualHex(existing.tokenHash, deviceId)) {
    throw new EndpointError('Неверный токен устройства', { code: 'UNAUTHORIZED' });
  }

  if (payload.unsubscribe === true) {
    await removeDevicePush(deviceId);
    return { ok: true, unsubscribed: true };
  }

  const subscription = normalizePushSubscription(payload.subscription);
  if (!subscription) {
    throw new EndpointError('Некорректная push-подписка', {
      code: 'BAD_SUBSCRIPTION',
    });
  }

  if (payload.test === true) {
    const sent = await sendWebPush(subscription, webPushConfig());
    if (!sent.ok) {
      throw new EndpointError('Не удалось отправить тестовый Web Push', {
        code: sent.gone ? 'WEBPUSH_GONE' : 'WEBPUSH_SEND_FAILED',
      });
    }
    return { ok: true, test: true, sent: 1 };
  }

  if (!Array.isArray(payload.reminders)) {
    throw new EndpointError('Поле reminders должно быть массивом', {
      code: 'BAD_REMINDERS',
    });
  }
  const reminders = normalizeReminderList(payload.reminders, Date.now());
  const record = await upsertDevicePush({
    deviceId: deviceId,
    tokenHash: deviceId,
    subscription: subscription,
    reminders: reminders,
  });
  return { ok: true, count: record.reminders.length };
}
