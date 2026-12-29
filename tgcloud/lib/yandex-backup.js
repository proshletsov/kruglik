// Серверная автовыгрузка JSON-бэкапа Круглик на Яндекс Диск.
// Файл: app:/backups/kruglik-tg-sync.json (виден в Приложения/CardMinder/backups/).
// Токен берётся из настроек владельца (KV), передаётся только в заголовке
// Authorization: OAuth <token> к cloud-api.yandex.net, не логируется и не
// возвращается клиенту. Ссылка на загрузку (href) проверяется по allowlist
// HTTPS-хостов Яндекса (включая региональные шарды uploader*.dst.yandex.net).
// Параллельные выгрузки (ручная кнопка + cron) сериализуются KV-блокировкой.

import { fetch as sdkFetch, EndpointError } from 'sdk';
import { buildBackup, restoreBackup } from './cards.js';
import { backupContentHash, backupSummary, isBackupPayload } from './backup-sync.js';
import { getSettings, mutateSettings, withKvLock } from './store.js';
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  MAX_ERROR_RESPONSE_BYTES,
  MAX_JSON_RESPONSE_BYTES,
  fetchWithTimeout,
  readResponseTextLimited,
} from './http.js';

export const YANDEX_API_BASE = 'https://cloud-api.yandex.net/v1/disk';
export const YANDEX_TG_SYNC_BACKUP_DIR = 'app:/backups';
export const YANDEX_TG_SYNC_BACKUP_PATH = YANDEX_TG_SYNC_BACKUP_DIR + '/kruglik-tg-sync.json';
export const MAX_YANDEX_BACKUP_TOKEN_LENGTH = 512;
export const MAX_YANDEX_ERROR_LENGTH = 300;
export const MAX_YANDEX_HREF_LENGTH = 2048;
export const YANDEX_BACKUP_MODES = ['telegram', 'yandex_disk'];
export const YANDEX_FETCH_TIMEOUT_MS = DEFAULT_FETCH_TIMEOUT_MS;
export const MAX_YANDEX_API_RESPONSE_BYTES = MAX_JSON_RESPONSE_BYTES;
export const MAX_YANDEX_BACKUP_DOWNLOAD_BYTES = 4 * 1024 * 1024;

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

const YANDEX_URL_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)[\s\S]*$/;
function hasUnsafeUrlChars(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /\s/.test(value);
}

function extractHostFromAuthority(authority) {
  let value = String(authority || '');
  const at = value.lastIndexOf('@');
  if (at !== -1) value = value.slice(at + 1);
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return (end !== -1 ? value.slice(0, end + 1) : value).toLowerCase();
  }
  const colon = value.indexOf(':');
  if (colon !== -1) value = value.slice(0, colon);
  return value.toLowerCase();
}

function invalidHrefError(host, reason) {
  const safeHost = sanitizeTextFragment(String(host || '').toLowerCase(), 120);
  const safeReason = sanitizeTextFragment(String(reason || ''), 120);
  let message = 'Яндекс Диск вернул некорректную ссылку';
  if (safeHost) message += ' (хост: ' + safeHost + ')';
  if (safeReason) message += ': ' + safeReason;
  return bad(message, 'INVALID_URL');
}

/**
 * Тот же проверенный набор HTTPS-хостов Яндекса, что в standalone/yandex-sync.js.
 * В рантайме tgcloud нет глобального URL/URLSearchParams, поэтому разбираем
 * ссылку вручную и проверяем authority по строгому allowlist.
 */
