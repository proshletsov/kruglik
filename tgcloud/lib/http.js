// Безопасные сетевые примитивы для рантайма tgcloud и Node-тестов:
// - таймаут через AbortController + Promise.race (с проверкой доступности API);
// - проверка Content-Length и потокового чтения ответа с обрывом при превышении лимита.
// Не использует глобальные URL/URLSearchParams/TextDecoder/Buffer.

import { utf8Encode, utf8Decode } from './format.js';

export const DEFAULT_FETCH_TIMEOUT_MS = 12000;
export const MAX_JSON_RESPONSE_BYTES = 256 * 1024;
export const MAX_ERROR_RESPONSE_BYTES = 16 * 1024;

export function createFetchTimeoutError(message) {
  const err = new Error(message || 'Превышено время ожидания ответа сети');
  err.name = 'TimeoutError';
  err.code = 'FETCH_TIMEOUT';
  return err;
}

/**
 * Выполняет fetch с таймаутом. Если доступен AbortController — прерывает запрос;
 * если нет (ограниченный рантайм) — использует Promise.race с setTimeout.
 * Возвращает обычный Response-подобный объект fetchFn.
 */
export async function fetchWithTimeout(fetchFn, url, options, config) {
  if (typeof fetchFn !== 'function') {
    const err = new Error('fetch недоступен');
    err.code = 'NO_FETCH';
    throw err;
  }
  const opts = { ...(options || {}) };
  const cfg = config && typeof config === 'object' ? config : {};
  const rawTimeout = Number(cfg.timeoutMs);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.min(Math.max(1, Math.round(rawTimeout)), 120000)
      : DEFAULT_FETCH_TIMEOUT_MS;
  const canAbort = typeof AbortController === 'function';
  const canTimer = typeof setTimeout === 'function';
  let controller = null;
  if (canAbort) {
    try {
      controller = new AbortController();
      opts.signal = controller.signal;
    } catch (err) {
      controller = null;
    }
  }
  const request = Promise.resolve().then(() => fetchFn(url, opts));
  if (!canTimer) {
    // В изоляте без таймеров остаётся только сам запрос (и AbortSignal для внешнего abort).
    return request;
  }
  let timedOut = false;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      if (controller) {
        try {
          controller.abort();
        } catch (err) {
          /* abort мог быть недоступен */
        }
      }
      reject(createFetchTimeoutError());
    }, timeoutMs);
  });
  try {
    return await Promise.race([request, timeout]);
  } catch (err) {
    if (timedOut) throw createFetchTimeoutError();
    throw err;
  } finally {
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
  }
}

function headerValue(res, name) {
  try {
    if (!res || !res.headers) return null;
    if (typeof res.headers.get === 'function') {
      const value = res.headers.get(name);
      return value == null ? null : value;
    }
    const target = String(name).toLowerCase();
    for (const key of Object.keys(res.headers)) {
      if (String(key).toLowerCase() === target) return res.headers[key];
    }
  } catch (err) {
    /* заголовки могут отсутствовать */
  }
  return null;
}

function parseContentLength(res) {
  const raw = headerValue(res, 'content-length');
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

async function cancelBody(res) {
  try {
    const body = res && res.body;
    if (body && typeof body.cancel === 'function') {
      await body.cancel();
    }
  } catch (err) {
    /* отмена потока — best effort */
  }
}

function chunkToBytes(chunk) {
  if (chunk == null) return null;
  if (chunk instanceof Uint8Array) return chunk;
  if (typeof chunk === 'string') return utf8Encode(chunk);
  if (typeof ArrayBuffer !== 'undefined' && chunk instanceof ArrayBuffer) {
    return new Uint8Array(chunk);
  }
  if (
    typeof ArrayBuffer !== 'undefined' &&
    ArrayBuffer.isView &&
    ArrayBuffer.isView(chunk)
  ) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset || 0, chunk.byteLength);
  }
  return null;
}

