// Модульные проверки Web Push (VAPID/allowlist/store/endpoint/SW/сборка).
// Запуск: node scripts/test-webpush.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import { webcrypto as nodeWebcrypto } from 'node:crypto';

register('./mock-loader.mjs', import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webcrypto = globalThis.crypto && globalThis.crypto.subtle ? globalThis.crypto : nodeWebcrypto;

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, msg);
  checks++;
}
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
async function rejectsCode(fn, code, msg) {
  let err = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  ok(err, `${msg}: ожидалась ошибка ${code}`);
  const actual = err && (err.parameters?.code || err.code || '');
  eq(actual, code, `${msg}: код ошибки`);
  return err;
}

// Генерируем эфемерный тестовый VAPID-ключ и кладём в env до импорта endpoint/task.
const keyPair = await webcrypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify'],
);
const privateJwk = await webcrypto.subtle.exportKey('jwk', keyPair.privateKey);
const publicJwk = await webcrypto.subtle.exportKey('jwk', keyPair.publicKey);
const publicRaw = new Uint8Array(65);
publicRaw[0] = 4;
publicRaw.set(Buffer.from(publicJwk.x, 'base64url'), 1);
publicRaw.set(Buffer.from(publicJwk.y, 'base64url'), 33);
const vapidPublicKey = Buffer.from(publicRaw).toString('base64url');
const vapidPrivateJwk = JSON.stringify(privateJwk);
const vapidSubject = 'mailto:test@example.test';
process.env.VAPID_PUBLIC_KEY = vapidPublicKey;
process.env.VAPID_PRIVATE_JWK = vapidPrivateJwk;
process.env.VAPID_SUBJECT = vapidSubject;

const { kv, setMockFetch } = await import('./mock-sdk.mjs');
const webpush = await import('../tgcloud/lib/webpush.js');
const store = await import('../tgcloud/lib/webpush-store.js');
const remindersStore = await import('../tgcloud/lib/reminders-store.js');
const endpoint = (await import('../tgcloud/endpoints/webpush.js')).default;
const { runWebPushReminders } = await import('../tgcloud/lib/webpush-cron.js');
const client = await import('../webapp/src/reminders.js');

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const config = { publicKey: vapidPublicKey, privateJwk: vapidPrivateJwk, subject: vapidSubject };
const sub = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/test-device-token',
  keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-secret' },
};

/* 1. Allowlist push-хостов */
for (const url of [
  'https://fcm.googleapis.com/fcm/send/abc',
  'https://android.googleapis.com/gcm/send/abc',
  'https://updates.push.services.mozilla.com/wpush/v2/abc',
  'https://web.push.apple.com/abc',
  'https://wns2-par02p.notify.windows.com/w/?token=abc',
]) {
  ok(webpush.isAllowedPushEndpoint(url), `allowlist: должен разрешать ${url}`);
}
for (const url of [
  '',
  'http://fcm.googleapis.com/fcm/send/abc',
  'https://evil.example/fcm/send/abc',
  'https://fcm.googleapis.com.evil.example/fcm/send/abc',
  'https://evilgoogleapis.com/fcm/send/abc',
  'https://www.googleapis.com/oauth2/v1/certs',
  'https://googleapis.com/fcm/send/abc',
  'https://user:pass@fcm.googleapis.com/fcm/send/abc',
  'https://fcm.googleapis.com:8443/fcm/send/abc',
  'https://fcm.googleapis.com./fcm/send/abc',
  'https://127.0.0.1/fcm/send/abc',
  'https://localhost/fcm/send/abc',
  'https://notify.windows.com.evil/fcm',
]) {
  ok(!webpush.isAllowedPushEndpoint(url), `allowlist: должен отклонять ${url}`);
}
const normalizedSub = webpush.normalizePushSubscription({ ...sub, extra: 'drop' });
ok(normalizedSub && normalizedSub.keys.p256dh === sub.keys.p256dh, 'normalizePushSubscription сохраняет ключи');
ok(!Object.prototype.hasOwnProperty.call(normalizedSub, 'extra'), 'normalizePushSubscription отбрасывает лишние поля');
ok(!webpush.normalizePushSubscription({ ...sub, keys: { p256dh: '', auth: 'x' } }), 'пустой p256dh отклонён');
ok(!webpush.normalizePushSubscription({ ...sub, keys: { p256dh: 'x', auth: '' } }), 'пустой auth отклонён');

/* 2. VAPID JWT ES256 через Web Crypto */
const jwt = await webpush.buildVapidJwt(sub.endpoint, config, { nowMs: NOW });
const jwtParts = jwt.split('.');
eq(jwtParts.length, 3, 'VAPID JWT должен состоять из 3 частей');
const jwtHeader = JSON.parse(Buffer.from(jwtParts[0], 'base64url').toString('utf8'));
const jwtPayload = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8'));
eq(jwtHeader.typ, 'JWT', 'VAPID header.typ');
eq(jwtHeader.alg, 'ES256', 'VAPID header.alg');
eq(jwtPayload.aud, 'https://fcm.googleapis.com', 'VAPID aud = origin endpoint');
eq(jwtPayload.exp, Math.floor(NOW / 1000) + 12 * 3600, 'VAPID exp = now + 12 часов');
eq(jwtPayload.sub, vapidSubject, 'VAPID sub = subject');
const signature = Buffer.from(jwtParts[2], 'base64url');
eq(signature.length, 64, 'ES256 raw-подпись r||s = 64 байта');
const verifyKey = await webcrypto.subtle.importKey(
  'jwk',
  publicJwk,
  { name: 'ECDSA', namedCurve: 'P-256' },
  false,
  ['verify'],
);
const verified = await webcrypto.subtle.verify(
  { name: 'ECDSA', hash: 'SHA-256' },
  verifyKey,
  signature,
  new TextEncoder().encode(jwtParts[0] + '.' + jwtParts[1]),
);
ok(verified, 'VAPID JWT подпись должна проверяться публичным ключом');