export function assertYandexHttpsUrl(href) {
  const raw = typeof href === 'string' ? href.trim() : '';
  if (!raw) throw invalidHrefError('', 'пустая ссылка');
  if (raw.length > MAX_YANDEX_HREF_LENGTH) {
    throw invalidHrefError('', 'ссылка слишком длинная (' + raw.length + ' символов)');
  }
  if (hasUnsafeUrlChars(raw)) {
    throw invalidHrefError('', 'ссылка содержит пробелы или управляющие символы');
  }
  if (raw.includes('\\')) {
    throw invalidHrefError('', 'ссылка содержит обратный слэш');
  }
  const match = YANDEX_URL_RE.exec(raw);
  if (!match) throw invalidHrefError('', 'некорректный формат URL');
  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const authorityHost = extractHostFromAuthority(authority);
  if (scheme !== 'https') {
    throw invalidHrefError(authorityHost, 'протокол не https');
  }
  if (!authority) throw invalidHrefError('', 'пустой хост');
  if (authority.includes('@')) {
    throw invalidHrefError(authorityHost, 'ссылка содержит логин или пароль');
  }
  let host = authority;
  let port = '';
  const colon = authority.indexOf(':');
  if (colon !== -1) {
    if (authority.indexOf(':', colon + 1) !== -1) {
      throw invalidHrefError(authorityHost, 'некорректный хост или порт');
    }
    host = authority.slice(0, colon);
    port = authority.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) {
      throw invalidHrefError(host, 'некорректный порт');
    }
    if (port !== '443') {
      throw invalidHrefError(host, 'недопустимый порт: ' + port);
    }
  }
  host = host.toLowerCase();
  if (!host) throw invalidHrefError('', 'пустой хост');
  if (isIpAddressHost(host)) {
    throw invalidHrefError(host, 'IP-адрес не разрешён');
  }
  if (host.endsWith('.') || !YANDEX_HOST_LABEL_RE.test(host)) {
    throw invalidHrefError(host, 'некорректный hostname');
  }
  if (!isAllowedYandexHost(host)) {
    throw invalidHrefError(host, 'хост не входит в allowlist Яндекса');
  }
  // Возвращаем исходную проверенную ссылку без пересборки.
  return raw;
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

function assertFinalResponseUrl(res, initialUrl) {
  const finalUrl = res && typeof res.url === 'string' ? res.url.trim() : '';
  if (!finalUrl || finalUrl === initialUrl) return;
  try {
    assertYandexHttpsUrl(finalUrl);
  } catch (err) {
    const detail =
      err && err.description
        ? String(err.description)
        : err && err.message
          ? String(err.message)
          : '';
    throw bad(
      'Яндекс Диск перенаправил запрос на недопустимый адрес' +
        (detail ? ': ' + detail : ''),
      'INVALID_URL',
    );
  }
}

