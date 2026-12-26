// Серверная автовыгрузка JSON-бэкапа Круглик на Яндекс Диск.
// Файл: app:/backups/cardminder-tg-sync.json (виден в Приложения/CardMinder/backups/).
// Токен берётся из настроек владельца (KV), передаётся только в заголовке
// Authorization: OAuth <token> к cloud-api.yandex.net, не логируется и не
// возвращается клиенту. Ссылка на загрузку (href) проверяется по allowlist
// HTTPS-хостов Яндекса (включая региональные шарды uploader*.dst.yandex.net).
// Параллельные выгрузки (ручная кнопка + cron) сериализуются KV-блокировкой.

import { fetch as sdkFetch, EndpointError } from 'sdk';
import { buildBackup } from './cards.js';
import { getSettings, mutateSettings, withKvLock } from './store.js';

export const YANDEX_API_BASE = 'https://cloud-api.yandex.net/v1/disk';
export const YANDEX_TG_SYNC_BACKUP_DIR = 'app:/backups';
export const YANDEX_TG_SYNC_BACKUP_PATH = YANDEX_TG_SYNC_BACKUP_DIR + '/cardminder-tg-sync.json';
export const MAX_YANDEX_BACKUP_TOKEN_LENGTH = 512;
export const MAX_YANDEX_ERROR_LENGTH = 300;
export const MAX_YANDEX_HREF_LENGTH = 2048;
export const YANDEX_BACKUP_MODES = ['telegram', 'yandex_disk'];

function bad(description, code) {
  return new EndpointError(description, { code });
}

export function normalizeYandexBackupMode(value) {
  return value === 'yandex_disk' ? 'yandex_disk' : 'telegram';
}

// Независимый флаг автовыгрузки на Яндекс Диск. Для старых настроек без
// yandex_auto_upload используется legacy-поле yandex_backup_mode.
export function isYandexAutoUploadEnabled(settings) {
  const source = settings && typeof settings === 'object' ? settings : {};
  if (
    Object.prototype.hasOwnProperty.call(source, 'yandex_auto_upload') &&
    source.yandex_auto_upload !== undefined &&
    source.yandex_auto_upload !== null
  ) {
    const value = source.yandex_auto_upload;
    if (value === true || value === 1) return true;
    if (typeof value === 'string' && /^(?:true|1|on|yes)$/i.test(value.trim())) return true;
    return false;
  }
  return normalizeYandexBackupMode(source.yandex_backup_mode) === 'yandex_disk';
}

function stripControlChars(value) {
  const str = String(value == null ? '' : value);
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      out += ' ';
    } else {
      out += str.charAt(i);
    }
  }
  return out;
}

