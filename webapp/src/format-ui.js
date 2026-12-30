// UI-форматирование: неразрывные пробелы, nowrap-обёртки и экранирование чисел.
// Чистые функции без состояния и DOM — зависят только от ./format.js.

import {
  esc,
  fmtMoney,
  formatCurrencyAmount,
  formatCurrencyTotals,
} from './format.js';

export const NBSP = '\u00A0';
export const NUMERIC_UNITS_RE =
  /\d{2}\.\d{2}\.\d{4}|(?:≈\s*)?(?:\d{1,3}(?:\s\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)(?:\s*(?:₽|\$|€)(?:\/(?:мес|год|день|дн\.|шт\.?))?|\s*(?:%|дн\.|шт\.?))?|(?:≈\s*)?(?:₽|\$|€)\d+(?:[.,]\d+)?(?:\/(?:мес|год|день|дн\.|шт\.?))?/g;

export function nbspText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u202F\u2009]/g, ' ')
    .replace(/ /g, NBSP);
}

export function nowrapHtml(value) {
  return '<span class="nowrap">' + nbspText(value) + '</span>';
}

export function moneyHtml(value) {
  return nowrapHtml(fmtMoney(value));
}

export function currencyHtml(value, currency) {
  return nowrapHtml(formatCurrencyAmount(value, currency));
}

export function percentText(value) {
  const raw = String(value == null ? '' : value).trim().replace(',', '.');
  const n = Number(raw);
  if (!raw || !Number.isFinite(n)) {
    return String(value == null ? '' : value).replace('.', ',') + '%';
  }
  const rounded = Math.round(n * 100) / 100;
  return String(rounded).replace('.', ',') + '%';
}

export function percentHtml(value) {
  return nowrapHtml(percentText(value));
}

export function moneyText(value) {
  return nbspText(fmtMoney(value));
}

export function dateHtml(value) {
  return value ? nowrapHtml(value) : '';
}

/** Экранирует текст и оборачивает суммы, проценты, единицы и даты в .nowrap. */
export function wrapNumericUnits(value) {
  const safe = esc(String(value == null ? '' : value));
  return safe.replace(NUMERIC_UNITS_RE, function (match) {
    if (!/[₽$€%]|дн\.|шт\.|≈|\d{2}\.\d{2}\.\d{4}/.test(match)) return match;
    return '<span class="nowrap">' + match.replace(/\s/g, NBSP) + '</span>';
  });
}

export function currencyTotalsHtml(groups) {
  return formatCurrencyTotals(groups)
    .split(' + ')
    .map(function (part) {
      return nowrapHtml(part);
    })
    .join(' + ');
}
