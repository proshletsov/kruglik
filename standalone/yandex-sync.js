// REST-клиент Яндекс Диска для синхронизации сейфа Круглик.
// Приложение работает в папке приложения: app:/vault.enc и app:/backups/.
// Токен передаётся только в заголовке Authorization: OAuth <token> и не логируется.

export const YANDEX_API_BASE = 'https://cloud-api.yandex.net/v1/disk';
export const SYNC_VAULT_PATH = 'app:/vault.enc';
export const SYNC_BACKUPS_DIR = 'app:/backups';
export const SYNC_RECEIPTS_DIR = 'app:/receipts';
export const SYNC_BACKUP_KEEP = 12;

export class SyncError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'SyncError';
    this.code = code || 'SYNC_ERROR';
    this.status = status || 0;
  }
}

function getFetch(fetchFn) {
  const fn = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!fn) throw new SyncError('fetch недоступен', 'NO_FETCH');
  return fn;
}

function authHeaders(token, extra) {
  return {
    Authorization: 'OAuth ' + String(token || '').trim(),
    ...(extra || {}),
  };
}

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

function sanitizeHostForError(host) {
  const value = String(host || '').toLowerCase();
  let out = '';
  for (let i = 0; i < value.length && out.length < 120; i++) {
    const code = value.charCodeAt(i);
    const ch = value.charAt(i);
    if (code <= 0x1f || code === 0x7f || ch === '<' || ch === '>' || ch === ' ') continue;
    out += ch;
  }
  return out.trim();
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
  const safeHost = sanitizeHostForError(host);
  const safeReason = sanitizeHostForError(reason);
  let message = 'Яндекс Диск вернул некорректную ссылку';
  if (safeHost) message += ' (хост: ' + safeHost + ')';
  if (safeReason) message += ': ' + safeReason;
  return new SyncError(message, 'INVALID_URL');
}

