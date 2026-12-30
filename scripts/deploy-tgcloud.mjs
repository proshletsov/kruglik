// Безопасный деплой Круглика в tgcloud:
// 1) читает production-параметры из локального tgcloud/lib/config.js;
// 2) собирает dist-pwa с REMINDER_ENDPOINT_URL/WEBPUSH_ENDPOINT_URL/VAPID_PUBLIC_KEY;
// 3) проверяет наличие URL/VAPID и CSP в собранном index.html;
// 4) выполняет npx tgcloud push;
// 5) в finally пересобирает чистый dist-pwa без production-окружения.
// Запуск: npm run deploy:tgcloud (для CLI может понадобиться TGCLOUD_TOKEN или выполненный tgcloud login).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-pwa');

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    throw new Error(
      `${cmd} ${args.join(' ')} завершился с кодом ${res.status}` +
        (output ? `\n${output.slice(-1200)}` : ''),
    );
  }
  return res;
}

async function loadConfig() {
  let cfg;
  try {
    cfg = await import('../tgcloud/lib/config.js');
  } catch (err) {
    throw new Error(
      'Не удалось прочитать локальный tgcloud/lib/config.js: ' +
        (err && err.message ? err.message : String(err)),
      { cause: err },
    );
  }
  const base = String(cfg.MINI_APP_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const vapid = String(cfg.VAPID_PUBLIC_KEY || '').trim();
  if (!/^https:\/\//.test(base)) {
    throw new Error('MINI_APP_URL в tgcloud/lib/config.js пуст или не https');
  }
  if (!vapid) throw new Error('VAPID_PUBLIC_KEY в tgcloud/lib/config.js пуст');
  return { base, vapid };
}

function buildPwa(env) {
  run(process.execPath, ['scripts/build-pwa.mjs'], { env });
}

const { base, vapid } = await loadConfig();
const reminderUrl = base + '/api/reminders';
const webpushUrl = base + '/api/webpush';
const origin = new URL(base).origin;
const productionEnv = {
  ...process.env,
  REMINDER_ENDPOINT_URL: reminderUrl,
  WEBPUSH_ENDPOINT_URL: webpushUrl,
  VAPID_PUBLIC_KEY: vapid,
};
const cleanEnv = { ...process.env };
delete cleanEnv.REMINDER_ENDPOINT_URL;
delete cleanEnv.WEBPUSH_ENDPOINT_URL;
delete cleanEnv.VAPID_PUBLIC_KEY;

function verifyProductionBuild() {
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  if (!html.includes('window.CARDMINDER_REMINDER_URL = ' + JSON.stringify(reminderUrl))) {
    throw new Error('В production-сборке нет CARDMINDER_REMINDER_URL');
  }
  if (!html.includes('window.CARDMINDER_WEBPUSH_URL = ' + JSON.stringify(webpushUrl))) {
    throw new Error('В production-сборке нет CARDMINDER_WEBPUSH_URL');
  }
  if (!html.includes('window.CARDMINDER_VAPID_KEY = ' + JSON.stringify(vapid))) {
    throw new Error('В production-сборке нет CARDMINDER_VAPID_KEY');
  }
  if (!new RegExp('connect-src[^;]*' + escapeRegExp(origin)).test(html)) {
    throw new Error('В CSP production-сборки нет origin tgcloud');
  }
  if (
    !/script-src[^;]*'sha256-/.test(html) ||
    /script-src[^;]*'unsafe-inline'/.test(html)
  ) {
    throw new Error('CSP production-сборки должна использовать sha256-хэши скриптов');
  }
}

function verifyCleanBuild() {
  const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  if (html.includes(base) || html.includes(vapid)) {
    throw new Error('Чистая сборка dist-pwa всё ещё содержит production-параметры');
  }
}

let deployError = null;
try {
  console.log('1/3 Сборка dist-pwa с production-окружением tgcloud…');
  buildPwa(productionEnv);
  verifyProductionBuild();
  console.log('2/3 Деплой в tgcloud (npx tgcloud push)…');
  run('npx', ['tgcloud', 'push'], { env: productionEnv });
  console.log('tgcloud push: OK');
} catch (err) {
  deployError = err;
}

try {
  console.log('3/3 Пересборка чистого dist-pwa без production-окружения…');
  buildPwa(cleanEnv);
  verifyCleanBuild();
} catch (cleanErr) {
  if (deployError) {
    console.error('Ошибка деплоя:', deployError.message);
  }
  throw cleanErr;
}

if (deployError) throw deployError;
console.log('Готово: tgcloud обновлён, локальный dist-pwa пересобран без production-параметров.');
