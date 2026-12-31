// Единая логика накопительного счёта (НС):
// - выбор источника баланса (основной НС / ручная сумма / расчёт по долгу);
// - единая функция расчёта дохода с явной подписью периода;
// - dirty-состояние полей ставки и ручной суммы.

import { round2, parseDecimal } from './format.js';
import { mskDateString, monthLength, dayOfMonth } from './dates.js';

export const DAYS_PER_YEAR = 365;
export const AVERAGE_MONTH_DAYS = DAYS_PER_YEAR / 12;
export const SAVINGS_DIRTY_HINT =
  'Есть несохранённые изменения до нажатия «Сохранить ставку»';

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeManualAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = parseDecimal(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return round2(n);
}

function findPrimarySavingsAccount(data) {
  const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
  const byFlag =
    accounts.find(function (a) {
      return a && a.type === 'savings' && a.is_primary_savings;
    }) || null;
  if (byFlag) return byFlag;
  const id = data && data.primary_savings_account_id;
  if (id == null) return null;
  return (
    accounts.find(function (a) {
      return a && a.type === 'savings' && Number(a.id) === Number(id);
    }) || null
  );
}

function savedManualAmount(data) {
  const settings = data && data.settings && typeof data.settings === 'object' ? data.settings : null;
  const savings = data && data.savings && typeof data.savings === 'object' ? data.savings : null;
  if (settings && hasOwn(settings, 'savings_override')) {
    const fromSettings = normalizeManualAmount(settings.savings_override);
    if (fromSettings !== null) return fromSettings;
  }
  if (savings && hasOwn(savings, 'savings_override')) {
    return normalizeManualAmount(savings.savings_override);
  }
  return null;
}

/**
 * Возвращает сумму баланса НС, тип источника и текст статуса.
 * Состояния:
 * 1) primary_account — выбран основной НС в «Счетах»;
 * 2) manual — основной НС не выбран, задана валидная ручная сумма;
 * 3) fallback — ничего не задано, берётся сумма долга.
 */
export function resolveSavingsBalance(data, options) {
  const d = data && typeof data === 'object' ? data : {};
  const opts = options && typeof options === 'object' ? options : {};
  const primary = findPrimarySavingsAccount(d);
  const totalDebt = round2(
    Number(
      d.totals && d.totals.total != null
        ? d.totals.total
        : d.total_debt != null
          ? d.total_debt
          : 0,
    ) || 0,
  );
  const manual = opts.overrideProvided
    ? normalizeManualAmount(opts.overrideAmount)
    : savedManualAmount(d);
  if (primary) {
    const amount = round2(Number(primary.balance) || 0);
    const status =
      'Источник: основной НС' +
      (primary.name ? ' («' + String(primary.name) + '»)' : '');
    return {
      amount: amount,
      source: 'primary_account',
      type: 'primary_account',
      status: status,
      text: status,
      label: status,
      shortLabel: 'основной НС',
      hasExplicit: true,
      primary: primary,
      manualAmount: manual,
    };
  }
  if (manual !== null) {
    const status = 'Источник: ручная сумма НС';
    return {
      amount: manual,
      source: 'manual',
      type: 'manual',
      status: status,
      text: status,
      label: status,
      shortLabel: 'ручная сумма',
      hasExplicit: true,
      primary: null,
      manualAmount: manual,
    };
  }
  const status = 'Баланс НС не указан — расчёт по сумме долга';
  return {
    amount: totalDebt,
    source: 'fallback',
    type: 'fallback',
    status: status,
    text: status,
    label: status,
    shortLabel: 'не указан',
    hasExplicit: false,
    primary: null,
    manualAmount: null,
  };
}

