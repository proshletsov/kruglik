// Курсы валют ЦБ РФ для подписок и прогнозов.
// Основной источник — официальный XML ЦБ РФ, резервный — ежедневный JSON-зеркало
// (нужно в браузере/WebView, где у cbr.ru нет CORS). Последний успешный ответ
// кэшируется в KV, а клиент дополнительно хранит копию в localStorage.

import { kv, fetch as sdkFetch } from 'sdk';
import { fetchWithTimeout, readResponseTextLimited } from './http.js';

export const CBR_CACHE_KEY = 'cardminder:cbr_rates_v1';
export const CBR_XML_URL = 'https://www.cbr.ru/scripts/XML_daily.asp';
export const CBR_MIRROR_URL = 'https://www.cbr-xml-daily.ru/daily_json.js';
export const CBR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const CBR_MAX_RESPONSE_BYTES = 64 * 1024;
export const CBR_FETCH_TIMEOUT_MS = 8000;

function parseCbrNumber(value) {
  const normalized = String(value == null ? '' : value)
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!normalized) return NaN;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : NaN;
}

function roundRate(value) {
  return Math.round(value * 10000) / 10000;
}

function normalizeIsoDate(value) {
  const raw = String(value == null ? '' : value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const ru = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw);
  if (ru) return `${ru[3]}-${ru[2]}-${ru[1]}`;
  const iso = /^(\d{4}-\d{2}-\d{2})T/.exec(raw);
  return iso ? iso[1] : '';
}

/** Разбирает официальный XML ЦБ РФ (`XML_daily.asp`). Возвращает { date, rates }. */
export function parseCbrXmlRates(xmlText) {
  const raw = String(xmlText == null ? '' : xmlText);
  if (!raw || !/<ValCurs\b/i.test(raw)) return null;
  const dateMatch = /<ValCurs\b[^>]*\bDate="([^"]+)"/i.exec(raw);
  const date = normalizeIsoDate(dateMatch ? dateMatch[1] : '');
  const rates = {};
  const re = /<Valute\b[^>]*>([\s\S]*?)<\/Valute>/gi;
  let match;
  while ((match = re.exec(raw))) {
    const block = match[1];
    const codeMatch = /<CharCode>\s*([^<\s]+)\s*<\/CharCode>/i.exec(block);
    const valueMatch = /<Value>\s*([^<\s]+)\s*<\/Value>/i.exec(block);
    const nominalMatch = /<Nominal>\s*([^<\s]+)\s*<\/Nominal>/i.exec(block);
    if (!codeMatch || !valueMatch) continue;
    const code = String(codeMatch[1]).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) continue;
    const value = parseCbrNumber(valueMatch[1]);
    const nominal = parseCbrNumber(nominalMatch ? nominalMatch[1] : '1');
    if (!Number.isFinite(value) || !Number.isFinite(nominal) || nominal <= 0) continue;
    rates[code] = roundRate(value / nominal);
  }
  if (!Object.keys(rates).length) return null;
  return { date, rates };
}

/** Разбирает JSON-зеркало ЦБ РФ (`cbr-xml-daily.ru/daily_json.js`). */
export function parseCbrMirrorRates(jsonText) {
  let parsed = null;
  try {
    parsed = JSON.parse(String(jsonText == null ? '' : jsonText));
  } catch (err) {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !parsed.Valute ||
    typeof parsed.Valute !== 'object'
  ) {
    return null;
  }
  const rates = {};
  for (const key of Object.keys(parsed.Valute)) {
    const item = parsed.Valute[key];
    if (!item || typeof item !== 'object') continue;
    const code = String(item.CharCode || key)
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) continue;
    const value = Number(item.Value);
    const nominal = Number(item.Nominal) || 1;
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(nominal) || nominal <= 0) {
      continue;
    }
    rates[code] = roundRate(value / nominal);
  }
  if (!Object.keys(rates).length) return null;
  return { date: normalizeIsoDate(parsed.Date), rates };
}