/* 3. sendWebPush: пустой POST + заголовки + {ok,status,gone} */
let fetchCalls = [];
let fetchStatus = 201;
let fetchShouldThrow = false;
function installMockFetch() {
  setMockFetch(async (url, opts) => {
    fetchCalls.push({ url, opts });
    if (fetchShouldThrow) throw new Error('network');
    return { status: fetchStatus };
  });
}
installMockFetch();
const sent = await webpush.sendWebPush(sub, config, { nowMs: NOW });
eq(sent.ok, true, 'sendWebPush 201 → ok');
eq(sent.status, 201, 'sendWebPush status 201');
eq(sent.gone, false, 'sendWebPush 201 → gone=false');
eq(Object.keys(sent).sort().join(','), 'gone,ok,status', 'sendWebPush возвращает ровно {ok,status,gone}');
eq(fetchCalls.length, 1, 'sendWebPush делает один fetch');
eq(fetchCalls[0].url, sub.endpoint, 'sendWebPush URL endpoint');
eq(fetchCalls[0].opts.method, 'POST', 'sendWebPush метод POST');
eq(fetchCalls[0].opts.redirect, 'error', 'sendWebPush не следует редиректам');
eq(fetchCalls[0].opts.body, undefined, 'sendWebPush без тела запроса (tickle)');
ok(
  /^vapid t=[A-Za-z0-9_.-]+, k=/.test(fetchCalls[0].opts.headers.Authorization),
  'Authorization: vapid t=<JWT>, k=<VAPID_PUBLIC_KEY>',
);
eq(fetchCalls[0].opts.headers.TTL, '86400', 'TTL 86400');
eq(fetchCalls[0].opts.headers.Urgency, 'normal', 'Urgency normal');
for (const status of [404, 410]) {
  fetchStatus = status;
  const gone = await webpush.sendWebPush(sub, config, { nowMs: NOW });
  eq(gone.ok, false, `sendWebPush ${status} → ok=false`);
  eq(gone.status, status, `sendWebPush ${status} → status=${status}`);
  eq(gone.gone, true, `sendWebPush ${status} → gone=true`);
}
fetchStatus = 503;
const temporary = await webpush.sendWebPush(sub, config, { nowMs: NOW });
eq(temporary.ok, false, 'sendWebPush 503 → ok=false');
eq(temporary.gone, false, 'sendWebPush 503 → gone=false');
fetchShouldThrow = true;
const networkErr = await webpush.sendWebPush(sub, config, { nowMs: NOW });
eq(networkErr.status, 0, 'sendWebPush network error → status=0');
eq(networkErr.ok, false, 'sendWebPush network error → ok=false');
fetchShouldThrow = false;
const badEndpoint = await webpush.sendWebPush({ ...sub, endpoint: 'https://evil.example/push' }, config);
eq(badEndpoint.status, 0, 'sendWebPush invalid endpoint не делает fetch');

/* 4. webpush-store: deviceId/tokenHash, KV-ключи, нормализация, replace-all */
const deviceToken = Buffer.alloc(32, 7).toString('base64url');
ok(store.isValidDeviceToken(deviceToken), 'deviceToken 32 байта base64url валиден');
ok(!store.isValidDeviceToken('short-token'), 'короткий deviceToken невалиден');
const deviceId = store.deviceIdFromToken(deviceToken);
ok(/^[a-f0-9]{64}$/.test(deviceId), 'deviceId = hex SHA-256 (64 символа)');
eq(store.deviceIdFromToken(deviceToken), deviceId, 'deviceId детерминирован');
const future1 = Date.now() + 60 * 60 * 1000;
const future2 = future1 + 60 * 60 * 1000;
kv._reset();
const rec1 = await store.upsertDevicePush(deviceToken, sub, [
  { id: 'rem-a', at: future1, text: 'private text', name: 'Секретный банк' },
  { id: 'rem-b', at: future2 },
  { id: 'rem-a', at: future1 },
  { id: 'past', at: Date.now() - 120 * 1000 },
]);
eq(rec1.deviceId, deviceId, 'upsertDevicePush deviceId');
eq(rec1.tokenHash, deviceId, 'upsertDevicePush tokenHash = SHA-256(token)');
eq(rec1.reminders.length, 2, 'replace-all нормализует/дедуплицирует reminders');
ok(
  rec1.reminders.every((r) => r.text === remindersStore.NEUTRAL_REMINDER_TEXT),
  'reminders текст всегда нейтральный',
);
ok(
  !JSON.stringify(rec1.reminders).includes('Секретный') &&
    !JSON.stringify(rec1.reminders).includes('private text'),
  'в reminders не попадают приватные поля',
);
ok(kv._dump()['cardminder:webpush:' + deviceId], 'запись лежит в KV по ключу cardminder:webpush:<deviceId>');
ok(kv._dump()['cardminder:webpush_index'].includes(deviceId), 'deviceId добавлен в индекс');
const rec2 = await store.upsertDevicePush({
  deviceId,
  tokenHash: deviceId,
  subscription: sub,
  reminders: [{ id: 'rem-c', at: future2 }],
});
eq(rec2.reminders.length, 1, 'replace-all заменяет список reminders');
eq((await store.getDevicePush(deviceId)).reminders[0].id, 'rem-c', 'getDevicePush читает заменённую запись');
eq((await store.listDeviceIds()).includes(deviceId), true, 'listDeviceIds возвращает deviceId');
const many = Array.from({ length: remindersStore.MAX_REMINDERS_PER_USER + 25 }, (_, i) => ({
  id: 'bulk-' + i,
  at: future2 + i * 1000,
}));
const recMany = await store.upsertDevicePush(deviceId, sub, many);
eq(recMany.reminders.length, remindersStore.MAX_REMINDERS_PER_USER, 'лимит reminders на устройство');
ok(
  Buffer.byteLength(JSON.stringify(recMany), 'utf8') <= 60 * 1024,
  'запись устройства укладывается в лимит 60 КБ',
);
await store.removeDevicePush(deviceId);
eq(await store.getDevicePush(deviceId), null, 'removeDevicePush удаляет ключ');
eq((await store.listDeviceIds()).includes(deviceId), false, 'removeDevicePush удаляет из индекса');

