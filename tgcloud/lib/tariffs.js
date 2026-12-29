// Справочник тарифов кредитных карт Круглик: ставки, комиссии за снятие/перевод
// и бесплатный месячный лимит. Чистые функции без sdk/state — используются
// сервером (cards.js/ledger.js), локальным бэкендом и UI.

import { round2 } from './format.js';

export const LEGACY_DEFAULT_INTEREST_RATE = 29.9;

export const CARD_TARIFFS = {
  alfa: {
    key: 'alfa',
    label: 'Альфа-Банк',
    purchaseRate: 58.99,
    cashRate: 69.99,
    feePercent: 5.9,
    feeFixed: 590,
    freeLimit: 0,
  },
  sber: {
    key: 'sber',
    label: 'Сбербанк',
    purchaseRate: 49.8,
    cashRate: 49.8,
    feePercent: 5.9,
    feeFixed: 590,
    freeLimit: 50000,
  },
  vtb: {
    key: 'vtb',
    label: 'ВТБ',
    purchaseRate: 49.9,
    cashRate: 59.9,
    feePercent: 5.9,
    feeFixed: 590,
    freeLimit: 50000,
  },
  tbank: {
    key: 'tbank',
    label: 'Т-Банк',
    purchaseRate: 49.9,
    cashRate: 59.9,
    feePercent: 4.9,
    feeFixed: 490,
    freeLimit: 50000,
  },
  other: {
    key: 'other',
    label: 'Другие банки',
    purchaseRate: 49.9,
    cashRate: 59.9,
    feePercent: 5.9,
    feeFixed: 590,
    freeLimit: 0,
  },
};

export const DEFAULT_INTEREST_RATE = CARD_TARIFFS.other.purchaseRate;
export const DEFAULT_CASH_INTEREST_RATE = CARD_TARIFFS.other.cashRate;
export const DEFAULT_CASH_FEE_PERCENT = CARD_TARIFFS.other.feePercent;
export const DEFAULT_CASH_FEE_FIXED = CARD_TARIFFS.other.feeFixed;

function normalizeSearch(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ключ банка по названию карты (автоопределение тарифа). */
export function detectBankKey(name) {
  const text = normalizeSearch(name);
  if (!text) return 'other';
  if (text.includes('альфа') || text.includes('alfa')) return 'alfa';
  if (text.includes('сбер') || text.includes('sber')) return 'sber';
  if (text.includes('втб') || text.includes('vtb')) return 'vtb';
  if (
    text.includes('т-банк') ||
    text.includes('тбанк') ||
    text.includes('тинькоф') ||
    text.includes('tbank') ||
    text.includes('tinkoff')
  ) {
    return 'tbank';
  }
  return 'other';
}

/** Базовый тариф банка по названию карты. */
export function getCardTariff(name) {
  const key = detectBankKey(name);
  return CARD_TARIFFS[key] || CARD_TARIFFS.other;
}

function parseNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const raw = value.replace(/\s+/g, '').replace(',', '.').trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return null;
}

function normalizeRate(value, fallback) {
  const n = parseNumber(value);
  if (n === null || n < 0 || n > 365) return fallback;
  return Math.round(n * 10000) / 10000;
}

function normalizePercent(value, fallback) {
  const n = parseNumber(value);
  if (n === null || n < 0 || n > 100) return fallback;
  return Math.round(n * 10000) / 10000;
}

function normalizeMoney(value, fallback) {
  const n = parseNumber(value);
  if (n === null || n < 0 || n > 1e9) return fallback;
  return round2(n);
}

export function isLegacyDefaultInterestRate(value) {
  const n = parseNumber(value);
  if (n === null) return true;
  if (n >= 29.3 && n <= 29.95) return true;
  return Math.abs(n - LEGACY_DEFAULT_INTEREST_RATE) < 0.0001;
}

/** Итоговый тариф карты: явные значения карты или ставки её банка по умолчанию. */
export function resolveCardTariff(card) {
  const c = card && typeof card === 'object' ? card : {};
  const base = getCardTariff(c.name);
  const rawPurchase = parseNumber(c.interest_rate_purchase);
  const legacyMigrates = c.interest_rate_purchase_custom !== true;
  const purchaseRate =
    rawPurchase === null ||
    rawPurchase < 0 ||
    rawPurchase > 365 ||
    (legacyMigrates && isLegacyDefaultInterestRate(rawPurchase))
      ? base.purchaseRate
      : Math.round(rawPurchase * 10000) / 10000;
  const cashRate = normalizeRate(c.interest_rate_cash, base.cashRate);
  const feePercent = normalizePercent(c.cash_fee_percent, base.feePercent);
  const feeFixed = normalizeMoney(c.cash_fee_fixed, base.feeFixed);
  return {
    bankKey: base.key,
    bankLabel: base.label,
    purchaseRate,
    cashRate,
    cashFeePercent: feePercent,
    cashFeeFixed: feeFixed,
    defaultFreeLimit: base.freeLimit,
  };
}

/**
 * Разовая комиссия за снятие наличных/перевод с кредитной карты.
 * commission = сумма сверх бесплатного лимита * % / 100 + фикс.
 * Если операция укладывается в бесплатный лимит — комиссия 0.
 */
export function calculateCashCommission(card, amount, operationType, options) {
  const c = card && typeof card === 'object' ? card : {};
  const tariff = resolveCardTariff(c);
  const amt = round2(Math.max(0, Number(amount) || 0));
  const opRaw = String(operationType || 'purchase').trim().toLowerCase();
  if (opRaw === 'purchase' || amt <= 0.005) {
    return {
      commission: 0,
      over_limit: 0,
      total_amount: amt,
      free_remaining: 0,
      tariff,
    };
  }
  const opts = options && typeof options === 'object' ? options : {};
  let freeRemaining = 0;
  if (opts.freeRemaining !== undefined && opts.freeRemaining !== null) {
    const n = Number(opts.freeRemaining);
    freeRemaining = Number.isFinite(n) && n > 0 ? round2(n) : 0;
  } else if (
    c.cash_allowance_enabled === true ||
    Number(c.cash_allowance_limit) > 0 ||
    Number(c.cash_allowance && c.cash_allowance.monthly_limit) > 0
  ) {
    const n = Number(c.cash_allowance_remaining);
    freeRemaining = Number.isFinite(n) && n > 0 ? round2(n) : 0;
  }
  const overLimit = round2(Math.max(0, amt - freeRemaining));
  const commission =
    overLimit > 0.005
      ? round2((overLimit * tariff.cashFeePercent) / 100 + tariff.cashFeeFixed)
      : 0;
  return {
    commission,
    over_limit: overLimit,
    total_amount: round2(amt + commission),
    free_remaining: freeRemaining,
    tariff,
  };
}
