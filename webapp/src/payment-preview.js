// Превью расчётов платежей, комиссий и тарифов для форм Круглика.
// Модуль не импортирует main.js: state, modalRoot, getCard, getToday и
// isEndOfMonthCardType передаются через init-объект createPaymentPreviewController().

import {
  addDaysClient,
  fmtMoney,
  formatDateRu,
  mskDateString,
  parseDecimal,
  round2,
} from './format.js';
import { moneyText, wrapNumericUnits } from './format-ui.js';
import { addMonthsClamped } from './constants.js';
import {
  addMonthsParts,
  computeNextEndOfMonthDue,
  dateOnly,
  daysInMonth,
  nextEndOfMonthDueAfter,
  nextFixedDueAfter,
  parseDateOnly,
} from '../../tgcloud/lib/dates.js';
import {
  calculateCashCommission,
  getCardTariff,
  resolveCardTariff,
} from '../../tgcloud/lib/tariffs.js';

export function createPaymentPreviewController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const modalRoot = opts.modalRoot || null;
  const getCard =
    typeof opts.getCard === 'function'
      ? opts.getCard
      : function () {
          return null;
        };
  const getToday =
    typeof opts.getToday === 'function'
      ? opts.getToday
      : function () {
          return (state && state.data && state.data.today) || mskDateString();
        };
  const isEndOfMonthCardType =
    typeof opts.isEndOfMonthCardType === 'function'
      ? opts.isEndOfMonthCardType
      : function (type) {
          return type === 'end_of_month_offset' || type === 'end_of_month';
        };

  function formatShortRuDate(value) {
    const full = formatDateRu(value);
    return full === '—' ? full : full.slice(0, 5);
  }

  function clampClientDay(year, month, day) {
    return Math.min(Math.max(1, Number(day) || 1), daysInMonth(year, month));
  }

  function fixedSpendDateChain(today, card) {
    const p = parseDateOnly(today);
    if (!p) return null;
    const statementDay = Number(card.statement_day) || 1;
    const dueDay = Number(card.due_day) || 1;
    let sy = p.y;
    let sm = p.m;
    let sd = clampClientDay(sy, sm, statementDay);
    if (p.d >= sd) {
      const next = addMonthsParts(sy, sm, 1);
      sy = next.y;
      sm = next.m;
      sd = clampClientDay(sy, sm, statementDay);
    }
    const statement = dateOnly(sy, sm, sd);
    const dueParts = addMonthsParts(sy, sm, 1);
    let due = dateOnly(
      dueParts.y,
      dueParts.m,
      clampClientDay(dueParts.y, dueParts.m, dueDay),
    );
    const cycles = Math.max(1, Number(card.grace_cycles) || 1);
    const calMonths = Math.max(0, Number(card.grace_calendar_months) || 0);
    const extraMonths = Math.max(0, cycles - 1) + Math.min(calMonths, 240);
    if (extraMonths > 0) due = addMonthsClamped(due, extraMonths);
    const extraDays = Math.max(0, Number(card.extra_days) || 0);
    if (extraDays > 0) due = addDaysClient(due, extraDays);
    return { statement: statement, due: due };
  }

  function floatingGraceDueClient(spendDate, card) {
    const grace = Math.max(1, Number(card.grace_days) || 100);
    const base = /^\d{4}-\d{2}-\d{2}$/.test(String(spendDate || ''))
      ? spendDate
      : getToday();
    const startDay = Number(card.grace_start_day) || 0;
    // День старта входит в грейс: 60 дней с 29.12 → 26.02 (start + grace - 1).
    if (!startDay) return addDaysClient(base, grace - 1);
    const p = parseDateOnly(base);
    if (!p) return addDaysClient(base, grace - 1);
    const start = dateOnly(p.y, p.m, clampClientDay(p.y, p.m, startDay));
    return addDaysClient(start, grace - 1);
  }

  function updateSpendDeadlinePreview() {
    const form = modalRoot && modalRoot.querySelector('#spend-form');
    if (!form) return;
    const preview = form.querySelector('#spend-deadline-preview');
    if (!preview) return;
    const card = getCard(Number(form.dataset.id));
    if (!card) return;
    const today = getToday();
    const dateInput = form.querySelector('input[name="spend_date"]');
    const spendDate = (dateInput && dateInput.value) || today;
    const recalcInput = form.querySelector('input[name="recalc_due"]');
    const recalc = Boolean(recalcInput && recalcInput.checked);
    const debt = Number(card.debt) || 0;
    const storedDue = /^\d{4}-\d{2}-\d{2}$/.test(String(card.due_date || ''))
      ? card.due_date
      : null;
    const hasActiveCycle = debt > 0.005 && storedDue && storedDue >= today;
    const lines = [];
    if (hasActiveCycle && !recalc) {
      lines.push('Дедлайн останется ' + formatDateRu(storedDue));
    } else {
      lines.push('Новый дедлайн: ' + formatDateRu(floatingGraceDueClient(spendDate, card)));
    }
    if (spendDate < today) {
      lines.push('Дата траты в прошлом — проверьте, что дедлайн посчитан от нужной даты.');
    }
    preview.innerHTML = lines
      .map(function (line) {
        return '<div>' + wrapNumericUnits(line) + '</div>';
      })
      .join('');
  }

  function cardCommissionPreview(card, amount, operationType) {
    const rawAmount = Number(amount);
    const safeAmount =
      Number.isFinite(rawAmount) && rawAmount > 0 ? round2(rawAmount) : 0;
    const op = String(operationType || 'purchase').trim().toLowerCase();
    const tariff = resolveCardTariff(card || {});
    if (op === 'purchase' || safeAmount <= 0.005) {
      return {
        commission: 0,
        over_limit: 0,
        total_amount: safeAmount,
        free_remaining: 0,
        tariff: tariff,
      };
    }
    const cfg =
      card && card.cash_allowance && typeof card.cash_allowance === 'object'
        ? card.cash_allowance
        : {};
    const channels = cfg.allowed_channels || 'both';
    const enabled = Boolean(
      card &&
        (card.cash_allowance_enabled === true ||
          Number(card.cash_allowance_limit) > 0 ||
          Number(cfg.monthly_limit) > 0 ||
          Number(cfg.first_month_limit) > 0),
    );
    const channelAllowed = enabled && (channels === 'both' || channels === op);
    let remaining = 0;
    if (channelAllowed) {
      if (
        card.cash_allowance_remaining != null &&
        Number.isFinite(Number(card.cash_allowance_remaining))
      ) {
        remaining = Math.max(0, round2(Number(card.cash_allowance_remaining)));
      } else {
        const limit =
          card.cash_allowance_limit != null
            ? Number(card.cash_allowance_limit)
            : Number(cfg.monthly_limit) || 0;
        const used =
          card.cash_allowance_used != null
            ? Number(card.cash_allowance_used)
            : Number(card.cash_allowance_usage && card.cash_allowance_usage.used) || 0;
        remaining = Math.max(0, round2(limit - used));
      }
    }
    return calculateCashCommission(card, safeAmount, op, {
      freeRemaining: remaining,
    });
  }

  function syncCashLimitChipClasses(scope, value) {
    if (!scope) return;
    const val = Number(String(value == null ? '' : value).replace(',', '.'));
    const chips = scope.querySelectorAll('.cash-limit-chip');
    Array.prototype.forEach.call(chips, function (chip) {
      const active = Number(chip.dataset.amount) === val;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function autoFillCardTariffFromName(form) {
    if (!form || form.id !== 'card-form' || form.dataset.id) return;
    const nameInput = form.querySelector('input[name="name"]');
    const name = nameInput ? nameInput.value : '';
    const bank = getCardTariff(name);
    const values = {
      interest_rate_purchase: bank.purchaseRate,
      interest_rate_cash: bank.cashRate,
      cash_fee_percent: bank.feePercent,
      cash_fee_fixed: bank.feeFixed,
    };
    Object.keys(values).forEach(function (key) {
      const input = form.querySelector('[name="' + key + '"]');
      if (input && input.dataset.touched !== '1') input.value = String(values[key]);
    });
    const limitInput = form.querySelector('input[name="cash_monthly_limit"]');
    if (limitInput && limitInput.dataset.touched !== '1') {
      const freeLimit = Number(bank.freeLimit) || 0;
      limitInput.value = String(freeLimit);
      syncCashLimitChipClasses(form, freeLimit);
    }
  }

  function syncSpendCommissionField(forceRecalc) {
    const form = modalRoot && modalRoot.querySelector('#spend-form');
    if (!form) return;
    const card = getCard(Number(form.dataset.id));
    if (!card) return;
    const opEl = form.querySelector('select[name="operation_type"]');
    const op = opEl ? String(opEl.value || 'purchase') : 'purchase';
    const field = form.querySelector('#spend-commission-field');
    const input = form.querySelector('input[name="commission_amount"]');
    const hint = form.querySelector('#spend-commission-hint');
    if (op === 'purchase') {
      if (field) field.classList.add('hidden');
      if (input) {
        input.disabled = true;
        input.value = '';
        input.dataset.touched = '0';
      }
      if (hint) hint.textContent = '';
      return;
    }
    if (field) field.classList.remove('hidden');
    if (input) input.disabled = false;
    const amountEl = form.querySelector('input[name="amount"]');
    const rawAmount = parseDecimal(amountEl ? amountEl.value : '');
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? round2(rawAmount) : 0;
    const calc = cardCommissionPreview(card, amount, op);
    if (forceRecalc && input) input.dataset.touched = '0';
    const touched = Boolean(input && input.dataset.touched === '1');
    if (input && !touched) {
      input.value = amount > 0.005 ? String(calc.commission) : '0';
    }
    const manualRaw = input ? String(input.value || '').trim() : '';
    let commission = calc.commission;
    if (touched && manualRaw !== '') {
      const parsed = parseDecimal(manualRaw);
      if (Number.isFinite(parsed) && parsed >= 0) commission = round2(parsed);
    }
    const total = round2(amount + commission);
    if (hint) {
      hint.textContent =
        'Комиссия банка: ' +
        moneyText(commission) +
        ' • Итого в долг пойдёт: ' +
        moneyText(total);
    }
  }

  function syncTransactionCommissionField(forceRecalc) {
    const form = modalRoot && modalRoot.querySelector('#transaction-form');
    if (!form) return;
    const typeEl = form.querySelector('#tx-type');
    const type = typeEl ? String(typeEl.value || 'expense') : 'expense';
    const sourceEl = form.querySelector('#tx-source');
    const source = sourceEl ? String(sourceEl.value || '') : '';
    const field = form.querySelector('#tx-commission-field');
    const input = form.querySelector('input[name="commission_amount"]');
    const hint = form.querySelector('#tx-commission-hint');
    const hide = function () {
      if (field) field.classList.add('hidden');
      if (input) input.disabled = true;
      if (hint) hint.textContent = '';
    };
    if (source.indexOf('card:') !== 0 || (type !== 'expense' && type !== 'transfer')) {
      hide();
      return;
    }
    const card = getCard(Number(source.slice(5)));
    if (!card) {
      hide();
      return;
    }
    let op = 'purchase';
    if (type === 'transfer') {
      op = 'transfer';
    } else {
      const opEl = form.querySelector('#tx-optype');
      op = opEl ? String(opEl.value || 'purchase') : 'purchase';
    }
    if (op === 'purchase') {
      hide();
      return;
    }
    if (field) field.classList.remove('hidden');
    if (input) input.disabled = false;
    const amountEl = form.querySelector('#tx-amount');
    const rawAmount = parseDecimal(amountEl ? amountEl.value : '');
    const amount = Number.isFinite(rawAmount) && rawAmount > 0 ? round2(rawAmount) : 0;
    const calc = cardCommissionPreview(card, amount, op);
    if (forceRecalc && input) input.dataset.touched = '0';
    const touched = Boolean(input && input.dataset.touched === '1');
    if (input && !touched) {
      input.value = amount > 0.005 ? String(calc.commission) : '0';
    }
    const manualRaw = input ? String(input.value || '').trim() : '';
    let commission = calc.commission;
    if (touched && manualRaw !== '') {
      const parsed = parseDecimal(manualRaw);
      if (Number.isFinite(parsed) && parsed >= 0) commission = round2(parsed);
    }
    const total = round2(amount + commission);
    if (hint) {
      hint.textContent =
        'Комиссия банка: ' +
        moneyText(commission) +
        ' • Итого в долг пойдёт: ' +
        moneyText(total);
    }
  }

  function updatePayPreview() {
    const form = modalRoot && modalRoot.querySelector('#pay-form');
    if (!form) return;
    const preview = form.querySelector('#pay-preview');
    if (!preview) return;
    const card = getCard(Number(form.dataset.id));
    if (!card) return;
    const today = getToday();
    const modeEl = form.querySelector('input[name="mode"]:checked');
    const mode = modeEl ? modeEl.value : 'full';
    const debt = Number(card.debt) || 0;
    let paid = debt;
    if (mode === 'partial') {
      const amountInput = form.querySelector('input[name="amount"]');
      const parsed = parseDecimal(amountInput ? amountInput.value : '');
      paid = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    paid = Math.min(round2(paid), debt);
    const nextDateInput = form.querySelector('input[name="next_date"]');
    const nextDateRaw = String((nextDateInput && nextDateInput.value) || '').trim();
    const nextDate = /^\d{4}-\d{2}-\d{2}$/.test(nextDateRaw) ? nextDateRaw : null;
    const carryInput = form.querySelector('input[name="carry_over"]');
    const carryOver = Boolean(carryInput && carryInput.checked);
    const lines = [];

    if (card.type === 'fixed_cycle') {
      const st = Math.max(0, Number(card.statement_amount) || 0);
      const cur = Math.max(0, Number(card.current_amount) || 0);
      const fromStatement = Math.min(st, paid);
      const fromCurrent = Math.min(cur, round2(Math.max(0, paid - fromStatement)));
      const stLeft = round2(st - fromStatement);
      const curLeft = round2(cur - fromCurrent);
      lines.push(
        'В счёт выписки: ' +
          fmtMoney(fromStatement) +
          ' · в текущий долг: ' +
          fmtMoney(fromCurrent),
      );
      lines.push(
        'Осталось: выписка ' +
          fmtMoney(stLeft) +
          ' · текущий долг ' +
          fmtMoney(curLeft),
      );
      const baseDue = /^\d{4}-\d{2}-\d{2}$/.test(String(card.next_due_date || ''))
        ? card.next_due_date
        : card.due_date_effective || today;
      let dueAfter = baseDue;
      if (nextDate) {
        dueAfter = nextDate;
      } else {
        const statementCleared = stLeft <= 0.005 && (st > 0.005 || debt - paid <= 0.005);
        if (carryOver || statementCleared) {
          dueAfter = nextFixedDueAfter(baseDue, Number(card.due_day) || 1, today) || baseDue;
        }
      }
      lines.push(
        dueAfter === baseDue
          ? 'Дедлайн останется ' + formatDateRu(baseDue)
          : 'Дедлайн: ' + formatDateRu(baseDue) + ' → ' + formatDateRu(dueAfter),
      );
    } else if (isEndOfMonthCardType(card.type)) {
      const debtAfter = round2(Math.max(0, debt - paid));
      lines.push(
        'В счёт долга: ' +
          fmtMoney(Math.min(debt, paid)) +
          ' · остаток: ' +
          fmtMoney(debtAfter),
      );
      const offsetDays =
        card.offset_days == null || card.offset_days === ''
          ? 1
          : Number(card.offset_days);
      const rawBase = card.due_date_effective || card.due_date;
      const baseDue = /^\d{4}-\d{2}-\d{2}$/.test(String(rawBase || ''))
        ? rawBase
        : computeNextEndOfMonthDue(today, offsetDays);
      let dueAfter;
      if (debtAfter <= 0.005) {
        dueAfter = null;
      } else if (nextDate) {
        dueAfter = nextDate;
      } else if (carryOver) {
        dueAfter = nextEndOfMonthDueAfter(baseDue, offsetDays, today) || baseDue;
      } else {
        dueAfter = baseDue;
      }
      lines.push(
        !dueAfter
          ? 'Дедлайн: ' + formatDateRu(baseDue) + ' → будет сброшен (карта погашена)'
          : dueAfter === baseDue
            ? 'Дедлайн останется ' + formatDateRu(baseDue)
            : 'Дедлайн: ' + formatDateRu(baseDue) + ' → ' + formatDateRu(dueAfter),
      );
    } else {
      lines.push('Остаток долга: ' + fmtMoney(round2(Math.max(0, debt - paid))));
    }
    preview.innerHTML = lines
      .map(function (line) {
        return '<div>' + wrapNumericUnits(line) + '</div>';
      })
      .join('');
  }

  return {
    formatShortRuDate: formatShortRuDate,
    clampClientDay: clampClientDay,
    fixedSpendDateChain: fixedSpendDateChain,
    floatingGraceDueClient: floatingGraceDueClient,
    updateSpendDeadlinePreview: updateSpendDeadlinePreview,
    cardCommissionPreview: cardCommissionPreview,
    syncCashLimitChipClasses: syncCashLimitChipClasses,
    autoFillCardTariffFromName: autoFillCardTariffFromName,
    syncSpendCommissionField: syncSpendCommissionField,
    syncTransactionCommissionField: syncTransactionCommissionField,
    updatePayPreview: updatePayPreview,
  };
}