async function yandexRequest(fetchFn, url, options, config) {
  let res;
  try {
    res = await fetchWithTimeout(
      fetchFn,
      url,
      {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        ...(options || {}),
      },
      { timeoutMs: config && config.timeoutMs ? config.timeoutMs : YANDEX_FETCH_TIMEOUT_MS },
    );
  } catch (err) {
    if (err && err.code === 'FETCH_TIMEOUT') {
      throw bad('Яндекс Диск не ответил вовремя', 'TIMEOUT');
    }
    throw bad('Нет связи с Яндекс Диском', 'NETWORK');
  }
  assertFinalResponseUrl(res, url);
  if (res && res.ok) return res;
  const status = Number(res && res.status) || 0;
  if (status === 404 && config && config.allowNotFound === true) return res;
  let detail = '';
  try {
    const read = await readResponseTextLimited(res, MAX_ERROR_RESPONSE_BYTES);
    const text = read.tooLarge ? '' : read.text || '';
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

async function ensureYandexFolder(fetchFn, token, path, config) {
  const url = YANDEX_API_BASE + '/resources?path=' + encodeURIComponent(path);
  try {
    await yandexRequest(
      fetchFn,
      url,
      {
        method: 'PUT',
        headers: { Authorization: 'OAuth ' + token, Accept: 'application/json' },
      },
      config,
    );
  } catch (err) {
    const code = err && err.parameters && err.parameters.code;
    if (code === 'YANDEX_CONFLICT') return;
    throw err;
  }
}

/** Загружает готовый JSON-бэкап в app:/backups/kruglik-tg-sync.json (overwrite=true). */
export async function uploadBackupToYandex(token, jsonText, fetchFn, options) {
  const trimmed = validateToken(token);
  const content = String(jsonText == null ? '' : jsonText);
  if (!content) throw bad('Пустой JSON-бэкап', 'EMPTY_BACKUP');
  const f = fetchFn || sdkFetch;
  if (typeof f !== 'function') throw bad('fetch недоступен', 'NO_FETCH');
  const opts = options && typeof options === 'object' ? options : {};
  const config = {
    timeoutMs:
      Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
        ? Number(opts.timeoutMs)
        : YANDEX_FETCH_TIMEOUT_MS,
  };
  await ensureYandexFolder(f, trimmed, YANDEX_TG_SYNC_BACKUP_DIR, config);
  const uploadMetaUrl =
    YANDEX_API_BASE +
    '/resources/upload?path=' +
    encodeURIComponent(YANDEX_TG_SYNC_BACKUP_PATH) +
    '&overwrite=true';
  const metaRes = await yandexRequest(
    f,
    uploadMetaUrl,
    {
      method: 'GET',
      headers: { Authorization: 'OAuth ' + trimmed, Accept: 'application/json' },
    },
    config,
  );
  let metaRead = { tooLarge: false, text: '' };
  try {
    metaRead = await readResponseTextLimited(metaRes, MAX_YANDEX_API_RESPONSE_BYTES);
  } catch (err) {
    metaRead = { tooLarge: false, text: '' };
  }
  const metaStatus = Number(metaRes && metaRes.status) || 0;
  if (metaRead.tooLarge) {
    throw bad(
      'Ответ Яндекс Диска на запрос загрузки слишком большой' +
        (metaStatus ? ' (статус ' + metaStatus + ')' : ''),
      'YANDEX_API_BAD_RESPONSE',
    );
  }
  const metaText = metaRead.text || '';
  let meta = null;
  try {
    meta = JSON.parse(metaText || '{}');
  } catch (err) {
    meta = null;
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw bad(
      'Яндекс Диск вернул некорректный ответ на запрос загрузки' +
        (metaStatus ? ' (статус ' + metaStatus + ')' : '') +
        ': не удалось разобрать JSON',
      'YANDEX_API_BAD_RESPONSE',
    );
  }
  if (typeof meta.href !== 'string' || !meta.href) {
    throw bad(
      'Яндекс Диск не вернул ссылку на загрузку' +
        (metaStatus ? ' (статус ' + metaStatus + ')' : '') +
        ' — проверьте права приложения cloud_api:disk.app_folder',
      'YANDEX_API_BAD_RESPONSE',
    );
  }
  const href = assertYandexHttpsUrl(meta.href);
  const method = String(meta.method || 'PUT').toUpperCase() === 'POST' ? 'POST' : 'PUT';
  await yandexRequest(
    f,
    href,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: content,
      redirect: 'follow',
    },
    config,
  );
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

function yandexBackupFetch(fetchFn, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const f = fetchFn || opts.fetch || sdkFetch;
  if (typeof f !== 'function') throw bad('fetch недоступен', 'NO_FETCH');
  const rawTimeout = Number(opts.timeoutMs);
  return {
    f,
    timeoutMs:
      Number.isFinite(rawTimeout) && rawTimeout > 0
        ? rawTimeout
        : YANDEX_FETCH_TIMEOUT_MS,
  };
}

/** Метаданные JSON-бэкапа Telegram на Яндекс Диске (null, если файла нет). */
export async function getRemoteYandexBackupMeta(token, fetchFn, options) {
  const trimmed = validateToken(token);
  const { f, timeoutMs } = yandexBackupFetch(fetchFn, options);
  const url =
    YANDEX_API_BASE +
    '/resources?path=' +
    encodeURIComponent(YANDEX_TG_SYNC_BACKUP_PATH) +
    '&fields=' +
    encodeURIComponent('name,path,type,md5,size,revision,modified');
  const res = await yandexRequest(
    f,
    url,
    {
      method: 'GET',
      headers: { Authorization: 'OAuth ' + trimmed, Accept: 'application/json' },
    },
    { timeoutMs, allowNotFound: true },
  );
  if (Number(res && res.status) === 404) return null;
  let read;
  try {
    read = await readResponseTextLimited(res, MAX_YANDEX_API_RESPONSE_BYTES);
  } catch (err) {
    throw bad('Не удалось прочитать метаданные бэкапа на Яндекс Диске', 'YANDEX_API_BAD_RESPONSE');
  }
  if (read.tooLarge) {
    throw bad('Ответ Яндекс Диска с метаданными бэкапа слишком большой', 'YANDEX_API_BAD_RESPONSE');
  }
  let meta = null;
  try {
    meta = JSON.parse(read.text || '{}');
  } catch (err) {
    meta = null;
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw bad('Яндекс Диск вернул некорректные метаданные бэкапа', 'YANDEX_API_BAD_RESPONSE');
  }
  if (typeof meta.type === 'string' && meta.type !== 'file') {
    throw bad('Файл синхронизации на Яндекс Диске не является файлом', 'YANDEX_API_BAD_RESPONSE');
  }
  if (typeof meta.md5 !== 'string' || !meta.md5) {
    throw bad('Яндекс Диск не вернул md5 бэкапа', 'YANDEX_API_BAD_RESPONSE');
  }
  return {
    path: typeof meta.path === 'string' ? meta.path : YANDEX_TG_SYNC_BACKUP_PATH,
    md5: meta.md5,
    size: Number.isFinite(Number(meta.size)) ? Number(meta.size) : null,
    revision: meta.revision != null ? meta.revision : null,
    modified: typeof meta.modified === 'string' ? meta.modified : null,
  };
}

/** Скачивает и валидирует JSON-бэкап Telegram с Яндекс Диска. */
export async function downloadRemoteYandexBackup(token, fetchFn, options) {
  const trimmed = validateToken(token);
  const { f, timeoutMs } = yandexBackupFetch(fetchFn, options);
  const meta = await getRemoteYandexBackupMeta(trimmed, f, { timeoutMs });
  if (!meta) return null;
  const infoUrl =
    YANDEX_API_BASE +
    '/resources/download?path=' +
    encodeURIComponent(YANDEX_TG_SYNC_BACKUP_PATH);
  const infoRes = await yandexRequest(
    f,
    infoUrl,
    {
      method: 'GET',
      headers: { Authorization: 'OAuth ' + trimmed, Accept: 'application/json' },
    },
    { timeoutMs },
  );
  let infoRead;
  try {
    infoRead = await readResponseTextLimited(infoRes, MAX_YANDEX_API_RESPONSE_BYTES);
  } catch (err) {
    throw bad('Не удалось получить ссылку на скачивание бэкапа', 'YANDEX_API_BAD_RESPONSE');
  }
  if (infoRead.tooLarge) {
    throw bad('Ответ Яндекс Диска на запрос скачивания слишком большой', 'YANDEX_API_BAD_RESPONSE');
  }
  let info = null;
  try {
    info = JSON.parse(infoRead.text || '{}');
  } catch (err) {
    info = null;
  }
  if (!info || typeof info.href !== 'string' || !info.href) {
    throw bad('Яндекс Диск не вернул ссылку на скачивание бэкапа', 'YANDEX_API_BAD_RESPONSE');
  }
  const href = assertYandexHttpsUrl(info.href);
  const fileRes = await yandexRequest(
    f,
    href,
    { method: 'GET', headers: { Accept: 'application/json' }, redirect: 'follow' },
    { timeoutMs },
  );
  let fileRead;
  try {
    fileRead = await readResponseTextLimited(fileRes, MAX_YANDEX_BACKUP_DOWNLOAD_BYTES);
  } catch (err) {
    throw bad('Не удалось скачать бэкап с Яндекс Диска', 'YANDEX_NETWORK');
  }
  if (fileRead.tooLarge) {
    throw bad('Файл бэкапа на Яндекс Диске слишком большой', 'YANDEX_BACKUP_TOO_LARGE');
  }
  const text = fileRead.text || '';
  let backup = null;
  try {
    backup = JSON.parse(text);
  } catch (err) {
    backup = null;
  }
  if (!isBackupPayload(backup)) {
    throw bad('Файл синхронизации на Яндекс Диске не похож на бэкап Круглика', 'YANDEX_BACKUP_INVALID');
  }
  return {
    meta,
    backup,
    text,
    hash: backupContentHash(backup),
  };
}

async function applyRemoteBackup(remote) {
  try {
    await restoreBackup({ backup: remote.backup });
  } catch (err) {
    const message = safeErrorText(err, '');
    throw bad(
      'Не удалось применить бэкап с Яндекс Диска' + (message ? ': ' + message : ''),
      'YANDEX_BACKUP_INVALID',
    );
  }
}

function backupLatestUpdatedAt(backup, fallback) {
  let bestMs = NaN;
  let bestIso = '';
  const consider = (value) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return;
    if (!Number.isFinite(bestMs) || ms > bestMs) {
      bestMs = ms;
      bestIso = value;
    }
  };
  const scan = (list) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      consider(item.updated_at);
      consider(item.created_at);
    }
  };
  if (backup && typeof backup === 'object') {
    scan(backup.cards);
    scan(backup.accounts);
    scan(backup.transactions);
    scan(backup.subscriptions);
    scan(backup.history);
    scan(backup.savings_history);
  }
  return Number.isFinite(bestMs) ? bestIso : fallback || null;
}

