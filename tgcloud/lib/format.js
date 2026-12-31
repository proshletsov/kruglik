// Форматирование чисел, сумм и HTML для Telegram / Mini App.

export function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatNumber(value) {
  const rounded = round2(value);
  const sign = rounded < 0 ? '−' : '';
  const abs = Math.abs(rounded);
  const isInt = Math.abs(abs - Math.round(abs)) < 0.005;
  const fixed = isInt ? String(Math.round(abs)) : abs.toFixed(2);
  const parts = fixed.split('.');
  const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  return sign + grouped + (parts[1] ? ',' + parts[1] : '');
}

export const SUPPORTED_CURRENCIES = ['RUB', 'USD', 'EUR'];

export function normalizeCurrency(value) {
  const code = String(value == null ? '' : value).trim().toUpperCase();
  return SUPPORTED_CURRENCIES.includes(code) ? code : 'RUB';
}

export function currencySymbol(currency) {
  const code = normalizeCurrency(currency);
  if (code === 'USD') return '$';
  if (code === 'EUR') return '€';
  return '₽';
}

/** Сумма с символом валюты: RUB — «399 ₽», USD — «$10», EUR — «€15». */
export function formatCurrencyAmount(value, currency) {
  const code = normalizeCurrency(currency);
  const num = formatNumber(value);
  if (code === 'USD') return '$' + num;
  if (code === 'EUR') return '€' + num;
  return num + '\u00A0₽';
}

/**
 * Нормализует пользовательскую запись числа к виду с точкой-разделителем.
 * Принимает точку, запятую и пробелы (включая NBSP) как разделители разрядов:
 * «770 958,38», «770958.38», «1,234.56», «1.234,56». Некорректные записи
 * вроде «12,34,56» отклоняются (null), пустая строка → ''.
 */
function normalizeDecimalString(value) {
  let s = String(value == null ? '' : value)
    .trim()
    .replace(/[\s\u00A0\u202F\u2009]/g, '')
    .replace(/₽/g, '');
  if (!s) return '';
  let sign = '';
  if (s[0] === '+' || s[0] === '-') {
    sign = s[0] === '-' ? '-' : '';
    s = s.slice(1);
  }
  if (!s) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    const decimalSep = lastComma > lastDot ? ',' : '.';
    const thousandSep = decimalSep === ',' ? '.' : ',';
    const parts = s.split(decimalSep);
    if (parts.length !== 2) return null;
    const intPart = parts[0];
    const fracPart = parts[1];
    if (!intPart || !fracPart || !/^\d+$/.test(fracPart)) return null;
    if (intPart.includes(thousandSep)) {
      const groupRe =
        thousandSep === ','
          ? /^\d{1,3}(?:,\d{3})+$/
          : /^\d{1,3}(?:\.\d{3})+$/;
      if (!groupRe.test(intPart)) return null;
    } else if (!/^\d+$/.test(intPart)) {
      return null;
    }
    s = intPart.split(thousandSep).join('') + '.' + fracPart;
    return sign + s;
  }
  if (lastComma >= 0) {
    const count = (s.match(/,/g) || []).length;
    if (count > 1) {
      if (!/^\d{1,3}(?:,\d{3})+$/.test(s)) return null;
      return sign + s.replace(/,/g, '');
    }
    const parts = s.split(',');
    if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
      return null;
    }
    return sign + parts[0] + '.' + parts[1];
  }
  if (lastDot >= 0) {
    const count = (s.match(/\./g) || []).length;
    if (count > 1) {
      if (!/^\d{1,3}(?:\.\d{3})+$/.test(s)) return null;
      return sign + s.replace(/\./g, '');
    }
    const parts = s.split('.');
    if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
      return null;
    }
    return sign + parts[0] + '.' + parts[1];
  }
  if (!/^\d+$/.test(s)) return null;
  return sign + s;
}