function sanitizeTextFragment(value, maxLength) {
  return stripControlChars(value)
    .replace(/\s+/g, ' ')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Безопасный текст ошибки для yandex_backup_last_sync.error и ответа API:
 * вырезает токен (включая URL-encoded), управляющие символы, HTML-скобки и
 * ограничивает длину, чтобы ответ Яндекса не раздул KV и не утёк наружу.
 */
export function safeErrorText(err, token) {
  let raw = '';
  if (typeof err === 'string') {
    raw = err;
  } else if (err && typeof err === 'object' && (err.description || err.message)) {
    raw = String(err.description || err.message);
  }
  let text = stripControlChars(raw);
  const secret = String(token == null ? '' : token).trim();
  if (secret) {
    const variants = [secret];
    try {
      const encoded = encodeURIComponent(secret);
      if (encoded && encoded !== secret) variants.push(encoded);
    } catch (err) {
      /* некорректный токен уже отклонён validateToken */
    }
    for (const variant of variants) {
      if (variant) text = text.split(variant).join('***');
    }
  }
  text = sanitizeTextFragment(text, MAX_YANDEX_ERROR_LENGTH);
  return text || 'Ошибка выгрузки на Яндекс Диск';
}

// Разрешённые хосты ссылок загрузки/скачивания Яндекс Диска:
// любые поддомены yandex.net / yandex.ru по строгой границе доменной точки
// (включая динамические шарды uploader*.disk.yandex.net, *.dst.yandex.net и т.п.).
const YANDEX_ALLOWED_HOST_SUFFIXES = ['.yandex.net', '.yandex.ru'];
const YANDEX_HOST_LABEL_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function isIpAddressHost(host) {
  return (
    host.startsWith('[') ||
    host.includes(':') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
  );
}

function isAllowedYandexHost(host) {
  if (!host || host.length > 253 || host.endsWith('.') || isIpAddressHost(host)) return false;
  if (!YANDEX_HOST_LABEL_RE.test(host)) return false;
  return YANDEX_ALLOWED_HOST_SUFFIXES.some(
    (suffix) => host.length > suffix.length && host.endsWith(suffix),
  );
}

function invalidHrefError(host) {
  const safeHost = sanitizeTextFragment(String(host || '').toLowerCase(), 120);
  return bad(
    'Яндекс Диск вернул некорректную ссылку' +
      (safeHost ? ' (хост: ' + safeHost + ')' : ''),
    'INVALID_URL',
  );
}

/** Тот же проверенный набор HTTPS-хостов Яндекса, что в standalone/yandex-sync.js. */
export function assertYandexHttpsUrl(href) {
  const raw = typeof href === 'string' ? href.trim() : '';
  if (!raw || raw.length > MAX_YANDEX_HREF_LENGTH) {
    throw bad('Яндекс Диск вернул некорректную ссылку', 'INVALID_URL');
  }
  let url;
  try {
    url = new URL(raw);
  } catch (err) {
    throw bad('Яндекс Диск вернул некорректную ссылку', 'INVALID_URL');
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') {
    throw invalidHrefError(host);
  }
  if (url.username || url.password) {
    throw invalidHrefError(host);
  }
  // new URL обычно нормализует :443 для https, но платформенный URL может
  // сохранить порт явно — разрешаем пустой порт и 443, остальные запрещаем.
  if (url.port && url.port !== '443') {
    throw invalidHrefError(host);
  }
  if (!isAllowedYandexHost(host)) {
    throw invalidHrefError(host);
  }
  return url.href;
}

function validateToken(token) {
  const trimmed = String(token == null ? '' : token).trim();
  if (!trimmed) throw bad('Не указан OAuth-токен Яндекс Диска', 'NO_TOKEN');
  if (trimmed.length > MAX_YANDEX_BACKUP_TOKEN_LENGTH) {
    throw bad('Токен Яндекс Диска слишком длинный', 'INVALID_TOKEN');
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw bad('Токен Яндекс Диска содержит недопустимые символы', 'INVALID_TOKEN');
  }
  return trimmed;
}

async function yandexRequest(fetchFn, url, options) {
  let res;
  try {
    res = await fetchFn(url, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      ...(options || {}),
    });
  } catch (err) {
    throw bad('Нет связи с Яндекс Диском', 'NETWORK');
  }
  if (res && res.ok) return res;
  const status = Number(res && res.status) || 0;
  let detail = '';
  try {
    const text = res && typeof res.text === 'function' ? await res.text() : '';
    if (text) {
      try {
        const parsed = JSON.parse(text);
        detail = String(
          (parsed && (parsed.description || parsed.message || parsed.error)) || '',
        );
      } catch (err) {
        detail = String(text).slice(0, 200);
      }
    }
  } catch (err) {
    detail = '';
  }
  detail = sanitizeTextFragment(detail, 200);
  if (status === 401) {
    throw bad('Яндекс Диск: недействительный OAuth-токен (401)', 'YANDEX_AUTH');
  }
  if (status === 403) {
    throw bad(
      'Яндекс Диск: нет прав на запись (403). Проверьте право cloud_api:disk.app_folder у приложения',
      'YANDEX_FORBIDDEN',
    );
  }
  if (status === 409) {
    throw bad(
      'Яндекс Диск: конфликт ресурса (409)' + (detail ? ': ' + detail : ''),
      'YANDEX_CONFLICT',
    );
  }
  if (status === 429) {
    throw bad('Яндекс Диск: слишком много запросов', 'YANDEX_RATE_LIMIT');
  }
  if (status === 507) {
    throw bad('Яндекс Диск: недостаточно места (507). Освободите место на диске', 'YANDEX_NO_SPACE');
  }
  throw bad(
    'Не удалось сохранить бэкап на Яндекс Диск' +
      (detail ? ': ' + detail : status ? ' (' + status + ')' : ''),
    'YANDEX_API_ERROR',
  );
}

async function ensureYandexFolder(fetchFn, token, path) {
  const url = YANDEX_API_BASE + '/resources?path=' + encodeURIComponent(path);
  try {
    await yandexRequest(fetchFn, url, {
      method: 'PUT',
      headers: { Authorization: 'OAuth ' + token, Accept: 'application/json' },
    });
  } catch (err) {
    const code = err && err.parameters && err.parameters.code;
    if (code === 'YANDEX_CONFLICT') return;
    throw err;
  }
}

