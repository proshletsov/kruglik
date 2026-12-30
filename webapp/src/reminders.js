// Обезличенные напоминания в Telegram.
// Клиент вычисляет только даты/время ближайших событий и отправляет их
// с подписанным initData; текст всегда нейтральный (без банков/карт/сумм).

import { getInitData, isTelegramMiniApp } from './telegram.js';
import { debugLog } from './debug.js';

export const TG_NOTIFY_KEY = 'cardminder_tg_notify';
export const REMINDER_TEXT = 'Круглик: приближается плановая дата платежа';
export const REMINDER_ENDPOINT_FALLBACK = './api/reminders';
export const REMINDER_FETCH_TIMEOUT_MS = 12000;

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const limit =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.round(Number(timeoutMs))
      : REMINDER_FETCH_TIMEOUT_MS;
  const options = init && typeof init === 'object' ? { ...init } : {};
  let controller = null;
  if (typeof AbortController === 'function') {
    try {
      controller = new AbortController();
      options.signal = controller.signal;
    } catch (err) {
      controller = null;
    }
  }
  const request = Promise.resolve().then(function () {
    return fetchImpl(url, options);
  });
  if (typeof setTimeout !== 'function') return request;
  let timedOut = false;
  let timer = null;
  const timeout = new Promise(function (_, reject) {
    timer = setTimeout(function () {
      timedOut = true;
      if (controller) {
        try {
          controller.abort();
        } catch (err) {
          /* ignore */
        }
      }
      const err = new Error('Сервис уведомлений не ответил вовремя');
      err.code = 'FETCH_TIMEOUT';
      reject(err);
    }, limit);
  });
  try {
    return await Promise.race([request, timeout]);
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error('Сервис уведомлений не ответил вовремя');
      timeoutErr.code = 'FETCH_TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
  }
}

export function getNotifyPref() {
  try {
    return localStorage.getItem(TG_NOTIFY_KEY) === '1';
  } catch (err) {
    return false;
  }
}

export function setNotifyPref(enabled) {
  try {
    if (enabled) localStorage.setItem(TG_NOTIFY_KEY, '1');
    else localStorage.removeItem(TG_NOTIFY_KEY);
  } catch (err) {
    /* localStorage недоступен */
  }
}

export function getReminderEndpoint() {
  const configured =
    typeof window !== 'undefined' && typeof window.CARDMINDER_REMINDER_URL === 'string'
      ? window.CARDMINDER_REMINDER_URL.trim()
      : '';
  return configured || REMINDER_ENDPOINT_FALLBACK;
}

export function isReminderEndpointSameOrigin(endpoint) {
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    return new URL(endpoint, window.location.href).origin === window.location.origin;
  } catch (err) {
    return false;
  }
}

function parseReminderAt(date, timeMsk) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!dateMatch) return NaN;
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(String(timeMsk || '10:00'));
  const hh = timeMatch ? timeMatch[1] : '10';
  const mm = timeMatch ? timeMatch[2] : '00';
  return Date.parse(`${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${hh}:${mm}:00+03:00`);
}

/**
 * Строит нейтральный список { id, at, text } из таймлайна уведомлений.
 * Никакие названия/суммы/остатки в id или text не попадают.
 */
