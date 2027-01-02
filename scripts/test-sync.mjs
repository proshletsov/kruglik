// Тесты синхронизации Круглик с Яндекс Диском (mock REST API):
// OAuth-токен (шифрованное локальное хранение), первый upload, up_to_date,
// второй девайс с другой солью (PASSPHRASE_REQUIRED + download),
// конфликт, бэкап предыдущей версии app:/backups/ и ротация.
// Запуск: node scripts/test-sync.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, webcrypto } from 'node:crypto';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

register('./mock-loader.mjs', import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = '/tmp/opencode';
fs.mkdirSync(TMP_DIR, { recursive: true });
const bundlePath = path.join(TMP_DIR, `cardminder-sync-test-${process.pid}.bundle.js`);
const build = spawnSync(
  process.execPath,
  ['scripts/build-offline-bundle.mjs', '--out', bundlePath],
  { cwd: ROOT, encoding: 'utf8' },
);
if (build.status !== 0) {
  console.error(build.stdout, build.stderr);
  process.exit(1);
}
const bundleSource = fs.readFileSync(bundlePath, 'utf8');

let checks = 0;
function ok(cond, message) {
  assert.ok(cond, message);
  checks++;
}
function eq(actual, expected, message) {
  assert.equal(actual, expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}
function errCode(err) {
  return err && (err.code || (err.parameters && err.parameters.code)) ? err.code || err.parameters.code : '';
}

function response(status, payload) {
  const isBinary = payload instanceof Uint8Array;
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () =>
      isBinary ? Buffer.from(payload).toString('utf8') : typeof payload === 'string' ? payload : JSON.stringify(payload),
    arrayBuffer: async () => {
      if (isBinary) return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return new TextEncoder().encode(text).buffer;
    },
  };
}

function makeMockYandex(goodToken) {
  const files = new Map();
  const dirs = new Set();
  const downloadRequests = [];
  let revision = 0;
  const nowIso = () => new Date(Date.now() + revision).toISOString();

  function putFile(filePath, content) {
    revision++;
    const now = nowIso();
    const isBinary = content instanceof Uint8Array;
    const text = isBinary ? '' : String(content);
    const bytes = isBinary ? new Uint8Array(content) : null;
    const md5 = createHash('md5')
      .update(isBinary ? Buffer.from(bytes) : text)
      .digest('hex');
    files.set(filePath, {
      text,
      bytes,
      md5,
      revision,
      modified: now,
      created: now,
      name: filePath.split('/').pop(),
      path: filePath,
    });
  }

  async function fetchFn(url, options = {}) {
    const u = new URL(String(url));
    const method = String(options.method || 'GET').toUpperCase();
    if (u.hostname === 'upload.disk.yandex.ru') {
      if (method !== 'PUT') return response(405, { message: 'method' });
      const filePath = decodeURIComponent(u.pathname.slice(1));
      putFile(filePath, options.body == null ? '' : options.body);
      return response(201, {});
    }
    if (u.hostname === 'downloader.disk.yandex.ru') {
      const filePath = decodeURIComponent(u.pathname.slice(1));
      const f = files.get(filePath);
      if (!f) return response(404, { message: 'not found' });
      downloadRequests.push({
        headers: options.headers || {},
        credentials: options.credentials,
        referrerPolicy: options.referrerPolicy,
      });
      if (!options.headers || options.headers.Authorization !== 'OAuth ' + goodToken) {
        return response(401, { message: 'unauthorized download' });
      }
      return response(200, f.bytes || f.text);
    }
    if (u.origin !== 'https://cloud-api.yandex.net' || !u.pathname.startsWith('/v1/disk')) {
      return response(404, { message: 'unknown host' });
    }
    const headers = options.headers || {};
    const auth = headers.Authorization || headers.authorization || '';
    if (auth !== 'OAuth ' + goodToken) return response(401, { message: 'invalid token' });
    const p = u.pathname;
    const sp = u.searchParams;

    if (p === '/v1/disk' && method === 'GET') {
      return response(200, { user: { login: 'tester' } });
    }
    if (p === '/v1/disk/resources' && method === 'GET') {
      const resPath = sp.get('path');
      const fields = sp.get('fields') || '';
      if (fields.includes('_embedded')) {
        const prefix = resPath.endsWith('/') ? resPath : resPath + '/';
        const items = [...files.keys()]
          .filter((k) => k.startsWith(prefix))
          .map((k) => {
            const f = files.get(k);
            return {
              name: f.name,
              path: k,
              type: 'file',
              created: f.created,
              modified: f.modified,
              md5: f.md5,
              size: f.bytes ? f.bytes.length : f.text.length,
            };
          })
          .sort((a, b) => String(b.created).localeCompare(String(a.created)));
        return response(200, { _embedded: { items } });
      }
      if (dirs.has(resPath)) {
        return response(200, {
          name: resPath.split('/').pop(),
          path: resPath,
          type: 'dir',
          created: new Date(0).toISOString(),
        });
      }
      const f = files.get(resPath);
      if (!f) return response(404, { message: 'not found' });
      return response(200, {
        name: f.name,
        path: f.path,
        type: 'file',
        md5: f.md5,
        size: f.bytes ? f.bytes.length : f.text.length,
        revision: f.revision,
        modified: f.modified,
        created: f.created,
      });
    }
    if (p === '/v1/disk/resources' && method === 'PUT') {
      const resPath = sp.get('path');
      if (dirs.has(resPath) || files.has(resPath)) return response(409, { message: 'exists' });
      dirs.add(resPath);
      return response(201, {});
    }
    if (p === '/v1/disk/resources' && method === 'DELETE') {
      const resPath = sp.get('path');
      if (files.delete(resPath)) return response(204, {});
      if (dirs.delete(resPath)) return response(204, {});
      return response(404, { message: 'not found' });
    }
    if (p === '/v1/disk/resources/upload' && method === 'GET') {
      const resPath = sp.get('path');
      return response(200, {
        href: 'https://upload.disk.yandex.ru/' + encodeURIComponent(resPath),
        method: 'PUT',
      });
    }
    if (p === '/v1/disk/resources/download' && method === 'GET') {
      const resPath = sp.get('path');
      if (!files.has(resPath)) return response(404, { message: 'not found' });
      return response(200, {
        href: 'https://downloader.disk.yandex.ru/' + encodeURIComponent(resPath),
        method: 'GET',
      });
    }
    if (p === '/v1/disk/resources/copy' && method === 'POST') {
      const fromPath = sp.get('from');
      const toPath = sp.get('path');
      const src = files.get(fromPath);
      if (!src) return response(404, { message: 'not found' });
      if (files.has(toPath) && sp.get('overwrite') !== 'true') {
        return response(409, { message: 'exists' });
      }
      putFile(toPath, src.text);
      return response(201, {});
    }
    return response(404, { message: 'unknown request' });
  }

  return {
    fetch: fetchFn,
    files,
    dirs,
    downloadRequests,
    putFile,
    getFile: (p) => files.get(p),
    setRemoteVault: (text) => putFile('app:/vault.enc', text),
    backups: () => [...files.keys()].filter((k) => k.startsWith('app:/backups/')),
  };
}

function makeLocalStorage() {
  const map = new Map();
  return {
    map,
    api: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    },
  };
}