function assertYandexHttpsUrl(href) {
  const raw = String(href == null ? '' : href).trim();
  if (!raw) throw invalidHrefError('', 'пустая ссылка');
  if (raw.length > 2048) {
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

function sleep(ms) {
  return new Promise(function (resolve) {
    if (typeof setTimeout === 'function') setTimeout(resolve, ms);
    else resolve();
  });
}

async function fetchWithRetry(fetchFn, url, options) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchFn(url, options);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await sleep(300 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new SyncError('Нет связи с Яндекс Диском', 'NETWORK');
}

async function request(fetchFn, url, options, token) {
  let res;
  try {
    res = await fetchWithRetry(fetchFn, url, { referrerPolicy: 'no-referrer', ...(options || {}) });
  } catch (err) {
    throw new SyncError('Нет связи с Яндекс Диском', 'NETWORK');
  }
  const status = Number(res.status) || 0;
  const text = await res.text().catch(() => '');
  if (res.ok) return { status, text, headers: res.headers };
  let detail = '';
  try {
    const parsed = text ? JSON.parse(text) : null;
    detail = parsed && (parsed.description || parsed.message || parsed.error) ? parsed.description || parsed.message || parsed.error : '';
  } catch (err) {
    detail = text.slice(0, 200);
  }
  if (status === 401) {
    throw new SyncError('Яндекс Диск: недействительный OAuth-токен (401)', 'AUTH', status);
  }
  if (status === 403) {
    throw new SyncError(
      'Яндекс Диск: нет прав доступа (403). Проверьте право cloud_api:disk.app_folder',
      'AUTH',
      status,
    );
  }
  if (status === 404) {
    const err = new SyncError(detail || 'Ресурс не найден', 'NOT_FOUND', status);
    err.notFound = true;
    throw err;
  }
  if (status === 409) {
    throw new SyncError(detail || 'Конфликт на Яндекс Диске', 'CONFLICT', status);
  }
  if (status === 429) {
    throw new SyncError('Яндекс Диск: слишком много запросов', 'RATE_LIMIT', status);
  }
  if (status === 507) {
    throw new SyncError('Яндекс Диск: недостаточно места (507). Освободите место на диске', 'NO_SPACE', status);
  }
  if (status >= 500) {
    throw new SyncError('Яндекс Диск временно недоступен (' + status + ')', 'SERVER', status);
  }
  throw new SyncError(detail || 'Ошибка Яндекс Диска (' + status + ')', 'API', status);
}

export async function checkYandexToken(token, fetchFn) {
  const f = getFetch(fetchFn);
  const trimmed = String(token || '').trim();
  if (!trimmed) throw new SyncError('Не указан токен Яндекс Диска', 'NO_TOKEN');
  const r = await request(
    f,
    YANDEX_API_BASE + '?fields=user',
    { method: 'GET', headers: authHeaders(trimmed) },
    trimmed,
  );
  return r.text ? JSON.parse(r.text) : {};
}

export async function getResourceMeta(token, path, fetchFn) {
  const f = getFetch(fetchFn);
  const fields = 'name,path,type,md5,size,revision,modified,created';
  const url =
    YANDEX_API_BASE +
    '/resources?path=' +
    encodeURIComponent(path) +
    '&fields=' +
    encodeURIComponent(fields);
  try {
    const r = await request(f, url, { method: 'GET', headers: authHeaders(token) }, token);
    return r.text ? JSON.parse(r.text) : null;
  } catch (err) {
    if (err && err.notFound) return null;
    throw err;
  }
}

async function downloadResourceInternal(token, path, fetchFn, binary, options) {
  const f = getFetch(fetchFn);
  const url = YANDEX_API_BASE + '/resources/download?path=' + encodeURIComponent(path);
  const r = await request(f, url, { method: 'GET', headers: authHeaders(token) }, token);
  const info = r.text ? JSON.parse(r.text) : {};
  if (!info || !info.href) {
    throw new SyncError(
      'Яндекс Диск не вернул ссылку на скачивание (статус ' + r.status + ')',
      'API',
    );
  }
  const href = assertYandexHttpsUrl(info.href);
  const maxBytes = Number(options && options.maxBytes) > 0 ? Number(options.maxBytes) : 0;
  let res;
  try {
    res = await fetchWithRetry(f, href, {
      method: 'GET',
      headers: authHeaders(token),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    throw new SyncError('Нет связи с Яндекс Диском при скачивании', 'NETWORK');
  }
  if (!res.ok) throw new SyncError('Не удалось скачать файл с Яндекс Диска (' + res.status + ')', 'API', res.status);
  if (binary) {
    const lengthHeader = Number(
      res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : 0,
    );
    if (maxBytes > 0 && Number.isFinite(lengthHeader) && lengthHeader > maxBytes) {
      throw new SyncError('Файл с Яндекс Диска слишком большой', 'TOO_LARGE');
    }
    const buf = typeof res.arrayBuffer === 'function' ? await res.arrayBuffer() : null;
    if (!buf) throw new SyncError('Не удалось прочитать бинарный файл с Яндекс Диска', 'API');
    if (maxBytes > 0 && Number(buf.byteLength) > maxBytes) {
      throw new SyncError('Файл с Яндекс Диска слишком большой', 'TOO_LARGE');
    }
    return new Uint8Array(buf);
  }
  return await res.text();
}

export async function downloadResource(token, path, fetchFn) {
  return downloadResourceInternal(token, path, fetchFn, false, null);
}

export async function downloadResourceBytes(token, path, fetchFn, options) {
  return downloadResourceInternal(token, path, fetchFn, true, options || null);
}

export async function uploadResource(token, path, content, fetchFn) {
  const f = getFetch(fetchFn);
  const url =
    YANDEX_API_BASE +
    '/resources/upload?path=' +
    encodeURIComponent(path) +
    '&overwrite=true';
  const r = await request(f, url, { method: 'GET', headers: authHeaders(token) }, token);
  const info = r.text ? JSON.parse(r.text) : {};
  if (!info || !info.href) {
    throw new SyncError(
      'Яндекс Диск не вернул ссылку на загрузку (статус ' + r.status + ')',
      'API',
    );
  }
  const href = assertYandexHttpsUrl(info.href);
  let res;
  try {
    res = await fetchWithRetry(f, href, {
      method: info.method === 'POST' ? 'POST' : 'PUT',
      body: content,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    throw new SyncError('Нет связи с Яндекс Диском при загрузке', 'NETWORK');
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new SyncError('Яндекс Диск отклонил загрузку: нет доступа', 'AUTH', res.status);
    }
    throw new SyncError('Не удалось загрузить файл на Яндекс Диск (' + res.status + ')', 'API', res.status);
  }
  return { status: res.status };
}

export async function ensureFolder(token, path, fetchFn) {
  const f = getFetch(fetchFn);
  const existing = await getResourceMeta(token, path, f);
  if (existing && existing.type === 'dir') return existing;
  const url = YANDEX_API_BASE + '/resources?path=' + encodeURIComponent(path);
  try {
    const r = await request(f, url, { method: 'PUT', headers: authHeaders(token) }, token);
    return r.text ? JSON.parse(r.text) : {};
  } catch (err) {
    if (err && (err.code === 'CONFLICT' || err.status === 409)) return {};
    throw err;
  }
}

/** Создаёт вложенные папки по пути вида app:/a/b/c (родительские — по очереди). */
export async function ensureFolderPath(token, path, fetchFn) {
  const parts = String(path || '')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  if (parts.some((p) => p === '.' || p === '..' || /[\r\n\0]/.test(p))) {
    throw new SyncError('Некорректный путь папки', 'INVALID_PATH');
  }
  let current = parts[0];
  let last = null;
  for (let i = 1; i < parts.length; i++) {
    current += '/' + parts[i];
    last = await ensureFolder(token, current, fetchFn);
  }
  return last;
}

export async function copyResource(token, fromPath, toPath, fetchFn) {
  const f = getFetch(fetchFn);
  const url =
    YANDEX_API_BASE +
    '/resources/copy?from=' +
    encodeURIComponent(fromPath) +
    '&path=' +
    encodeURIComponent(toPath) +
    '&overwrite=false';
  try {
    const r = await request(f, url, { method: 'POST', headers: authHeaders(token) }, token);
    return r.text ? JSON.parse(r.text) : {};
  } catch (err) {
    if (err && err.notFound) return null;
    throw err;
  }
}

export async function listFolder(token, path, fetchFn) {
  const f = getFetch(fetchFn);
  const fields = '_embedded.items.name,_embedded.items.path,_embedded.items.created,_embedded.items.md5,_embedded.items.size';
  const url =
    YANDEX_API_BASE +
    '/resources?path=' +
    encodeURIComponent(path) +
    '&limit=100&sort=' +
    encodeURIComponent('-created') +
    '&fields=' +
    encodeURIComponent(fields);
  try {
    const r = await request(f, url, { method: 'GET', headers: authHeaders(token) }, token);
    const parsed = r.text ? JSON.parse(r.text) : {};
    return parsed && parsed._embedded && Array.isArray(parsed._embedded.items)
      ? parsed._embedded.items
      : [];
  } catch (err) {
    if (err && err.notFound) return [];
    throw err;
  }
}

export async function deleteResource(token, path, fetchFn) {
  const f = getFetch(fetchFn);
  const url = YANDEX_API_BASE + '/resources?path=' + encodeURIComponent(path) + '&permanently=true';
  try {
    await request(f, url, { method: 'DELETE', headers: authHeaders(token) }, token);
    return true;
  } catch (err) {
    if (err && err.notFound) return false;
    throw err;
  }
}

/** Создаёт копию текущего vault.enc в app:/backups/ и чистит старые (оставляет keep). */
export async function backupRemoteVault(token, fetchFn, options = {}) {
  const f = getFetch(fetchFn);
  const keep = Number.isInteger(Number(options.keep)) && Number(options.keep) > 0 ? Number(options.keep) : SYNC_BACKUP_KEEP;
  const meta = await getResourceMeta(token, SYNC_VAULT_PATH, f);
  if (!meta) return null;
  await ensureFolder(token, SYNC_BACKUPS_DIR, f);
  const stamp =
    new Date().toISOString().replace(/[-:.]/g, '') +
    '-' +
    Math.random().toString(36).slice(2, 6);
  const shortMd5 = String(meta.md5 || 'nohash').slice(0, 8);
  const backupPath = `${SYNC_BACKUPS_DIR}/vault-${stamp}-${shortMd5}.enc`;
  const copied = await copyResource(token, SYNC_VAULT_PATH, backupPath, f);
  if (!copied) throw new SyncError('Не удалось создать резервную копию перед перезаписью', 'BACKUP_FAILED');
  let items = [];
  try {
    items = await listFolder(token, SYNC_BACKUPS_DIR, f);
  } catch (err) {
    items = [];
  }
  const vaultBackups = items
    .filter((it) => it && typeof it.name === 'string' && /^vault-.*\.enc$/.test(it.name))
    .sort((a, b) => String(a.created || a.name || '').localeCompare(String(b.created || b.name || '')));
  while (vaultBackups.length > keep) {
    const oldest = vaultBackups.shift();
    try {
      await deleteResource(token, oldest.path || `${SYNC_BACKUPS_DIR}/${oldest.name}`, f);
    } catch (err) {
      /* ротация не должна ломать синхронизацию */
    }
  }
  return backupPath;
}

export async function listRemoteBackups(token, fetchFn) {
  const f = getFetch(fetchFn);
  const items = await listFolder(token, SYNC_BACKUPS_DIR, f);
  return items
    .filter((it) => it && typeof it.name === 'string' && /^vault-.*\.enc$/.test(it.name))
    .sort((a, b) => String(b.created || b.name || '').localeCompare(String(a.created || a.name || '')));
}

export async function restoreRemoteBackup(token, backupPath, fetchFn) {
  const f = getFetch(fetchFn);
  return downloadResource(token, backupPath, f);
}