export function buildNeutralReminders(data, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const horizonMs = now + 120 * 24 * 60 * 60 * 1000;
  const timelines = data && data.notification_timelines;
  let events =
    timelines && Array.isArray(timelines.d90)
      ? timelines.d90
      : Array.isArray(data && data.notification_timeline)
        ? data.notification_timeline
        : [];
  const byId = new Map();
  const add = function (date, timeMsk) {
    const at = parseReminderAt(date, timeMsk);
    if (!Number.isFinite(at) || at <= now + 30 * 1000 || at > horizonMs) return;
    const id =
      'rem-' +
      String(date).replace(/-/g, '') +
      '-' +
      String(timeMsk || '10:00').replace(':', '');
    if (!byId.has(id)) byId.set(id, { id, at, text: REMINDER_TEXT });
  };

  if (Array.isArray(events)) {
    events.forEach(function (ev) {
      if (ev && ev.date) add(ev.date, ev.time_msk || '10:00');
    });
  }
  if (!byId.size) {
    // Фолбэк, если таймлайн ещё не пришёл: только даты дедлайнов, 10:00 МСК.
    const cards = Array.isArray(data && data.cards) ? data.cards : [];
    cards.forEach(function (card) {
      if (card && card.paused !== true && card.active && card.due_date_effective) {
        add(card.due_date_effective, '10:00');
      }
    });
  }
  // Даты подписок: только дата/время, без названий сервисов и сумм.
  const subscriptions = Array.isArray(data && data.subscriptions) ? data.subscriptions : [];
  subscriptions.forEach(function (sub) {
    if (!sub || sub.paused) return;
    const nextDate = String(sub.next_date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
    const remindRaw = Number(sub.remind_days);
    const remindDays =
      Number.isInteger(remindRaw) && remindRaw >= 0 && remindRaw <= 365 ? remindRaw : 2;
    const p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nextDate);
    const base = Date.UTC(Number(p[1]), Number(p[2]) - 1, Number(p[3])) - remindDays * 86400000;
    const notifyDate = new Date(base).toISOString().slice(0, 10);
    add(notifyDate, '10:00');
  });
  return Array.from(byId.values()).sort(function (a, b) {
    return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

export function buildReminderPayload(data, initData, nowMs = Date.now()) {
  return {
    initData: String(initData || ''),
    reminders: buildNeutralReminders(data, nowMs),
  };
}

export async function postReminders(payload, options = {}) {
  const endpoint = options.endpoint || getReminderEndpoint();
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  // На том же origin (Mini App на tgcloud) официальный Serverless.call сам
  // прикладывает Authorization: TMA и не требует CORS/preflight.
  const webApp =
    typeof window !== 'undefined' && window.Telegram && window.Telegram.WebApp;
  const useServerless =
    options.useServerless != null
      ? Boolean(options.useServerless)
      : Boolean(
          isReminderEndpointSameOrigin(endpoint) &&
            webApp &&
            webApp.Serverless &&
            typeof webApp.Serverless.call === 'function',
        );
  if (useServerless) {
    return new Promise(function (resolve, reject) {
      try {
        webApp.Serverless.call('reminders', payload || {}, function (err, result) {
          if (err) {
            reject(new Error(err.message || err.description || 'Ошибка эндпоинта'));
            return;
          }
          resolve(result);
        });
      } catch (err) {
        reject(err);
      }
    });
  }
  if (!fetchImpl) throw new Error('fetch недоступен');
  // Content-Type: text/plain — simple request без preflight OPTIONS.
  const res = await fetchWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload || {}),
    },
    options.timeoutMs,
  );
  if (!res || !res.ok) {
    throw new Error('HTTP ' + (res ? res.status : '0'));
  }
  try {
    return await res.json();
  } catch (err) {
    return null;
  }
}

export async function sendTelegramReminders(options) {
  const initData = options && options.initData != null ? options.initData : '';
  if (!initData) return { skipped: true, reason: 'no_init_data' };
  if (!options.enabled) return { skipped: true, reason: 'disabled' };
  const payload = buildReminderPayload(options.data, initData, options.nowMs);
  return postReminders(payload, options);
}

export async function sendTestReminder(options) {
  const initData = options && options.initData != null ? options.initData : '';
  if (!initData) throw new Error('Откройте Круглик внутри Telegram');
  return postReminders({ initData, test: true }, options);
}

let queueTimer = null;
let lastQueuedSignature = '';
let inFlight = false;

export function queueTelegramReminders(options) {
  if (!options || !options.enabled) return;
  const initData = getInitData(options.webApp);
  if (!initData) return;
  const reminders = buildNeutralReminders(options.data, options.nowMs);
  const signature = initData.slice(-16) + ':' + reminders.map((r) => r.id).join(',');
  if (signature === lastQueuedSignature && !queueTimer) return;
  lastQueuedSignature = signature;
  if (queueTimer) clearTimeout(queueTimer);
  queueTimer = setTimeout(function () {
    queueTimer = null;
    if (inFlight) return;
    inFlight = true;
    postReminders(
      { initData, reminders: buildNeutralReminders(options.data, options.nowMs) },
      options,
    )
      .catch(function (err) {
        lastQueuedSignature = '';
        options.onError && options.onError(err);
      })
      .finally(function () {
        inFlight = false;
      });
  }, options.delayMs == null ? 350 : Number(options.delayMs));
}

