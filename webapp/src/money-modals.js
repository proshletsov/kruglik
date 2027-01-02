/* Круглик Mini App — модалки операций, счетов и блок карусели.
 * Месяцы и кэш транзакций (шарды tx), лейблы/иконки/опции селектов,
 * формы и удаление операций и счетов, «Профит от карусели» и ставка НС.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import {
  INCOME_CATEGORIES,
  EXPENSE_CATEGORIES,
  TRANSACTION_TYPES_UI,
  ACCOUNT_TYPES,
} from './constants.js';
import { calculateCarouselProfit } from '../../tgcloud/lib/picker.js';
import { resolveSavingsBalance } from '../../tgcloud/lib/savings.js';
import {
  esc,
  round2,
  fmtMoney,
  parseDecimal,
  formatCardName,
} from './format.js';
import {
  moneyHtml,
  moneyText,
  nowrapHtml,
  percentHtml,
  percentText,
} from './format-ui.js';
import { icon } from './icons.js';

export function createMoneyModalsController(deps) {
  const state = deps.state;
  const modalRoot = deps.modalRoot;
  const debugLog = deps.debugLog;
  const toast = deps.toast;
  const haptic = deps.haptic;
  const openModal = deps.openModal;
  const closeModal = deps.closeModal;
  const callEndpoint = deps.callEndpoint;
  const refresh = deps.refresh;
  const render = deps.render;
  const todayStr = deps.todayStr;
  const getCard = deps.getCard;
  const resetReceiptDraft = deps.resetReceiptDraft;
  const syncTransactionCommissionField = deps.syncTransactionCommissionField;

  function todayMonthKey() {
    return todayStr().slice(0, 7);
  }

  function normalizeMonthKey(value) {
    const m = String(value == null ? '' : value).trim();
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : todayMonthKey();
  }

  function shiftMonthKey(month, delta) {
    const m = normalizeMonthKey(month || todayMonthKey());
    let y = Number(m.slice(0, 4));
    let mo = Number(m.slice(5, 7)) + Number(delta || 0);
    while (mo < 1) {
      mo += 12;
      y -= 1;
    }
    while (mo > 12) {
      mo -= 12;
      y += 1;
    }
    return String(y).padStart(4, '0') + '-' + String(mo).padStart(2, '0');
  }

  function isPreloadedMonth(month) {
    const current = todayMonthKey();
    return month === current || month === shiftMonthKey(current, -1);
  }

  function summarizeTransactionsClient(list) {
    const items = Array.isArray(list) ? list : [];
    let income = 0;
    let expense = 0;
    const expenseMap = new Map();
    const incomeMap = new Map();
    items.forEach(function (tx) {
      if (!tx) return;
      const amount = Number(tx.amount) || 0;
      if (tx.type !== 'expense' && tx.type !== 'income') return;
      const map = tx.type === 'expense' ? expenseMap : incomeMap;
      if (tx.type === 'expense') expense = round2(expense + amount);
      else income = round2(income + amount);
      const cat = tx.category || 'Прочее';
      const prev = map.get(cat) || { category: cat, amount: 0, count: 0 };
      prev.amount = round2(prev.amount + amount);
      prev.count += 1;
      map.set(cat, prev);
    });
    const sortCats = function (map) {
      return Array.from(map.values()).sort(function (a, b) {
        return b.amount - a.amount || a.category.localeCompare(b.category, 'ru');
      });
    };
    return {
      income: income,
      expense: expense,
      net: round2(income - expense),
      count: items.filter(function (t) {
        return t && (t.type === 'expense' || t.type === 'income');
      }).length,
      expense_by_category: sortCats(expenseMap),
      income_by_category: sortCats(incomeMap),
    };
  }

  function getMonthTransactions(month) {
    const m = normalizeMonthKey(month);
    if (Array.isArray(state.txByMonth[m])) return state.txByMonth[m];
    if (state.data && isPreloadedMonth(m)) {
      const all = Array.isArray(state.data.transactions) ? state.data.transactions : [];
      return all.filter(function (t) {
        return t && String(t.date || '').slice(0, 7) === m;
      });
    }
    return null;
  }

  function getMonthSummary(month) {
    const m = normalizeMonthKey(month);
    if (state.txSummaryByMonth[m]) return state.txSummaryByMonth[m];
    const list = getMonthTransactions(m);
    return list ? summarizeTransactionsClient(list) : null;
  }

  function loadTransactionsMonth(month) {
    const m = normalizeMonthKey(month);
    if (!state.data) return Promise.resolve(null);
    if (getMonthTransactions(m) !== null) return Promise.resolve(getMonthTransactions(m));
    if (state.txLoadingMonth === m) return Promise.resolve(null);
    state.txLoadingMonth = m;
    if (state.tab === 'operations' || state.tab === 'analytics') render();
    return callEndpoint('getTransactionsMonth', { month: m })
      .then(function (res) {
        const list = res && Array.isArray(res.transactions) ? res.transactions : [];
        state.txByMonth[m] = list;
        state.txSummaryByMonth[m] =
          res && res.summary ? res.summary : summarizeTransactionsClient(list);
        if (res && Array.isArray(res.months)) state.txMonths = res.months;
        if (state.txLoadingMonth === m) state.txLoadingMonth = '';
        if (state.tab === 'operations' || state.tab === 'analytics') render();
        return list;
      })
      .catch(function (err) {
        if (state.txLoadingMonth === m) state.txLoadingMonth = '';
        haptic('error');
        toast('' + (err && err.message ? err.message : String(err)), 'error');
        if (state.tab === 'operations' || state.tab === 'analytics') render();
        return null;
      });
  }

  function setMoneyMonth(target, value) {
    const m = normalizeMonthKey(value);
    if (target === 'analytics') state.analyticsMonth = m;
    else state.operationsMonth = m;
    haptic('selection');
    render();
    loadTransactionsMonth(m);
  }

  function shiftMoneyMonth(target, delta) {
    const current = target === 'analytics' ? state.analyticsMonth : state.operationsMonth;
    setMoneyMonth(target, shiftMonthKey(current || todayMonthKey(), delta));
  }

  function findAccount(id) {
    const list = state.data && Array.isArray(state.data.accounts) ? state.data.accounts : [];
    return (
      list.find(function (a) {
        return a && Number(a.id) === Number(id);
      }) || null
    );
  }

  function accountIcon(type) {
    if (type === 'cash') return icon('wallet');
    if (type === 'savings') return icon('bank');
    return icon('card');
  }

  function categoryIcon(category, type) {
    const map = {
      Продукты: icon('cart'),
      'Кафе и рестораны': icon('cart'),
      Транспорт: icon('transport'),
      'АЗС и авто': icon('transport'),
      'Дом и ЖКХ': icon('home'),
      Здоровье: icon('plus'),
      Маркетплейсы: icon('archive'),
      Подписки: icon('repeat'),
      Развлечения: icon('play'),
      Прочее: icon('receipt'),
      Зарплата: icon('bank'),
      'Кэшбэк и проценты': icon('wallet'),
      Переводы: icon('swap'),
    };
    return map[category] || (type === 'income' ? icon('wallet') : icon('receipt'));
  }

  function txSourceLabel(tx) {
    if (tx.type === 'expense' && tx.card_id != null) {
      const card = getCard(tx.card_id);
      return card ? formatCardName(card.name) : 'Карта удалена';
    }
    if (tx.type === 'income') {
      if (tx.card_id != null) {
        const card = getCard(tx.card_id);
        return card ? formatCardName(card.name) : 'Карта удалена';
      }
      const acc = tx.account_id != null ? findAccount(tx.account_id) : null;
      return acc ? '→ ' + acc.name : 'Счёт удалён';
    }
    if (tx.type === 'transfer') {
      const fromCard = tx.from_card_id != null ? getCard(tx.from_card_id) : null;
      const fromAcc = tx.account_id != null ? findAccount(tx.account_id) : null;
      const toCard = tx.to_card_id != null ? getCard(tx.to_card_id) : null;
      const toAcc = tx.to_account_id != null ? findAccount(tx.to_account_id) : null;
      const fromName = fromCard ? formatCardName(fromCard.name) : fromAcc ? fromAcc.name : 'Счёт удалён';
      const toName = toCard ? formatCardName(toCard.name) : toAcc ? toAcc.name : 'Счёт удалён';
      return fromName + ' → ' + toName;
    }
    const acc = tx.account_id != null ? findAccount(tx.account_id) : null;
    return acc ? acc.name : 'Счёт удалён';
  }

  function txBadgeLabel(tx) {
    if (tx.type === 'income' && tx.card_id != null) {
      const card = getCard(tx.card_id);
      return 'Погашение: ' + (card ? formatCardName(card.name) : 'карта удалена');
    }
    if (tx.type === 'transfer') {
      if (tx.from_card_id != null) {
        const fromCard = getCard(tx.from_card_id);
        const toCard = tx.to_card_id != null ? getCard(tx.to_card_id) : null;
        const toAcc = tx.to_account_id != null ? findAccount(tx.to_account_id) : null;
        const fromLabel = fromCard ? formatCardName(fromCard.name) : 'карта удалена';
        if (toAcc) return fromLabel + ' → ' + toAcc.name;
        if (toCard) return fromLabel + ' → ' + formatCardName(toCard.name);
        return fromLabel + ' → получатель удалён';
      }
      return txSourceLabel(tx);
    }
    return '';
  }
  function txCardsOptionsHtml(selected, label, excludeCardId) {
    const cards = (Array.isArray(state.data.cards) ? state.data.cards : []).filter(function (c) {
      return c && (excludeCardId == null || Number(c.id) !== Number(excludeCardId));
    });
    if (!cards.length) return '';
    let html = '<optgroup label="' + esc(label) + '">';
    cards.forEach(function (c) {
      const value = 'card:' + c.id;
      const active = selected === value ? ' selected' : '';
      html +=
        '<option value="' +
        esc(value) +
        '"' +
        active +
        '>' + icon('card') + ' ' +
        esc(formatCardName(c.name)) +
        (Number(c.debt) > 0 ? ' · долг ' + moneyText(Number(c.debt)) : '') +
        '</option>';
    });
    return html + '</optgroup>';
  }

  function txAccountsOptionsHtml(selected, excludeAccountId, label) {
    const accounts = Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const list = accounts.filter(function (a) {
      return a && (excludeAccountId == null || Number(a.id) !== Number(excludeAccountId));
    });
    if (!list.length) return '';
    let html = '<optgroup label="' + esc(label) + '">';
    list.forEach(function (a) {
      const value = 'account:' + a.id;
      const active = selected === value ? ' selected' : '';
      html +=
        '<option value="' +
        esc(value) +
        '"' +
        active +
        '>' +
        accountIcon(a.type) +
        ' ' +
        esc(a.name) +
        ' · ' +
        moneyText(Number(a.balance) || 0) +
        '</option>';
    });
    return html + '</optgroup>';
  }

  function txSourceOptionsHtml(type, selected) {
    if (type === 'transfer') {
      let transferHtml = '';
      transferHtml += txCardsOptionsHtml(selected, 'Кредитные карты (списание)');
      transferHtml += txAccountsOptionsHtml(selected, null, 'Счёт списания');
      return transferHtml || '<option value="">Нет карт и счетов</option>';
    }
    let html = '';
    if (type === 'income') {
      html += txCardsOptionsHtml(selected, 'Кредитные карты (погашение долга)');
      html += txAccountsOptionsHtml(selected, null, 'Счета');
    } else {
      html += txCardsOptionsHtml(selected, 'Кредитные карты');
      html += txAccountsOptionsHtml(selected, null, 'Счёт списания');
    }
    if (!html) html = '<option value="">Нет доступных карт и счетов</option>';
    return html;
  }

  function txDestinationOptionsHtml(selected, excludeAccountId, excludeCardId) {
    let html = txAccountsOptionsHtml(selected, excludeAccountId, 'Счёт зачисления');
    html += txCardsOptionsHtml(selected, 'Кредитная карта (погашение долга)', excludeCardId);
    if (!html) html = '<option value="">Нет доступных счетов и карт</option>';
    return html;
  }

  function txSourceExcludes(source) {
    const acc = /^account:(\d+)$/.exec(String(source || ''));
    const card = /^card:(\d+)$/.exec(String(source || ''));
    return {
      excludeAccountId: acc ? Number(acc[1]) : null,
      excludeCardId: card ? Number(card[1]) : null,
    };
  }

  function txCategoryOptionsHtml(type, selected) {
    if (type === 'transfer') return '<option value="Перевод" selected>Перевод</option>';
    const list = type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    const current = selected && list.indexOf(selected) >= 0 ? selected : list[0];
    return list
      .map(function (cat) {
        return (
          '<option value="' +
          esc(cat) +
          '"' +
          (cat === current ? ' selected' : '') +
          '>' +
          esc(cat) +
          '</option>'
        );
      })
      .join('');
  }

  function transactionSourceLabel(type) {
    if (type === 'income') return 'Счёт / Карта зачисления';
    if (type === 'transfer') return 'Откуда (счёт или кредитная карта)';
    return 'Карта или счёт';
  }

  function transactionSourceHint(type) {
    if (type === 'income') {
      return 'Для дохода выберите счёт (баланс увеличится) или кредитную карту (долг уменьшится — погашение).';
    }
    if (type === 'transfer') {
      return 'Перевод со счёта или кредитной карты на другой счёт либо карту. С карты — долг вырастет, лимит вывода в грейс спишется.';
    }
    return 'Для расхода выберите кредитную карту (долг вырастет) или счёт (баланс уменьшится).';
  }

  function syncTransactionTypeFields() {
    const form = modalRoot && modalRoot.querySelector('#transaction-form');
    if (!form) return;
    const typeEl = form.querySelector('#tx-type');
    const type = typeEl ? String(typeEl.value || 'expense') : 'expense';
    const catSel = form.querySelector('#tx-category');
    if (catSel) catSel.innerHTML = txCategoryOptionsHtml(type, '');
    const catField = form.querySelector('#tx-category-field');
    if (catField) catField.classList.toggle('hidden', type === 'transfer');
    const sourceLabel = form.querySelector('#tx-source-label');
    if (sourceLabel) sourceLabel.textContent = transactionSourceLabel(type);
    const sourceSel = form.querySelector('#tx-source');
    if (sourceSel) {
      const current = sourceSel.value || '';
      sourceSel.innerHTML = txSourceOptionsHtml(type, current);
    }
    const toField = form.querySelector('#tx-to-field');
    const toSel = form.querySelector('#tx-to');
    if (toField) toField.classList.toggle('hidden', type !== 'transfer');
    if (toSel) {
      toSel.disabled = type !== 'transfer';
      if (type === 'transfer') {
        const current = toSel.value || '';
        const source = sourceSel ? sourceSel.value || '' : '';
        const ex = txSourceExcludes(source);
        toSel.innerHTML = txDestinationOptionsHtml(
          current,
          ex.excludeAccountId,
          ex.excludeCardId,
        );
      } else {
        toSel.innerHTML = '<option value="">—</option>';
      }
    }
    const hint = form.querySelector('#tx-source-hint');
    if (hint) hint.textContent = transactionSourceHint(type);
    syncTransactionOperationTypeField();
  }

  function syncTransactionOperationTypeField() {
    const form = modalRoot && modalRoot.querySelector('#transaction-form');
    if (!form) return;
    const typeEl = form.querySelector('#tx-type');
    const type = typeEl ? String(typeEl.value || 'expense') : 'expense';
    const sourceEl = form.querySelector('#tx-source');
    const source = sourceEl ? String(sourceEl.value || '') : '';
    const visible = type === 'expense' && source.indexOf('card:') === 0;
    const field = form.querySelector('#tx-optype-field');
    const select = form.querySelector('#tx-optype');
    if (field) field.classList.toggle('hidden', !visible);
    if (select) select.disabled = !visible;
    syncTransactionCommissionField(false);
  }

  function syncTransferDestinationForSource() {
    const form = modalRoot && modalRoot.querySelector('#transaction-form');
    if (!form) return;
    const typeEl = form.querySelector('#tx-type');
    if (!typeEl || typeEl.value !== 'transfer') return;
    const sourceSel = form.querySelector('#tx-source');
    const toSel = form.querySelector('#tx-to');
    if (!toSel) return;
    const current = toSel.value || '';
    const source = sourceSel ? sourceSel.value || '' : '';
    const ex = txSourceExcludes(source);
    const nextHtml = txDestinationOptionsHtml(
      current,
      ex.excludeAccountId,
      ex.excludeCardId,
    );
    toSel.innerHTML = nextHtml;
    if (current && !toSel.value) toSel.value = '';
  }
  function findTransactionById(id, month) {
    const target = String(id);
    const m = normalizeMonthKey(month);
    const list = getMonthTransactions(m);
    if (Array.isArray(list)) {
      const hit = list.find(function (t) {
        return t && String(t.id) === target;
      });
      if (hit) return hit;
    }
    const all = state.data && Array.isArray(state.data.transactions) ? state.data.transactions : [];
    return (
      all.find(function (t) {
        return t && String(t.id) === target;
      }) || null
    );
  }

  function updateTransactionInCache(tx, month) {
    if (!tx) return;
    const m = normalizeMonthKey(month);
    const patch = function (list) {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].id) === String(tx.id)) list[i] = tx;
      }
    };
    if (Array.isArray(state.txByMonth[m])) patch(state.txByMonth[m]);
    if (state.data && Array.isArray(state.data.transactions)) patch(state.data.transactions);
    delete state.txSummaryByMonth[m];
  }
  function openTransactionModal(existing, opts) {
    if (!state.data) return;
    resetReceiptDraft();
    const editing = Boolean(existing && existing.id);
    const accounts = Array.isArray(state.data.accounts) ? state.data.accounts : [];
    const cards = Array.isArray(state.data.cards) ? state.data.cards : [];
    const requestedType =
      opts && typeof opts === 'object' ? String(opts.type || '').trim().toLowerCase() : '';
    const rawType = editing ? String(existing.type || 'expense') : requestedType;
    const initialType =
      rawType === 'income' || rawType === 'transfer' || rawType === 'expense' ? rawType : 'expense';
    let defaultSource = '';
    if (editing) {
      if (initialType === 'transfer') {
        if (existing.from_card_id != null) defaultSource = 'card:' + existing.from_card_id;
        else if (existing.account_id != null) defaultSource = 'account:' + existing.account_id;
      } else if (existing.card_id != null) {
        defaultSource = 'card:' + existing.card_id;
      } else if (existing.account_id != null) {
        defaultSource = 'account:' + existing.account_id;
      }
    }
    if (!defaultSource) {
      const preferAccounts = initialType === 'income';
      if (preferAccounts && accounts.length > 0) {
        defaultSource = 'account:' + accounts[0].id;
      } else if (preferAccounts && cards.length > 0) {
        defaultSource = 'card:' + cards[0].id;
      } else {
        defaultSource =
          cards.length > 0
            ? 'card:' + cards[0].id
            : accounts.length > 0
              ? 'account:' + accounts[0].id
              : '';
      }
    }
    let defaultTo = '';
    if (editing && initialType === 'transfer') {
      if (existing.to_card_id != null) defaultTo = 'card:' + existing.to_card_id;
      else if (existing.to_account_id != null) defaultTo = 'account:' + existing.to_account_id;
    }
    const excludes = txSourceExcludes(defaultSource);
    const noSources = !accounts.length && !cards.length;
    const existingOpType = editing ? String(existing.operation_type || 'purchase') : 'purchase';
    const initialOpType = ['purchase', 'atm', 'transfer'].includes(existingOpType)
      ? existingOpType
      : 'purchase';
    const isExpenseCard =
      initialType === 'expense' && String(defaultSource || '').indexOf('card:') === 0;
    const initialSourceIsCard = String(defaultSource || '').indexOf('card:') === 0;
    const initialCashLike =
      initialSourceIsCard &&
      (initialType === 'transfer' || (initialType === 'expense' && initialOpType !== 'purchase'));
    const initialCashOpValue = initialOpType === 'transfer' ? 'transfer' : 'atm';
    const initialCommissionValue =
      editing && existing.commission_amount != null ? String(existing.commission_amount) : '';
    const amountValue = editing && existing.amount != null ? String(existing.amount) : '';
    const dateValue = editing && existing.date ? String(existing.date).slice(0, 10) : todayStr();
    const merchantValue = editing ? String(existing.merchant || '') : '';
    const noteValue = editing ? String(existing.note || '') : '';
    const categoryValue = editing ? String(existing.category || '') : '';
    const typeOptions = TRANSACTION_TYPES_UI.map(function (t) {
      return (
        '<option value="' +
        t.value +
        '"' +
        (t.value === initialType ? ' selected' : '') +
        '>' +
        esc(t.label) +
        '</option>'
      );
    }).join('');
    const toOptions =
      initialType === 'transfer'
        ? txDestinationOptionsHtml(defaultTo, excludes.excludeAccountId, excludes.excludeCardId)
        : '<option value="">—</option>';
    const editAttrs = editing
      ? ' data-id="' +
        esc(String(existing.id)) +
        '" data-month="' +
        esc(String(existing.date || '').slice(0, 7)) +
        '"'
      : '';
    const receiptPreserveHint =
      editing && existing.receipt_json
        ? '<div class="field-hint">' + icon('receipt') + ' Привязанный чек сохранится автоматически; новый QR заменит его.</div>'
        : '';
    openModal(
      '<div class="modal-header"><div class="modal-title">' +
        (editing ? icon('edit') + 'Редактировать операцию' : icon('receipt') + 'Новая операция') +
        '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        '<form id="transaction-form" class="modal-form"' +
        editAttrs +
        '>' +
        '<div class="field-row"><div class="field"><label for="tx-type">Тип</label><select id="tx-type" name="type">' +
        typeOptions +
        '</select></div>' +
        '<div class="field"><label for="tx-amount">Сумма, ₽</label><input id="tx-amount" name="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0,00" value="' +
        esc(amountValue) +
        '" required></div></div>' +
        '<div class="field-row"><div class="field"><label for="tx-date">Дата</label><input id="tx-date" name="date" type="date" value="' +
        esc(dateValue) +
        '" required></div>' +
        '<div class="field' +
        (initialType === 'transfer' ? ' hidden' : '') +
        '" id="tx-category-field"><label for="tx-category">Категория</label><select id="tx-category" name="category">' +
        txCategoryOptionsHtml(initialType, categoryValue) +
        '</select></div></div>' +
        '<div class="field"><label for="tx-source" id="tx-source-label">' +
        esc(transactionSourceLabel(initialType)) +
        '</label><select id="tx-source" name="source"' +
        (noSources ? ' disabled' : '') +
        '>' +
        txSourceOptionsHtml(initialType, defaultSource) +
        '</select></div>' +
        '<div class="field' +
        (isExpenseCard ? '' : ' hidden') +
        '" id="tx-optype-field"><label for="tx-optype">Тип операции</label><select id="tx-optype" name="operation_type"' +
        (isExpenseCard ? '' : ' disabled') +
        '>' +
        '<option value="purchase"' +
        (initialOpType === 'purchase' ? ' selected' : '') +
        '>Покупка (в грейсе)</option>' +
        '<option value="' +
        initialCashOpValue +
        '"' +
        (initialOpType !== 'purchase' ? ' selected' : '') +
        '>Снятие наличных / Перевод</option>' +
        '</select><div class="field-hint">Снятие наличных и переводы могут расходовать бесплатный лимит и облагаются разовой комиссией по тарифу карты.</div></div>' +
        '<div class="field' +
        (initialType === 'transfer' ? '' : ' hidden') +
        '" id="tx-to-field"><label for="tx-to">Куда (счёт или кредитная карта)</label><select id="tx-to" name="to_source"' +
        (initialType === 'transfer' ? '' : ' disabled') +
        '>' +
        toOptions +
        '</select></div>' +
        '<div class="field commission-field' +
        (initialCashLike ? '' : ' hidden') +
        '" id="tx-commission-field"><label for="tx-commission">Комиссия банка, ₽</label><input id="tx-commission" name="commission_amount" type="number" min="0" step="0.01" inputmode="decimal" value="' +
        esc(initialCommissionValue) +
        '"' +
        (initialCashLike ? '' : ' disabled') +
        '><div class="field-hint commission-hint" id="tx-commission-hint"></div>' +
        '<button type="button" class="inline-edit" data-modal-action="recalc-commission" data-form="transaction-form">' + icon('info') + ' Пересчитать по тарифу</button></div>' +
        (noSources
          ? '<div class="field-hint">Сначала добавьте счёт во вкладке «Счета» или карту во вкладке «Карты».</div>'
          : '<div class="field-hint" id="tx-source-hint">' +
            esc(transactionSourceHint(initialType)) +
            '</div>') +
        '<div class="receipt-scan-card">' +
        '<div class="receipt-scan-head"><b>' + icon('receipt') + ' Чек</b><span class="field-hint">QR чека ФНС подставит сумму и дату</span></div>' +
        receiptPreserveHint +
        '<div class="receipt-scan-actions">' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-scan-camera">' + icon('receipt') + ' Сканировать QR чека</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-pick-file">' + icon('info') + ' Фото с QR</button>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-paste-clipboard">' + icon('copy') + ' Вставить из буфера</button>' +
        '</div>' +
        '<div class="receipt-paste-row"><input id="receipt-qr-text" type="text" autocomplete="off" spellcheck="false" placeholder="Вставить строку QR: t=…&amp;s=…"><button type="button" class="btn btn-ghost receipt-paste-btn" data-modal-action="receipt-parse-paste">Распознать</button></div>' +
        '<div id="receipt-scanner-panel" class="receipt-scanner hidden">' +
        '<video id="receipt-scanner-video" playsinline muted></video>' +
        '<canvas id="receipt-scanner-canvas" class="hidden"></canvas>' +
        '<div id="receipt-scanner-status" class="receipt-scanner-status"></div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="receipt-scan-stop">' + icon('x') + ' Остановить камеру</button>' +
        '</div>' +
        '<div id="receipt-pending-preview" class="receipt-preview hidden"></div>' +
        '</div>' +
        '<div class="field"><label for="tx-merchant">Магазин / место</label><input id="tx-merchant" name="merchant" type="text" maxlength="120" placeholder="Необязательно" value="' +
        esc(merchantValue) +
        '"></div>' +
        '<div class="field"><label for="tx-note">Заметка</label><input id="tx-note" name="note" type="text" maxlength="500" placeholder="Необязательно" value="' +
        esc(noteValue) +
        '"></div>' +
        (editing
          ? '<button type="button" class="btn btn-danger" data-modal-action="delete-transaction" data-id="' +
            esc(String(existing.id)) +
            '" data-month="' +
            esc(String(existing.date || '').slice(0, 7)) +
            '">' + icon('trash') + ' Удалить операцию</button>'
          : '') +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
        '<button type="submit" class="btn btn-primary"' +
        (noSources ? ' disabled' : '') +
        '>' +
        (editing ? icon('download') + 'Сохранить изменения' : icon('download') + 'Сохранить') +
        '</button></div>' +
        '</form>',
    );
    if (editing) {
      const commissionInput = modalRoot.querySelector('#tx-commission');
      if (commissionInput) commissionInput.dataset.touched = '1';
    }
    syncTransactionCommissionField(false);
    if (!editing && (!opts || opts.focusAmount !== false)) {
      const amountInput = modalRoot.querySelector('#tx-amount');
      if (amountInput) {
        try {
          amountInput.focus();
        } catch (err) {
          debugLog('openTransactionModal.focus', err);
        }
      }
    }
  }

  function openAccountModal(id) {
    const acc = id != null ? findAccount(id) : null;
    const editing = Boolean(acc);
    const type = editing ? acc.type : 'debit';
    const typeOptions = ACCOUNT_TYPES.map(function (t) {
      return (
        '<option value="' +
        t.value +
        '"' +
        (t.value === type ? ' selected' : '') +
        '>' +
        esc(t.label) +
        '</option>'
      );
    }).join('');
    openModal(
      '<div class="modal-header"><div class="modal-title">' +
        (editing ? icon('edit') + 'Счёт' : icon('bank') + 'Новый счёт') +
        '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        '<form id="account-form" class="modal-form"' +
        (editing ? ' data-id="' + esc(acc.id) + '"' : '') +
        '>' +
        '<div class="field"><label for="account-name">Название</label><input id="account-name" name="name" type="text" maxlength="80" value="' +
        esc(editing ? acc.name : '') +
        '" placeholder="Например, Дебетовая карта" required></div>' +
        '<div class="field-row"><div class="field"><label for="account-type">Тип</label><select id="account-type" name="type">' +
        typeOptions +
        '</select></div>' +
        '<div class="field"><label for="account-balance">Баланс, ₽</label><input id="account-balance" name="balance" type="number" step="0.01" inputmode="decimal" value="' +
        esc(editing ? acc.balance : '') +
        '" placeholder="0"></div></div>' +
        '<div class="checkbox-row' +
        (type === 'savings' ? '' : ' hidden') +
        '" id="account-primary-row"><input type="checkbox" id="account-primary" name="is_primary_savings"' +
        (editing && acc.is_primary_savings ? ' checked' : '') +
        '><label for="account-primary">Основной накопительный счёт (учитывать в кассовом разрыве)</label></div>' +
        '<div class="field-hint">Баланс можно редактировать вручную; операции меняют его автоматически.</div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
        '<button type="submit" class="btn btn-primary">' + icon('download') + ' Сохранить</button></div>' +
        '</form>',
    );
  }

  function clearMoneyMonthCache(month) {
    const m = normalizeMonthKey(month);
    delete state.txByMonth[m];
    delete state.txSummaryByMonth[m];
  }

  async function submitTransactionForm(form) {
    if (state.busy) return;
    const fd = new FormData(form);
    const type = String(fd.get('type') || 'expense');
    const amount = parseDecimal(fd.get('amount'));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('Укажите сумму больше нуля', 'error');
      return;
    }
    const date = String(fd.get('date') || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      toast('Укажите дату операции', 'error');
      return;
    }
    const source = String(fd.get('source') || '').trim();
    const pendingReceipt = state.pendingReceipt;
    const merchantValue =
      String(fd.get('merchant') || '').trim() ||
      (pendingReceipt && pendingReceipt.merchant ? pendingReceipt.merchant : '');
    const payload = {
      type: type,
      amount: round2(amount),
      currency: 'RUB',
      category: type === 'transfer' ? 'Перевод' : String(fd.get('category') || '').trim(),
      merchant: merchantValue,
      note: String(fd.get('note') || '').trim(),
      date: date,
    };
    const editId = String(form.dataset.id || '').trim();
    const editMonth = String(form.dataset.month || '').trim();
    if (editId) {
      payload.id = editId;
      if (editMonth) payload.month = editMonth;
    }
    if (pendingReceipt) {
      payload.receipt_json = {
        ...pendingReceipt,
        merchant: merchantValue,
      };
    }
    if (type === 'transfer') {
      if (source.indexOf('account:') === 0) {
        payload.account_id = Number(source.slice(8));
      } else if (source.indexOf('card:') === 0) {
        payload.from_card_id = Number(source.slice(5));
      } else {
        toast('Выберите счёт или кредитную карту списания', 'error');
        return;
      }
      const toSource = String(fd.get('to_source') || '').trim();
      if (toSource.indexOf('account:') === 0) {
        payload.to_account_id = Number(toSource.slice(8));
        if (
          payload.account_id != null &&
          Number(payload.to_account_id) === Number(payload.account_id)
        ) {
          toast('Счета перевода должны различаться', 'error');
          return;
        }
      } else if (toSource.indexOf('card:') === 0) {
        payload.to_card_id = Number(toSource.slice(5));
        if (
          payload.from_card_id != null &&
          Number(payload.to_card_id) === Number(payload.from_card_id)
        ) {
          toast('Нельзя перевести на ту же кредитную карту', 'error');
          return;
        }
      } else {
        toast('Выберите счёт или кредитную карту получателя', 'error');
        return;
      }
    } else if (source.indexOf('card:') === 0) {
      payload.card_id = Number(source.slice(5));
    } else if (source.indexOf('account:') === 0) {
      payload.account_id = Number(source.slice(8));
    } else {
      toast('Выберите карту или счёт', 'error');
      return;
    }
    if (type === 'expense' && source.indexOf('card:') === 0) {
      const opRaw = String(fd.get('operation_type') || 'purchase').trim().toLowerCase();
      payload.operation_type = ['purchase', 'atm', 'transfer'].includes(opRaw)
        ? opRaw
        : 'purchase';
    }
    const txCommField = form.querySelector('#tx-commission-field');
    const txCommInput = form.querySelector('#tx-commission');
    if (
      txCommField &&
      !txCommField.classList.contains('hidden') &&
      txCommInput &&
      !txCommInput.disabled
    ) {
      const rawComm = String(txCommInput.value == null ? '' : txCommInput.value).trim();
      if (rawComm !== '') payload.commission_amount = rawComm;
    }
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('saveTransaction', payload);
      if (editMonth) clearMoneyMonthCache(editMonth);
      clearMoneyMonthCache(date.slice(0, 7));
      closeModal();
      let toastMessage = editId ? 'Операция обновлена' : 'Операция добавлена';
      let toastKind = '';
      const savedCard = res && res.card ? res.card : null;
      if (type === 'expense' && source.indexOf('card:') === 0 && savedCard) {
        const cashEnabled =
          Boolean(savedCard.cash_allowance_enabled) ||
          Number(savedCard.cash_allowance_limit) > 0;
        if (savedCard.cash_allowance_exceeded) {
          toastMessage =
            (editId ? 'Операция обновлена' : 'Операция добавлена') +
            ' · бесплатный лимит вывода в грейс превышен (осталось ' +
            moneyText(savedCard.cash_allowance_remaining || 0) +
            ')';
          toastKind = 'error';
          haptic('warning');
        } else {
          if (cashEnabled) {
            toastMessage +=
              ' · остаток лимита вывода в грейс: ' +
              moneyText(savedCard.cash_allowance_remaining || 0);
          }
          haptic('success');
        }
      } else {
        haptic('success');
      }
      const limitWarning = res && res.meta && res.meta.warning;
      if (limitWarning && limitWarning.code === 'KV_NEAR_LIMIT') {
        toastMessage +=
          ' · ' +
          (limitWarning.message || 'Месяц почти заполнен — скоро потребуется экспорт бэкапа');
      }
      toast(toastMessage, toastKind);
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function submitAccountForm(form) {
    if (state.busy) return;
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    if (!name) {
      toast('Укажите название счёта', 'error');
      return;
    }
    const type = String(fd.get('type') || 'debit');
    const rawBalance = String(fd.get('balance') == null ? '' : fd.get('balance')).trim();
    const balance = rawBalance === '' ? 0 : parseDecimal(rawBalance);
    if (!Number.isFinite(balance)) {
      toast('Некорректный баланс счёта', 'error');
      return;
    }
    const payload = {
      name: name,
      type: type,
      balance: round2(balance),
      currency: 'RUB',
      is_primary_savings: type === 'savings' && fd.has('is_primary_savings'),
    };
    if (form.dataset.id) payload.id = Number(form.dataset.id);
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveAccount', payload);
      closeModal();
      haptic('success');
      toast('Счёт сохранён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function deleteTransactionAction(id, month) {
    if (state.busy) return;
    if (!window.confirm('Удалить операцию? Баланс счёта или долг карты будут пересчитаны.')) return;
    state.busy = true;
    try {
      await callEndpoint('deleteTransaction', { id: String(id), month: month || '' });
      clearMoneyMonthCache(month || todayMonthKey());
      closeModal();
      haptic('success');
      toast('Операция удалена, баланс пересчитан');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function deleteAccountAction(id) {
    if (state.busy) return;
    const acc = findAccount(id);
    if (!acc) return;
    if (!window.confirm('Удалить счёт «' + acc.name + '»?')) return;
    state.busy = true;
    try {
      await callEndpoint('deleteAccount', { id: Number(id) });
      haptic('success');
      toast('Счёт удалён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }

  function primarySavingsAccountFromData(d) {
    const data = d || state.data || {};
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const byFlag =
      accounts.find(function (a) {
        return a && a.type === 'savings' && a.is_primary_savings;
      }) || null;
    if (byFlag) return byFlag;
    if (data.primary_savings_account_id != null) {
      return (
        accounts.find(function (a) {
          return (
            a &&
            a.type === 'savings' &&
            Number(a.id) === Number(data.primary_savings_account_id)
          );
        }) || null
      );
    }
    return null;
  }

  function savingsSourceInfo(d, overrideAmount) {
    const data = d || state.data || {};
    const opts =
      overrideAmount !== undefined
        ? { overrideProvided: true, overrideAmount: overrideAmount }
        : {};
    return resolveSavingsBalance(data, opts);
  }

  function carouselBreakdownHtml(profit) {
    const breakdown =
      profit && Array.isArray(profit.breakdown) ? profit.breakdown : [];
    const excluded = profit && Array.isArray(profit.excluded) ? profit.excluded : [];
    let html = '';
    if (breakdown.length) {
      const rows = breakdown
        .map(function (item) {
          const days = Number(item.days_left);
          const safeDays = Number.isFinite(days) ? Math.max(0, days) : 0;
          return (
            '<div class="carousel-profit-breakdown-row"><span>' +
            esc(item.name || 'Карта') +
            ' · база ' +
            moneyHtml(Number(item.base_debt != null ? item.base_debt : item.debt) || 0) +
            ' · ' +
            nowrapHtml(safeDays + ' дн.') +
            '</span><b>' +
            nowrapHtml('+' + fmtMoney(Math.round(Number(item.until_due_profit) || 0))) +
            '</b></div>'
          );
        })
        .join('');
      html +=
        '<details class="savings-breakdown-details"><summary>Разбивка по картам · ' +
        breakdown.length +
        '</summary><div class="carousel-profit-breakdown">' +
        rows +
        '</div></details>';
    }
    if (excluded.length) {
      const reasonLabel = function (reason) {
        if (reason === 'overdue') return 'просрочено';
        if (reason === 'no_date') return 'без даты';
        if (reason === 'inactive') return 'неактивна';
        if (reason === 'no_debt') return 'нет долга';
        return 'исключено';
      };
      html +=
        '<div class="carousel-profit-excluded">Не учтены: ' +
        excluded
          .slice(0, 4)
          .map(function (item) {
            return esc(item.name || 'Карта') + ' (' + esc(reasonLabel(item.reason)) + ')';
          })
          .join(', ') +
        (excluded.length > 4 ? ' и ещё ' + (excluded.length - 4) : '') +
        '</div>';
    }
    return html;
  }

  function renderCarouselProfitCard(d) {
    const s = d.savings || {};
    let carouselProfit =
      d.carousel_profit && typeof d.carousel_profit === 'object'
        ? d.carousel_profit
        : calculateCarouselProfit(
            d.cards || [],
            { rate: s.rate, today: d.today || todayStr() },
            { today: d.today || todayStr() },
          );
    if (!Array.isArray(carouselProfit.breakdown)) {
      const fallbackProfit = calculateCarouselProfit(
        d.cards || [],
        { rate: s.rate, today: d.today || todayStr() },
        { today: d.today || todayStr() },
      );
      carouselProfit = {
        ...carouselProfit,
        breakdown: fallbackProfit.breakdown,
        excluded: fallbackProfit.excluded,
      };
    }
    const carouselRate = Number(s.rate) || 0;
    const carouselTotalDebt = Number(carouselProfit.total_grace_debt) || 0;
    const carouselVisible = carouselRate > 0 && carouselTotalDebt > 0;
    const carouselPeriodLabel =
      carouselProfit.monthly_period_label || 'в среднем за мес.';
    return (
      '<div class="carousel-profit-card" id="carousel-profit-card"' +
      (carouselVisible ? '' : ' hidden') +
      ' role="button" tabindex="0" data-action="open-savings-rate-modal" title="Изменить ставку НС"' +
      ' aria-label="Профит от карусели: ≈' +
      moneyText(Number(carouselProfit.monthly_profit) || 0) +
      ' в месяц, ставка НС ' +
      percentText(carouselRate) +
      '. Нажмите, чтобы изменить ставку">' +
      '<div class="carousel-profit-head">' +
      '<span class="carousel-profit-label">Профит от карусели</span>' +
      '<span class="carousel-profit-rate" id="cp-rate">ставка НС ' +
      percentHtml(carouselRate) +
      ' <span class="carousel-profit-edit" aria-hidden="true">' + icon('edit') + '</span></span>' +
      '</div>' +
      '<div class="carousel-profit-value" id="cp-monthly">' +
      nowrapHtml('≈' + fmtMoney(Number(carouselProfit.monthly_profit) || 0) + '/мес') +
      '</div>' +
      '<div class="carousel-profit-sub" id="cp-detail">В грейсе: ' +
      moneyHtml(carouselTotalDebt) +
      ' · До погашения: ' +
      nowrapHtml('≈' + fmtMoney(Math.round(Number(carouselProfit.until_due_profit) || 0))) +
      ' · ' +
      nowrapHtml(carouselPeriodLabel) +
      '</div>' +
      '<div class="carousel-profit-hint">Нажмите, чтобы изменить ставку</div>' +
      '</div>'
    );
  }

  function parseSavingsRateValue(raw) {
    const value = parseDecimal(raw);
    if (!Number.isFinite(value) || value < 0 || value > 100) return null;
    return Math.round(value * 10000) / 10000;
  }

  function savingsModalProfit(rate) {
    const d = state.data || {};
    const s = d.savings || {};
    const today = todayStr();
    return calculateCarouselProfit(
      d.cards || [],
      { rate: rate, today: today },
      { today: today, rate: s.rate },
    );
  }

  function updateSavingsRateModalPreview() {
    const input = modalRoot ? modalRoot.querySelector('#savings-modal-rate') : null;
    const box = modalRoot ? modalRoot.querySelector('#savings-modal-preview') : null;
    if (!input || !box) return;
    const rate = parseSavingsRateValue(input.value);
    if (rate == null) {
      box.innerHTML =
        '<div class="savings-row"><span>Введите ставку</span><b>от 0 до 100%</b></div>' +
        '<div class="field-hint">Например, 16,5 или 16.5 — профит пересчитается сразу.</div>';
      return;
    }
    const profit = savingsModalProfit(rate) || {};
    const totalDebt = Number(profit.total_grace_debt) || 0;
    const monthly = Number(profit.monthly_profit) || 0;
    const monthlyLabel = profit.monthly_period_label || 'в среднем за мес.';
    const untilDue = Math.round(Number(profit.until_due_profit) || 0);
    const zero = rate <= 0 || totalDebt <= 0;
    box.innerHTML =
      '<div class="savings-row main"><span>Профит от карусели</span><b id="savings-modal-monthly">' +
      nowrapHtml((zero ? '' : '≈') + fmtMoney(monthly) + '/мес') +
      '</b></div>' +
      '<div class="savings-row"><span>В грейсе</span><b>' +
      moneyHtml(totalDebt) +
      '</b></div>' +
      '<div class="savings-row"><span>До дат погашения набежит</span><b>' +
      nowrapHtml('≈' + fmtMoney(untilDue)) +
      '</b></div>' +
      carouselBreakdownHtml(profit) +
      (zero
        ? '<div class="field-hint">При ставке 0% профит от карусели не начисляется.</div>'
        : '<div class="field-hint">Ставка ' +
          percentHtml(rate) +
          ' годовых · база в грейсе ' +
          moneyHtml(totalDebt) +
          ' · ' +
          nowrapHtml(monthlyLabel) +
          '.</div>') +
      '<details class="savings-formula-details"><summary>Как считается</summary>' +
      '<div class="savings-formula">В месяц = база в грейсе × (ставка НС / 100 / 365) × (365 / 12) — в среднем за мес.; до дат погашения = сумма по картам (долг карты в грейсе × (ставка НС / 100 / 365) × дни до дедлайна).</div>' +
      '</details>';
  }

  function openSavingsRateModal() {
    const d = state.data;
    if (!d) return;
    const s = d.savings || {};
    const currentRate = Number(s.rate) || 0;
    const currentProfit = savingsModalProfit(currentRate) || {};
    const currentMonthly = Number(currentProfit.monthly_profit) || 0;
    const currentDebt = Number(currentProfit.total_grace_debt) || 0;
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('info') + ' Ставка НС</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="savings-modal-head">' +
      '<div class="field-hint">Ставка доходности для «Профита от карусели» и расчёта НС. Дробные значения — через точку или запятую.</div>' +
      '<div class="field"><label for="savings-modal-rate">Ставка НС, % годовых</label>' +
      '<input id="savings-modal-rate" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="например, 16,5" value="' +
      esc(currentRate) +
      '"></div>' +
      '<div class="field-hint" id="savings-modal-current">Сейчас: ставка НС ' +
      percentHtml(currentRate) +
      ' → ' +
      nowrapHtml('≈' + fmtMoney(currentMonthly) + '/мес') +
      (currentDebt > 0 ? ' (в грейсе ' + moneyHtml(currentDebt) + ')' : '') +
      '</div>' +
      '</div>' +
      '<div class="savings-results savings-modal-body" id="savings-modal-preview" aria-live="polite"></div>' +
      '<div class="setup-error" id="savings-modal-error"></div>' +
      '<div class="modal-actions savings-modal-actions">' +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="save-savings-rate-modal">' + icon('download') + ' Сохранить</button>' +
      '</div>';
    openModal(html, { modalClass: 'modal-savings' });
    updateSavingsRateModalPreview();
    const input = modalRoot.querySelector('#savings-modal-rate');
    if (input) {
      input.focus();
      try {
        input.select();
      } catch (err) {
        debugLog('openSavingsRateModal', err);
      }
    }
  }

  async function saveSavingsRateModal(btn) {
    if (state.busy) return;
    const input = modalRoot ? modalRoot.querySelector('#savings-modal-rate') : null;
    const errEl = modalRoot ? modalRoot.querySelector('#savings-modal-error') : null;
    const rate = parseSavingsRateValue(input ? input.value : '');
    if (rate == null) {
      const msg = 'Ставка должна быть числом от 0 до 100%';
      if (errEl) errEl.textContent = msg;
      else toast(msg, 'error');
      haptic('error');
      if (input) input.focus();
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', { rate: rate });
      closeModal();
      haptic('success');
      await refresh();
      toast('Ставка НС сохранена');
    } catch (err) {
      haptic('error');
      const msg =
        err && (err.message || err.description)
          ? err.message || err.description
          : 'Не удалось сохранить ставку НС';
      if (modalRoot && modalRoot.querySelector('#savings-modal-error')) {
        const el = modalRoot.querySelector('#savings-modal-error');
        if (el) el.textContent = msg;
        if (btn) btn.disabled = false;
      } else {
        toast('' + msg, 'error');
      }
    } finally {
      state.busy = false;
    }
  }

  return {
    todayMonthKey: todayMonthKey,
    normalizeMonthKey: normalizeMonthKey,
    shiftMonthKey: shiftMonthKey,
    isPreloadedMonth: isPreloadedMonth,
    summarizeTransactionsClient: summarizeTransactionsClient,
    getMonthTransactions: getMonthTransactions,
    getMonthSummary: getMonthSummary,
    loadTransactionsMonth: loadTransactionsMonth,
    setMoneyMonth: setMoneyMonth,
    shiftMoneyMonth: shiftMoneyMonth,
    findAccount: findAccount,
    accountIcon: accountIcon,
    categoryIcon: categoryIcon,
    txSourceLabel: txSourceLabel,
    txBadgeLabel: txBadgeLabel,
    txCardsOptionsHtml: txCardsOptionsHtml,
    txAccountsOptionsHtml: txAccountsOptionsHtml,
    txSourceOptionsHtml: txSourceOptionsHtml,
    txDestinationOptionsHtml: txDestinationOptionsHtml,
    txSourceExcludes: txSourceExcludes,
    txCategoryOptionsHtml: txCategoryOptionsHtml,
    transactionSourceLabel: transactionSourceLabel,
    transactionSourceHint: transactionSourceHint,
    syncTransactionTypeFields: syncTransactionTypeFields,
    syncTransactionOperationTypeField: syncTransactionOperationTypeField,
    syncTransferDestinationForSource: syncTransferDestinationForSource,
    findTransactionById: findTransactionById,
    updateTransactionInCache: updateTransactionInCache,
    openTransactionModal: openTransactionModal,
    openAccountModal: openAccountModal,
    clearMoneyMonthCache: clearMoneyMonthCache,
    submitTransactionForm: submitTransactionForm,
    submitAccountForm: submitAccountForm,
    deleteTransactionAction: deleteTransactionAction,
    deleteAccountAction: deleteAccountAction,
    primarySavingsAccountFromData: primarySavingsAccountFromData,
    savingsSourceInfo: savingsSourceInfo,
    carouselBreakdownHtml: carouselBreakdownHtml,
    renderCarouselProfitCard: renderCarouselProfitCard,
    parseSavingsRateValue: parseSavingsRateValue,
    savingsModalProfit: savingsModalProfit,
    updateSavingsRateModalPreview: updateSavingsRateModalPreview,
    openSavingsRateModal: openSavingsRateModal,
    saveSavingsRateModal: saveSavingsRateModal,
  };
}

