/* Круглик Mini App — модалки карт, пикера и платежей.
 * Smart Card Picker, погашение/трата/быстрое редактирование долга,
 * формы создания и редактирования карты, шаблоны, поля тарифа/лимитов/грейса,
 * submit/delete карт, «Кубышка» и сохранение ставки НС.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import {
  TYPE_OPTIONS,
  CARD_TEMPLATES,
  TEMPLATE_GROUPS,
  filterCardTemplates,
  CASH_ALLOWANCE_LIMIT_PRESETS,
} from './constants.js';
import { computeFixedNextStatement } from '../../tgcloud/lib/dates.js';
import {
  rankCardsForPayment,
  graceExtensionDueDate,
  isGraceExtensionEnabled,
} from '../../tgcloud/lib/picker.js';
import { resolveCardTariff, getCardTariff } from '../../tgcloud/lib/tariffs.js';
import {
  esc,
  round2,
  fmtMoney,
  parseDecimal,
  formatCardName,
  formatDateRu,
  addDaysClient,
} from './format.js';
import {
  nbspText,
  nowrapHtml,
  moneyHtml,
  moneyText,
  dateHtml,
  wrapNumericUnits,
} from './format-ui.js';
import { icon } from './icons.js';

export function createCardModalsController(deps) {
  const state = deps.state;
  const modalRoot = deps.modalRoot;
  const debugLog = deps.debugLog;
  const toast = deps.toast;
  const haptic = deps.haptic;
  const openModal = deps.openModal;
  const closeModal = deps.closeModal;
  const callEndpoint = deps.callEndpoint;
  const refresh = deps.refresh;
  const todayStr = deps.todayStr;
  const isTrancheCardType = deps.isTrancheCardType;
  const isEndOfMonthCardType = deps.isEndOfMonthCardType;
  const ownersList = deps.ownersList;
  const shouldAutoFocusPickerInput = deps.shouldAutoFocusPickerInput;
  const txCategoryOptionsHtml = deps.txCategoryOptionsHtml;
  const accountIcon = deps.accountIcon;
  const parseSavingsRateValue = deps.parseSavingsRateValue;
  const primarySavingsAccountFromData = deps.primarySavingsAccountFromData;

  function formatShortRuDate(value) {
    return deps.formatShortRuDate(value);
  }
  function fixedSpendDateChain(today, card) {
    return deps.fixedSpendDateChain(today, card);
  }
  function updateSpendDeadlinePreview() {
    return deps.updateSpendDeadlinePreview();
  }
  function syncSpendCommissionField(reset) {
    return deps.syncSpendCommissionField(reset);
  }
  function updatePayPreview() {
    return deps.updatePayPreview();
  }

  function getCard(id) {
    if (!state.data) return null;
    return (
      (state.data.cards || []).find(function (c) {
        return Number(c.id) === Number(id);
      }) || null
    );
  }

  function limitRowHtml(day, amount) {
    return (
      '<div class="dated-row">' +
      '<input type="number" min="1" max="31" inputmode="numeric" name="limit_day" placeholder="День" value="' +
      (day == null || day === '' ? '' : esc(day)) +
      '">' +
      '<input type="number" step="0.01" inputmode="decimal" name="limit_amount" placeholder="Сумма лимита" value="' +
      (amount == null || amount === '' ? '' : esc(amount)) +
      '">' +
      '<button type="button" class="icon-btn danger" data-modal-action="remove-row" aria-label="Удалить">' + icon('x') + '</button>' +
      '</div>'
    );
  }

  function datedRowHtml(kind, date, amount) {
    return (
      '<div class="dated-row">' +
      '<input type="date" name="' +
      kind +
      '_date" value="' +
      esc(date || '') +
      '">' +
      '<input type="number" step="0.01" inputmode="decimal" name="' +
      kind +
      '_amount" placeholder="Сумма" value="' +
      (amount == null || amount === '' ? '' : esc(amount)) +
      '">' +
      '<button type="button" class="icon-btn danger" data-modal-action="remove-row" aria-label="Удалить">' + icon('x') + '</button>' +
      '</div>'
    );
  }

  function openQuickEditModal(id) {
    const card = getCard(id);
    if (!card) return;
    const extensionEnabled = isGraceExtensionEnabled(card);
    const extensionDays = Number(card.grace_extension_days) || 0;
    const dateValue =
      card.type === 'fixed_cycle'
        ? card.next_due_date || card.base_due_date || card.due_date_effective || ''
        : card.base_due_date || card.due_date || card.due_date_effective || '';
    const baseDateLabel =
      card.type === 'fixed_cycle'
        ? 'Ближайший дедлайн'
        : card.type === 'kubyshka'
          ? 'Дата возврата'
          : isTrancheCardType(card.type)
            ? 'Дата ближайшего транша'
            : card.type === 'installment_schedule'
              ? 'Дата ближайшего списания'
              : 'Дедлайн';
    const dateLabel = extensionEnabled ? baseDateLabel + ' (базовый)' : baseDateLabel;
    const extensionHint =
      extensionEnabled && extensionDays > 0 && card.due_date_effective
        ? '<div class="field-hint">С учётом платного продления (+' +
          esc(extensionDays) +
          ' дн.): ' +
          dateHtml(formatDateRu(card.due_date_effective)) +
          '</div>'
        : '';
    const nextStatementDate =
      card.type === 'fixed_cycle'
        ? computeFixedNextStatement(card.statement_day, todayStr())
        : null;
    const nextStatementInfo = nextStatementDate
      ? '<div class="modal-next-statement">Следующая выписка: <b>' +
        dateHtml(formatDateRu(nextStatementDate)) +
        '</b><div class="field-hint">Траты до этой даты попадут в следующую выписку.</div></div>'
      : '';
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('zap') + ' Быстрое редактирование</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="modal-info"><div><b>' +
      esc(formatCardName(card.name)) +
      '</b> · ' +
      esc(card.owner_label) +
      '</div><div>Сейчас: долг <b>' +
      moneyHtml(card.debt) +
      '</b>, дедлайн <b>' +
      (card.due_date_effective ? dateHtml(formatDateRu(card.due_date_effective)) : '—') +
      '</b></div>' +
      nextStatementInfo +
      '</div>' +
      '<form id="quick-form" class="modal-form" data-id="' +
      card.id +
      '">' +
      '<div class="field"><label>Долг, ₽</label><input name="debt" type="number" step="0.01" inputmode="decimal" min="0" value="' +
      esc(card.debt) +
      '"></div>' +
      '<div class="field"><label>' +
      esc(dateLabel) +
      '</label><input name="due_date" type="date" value="' +
      esc(dateValue) +
      '"></div>' +
      extensionHint +
      '<div class="field-hint">Можно изменить только долг или только дату. Для смены типа, траншей/графика и грейса — «' + icon('edit') + 'Изменить».</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">' + icon('download') + ' Сохранить</button></div>' +
      '</form>';
    openModal(html);
  }

  function openSpendModal(id, opts) {
    const card = getCard(id);
    if (!card || !state.data) return;
    const prefillAmount = opts && opts.amount != null ? opts.amount : '';
    const prefillOp = opts && opts.operationType ? opts.operationType : 'purchase';
    let extra = '';
    if (card.type === 'floating_grace') {
      extra =
        '<div class="field"><label>Дата траты</label><input name="spend_date" type="date" value="' +
        esc(todayStr()) +
        '"><div class="field-hint">Для карты с активным долгом трата идёт в текущий грейс-цикл и не меняет дедлайн. Новый цикл от даты траты считается, только если карта неактивна или отмечен пересчёт. Грейс: ' +
        nowrapHtml((Number(card.grace_days) || 100) + ' дн.') +
        (Number(card.grace_start_day) > 0
          ? ', старт ' + esc(card.grace_start_day) + '-го числа месяца траты'
          : '') +
        '.</div></div>' +
        '<div class="checkbox-row"><input type="checkbox" id="spend-recalc-due" name="recalc_due"><label for="spend-recalc-due">Пересчитать грейс от даты покупки</label></div>' +
        '<div class="field-hint" id="spend-deadline-preview"></div>';
    } else if (card.type === 'tranche_grace') {
      extra =
        '<div class="field"><label>Дата транша (опционально)</label><input name="tranche_date" type="date"><div class="field-hint">Если не указать — транш попадёт на ближайшее 25-е число.</div></div>';
    } else if (card.type === 'tranche_monthly') {
      extra =
        '<div class="field"><label>Дата покупки</label><input name="spend_date" type="date" value="' +
        esc(todayStr()) +
        '"><div class="field-hint">Транш создастся на дату покупки + срок по правилу карты.</div></div>';
    } else if (card.type === 'fixed_cycle') {
      const chain = fixedSpendDateChain(todayStr(), card);
      const chainText = chain
        ? 'Покупка ' +
          formatShortRuDate(todayStr()) +
          ' → выписка ' +
          formatShortRuDate(chain.statement) +
          ' → платёж ' +
          formatShortRuDate(chain.due) +
          '. '
        : '';
      extra =
        '<div class="field-hint">' +
        wrapNumericUnits(
          chainText +
            'Трата увеличит текущий долг вне выписки; в день выписки (раз в месяц) он автоматически перейдёт в новую выписку к оплате.',
        ) +
        '</div>';
    } else if (card.type === 'installment_schedule' && card.installment_rule) {
      extra =
        '<div class="field"><label>Дата покупки</label><input name="spend_date" type="date" value="' +
        esc(todayStr()) +
        '"><div class="field-hint">Для рассрочки по правилу платежи добавятся в график автоматически.</div></div>';
    }
    const cashInfo =
      Number(card.cash_allowance_limit) > 0
        ? '<div>' + icon('wallet') + ' Вывод в грейс: осталось <b>' +
          moneyHtml(card.cash_allowance_remaining) +
          '</b> из <b>' +
          moneyHtml(card.cash_allowance_limit) +
          '</b></div>'
        : '';
    const html =
      '<div class="modal-header"><div class="modal-title">+ Трата / увеличить долг</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="modal-info"><div><b>' +
      esc(formatCardName(card.name)) +
      '</b> · ' +
      esc(card.owner_label) +
      '</div><div>Текущий долг: <b>' +
      moneyHtml(card.debt) +
      '</b></div>' +
      cashInfo +
      '</div>' +
      '<form id="spend-form" class="modal-form" data-id="' +
      card.id +
      '">' +
      '<div class="field"><label>Сумма траты, ₽</label><input name="amount" type="number" step="0.01" inputmode="decimal" required placeholder="например 5000" value="' +
      esc(prefillAmount) +
      '"></div>' +
      '<div class="field"><label>Тип операции</label><select name="operation_type">' +
      '<option value="purchase"' +
      (prefillOp === 'purchase' ? ' selected' : '') +
      '>Покупка (в грейсе)</option>' +
      '<option value="' +
      (prefillOp === 'transfer' ? 'transfer' : 'atm') +
      '"' +
      (prefillOp !== 'purchase' ? ' selected' : '') +
      '>Снятие наличных / Перевод</option>' +
      '</select><div class="field-hint">Снятие наличных и переводы могут расходовать бесплатный лимит и облагаются разовой комиссией по тарифу карты.</div></div>' +
      '<div class="field commission-field' +
      (prefillOp === 'purchase' ? ' hidden' : '') +
      '" id="spend-commission-field"><label for="spend-commission">Комиссия банка, ₽</label><input id="spend-commission" name="commission_amount" type="number" min="0" step="0.01" inputmode="decimal" value=""' +
      (prefillOp === 'purchase' ? ' disabled' : '') +
      '><div class="field-hint commission-hint" id="spend-commission-hint"></div>' +
      '<button type="button" class="inline-edit" data-modal-action="recalc-commission" data-form="spend-form">' + icon('info') + ' Пересчитать по тарифу</button></div>' +
      '<div class="field"><label for="spend-category">Категория расхода</label><select id="spend-category" name="category">' +
      txCategoryOptionsHtml('expense', 'Прочее') +
      '</select><div class="field-hint">Трата автоматически появится в ленте «Операции».</div></div>' +
      extra +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">' + icon('plus') + ' Добавить</button></div>' +
      '</form>';
    openModal(html);
    if (card.type === 'floating_grace') updateSpendDeadlinePreview();
    syncSpendCommissionField(false);
  }

  function buildPickerCardHtml(entry, top) {
    const card = entry.card;
    const meta = [];
    if (entry.due_date) {
      meta.push('Дедлайн: ' + dateHtml(formatDateRu(entry.due_date)));
    }
    if (entry.profit > 0) {
      meta.push('Профит на НС: ' + nowrapHtml('+' + fmtMoney(entry.profit)));
    }
    if (entry.risk_gap && entry.gap_detail) {
      meta.push(wrapNumericUnits(entry.gap_detail));
    }
    const extensionDays = Number(card.grace_extension_days) || 0;
    const extensionCost =
      card.grace_extension_cost != null && Number(card.grace_extension_cost) > 0
        ? Number(card.grace_extension_cost)
        : null;
    const extensionEnabled = extensionDays > 0 && isGraceExtensionEnabled(card);
    const extensionBase = card.base_due_date || card.due_date || entry.due_date || card.due_date_effective;
    const extensionDue = graceExtensionDueDate(card, extensionBase);
    if (extensionDays > 0) {
      meta.push(
        extensionEnabled
          ? 'Включено платное продление (' +
              nowrapHtml('+' + extensionDays + ' дн.') +
              (extensionBase
                ? ', базовый срок до ' + dateHtml(formatDateRu(extensionBase))
                : '') +
              ')' +
              (extensionCost ? ' · ' + moneyHtml(extensionCost) : '')
          : nowrapHtml('+' + extensionDays + ' дн.') +
              ' при платном продлении' +
              (extensionDue ? ' (до ' + dateHtml(formatDateRu(extensionDue)) + ')' : '') +
              (extensionCost ? ' · ' + moneyHtml(extensionCost) : ''),
      );
    }
    return (
      '<div class="picker-card' +
      (top ? ' top' : '') +
      (entry.risk_gap ? ' risk' : '') +
      '">' +
      (top ? '<div class="picker-card-badge">Топ-1</div>' : '') +
      '<div class="picker-card-top"><div class="picker-card-name">' +
      esc(formatCardName(card.name)) +
      ' · ' +
      esc(card.owner_label) +
      '</div><div class="picker-card-free">' +
      (entry.free_days != null ? nowrapHtml(esc(entry.free_days) + ' дн. без %') : '—') +
      '</div></div>' +
      (meta.length
        ? '<div class="picker-card-meta">' + meta.join(' · ') + '</div>'
        : '') +
      '<button type="button" class="btn btn-primary picker-card-btn" data-modal-action="select-picker-card" data-id="' +
      card.id +
      '">Записать трату этой картой</button>' +
      '</div>'
    );
  }

  function buildPickerIneligibleHtml(entries) {
    const rows = entries
      .map(function (entry) {
        return (
          '<div class="picker-ineligible-row"><span class="picker-ineligible-name">' +
          esc(formatCardName(entry.card.name)) +
          ' · ' +
          esc(entry.card.owner_label) +
          '</span><span class="picker-ineligible-reason">' +
          esc(entry.reason) +
          '</span></div>'
        );
      })
      .join('');
    return (
      '<details class="picker-ineligible"><summary>Не подходят (' +
      entries.length +
      ')</summary>' +
      rows +
      '</details>'
    );
  }

  function renderPaymentPickerResults() {
    const container = modalRoot && modalRoot.querySelector('#picker-results');
    if (!container) return;
    const cards = (state.data && state.data.cards) || [];
    if (!cards.length) {
      container.innerHTML =
        '<div class="field-hint">Карт пока нет — добавьте карту через «+ Карта».</div>';
      return;
    }
    const rawAmount = String(state.pickerAmount || '').trim();
    const parsed = parseDecimal(rawAmount);
    const amountNum = Number.isFinite(parsed) && parsed > 0 ? round2(parsed) : 0;
    const savings = (state.data && state.data.savings) || {};
    const subscriptions = (state.data && state.data.subscriptions) || [];
    const settings = (state.data && state.data.settings) || {};
    const result = rankCardsForPayment(cards, {
      amount: amountNum,
      opType: state.pickerOpType,
      savingsBalance:
        Number(savings.balance != null ? savings.balance : savings.amount) || 0,
      savingsRate: Number(savings.rate) || 0,
      today: todayStr(),
      subscriptions: subscriptions,
      settings: settings,
    });
    const eligibleHtml = result.eligible.length
      ? result.eligible
          .map(function (entry, idx) {
            return buildPickerCardHtml(entry, idx === 0);
          })
          .join('')
      : '<div class="field-hint">Подходящих карт нет — измените сумму или тип операции.</div>';
    const ineligibleHtml = result.ineligible.length
      ? buildPickerIneligibleHtml(result.ineligible)
      : '';
    container.innerHTML = eligibleHtml + ineligibleHtml;
  }

  function updatePickerSegmentedUi() {
    const buttons = modalRoot.querySelectorAll('.picker-seg-btn');
    Array.prototype.forEach.call(buttons, function (btn) {
      const active = btn.dataset.op === state.pickerOpType;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function openPaymentPickerModal() {
    if (!state.data) return;
    state.pickerAmount = '';
    state.pickerOpType = 'purchase';
    if (deps.getTg() && typeof deps.getTg().expand === 'function') {
      try {
        deps.getTg().expand();
      } catch (err) {
        debugLog('picker expand', err);
      }
    }
    const opButtons = [
      ['purchase', 'Покупка'],
      ['transfer', 'Перевод'],
      ['atm', 'Наличные'],
    ]
      .map(function (item) {
        const active = state.pickerOpType === item[0];
        return (
          '<button type="button" class="picker-seg-btn' +
          (active ? ' active' : '') +
          '" data-modal-action="picker-op" data-op="' +
          item[0] +
          '" aria-pressed="' +
          (active ? 'true' : 'false') +
          '">' +
          item[1] +
          '</button>'
        );
      })
      .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('card') + ' Какой картой платить?</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field"><label>Сумма, ₽</label>' +
      '<input id="picker-amount" type="text" inputmode="decimal" autocomplete="off" placeholder="например 5000"></div>' +
      '<div class="picker-chips">' +
      '<button type="button" class="picker-chip" data-modal-action="picker-chip" data-amount="1000">+1 000</button>' +
      '<button type="button" class="picker-chip" data-modal-action="picker-chip" data-amount="5000">+5 000</button>' +
      '<button type="button" class="picker-chip" data-modal-action="picker-chip" data-amount="10000">+10 000</button>' +
      '</div>' +
      '<div class="picker-segmented" role="group" aria-label="Тип операции">' +
      opButtons +
      '</div>' +
      '<div id="picker-results" class="picker-results"></div>';
    openModal(html, { modalClass: 'payment-picker' });
    const input = modalRoot.querySelector('#picker-amount');
    if (input && shouldAutoFocusPickerInput()) {
      try {
        input.focus();
      } catch (err) {
        debugLog('picker focus', err);
      }
    }
    renderPaymentPickerResults();
  }

  function openPayModal(id, opts) {
    const card = getCard(id);
    if (!card) return;
    const initialMode = opts && opts.mode === 'partial' ? 'partial' : 'full';
    let targetHtml = '';
    if (
      (isTrancheCardType(card.type) || card.type === 'installment_schedule') &&
      Array.isArray(card.next_items) &&
      card.next_items.length
    ) {
      const options = card.next_items
        .map(function (it) {
          return (
            '<option value="' +
            esc(it.date) +
            '">' +
            formatDateRu(it.date) +
            ' — ' +
            moneyText(it.amount) +
            '</option>'
          );
        })
        .join('');
      targetHtml =
        '<div class="field"><label>Куда направить частичный платёж</label>' +
        '<select name="target_date"><option value="">Автоматически (ближайший)</option>' +
        options +
        '</select><div class="field-hint">При частичном погашении выбранный транш/списание закроется первым.</div></div>';
    }
    const accounts = state.data && Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const primaryAccount =
      accounts.find(function (a) {
        return a && a.type === 'savings' && a.is_primary_savings;
      }) || null;
    const accountOptions =
      '<option value="">Не списывать со счёта / извне</option>' +
      accounts
        .map(function (a) {
          return (
            '<option value="' +
            esc(a.id) +
            '"' +
            (primaryAccount && Number(primaryAccount.id) === Number(a.id) ? ' selected' : '') +
            '>' +
            accountIcon(a.type) +
            ' ' +
            esc(a.name) +
            ' · ' +
            moneyText(Number(a.balance) || 0) +
            '</option>'
          );
        })
        .join('');
    const isFixed = card.type === 'fixed_cycle';
    const statementAmount = isFixed
      ? Math.max(0, Number(card.statement_amount) || 0)
      : 0;
    const splitHint = isFixed
      ? '<div class="field-hint" style="margin-top:6px">«Оплатить выписку» подставит сумму к оплате сейчас, «Погасить весь долг» — всю задолженность (выписка + текущий долг вне выписки).</div>'
      : '';
    const quickButtons = isFixed
      ? '<div class="quick-buttons">' +
        '<button type="button" class="btn btn-ghost" data-modal-action="pay-fill-statement" data-amount="' +
        esc(String(statementAmount)) +
        '">Оплатить выписку · ' +
        moneyHtml(statementAmount) +
        '</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="pay-fill-full" data-amount="' +
        esc(String(card.debt)) +
        '">Погасить весь долг · ' +
        moneyHtml(card.debt) +
        '</button>' +
        '</div>'
      : '';
    const html =
      '<div class="modal-header"><div class="modal-title">Погашение</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="modal-info"><div><b>' +
      esc(formatCardName(card.name)) +
      '</b> · ' +
      esc(card.owner_label) +
      '</div><div>Долг: <b>' +
      moneyHtml(card.debt) +
      '</b></div>' +
      (isFixed
        ? '<div>Выписка: <b>' +
          moneyHtml(statementAmount) +
          '</b> · текущий долг: <b>' +
          moneyHtml(Number(card.current_amount) || 0) +
          '</b></div>'
        : '') +
      '<div>Дедлайн: <b>' +
      (card.due_date_effective ? dateHtml(formatDateRu(card.due_date_effective)) : '—') +
      '</b></div></div>' +
      '<form id="pay-form" class="modal-form" data-id="' +
      card.id +
      '">' +
      '<div class="choice-list">' +
      '<label class="choice"><input type="radio" name="mode" value="full"' +
      (initialMode === 'full' ? ' checked' : '') +
      '><span>' + icon('check') + ' ' +
      (isFixed ? 'Погасить весь долг' : 'Погасить полностью') +
      ' — ' +
      moneyHtml(card.debt) +
      '</span></label>' +
      '<label class="choice"><input type="radio" name="mode" value="partial"' +
      (initialMode === 'partial' ? ' checked' : '') +
      '><span>' +
      (isFixed ? 'Частично / оплатить выписку' : 'Частично (указать сумму)') +
      '</span></label>' +
      '</div>' +
      quickButtons +
      '<div id="partial-fields" class="' +
      (initialMode === 'partial' ? '' : 'hidden') +
      '">' +
      '<div class="field"><label>Сумма платежа, ₽</label><input name="amount" type="number" step="0.01" inputmode="decimal" placeholder="например 5000"></div>' +
      splitHint +
      '<div class="field-hint" id="pay-preview" aria-live="polite"></div>' +
      '<div class="checkbox-row"><input type="checkbox" id="pay-carry-over" name="carry_over"><label for="pay-carry-over">Перенести остаток на следующий период</label></div>' +
      '<div class="field-hint" style="margin-top:6px">Для fixed_cycle, end_of_month и end_of_month_offset частичный платёж оставляет текущий дедлайн. У fixed_cycle дата сдвигается после полной оплаты выписки; у end_of_month остаток переносится только с отмеченным переносом.</div>' +
      '</div>' +
      targetHtml +
      '<div class="field"><label>Перенести дедлайн на (опционально)</label><input name="next_date" type="date"></div>' +
      '<div class="field"><label for="pay-account">Списать со счёта</label><select id="pay-account" name="account_id">' +
      accountOptions +
      '</select><div class="field-hint">Если выбран счёт — его баланс уменьшится и в «Операциях» появится перевод «счёт → карта». Если «извне» — доход (пополнение карты).</div></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-success">' + icon('check') + ' Подтвердить</button></div>' +
      '</form>';
    openModal(html);
    updatePayPreview();
    if (initialMode === 'partial') {
      const amountInput = modalRoot.querySelector('input[name="amount"]');
      if (amountInput) amountInput.focus();
    }
  }

  function renderTypeFields(type, card, opts) {
    const c = card || {};
    if (type === 'fixed_cycle') {
      const reminders = Array.isArray(c.limit_reminders) ? c.limit_reminders : [];
      const stDay = Number(c.statement_day) || 10;
      const limitRows = reminders.length
        ? reminders
            .map(function (r) {
              return limitRowHtml(r.day, r.amount);
            })
            .join('')
        : limitRowHtml('', '');
      return (
        '<div class="field-row">' +
        '<div class="field"><label>День выписки</label><input name="statement_day" type="number" inputmode="numeric" min="1" max="31" value="' +
        stDay +
        '"></div>' +
        '<div class="field"><label>День платежа</label><input name="due_day" type="number" inputmode="numeric" min="1" max="31" value="' +
        (Number(c.due_day) || 3) +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Циклов в грейсе</label><input name="grace_cycles" type="number" inputmode="numeric" min="1" max="240" value="' +
        (Number(c.grace_cycles) || 1) +
        '"></div>' +
        '<div class="field"><label>Доп. дней к дедлайну</label><input name="extra_days" type="number" inputmode="numeric" min="0" max="3650" value="' +
        (Number(c.extra_days) || 0) +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Доп. календарных месяцев</label><input name="grace_calendar_months" type="number" inputmode="numeric" min="0" max="240" value="' +
        (Number(c.grace_calendar_months) || 0) +
        '"></div>' +
        '<div class="field"><label>Мин. платёж, % (опц.)</label><input name="min_payment_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" placeholder="например 5" value="' +
        esc(c.min_payment_percent != null ? c.min_payment_percent : '') +
        '"></div></div>' +
        '<div class="field"><label>День напоминания о мин. платеже (опц.)</label><input name="min_payment_reminder_day" type="number" inputmode="numeric" min="1" max="31" placeholder="день месяца" value="' +
        (Number(c.min_payment_reminder_day) || '') +
        '"></div>' +
        '<div class="field"><label>Ближайший дедлайн</label><input name="next_due_date" type="date" value="' +
        esc(c.next_due_date || '') +
        '"></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Сумма выписки, ₽</label><input name="statement_amount" type="number" step="0.01" inputmode="decimal" value="' +
        esc(c.statement_amount != null ? c.statement_amount : c.debt != null ? c.debt : '') +
        '"></div>' +
        '<div class="field"><label>Текущий долг вне выписки, ₽</label><input name="current_amount" type="number" step="0.01" inputmode="decimal" value="' +
        esc(c.current_amount != null ? c.current_amount : 0) +
        '"></div></div>' +
        '<div class="field-hint">Общий долг = выписка + текущий долг вне выписки. В день выписки текущий долг автоматически переходит в новую выписку. Циклы/дни задают длину грейса (1 цикл = базовый месяц).</div>' +
        '<div class="section-heading">Напоминания об обновлении лимита переводов</div>' +
        '<div class="field-hint">В день выписки уведомление приходит всегда (строка с этим днём добавляется автоматически). Дополнительные строки — день месяца и сумма лимита для доп. снятий; сумму можно не указывать.</div>' +
        '<div class="dated-rows" data-kind="limit">' +
        limitRows +
        '</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="add-row" data-kind="limit">+ Добавить напоминание о лимите</button>'
      );
    }
    if (isEndOfMonthCardType(type)) {
      return (
        '<div class="field-row">' +
        '<div class="field"><label>Запас дней до конца месяца</label><input name="offset_days" type="number" inputmode="numeric" min="0" max="30" value="' +
        (c.offset_days == null ? 1 : Number(c.offset_days)) +
        '"></div>' +
        '<div class="field"><label>Текущий дедлайн</label><input name="due_date" type="date" value="' +
        esc(c.due_date || '') +
        '"></div></div>' +
        '<div class="field-hint">Дедлайн = последний день месяца − запас (28/29/30/31). Фактический срок банка — последний день месяца. При смене запаса дедлайн пересчитается, если не менять дату вручную.</div>'
      );
    }
    if (type === 'floating_grace') {
      return (
        '<div class="field-row">' +
        '<div class="field"><label>Грейс, дней</label><input name="grace_days" type="number" inputmode="numeric" min="1" max="3650" value="' +
        (Number(c.grace_days) || 100) +
        '"></div>' +
        '<div class="field"><label>Дедлайн</label><input name="due_date" type="date" value="' +
        esc(c.due_date || '') +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Старт грейса, день месяца (опц.)</label><input name="grace_start_day" type="number" inputmode="numeric" min="1" max="31" placeholder="от даты покупки" value="' +
        (Number(c.grace_start_day) || '') +
        '"></div>' +
        '<div class="field"><label>День мин. платежа (опц.)</label><input name="min_payment_day" type="number" inputmode="numeric" min="1" max="31" placeholder="день месяца" value="' +
        (Number(c.min_payment_day) || '') +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Мин. платёж, % (опц.)</label><input name="min_payment_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" placeholder="например 5" value="' +
        esc(c.min_payment_percent != null ? c.min_payment_percent : '') +
        '"></div>' +
        '<div class="field"><label>Мин. сумма платежа, ₽ (опц.)</label><input name="min_payment_min" type="number" step="0.01" inputmode="decimal" placeholder="0" value="' +
        (Number(c.min_payment_min) > 0 ? esc(c.min_payment_min) : '') +
        '"></div></div>' +
        '<div class="field"><label>Новая дата снятия (опционально)</label><input name="spend_date" type="date" value=""><div class="field-hint">Если указать — дедлайн автоматически = дата снятия + (грейс − 1) дн. (день снятия входит в грейс; для ВТБ — 1-е число месяца снятия + грейс − 1 дн.). При полном погашении карта переходит в «Ожидает новой траты».</div></div>' +
        (Number(c.debt) <= 0.005
          ? '<div class="field-hint">Сейчас карта ожидает новой траты: укажите сумму долга и дату снятия.</div>'
          : '')
      );
    }
    if (isTrancheCardType(type)) {
      const tranches = Array.isArray(c.tranches) ? c.tranches : [];
      const rows = tranches.length
        ? tranches
            .map(function (t) {
              return datedRowHtml('tranches', t.date, t.amount);
            })
            .join('')
        : datedRowHtml('tranches', '', '');
      const isMonthly = type === 'tranche_monthly';
      const monthlyRule = isMonthly
        ? '<div class="section-heading">Правило помесячного транша</div>' +
          '<div class="field-row">' +
          '<div class="field"><label>Месяцев трат</label><input name="spend_window_months" type="number" inputmode="numeric" min="0" max="24" value="' +
          (c.spend_window_months != null ? Number(c.spend_window_months) : 1) +
          '"></div>' +
          '<div class="field"><label>Месяцев на погашение</label><input name="repay_months" type="number" inputmode="numeric" min="0" max="120" value="' +
          (c.repay_months != null ? Number(c.repay_months) : 3) +
          '"></div></div>' +
          '<div class="field-row">' +
          '<div class="field"><label>Дней трат (для 30+90)</label><input name="spend_window_days" type="number" inputmode="numeric" min="0" max="365" value="' +
          (Number(c.spend_window_days) || 0) +
          '"></div>' +
          '<div class="field"><label>Дней на погашение</label><input name="repay_days" type="number" inputmode="numeric" min="0" max="3650" value="' +
          (Number(c.repay_days) || 0) +
          '"></div></div>' +
          '<div class="checkbox-row"><input type="checkbox" name="calendar_months" id="tranche-calendar-months"' +
          (c.calendar_months === false ? '' : ' checked') +
          '><label for="tranche-calendar-months">Календарные месяцы</label></div>'
        : '';
      return (
        monthlyRule +
        '<div class="field-row">' +
        '<div class="field"><label>День напоминания о мин. платеже</label><input name="min_payment_reminder_day" type="number" inputmode="numeric" min="1" max="31" value="' +
        (Number(c.min_payment_reminder_day) || 27) +
        '"></div>' +
        '<div class="field"><label>Мин. платёж, % от долга</label><input name="min_payment_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" value="' +
        esc(c.min_payment_percent != null ? c.min_payment_percent : 5) +
        '"></div></div>' +
        '<div class="field"><label>Минимальная сумма платежа, ₽ (опц.)</label><input name="min_payment_min" type="number" step="0.01" inputmode="decimal" placeholder="0" value="' +
        (Number(c.min_payment_min) > 0 ? esc(c.min_payment_min) : '') +
        '"></div>' +
        '<div class="section-heading">Активные транши (дата — сумма)</div>' +
        '<div class="dated-rows" data-kind="tranches">' +
        rows +
        '</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="add-row" data-kind="tranches">+ Добавить транш</button>' +
        '<div class="field-hint">' +
        (isMonthly
          ? 'Дата транша = дата покупки + месяцев трат + месяцев на погашение (или дней). Транши можно добавлять и вручную.'
          : 'Дедлайны траншей обычно 25-го числа каждого месяца. После 26-го числа бот напомнит проверить минимальный платёж.') +
        '</div>'
      );
    }
    if (type === 'kubyshka') {
      const defaultDays = Number(c.default_days) || 6;
      return (
        '<div class="quick-buttons">' +
        '<button type="button" class="btn btn-primary" data-modal-action="kubyshka-6">' + icon('zap') + ' Взять на ' +
        nowrapHtml(defaultDays + ' дн.') +
        '</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="focus-due">' + icon('calendar') + ' Выбрать дату</button>' +
        '</div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Срок по умолчанию, дней</label><input name="default_days" type="number" inputmode="numeric" min="1" max="365" value="' +
        defaultDays +
        '"></div>' +
        '<div class="field"><label>Дата возврата</label><input name="due_date" type="date" value="' +
        esc(c.due_date || '') +
        '"></div></div>' +
        '<div class="field-hint">Пустая дата — Кубышка не активна. Кнопка «Взять на N дн.» ставит дату от сегодня; можно выбрать любую дату вручную.</div>'
      );
    }
    if (type === 'installment_schedule') {
      const schedule = Array.isArray(c.schedule) ? c.schedule : [];
      const rule = c.installment_rule && typeof c.installment_rule === 'object' ? c.installment_rule : {};
      const rows = schedule.length
        ? schedule.map(function (s) {
            return datedRowHtml('schedule', s.date, s.amount);
          }).join('')
        : datedRowHtml('schedule', '', '');
      const makeRuleHtml =
        '<div class="section-heading">Правило рассрочки (опционально)</div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Интервал</label><select name="installment_interval">' +
        '<option value=""' +
        (!rule.interval ? ' selected' : '') +
        '>Вручную по графику</option>' +
        '<option value="monthly"' +
        (rule.interval === 'monthly' ? ' selected' : '') +
        '>Раз в месяц</option>' +
        '<option value="days14"' +
        (rule.interval === 'days14' ? ' selected' : '') +
        '>Каждые 14 дней</option>' +
        '</select></div>' +
        '<div class="field"><label>Платежей</label><input name="installment_count" type="number" inputmode="numeric" min="1" max="60" value="' +
        (Number(rule.count) || 6) +
        '"></div></div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Первый взнос, %</label><input name="installment_first_percent" type="number" min="0" max="100" step="0.01" inputmode="numeric" value="' +
        (Number(rule.first_payment_percent) || 0) +
        '"></div>' +
        '<div class="field"><label>Дата первой покупки (опц.)</label><input name="installment_start_date" type="date" value="' +
        esc(rule.start_date || '') +
        '"></div></div>' +
        '<div class="field"><label>Сдвиг каждого платежа, дней (опц.)</label><input name="installment_due_offset_days" type="number" inputmode="numeric" min="0" max="365" value="' +
        (Number(rule.due_offset_days) || 0) +
        '"><div class="field-hint">Например 15 для Халвы. Если график пуст, он сгенерируется из суммы долга по правилу; новые траты добавляют платежи по этому же правилу.</div></div>';
      return (
        makeRuleHtml +
        '<div class="section-heading">График списаний (дата — сумма)</div>' +
        '<div class="dated-rows" data-kind="schedule">' +
        rows +
        '</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="add-row" data-kind="schedule">+ Добавить списание</button>' +
        '<div class="quick-buttons">' +
        '<button type="button" class="btn btn-ghost" data-modal-action="sync-schedule-debt">' + icon('refresh') + ' Долг по графику</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="distribute-schedule-local">' + icon('swap') + ' Распределить разницу</button>' +
        '</div>' +
        '<div class="field-row">' +
        '<div class="field"><label>Вне графика (проценты/комиссия), ₽</label><input name="off_schedule_amount" type="number" step="0.01" inputmode="decimal" placeholder="если выделено отдельно" value="' +
        (Number(c.off_schedule_amount) > 0 ? esc(c.off_schedule_amount) : '') +
        '"></div>' +
        '<div class="field"><label>Комментарий вне графика</label><input name="off_schedule_note" type="text" maxlength="200" placeholder="проценты/комиссия" value="' +
        esc(c.off_schedule_note || '') +
        '"></div></div>' +
        '<div class="field-hint">Например, 1-е и 16-е числа месяца. Ближайшее списание определяет дедлайн и сумму к оплате. Разницу между долгом и графиком можно распределить по будущим платежам или выделить отдельной строкой «вне графика».</div>'
      );
    }
    return '';
  }

  function renderCashAllowanceFields(card) {
    const ca =
      card && card.cash_allowance && typeof card.cash_allowance === 'object'
        ? card.cash_allowance
        : {};
    const resetType = ca.reset_type === 'billing' ? 'billing' : 'calendar';
    const channels =
      ca.allowed_channels === 'atm' || ca.allowed_channels === 'transfer'
        ? ca.allowed_channels
        : 'both';
    const monthlyVal =
      ca.monthly_limit != null && Number.isFinite(Number(ca.monthly_limit))
        ? Number(ca.monthly_limit)
        : '';
    const firstVal =
      ca.first_month_limit != null && Number(ca.first_month_limit) > 0
        ? ca.first_month_limit
        : '';
    const cashLimitChips = CASH_ALLOWANCE_LIMIT_PRESETS.map(function (preset) {
      const active = Number(monthlyVal) === preset.value;
      return (
        '<button type="button" class="cash-limit-chip' +
        (active ? ' active' : '') +
        '" data-modal-action="cash-limit-chip" data-amount="' +
        preset.value +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '">' +
        esc(preset.label) +
        '</button>'
      );
    }).join('');
    return (
      '<div class="section-heading">' + icon('wallet') + ' Бесплатный лимит на снятие/перевод</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Бесплатный лимит в месяц (₽)</label><input name="cash_monthly_limit" data-tariff-field="1" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0 — нет лимита" value="' +
      esc(monthlyVal) +
      '"></div>' +
      '<div class="field"><label>Лимит 1-го месяца, ₽ (опц.)</label><input name="cash_first_month_limit" type="number" min="0" step="0.01" inputmode="decimal" placeholder="например 100000" value="' +
      esc(firstVal) +
      '"></div></div>' +
      '<div class="cash-limit-chips" role="group" aria-label="Быстрый выбор лимита вывода в грейс">' +
      cashLimitChips +
      '</div>' +
      '<div class="field-hint">0 ₽ — бесплатного лимита нет, комиссия берётся со всей суммы. Альфа-Банк по умолчанию 0 ₽ (можно включить 50 000 ₽), Сбер/ВТБ/Т-Банк — 50 000 ₽. Т-Банк: 50 000 ₽ — База, 100 000 ₽ — Pro, 200 000 ₽ — Premium (в расчётный период).</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Сброс лимита</label><select name="cash_reset_type">' +
      '<option value="calendar"' +
      (resetType === 'calendar' ? ' selected' : '') +
      '>1-го числа месяца</option>' +
      '<option value="billing"' +
      (resetType === 'billing' ? ' selected' : '') +
      '>В день выписки</option>' +
      '</select></div>' +
      '<div class="field"><label>Каналы</label><select name="cash_allowed_channels">' +
      '<option value="both"' +
      (channels === 'both' ? ' selected' : '') +
      '>Снятие + переводы</option>' +
      '<option value="atm"' +
      (channels === 'atm' ? ' selected' : '') +
      '>Только снятие наличных</option>' +
      '<option value="transfer"' +
      (channels === 'transfer' ? ' selected' : '') +
      '>Только переводы</option>' +
      '</select></div></div>' +
      '<div class="field-hint">Лимит списывается при добавлении расхода типа «Снятие наличных» или «Перевод» (если канал разрешён) и автоматически сбрасывается по выбранному периоду. Превышение не блокирует операцию — показывается предупреждение.</div>'
    );
  }

  function renderGracePenaltyFields(card) {
    const c = card || {};
    const tariff = resolveCardTariff(c);
    const ratePurchase =
      c.interest_rate_purchase != null && c.interest_rate_purchase !== ''
        ? c.interest_rate_purchase
        : tariff.purchaseRate;
    const rateCash =
      c.interest_rate_cash != null && c.interest_rate_cash !== ''
        ? c.interest_rate_cash
        : tariff.cashRate;
    const feePercent =
      c.cash_fee_percent != null && c.cash_fee_percent !== ''
        ? c.cash_fee_percent
        : tariff.cashFeePercent;
    const feeFixed =
      c.cash_fee_fixed != null && c.cash_fee_fixed !== ''
        ? c.cash_fee_fixed
        : tariff.cashFeeFixed;
    const graceType = c.grace_type === 'fair' ? 'fair' : 'unfair';
    const frozen = c.is_frozen === true;
    const extensionDays = Number(c.grace_extension_days) > 0 ? Number(c.grace_extension_days) : '';
    const extensionCost = Number(c.grace_extension_cost) > 0 ? c.grace_extension_cost : '';
    const extensionEnabled = extensionDays !== '' && isGraceExtensionEnabled(c);
    return (
      '<div class="section-heading">' + icon('card') + ' Тарифы, грейс и комиссии</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Ставка на покупки после грейса (% годовых)</label><input name="interest_rate_purchase" data-tariff-field="1" type="number" min="0" max="365" step="0.01" inputmode="decimal" placeholder="49.9" value="' +
      esc(ratePurchase) +
      '"></div>' +
      '<div class="field"><label>Ставка на снятие наличных и переводы (% годовых)</label><input name="interest_rate_cash" data-tariff-field="1" type="number" min="0" max="365" step="0.01" inputmode="decimal" placeholder="59.9" value="' +
      esc(rateCash) +
      '"></div></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Комиссия за снятие/перевод, %</label><input name="cash_fee_percent" data-tariff-field="1" type="number" min="0" max="100" step="0.01" inputmode="decimal" placeholder="5.9" value="' +
      esc(feePercent) +
      '"></div>' +
      '<div class="field"><label>Комиссия за снятие/перевод, ₽ (фикс.)</label><input name="cash_fee_fixed" data-tariff-field="1" type="number" min="0" step="0.01" inputmode="decimal" placeholder="590" value="' +
      esc(feeFixed) +
      '"></div></div>' +
      '<div class="field"><label>Тип грейса</label><select name="grace_type">' +
      '<option value="unfair"' +
      (graceType === 'unfair' ? ' selected' : '') +
      '>Нечестный (с даты покупки)</option>' +
      '<option value="fair"' +
      (graceType === 'fair' ? ' selected' : '') +
      '>Честный (на остаток выписки)</option>' +
      '</select></div>' +
      '<div class="checkbox-row"><input type="checkbox" name="is_frozen" id="card-is-frozen"' +
      (frozen ? ' checked' : '') +
      '><label for="card-is-frozen">Карта на заморозке / погашение грейса (новые траты нежелательны)</label></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Продление грейса, дней (опц.)</label><input name="grace_extension_days" type="number" inputmode="numeric" min="0" max="3650" placeholder="например 40" value="' +
      esc(extensionDays) +
      '"></div>' +
      '<div class="field"><label>Стоимость продления, ₽ (опц.)</label><input name="grace_extension_cost" type="number" min="0" step="0.01" inputmode="decimal" placeholder="например 1200" value="' +
      esc(extensionCost) +
      '"></div></div>' +
      '<div class="checkbox-row"><input type="checkbox" name="grace_extension_enabled" id="card-grace-extension-enabled"' +
      (extensionEnabled ? ' checked' : '') +
      '><label for="card-grace-extension-enabled">Платное продление грейса включено (учитывать продлённый срок)</label></div>' +
      '<div class="field-hint">Ставки и комиссия подставляются по банку из названия карты или шаблона (Альфа, Сбер, ВТБ, Т-Банк), но их можно указать точно по договору. «Проценты без грейса (при мин. платеже)» — оценка процентов при непогашении выписки вовремя; долг по наличным/переводам считается по повышенной ставке. Если банк предлагает платное продление (например, Альфа-Банк 60 → 100 дней: +40 дн.), укажите дни и стоимость: с включённой галочкой карточка, шкала и расчёты используют продлённый срок, без неё показывается подсказка о доступной опции.</div>'
    );
  }

  function newCardDefaults(owner) {
    const list = ownersList();
    const filterOwner = state.ownerFilter;
    const validFilter = list.some(function (o) {
      return o.key === filterOwner;
    });
    const chosenOwner =
      owner || (validFilter ? filterOwner : (list[0] && list[0].key) || 'me');
    return {
      owner: chosenOwner,
      name: '',
      type: 'floating_grace',
      debt: '',
      credit_limit: '',
      reminder_days: '',
      note: '',
      due_date: '',
      interest_rate_purchase: '',
      interest_rate_cash: '',
      cash_fee_percent: '',
      cash_fee_fixed: '',
      cash_debt: 0,
      grace_days: 100,
      statement_day: 10,
      due_day: 3,
      next_due_date: '',
      offset_days: 1,
      limit_reminders: [],
      tranches: [],
      min_payment_reminder_day: 27,
      default_days: 6,
      schedule: [],
      grace_cycles: 1,
      extra_days: 0,
      grace_calendar_months: 0,
      grace_start_day: '',
      grace_extension_days: '',
      grace_extension_enabled: false,
      grace_extension_cost: '',
      min_payment_day: '',
      min_payment_percent: '',
      min_payment_min: '',
      spend_window_months: 1,
      repay_months: 3,
      spend_window_days: 0,
      repay_days: 0,
      calendar_months: true,
      installment_rule: null,
      cash_allowance: {
        monthly_limit: 0,
        reset_type: 'calendar',
        allowed_channels: 'both',
        first_month_limit: null,
      },
    };
  }

  function updateTypeFields() {
    const typeEl = modalRoot.querySelector('#card-type');
    const container = modalRoot.querySelector('#type-fields');
    if (!typeEl || !container) return;
    const original = state.editId ? getCard(state.editId) : null;
    container.innerHTML = renderTypeFields(typeEl.value, original, state.editOpts || {});
  }

  function templateItemsHtml(list) {
    return list
      .map(function (tpl) {
        return (
          '<button type="button" class="template-item" data-modal-action="pick-template" data-key="' +
          esc(tpl.key) +
          '"><b>' +
          esc(tpl.label) +
          '</b><span>' +
          wrapNumericUnits(tpl.hint) +
          '</span></button>'
        );
      })
      .join('');
  }

  function renderTemplateList() {
    const listEl = modalRoot.querySelector('#template-list');
    if (!listEl) return;
    const list = filterCardTemplates(state.templateQuery, state.templateGroup);
    if (list.length) {
      listEl.innerHTML = templateItemsHtml(list);
    } else {
      listEl.innerHTML =
        '<div class="template-empty">' +
        '<div class="template-empty-title">Ничего не найдено</div>' +
        '<div class="template-empty-hint">Попробуйте изменить запрос или выбрать другой фильтр.</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="reset-template-filter">Сбросить фильтр</button>' +
        '</div>';
    }
    const groupBtns = modalRoot.querySelectorAll('[data-modal-action="set-template-group"]');
    Array.prototype.forEach.call(groupBtns, function (btn) {
      const active = btn.dataset.group === state.templateGroup;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const clearBtn = modalRoot.querySelector('[data-modal-action="clear-template-search"]');
    if (clearBtn) {
      const hasQuery = Boolean(state.templateQuery);
      clearBtn.hidden = !hasQuery;
      clearBtn.classList.toggle('hidden', !hasQuery);
    }
  }

  function openTemplatePickerModal() {
    // Повторное открытие всегда начинается с чистого поиска и фильтра «Все».
    state.templateQuery = '';
    state.templateGroup = 'all';
    const groupChips = TEMPLATE_GROUPS.map(function (group) {
      const active = group.key === state.templateGroup;
      return (
        '<button type="button" class="template-chip' +
        (active ? ' active' : '') +
        '" data-modal-action="set-template-group" data-group="' +
        esc(group.key) +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '">' +
        esc(group.label) +
        '</button>'
      );
    }).join('');
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('plus') + ' Добавить карту</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Выберите шаблон карты или начните с пустой карты. Все поля (название, долг, даты) можно изменить перед сохранением.</div>' +
      '<div class="template-search-wrap">' +
      '<input id="template-search" class="template-search-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Поиск банка или шаблона…" aria-label="Поиск банка или шаблона" value="">' +
      '<button type="button" class="template-search-clear" data-modal-action="clear-template-search" aria-label="Очистить поиск" hidden>×</button>' +
      '</div>' +
      '<div class="template-chips" role="group" aria-label="Фильтр шаблонов">' +
      groupChips +
      '</div>' +
      '<div class="template-list" id="template-list">' +
      templateItemsHtml(CARD_TEMPLATES) +
      '</div>' +
      '<div class="modal-actions single"><button type="button" class="btn btn-ghost" data-modal-action="pick-template" data-key="blank">Пустая карта</button></div>';
    openModal(html, { modalClass: 'modal-picker' });
  }

  function applyTariffDefaultsToNewCard(card, templateProvided) {
    const bank = getCardTariff(card && card.name);
    const resolved = resolveCardTariff(card || {});
    const hasValue = function (value) {
      return value !== null && value !== undefined && value !== '';
    };
    if (!hasValue(card.interest_rate_purchase)) card.interest_rate_purchase = bank.purchaseRate;
    if (!hasValue(card.interest_rate_cash)) card.interest_rate_cash = bank.cashRate;
    if (!hasValue(card.cash_fee_percent)) card.cash_fee_percent = bank.feePercent;
    if (!hasValue(card.cash_fee_fixed)) card.cash_fee_fixed = bank.feeFixed;
    if (!card.cash_allowance || typeof card.cash_allowance !== 'object') {
      card.cash_allowance = {
        monthly_limit: bank.freeLimit,
        reset_type: 'calendar',
        allowed_channels: 'both',
        first_month_limit: null,
      };
    } else if (
      !templateProvided ||
      !Object.prototype.hasOwnProperty.call(templateProvided, 'cash_allowance')
    ) {
      if (bank.freeLimit > 0) card.cash_allowance.monthly_limit = bank.freeLimit;
    }
    if (!hasValue(card.cash_allowance.monthly_limit)) {
      card.cash_allowance.monthly_limit = resolved.defaultFreeLimit || 0;
    }
    return card;
  }

  function openEditModal(id, opts) {
    const existing = id ? getCard(id) : null;
    if (id && !existing) return;
    const card = existing || newCardDefaults(opts && opts.owner);
    const templateCard = !existing && opts && opts.template ? opts.template : null;
    if (templateCard) {
      Object.assign(card, JSON.parse(JSON.stringify(templateCard)));
    }
    if (!existing) applyTariffDefaultsToNewCard(card, templateCard);
    state.editId = id || null;
    state.editOpts = opts || {};

    const ownerOptions = ownersList()
      .map(function (owner) {
        const key = owner.key;
        const label = owner.label || key;
        return (
          '<option value="' +
          esc(key) +
          '"' +
          (card.owner === key ? ' selected' : '') +
          '>' +
          esc(label) +
          '</option>'
        );
      })
      .join('');

    const typeOptions = TYPE_OPTIONS.map(function (o) {
      return (
        '<option value="' +
        o.value +
        '"' +
        (card.type === o.value ? ' selected' : '') +
        '>' +
        esc(o.label) +
        '</option>'
      );
    }).join('');

    const title = id ? 'Редактировать карту' : 'Новая карта';
    const submitLabel = id ? icon('download') + 'Сохранить' : icon('plus') + 'Добавить';
    const deleteBtn = id
      ? '<button type="button" class="btn btn-danger" data-modal-action="delete-card" data-id="' +
        id +
        '">' + icon('trash') + ' Удалить карту</button>'
      : '';

    const html =
      '<div class="modal-header"><div class="modal-title">' +
      title +
      '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<form id="card-form" class="modal-form" data-id="' +
      (id || '') +
      '">' +
      '<div class="field"><label>Название</label><input name="name" type="text" maxlength="120" required placeholder="например Альфа-Банк *0000" value="' +
      esc(formatCardName(card.name || '')) +
      '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Владелец</label><select name="owner">' +
      ownerOptions +
      '</select></div>' +
      '<div class="field"><label>Долг, ₽</label><input name="debt" type="number" step="0.01" inputmode="decimal" placeholder="0" value="' +
      (card.debt === '' || card.debt == null ? '' : esc(card.debt)) +
      '"></div>' +
      '</div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Кредитный лимит, ₽ (опц.)</label><input name="credit_limit" type="number" step="0.01" inputmode="decimal" placeholder="например 250000" value="' +
      (Number(card.credit_limit) > 0 ? esc(card.credit_limit) : '') +
      '"></div>' +
      '<div class="field"><label>Дни напоминаний</label><input name="reminder_days" type="text" placeholder="3,2,1,0" value="' +
      esc(
        Array.isArray(card.reminder_days) && card.reminder_days.length
          ? card.reminder_days.join(',')
          : '',
      ) +
      '"></div>' +
      '</div>' +
      '<div class="field-hint">Дни напоминаний через запятую (например 3,2,1,0 или 1,0). Пусто — по умолчанию: обычные 3,2,1,0, Сплит 2,1,0, Кубышка 1,0.</div>' +
      '<div class="field"><label>Тип правила</label><select id="card-type" name="type">' +
      typeOptions +
      '</select></div>' +
      '<div id="type-fields">' +
      renderTypeFields(card.type, card, state.editOpts) +
      '</div>' +
      renderCashAllowanceFields(card) +
      renderGracePenaltyFields(card) +
      '<div class="field"><label>Заметка (опционально)</label><input name="note" type="text" maxlength="300" value="' +
      esc(card.note || '') +
      '"></div>' +
      deleteBtn +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">' +
      submitLabel +
      '</button></div>' +
      '</form>';
    openModal(html);
    if (!existing && templateCard) {
      const formEl = modalRoot.querySelector('#card-form');
      if (formEl) {
        ['interest_rate_purchase', 'interest_rate_cash', 'cash_fee_percent', 'cash_fee_fixed'].forEach(
          function (key) {
            if (!Object.prototype.hasOwnProperty.call(templateCard, key)) return;
            const el = formEl.querySelector('[name="' + key + '"]');
            if (el) el.dataset.touched = '1';
          },
        );
        if (Object.prototype.hasOwnProperty.call(templateCard, 'cash_allowance')) {
          const limitEl = formEl.querySelector('[name="cash_monthly_limit"]');
          if (limitEl) limitEl.dataset.touched = '1';
        }
      }
    }
    if (opts && opts.quickKubyshka) {
      const dueInput = modalRoot.querySelector('input[name="due_date"]');
      if (dueInput && !dueInput.value) {
        dueInput.value = addDaysClient(todayStr(), Number(card.default_days) || 6);
      }
    }
    if (opts && opts.focusField) {
      const field = modalRoot.querySelector('[name="' + opts.focusField + '"]');
      if (field) {
        try {
          field.focus({ preventScroll: true });
        } catch (err) {
          field.focus();
        }
        try {
          field.select && field.select();
        } catch (err) {
          debugLog('openEditModal', err);
        }
      }
    }
  }

  function collectLimitRows(form) {
    const rows = form.querySelectorAll('.dated-rows[data-kind="limit"] .dated-row');
    const result = [];
    Array.prototype.forEach.call(rows, function (row) {
      const dayEl = row.querySelector('input[name="limit_day"]');
      const amountEl = row.querySelector('input[name="limit_amount"]');
      const day = Number(dayEl ? dayEl.value : '');
      if (!Number.isInteger(day) || day < 1 || day > 31) return;
      const rawAmount = amountEl ? amountEl.value.trim() : '';
      let amount = null;
      if (rawAmount !== '') {
        const parsed = parseDecimal(rawAmount);
        if (Number.isFinite(parsed) && parsed > 0) amount = round2(parsed);
      }
      result.push({ day: day, amount: amount });
    });
    return result;
  }

  function collectDatedRows(form, kind) {
    const rows = form.querySelectorAll('.dated-rows[data-kind="' + kind + '"] .dated-row');
    const result = [];
    Array.prototype.forEach.call(rows, function (row) {
      const dateEl = row.querySelector('input[name="' + kind + '_date"]');
      const amountEl = row.querySelector('input[name="' + kind + '_amount"]');
      const date = dateEl ? dateEl.value.trim() : '';
      const amount = amountEl ? parseDecimal(amountEl.value) : NaN;
      if (date && Number.isFinite(amount) && amount > 0) {
        result.push({ date: date, amount: round2(amount) });
      }
    });
    return result;
  }

  async function submitPayForm(form) {
    if (state.busy) return;
    const id = Number(form.dataset.id);
    const fd = new FormData(form);
    const mode = fd.get('mode') === 'partial' ? 'partial' : 'full';
    const payload = { id: id, mode: mode };
    if (mode === 'partial') {
      const amount = parseDecimal(fd.get('amount'));
      if (!Number.isFinite(amount) || amount <= 0) {
        toast('Укажите сумму частичного платежа', 'error');
        return;
      }
      payload.amount = round2(amount);
    }
    const nextDate = String(fd.get('next_date') || '').trim();
    if (nextDate) payload.next_date = nextDate;
    if (fd.get('carry_over')) payload.carry_over = true;
    const targetDate = String(fd.get('target_date') || '').trim();
    if (targetDate) payload.target_date = targetDate;
    const accountRaw = String(fd.get('account_id') || '').trim();
    if (accountRaw) {
      const accountId = Number(accountRaw);
      if (!Number.isInteger(accountId) || accountId <= 0) {
        toast('Некорректный счёт списания', 'error');
        return;
      }
      payload.account_id = accountId;
    }

    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('payCard', payload);
      closeModal();
      haptic('success');
      toast(
        mode === 'full'
          ? nbspText('Погашено полностью: ' + fmtMoney(res.paid))
          : nbspText('Частичный платёж: ' + fmtMoney(res.paid)),
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitCardForm(form) {
    if (state.busy) return;
    const id = form.dataset.id ? Number(form.dataset.id) : null;
    const fd = new FormData(form);
    const type = String(fd.get('type') || '');
    const rawDebt = String(fd.get('debt') == null ? '' : fd.get('debt')).trim();
    const debt = rawDebt === '' ? 0 : parseDecimal(rawDebt);
    if (!Number.isFinite(debt) || debt < 0) {
      toast('Некорректная сумма долга', 'error');
      return;
    }
    const rawLimit = String(fd.get('credit_limit') == null ? '' : fd.get('credit_limit')).trim();
    let creditLimit = 0;
    if (rawLimit !== '') {
      creditLimit = parseDecimal(rawLimit);
      if (!Number.isFinite(creditLimit) || creditLimit < 0) {
        toast('Некорректный кредитный лимит', 'error');
        return;
      }
      creditLimit = round2(creditLimit);
    }
    const payload = {
      name: String(fd.get('name') || '').trim(),
      owner: String(fd.get('owner') || (ownersList()[0] && ownersList()[0].key) || 'me'),
      type: type,
      credit_limit: creditLimit,
      reminder_days: String(fd.get('reminder_days') || '').trim(),
      note: String(fd.get('note') || '').trim(),
      interest_rate_purchase: String(fd.get('interest_rate_purchase') || '').trim(),
      interest_rate_cash: String(fd.get('interest_rate_cash') || '').trim(),
      cash_fee_percent: String(fd.get('cash_fee_percent') || '').trim(),
      cash_fee_fixed: String(fd.get('cash_fee_fixed') || '').trim(),
      grace_type: String(fd.get('grace_type') || 'unfair').trim(),
      is_frozen: fd.has('is_frozen'),
      grace_extension_days: String(fd.get('grace_extension_days') || '').trim(),
      grace_extension_enabled: fd.has('grace_extension_enabled'),
      grace_extension_cost: String(fd.get('grace_extension_cost') || '').trim(),
    };
    if (
      rawDebt !== '' ||
      (type !== 'tranche_grace' &&
        type !== 'tranche_monthly' &&
        type !== 'installment_schedule')
    ) {
      payload.debt = round2(debt);
    }
    if (id) payload.id = id;

    if (type === 'fixed_cycle') {
      payload.statement_day = Number(fd.get('statement_day'));
      payload.due_day = Number(fd.get('due_day'));
      const nextDue = String(fd.get('next_due_date') || '').trim();
      if (nextDue) payload.next_due_date = nextDue;
      const stRaw = String(fd.get('statement_amount') || '').trim();
      const curRaw = String(fd.get('current_amount') || '').trim();
      let stVal = stRaw === '' ? 0 : parseDecimal(stRaw);
      let curVal = curRaw === '' ? 0 : parseDecimal(curRaw);
      if (
        stRaw === '' &&
        rawDebt !== '' &&
        (curRaw === '' || curVal === 0)
      ) {
        // Пользователь заполнил только верхнее поле «Долг» — считаем его суммой выписки.
        stVal = debt;
        curVal = 0;
      }
      if (
        !Number.isFinite(stVal) ||
        stVal < 0 ||
        !Number.isFinite(curVal) ||
        curVal < 0
      ) {
        toast('Некорректная сумма выписки или текущего долга', 'error');
        return;
      }
      payload.statement_amount = round2(stVal);
      payload.current_amount = round2(curVal);
      payload.debt = round2(stVal + curVal);
      payload.limit_reminders = collectLimitRows(form);
      payload.grace_cycles = String(fd.get('grace_cycles') || '1').trim();
      payload.extra_days = String(fd.get('extra_days') || '0').trim();
      payload.grace_calendar_months = String(fd.get('grace_calendar_months') || '0').trim();
      payload.min_payment_percent = String(fd.get('min_payment_percent') || '').trim();
      payload.min_payment_reminder_day = String(fd.get('min_payment_reminder_day') || '').trim();
    } else if (isEndOfMonthCardType(type)) {
      payload.offset_days = Number(fd.get('offset_days'));
      const dueVal = String(fd.get('due_date') || '').trim();
      const orig = id ? getCard(id) : null;
      if (dueVal && (!orig || dueVal !== orig.due_date)) payload.due_date = dueVal;
    } else if (type === 'floating_grace') {
      payload.grace_days = Number(fd.get('grace_days'));
      payload.due_date = String(fd.get('due_date') || '').trim();
      payload.grace_start_day = String(fd.get('grace_start_day') || '').trim();
      payload.min_payment_day = String(fd.get('min_payment_day') || '').trim();
      payload.min_payment_percent = String(fd.get('min_payment_percent') || '').trim();
      payload.min_payment_min = String(fd.get('min_payment_min') || '').trim();
      const spend = String(fd.get('spend_date') || '').trim();
      if (spend) payload.spend_date = spend;
    } else if (isTrancheCardType(type)) {
      payload.min_payment_reminder_day = Number(fd.get('min_payment_reminder_day'));
      payload.min_payment_percent = String(fd.get('min_payment_percent') || '5').trim();
      payload.min_payment_min = String(fd.get('min_payment_min') || '').trim();
      payload.tranches = collectDatedRows(form, 'tranches');
      if (type === 'tranche_monthly') {
        payload.spend_window_months = String(fd.get('spend_window_months') ?? '0').trim() || '0';
        payload.repay_months = String(fd.get('repay_months') ?? '0').trim() || '0';
        payload.spend_window_days = String(fd.get('spend_window_days') ?? '0').trim() || '0';
        payload.repay_days = String(fd.get('repay_days') ?? '0').trim() || '0';
        payload.calendar_months = Boolean(fd.get('calendar_months'));
      }
    } else if (type === 'kubyshka') {
      payload.default_days = Number(fd.get('default_days'));
      payload.due_date = String(fd.get('due_date') || '').trim();
    } else if (type === 'installment_schedule') {
      payload.schedule = collectDatedRows(form, 'schedule');
      const offRaw = String(fd.get('off_schedule_amount') || '').trim();
      payload.off_schedule_amount = offRaw === '' ? '' : round2(parseDecimal(offRaw));
      payload.off_schedule_note = String(fd.get('off_schedule_note') || '').trim();
      const interval = String(fd.get('installment_interval') || '').trim();
      if (interval) {
        payload.installment_rule = {
          interval: interval,
          count: Number(fd.get('installment_count') || 6),
          first_payment_percent: Number(fd.get('installment_first_percent') || 0),
          start_date: String(fd.get('installment_start_date') || '').trim(),
          due_offset_days: Number(fd.get('installment_due_offset_days') || 0),
        };
      } else {
        payload.installment_rule = null;
      }
    }

    if (fd.has('cash_monthly_limit')) {
      const cashFirstRaw = String(fd.get('cash_first_month_limit') || '').trim();
      payload.cash_allowance = {
        monthly_limit: String(fd.get('cash_monthly_limit') || '').trim() || '0',
        reset_type: String(fd.get('cash_reset_type') || 'calendar').trim(),
        allowed_channels: String(fd.get('cash_allowed_channels') || 'both').trim(),
        first_month_limit: cashFirstRaw === '' ? null : cashFirstRaw,
      };
    }

    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveCard', payload);
      closeModal();
      haptic('success');
      toast(id ? 'Карта обновлена' : 'Карта добавлена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitQuickEditForm(form) {
    if (state.busy) return;
    const id = Number(form.dataset.id);
    const fd = new FormData(form);
    const rawDebt = String(fd.get('debt') == null ? '' : fd.get('debt')).trim();
    const debt = rawDebt === '' ? 0 : parseDecimal(rawDebt);
    if (!Number.isFinite(debt) || debt < 0) {
      toast('Некорректная сумма долга', 'error');
      return;
    }
    const dueDate = String(fd.get('due_date') || '').trim();
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('quickEdit', {
        id: id,
        debt: round2(debt),
        due_date: dueDate,
      });
      closeModal();
      haptic('success');
      toast('Долг и дата обновлены');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitSpendForm(form) {
    if (state.busy) return;
    const id = Number(form.dataset.id);
    const fd = new FormData(form);
    const amount = parseDecimal(fd.get('amount'));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Укажите сумму траты больше нуля', 'error');
      return;
    }
    const payload = {
      id: id,
      amount: round2(amount),
      category: String(fd.get('category') || 'Прочее').trim() || 'Прочее',
    };
    const spendDate = String(fd.get('spend_date') || '').trim();
    if (spendDate) payload.spend_date = spendDate;
    const trancheDate = String(fd.get('tranche_date') || '').trim();
    if (trancheDate) payload.tranche_date = trancheDate;
    const operationType = String(fd.get('operation_type') || 'purchase').trim();
    if (operationType) payload.operation_type = operationType;
    if (operationType !== 'purchase') {
      const commInput = form.querySelector('input[name="commission_amount"]');
      const rawComm = commInput ? String(commInput.value == null ? '' : commInput.value).trim() : '';
      if (rawComm !== '') payload.commission_amount = rawComm;
    }
    if (fd.get('recalc_due')) payload.recalc_due = true;
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('addSpending', payload);
      closeModal();
      haptic(res && res.cash_allowance_exceeded ? 'warning' : 'success');
      const commission = Number(res && res.commission_amount ? res.commission_amount : 0);
      const debtIncrease =
        res && res.total_amount != null
          ? Number(res.total_amount)
          : Number(res.amount) + commission;
      const baseMsg =
        nbspText(
          'Долг увеличен на ' +
            fmtMoney(debtIncrease) +
            (commission > 0 ? ' (включая комиссию ' + fmtMoney(commission) + ')' : '') +
            ' · новый долг ' +
            fmtMoney(res.card.debt),
        );
      if (res && res.cash_allowance_exceeded) {
        toast(
          baseMsg +
            ' · бесплатный лимит вывода в грейс превышен (осталось ' +
            moneyText(res.cash_allowance_remaining || 0) +
            ')',
          'error',
        );
      } else {
        toast(baseMsg);
      }
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function reconcileSplitAction(id, action, btn) {
    if (state.busy) return;
    if (
      action === 'distribute' &&
      !window.confirm('Распределить разницу по будущим платежам графика?')
    ) {
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('reconcileSplit', { id: id, action: action });
      haptic('success');
      toast(
        action === 'distribute'
          ? 'Разница распределена по графику'
          : 'Разница выделена как «вне графика»',
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function handleDeleteCard(id) {
    const card = getCard(id);
    if (!card) return;
    if (!window.confirm('Удалить карту «' + formatCardName(card.name) + '»? Это действие нельзя отменить.')) {
      return;
    }
    if (state.busy) return;
    state.busy = true;
    try {
      await callEndpoint('deleteCard', { id: Number(id) });
      closeModal();
      haptic('success');
      toast('Карта удалена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function quickKubyshka(id) {
    const card = getCard(id);
    if (!card || state.busy) return;
    state.busy = true;
    try {
      await callEndpoint('saveCard', {
        id: Number(id),
        action: 'start_kubyshka',
        default_days: Number(card.default_days) || 6,
      });
      haptic('success');
      toast('Кубышка взята на ' + (Number(card.default_days) || 6) + ' дн.');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function saveSavings(btn) {
    if (state.busy) return;
    const rateEl = document.getElementById('savings-rate');
    const overrideEl = document.getElementById('savings-override');
    const rate = parseSavingsRateValue(rateEl ? rateEl.value : '');
    if (rate == null) {
      toast('Ставка должна быть числом от 0 до 100%', 'error');
      if (rateEl) rateEl.focus();
      return;
    }
    const primary = primarySavingsAccountFromData(state.data);
    const hasPrimary = Boolean(primary);
    const payload = { rate: rate };
    if (!hasPrimary) {
      const overrideRaw = overrideEl ? overrideEl.value.trim() : '';
      let savingsOverride = null;
      if (overrideRaw !== '') {
        const val = parseDecimal(overrideRaw);
        if (!Number.isFinite(val) || val < 0) {
          toast('Некорректная сумма на счёте', 'error');
          return;
        }
        savingsOverride = round2(val);
      }
      payload.savings_override = savingsOverride;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', payload);
      haptic('success');
      toast('Ставка сохранена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  return {
    getCard: getCard,
    limitRowHtml: limitRowHtml,
    datedRowHtml: datedRowHtml,
    openQuickEditModal: openQuickEditModal,
    openSpendModal: openSpendModal,
    buildPickerCardHtml: buildPickerCardHtml,
    buildPickerIneligibleHtml: buildPickerIneligibleHtml,
    renderPaymentPickerResults: renderPaymentPickerResults,
    updatePickerSegmentedUi: updatePickerSegmentedUi,
    openPaymentPickerModal: openPaymentPickerModal,
    openPayModal: openPayModal,
    renderTypeFields: renderTypeFields,
    renderCashAllowanceFields: renderCashAllowanceFields,
    renderGracePenaltyFields: renderGracePenaltyFields,
    newCardDefaults: newCardDefaults,
    updateTypeFields: updateTypeFields,
    templateItemsHtml: templateItemsHtml,
    renderTemplateList: renderTemplateList,
    openTemplatePickerModal: openTemplatePickerModal,
    applyTariffDefaultsToNewCard: applyTariffDefaultsToNewCard,
    openEditModal: openEditModal,
    collectLimitRows: collectLimitRows,
    collectDatedRows: collectDatedRows,
    submitPayForm: submitPayForm,
    submitCardForm: submitCardForm,
    submitQuickEditForm: submitQuickEditForm,
    submitSpendForm: submitSpendForm,
    reconcileSplitAction: reconcileSplitAction,
    handleDeleteCard: handleDeleteCard,
    quickKubyshka: quickKubyshka,
    saveSavings: saveSavings,
  };
}