/* ---------------- Web Push (PWA) ---------------- */

export const PWA_PUSH_ENABLED_KEY = 'cardminder_pwa_push_enabled';
export const PWA_PUSH_DEVICE_TOKEN_KEY = 'cardminder_pwa_push_device_token';
export const WEBPUSH_ENDPOINT_FALLBACK = './api/webpush';
export const WEBPUSH_FETCH_TIMEOUT_MS = 12000;
export const PWA_DEVICE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function bytesToBase64Url(bytes) {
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

export function base64UrlToUint8Array(value) {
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

export const urlBase64ToUint8Array = base64UrlToUint8Array;

export function isValidDeviceToken(token) {
  return PWA_DEVICE_TOKEN_RE.test(String(token == null ? '' : token).trim());
}

export function generateDeviceToken() {
  const bytes = new Uint8Array(32);
  try {
    const c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.getRandomValues === 'function') {
      c.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
  } catch (err) {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytesToBase64Url(bytes);
}

export function getOrCreateDeviceToken() {
  try {
    const existing = localStorage.getItem(PWA_PUSH_DEVICE_TOKEN_KEY) || '';
    if (isValidDeviceToken(existing)) return existing;
  } catch (err) {
    /* localStorage недоступен */
  }
  const token = generateDeviceToken();
  try {
    localStorage.setItem(PWA_PUSH_DEVICE_TOKEN_KEY, token);
  } catch (err) {
    /* localStorage недоступен */
  }
  return token;
}

export function getPwaPushPref() {
  try {
    return localStorage.getItem(PWA_PUSH_ENABLED_KEY) === '1';
  } catch (err) {
    return false;
  }
}

export function setPwaPushPref(enabled) {
  try {
    if (enabled) localStorage.setItem(PWA_PUSH_ENABLED_KEY, '1');
    else localStorage.removeItem(PWA_PUSH_ENABLED_KEY);
  } catch (err) {
    /* localStorage недоступен */
  }
}

export function getWebPushEndpoint() {
  const configured =
    typeof window !== 'undefined' && typeof window.CARDMINDER_WEBPUSH_URL === 'string'
      ? window.CARDMINDER_WEBPUSH_URL.trim()
      : '';
  return configured || WEBPUSH_ENDPOINT_FALLBACK;
}

export function getWebPushVapidKey() {
  if (typeof window === 'undefined') return '';
  return typeof window.CARDMINDER_VAPID_KEY === 'string'
    ? window.CARDMINDER_VAPID_KEY.trim()
    : '';
}

export function hasWebPushConfig() {
  const configured =
    typeof window !== 'undefined' && typeof window.CARDMINDER_WEBPUSH_URL === 'string'
      ? window.CARDMINDER_WEBPUSH_URL.trim()
      : '';
  return Boolean(configured && getWebPushVapidKey());
}

export function serializePushSubscription(subscription) {
  if (!subscription || typeof subscription !== 'object') return null;
  if (typeof subscription.toJSON === 'function') {
    const json = subscription.toJSON();
    if (json && typeof json === 'object') {
      return {
        endpoint: json.endpoint,
        keys: json.keys || {},
      };
    }
  }
  return {
    endpoint: subscription.endpoint,
    keys: subscription.keys || {},
  };
}

export function buildWebPushSubscribePayload(data, deviceToken, subscription, nowMs = Date.now()) {
  return {
    deviceToken: String(deviceToken || ''),
    subscription: serializePushSubscription(subscription),
    reminders: buildNeutralReminders(data, nowMs),
  };
}

export function buildWebPushTestPayload(deviceToken, subscription) {
  return {
    deviceToken: String(deviceToken || ''),
    subscription: serializePushSubscription(subscription),
    test: true,
  };
}

export function buildWebPushUnsubscribePayload(deviceToken) {
  return {
    deviceToken: String(deviceToken || ''),
    unsubscribe: true,
  };
}

export async function postWebPush(payload, options = {}) {
  const endpoint = options.endpoint || getWebPushEndpoint();
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) throw new Error('fetch недоступен');
  const res = await fetchWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(payload || {}),
    },
    options.timeoutMs,
  );
  if (!res || !res.ok) {
    throw new Error('HTTP ' + (res ? res.status : '0'));
  }
  try {
    return await res.json();
  } catch (err) {
    return null;
  }
}

