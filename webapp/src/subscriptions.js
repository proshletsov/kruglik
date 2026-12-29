// Чистая логика подписок для UI: расчёт годовой/месячной суммы с конвертацией
// валют по курсу ЦБ РФ, ближайшее списание, сортировка и дефолты напоминаний.

import {
  formatCurrencyAmount,
  formatCurrencyTotals,
  normalizeCurrency,
  round2,
  formatDateRu,
} from './format.js';

export const SUBSCRIPTION_SORT_STORAGE_KEY = 'cardminder_subscriptions_sort';
export const CBR_RATES_STORAGE_KEY = 'cardminder_cbr_rates_v1';
export const SUBSCRIPTION_REMIND_DEFAULT = 2;
export const SUBSCRIPTION_REMIND_YEARLY_DEFAULT = 3;

export function normalizeSubscriptionSort(value) {
  return value === 'amount' ? 'amount' : 'date';
}

export function subscriptionRemindDefault(period) {
  return period === 'yearly' ? SUBSCRIPTION_REMIND_YEARLY_DEFAULT : SUBSCRIPTION_REMIND_DEFAULT;
}

export function subscriptionPriceLabel(sub) {
  const amount = formatCurrencyAmount(sub && sub.amount, sub && sub.currency);
  if (sub && sub.period === 'yearly') return amount + '/год';
  if (sub && sub.period === 'days') {
    return amount + '/' + (Number(sub.period_days) || 30) + ' дн.';
  }
  return amount + '/мес';
}

/** Сумма подписки за 12 месяцев в её валюте. */
export function subscriptionAnnualNative(sub) {
  const s = sub && typeof sub === 'object' ? sub : {};
  const amount = Number(s.amount);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (s.period === 'yearly') return round2(amount);
  if (s.period === 'days') {
    const days = Number(s.period_days);
    if (!Number.isFinite(days) || days <= 0) return 0;
    return round2((amount * 365) / days);
  }
  return round2(amount * 12);
}

/** Конвертирует сумму в ₽ по курсу ЦБ. Без курса возвращает null. */
export function convertAmountToRub(amount, currency, rates) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const code = normalizeCurrency(currency);
  if (code === 'RUB') return round2(num);
  const rate = Number(rates && rates[code]);
  if (Number.isFinite(rate) && rate > 0) return round2(num * rate);
  return null;
}

export function subscriptionAnnualRub(sub, rates) {
  return convertAmountToRub(subscriptionAnnualNative(sub), sub && sub.currency, rates);
}

export function subscriptionMonthlyRub(sub, rates) {
  const annual = subscriptionAnnualRub(sub, rates);
  return annual === null ? null : round2(annual / 12);
}

function subscriptionSortRubValue(sub, rates) {
  const direct = subscriptionMonthlyRub(sub, rates);
  if (direct !== null) return direct;
  const s = sub && typeof sub === 'object' ? sub : {};
  if (normalizeCurrency(s.currency) === 'RUB') return subscriptionMonthlyRub(s, rates);
  const amount = Number(s.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const periodFactor =
    s.period === 'yearly'
      ? 1 / 12
      : s.period === 'days'
        ? Number(s.period_days) > 0
          ? 30 / Number(s.period_days)
          : 0
        : 1;
  const rubAmount = Number(s.rub_amount);
  if (Number.isFinite(rubAmount) && rubAmount > 0) {
    return round2(rubAmount * periodFactor);
  }
  const rate = Number(s.exchange_rate);
  if (Number.isFinite(rate) && rate > 0) {
    return round2(amount * rate * periodFactor);
  }
  return null;
}

/**
 * Сводка для блока «Подписки»:
 * - «В год»: сумма всех активных (не пауза/не триал) подписок за 12 месяцев;
 * - «В среднем в месяц»: годовая сумма / 12;
 * - «Ближайшее списание»: точная дата (ДД.ММ.ГГГГ) и сумма ближайшего платежа.
 * Валюты без курса показываются отдельно: «X ₽ + $Y».
 */
export function computeSubscriptionMetrics(subs, rates) {
  const list = Array.isArray(subs) ? subs.filter(Boolean) : [];
  let rubAnnual = 0;
  const unconvertedAnnual = {};
  for (const sub of list) {
    if (sub.paused || sub.is_trial) continue;
    const annual = subscriptionAnnualNative(sub);
    if (!annual) continue;
    const code = normalizeCurrency(sub.currency);
    const rub = convertAmountToRub(annual, code, rates);
    if (rub === null) {
      unconvertedAnnual[code] = round2((Number(unconvertedAnnual[code]) || 0) + annual);
    } else {
      rubAnnual = round2(rubAnnual + rub);
    }
  }
  const annualGroups = { RUB: rubAnnual };
  const monthlyGroups = { RUB: round2(rubAnnual / 12) };
  for (const code of Object.keys(unconvertedAnnual)) {
    const value = unconvertedAnnual[code];
    annualGroups[code] = round2(value);
    monthlyGroups[code] = round2(value / 12);
  }
  const nearestPool = list
    .filter(function (sub) {
      return !sub.paused && /^\d{4}-\d{2}-\d{2}$/.test(String(sub.next_date || ''));
    })
    .slice()
    .sort(function (a, b) {
      const byDate = String(a.next_date).localeCompare(String(b.next_date));
      if (byDate !== 0) return byDate;
      return Number(a.id) - Number(b.id);
    });
  const nearest = nearestPool[0] || null;
  return {
    annualRub: rubAnnual,
    annualGroups: annualGroups,
    annualText: formatCurrencyTotals(annualGroups),
    monthlyGroups: monthlyGroups,
    monthlyText: formatCurrencyTotals(monthlyGroups),
    nearest: nearest,
    nearestText: nearest
      ? formatDateRu(nearest.next_date) + ' · ' + subscriptionPriceLabel(nearest)
      : '—',
    hasUnconverted: Object.keys(unconvertedAnnual).length > 0,
  };
}

/**
 * Сортировка списка подписок. Подписки на паузе всегда в конце.
 * date — от ближайшего списания к дальнему; amount — от дорогой к дешёвой
 * (месячный эквивалент в ₽).
 */
export function sortSubscriptionsForDisplay(subs, sortMode, rates) {
  const mode = normalizeSubscriptionSort(sortMode);
  const list = Array.isArray(subs) ? subs.filter(Boolean) : [];
  return list.slice().sort(function (a, b) {
    const aPaused = Boolean(a.paused);
    const bPaused = Boolean(b.paused);
    if (aPaused !== bPaused) return aPaused ? 1 : -1;
    if (mode === 'amount') {
      const av = subscriptionSortRubValue(a, rates);
      const bv = subscriptionSortRubValue(b, rates);
      if (av === null && bv !== null) return 1;
      if (av !== null && bv === null) return -1;
      if (av !== null && bv !== null && av !== bv) return bv - av;
    }
    const ad = String(a.next_date || '');
    const bd = String(b.next_date || '');
    if (ad && bd && ad !== bd) return ad < bd ? -1 : 1;
    if (ad && !bd) return -1;
    if (!ad && bd) return 1;
    if (mode !== 'amount') {
      const amountDiff = (Number(b.amount) || 0) - (Number(a.amount) || 0);
      if (amountDiff !== 0) return amountDiff;
    }
    return Number(a.id) - Number(b.id);
  });
}