/**
 * Двусторонняя синхронизация облачного профиля Telegram с JSON-бэкапом
 * app:/backups/kruglik-tg-sync.json на Яндекс Диске. Используется ручной
 * кнопкой «Синхронизировать» и фоновыми задачами (с conflictPolicy='skip').
 */
export async function syncBackupWithYandex(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const settings = await getSettings();
  if (!isYandexAutoUploadEnabled(settings)) {
    throw bad(
      'Автовыгрузка на Яндекс Диск выключена — включите переключатель «Автовыгрузка на Яндекс Диск»',
      'MODE_DISABLED',
    );
  }
  const rawToken =
    typeof settings.yandex_backup_token === 'string'
      ? settings.yandex_backup_token.trim()
      : '';
  const token = validateToken(rawToken);
  const conflictChoice =
    opts.conflictChoice === 'upload' || opts.conflictChoice === 'download'
      ? opts.conflictChoice
      : '';
  return withKvLock(
    'yandex-backup-sync',
    async () => {
      const { f, timeoutMs } = yandexBackupFetch(opts.fetch, opts);
      const nowIso = new Date().toISOString();
      const failStatus = async (message, code, extra) => {
        const status = {
          at: nowIso,
          ok: false,
          path: YANDEX_TG_SYNC_BACKUP_PATH,
          error: message,
          ...(code ? { code } : {}),
          ...(extra && typeof extra === 'object' ? extra : {}),
        };
        await writeLastSync(status);
        return status;
      };
      try {
        const backup = await buildBackup();
        const localHash = backupContentHash(backup);
        const localSummary = backupSummary(backup);
        const remoteMeta = await getRemoteYandexBackupMeta(token, f, { timeoutMs });
        const currentSettings = await getSettings();
        const last =
          currentSettings.yandex_backup_last_sync &&
          typeof currentSettings.yandex_backup_last_sync === 'object'
            ? currentSettings.yandex_backup_last_sync
            : null;

        const uploadLocal = async () => {
          const json = JSON.stringify(backup, null, 2);
          await uploadBackupToYandex(token, json, f, { timeoutMs });
          const status = {
            at: nowIso,
            ok: true,
            path: YANDEX_TG_SYNC_BACKUP_PATH,
            action: 'uploaded',
            cards: localSummary.cards,
            subscriptions: localSummary.subscriptions,
            accounts: localSummary.accounts,
            transactions: localSummary.transactions,
            remote_md5: null,
            local_hash: localHash,
            pending_hash: localHash,
          };
          await writeLastSync(status);
          return { ok: true, synced: true, ...status };
        };

        const downloadRemote = async (remote) => {
          const remoteSummary = backupSummary(remote.backup);
          await applyRemoteBackup(remote);
          const status = {
            at: nowIso,
            ok: true,
            path: YANDEX_TG_SYNC_BACKUP_PATH,
            action: 'downloaded',
            cards: remoteSummary.cards,
            subscriptions: remoteSummary.subscriptions,
            accounts: remoteSummary.accounts,
            transactions: remoteSummary.transactions,
            remote_md5: remote.meta.md5,
            local_hash: remote.hash,
            pending_hash: null,
          };
          await writeLastSync(status);
          return { ok: true, synced: true, ...status };
        };

        if (!remoteMeta) {
          return await uploadLocal();
        }

        const remoteChanged = !last || !last.remote_md5 || last.remote_md5 !== remoteMeta.md5;
        const localChanged = !last || !last.local_hash || last.local_hash !== localHash;

        if (!remoteChanged && !localChanged) {
          const status = {
            at: nowIso,
            ok: true,
            path: YANDEX_TG_SYNC_BACKUP_PATH,
            action: 'up_to_date',
            cards: localSummary.cards,
            subscriptions: localSummary.subscriptions,
            accounts: localSummary.accounts,
            transactions: localSummary.transactions,
            remote_md5: remoteMeta.md5,
            local_hash: localHash,
          };
          await writeLastSync(status);
          return { ok: true, synced: true, ...status };
        }

        if (localChanged && !remoteChanged) {
          return await uploadLocal();
        }

        const remote = await downloadRemoteYandexBackup(token, f, { timeoutMs });
        if (!remote) {
          return await uploadLocal();
        }
        if (remote.hash === localHash) {
          const status = {
            at: nowIso,
            ok: true,
            path: YANDEX_TG_SYNC_BACKUP_PATH,
            action: 'up_to_date',
            cards: localSummary.cards,
            subscriptions: localSummary.subscriptions,
            accounts: localSummary.accounts,
            transactions: localSummary.transactions,
            remote_md5: remoteMeta.md5,
            local_hash: localHash,
          };
          await writeLastSync(status);
          return { ok: true, synced: true, ...status };
        }
        if (remoteChanged && !localChanged) {
          return await downloadRemote(remote);
        }
        if (
          remoteChanged &&
          localChanged &&
          last &&
          last.pending_hash &&
          last.pending_hash === remote.hash
        ) {
          // Файл на Диске — это наш предыдущий upload, а локальные данные уже новее.
          return await uploadLocal();
        }

        if (conflictChoice === 'download') {
          return await downloadRemote(remote);
        }
        if (conflictChoice === 'upload') {
          return await uploadLocal();
        }

        const remoteSummary = backupSummary(remote.backup);
        const conflictMessage =
          'Конфликт синхронизации: данные изменились и в Telegram, и в Яндекс-бэкапе';
        if (opts.conflictPolicy === 'skip') {
          const status = await failStatus(conflictMessage, 'SYNC_CONFLICT', {
            cards: localSummary.cards,
          });
          return {
            ok: false,
            synced: false,
            status: 'conflict',
            ...status,
          };
        }
        await writeLastSync({
          at: nowIso,
          ok: false,
          path: YANDEX_TG_SYNC_BACKUP_PATH,
          error: conflictMessage,
          code: 'SYNC_CONFLICT',
          cards: localSummary.cards,
        });
        return {
          ok: true,
          synced: false,
          status: 'conflict',
          at: nowIso,
          path: YANDEX_TG_SYNC_BACKUP_PATH,
          action: 'conflict',
          remote_md5: remoteMeta.md5,
          local_hash: localHash,
          local: {
            cards: localSummary.cards,
            transactions: localSummary.transactions,
            updated_at: backupLatestUpdatedAt(backup, localSummary.exported_at),
            exported_at: localSummary.exported_at,
            last_synced_at: last && last.at ? last.at : null,
          },
          remote: {
            cards: remoteSummary.cards,
            transactions: remoteSummary.transactions,
            exported_at: remoteSummary.exported_at,
            md5: remoteMeta.md5,
            size: remoteMeta.size,
            modified: remoteMeta.modified,
          },
        };
      } catch (err) {
        const message = safeErrorText(err, token);
        await failStatus(message, err && err.parameters && err.parameters.code ? err.parameters.code : 'YANDEX_BACKUP_ERROR');
        if (err instanceof EndpointError) throw err;
        throw bad(message, 'YANDEX_BACKUP_ERROR');
      }
    },
    { ttl: 180, busyCode: 'YANDEX_SYNC_IN_PROGRESS' },
  );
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
        const uploaded = await uploadBackupToYandex(checkedToken, json, opts.fetch, {
          timeoutMs: opts.timeoutMs,
        });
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
    const res = await syncBackupWithYandex({
      fetch: opts.fetch,
      timeoutMs: opts.timeoutMs,
      conflictPolicy: 'skip',
    });
    if (res && res.ok === false && res.code === 'SYNC_CONFLICT') {
      return { ...res, skipped: false };
    }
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