function normalizeCachedRates(raw) {
  if (!raw || typeof raw !== 'object' || !raw.rates || typeof raw.rates !== 'object') {
    return null;
  }
  const rates = {};
  for (const key of Object.keys(raw.rates)) {
    const code = String(key).trim().toUpperCase();
    const value = Number(raw.rates[key]);
    if (/^[A-Z]{3}$/.test(code) && Number.isFinite(value) && value > 0) {
      rates[code] = roundRate(value);
    }
  }
  if (!Object.keys(rates).length) return null;
  return {
    rates,
    date: normalizeIsoDate(raw.date),
    source: String(raw.source || 'cbr'),
    fetched_at: String(raw.fetched_at || ''),
  };
}

async function fetchParsedSource(fetchFn, url, parser, timeoutMs) {
  const res = await fetchWithTimeout(
    fetchFn,
    url,
    { method: 'GET', redirect: 'follow' },
    { timeoutMs },
  );
  if (!res || !res.ok) {
    const err = new Error('HTTP_' + ((res && res.status) || 'ERROR'));
    err.code = 'CBR_HTTP';
    throw err;
  }
  const read = await readResponseTextLimited(res, CBR_MAX_RESPONSE_BYTES);
  if (read.tooLarge || !read.text) {
    const err = new Error('CBR_BAD_RESPONSE');
    err.code = 'CBR_BAD_RESPONSE';
    throw err;
  }
  const parsed = parser(read.text);
  if (!parsed) {
    const err = new Error('CBR_PARSE_ERROR');
    err.code = 'CBR_PARSE_ERROR';
    throw err;
  }
  return parsed;
}

/**
 * Возвращает актуальные курсы ЦБ РФ с кэшированием в KV.
 * При сетевой ошибке отдаёт последний успешный кэш (stale: true);
 * если кэша нет — { ok: false, rates: {} }.
 */
export async function fetchCbrRates(options = {}) {
  const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : sdkFetch;
  const store = options.kvStore || kv;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const timeoutMs =
    Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
      ? Number(options.timeoutMs)
      : CBR_FETCH_TIMEOUT_MS;
  const ttlMs =
    Number.isFinite(Number(options.ttlMs)) && Number(options.ttlMs) >= 0
      ? Number(options.ttlMs)
      : CBR_CACHE_TTL_MS;

  let cached = null;
  try {
    cached = normalizeCachedRates(await store.get(CBR_CACHE_KEY));
  } catch (err) {
    cached = null;
  }

  if (cached && options.skipCache !== true) {
    const fetchedMs = Date.parse(cached.fetched_at);
    if (Number.isFinite(fetchedMs) && nowMs >= fetchedMs && nowMs - fetchedMs < ttlMs) {
      return {
        ok: true,
        rates: cached.rates,
        date: cached.date,
        source: cached.source,
        fetched_at: cached.fetched_at,
        cached: true,
        stale: false,
      };
    }
  }

  const sources = [
    { url: CBR_XML_URL, parser: parseCbrXmlRates, source: 'cbr' },
    { url: CBR_MIRROR_URL, parser: parseCbrMirrorRates, source: 'cbr-mirror' },
  ];
  let lastError = '';
  for (const src of sources) {
    try {
      const parsed = await fetchParsedSource(fetchFn, src.url, src.parser, timeoutMs);
      const payload = {
        rates: parsed.rates,
        date: parsed.date || '',
        source: src.source,
        fetched_at: new Date(nowMs).toISOString(),
      };
      try {
        await store.set(CBR_CACHE_KEY, payload);
      } catch (err) {
        // Кэш в KV не критичен: клиент также хранит курс в localStorage.
      }
      return {
        ok: true,
        rates: payload.rates,
        date: payload.date,
        source: payload.source,
        fetched_at: payload.fetched_at,
        cached: false,
        stale: false,
      };
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }
  }

  if (cached) {
    return {
      ok: true,
      rates: cached.rates,
      date: cached.date,
      source: cached.source,
      fetched_at: cached.fetched_at,
      cached: true,
      stale: true,
    };
  }
  return {
    ok: false,
    rates: {},
    date: '',
    source: '',
    fetched_at: '',
    cached: false,
    stale: false,
    error: lastError || 'CBR_UNAVAILABLE',
  };
}