export async function sendWebPushSubscription(options = {}) {
  if (!options.subscription) throw new Error('Нет push-подписки');
  const deviceToken = options.deviceToken || getOrCreateDeviceToken();
  return postWebPush(
    buildWebPushSubscribePayload(options.data, deviceToken, options.subscription, options.nowMs),
    options,
  );
}

export async function sendTestWebPush(options = {}) {
  if (!options.subscription) throw new Error('Нет push-подписки');
  const deviceToken = options.deviceToken || getOrCreateDeviceToken();
  return postWebPush(buildWebPushTestPayload(deviceToken, options.subscription), options);
}

export async function unsubscribeWebPush(options = {}) {
  const deviceToken = options.deviceToken || getOrCreateDeviceToken();
  return postWebPush(buildWebPushUnsubscribePayload(deviceToken), options);
}

let webPushQueueTimer = null;
let lastQueuedWebPushSignature = '';
let webPushInFlight = false;

export function queuePwaPushReminders(options = {}) {
  if (!options.enabled || !options.subscription) return;
  const deviceToken = String(options.deviceToken || getOrCreateDeviceToken());
  const subscription = serializePushSubscription(options.subscription);
  if (!subscription || !subscription.endpoint) return;
  const reminders = buildNeutralReminders(options.data, options.nowMs);
  const signature =
    deviceToken.slice(-16) +
    ':' +
    subscription.endpoint.slice(-16) +
    ':' +
    reminders
      .map(function (item) {
        return item.id;
      })
      .join(',');
  if (signature === lastQueuedWebPushSignature && !webPushQueueTimer) return;
  lastQueuedWebPushSignature = signature;
  if (webPushQueueTimer) clearTimeout(webPushQueueTimer);
  webPushQueueTimer = setTimeout(
    function () {
      webPushQueueTimer = null;
      if (webPushInFlight) return;
      webPushInFlight = true;
      postWebPush(
        {
          deviceToken: deviceToken,
          subscription: subscription,
          reminders: buildNeutralReminders(options.data, options.nowMs),
        },
        options,
      )
        .catch(function (err) {
          lastQueuedWebPushSignature = '';
          if (typeof options.onError === 'function') options.onError(err);
        })
        .finally(function () {
          webPushInFlight = false;
        });
    },
    options.delayMs == null ? 350 : Number(options.delayMs),
  );
}