/* 5. Endpoint /api/webpush */
// Строгий формат id напоминания (общий normalizer).
{
  const nowId = Date.now();
  const normalized = remindersStore.normalizeReminderList(
    [
      { id: 'ok.id_1:a-b', at: nowId + 60 * 1000 },
      { id: '<script>alert(1)</script>', at: nowId + 61 * 1000 },
      { id: 'bad id', at: nowId + 62 * 1000 },
      { id: 'a'.repeat(65), at: nowId + 63 * 1000 },
      { at: nowId + 64 * 1000 },
    ],
    nowId,
  );
  eq(normalized.length, 2, 'reminders-store: невалидные id отброшены');
  eq(normalized[0].id, 'ok.id_1:a-b', 'reminders-store: валидный id сохранён');
  ok(/^r-\d+$/.test(normalized[1].id), 'reminders-store: пустой id заменён безопасным r-<at>');
}
kv._reset();
await rejectsCode(() => endpoint({}), 'UNAUTHORIZED', 'endpoint: нет deviceToken');
await rejectsCode(
  () => endpoint({ deviceToken: 'bad-token' }),
  'BAD_DEVICE_TOKEN',
  'endpoint: некорректный deviceToken',
);
await rejectsCode(
  () => endpoint({ deviceToken, subscription: { endpoint: 'https://evil.example/x', keys: sub.keys } }),
  'BAD_SUBSCRIPTION',
  'endpoint: endpoint не из allowlist',
);
await rejectsCode(
  () => endpoint({ deviceToken, subscription: sub }),
  'BAD_REMINDERS',
  'endpoint: reminders не массив',
);
const epNormal = await endpoint(
  JSON.stringify({
    deviceToken,
    subscription: sub,
    reminders: [{ id: 'ep-a', at: future1 }, { id: 'ep-b', at: future2 }],
  }),
);
eq(epNormal.ok, true, 'endpoint normal ok');
eq(epNormal.count, 2, 'endpoint normal count');
const epRecord = await store.getDevicePush(deviceId);
eq(epRecord.reminders.length, 2, 'endpoint сохранил reminders');
eq(epRecord.subscription.endpoint, sub.endpoint, 'endpoint сохранил subscription');
// Подменённый tokenHash в существующей записи: constant-time сравнение отклоняет.
await kv.set('cardminder:webpush:' + deviceId, {
  ...epRecord,
  tokenHash: '0'.repeat(64),
});
await rejectsCode(
  () => endpoint({ deviceToken, subscription: sub, reminders: [] }),
  'UNAUTHORIZED',
  'endpoint: несовпадение tokenHash отклонено',
);
kv._reset();
fetchCalls = [];
fetchStatus = 201;
installMockFetch();
const epTest = await endpoint({ deviceToken, subscription: sub, test: true });
eq(epTest.ok, true, 'endpoint test ok');
eq(epTest.test, true, 'endpoint test=true');
eq(epTest.sent, 1, 'endpoint test sent=1');
eq(fetchCalls.length, 1, 'endpoint test отправил один push');
const epUnsub = await endpoint({ deviceToken, unsubscribe: true });
eq(epUnsub.ok, true, 'endpoint unsubscribe ok');
eq(await store.getDevicePush(deviceId), null, 'endpoint unsubscribe удалил запись');

/* 6. Cron runReminders: due/pending/gone */
kv._reset();
fetchStatus = 201;
fetchCalls = [];
installMockFetch();
await store.upsertDevicePush(deviceToken, sub, [
  { id: 'due-1', at: Date.now() - 1000 },
  { id: 'future-1', at: future2 },
]);
const cron1 = await runWebPushReminders();
eq(cron1.sent, 1, 'runReminders: due push отправлен');
eq(cron1.checked, 1, 'runReminders: устройство проверено');
eq(fetchCalls.length, 1, 'runReminders: один Web Push запрос');
const afterCron = await store.getDevicePush(deviceId);
ok(afterCron && afterCron.reminders.length === 1 && afterCron.reminders[0].id === 'future-1', 'runReminders: pending сохранён');
kv._reset();
fetchStatus = 410;
installMockFetch();
await store.upsertDevicePush(deviceToken, sub, [{ id: 'gone-1', at: Date.now() - 1000 }]);
const cron2 = await runWebPushReminders();
ok(cron2.removed >= 1, 'runReminders: 410 удаляет подписку устройства');
eq(await store.getDevicePush(deviceId), null, 'runReminders: запись удалена после gone');

/* 6b. runWebPushReminders: курсор ротирует устройства при maxPerTick < числа устройств */
{
  kv._reset();
  fetchCalls = [];
  fetchStatus = 503;
  installMockFetch();
  const now = Date.now();
  const tokens = Array.from({ length: 3 }, (_, i) =>
    Buffer.alloc(32, 70 + i).toString('base64url'),
  );
  for (let i = 0; i < 3; i++) {
    await store.upsertDevicePush(
      tokens[i],
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/rot-' + i,
        keys: sub.keys,
      },
      [{ id: 'rot-' + i, at: now + 60 * 1000 }],
    );
  }
  const urls = [];
  for (let tick = 0; tick < 3; tick++) {
    fetchCalls = [];
    const res = await runWebPushReminders({
      nowMs: now + 120 * 1000,
      maxPerTick: 1,
      config,
    });
    eq(res.checked, 1, `runReminders: тик ${tick + 1} проверил 1 устройство`);
    eq(fetchCalls.length, 1, `runReminders: тик ${tick + 1} сделал 1 запрос`);
    urls.push(fetchCalls[0].url);
  }
  eq(new Set(urls).size, 3, 'runReminders: курсор обошёл все 3 устройства без голодания');
  const cursor = kv._dump()['cardminder:webpush_cursor'];
  eq(cursor && cursor.offset, 0, 'runReminders: курсор вернулся к началу после полного круга');
}

/* 7. Клиентские хелперы reminders.js */
const rawBytes = new Uint8Array([0, 1, 2, 127, 128, 250, 255]);
const b64 = client.bytesToBase64Url(rawBytes);
eq(client.base64UrlToUint8Array(b64).join(','), rawBytes.join(','), 'base64url round-trip');
const genToken = client.generateDeviceToken();
ok(client.isValidDeviceToken(genToken), 'generateDeviceToken: 32 байта base64url');
const clientSub = {
  endpoint: sub.endpoint,
  keys: sub.keys,
  toJSON() {
    return { endpoint: this.endpoint, keys: this.keys };
  },
};
const clientDueDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10);
const clientPayload = client.buildWebPushSubscribePayload(
  {
    cards: [
      {
        id: 1,
        active: true,
        name: 'Секретная карта',
        debt: 999999,
        due_date_effective: clientDueDate,
      },
    ],
  },
  genToken,
  clientSub,
  Date.now(),
);
eq(clientPayload.deviceToken, genToken, 'client payload deviceToken');
ok(!JSON.stringify(clientPayload).includes('Секретная карта'), 'client payload не содержит имён карт');
eq(clientPayload.reminders[0].text, client.REMINDER_TEXT, 'client payload нейтральный текст');
ok(clientPayload.reminders[0].id.startsWith('rem-'), 'client payload id rem-YYYYMMDD-HHmm');
let capturedPush = null;
const fakePushFetch = async (url, opts) => {
  capturedPush = { url, opts };
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
};
const clientRes = await client.postWebPush(clientPayload, {
  endpoint: 'https://push.example.test/api/webpush',
  fetchImpl: fakePushFetch,
});
eq(clientRes.ok, true, 'postWebPush возвращает JSON');
eq(capturedPush.opts.method, 'POST', 'postWebPush POST');
eq(capturedPush.opts.headers['Content-Type'], 'text/plain;charset=UTF-8', 'postWebPush text/plain');
eq(capturedPush.opts.mode, 'cors', 'postWebPush cors');
eq(capturedPush.opts.credentials, 'omit', 'postWebPush omit');
eq(capturedPush.opts.cache, 'no-store', 'postWebPush no-store');
eq(typeof client.queuePwaPushReminders, 'function', 'queuePwaPushReminders экспортирован');