function loadBackend(storage, lsApi) {
  const bridge = {
    kvLoad: () => storage.raw,
    kvSave: (text) => {
      storage.raw = String(text);
      return true;
    },
    notifyNow: () => true,
    scheduleLocalNotifications: () => true,
  };
  const windowObj = { CardMinderAndroid: bridge };
  const sandbox = {
    window: windowObj,
    console,
    JSON,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Promise,
    Error,
    Uint8Array,
    ArrayBuffer,
    DataView,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    URL,
    localStorage: lsApi,
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(bundleSource, sandbox, { filename: 'backend.bundle.js' });
  const backend = sandbox.CardMinderBackend || windowObj.CardMinderBackend;
  if (!backend || !backend.sync) throw new Error('CardMinderBackend.sync не зарегистрирован');
  return backend;
}

async function addCard(backend, name, debt = 1000) {
  await backend.invoke('saveCard', {
    name,
    owner: 'me',
    type: 'floating_grace',
    debt,
    grace_days: 100,
    due_date: '2027-05-01',
  });
}

async function main() {
  const TOKEN = 'yandex-test-token';
  const PASS = 'sync-test-passphrase';
  const yandex = makeMockYandex(TOKEN);

  /* 1. Первый девайс: сейф, токен, upload */
  const storageA = { raw: '{}' };
  const lsA = makeLocalStorage();
  const A = loadBackend(storageA, lsA.api);
  await A.vault.create(PASS);
  await addCard(A, 'Карта A', 1000);

  let st = await A.sync.status();
  eq(st.hasToken, false, 'sync.status: токена нет');
  eq(st.path, 'app:/vault.enc', 'sync.status: путь app:/vault.enc');

  const badToken = await A.sync
    .setToken({ token: 'wrong-token', validate: true, fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(badToken && badToken.code === 'AUTH', 'неверный токен отклонён при проверке');

  const saved = await A.sync.setToken({ token: TOKEN, validate: true, fetch: yandex.fetch });
  eq(saved.ok, true, 'токен сохранён');
  eq(saved.hasToken, true, 'hasToken true');
  const tokenRaw = lsA.map.get('cardminder_yandex_token_v1');
  ok(tokenRaw && !tokenRaw.includes(TOKEN), 'токен не хранится открытым текстом');
  eq(JSON.parse(tokenRaw).format, 'cardminder-vault-v1', 'токен хранится в зашифрованном конверте');
  eq((await A.sync.status()).hasToken, true, 'status: hasToken');

  let res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.ok, true, 'первый sync ok');
  eq(res.status, 'uploaded', 'первый sync: uploaded');
  eq(res.created, true, 'первый sync: created');
  const remoteA = yandex.getFile('app:/vault.enc');
  ok(remoteA, 'app:/vault.enc создан');
  eq(JSON.parse(remoteA.text).format, 'cardminder-vault-v1', 'в облаке зашифрованный конверт');
  ok(!remoteA.text.includes('Карта A'), 'в облаке нет открытых названий карт');
  res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'up_to_date', 'повторный sync: up_to_date');

  /* 2. Второй девайс с другой солью: конфликт → требуется фраза → download */
  const storageB = { raw: '{}' };
  const lsB = makeLocalStorage();
  const B = loadBackend(storageB, lsB.api);
  await B.vault.create(PASS);
  await addCard(B, 'Локальная карта B', 500);
  await B.sync.setToken({ token: TOKEN, validate: true, fetch: yandex.fetch });
  res = await B.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'conflict', 'первый sync B: конфликт (локальные + облако)');
  const needPass = await B.sync
    .now({ fetch: yandex.fetch, conflictChoice: 'download' })
    .then(() => null)
    .catch((e) => e);
  ok(needPass && needPass.code === 'PASSPHRASE_REQUIRED', 'другая соль: требуется парольная фраза');
  res = await B.sync.now({
    fetch: yandex.fetch,
    conflictChoice: 'download',
    passphrase: PASS,
  });
  eq(res.status, 'conflict_resolved_download', 'скачивание из облака выполнено');
  eq(res.key_changed, true, 'ключ/соль приняты из облака');
  let stateB = await B.invoke('getState', {});
  eq(stateB.cards.length, 1, 'B: принята 1 облачная карта');
  eq(stateB.cards[0].name, 'Карта A', 'B: карта из облака');
  eq((await B.sync.status()).hasToken, true, 'B: токен остался расшифровываемым после смены ключа');
  ok(
    yandex.downloadRequests.length >= 1 &&
      yandex.downloadRequests.every(
        (req) =>
          req.headers &&
          req.headers.Authorization === 'OAuth ' + TOKEN &&
          req.credentials === 'omit' &&
          req.referrerPolicy === 'no-referrer',
      ),
    'download: ссылка скачивается с Authorization OAuth, credentials:omit и referrerPolicy:no-referrer',
  );
  res = await B.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'up_to_date', 'B: после скачивания up_to_date');

  /* 3. Изменение на B → upload с бэкапом; локальное изменение на A → конфликт */
  await addCard(B, 'Карта B2', 2000);
  res = await B.sync.now({ fetch: yandex.fetch, keepBackups: 2 });
  eq(res.status, 'uploaded', 'B: загружено изменение');
  ok(res.backup && res.backup.startsWith('app:/backups/vault-'), 'B: перед перезаписью создан бэкап');
  const backupTextB = yandex.getFile(res.backup).text;
  ok(backupTextB !== yandex.getFile('app:/vault.enc').text, 'бэкап содержит предыдущую версию');

  await addCard(A, 'Карта A2', 3000);
  const stDirty = await A.sync.status();
  eq(stDirty.synced_once, true, 'sync.status: synced_once после первой синхронизации');
  eq(stDirty.local_changed, true, 'sync.status: local_changed после локального изменения');
  res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'conflict', 'A: конфликт (локальные и облако изменились)');
  eq(res.local && res.local.cards, 2, 'конфликт: число карт локальной версии');
  eq(res.remote && res.remote.cards, 2, 'конфликт: число карт облачной версии');
  ok(res.local && res.local.updated_at, 'конфликт: дата локальной версии');
  ok(res.remote && res.remote.updated_at && res.remote.size != null, 'конфликт: дата и размер облачной версии');
  const remoteBeforeUpload = yandex.getFile('app:/vault.enc').text;
  res = await A.sync.now({
    fetch: yandex.fetch,
    conflictChoice: 'upload',
    keepBackups: 2,
  });
  eq(res.status, 'conflict_resolved_upload', 'A: конфликт разрешён загрузкой');
  ok(res.backup && yandex.getFile(res.backup), 'A: создан бэкап облака перед перезаписью');
  eq(yandex.getFile(res.backup).text, remoteBeforeUpload, 'бэкап содержит облачную версию до перезаписи');
  const conflictBackup = res.backup;
  ok(yandex.backups().length <= 2, 'ротация: бэкапов не больше 2');
  res = await A.sync.now({ fetch: yandex.fetch });
  eq(res.status, 'up_to_date', 'A: после разрешения конфликта up_to_date');
  eq((await A.sync.status()).local_changed, false, 'sync.status: local_changed=false после синхронизации');

  /* 3b. Восстановление из бэкапа app:/backups/ */
  const listedBackups = await A.sync.listBackups({ fetch: yandex.fetch });
  ok(
    Array.isArray(listedBackups) && listedBackups.some((it) => it.path === conflictBackup),
    'listBackups: созданный бэкап в списке',
  );
  const restoreRes = await A.sync.restoreBackup({ path: conflictBackup, fetch: yandex.fetch });
  eq(restoreRes.ok, true, 'restoreBackup: ok');
  eq(restoreRes.restored, true, 'restoreBackup: restored');
  const stateRestored = await A.invoke('getState', {});
  eq(stateRestored.cards.length, 2, 'restoreBackup: восстановлены 2 карты из бэкапа');
  ok(
    stateRestored.cards.some((c) => c.name === 'Карта B2'),
    'restoreBackup: восстановлена карта из предыдущей облачной версии',
  );
  res = await A.sync.now({ fetch: yandex.fetch, keepBackups: 3 });
  eq(res.status, 'uploaded', 'после restoreBackup sync загружает восстановленную версию');
  ok(res.backup && yandex.getFile(res.backup), 'после restoreBackup создан бэкап текущей облачной версии');

  /* 4. Ротация бэкапов при нескольких загрузках */
  for (let i = 0; i < 3; i++) {
    await addCard(A, 'Ротация ' + i, 100 + i);
    res = await A.sync.now({ fetch: yandex.fetch, keepBackups: 2 });
    eq(res.status, 'uploaded', 'загрузка ' + i);
    ok(res.backup, 'бэкап ' + i + ' создан');
    ok(yandex.backups().length <= 2, 'ротация ' + i + ': бэкапов <= 2');
  }

  /* 4b. Фото чека на Яндекс Диске: app:/receipts/YYYY-MM/<tx_id>.jpg и обратное скачивание */
  const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const jpegBase64 = Buffer.from(jpegBytes).toString('base64');
  const uploadedReceipt = await A.sync.uploadReceiptPhoto({
    tx_id: 'tx-test-1',
    month: '2026-12',
    base64: jpegBase64,
    fetch: yandex.fetch,
  });
  eq(uploadedReceipt.ok, true, 'uploadReceiptPhoto: ok');
  eq(uploadedReceipt.yadisk_path, 'app:/receipts/2026-12/tx-test-1.jpg', 'uploadReceiptPhoto: путь в app:/receipts');
  ok(yandex.dirs.has('app:/receipts'), 'uploadReceiptPhoto: создана папка app:/receipts');
  ok(yandex.dirs.has('app:/receipts/2026-12'), 'uploadReceiptPhoto: создана папка месяца');
  const remoteReceipt = yandex.getFile('app:/receipts/2026-12/tx-test-1.jpg');
  ok(remoteReceipt && remoteReceipt.bytes, 'uploadReceiptPhoto: файл загружен');
  eq(remoteReceipt.bytes.length, jpegBytes.length, 'uploadReceiptPhoto: размер JPEG');
  eq(Buffer.from(remoteReceipt.bytes).toString('base64'), jpegBase64, 'uploadReceiptPhoto: байты JPEG совпадают');
  ok(!yandex.getFile('disk:/Круглик/receipts/2026-12/tx-test-1.jpg'), 'uploadReceiptPhoto: не используется disk:/Круглик');

  const downloadedReceipt = await A.sync.downloadReceiptPhoto({
    yadisk_path: 'app:/receipts/2026-12/tx-test-1.jpg',
    fetch: yandex.fetch,
  });
  eq(downloadedReceipt.ok, true, 'downloadReceiptPhoto: ok');
  eq(downloadedReceipt.mime, 'image/jpeg', 'downloadReceiptPhoto: mime');
  eq(downloadedReceipt.base64, jpegBase64, 'downloadReceiptPhoto: base64 совпадает');

  const badReceiptPath = await A.sync
    .downloadReceiptPhoto({ yadisk_path: '../vault.enc', fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(badReceiptPath && errCode(badReceiptPath) === 'INVALID_PATH', 'downloadReceiptPhoto: путь вне receipts отклонён');
  const badMonth = await A.sync
    .uploadReceiptPhoto({ tx_id: 'x', month: '../2026', base64: jpegBase64, fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(badMonth && errCode(badMonth) === 'INVALID_MONTH', 'uploadReceiptPhoto: некорректный месяц отклонён');

  /* 5. Нет токена / отключение */
  const storageC = { raw: '{}' };
  const lsC = makeLocalStorage();
  const C = loadBackend(storageC, lsC.api);
  await C.vault.create(PASS);
  const noToken = await C.sync
    .now({ fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(noToken && errCode(noToken) === 'NO_TOKEN', 'без токена sync.now отклонён (NO_TOKEN)');
  const noTokenPhoto = await C.sync
    .uploadReceiptPhoto({ tx_id: 'x', month: '2026-12', base64: jpegBase64, fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(noTokenPhoto && errCode(noTokenPhoto) === 'NO_TOKEN', 'без токена uploadReceiptPhoto отклонён (NO_TOKEN)');
  let flakyCalls = 0;
  const flakyFetch = async (url, options) => {
    if (String(url).includes('fields=user') && flakyCalls < 1) {
      flakyCalls++;
      throw new TypeError('network down');
    }
    return yandex.fetch(url, options);
  };
  const retrySaved = await A.sync.setToken({ token: TOKEN, validate: true, fetch: flakyFetch });
  eq(retrySaved.ok, true, 'retry: setToken после сетевой ошибки');
  eq(flakyCalls, 1, 'retry: fetchWithRetry повторил запрос');
  await A.sync.clearToken();
  eq((await A.sync.status()).hasToken, false, 'clearToken: токен удалён');
  ok(!lsA.map.get('cardminder_yandex_token_v1'), 'clearToken: шифрованный токен удалён из localStorage');
  ok(lsA.map.has('cardminder_yandex_sync_v1') === false, 'clearToken: sync-метаданные удалены');
  ok((await A.invoke('getState', {})).cards.length > 0, 'clearToken: локальный сейф и карты остались на месте');

  /* 5b. Новое устройство: восстановление из облака до создания локального сейфа */
  const storageD = { raw: '{}' };
  const lsD = makeLocalStorage();
  const D = loadBackend(storageD, lsD.api);
  const prepBad = await D.sync
    .prepareNewDevice({ token: 'bad-token', fetch: yandex.fetch })
    .then(() => null)
    .catch((e) => e);
  ok(prepBad && prepBad.code === 'AUTH', 'prepareNewDevice: неверный токен отклонён');
  const prep = await D.sync.prepareNewDevice({ token: TOKEN, fetch: yandex.fetch });
  eq(prep.ok, true, 'prepareNewDevice: сейф скачан из облака');
  ok(prep.meta && prep.meta.md5, 'prepareNewDevice: метаданные облака');
  const wrongNew = await D.vault
    .restoreNewDevice({ passphrase: 'wrong-pass' })
    .then(() => null)
    .catch((e) => e);
  ok(wrongNew && wrongNew.code === 'VAULT_AUTH', 'restoreNewDevice: неверная фраза отклонена');
  const restoredD = await D.vault.restoreNewDevice({ passphrase: PASS });
  eq(restoredD.ok, true, 'restoreNewDevice: ok');
  eq(await D.vault.status(), 'unlocked', 'restoreNewDevice: сейф разблокирован');
  const stateD = await D.invoke('getState', {});
  ok(stateD.cards.length >= 1, 'restoreNewDevice: карты из облака');
  eq(stateD.cards[0].name, 'Карта A', 'restoreNewDevice: первая карта из облака');
  const stD = await D.sync.status();
  eq(stD.hasToken, true, 'restoreNewDevice: токен сохранён зашифрованным');
  eq(stD.local_changed, false, 'restoreNewDevice: локальная копия совпадает с облаком');
  const dTokenRaw = lsD.map.get('cardminder_yandex_token_v1');
  ok(
    dTokenRaw && !dTokenRaw.includes(TOKEN) && JSON.parse(dTokenRaw).format === 'cardminder-vault-v1',
    'restoreNewDevice: токен не хранится открытым текстом',
  );
  const dSync = await D.sync.now({ fetch: yandex.fetch });
  eq(dSync.status, 'up_to_date', 'restoreNewDevice: повторный sync up_to_date');
  await D.sync.prepareNewDevice({ token: TOKEN, fetch: yandex.fetch });
  const existsErr = await D.vault
    .restoreNewDevice({ passphrase: PASS })
    .then(() => null)
    .catch((e) => e);
  ok(existsErr && existsErr.code === 'VAULT_EXISTS', 'restoreNewDevice: существующий сейф без overwrite не перезаписывается');
  D.sync.cancelNewDevice();


  /* 5c. Мост PWA/Android ↔ Telegram Mini App через app:/backups/kruglik-tg-sync.json */
  {
    const bridgePath = 'app:/backups/kruglik-tg-sync.json';
    const E = loadBackend({ raw: '{}' }, makeLocalStorage().api);
    await E.vault.create(PASS);
    await addCard(E, 'Локальная PWA', 111);
    await E.sync.setToken({ token: TOKEN, validate: true, fetch: yandex.fetch });
    let bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'unavailable', 'bridge: без файла Telegram пропуск');
    ok(!yandex.getFile(bridgePath), 'bridge: PWA не создаёт открытый JSON сама');

    const F = loadBackend({ raw: '{}' }, makeLocalStorage().api);
    await F.vault.create(PASS);
    await addCard(F, 'Карта из Telegram', 777);
    const remoteFile = await F.invoke('exportBackupFile', {});
    yandex.putFile(bridgePath, remoteFile.content);

    bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'conflict', 'bridge: первый sync при расхождении — конфликт');
    eq(bres.kind, 'telegram_bridge', 'bridge: тип конфликта');
    eq(bres.local && bres.local.cards, 1, 'bridge: карт локально 1');
    eq(bres.remote && bres.remote.cards, 1, 'bridge: карт в Telegram 1');

    bres = await E.telegramBridge.now({ fetch: yandex.fetch, conflictChoice: 'download' });
    eq(bres.status, 'conflict_resolved_download', 'bridge: конфликт разрешён скачиванием');
    let eState = await E.invoke('getState', {});
    eq(eState.cards.length, 1, 'bridge: после download 1 карта');
    eq(eState.cards[0].name, 'Карта из Telegram', 'bridge: PWA получила карту из Telegram');
    bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'up_to_date', 'bridge: после download up_to_date');

    await addCard(E, 'Новая карта PWA', 222);
    bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'uploaded', 'bridge: локальное изменение выгружено в Telegram-файл');
    const uploadedBridge = yandex.getFile(bridgePath);
    ok(uploadedBridge && uploadedBridge.text.includes('Новая карта PWA'), 'bridge: JSON содержит новую карту');
    ok(!uploadedBridge.text.includes(TOKEN), 'bridge: JSON без OAuth-токена');
    bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'up_to_date', 'bridge: после upload повторный sync up_to_date');

    const G = loadBackend({ raw: '{}' }, makeLocalStorage().api);
    await G.vault.create(PASS);
    await addCard(G, 'Карта из Telegram 2', 333);
    const remoteFile2 = await G.invoke('exportBackupFile', {});
    yandex.putFile(bridgePath, remoteFile2.content);
    bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'downloaded', 'bridge: удалённое изменение скачано');
    eState = await E.invoke('getState', {});
    eq(eState.cards.some((c) => c.name === 'Карта из Telegram 2'), true, 'bridge: PWA получила обновление из Telegram');

    await addCard(E, 'Локальный конфликт', 444);
    const H = loadBackend({ raw: '{}' }, makeLocalStorage().api);
    await H.vault.create(PASS);
    await addCard(H, 'Удалённый конфликт', 555);
    const remoteFile3 = await H.invoke('exportBackupFile', {});
    yandex.putFile(bridgePath, remoteFile3.content);
    bres = await E.telegramBridge.now({ fetch: yandex.fetch });
    eq(bres.status, 'conflict', 'bridge: конфликт при изменениях с двух сторон');
    bres = await E.telegramBridge.now({ fetch: yandex.fetch, conflictChoice: 'upload' });
    eq(bres.status, 'conflict_resolved_upload', 'bridge: конфликт разрешён выгрузкой');
    const finalBridgeText = yandex.getFile(bridgePath).text;
    ok(finalBridgeText.includes('Локальный конфликт'), 'bridge: upload заменил Telegram-файл локальными данными');
    ok(!finalBridgeText.includes('Удалённый конфликт'), 'bridge: старые удалённые данные заменены');
  }

  /* 6. Секретов в бандле нет */
  ok(!bundleSource.includes(TOKEN), 'токен не попал в бандл');

  /* 7. Серверная автовыгрузка JSON-бэкапа на Яндекс Диск (Mini App) */
  const { setMockFetch } = await import('./mock-sdk.mjs');
  const { OWNER_ID } = await import('./mock-config.mjs');
  const { kv, sentDocuments } = await import('./mock-sdk.mjs');
  const cardsLib = await import('../tgcloud/lib/cards.js');
  const store = await import('../tgcloud/lib/store.js');
  const yandexBackup = await import('../tgcloud/lib/yandex-backup.js');
  const syncEndpoint = (await import('../tgcloud/endpoints/syncBackupToYandex.js')).default;
  // tgcloud/tasks/ в .gitignore (локальные/облачные задачи), поэтому в публичном
  // клоне CI проверки задач пропускаются, а в рабочем окружении выполняются.
  let runDailyTask = null;
  let autoBackupTask = null;
  let tasksAvailable = true;
  try {
    runDailyTask = (await import('../tgcloud/tasks/runDaily.js')).default;
    autoBackupTask = (await import('../tgcloud/tasks/autoBackup.js')).default;
  } catch (err) {
    if (!err || err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    tasksAvailable = false;
  }
  const OWNER_CTX = { initData: { user: { id: OWNER_ID } } };
  const SERVER_TOKEN = 'server-yandex-backup-token-777';
  kv._reset();
  await cardsLib.updateSettings({
    yandex_backup_token: SERVER_TOKEN,
    yandex_backup_mode: 'yandex_disk',
  });
  const tgSyncPath = 'app:/backups/kruglik-tg-sync.json';
  const serverRequests = [];
  const serverYandexFetch = async (url, options = {}) => {
    const u = new URL(String(url));
    const method = String(options.method || 'GET').toUpperCase();
    const auth = (options.headers || {}).Authorization || '';
    serverRequests.push({
      url: String(url),
      method,
      auth,
      body: options.body == null ? '' : String(options.body),
      redirect: options.redirect == null ? null : options.redirect,
    });
    if (u.origin === 'https://cloud-api.yandex.net') {
      if (auth !== 'OAuth ' + SERVER_TOKEN) {
        return response(401, { description: 'invalid token' });
      }
      if (u.pathname === '/v1/disk/resources' && method === 'PUT') {
        if (u.searchParams.get('path') !== 'app:/backups') {
          return response(400, { description: 'unexpected folder path' });
        }
        return response(201, {});
      }
      if (u.pathname === '/v1/disk/resources/upload' && method === 'GET') {
        return response(200, {
          href: 'https://upload.disk.yandex.ru/upload-target?sign=1',
          method: 'PUT',
        });
      }
    }
    if (u.hostname === 'upload.disk.yandex.ru' && method === 'PUT') {
      return response(201, {});
    }
    return response(404, { description: 'unexpected request' });
  };
  setMockFetch(serverYandexFetch);
  serverRequests.length = 0;
  const syncRes = await syncEndpoint({}, OWNER_CTX);
  eq(syncRes.ok, true, 'syncBackupToYandex: выгрузка ok');
  eq(syncRes.path, tgSyncPath, 'syncBackupToYandex: путь app:/backups/kruglik-tg-sync.json');
  ok(!JSON.stringify(syncRes).includes(SERVER_TOKEN), 'syncBackupToYandex: токен не возвращается');
  eq(serverRequests.length, 3, 'syncBackupToYandex: 3 запроса (папка + upload URL + PUT)');
  const folderReq = serverRequests[0];
  eq(folderReq.method, 'PUT', 'syncBackupToYandex: папка app:/backups создаётся через PUT');
  eq(
    folderReq.url,
    'https://cloud-api.yandex.net/v1/disk/resources?path=app%3A%2Fbackups',
    'syncBackupToYandex: PUT /v1/disk/resources?path=app%3A%2Fbackups',
  );
  eq(folderReq.auth, 'OAuth ' + SERVER_TOKEN, 'syncBackupToYandex: папка создаётся с OAuth-токеном');
  eq(folderReq.redirect, 'error', 'syncBackupToYandex: API-запрос папки не следует редиректам');
  ok(!folderReq.url.includes(SERVER_TOKEN), 'syncBackupToYandex: токен не в URL запроса папки');
  const metaReq = serverRequests[1];
  eq(metaReq.method, 'GET', 'syncBackupToYandex: GET метаданных');
  ok(
    metaReq.url.startsWith('https://cloud-api.yandex.net/v1/disk/resources/upload?') &&
      metaReq.url.includes('path=' + encodeURIComponent(tgSyncPath)) &&
      metaReq.url.includes('overwrite=true'),
    'syncBackupToYandex: path и overwrite=true в запросе',
  );
  eq(metaReq.auth, 'OAuth ' + SERVER_TOKEN, 'syncBackupToYandex: Authorization OAuth');
  eq(metaReq.redirect, 'error', 'syncBackupToYandex: API-запрос ссылки не следует редиректам');
  ok(!metaReq.url.includes(SERVER_TOKEN), 'syncBackupToYandex: токен не в URL');
  const putReq = serverRequests[2];
  eq(putReq.method, 'PUT', 'syncBackupToYandex: PUT файла на upload.disk.yandex.ru');
  eq(putReq.redirect, 'follow', 'syncBackupToYandex: загрузка по href следует редиректам Яндекса');
  ok(
    putReq.url.startsWith('https://upload.disk.yandex.ru/'),
    'syncBackupToYandex: загрузка на разрешённый хост',
  );
  let uploadedBackup = null;
  try {
    uploadedBackup = JSON.parse(putReq.body);
  } catch (err) {
    uploadedBackup = null;
  }
  ok(
    uploadedBackup &&
      uploadedBackup.app === 'cardminder' &&
      Array.isArray(uploadedBackup.cards) &&
      Array.isArray(uploadedBackup.transactions),
    'syncBackupToYandex: загружен валидный JSON-бэкап',
  );
  eq(
    uploadedBackup && uploadedBackup.settings
      ? uploadedBackup.settings.yandex_backup_token
      : undefined,
    undefined,
    'syncBackupToYandex: токен отсутствует в JSON-бэкапе',
  );
  ok(!putReq.body.includes(SERVER_TOKEN), 'syncBackupToYandex: тело без токена');
  const syncStatus = (await store.getSettings()).yandex_backup_last_sync;
  ok(
    syncStatus && syncStatus.ok === true && syncStatus.path === tgSyncPath && syncStatus.at,
    'syncBackupToYandex: статус yandex_backup_last_sync сохранён',
  );

  // Автовыгрузка из фоновых задач: runDaily и autoBackup обновляют бэкап.
  if (tasksAvailable) {
    serverRequests.length = 0;
    const dailyRes = await runDailyTask({ force: true }, {});
    eq(
      dailyRes.yandex_backup && dailyRes.yandex_backup.ok,
      true,
      'runDaily: автовыгрузка на Яндекс Диск выполнена',
    );
    ok(
      serverRequests.some(
        (r) =>
          r.method === 'GET' &&
          r.url.startsWith('https://cloud-api.yandex.net/v1/disk/resources/upload?') &&
          r.url.includes('overwrite=true'),
      ),
      'runDaily: запрос загрузки бэкапа на Яндекс Диск',
    );
    serverRequests.length = 0;
    const backupTaskRes = await autoBackupTask({}, {});
    eq(
      backupTaskRes.yandex_backup && backupTaskRes.yandex_backup.ok,
      true,
      'autoBackup: автовыгрузка на Яндекс Диск выполнена',
    );
    ok(serverRequests.length === 4, 'autoBackup: 4 запроса на Яндекс Диск (meta + upload)');

    // В режиме telegram задачи не обращаются к Яндекс Диску.
    await cardsLib.updateSettings({ yandex_backup_mode: 'telegram' });
    serverRequests.length = 0;
    const backupTelegram = await autoBackupTask({}, {});
    eq(
      backupTelegram.yandex_backup && backupTelegram.yandex_backup.skipped,
      true,
      'autoBackup: режим telegram пропускает выгрузку',
    );
    eq(serverRequests.length, 0, 'autoBackup: при режиме telegram нет запросов');
    const skippedDaily = await runDailyTask({ force: true }, {});
    eq(
      skippedDaily.yandex_backup && skippedDaily.yandex_backup.skipped,
      true,
      'runDaily: режим telegram пропускает выгрузку',
    );
    eq(serverRequests.length, 0, 'runDaily: при режиме telegram нет запросов');

    // tg_auto_backup=false: пропускаем бэкап в Telegram, Яндекс-выгрузка продолжает работать.
    await cardsLib.updateSettings({ tg_auto_backup: false, yandex_backup_mode: 'yandex_disk' });
    serverRequests.length = 0;
    sentDocuments.length = 0;
    const backupDisabled = await autoBackupTask({}, {});
    eq(
      backupDisabled.skipped,
      true,
      'autoBackup: tg_auto_backup=false пропускает бэкап в Telegram',
    );
    eq(sentDocuments.length, 0, 'autoBackup: документ в Telegram не отправлен при false');
    eq(
      backupDisabled.yandex_backup && backupDisabled.yandex_backup.ok,
      true,
      'autoBackup: выгрузка на Яндекс Диск работает при tg_auto_backup=false',
    );
    eq(serverRequests.length, 4, 'autoBackup: 4 запроса на Яндекс Диск при отключённом Telegram-бэкапе');
    await cardsLib.updateSettings({ tg_auto_backup: true });

    // Новый независимый флаг yandex_auto_upload: все комбинации каналов.
    await cardsLib.updateSettings({ tg_auto_backup: true, yandex_auto_upload: true });
    serverRequests.length = 0;
    sentDocuments.length = 0;
    const bothEnabled = await autoBackupTask({}, {});
    eq(bothEnabled.sent, true, 'autoBackup: оба канала — бэкап в чат отправлен');
    eq(sentDocuments.length, 1, 'autoBackup: оба канала — документ в Telegram отправлен');
    eq(
      bothEnabled.yandex_backup && bothEnabled.yandex_backup.ok,
      true,
      'autoBackup: оба канала — Яндекс-выгрузка ok',
    );
    eq(serverRequests.length, 4, 'autoBackup: оба канала — 4 запроса на Яндекс Диск');
    let syncSettings = await store.getSettings();
    eq(syncSettings.yandex_auto_upload, true, 'settings: yandex_auto_upload=true сохранён');
    eq(syncSettings.yandex_backup_mode, 'yandex_disk', 'settings: legacy-режим yandex_disk синхронизирован');

    await cardsLib.updateSettings({ tg_auto_backup: true, yandex_auto_upload: false });
    serverRequests.length = 0;
    sentDocuments.length = 0;
    const tgOnly = await autoBackupTask({}, {});
    eq(tgOnly.sent, true, 'autoBackup: только Telegram — бэкап отправлен');
    eq(sentDocuments.length, 1, 'autoBackup: только Telegram — документ отправлен');
    eq(
      tgOnly.yandex_backup && tgOnly.yandex_backup.skipped,
      true,
      'autoBackup: только Telegram — Яндекс-выгрузка пропущена',
    );
    eq(serverRequests.length, 0, 'autoBackup: только Telegram — запросов к Яндексу нет');
    syncSettings = await store.getSettings();
    eq(syncSettings.yandex_auto_upload, false, 'settings: yandex_auto_upload=false сохранён');
    eq(syncSettings.yandex_backup_mode, 'telegram', 'settings: legacy-режим telegram синхронизирован');
    eq(syncSettings.yandex_backup_token, SERVER_TOKEN, 'settings: токен Яндекса не сброшен при выключении');

    await cardsLib.updateSettings({ tg_auto_backup: false, yandex_auto_upload: false });
    serverRequests.length = 0;
    sentDocuments.length = 0;
    const noneEnabled = await autoBackupTask({}, {});
    eq(noneEnabled.skipped, true, 'autoBackup: оба канала выключены — Telegram пропущен');
    eq(sentDocuments.length, 0, 'autoBackup: оба канала выключены — документ не отправлен');
    eq(
      noneEnabled.yandex_backup && noneEnabled.yandex_backup.skipped,
      true,
      'autoBackup: оба канала выключены — Яндекс пропущен',
    );
    eq(serverRequests.length, 0, 'autoBackup: оба канала выключены — запросов нет');

    await cardsLib.updateSettings({ yandex_backup_mode: 'yandex_disk' });
    syncSettings = await store.getSettings();
    eq(syncSettings.yandex_auto_upload, true, 'settings: legacy yandex_disk включает yandex_auto_upload');
    await cardsLib.updateSettings({ yandex_auto_upload: false });
    syncSettings = await store.getSettings();
    eq(syncSettings.yandex_backup_mode, 'telegram', 'settings: yandex_auto_upload=false синхронизирует legacy-режим');
    await cardsLib.updateSettings({ tg_auto_backup: true, yandex_backup_mode: 'yandex_disk' });
  }
  setMockFetch(null);

  // Ошибка сети фиксируется в статусе и не ломает задачи.
  await cardsLib.updateSettings({ yandex_backup_mode: 'yandex_disk' });
  setMockFetch(async () => {
    throw new TypeError('network down');
  });
  const syncFailure = await yandexBackup.maybeSyncBackupToYandex();
  eq(syncFailure.ok, false, 'maybeSyncBackupToYandex: сетевая ошибка → ok false');
  const failedStatus = (await store.getSettings()).yandex_backup_last_sync;
  eq(failedStatus && failedStatus.ok, false, 'maybeSyncBackupToYandex: статус ошибки сохранён');
  ok(
    !JSON.stringify(failedStatus).includes(SERVER_TOKEN),
    'maybeSyncBackupToYandex: статус без токена',
  );
  if (tasksAvailable) {
    const backupWithError = await autoBackupTask({}, {});
    eq(
      backupWithError.sent,
      true,
      'autoBackup: ошибка Яндекс-выгрузки не мешает бэкапу в чат',
    );
    eq(
      backupWithError.yandex_backup && backupWithError.yandex_backup.ok,
      false,
      'autoBackup: ошибка Яндекс-выгрузки отражена в результате',
    );
  }
  setMockFetch(null);

  /* 7b. Валидация href загрузки, папка app:/backups и понятные ошибки API */
  const goodYandexHrefs = [
    'https://uploader15g.disk.yandex.net:443/upload-target/abc?sign=1',
    'https://uploader1.dst.yandex.net/upload-target/xyz',
    'https://uploader12.disk.yandex.ru/upload-target/abc',
    'https://upload.disk.yandex.net/upload-target/a',
    'https://uploader3.storage.yandex.net/upload-target/new?sign=1',
    'https://uploader9.upload.yandex.ru:443/upload-target/new',
    'https://cloud-api.yandex.net/v1/disk',
  ];
  for (const href of goodYandexHrefs) {
    ok(
      Boolean(yandexBackup.assertYandexHttpsUrl(href)),
      `href: разрешена реальная ссылка ${href}`,
    );
  }
  const badYandexHrefs = [
    'http://uploader15g.disk.yandex.net:443/upload-target/abc',
    'https://uploader15g.disk.yandex.net:8080/upload-target/abc',
    'https://uploader15g.disk.yandex.net:8443/upload-target/abc',
    'https://user:pass@uploader15g.disk.yandex.net:443/upload-target/abc',
    'https://uploader15g.disk.yandex.net.evil.com/upload-target/abc',
    'https://evil-disk.yandex.net.attacker.com/upload-target/abc',
    'https://disk.yandex.net.attacker.com/upload-target/abc',
    'https://yandex.net.evil.com/upload-target/abc',
    'https://yandex.ru.evil.com/upload-target/abc',
    'https://evil-yandex.net/upload-target/abc',
    'https://127.0.0.1/upload-target/abc',
    'https://[::1]/upload-target/abc',
    'https://uploader1.disk.yandex.net./upload-target/abc',
    'ftp://uploader1.dst.yandex.net/upload-target/abc',
  ];
  for (const href of badYandexHrefs) {
    const hrefErr = await Promise.resolve()
      .then(() => yandexBackup.assertYandexHttpsUrl(href))
      .then(() => null, (err) => err);
    ok(hrefErr && errCode(hrefErr) === 'INVALID_URL', `href: отклонена небезопасная ссылка ${href}`);
  }
  const hostErr = await Promise.resolve()
    .then(() =>
      yandexBackup.assertYandexHttpsUrl(
        'https://yandex.net.evil.com/upload-target/secret-path?upload_token=secret-token-123',
      ),
    )
    .then(() => null, (err) => err);
  eq(errCode(hostErr), 'INVALID_URL', 'href: поддельный yandex.net.evil.com отклонён');
  const hostErrText = String((hostErr && (hostErr.description || hostErr.message)) || '');
  ok(hostErrText.includes('Яндекс Диск вернул некорректную ссылку (хост: yandex.net.evil.com)'), 'href: ошибка содержит безопасный hostname');
  ok(!hostErrText.includes('/upload-target') && !hostErrText.includes('secret-path'), 'href: ошибка без пути и query');
  ok(!hostErrText.includes('upload_token') && !hostErrText.includes('secret-token-123'), 'href: ошибка без upload_token и секрета');

  // Рантайм tgcloud не предоставляет глобальный URL: валидация не должна от него зависеть.
  const savedGlobalUrl = globalThis.URL;
  const runtimeHref = 'https://uploader732ogdcei.disk.yandex.net:443/upload-target/abc?sign=1';
  try {
    globalThis.URL = undefined;
    eq(
      yandexBackup.assertYandexHttpsUrl(runtimeHref),
      runtimeHref,
      'href: реальная ссылка uploader*.disk.yandex.net:443 проходит без global URL (рантайм tgcloud)',
    );
  } finally {
    globalThis.URL = savedGlobalUrl;
  }
  const longHrefErr = await Promise.resolve()
    .then(() =>
      yandexBackup.assertYandexHttpsUrl(
        'https://uploader1.disk.yandex.net/' + 'a'.repeat(3000),
      ),
    )
    .then(() => null, (err) => err);
  eq(errCode(longHrefErr), 'INVALID_URL', 'href: слишком длинная ссылка отклонена');
  ok(
    String((longHrefErr && (longHrefErr.description || longHrefErr.message)) || '').includes(
      'слишком длинная',
    ),
    'href: ошибка длинной ссылки содержит причину',
  );

  // 409 Conflict при создании app:/backups игнорируется, реальный href :443 принимается.
  const realHref = 'https://uploader15g.disk.yandex.net:443/upload-target/real?sign=xyz';
  const folderRaceCalls = [];
  const folderConflictFetch = async (url, options = {}) => {
    const u = new URL(String(url));
    const method = String(options.method || 'GET').toUpperCase();
    folderRaceCalls.push({ url: String(url), method, host: u.hostname, path: u.pathname });
    if (u.origin === 'https://cloud-api.yandex.net' && u.pathname === '/v1/disk/resources') {
      return response(409, { description: 'Resource already exists' });
    }
    if (u.origin === 'https://cloud-api.yandex.net' && u.pathname === '/v1/disk/resources/upload') {
      return response(200, { href: realHref, method: 'PUT' });
    }
    if (u.hostname === 'uploader15g.disk.yandex.net' && method === 'PUT') {
      return response(201, {});
    }
    return response(404, { description: 'unexpected' });
  };
  const folderConflictRes = await yandexBackup.uploadBackupToYandex(
    SERVER_TOKEN,
    JSON.stringify({ app: 'cardminder', cards: [] }),
    folderConflictFetch,
  );
  eq(folderConflictRes.ok, true, 'upload: 409 при создании папки игнорируется');
  eq(folderRaceCalls.length, 3, 'upload: папка + upload URL + загрузка по реальному href');
  eq(
    folderRaceCalls[0].method + ' ' + folderRaceCalls[0].url,
    'PUT https://cloud-api.yandex.net/v1/disk/resources?path=app%3A%2Fbackups',
    'upload: перед upload создаётся папка app:/backups',
  );
  eq(
    folderRaceCalls[2].host,
    'uploader15g.disk.yandex.net',
    'upload: принят динамический шард uploader15g.disk.yandex.net с :443',
  );

  const noHrefErr = await yandexBackup
    .uploadBackupToYandex(SERVER_TOKEN, '{"cards":[]}', async (url, options = {}) => {
      const method = String(options.method || 'GET').toUpperCase();
      if (String(url).includes('/v1/disk/resources?') && method === 'PUT') {
        return response(201, {});
      }
      if (String(url).includes('/v1/disk/resources/upload?') && method === 'GET') {
        return response(200, { method: 'PUT' });
      }
      return response(404, {});
    })
    .then(() => null, (err) => err);
  eq(
    errCode(noHrefErr),
    'YANDEX_API_BAD_RESPONSE',
    'upload: ответ Яндекса без href даёт YANDEX_API_BAD_RESPONSE',
  );
  const noHrefText = String((noHrefErr && (noHrefErr.description || noHrefErr.message)) || '');
  ok(
    noHrefText.includes('не вернул ссылку') && noHrefText.includes('200'),
    'upload: ошибка без href содержит статус ответа',
  );
  const badJsonErr = await yandexBackup
    .uploadBackupToYandex(SERVER_TOKEN, '{"cards":[]}', async (url, options = {}) => {
      const method = String(options.method || 'GET').toUpperCase();
      if (String(url).includes('/v1/disk/resources?') && method === 'PUT') {
        return response(201, {});
      }
      if (String(url).includes('/v1/disk/resources/upload?') && method === 'GET') {
        return response(200, 'not-a-json');
      }
      return response(404, {});
    })
    .then(() => null, (err) => err);
  eq(
    errCode(badJsonErr),
    'YANDEX_API_BAD_RESPONSE',
    'upload: некорректный JSON ответа Яндекса даёт YANDEX_API_BAD_RESPONSE',
  );
  const badJsonText = String((badJsonErr && (badJsonErr.description || badJsonErr.message)) || '');
  ok(
    badJsonText.includes('не удалось разобрать JSON') && badJsonText.includes('200'),
    'upload: ошибка некорректного JSON содержит статус и причину',
  );

  async function uploadErrorForStatus(status) {
    const err = await yandexBackup
      .uploadBackupToYandex(SERVER_TOKEN, '{"cards":[]}', async () => response(status, { description: 'api detail' }))
      .then(() => null, (e) => e);
    return {
      code: err ? errCode(err) : '',
      message: err ? String(err.description || err.message || '') : '',
    };
  }
  const upload401 = await uploadErrorForStatus(401);
  eq(upload401.code, 'YANDEX_AUTH', 'upload 401: код YANDEX_AUTH');
  ok(upload401.message.includes('401') && upload401.message.includes('токен'), 'upload 401: понятное сообщение о токене');
  ok(!upload401.message.includes(SERVER_TOKEN), 'upload 401: сообщение без токена');
  const upload403 = await uploadErrorForStatus(403);
  eq(upload403.code, 'YANDEX_FORBIDDEN', 'upload 403: код YANDEX_FORBIDDEN');
  ok(
    upload403.message.includes('403') && upload403.message.includes('cloud_api:disk.app_folder'),
    'upload 403: понятное сообщение о праве cloud_api:disk.app_folder',
  );
  const upload507 = await uploadErrorForStatus(507);
  eq(upload507.code, 'YANDEX_NO_SPACE', 'upload 507: код YANDEX_NO_SPACE');
  ok(
    upload507.message.includes('507') && upload507.message.includes('места'),
    'upload 507: понятное сообщение о нехватке места',
  );


  /* 7c. Двусторонняя синхронизация syncYandexBackup (PWA/Android ↔ Telegram) */
  {
    const syncYandexEndpoint = (
      await import('../tgcloud/endpoints/syncYandexBackup.js')
    ).default;
    kv._reset();
    await cardsLib.updateSettings({
      yandex_backup_token: SERVER_TOKEN,
      yandex_auto_upload: true,
    });
    const bmock = makeMockYandex(SERVER_TOKEN);
    const bridgeServerFetch = async (url, opts = {}) => {
      const u = new URL(String(url));
      if (u.hostname === 'downloader.disk.yandex.ru') {
        const headers = { ...(opts.headers || {}), Authorization: 'OAuth ' + SERVER_TOKEN };
        return bmock.fetch(url, { ...opts, headers });
      }
      return bmock.fetch(url, opts);
    };
    setMockFetch(bridgeServerFetch);
    const bridgeFiles = bmock.files;
    const bpath = tgSyncPath;

    let sres = await syncYandexEndpoint({}, OWNER_CTX);
    eq(sres.ok, true, 'syncYandexBackup: первый вызов ok');
    eq(sres.action, 'uploaded', 'syncYandexBackup: нет файла → upload');
    ok(bridgeFiles.has(bpath), 'syncYandexBackup: JSON создан на Яндекс Диске');
    const uploaded = JSON.parse(bridgeFiles.get(bpath).text);
    ok(Array.isArray(uploaded.cards) && !JSON.stringify(sres).includes(SERVER_TOKEN), 'syncYandexBackup: валидный JSON без токена');

    sres = await syncYandexEndpoint({}, OWNER_CTX);
    eq(sres.action, 'up_to_date', 'syncYandexBackup: после upload — up_to_date');
    sres = await syncYandexEndpoint({}, OWNER_CTX);
    eq(sres.action, 'up_to_date', 'syncYandexBackup: повторный up_to_date');

    await cardsLib.saveCard({
      name: 'Облачная новая',
      owner: 'me',
      type: 'floating_grace',
      debt: 123,
      grace_days: 100,
      due_date: '2027-05-01',
    });
    sres = await syncYandexEndpoint({}, OWNER_CTX);
    eq(sres.action, 'uploaded', 'syncYandexBackup: локальное изменение → upload');
    ok(bridgeFiles.get(bpath).text.includes('Облачная новая'), 'syncYandexBackup: новое имя в файле');

    // Удалённое изменение: подменяем файл валидным бэкапом от другого состояния.
    const remoteState = await cardsLib.buildBackup();
    remoteState.cards = [
      { ...remoteState.cards[0], id: 999, name: 'Удалённая карта', debt: 777 },
    ];
    bmock.putFile(bpath, JSON.stringify(remoteState, null, 2));
    sres = await syncYandexEndpoint({}, OWNER_CTX);
    eq(sres.action, 'downloaded', 'syncYandexBackup: удалённое изменение → download');
    let serverState = await cardsLib.buildState();
    ok(serverState.cards.some((c) => c.name === 'Удалённая карта'), 'syncYandexBackup: облако получило удалённый бэкап');

    // Конфликт: меняем и облако, и файл.
    await cardsLib.saveCard({
      name: 'Локальный конфликт TG',
      owner: 'me',
      type: 'floating_grace',
      debt: 222,
      grace_days: 100,
      due_date: '2027-06-01',
    });
    const remoteConflict = await cardsLib.buildBackup();
    remoteConflict.cards = [
      { ...remoteConflict.cards[0], id: 1000, name: 'Удалённый конфликт TG', debt: 888 },
    ];
    bmock.putFile(bpath, JSON.stringify(remoteConflict, null, 2));
    sres = await syncYandexEndpoint({}, OWNER_CTX);
    eq(sres.status, 'conflict', 'syncYandexBackup: конфликт без выбора');
    ok(sres.local && sres.local.updated_at, 'syncYandexBackup: локальная дата данных в конфликте');
    ok(!JSON.stringify(sres).includes(SERVER_TOKEN), 'syncYandexBackup: конфликт без токена');
    sres = await syncYandexEndpoint({ conflictChoice: 'download' }, OWNER_CTX);
    eq(sres.action, 'downloaded', 'syncYandexBackup: конфликт → download');
    serverState = await cardsLib.buildState();
    ok(serverState.cards.some((c) => c.name === 'Удалённый конфликт TG'), 'syncYandexBackup: download применил удалённую версию');

    await cardsLib.saveCard({
      name: 'Локальный upload TG',
      owner: 'me',
      type: 'floating_grace',
      debt: 333,
      grace_days: 100,
      due_date: '2027-07-01',
    });
    const remoteConflict2 = await cardsLib.buildBackup();
    remoteConflict2.cards = [
      { ...remoteConflict2.cards[0], id: 1001, name: 'Удалённый upload TG', debt: 999 },
    ];
    bmock.putFile(bpath, JSON.stringify(remoteConflict2, null, 2));
    sres = await syncYandexEndpoint({ conflictChoice: 'upload' }, OWNER_CTX);
    eq(sres.action, 'uploaded', 'syncYandexBackup: конфликт → upload');
    ok(bridgeFiles.get(bpath).text.includes('Локальный upload TG'), 'syncYandexBackup: upload заменил файл облаком');

    // Повреждённый удалённый JSON отклоняется без изменения облака.
    const beforeBad = await cardsLib.buildState();
    bmock.putFile(bpath, '{bad json');
    const badRes = await syncYandexEndpoint({}, OWNER_CTX).then(() => null, (e) => e);
    ok(badRes && errCode(badRes) === 'YANDEX_BACKUP_INVALID', 'syncYandexBackup: битый JSON отклонён');
    const afterBad = await cardsLib.buildState();
    eq(afterBad.cards.length, beforeBad.cards.length, 'syncYandexBackup: битый JSON не меняет облако');

    // Фоновый режим при конфликте не перезаписывает файл.
    bmock.putFile(bpath, JSON.stringify(remoteFileBackup(), null, 2));
    await cardsLib.saveCard({
      name: 'Фоновый конфликт TG',
      owner: 'me',
      type: 'floating_grace',
      debt: 444,
      grace_days: 100,
      due_date: '2027-08-01',
    });
    const autoConflict = await yandexBackup.maybeSyncBackupToYandex();
    eq(autoConflict.ok, false, 'maybeSyncBackupToYandex: конфликт → ok false');
    eq(autoConflict.code, 'SYNC_CONFLICT', 'maybeSyncBackupToYandex: код конфликта');

    // Скачивание с Яндекс Диска: downloader.disk.yandex.ru отдаёт 302 на
    // mds.storage.yandex.net; fetch должен следовать редиректу (redirect:'follow'),
    // а итоговый URL — проходить allowlist Яндекса.
    bmock.putFile(bpath, JSON.stringify(remoteFileBackup(), null, 2));
    const downloadRedirects = [];
    const allowedRedirectFetch = async (url, opts = {}) => {
      const u = new URL(String(url));
      if (u.hostname === 'downloader.disk.yandex.ru') {
        downloadRedirects.push(opts.redirect || null);
        const base = await bmock.fetch(url, {
          ...opts,
          headers: { ...(opts.headers || {}), Authorization: 'OAuth ' + SERVER_TOKEN },
        });
        return { ...base, url: 'https://mds.storage.yandex.net/rdisk/final-file?sig=1', redirected: true };
      }
      return bmock.fetch(url, opts);
    };
    const redirectedDownload = await yandexBackup.downloadRemoteYandexBackup(
      SERVER_TOKEN,
      allowedRedirectFetch,
      { timeoutMs: 5000 },
    );
    ok(
      redirectedDownload && Array.isArray(redirectedDownload.backup.cards),
      'download: редирект downloader → mds.storage.yandex.net принят',
    );
    eq(downloadRedirects[0], 'follow', 'download: запрос файла идёт с redirect:follow');

    const badRedirectFetch = async (url, opts = {}) => {
      const u = new URL(String(url));
      if (u.hostname === 'downloader.disk.yandex.ru') {
        const base = await bmock.fetch(url, {
          ...opts,
          headers: { ...(opts.headers || {}), Authorization: 'OAuth ' + SERVER_TOKEN },
        });
        return { ...base, url: 'https://evil.example/file', redirected: true };
      }
      return bmock.fetch(url, opts);
    };
    const badRedirectErr = await yandexBackup
      .downloadRemoteYandexBackup(SERVER_TOKEN, badRedirectFetch, { timeoutMs: 5000 })
      .then(() => null, (err) => err);
    eq(
      errCode(badRedirectErr),
      'INVALID_URL',
      'download: редирект на не-яндексовый хост отклонён',
    );
    ok(
      badRedirectErr &&
        String(badRedirectErr.description || badRedirectErr.message || '').includes(
          'недопустимый адрес',
        ),
      'download: ошибка недопустимого редиректа понятна',
    );
    ok(
      !String(badRedirectErr && (badRedirectErr.description || badRedirectErr.message)).includes(SERVER_TOKEN),
      'download: ошибка редиректа без токена',
    );
    setMockFetch(null);
  }

  function remoteFileBackup() {
    return {
      app: 'cardminder',
      version: 1,
      exported_at: new Date().toISOString(),
      cards: [
        {
          id: 2000,
          name: 'Внешний фоновый',
          owner: 'me',
          type: 'floating_grace',
          debt: 123,
          grace_days: 100,
          due_date: '2027-09-01',
        },
      ],
      subscriptions: [],
      accounts: [],
      transactions: [],
      settings: {},
      owners: [
        { key: 'me', label: 'Я' },
        { key: 'wife', label: 'Жена' },
        { key: 'father', label: 'Отец' },
      ],
      history: [],
      savings_history: [],
    };
  }

  /* 8. Ссылка OAuth-токена Яндекс Диска и ручной приём #access_token */
  const constants = await import('../webapp/src/constants.js');
  eq(
    constants.YANDEX_OAUTH_TOKEN_REDIRECT_URI,
    'https://proshletsov.github.io/kruglik/',
    'Yandex OAuth token redirect_uri',
  );
  const yandexAuthUrl = constants.buildYandexTokenAuthUrl('test-yandex-client-id');
  ok(
    yandexAuthUrl.startsWith(
      'https://oauth.yandex.ru/authorize?response_type=token&client_id=test-yandex-client-id',
    ),
    'buildYandexTokenAuthUrl: authorize URL с client_id',
  );
  ok(
    yandexAuthUrl.includes(
      'redirect_uri=' + encodeURIComponent('https://proshletsov.github.io/kruglik/'),
    ),
    'buildYandexTokenAuthUrl: redirect_uri=https://proshletsov.github.io/kruglik/',
  );
  ok(
    yandexAuthUrl.includes('redirect_uri=https%3A%2F%2Fproshletsov.github.io%2Fkruglik%2F'),
    'buildYandexTokenAuthUrl: redirect_uri URL-encoded для GitHub Pages',
  );
  ok(
    !yandexAuthUrl.includes('redirect_uri=' + encodeURIComponent('https://yandex.ru')),
    'buildYandexTokenAuthUrl: не редиректит на yandex.ru',
  );
  const parsedYandexHash = constants.parseYandexOAuthHash(
    '#access_token=manual-token-777&expires_in=3600&state=st-1',
  );
  eq(parsedYandexHash.token, 'manual-token-777', 'parseYandexOAuthHash: access_token');
  eq(parsedYandexHash.state, 'st-1', 'parseYandexOAuthHash: state');
  eq(parsedYandexHash.error, '', 'parseYandexOAuthHash: без ошибки');
  eq(
    constants.parseYandexOAuthHash('#error=access_denied&error_description=denied').error,
    'denied',
    'parseYandexOAuthHash: error_description',
  );
  eq(
    constants.parseYandexOAuthHash('').token,
    '',
    'parseYandexOAuthHash: пустой hash',
  );
  const mainOauthSrc =
    fs.readFileSync(path.join(ROOT, 'webapp/src/main.js'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'webapp/src/app-runtime.js'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'webapp/src/card-modals.js'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'webapp/src/money-modals.js'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'webapp/src/settings-modals.js'), 'utf8');
  for (const marker of [
    'buildYandexTokenAuthUrl',
    'parseYandexOAuthHash',
    'pendingYandexManualToken',
    'Ваш OAuth-токен Яндекс Диска',
    'Скопировать токен',
    'copy-yandex-manual-token',
    'apply-yandex-manual-token',
    'yandex-manual-token',
    'history.replaceState',
  ]) {
    ok(
      mainOauthSrc.includes(marker),
      `webapp/src/main.js: есть обработчик OAuth-токена (${marker})`,
    );
  }

  /* 9. Регрессии аудита 2026-12-26 (C-1, H-1, H-2, M-1, M-3, H-3) */
  const initdata = await import('../tgcloud/lib/initdata.js');
  const initNowMs = Date.now();
  const initNowSec = Math.floor(initNowMs / 1000);
  const initFields = {
    auth_date: String(initNowSec - 60),
    query_id: 'sync-q',
    user: JSON.stringify({ id: 515151, first_name: 'Sync User' }),
  };
  const initPairs = Object.keys(initFields)
    .sort()
    .map((key) => [key, initFields[key]]);
  const initDataCheck = initPairs.map(([k, v]) => `${k}=${v}`).join('\n');
  const initSecret = createHmac('sha256', 'WebAppData').update('sync-bot-token').digest();
  const initHash = createHmac('sha256', initSecret).update(initDataCheck).digest('hex');
  const initRaw = initPairs
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .concat(`hash=${initHash}`)
    .join('&')
    .replace(/%20/g, '+');
  const savedUSP = globalThis.URLSearchParams;
  const savedURL = globalThis.URL;
  let syncVerify = null;
  let syncVerifyErr = null;
  try {
    globalThis.URLSearchParams = undefined;
    globalThis.URL = undefined;
    syncVerify = initdata.verifyTelegramInitData(initRaw, 'sync-bot-token', {
      nowMs: initNowMs,
    });
  } catch (err) {
    syncVerifyErr = err;
  } finally {
    globalThis.URLSearchParams = savedUSP;
    globalThis.URL = savedURL;
  }
  ok(!syncVerifyErr, 'C-1: initData проверяется без глобальных URL/URLSearchParams');
  ok(syncVerify && syncVerify.ok && syncVerify.userId === 515151, 'C-1: подпись initData принята');
  eq(
    initdata.computeInitDataHash(initRaw, 'sync-bot-token'),
    initHash,
    'C-1: computeInitDataHash совпадает с HMAC',
  );

  const chatPolicy = await import('../tgcloud/lib/chat-policy.js');
  ok(
    chatPolicy.isOwnerPrivateCommand('export') &&
      chatPolicy.isOwnerPrivateCommand('debt') &&
      chatPolicy.isOwnerPrivateCommand('status'),
    'H-2: финансовые owner-команды помечены как private-only',
  );
  ok(
    !chatPolicy.isPrivateChat({ id: -1002, type: 'group' }) &&
      chatPolicy.PRIVATE_ONLY_REPLY.includes('только в личных сообщениях'),
    'H-2: групповая команда получает нейтральный отказ',
  );

  kv._reset();
  await cardsLib.buildState();
  await kv.set('cardminder:test:sync-parallel', { count: 0 });
  await Promise.all(
    Array.from({ length: 20 }, () =>
      store.mutateKey('cardminder:test:sync-parallel', (current) => ({
        next: { count: (Number(current && current.count) || 0) + 1 },
        result: null,
      })),
    ),
  );
  eq(
    (await kv.get('cardminder:test:sync-parallel')).count,
    20,
    'H-1: 20 параллельных CAS-инкрементов на один бакет не потеряны',
  );

  kv._reset();
  const syncBaseState = await cardsLib.buildState();
  const syncCardsRaw = await kv.get('cardminder:cards');
  await kv.set('cardminder:cards', [...syncCardsRaw, null, 'bad']);
  const syncBrokenState = await cardsLib.buildState();
  eq(
    syncBrokenState.cards.length,
    syncBaseState.cards.length,
    'M-1: битая карта пропущена',
  );
  ok(
    syncBrokenState.warnings.some((w) => w.code === 'CARDS_CORRUPTED_ENTRIES'),
    'M-1: buildState выставил warning',
  );

  kv._reset();
  await cardsLib.buildState();
  const syncBackup = await cardsLib.buildBackup();
  let invalidHistoryErr = null;
  try {
    await cardsLib.restoreBackup({
      ...syncBackup,
      history: [
        {
          id: 'sync-evil',
          created_at: new Date().toISOString(),
          msk_date: '2026-12-25',
          card_id: 1,
          amount: 100,
          before: { id: 999, type: 'floating_grace', owner: 'me', name: 'Evil', debt: 1 },
        },
      ],
    });
  } catch (err) {
    invalidHistoryErr = err;
  }
  eq(
    errCode(invalidHistoryErr),
    'INVALID_BACKUP',
    'M-3: restoreBackup отклоняет невалидный history',
  );

  kv._reset();
  const h3Add = await store.addTransactionRecord({
    id: 'h3-big-record',
    date: '2026-12-25',
    type: 'expense',
    amount: 10,
    receipt_json: { data: 'x'.repeat(54000) },
  });
  ok(
    h3Add.meta && h3Add.meta.warning && h3Add.meta.warning.code === 'KV_NEAR_LIMIT',
    'H-3: addTransactionRecord возвращает meta.warning при >85% лимита',
  );
  ok(
    h3Add.meta &&
      h3Add.meta.warning.bytes > store.KV_WARN_THRESHOLD_BYTES &&
      h3Add.meta.warning.limit === store.MAX_KV_VALUE_BYTES,
    'H-3: meta.warning содержит байты и лимит KV',
  );

  /* 10. M-2 / L-6: таймауты и потоковый лимит standalone/yandex-sync */
  const yandexSync = await import('../standalone/yandex-sync.js');
  const streamState = { pulled: 0, cancelled: false };
  const streamResponse = {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          async read() {
            if (streamState.pulled >= 3) return { done: true };
            streamState.pulled++;
            return { done: false, value: new Uint8Array(60) };
          },
          async cancel() {
            streamState.cancelled = true;
          },
          releaseLock() {},
        };
      },
    },
    text() {
      throw new Error('полное чтение потока не должно вызываться');
    },
  };
  const streamFetch = async (url) => {
    const u = String(url);
    if (u.includes('/resources/download?')) {
      return response(200, { href: 'https://downloader.disk.yandex.ru/file' });
    }
    if (u.includes('downloader.disk.yandex.ru')) return streamResponse;
    return response(404, { message: 'unexpected' });
  };
  const streamErr = await yandexSync
    .downloadResourceBytes('tok', 'app:/vault.enc', streamFetch, { maxBytes: 100 })
    .then(() => null, (err) => err);
  eq(streamErr && streamErr.code, 'TOO_LARGE', 'L-6: потоковый ответ > maxBytes отклонён');
  ok(streamState.cancelled, 'L-6: чтение потока прервано (cancel) при превышении лимита');
  ok(streamState.pulled <= 2, 'L-6: лишние чанки не читались после превышения лимита');

  const hangFetch = () => new Promise(() => {});
  const timeoutStart = Date.now();
  const downloadTimeoutErr = await yandexSync
    .downloadResourceBytes('tok', 'app:/vault.enc', hangFetch, {
      maxBytes: 100,
      timeoutMs: 25,
    })
    .then(() => null, (err) => err);
  eq(downloadTimeoutErr && downloadTimeoutErr.code, 'TIMEOUT', 'M-2: standalone download timeout → TIMEOUT');
  ok(Date.now() - timeoutStart < 1000, 'M-2: standalone download timeout срабатывает быстро');
  const uploadTimeoutErr = await yandexSync
    .uploadResource('tok', 'app:/vault.enc', 'data', hangFetch, { timeoutMs: 25 })
    .then(() => null, (err) => err);
  eq(uploadTimeoutErr && uploadTimeoutErr.code, 'TIMEOUT', 'M-2: standalone upload timeout → TIMEOUT');

  console.log(`ALL SYNC TESTS PASSED (${checks} assertions)`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(bundlePath, { force: true });
  });