/** Загружает готовый JSON-бэкап в app:/backups/cardminder-tg-sync.json (overwrite=true). */
export async function uploadBackupToYandex(token, jsonText, fetchFn) {
  const trimmed = validateToken(token);
  const content = String(jsonText == null ? '' : jsonText);
  if (!content) throw bad('Пустой JSON-бэкап', 'EMPTY_BACKUP');
  const f = fetchFn || sdkFetch;
  if (typeof f !== 'function') throw bad('fetch недоступен', 'NO_FETCH');
  await ensureYandexFolder(f, trimmed, YANDEX_TG_SYNC_BACKUP_DIR);
  const uploadMetaUrl =
    YANDEX_API_BASE +
    '/resources/upload?path=' +
    encodeURIComponent(YANDEX_TG_SYNC_BACKUP_PATH) +
    '&overwrite=true';
  const metaRes = await yandexRequest(f, uploadMetaUrl, {
    method: 'GET',
    headers: { Authorization: 'OAuth ' + trimmed, Accept: 'application/json' },
  });
  let meta = null;
  try {
    meta = JSON.parse((await metaRes.text()) || '{}');
  } catch (err) {
    meta = null;
  }
  if (!meta || typeof meta.href !== 'string' || !meta.href) {
    throw bad('Яндекс Диск не вернул ссылку на загрузку', 'YANDEX_API_BAD_RESPONSE');
  }
  const href = assertYandexHttpsUrl(meta.href);
  const method = String(meta.method || 'PUT').toUpperCase() === 'POST' ? 'POST' : 'PUT';
  await yandexRequest(f, href, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: content,
  });
  return { ok: true, path: YANDEX_TG_SYNC_BACKUP_PATH };
}

async function writeLastSync(status) {
  try {
    await mutateSettings((current) => ({
      next: { ...current, yandex_backup_last_sync: status },
      result: null,
    }));
  } catch (err) {
    console.warn(
      'yandex-backup: не удалось сохранить статус последней выгрузки',
      err && err.message ? err.message : String(err),
    );
  }
}

/**
 * Ручная/фоновая выгрузка актуального JSON-бэкапа на Яндекс Диск.
 * Требует включённый режим yandex_disk и сохранённый токен.
 * Параллельный вызов получает YANDEX_SYNC_IN_PROGRESS и не перезаписывает статус.
 */
export async function syncBackupToYandex(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const settings = await getSettings();
  if (!isYandexAutoUploadEnabled(settings)) {
    throw bad(
      'Автовыгрузка на Яндекс Диск выключена — включите переключатель «Автовыгрузка на Яндекс Диск»',
      'MODE_DISABLED',
    );
  }
  const token = typeof settings.yandex_backup_token === 'string'
    ? settings.yandex_backup_token.trim()
    : '';
  const checkedToken = validateToken(token);
  return withKvLock(
    'yandex-backup-sync',
    async () => {
      const backup = await buildBackup();
      const json = JSON.stringify(backup, null, 2);
      const at = new Date().toISOString();
      try {
        const uploaded = await uploadBackupToYandex(checkedToken, json, opts.fetch);
        const summary = {
          at,
          ok: true,
          path: uploaded.path,
          cards: backup.cards.length,
          subscriptions: backup.subscriptions.length,
          accounts: backup.accounts.length,
          transactions: backup.transactions.length,
        };
        await writeLastSync(summary);
        return { ok: true, synced: true, ...summary };
      } catch (err) {
        const message = safeErrorText(err, checkedToken);
        await writeLastSync({
          at,
          ok: false,
          path: YANDEX_TG_SYNC_BACKUP_PATH,
          error: message,
        });
        if (err instanceof EndpointError) {
          throw bad(
            message,
            err.parameters && err.parameters.code
              ? err.parameters.code
              : 'YANDEX_BACKUP_ERROR',
          );
        }
        throw bad(message, 'YANDEX_BACKUP_ERROR');
      }
    },
    { ttl: 180, busyCode: 'YANDEX_SYNC_IN_PROGRESS' },
  );
}

/**
 * Для cron-задач (runDaily/autoBackup): выгружает бэкап, если включён Вариант Б
 * и задан токен; иначе тихо пропускает. Ошибки не выбрасывает — пишет статус.
 */
export async function maybeSyncBackupToYandex(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let settings;
  try {
    settings = await getSettings();
  } catch (err) {
    return { ok: false, skipped: true, reason: 'SETTINGS_ERROR' };
  }
  const token = typeof settings.yandex_backup_token === 'string'
    ? settings.yandex_backup_token.trim()
    : '';
  if (!isYandexAutoUploadEnabled(settings)) {
    return { ok: true, skipped: true, reason: 'YANDEX_AUTO_UPLOAD_DISABLED' };
  }
  if (!token) {
    return { ok: true, skipped: true, reason: 'NO_TOKEN' };
  }
  try {
    const res = await syncBackupToYandex({ fetch: opts.fetch });
    return { ...res, skipped: false };
  } catch (err) {
    const code =
      err && err.parameters && err.parameters.code
        ? err.parameters.code
        : err && err.code
          ? err.code
          : 'YANDEX_BACKUP_ERROR';
    if (code === 'YANDEX_SYNC_IN_PROGRESS') {
      return { ok: true, skipped: true, reason: 'IN_PROGRESS' };
    }
    return {
      ok: false,
      skipped: false,
      code,
      error: safeErrorText(err, token),
    };
  }
}