/* 8. SW и клиентские маркеры Web Push */
const sw = read('webapp/sw.template.js');
for (const marker of [
  "addEventListener('push'",
  'showNotification(\'Круглик\'',
  'Круглик: приближается плановая дата платежа',
  "icon: './icons/icon-192.png'",
  "badge: './icons/icon-192.png'",
  "tag: 'kruglik-reminder'",
  'renotify: false',
  "data: { url: './#timeline' }",
  "addEventListener('notificationclick'",
  'postMessage({ type: \'OPEN_TIMELINE\' })',
  "openWindow('./#timeline')",
  'precacheAll',
  'skipWaiting',
  'clients.claim',
  'handleNavigate',
  "CACHE_PREFIX = 'cardminder-'",
]) {
  ok(sw.includes(marker), `sw.template.js: нет маркера ${marker}`);
}
const main =
  read('webapp/src/main.js') +
  '\n' +
  read('webapp/src/app-runtime.js') +
  '\n' +
  read('webapp/src/card-modals.js') +
  '\n' +
  read('webapp/src/money-modals.js') +
  '\n' +
  read('webapp/src/settings-modals.js') +
  '\n' +
  read('webapp/src/render-settings.js') +
  '\n' +
  read('webapp/src/reminders.js');
for (const marker of [
  'renderPwaPushHtml',
  'pwa-push-toggle',
  'pwa-push-test',
  'Проверить push',
  'Notification.requestPermission',
  'pushManager.subscribe',
  'userVisibleOnly: true',
  'applicationServerKey',
  'subscription.unsubscribe',
  'queuePwaPushNotifications',
  'renderPwaPushHtml()',
  'OPEN_TIMELINE',
  '#timeline',
  'Сначала добавьте сайт на экран «Домой»',
]) {
  ok(main.includes(marker), `main.js: нет маркера Web Push ${marker}`);
}
const buildSrc = read('scripts/build-pwa.mjs');
for (const marker of [
  'WEBPUSH_ENDPOINT_URL',
  'VAPID_PUBLIC_KEY',
  'CARDMINDER_WEBPUSH_URL',
  'CARDMINDER_VAPID_KEY',
  'connectUrls',
]) {
  ok(buildSrc.includes(marker), `build-pwa.mjs: нет маркера ${marker}`);
}

/* 9. Сборка PWA с env: инъекция URL/VAPID и CSP connect-src */
const outDir = fs.mkdtempSync('/tmp/opencode/webpush-pwa-');
try {
  const build = spawnSync(
    process.execPath,
    ['scripts/build-pwa.mjs', '--out', outDir, '--version', 'webpush-test'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        REMINDER_ENDPOINT_URL: 'https://reminders.example.test/api/reminders',
        WEBPUSH_ENDPOINT_URL: 'https://push.example.test/api/webpush',
        VAPID_PUBLIC_KEY: 'TEST<KEY>&"VAPID',
      },
    },
  );
  eq(build.status, 0, 'build-pwa с WEBPUSH env должен проходить: ' + (build.stderr || ''));
  const builtHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
  ok(
    builtHtml.includes('window.CARDMINDER_WEBPUSH_URL = "https://push.example.test/api/webpush";'),
    'build-pwa: CARDMINDER_WEBPUSH_URL инжектится',
  );
  ok(
    builtHtml.includes('window.CARDMINDER_VAPID_KEY = "TEST\\u003cKEY>&\\"VAPID";'),
    'build-pwa: CARDMINDER_VAPID_KEY инжектится с экранированием <',
  );
  ok(!builtHtml.includes('TEST<KEY>'), 'build-pwa: сырой < в VAPID-ключе отсутствует');
  ok(
    /connect-src[^;]*https:\/\/push\.example\.test/.test(builtHtml),
    'build-pwa: origin Web Push в connect-src',
  );
  ok(
    /script-src 'self' https:\/\/telegram\.org 'sha256-[^']+'/.test(builtHtml) &&
      !/script-src[^;]*'unsafe-inline'/.test(builtHtml),
    'build-pwa: script-src с sha256-хэшами inline-скриптов',
  );
  ok(
    /connect-src[^;]*https:\/\/reminders\.example\.test/.test(builtHtml),
    'build-pwa: origin reminders сохранён в connect-src',
  );
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}

/* 10. Автономный Cloudflare Worker: KV, CORS, режимы, VAPID, scheduled */
const workerModule = await import('../cf-webpush-proxy/worker.js');
const worker = workerModule.default;
const workerHelpers = workerModule;

function createWorkerKv() {
  const data = new Map();
  return {
    async get(key) {
      return data.has(String(key)) ? data.get(String(key)) : null;
    },
    async put(key, value) {
      data.set(String(key), String(value));
    },
    async delete(key) {
      return data.delete(String(key));
    },
    _dump() {
      return Object.fromEntries(data);
    },
    _setRaw(key, value) {
      data.set(String(key), typeof value === 'string' ? value : JSON.stringify(value));
    },
  };
}

function createMockCaches() {
  const map = new Map();
  return {
    _map: map,
    default: {
      async match(key) {
        const body = map.get(String(key));
        if (body === undefined) return undefined;
        return new Response(body, { headers: { 'Content-Type': 'application/json' } });
      },
      async put(key, response) {
        map.set(String(key), await response.text());
      },
    },
  };
}

const workerKv = createWorkerKv();
const workerEnv = {
  VAPID_PUBLIC_KEY: vapidPublicKey,
  VAPID_PRIVATE_JWK: vapidPrivateJwk,
  VAPID_SUBJECT: vapidSubject,
  WEBPUSH_KV: workerKv,
};
const workerOrigin = 'https://proshletsov.github.io';

async function workerPost(payload, env = workerEnv, extraHeaders = {}) {
  return worker.fetch(
    new Request('https://kruglik-push.simpsonne1.workers.dev/', {
      method: 'POST',
      headers: { Origin: workerOrigin, 'Content-Type': 'text/plain;charset=UTF-8', ...extraHeaders },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    }),
    env,
  );
}