/** Парсинг десятичного числа из пользовательского ввода (NaN для невалидных). */
export function parseDecimal(value) {
  const s = normalizeDecimalString(value);
  if (!s) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Парсер числового поля: возвращает число или null для пустой/невалидной строки.
 * Не превращает «» / « » в 0 и не возвращает NaN.
 */
export function parseNumberField(value) {
  const s = normalizeDecimalString(value);
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export const parseNumberInput = parseNumberField;

/**
 * Форматирование значения числового поля: разряды разделяются NBSP,
 * дробная часть сохраняется (с запятой), без лишних «,00».
 * Пустая строка → '', невалидная строка возвращается как есть (без NaN).
 */
export function formatNumberInput(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const normalized = normalizeDecimalString(raw);
  if (normalized === null) return raw;
  if (normalized === '') return '';
  const neg = normalized[0] === '-';
  const unsigned = neg ? normalized.slice(1) : normalized;
  const parts = unsigned.split('.');
  const intPart = (parts[0] || '0').replace(/^0+(?=\d)/, '');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  const frac = parts.length > 1 ? parts[1] : '';
  return (
    (neg ? '-' : '') +
    grouped +
    (frac !== '' ? ',' + frac : '')
  );
}

/**
 * Формат суффикса номера карты: «..0775», «*3754», «••3013», «0775» → «*XXXX».
 * Пустое значение / null → '' (без одиночной «*»).
 */
export function formatCardSuffix(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  const whole =
    /^(?:\.{2,}|…+|•{2,}|·{2,}|\*{1,})\s*(\d{4})$/.exec(s) ||
    /^(\d{4})$/.exec(s);
  if (whole) return '*' + whole[1];
  const tail = /(?:\.{2,}|…+|•{2,}|·{2,}|\*{1,})\s*(\d{4})$/.exec(s);
  return tail ? '*' + tail[1] : '';
}

/**
 * Единый формат названия/суффикса карты: «… ..0775» / «… *0775» → «… *0775»;
 * одиночный суффикс («0775», «••3013») → «*0775», «*3013».
 */
export function formatCardName(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  if (/^(?:\.{2,}|…+|•{2,}|·{2,}|\*{1,}|\d{4})$/.test(s)) {
    return formatCardSuffix(s) || s;
  }
  const m = /^([\s\S]*?)\s*(?:\.{2,}|…+|•{2,}|·{2,}|\*{1,})\s*(\d{4})\s*$/.exec(s);
  if (!m) return s;
  const base = m[1].trim();
  return (base ? base + ' ' : '') + '*' + m[2];
}

/** Итоги по валютам: { RUB: 1490, USD: 30 } → «1 490 ₽ + $30». */
export function formatCurrencyTotals(groups) {
  const map = groups && typeof groups === 'object' ? groups : {};
  const parts = [];
  for (const currency of SUPPORTED_CURRENCIES) {
    const amount = Number(map[currency]);
    if (Number.isFinite(amount) && Math.abs(amount) >= 0.005) {
      parts.push(formatCurrencyAmount(amount, currency));
    }
  }
  return parts.length ? parts.join(' + ') : formatCurrencyAmount(0, 'RUB');
}

export function formatMoney(value) {
  return formatCurrencyAmount(value, 'RUB');
}

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Очищает пользовательский текст: убирает NUL и управляющие символы (кроме \n и \t),
 * заменяет одиночные суррогаты на U+FFFD и ограничивает длину (UTF-16).
 * Валидные суррогатные пары (эмодзи) сохраняются; обрезка не рвёт пару.
 */
export function sanitizeText(value, maxLength) {
  const str = String(value == null ? '' : value);
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str.charAt(i) + str.charAt(i + 1);
        i++;
      } else {
        out += '\uFFFD';
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD';
    } else if (
      (code >= 0x01 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      out += ' ';
    } else {
      out += str.charAt(i);
    }
  }
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 0;
  let sliced = limit ? out.slice(0, limit) : out;
  if (sliced.length && /[\uD800-\uDBFF]$/.test(sliced)) sliced = sliced.slice(0, -1);
  return sliced;
}

export function utf8Encode(text) {
  const str = String(text ?? '');
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

/** Декодирует UTF-8 байты в строку без глобального TextDecoder. */
export function utf8Decode(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let out = '';
  let i = 0;
  while (i < data.length) {
    const b0 = data[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      continue;
    }
    let code = 0xfffd;
    let needed = 0;
    let min = 0;
    if ((b0 & 0xe0) === 0xc0) {
      code = b0 & 0x1f;
      needed = 1;
      min = 0x80;
    } else if ((b0 & 0xf0) === 0xe0) {
      code = b0 & 0x0f;
      needed = 2;
      min = 0x800;
    } else if ((b0 & 0xf8) === 0xf0) {
      code = b0 & 0x07;
      needed = 3;
      min = 0x10000;
    } else {
      out += '\ufffd';
      continue;
    }
    let valid = true;
    for (let j = 0; j < needed; j++) {
      if (i >= data.length) {
        valid = false;
        break;
      }
      const next = data[i++];
      if ((next & 0xc0) !== 0x80) {
        valid = false;
        i--;
        break;
      }
      code = (code << 6) | (next & 0x3f);
    }
    if (
      !valid ||
      code < min ||
      code > 0x10ffff ||
      (code >= 0xd800 && code <= 0xdfff)
    ) {
      out += '\ufffd';
      continue;
    }
    if (code <= 0xffff) {
      out += String.fromCharCode(code);
    } else {
      const c = code - 0x10000;
      out += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 0x3ff));
    }
  }
  return out;
}
