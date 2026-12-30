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
const runReminders = (await import('../tgcloud/tasks/runReminders.js')).default;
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
const cron1 = await runReminders();
eq(cron1.webpush.sent, 1, 'runReminders: due push отправлен');
eq(cron1.webpush.checked, 1, 'runReminders: устройство проверено');
eq(fetchCalls.length, 1, 'runReminders: один Web Push запрос');
const afterCron = await store.getDevicePush(deviceId);
ok(afterCron && afterCron.reminders.length === 1 && afterCron.reminders[0].id === 'future-1', 'runReminders: pending сохранён');
kv._reset();
fetchStatus = 410;
installMockFetch();
await store.upsertDevicePush(deviceToken, sub, [{ id: 'gone-1', at: Date.now() - 1000 }]);
const cron2 = await runReminders();
ok(cron2.webpush.removed >= 1, 'runReminders: 410 удаляет подписку устройства');
eq(await store.getDevicePush(deviceId), null, 'runReminders: запись удалена после gone');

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
const main = read('webapp/src/main.js');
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

/* 10. Cloudflare Worker CORS-прокси: Origin, OPTIONS, лимит тела, свежий TMA */
const worker = (await import('../cf-webpush-proxy/worker.js')).default;
const workerHelpers = await import('../cf-webpush-proxy/worker.js');
const { verifyTelegramInitData } = await import('../tgcloud/lib/initdata.js');
const workerBotToken = '12345678:TEST_BOT_TOKEN_FOR_WORKER_TESTS';
const workerInitData = await workerHelpers.buildInitData(workerBotToken, NOW);
const workerVerified = verifyTelegramInitData(workerInitData, workerBotToken, { nowMs: NOW });
ok(workerVerified.ok, 'worker: buildInitData проходит HMAC-проверку Telegram');
eq(workerVerified.userId, 1, 'worker: buildInitData user.id=1');
const workerEnv = {
  BOT_TOKEN: workerBotToken,
  TGCLOUD_WEBPUSH_URL: 'https://push.example.test/api/webpush',
};
{
  const res = await worker.fetch(
    new Request('https://proxy.example.test/', {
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
    new Request('https://proxy.example.test/', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://proshletsov.github.io',
        'Access-Control-Request-Method': 'POST',
      },
    }),
    workerEnv,
  );
  eq(res.status, 204, 'worker: OPTIONS разрешённого Origin → 204');
  eq(
    res.headers.get('Access-Control-Allow-Origin'),
    'https://proshletsov.github.io',
    'worker: CORS Allow-Origin',
  );
  ok(
    String(res.headers.get('Access-Control-Allow-Headers') || '').includes('Content-Type'),
    'worker: CORS Allow-Headers содержит Content-Type',
  );
}
{
  const res = await worker.fetch(
    new Request('https://proxy.example.test/', {
      method: 'POST',
      headers: { Origin: 'https://proshletsov.github.io', 'Content-Type': 'application/json' },
      body: 'x'.repeat(64 * 1024 + 1),
    }),
    workerEnv,
  );
  eq(res.status, 413, 'worker: тело > 64 КБ → 413');
}
{
  const originalFetch = globalThis.fetch;
  let upstream = null;
  globalThis.fetch = async (url, init) => {
    upstream = { url, init };
    return new Response(JSON.stringify({ ok: true, result: { count: 1 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  };
  try {
    const payload = JSON.stringify({ deviceToken: 'test-token' });
    const res = await worker.fetch(
      new Request('https://proxy.example.test/', {
        method: 'POST',
        headers: {
          Origin: 'https://proshletsov.github.io',
          'Content-Type': 'text/plain;charset=UTF-8',
        },
        body: payload,
      }),
      workerEnv,
    );
    eq(res.status, 200, 'worker: POST проксируется');
    eq(
      res.headers.get('Access-Control-Allow-Origin'),
      'https://proshletsov.github.io',
      'worker: ответ содержит CORS Allow-Origin',
    );
    ok(upstream, 'worker: вызван upstream fetch');
    eq(upstream.url, workerEnv.TGCLOUD_WEBPUSH_URL, 'worker: upstream URL из env');
    eq(upstream.init.method, 'POST', 'worker: upstream POST');
    eq(upstream.init.headers['Content-Type'], 'application/json', 'worker: upstream Content-Type JSON');
    ok(
      String(upstream.init.headers.Authorization || '').startsWith('TMA '),
      'worker: upstream Authorization TMA',
    );
    const decoded = Buffer.from(upstream.init.headers.Authorization.slice(4), 'base64').toString(
      'utf8',
    );
    const upVerified = verifyTelegramInitData(decoded, workerBotToken);
    ok(upVerified.ok, 'worker: Authorization содержит валидный свежий initData');
    eq(Buffer.from(upstream.init.body).toString('utf8'), payload, 'worker: тело запроса сохранено');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log(`ALL WEBPUSH TESTS PASSED (${checks} assertions)`);