export function createPwaPushUiController(options = {}) {
  const state = options.state;
  const isPwa = Boolean(options.isPwa);
  const hasAndroidBridge = Boolean(options.hasAndroidBridge);
  const getTg = typeof options.getTg === 'function' ? options.getTg : function () { return null; };
  const toast = typeof options.toast === 'function' ? options.toast : function () {};
  const haptic = typeof options.haptic === 'function' ? options.haptic : function () {};
  const render = typeof options.render === 'function' ? options.render : function () {};

  function isPwaPushContext() {
    return Boolean(isPwa && !hasAndroidBridge && !isTelegramMiniApp(getTg()));
  }

  function isIosPushClient() {
    try {
      const nav = window.navigator || {};
      const ua = String(nav.userAgent || '');
      if (/iPhone|iPad|iPod/i.test(ua)) return true;
      return String(nav.platform || '') === 'MacIntel' && Number(nav.maxTouchPoints) > 1;
    } catch (err) {
      return false;
    }
  }

  function isStandalonePushMode() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
        return true;
      }
      return window.navigator && window.navigator.standalone === true;
    } catch (err) {
      return false;
    }
  }

  function isPwaPushSupported() {
    return Boolean(
      typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        typeof window !== 'undefined' &&
        'PushManager' in window &&
        typeof Notification !== 'undefined',
    );
  }

  async function getPwaPushRegistration() {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return null;
    try {
      if (typeof navigator.serviceWorker.getRegistration === 'function') {
        const reg = await navigator.serviceWorker.getRegistration('./');
        if (reg) return reg;
      }
      if (navigator.serviceWorker.ready) return await navigator.serviceWorker.ready;
    } catch (err) {
      debugLog('getPwaPushRegistration', err);
    }
    return null;
  }

  function queuePwaPushNotifications() {
    if (!isPwaPushContext() || !getPwaPushPref() || !state.data) return;
    getPwaPushRegistration()
      .then(function (reg) {
        if (!reg || !reg.pushManager) return null;
        return reg.pushManager.getSubscription();
      })
      .then(function (subscription) {
        if (!subscription) return;
        queuePwaPushReminders({
          enabled: true,
          data: state.data,
          subscription: subscription,
          deviceToken: getOrCreateDeviceToken(),
          endpoint: getWebPushEndpoint(),
          onError: function (err) {
            debugLog('pwaPushQueue', err);
          },
        });
      })
      .catch(function (err) {
        debugLog('pwaPushQueue', err);
      });
  }

  async function setPwaPushEnabled(enabled) {
    if (!isPwaPushContext()) return;
    const deviceToken = getOrCreateDeviceToken();
    if (!enabled) {
      setPwaPushPref(false);
      try {
        const reg = await getPwaPushRegistration();
        const subscription =
          reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
        if (subscription) await subscription.unsubscribe();
      } catch (err) {
        debugLog('pwaPushUnsubscribe', err);
      }
      try {
        await unsubscribeWebPush({
          deviceToken: deviceToken,
          endpoint: getWebPushEndpoint(),
        });
      } catch (err) {
        debugLog('pwaPushUnsubscribePost', err);
      }
      haptic('selection');
      toast('Push-уведомления выключены');
      if (state.tab === 'backup' && !state.vaultGate) render();
      return;
    }
    if (!isPwaPushSupported()) {
      setPwaPushPref(false);
      toast('Браузер не поддерживает Web Push', 'error');
      if (state.tab === 'backup' && !state.vaultGate) render();
      return;
    }
    if (!hasWebPushConfig()) {
      setPwaPushPref(false);
      toast('Web Push не настроен в этой сборке', 'error');
      if (state.tab === 'backup' && !state.vaultGate) render();
      return;
    }
    state.busy = true;
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPwaPushPref(false);
        toast('Разрешение на уведомления не выдано', 'error');
        return;
      }
      const reg = await getPwaPushRegistration();
      if (!reg || !reg.pushManager) throw new Error('Service Worker не готов');
      const applicationServerKey = base64UrlToUint8Array(getWebPushVapidKey());
      if (!applicationServerKey.length) throw new Error('Некорректный VAPID-ключ');
      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey,
        });
      }
      await sendWebPushSubscription({
        data: state.data,
        deviceToken: deviceToken,
        subscription: subscription,
        endpoint: getWebPushEndpoint(),
      });
      setPwaPushPref(true);
      haptic('success');
      toast('Push-уведомления включены');
    } catch (err) {
      setPwaPushPref(false);
      haptic('error');
      debugLog('pwaPushEnable', err);
      toast(
        'Не удалось включить push: ' + (err && err.message ? err.message : String(err)),
        'error',
      );
    } finally {
      state.busy = false;
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function sendPwaPushTest(btn) {
    if (!isPwaPushContext() || state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const reg = await getPwaPushRegistration();
      const subscription =
        reg && reg.pushManager ? await reg.pushManager.getSubscription() : null;
      if (!subscription) throw new Error('Сначала включите Web Push');
      await sendTestWebPush({
        deviceToken: getOrCreateDeviceToken(),
        subscription: subscription,
        endpoint: getWebPushEndpoint(),
      });
      haptic('success');
      toast('Тестовый push отправлен');
    } catch (err) {
      haptic('error');
      debugLog('pwaPushTest', err);
      toast(
        'Не удалось отправить push: ' + (err && err.message ? err.message : String(err)),
        'error',
      );
    } finally {
      state.busy = false;
      if (btn && document.body.contains(btn)) btn.disabled = false;
    }
  }

  return {
    isPwaPushContext: isPwaPushContext,
    isIosPushClient: isIosPushClient,
    isStandalonePushMode: isStandalonePushMode,
    isPwaPushSupported: isPwaPushSupported,
    getPwaPushRegistration: getPwaPushRegistration,
    queuePwaPushNotifications: queuePwaPushNotifications,
    setPwaPushEnabled: setPwaPushEnabled,
    sendPwaPushTest: sendPwaPushTest,
  };
}