/** Есть ли несохранённые изменения в полях ставки/ручной суммы НС. */
export function isSavingsSettingsDirty(data, draft) {
  const d = data && typeof data === 'object' ? data : {};
  const values = draft && typeof draft === 'object' ? draft : {};
  const s = d.savings && typeof d.savings === 'object' ? d.savings : {};
  const settings = d.settings && typeof d.settings === 'object' ? d.settings : {};
  const savedRateRaw = s.rate != null ? s.rate : settings.rate;
  const savedRate = Number(savedRateRaw);
  const draftRate = parseDecimal(values.rate);
  if (!Number.isFinite(draftRate)) {
    if (String(values.rate == null ? '' : values.rate).trim() !== '') return true;
    if (Number.isFinite(savedRate) && savedRate !== 0) return true;
  } else if (
    !Number.isFinite(savedRate) ||
    Math.abs(Math.round(draftRate * 10000) - Math.round(savedRate * 10000)) > 0
  ) {
    return true;
  }
  const primary = findPrimarySavingsAccount(d);
  if (primary) return false;
  const savedManual = savedManualAmount(d);
  const rawOverride = String(values.override == null ? '' : values.override).trim();
  let draftManual = null;
  if (rawOverride !== '') {
    draftManual = normalizeManualAmount(rawOverride);
    if (draftManual === null) return true;
  }
  if (savedManual === null && draftManual === null) return false;
  if (savedManual === null || draftManual === null) return true;
  return Math.abs(savedManual - draftManual) > 0.004;
}

/** Текст подсказки о несохранённых изменениях формы НС ('' — изменений нет). */
export function getSavingsDirtyHint(data, draft) {
  return isSavingsSettingsDirty(data, draft) ? SAVINGS_DIRTY_HINT : '';
}

/** Подпись периода: «за 31 дн.» или «в среднем за мес.». */
export function savingsPeriodLabel(days, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.average) return 'в среднем за мес.';
  const d = Math.max(0, Math.round(Number(days) || 0));
  return d > 0 ? 'за ' + d + ' дн.' : 'за мес.';
}

/**
 * Единая функция дохода НС.
 * Возвращает значение дохода за период и явную подпись периода.
 */
export function calculateSavingsIncome(amount, rate, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const principal = round2(Math.max(0, Number(amount) || 0));
  const rawRate = Number(String(rate == null ? '' : rate).replace(',', '.'));
  const safeRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 0;
  const average = Boolean(opts.average);
  const daysRaw = Number(opts.days);
  const days = average
    ? AVERAGE_MONTH_DAYS
    : Number.isFinite(daysRaw) && daysRaw > 0
      ? daysRaw
      : 30;
  const daily = round2((principal * (safeRate / 100)) / DAYS_PER_YEAR);
  const value = round2(principal * (safeRate / 100) * (days / DAYS_PER_YEAR));
  const periodLabel =
    opts.periodLabel || savingsPeriodLabel(days, { average: average });
  return {
    amount: principal,
    rate: safeRate,
    days: days,
    daily: daily,
    value: value,
    periodLabel: periodLabel,
  };
}

/**
 * Календарный и среднемесячный расчёт НС для настроек/сводки.
 * Оба значения считаются одной формулой через calculateSavingsIncome.
 */
export function calculateSavingsProjection(amount, rate, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const today =
    typeof opts.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.today)
      ? opts.today
      : mskDateString();
  const dimRaw = Number(opts.daysInMonth);
  const domRaw = Number(opts.dayOfMonth);
  const dim =
    Number.isFinite(dimRaw) && dimRaw > 0 ? Math.round(dimRaw) : monthLength(today) || 30;
  const dom =
    Number.isFinite(domRaw) && domRaw > 0 ? Math.round(domRaw) : dayOfMonth(today) || 1;
  const monthly = calculateSavingsIncome(amount, rate, { days: dim });
  const average = calculateSavingsIncome(amount, rate, { average: true });
  const accumulated = round2(
    (monthly.amount * (monthly.rate / 100) * dom) / DAYS_PER_YEAR,
  );
  return {
    amount: monthly.amount,
    rate: monthly.rate,
    days_in_month: dim,
    day_of_month: dom,
    daily: monthly.daily,
    monthly: monthly.value,
    monthly_period_label: monthly.periodLabel,
    average_monthly: average.value,
    average_monthly_period_label: average.periodLabel,
    accumulated: accumulated,
  };
}