async function workerJson(res) {
  return res.json();
}

/* 10.1 VAPID ES256 Worker */
const workerJwt = await workerHelpers.buildVapidJwt(sub.endpoint, workerEnv, { nowMs: NOW });
const workerJwtParts = workerJwt.split('.');
eq(workerJwtParts.length, 3, 'worker: VAPID JWT из 3 частей');
const workerJwtPayload = JSON.parse(Buffer.from(workerJwtParts[1], 'base64url').toString('utf8'));
eq(workerJwtPayload.aud, 'https://fcm.googleapis.com', 'worker: VAPID aud');
eq(workerJwtPayload.sub, vapidSubject, 'worker: VAPID sub');
eq(workerJwtPayload.exp, Math.floor(NOW / 1000) + 12 * 3600, 'worker: VAPID exp 12ч');
const workerVerified = await webcrypto.subtle.verify(
  { name: 'ECDSA', hash: 'SHA-256' },
  verifyKey,
  Buffer.from(workerJwtParts[2], 'base64url'),
  new TextEncoder().encode(workerJwtParts[0] + '.' + workerJwtParts[1]),
);
ok(workerVerified, 'worker: подпись VAPID JWT проверяется публичным ключом');

/* 10.2 CORS, лимит тела, ошибки валидации */
{
  const res = await worker.fetch(
    new Request('https://kruglik-push.simpsonne1.workers.dev/', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: '{}',
    }),
    workerEnv,
  );
  eq(res.status, 403, 'worker: чужой Origin → 403');
}
{
  const res = await worker.fetch(
    new Request('https://kruglik-push.simpsonne1.workers.dev/', {
      method: 'OPTIONS',
      headers: {
        Origin: workerOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    }),
    workerEnv,
  );
  eq(res.status, 204, 'worker: OPTIONS разрешённого Origin → 204');
  eq(res.headers.get('Access-Control-Allow-Origin'), workerOrigin, 'worker: CORS Allow-Origin');
  eq(res.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS', 'worker: CORS Allow-Methods');
  ok(
    String(res.headers.get('Access-Control-Allow-Headers') || '').includes('Content-Type'),
    'worker: CORS Allow-Headers содержит Content-Type',
  );
}
{
  const res = await worker.fetch(
    new Request('https://kruglik-push.simpsonne1.workers.dev/', {
      method: 'POST',
      headers: { Origin: workerOrigin, 'Content-Type': 'application/json' },
      body: 'x'.repeat(64 * 1024 + 1),
    }),
    workerEnv,
  );
  eq(res.status, 413, 'worker: тело > 64 КБ → 413');
}
{
  const res = await workerPost('{bad json');
  eq(res.status, 400, 'worker: битый JSON → 400');
  eq((await workerJson(res)).parameters.code, 'BAD_JSON', 'worker: код BAD_JSON');
}
{
  const res = await workerPost({});
  eq(res.status, 400, 'worker: нет deviceToken → 400');
  eq((await workerJson(res)).parameters.code, 'UNAUTHORIZED', 'worker: код UNAUTHORIZED');
}
{
  const res = await workerPost({ deviceToken: 'short' });
  eq(res.status, 400, 'worker: некорректный deviceToken → 400');
  eq((await workerJson(res)).parameters.code, 'BAD_DEVICE_TOKEN', 'worker: код BAD_DEVICE_TOKEN');
}

/* 10.3 subscribe / replace-all / Zero-Knowledge / test / unsubscribe */
// Allowlist Worker сужен до push-хостов FCM/APNs/Mozilla/Windows.
ok(
  workerHelpers.normalizePushSubscription({
    endpoint: 'https://fcm.googleapis.com/fcm/send/ok',
    keys: { p256dh: 'p', auth: 'a' },
  }),
  'worker: fcm.googleapis.com разрешён',
);
ok(
  !workerHelpers.normalizePushSubscription({
    endpoint: 'https://www.googleapis.com/oauth2/v1/certs',
    keys: { p256dh: 'p', auth: 'a' },
  }),
  'worker: произвольный googleapis.com отклонён',
);
// Строгий формат id напоминания.
{
  const nowId = Date.now();
  const normalized = workerHelpers.normalizeReminderList(
    [
      { id: 'ok.id_1:a-b', at: nowId + 60 * 1000 },
      { id: '<script>alert(1)</script>', at: nowId + 61 * 1000 },
      { id: 'bad id', at: nowId + 62 * 1000 },
      { id: 'a'.repeat(65), at: nowId + 63 * 1000 },
      { at: nowId + 64 * 1000 },
    ],
    nowId,
  );
  eq(normalized.length, 2, 'worker: невалидные id отброшены');
  eq(normalized[0].id, 'ok.id_1:a-b', 'worker: валидный id сохранён');
  ok(/^r-\d+$/.test(normalized[1].id), 'worker: пустой id заменён безопасным r-<at>');
}
const workerToken = Buffer.alloc(32, 11).toString('base64url');
const workerDeviceId = await workerHelpers.deviceIdFromToken(workerToken);
ok(/^[a-f0-9]{64}$/.test(workerDeviceId), 'worker: deviceId = SHA-256(token)');
const workerNow = Date.now();
const workerSub = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/worker-device',
  keys: { p256dh: 'worker-p256dh', auth: 'worker-auth' },
};
const workerReminders = [
  { id: 'w-due', at: workerNow + 60 * 1000 },
  { id: 'w-future', at: workerNow + 60 * 60 * 1000, text: 'Секретная карта', name: 'Секретный банк' },
  { id: 'w-future', at: workerNow + 60 * 60 * 1000 },
];
{
  const res = await workerPost({
    deviceToken: workerToken,
    subscription: { ...workerSub, extra: 'drop' },
    reminders: workerReminders,
  });
  eq(res.status, 200, 'worker: subscribe → 200');
  const body = await workerJson(res);
  eq(body.ok, true, 'worker: subscribe ok');
  eq(body.result.count, 2, 'worker: subscribe count после нормализации/дедупликации');
  const dump = workerKv._dump();
  ok(dump['webpush:' + workerDeviceId], 'worker: запись лежит в webpush:<deviceId>');
  const record = JSON.parse(dump['webpush:' + workerDeviceId]);
  eq(
    Object.keys(record).sort().join(','),
    'deviceId,reminders,subscription,tokenHash,updated_at',
    'worker: только разрешённые поля записи',
  );
  eq(record.tokenHash, workerDeviceId, 'worker: tokenHash = deviceId');
  eq(record.reminders.length, 2, 'worker: reminders сохранены');
  ok(
    record.reminders.every((r) => r.text === workerHelpers.NEUTRAL_REMINDER_TEXT || r.text === 'Круглик: приближается плановая дата платежа'),
    'worker: нейтральный текст напоминаний',
  );
  ok(
    !JSON.stringify(record).includes('Секретная карта') &&
      !JSON.stringify(record).includes('Секретный банк') &&
      !JSON.stringify(record).includes('extra'),
    'worker: приватные поля/лишние ключи не попали в KV',
  );
  const index = JSON.parse(dump.webpush_index);
  ok(index.includes(workerDeviceId), 'worker: deviceId добавлен в webpush_index');
  eq(
    typeof record.subscription.keys.p256dh,
    'string',
    'worker: subscription keys сохранены',
  );
  ok(!Object.prototype.hasOwnProperty.call(record.subscription, 'extra'), 'worker: лишние поля subscription отброшены');
}
{
  const res = await workerPost({
    deviceToken: workerToken,
    subscription: workerSub,
    reminders: [],
  });
  eq(res.status, 200, 'worker: replace-all с пустым списком → 200');
  eq((await workerJson(res)).result.count, 0, 'worker: replace-all count=0');
  eq(JSON.parse(workerKv._dump()['webpush:' + workerDeviceId]).reminders.length, 0, 'worker: replace-all заменил напоминания');
}
{
  const res = await workerPost({
    deviceToken: workerToken,
    subscription: workerSub,
    reminders: Array.from({ length: 125 }, (_, i) => ({ id: 'w-many-' + i, at: workerNow + 7200 * 1000 + i * 1000 })),
  });
  eq(res.status, 200, 'worker: лимит напоминаний → 200');
  eq((await workerJson(res)).result.count, 100, 'worker: лимит 100 напоминаний');
}
{
  const res = await workerPost({
    deviceToken: workerToken,
    subscription: { endpoint: 'https://evil.example/push', keys: workerSub.keys },
    reminders: [],
  });
  eq(res.status, 400, 'worker: запрещённый push-домен → 400');
  eq((await workerJson(res)).parameters.code, 'BAD_SUBSCRIPTION', 'worker: код BAD_SUBSCRIPTION');
}
{
  const res = await workerPost({ deviceToken: workerToken, subscription: workerSub, reminders: 'bad' });
  eq(res.status, 400, 'worker: reminders не массив → 400');
  eq((await workerJson(res)).parameters.code, 'BAD_REMINDERS', 'worker: код BAD_REMINDERS');
}
{
  const key = 'webpush:' + workerDeviceId;
  const original = JSON.parse(workerKv._dump()[key]);
  workerKv._setRaw(key, { ...original, tokenHash: '0'.repeat(64) });
  const res = await workerPost({ deviceToken: workerToken, subscription: workerSub, reminders: [] });
  eq(res.status, 400, 'worker: несовпадение tokenHash → 400');
  eq((await workerJson(res)).parameters.code, 'UNAUTHORIZED', 'worker: tokenHash mismatch UNAUTHORIZED');
  workerKv._setRaw(key, original);
}

/* 10.3a INDEX_FULL: новое устройство сверх лимита отклоняется без записи KV */
{
  const fullKv = createWorkerKv();
  const fullEnv = { ...workerEnv, WEBPUSH_KV: fullKv };
  const fullIndex = Array.from({ length: 10000 }, (_, i) =>
    (i + 1).toString(16).padStart(64, '0'),
  );
  fullKv._setRaw('webpush_index', fullIndex);
  const newToken = Buffer.alloc(32, 33).toString('base64url');
  const newId = await workerHelpers.deviceIdFromToken(newToken);
  const res = await workerPost(
    { deviceToken: newToken, subscription: workerSub, reminders: [] },
    fullEnv,
  );
  eq(res.status, 429, 'worker: индекс заполнен → 429');
  const body = await workerJson(res);
  eq(body.parameters.code, 'INDEX_FULL', 'worker: код INDEX_FULL');
  eq(body.error_code, 429, 'worker: error_code 429');
  const fullDump = fullKv._dump();
  ok(!fullDump['webpush:' + newId], 'worker: INDEX_FULL не пишет новый ключ webpush:<id>');
  eq(JSON.parse(fullDump.webpush_index).length, 10000, 'worker: индекс не вырос');

  const existingToken = Buffer.alloc(32, 34).toString('base64url');
  const existingId = await workerHelpers.deviceIdFromToken(existingToken);
  fullKv._setRaw('webpush:' + existingId, {
    deviceId: existingId,
    tokenHash: existingId,
    subscription: { endpoint: workerSub.endpoint, keys: workerSub.keys },
    updated_at: new Date().toISOString(),
    reminders: [],
  });
  const existingRes = await workerPost(
    { deviceToken: existingToken, subscription: workerSub, reminders: [] },
    fullEnv,
  );
  eq(existingRes.status, 200, 'worker: существующее устройство обновляется при полном индексе');
}

/* 10.4 test: true: реальный VAPID-запрос к push-endpoint */
{
  const originalFetch = globalThis.fetch;
  const pushCalls = [];
  let pushStatus = 201;
  globalThis.fetch = async (url, opts = {}) => {
    pushCalls.push({ url: String(url), opts });
    return new Response(null, { status: pushStatus });
  };
  try {
    const res = await workerPost({ deviceToken: workerToken, subscription: workerSub, test: true });
    eq(res.status, 200, 'worker: test push → 200');
    const body = await workerJson(res);
    eq(body.result.test, true, 'worker: test push result.test=true');
    eq(body.result.sent, 1, 'worker: test push sent=1');
    eq(pushCalls.length, 1, 'worker: test push делает один fetch');
    eq(pushCalls[0].url, workerSub.endpoint, 'worker: test push URL endpoint');
    eq(pushCalls[0].opts.method, 'POST', 'worker: test push POST');
    eq(pushCalls[0].opts.redirect, 'error', 'worker: test push не следует редиректам');
    eq(pushCalls[0].opts.body, undefined, 'worker: test push без тела (tickle)');
    eq(pushCalls[0].opts.headers.TTL, '86400', 'worker: test push TTL 86400');
    eq(pushCalls[0].opts.headers.Urgency, 'normal', 'worker: test push Urgency normal');
    const auth = String(pushCalls[0].opts.headers.Authorization || '');
    ok(/^vapid t=[A-Za-z0-9_.-]+, k=/.test(auth), 'worker: Authorization vapid t,k');
    ok(auth.endsWith(', k=' + vapidPublicKey), 'worker: Authorization k= публичный ключ');
    const jwt = auth.slice('vapid t='.length, auth.lastIndexOf(', k='));
    const parts = jwt.split('.');
    eq(parts.length, 3, 'worker: отправленный JWT из 3 частей');
    const sigOk = await webcrypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      Buffer.from(parts[2], 'base64url'),
      new TextEncoder().encode(parts[0] + '.' + parts[1]),
    );
    ok(sigOk, 'worker: подпись отправленного JWT валидна');
    pushStatus = 410;
    const goneRes = await workerPost({ deviceToken: workerToken, subscription: workerSub, test: true });
    eq(goneRes.status, 400, 'worker: test push 410 → 400');
    eq((await workerJson(goneRes)).parameters.code, 'WEBPUSH_GONE', 'worker: код WEBPUSH_GONE');
    pushStatus = 500;
    const failRes = await workerPost({ deviceToken: workerToken, subscription: workerSub, test: true });
    eq(failRes.status, 400, 'worker: test push 500 → 400');
    eq((await workerJson(failRes)).parameters.code, 'WEBPUSH_SEND_FAILED', 'worker: код WEBPUSH_SEND_FAILED');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/* 10.4a rate-limit test push: 5 за 10 минут с одного IP через Cache API */
{
  const originalFetch = globalThis.fetch;
  const hadCaches = Object.prototype.hasOwnProperty.call(globalThis, 'caches');
  const originalCaches = hadCaches ? globalThis.caches : undefined;
  globalThis.fetch = async () => new Response(null, { status: 201 });
  globalThis.caches = createMockCaches();
  try {
    const rlKv = createWorkerKv();
    const rlEnv = { ...workerEnv, WEBPUSH_KV: rlKv };
    const ip = '203.0.113.10';
    for (let i = 0; i < 5; i++) {
      const res = await workerPost(
        { deviceToken: workerToken, subscription: workerSub, test: true },
        rlEnv,
        { 'CF-Connecting-IP': ip },
      );
      eq(res.status, 200, `worker: test push #${i + 1} разрешён`);
    }
    const blocked = await workerPost(
      { deviceToken: workerToken, subscription: workerSub, test: true },
      rlEnv,
      { 'CF-Connecting-IP': ip },
    );
    eq(blocked.status, 429, 'worker: 6-й test push с IP → 429');
    const blockedBody = await workerJson(blocked);
    eq(blockedBody.parameters.code, 'RATE_LIMITED', 'worker: код RATE_LIMITED (test)');
    eq(blockedBody.error_code, 429, 'worker: error_code 429 (test)');
    ok(blockedBody.parameters.retry_after > 0, 'worker: retry_after передан');
    const otherIp = await workerPost(
      { deviceToken: workerToken, subscription: workerSub, test: true },
      rlEnv,
      { 'CF-Connecting-IP': '203.0.113.11' },
    );
    eq(otherIp.status, 200, 'worker: test push с другого IP разрешён');
    const noIp = await workerPost(
      { deviceToken: workerToken, subscription: workerSub, test: true },
      rlEnv,
    );
    eq(noIp.status, 200, 'worker: test push без CF-Connecting-IP пропускает rate-limit');
  } finally {
    globalThis.fetch = originalFetch;
    if (hadCaches) globalThis.caches = originalCaches;
    else delete globalThis.caches;
  }
}

/* 10.4b rate-limit новых подписок: 20 в час с одного IP */
{
  const hadCaches = Object.prototype.hasOwnProperty.call(globalThis, 'caches');
  const originalCaches = hadCaches ? globalThis.caches : undefined;
  globalThis.caches = createMockCaches();
  try {
    const rlKv = createWorkerKv();
    const rlEnv = { ...workerEnv, WEBPUSH_KV: rlKv };
    const ip = '203.0.113.20';
    const tokens = [];
    for (let i = 0; i < 20; i++) {
      const token = Buffer.alloc(32, 50 + i).toString('base64url');
      tokens.push(token);
      const res = await workerPost(
        { deviceToken: token, subscription: workerSub, reminders: [] },
        rlEnv,
        { 'CF-Connecting-IP': ip },
      );
      eq(res.status, 200, `worker: новая подписка #${i + 1} разрешена`);
    }
    const blockedToken = Buffer.alloc(32, 99).toString('base64url');
    const blockedId = await workerHelpers.deviceIdFromToken(blockedToken);
    const blocked = await workerPost(
      { deviceToken: blockedToken, subscription: workerSub, reminders: [] },
      rlEnv,
      { 'CF-Connecting-IP': ip },
    );
    eq(blocked.status, 429, 'worker: 21-я новая подписка с IP → 429');
    const blockedBody = await workerJson(blocked);
    eq(blockedBody.parameters.code, 'RATE_LIMITED', 'worker: код RATE_LIMITED (subscribe)');
    ok(!rlKv._dump()['webpush:' + blockedId], 'worker: rate-limit не пишет отклонённую подписку');
    const update = await workerPost(
      { deviceToken: tokens[0], subscription: workerSub, reminders: [] },
      rlEnv,
      { 'CF-Connecting-IP': ip },
    );
    eq(update.status, 200, 'worker: обновление существующей подписки не лимитируется');
  } finally {
    if (hadCaches) globalThis.caches = originalCaches;
    else delete globalThis.caches;
  }
}

/* 10.5 unsubscribe: удаление записи и индекса */
{
  const res = await workerPost({ deviceToken: workerToken, unsubscribe: true });
  eq(res.status, 200, 'worker: unsubscribe → 200');
  const body = await workerJson(res);
  eq(body.result.unsubscribed, true, 'worker: result.unsubscribed=true');
  const dump = workerKv._dump();
  ok(!dump['webpush:' + workerDeviceId], 'worker: unsubscribe удалил запись');
  ok(!JSON.parse(dump.webpush_index || '[]').includes(workerDeviceId), 'worker: unsubscribe удалил из индекса');
}

/* 10.6 scheduled: due/pending/404/410/transient + чистка индекса */
{
  const cronKv = createWorkerKv();
  const cronEnv = { ...workerEnv, WEBPUSH_KV: cronKv };
  const cronNow = Date.now();
  const dueAt = cronNow + 60 * 1000;
  const futureAt = cronNow + 60 * 60 * 1000;
  const scheduledAt = cronNow + 120 * 1000;
  const okToken = Buffer.alloc(32, 21).toString('base64url');
  const goneToken = Buffer.alloc(32, 22).toString('base64url');
  const tempToken = Buffer.alloc(32, 23).toString('base64url');
  const idleToken = Buffer.alloc(32, 24).toString('base64url');
  const ids = {};
  for (const [name, token] of [
    ['ok', okToken],
    ['gone', goneToken],
    ['temp', tempToken],
    ['idle', idleToken],
  ]) {
    ids[name] = await workerHelpers.deviceIdFromToken(token);
  }
  const mkSub = (name) => ({
    endpoint: 'https://fcm.googleapis.com/fcm/send/cron-' + name,
    keys: { p256dh: 'cron-' + name + '-p256dh', auth: 'cron-' + name + '-auth' },
  });
  const subscribe = async (token, name, reminders) => {
    const res = await workerPost(
      { deviceToken: token, subscription: mkSub(name), reminders },
      cronEnv,
    );
    eq(res.status, 200, `worker cron: subscribe ${name} → 200`);
  };
  await subscribe(okToken, 'ok', [
    { id: 'cron-ok-due', at: dueAt },
    { id: 'cron-ok-future', at: futureAt },
  ]);
  await subscribe(goneToken, 'gone', [{ id: 'cron-gone-due', at: dueAt }]);
  await subscribe(tempToken, 'temp', [{ id: 'cron-temp-due', at: dueAt }]);
  await subscribe(idleToken, 'idle', [{ id: 'cron-idle-future', at: futureAt }]);
  const staleId = 'a'.repeat(64);
  const indexBefore = JSON.parse(cronKv._dump().webpush_index);
  indexBefore.push(staleId);
  cronKv._setRaw('webpush_index', indexBefore);

  const originalFetch = globalThis.fetch;
  const cronCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    cronCalls.push({ url: u, opts });
    if (u.includes('cron-gone')) return new Response(null, { status: 410 });
    if (u.includes('cron-temp')) return new Response(null, { status: 503 });
    return new Response(null, { status: 201 });
  };
  try {
    const summary = await worker.scheduled({ scheduledTime: scheduledAt }, cronEnv, {});
    eq(summary.checked, 5, 'worker cron: проверено 5 записей (4 устройства + stale)');
    eq(summary.sent, 1, 'worker cron: отправлено 1');
    eq(summary.errors, 1, 'worker cron: временная ошибка 503 учтена');
    eq(summary.removed, 2, 'worker cron: удалены 410-подписка и stale-запись');
    eq(cronCalls.length, 3, 'worker cron: 3 запроса push (ok/gone/temp)');
    const dump = cronKv._dump();
    const okRecord = JSON.parse(dump['webpush:' + ids.ok]);
    eq(okRecord.reminders.length, 1, 'worker cron: pending сохранён');
    eq(okRecord.reminders[0].id, 'cron-ok-future', 'worker cron: pending = future');
    ok(!dump['webpush:' + ids.gone], 'worker cron: 410 удалил запись');
    const tempRecord = JSON.parse(dump['webpush:' + ids.temp]);
    eq(tempRecord.reminders[0].id, 'cron-temp-due', 'worker cron: 503 оставил due');
    const idleRecord = JSON.parse(dump['webpush:' + ids.idle]);
    eq(idleRecord.reminders[0].id, 'cron-idle-future', 'worker cron: без due не отправлялось');
    const indexAfter = JSON.parse(dump.webpush_index);
    ok(indexAfter.includes(ids.ok), 'worker cron: индекс содержит ok');
    ok(!indexAfter.includes(ids.gone), 'worker cron: 410 удалён из индекса');
    ok(indexAfter.includes(ids.temp), 'worker cron: temp остался в индексе');
    ok(indexAfter.includes(ids.idle), 'worker cron: idle остался в индексе');
    ok(!indexAfter.includes(staleId), 'worker cron: stale удалён из индекса');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/* 10.7 scheduled: курсор webpush_cursor ротирует >MAX_WEBPUSH_PER_TICK без голодания */
{
  const cursorKv = createWorkerKv();
  const cursorEnv = { ...workerEnv, WEBPUSH_KV: cursorKv };
  const now = Date.now();
  const scheduledAt = now + 120 * 1000;
  const dueAt = now + 60 * 1000;
  const futureAt = now + 3600 * 1000;
  const entries = [];
  for (let i = 0; i < 205; i++) {
    const token = Buffer.alloc(32, i).toString('base64url');
    const id = await workerHelpers.deviceIdFromToken(token);
    entries.push({ id, index: i });
  }
  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const last = entries[entries.length - 1];
  entries.forEach((entry, idx) => {
    const isLast = entry === last;
    cursorKv._setRaw(
      'webpush:' + entry.id,
      JSON.stringify({
        deviceId: entry.id,
        tokenHash: entry.id,
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/cursor-' + (isLast ? 'last' : idx),
          keys: { p256dh: 'p', auth: 'a' },
        },
        updated_at: new Date().toISOString(),
        reminders: [
          {
            id: isLast ? 'cursor-last' : 'cursor-' + idx,
            at: isLast ? dueAt : futureAt,
            text: 'Круглик: приближается плановая дата платежа',
          },
        ],
      }),
    );
  });
  cursorKv._setRaw('webpush_index', entries.map((entry) => entry.id));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(null, { status: 201 });
  };
  try {
    const first = await worker.scheduled({ scheduledTime: scheduledAt }, cursorEnv, {});
    eq(first.checked, 200, 'worker cursor: 1-й тик проверил 200 устройств');
    eq(first.sent, 0, 'worker cursor: 1-й тик не затронул последнее устройство');
    eq(first.skipped, 5, 'worker cursor: 1-й тик пропустил 5 устройств');
    eq(calls.length, 0, 'worker cursor: 1-й тик без push-запросов');
    const cursor1 = JSON.parse(cursorKv._dump().webpush_cursor);
    eq(cursor1.offset, 200, 'worker cursor: курсор сдвинулся на 200');
    const second = await worker.scheduled({ scheduledTime: scheduledAt }, cursorEnv, {});
    eq(second.checked, 200, 'worker cursor: 2-й тик проверил 200 устройств');
    eq(second.sent, 1, 'worker cursor: 2-й тик дошёл до последнего устройства');
    eq(calls.length, 1, 'worker cursor: отправлен 1 push');
    ok(calls[0].endsWith('/cursor-last'), 'worker cursor: отправлено последнему устройству');
    const cursor2 = JSON.parse(cursorKv._dump().webpush_cursor);
    eq(cursor2.offset, 195, 'worker cursor: курсор продолжил ротацию');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log(`ALL WEBPUSH TESTS PASSED (${checks} assertions)`);