function concatChunks(chunks, total) {
  if (!chunks.length) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Читает тело ответа в байты, не превышая maxBytes.
 * Content-Length проверяется до чтения; поток (ReadableStream reader или
 * async iterable) обрывается сразу при превышении лимита.
 */
export async function readResponseBytesLimited(res, maxBytes) {
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
    ? Math.floor(Number(maxBytes))
    : 0;
  if (!res) return { tooLarge: false, bytes: new Uint8Array(0) };

  const contentLength = parseContentLength(res);
  if (limit > 0 && contentLength !== null && contentLength > limit) {
    await cancelBody(res);
    return { tooLarge: true, bytes: new Uint8Array(0) };
  }

  const body = res.body;
  const canReader =
    body && typeof body.getReader === 'function' && res.bodyUsed !== true;
  if (canReader) {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const step = await reader.read();
        if (!step || step.done) break;
        const bytes = chunkToBytes(step.value);
        if (!bytes || !bytes.length) continue;
        total += bytes.length;
        if (limit > 0 && total > limit) {
          try {
            await reader.cancel();
          } catch (err) {
            /* поток уже закрыт */
          }
          return { tooLarge: true, bytes: new Uint8Array(0) };
        }
        chunks.push(bytes);
      }
    } finally {
      try {
        if (typeof reader.releaseLock === 'function') reader.releaseLock();
      } catch (err) {
        /* ignore */
      }
    }
    return { tooLarge: false, bytes: concatChunks(chunks, total) };
  }

  const canAsyncIterable =
    body &&
    typeof body[Symbol.asyncIterator] === 'function' &&
    res.bodyUsed !== true;
  if (canAsyncIterable) {
    const iterator = body[Symbol.asyncIterator]();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const step = await iterator.next();
        if (!step || step.done) break;
        const bytes = chunkToBytes(step.value);
        if (!bytes || !bytes.length) continue;
        total += bytes.length;
        if (limit > 0 && total > limit) {
          try {
            if (typeof iterator.return === 'function') await iterator.return();
          } catch (err) {
            /* ignore */
          }
          return { tooLarge: true, bytes: new Uint8Array(0) };
        }
        chunks.push(bytes);
      }
    } finally {
      try {
        if (typeof iterator.return === 'function') await iterator.return();
      } catch (err) {
        /* ignore */
      }
    }
    return { tooLarge: false, bytes: concatChunks(chunks, total) };
  }

  if (typeof res.arrayBuffer === 'function') {
    try {
      const raw = await res.arrayBuffer();
      const bytes = new Uint8Array(raw || new ArrayBuffer(0));
      if (limit > 0 && bytes.length > limit) {
        return { tooLarge: true, bytes: new Uint8Array(0) };
      }
      return { tooLarge: false, bytes };
    } catch (err) {
      return { tooLarge: false, bytes: new Uint8Array(0) };
    }
  }

  if (typeof res.text === 'function') {
    try {
      const text = await res.text();
      const bytes = utf8Encode(String(text == null ? '' : text));
      if (limit > 0 && bytes.length > limit) {
        return { tooLarge: true, bytes: new Uint8Array(0) };
      }
      return { tooLarge: false, bytes };
    } catch (err) {
      return { tooLarge: false, bytes: new Uint8Array(0) };
    }
  }

  return { tooLarge: false, bytes: new Uint8Array(0) };
}

/**
 * Читает ответ как текст с байтовым лимитом. Для объектов только с json()
 * (тестовые моки) возвращает { json } после проверки размера сериализации.
 */
export async function readResponseTextLimited(res, maxBytes) {
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
    ? Math.floor(Number(maxBytes))
    : 0;
  if (!res) return { tooLarge: false, text: '' };
  const hasStream = Boolean(
    res.body &&
      (typeof res.body.getReader === 'function' ||
        typeof res.body[Symbol.asyncIterator] === 'function'),
  );
  if (!hasStream && typeof res.text !== 'function' && typeof res.json === 'function') {
    const contentLength = parseContentLength(res);
    if (limit > 0 && contentLength !== null && contentLength > limit) {
      return { tooLarge: true, text: '' };
    }
    try {
      const payload = await res.json();
      const text = JSON.stringify(payload == null ? null : payload);
      if (limit > 0 && utf8Encode(text).length > limit) {
        return { tooLarge: true, text: '' };
      }
      return { tooLarge: false, text, json: payload };
    } catch (err) {
      return { tooLarge: false, text: '' };
    }
  }
  const read = await readResponseBytesLimited(res, limit);
  if (read.tooLarge) return { tooLarge: true, text: '' };
  return { tooLarge: false, text: utf8Decode(read.bytes) };
}
