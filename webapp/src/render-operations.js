// Рендер вкладок «Счета», «Операции» (строки .tx-item и сводки) и «Аналитика».
// Модуль не импортирует main.js: зависимости передаются через init-объект
// createOperationsRenderController().

import { esc, fmtMoney, formatDateRu, formatMonthRu, round2 } from './format.js';
import { dateHtml, moneyHtml, nowrapHtml, percentHtml } from './format-ui.js';
import { icon } from './icons.js';

export function createOperationsRenderController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const accountIcon = typeof opts.accountIcon === 'function' ? opts.accountIcon : function () { return ''; };
  const categoryIcon = typeof opts.categoryIcon === 'function' ? opts.categoryIcon : function () { return ''; };
  const txSourceLabel = typeof opts.txSourceLabel === 'function' ? opts.txSourceLabel : function () { return ''; };
  const txBadgeLabel = typeof opts.txBadgeLabel === 'function' ? opts.txBadgeLabel : function () { return ''; };
  const getMonthTransactions = typeof opts.getMonthTransactions === 'function' ? opts.getMonthTransactions : function () { return []; };
  const getMonthSummary = typeof opts.getMonthSummary === 'function' ? opts.getMonthSummary : function () { return null; };
  const summarizeTransactionsClient = typeof opts.summarizeTransactionsClient === 'function' ? opts.summarizeTransactionsClient : function () { return {}; };
  const normalizeMonthKey = typeof opts.normalizeMonthKey === 'function' ? opts.normalizeMonthKey : function (m) { return m; };
  const renderSubscriptionsSection = typeof opts.renderSubscriptionsSection === 'function' ? opts.renderSubscriptionsSection : function () { return ''; };

  function renderMonthNav(target, month) {
    return (
      '<div class="month-nav">' +
      '<button type="button" class="icon-btn month-nav-btn" data-action="shift-money-month" data-target="' +
      esc(target) +
      '" data-delta="-1" aria-label="Предыдущий месяц">‹</button>' +
      '<label class="month-picker">' +
      '<span class="month-display" aria-hidden="true">' +
      icon('calendar') +
      esc(formatMonthRu(month)) +
      '</span>' +
      '<input class="month-input" type="month" data-month-target="' +
      esc(target) +
      '" value="' +
      esc(month) +
      '" aria-label="Выбрать месяц">' +
      '</label>' +
      '<button type="button" class="icon-btn month-nav-btn" data-action="shift-money-month" data-target="' +
      esc(target) +
      '" data-delta="1" aria-label="Следующий месяц">›</button>' +
      '</div>'
    );
  }

  function renderTransactionItem(tx) {
    const isIncome = tx.type === 'income';
    const isTransfer = tx.type === 'transfer';
    const sign = isIncome ? '+' : tx.type === 'expense' ? '−' : '';
    const amountClass = isIncome ? 'income' : tx.type === 'expense' ? 'expense' : 'transfer';
    const merchant = String(tx.merchant || '').trim();
    const note = String(tx.note || '').trim();
    const badge = txBadgeLabel(tx);
    const description = merchant || note || badge || '';
    const title = description || (isTransfer ? 'Перевод' : tx.category || 'Операция');
    const inlineCategory =
      merchant && tx.category && merchant !== tx.category ? tx.category : '';
    const metaParts = [];
    if (tx.category && tx.category !== title) metaParts.push(tx.category);
    if (!isTransfer) {
      const sourceLabel = txSourceLabel(tx);
      if (sourceLabel && sourceLabel !== title) metaParts.push(sourceLabel);
    }
    if (note && note !== title && !metaParts.includes(note)) metaParts.push(tx.note);
    return (
      '<div class="tx-item" role="button" tabindex="0" data-action="edit-transaction" data-id="' +
      esc(String(tx.id)) +
      '" data-month="' +
      esc(String(tx.date || '').slice(0, 7)) +
      '">' +
      '<div class="tx-ico">' +
      categoryIcon(tx.category, tx.type) +
      '</div>' +
      '<div class="tx-main"><div class="tx-title">' +
      esc(title) +
      (inlineCategory ? ' <span class="tx-cat-inline">· ' + esc(inlineCategory) + '</span>' : '') +
      '</div>' +
      (badge && badge !== title ? '<div class="tx-badge">' + esc(badge) + '</div>' : '') +
      (metaParts.some(Boolean)
        ? '<div class="tx-meta">' + esc(metaParts.filter(Boolean).join(' · ')) + '</div>'
        : '') +
      '</div>' +
      '<div class="tx-right"><div class="tx-amount ' +
      amountClass +
      '">' +
      nowrapHtml(sign + fmtMoney(Number(tx.amount) || 0)) +
      '</div>' +
      (tx.receipt_json
        ? '<button type="button" class="icon-btn tx-receipt-btn" data-action="open-receipt" data-id="' +
          esc(String(tx.id)) +
          '" data-month="' +
          esc(String(tx.date || '').slice(0, 7)) +
          '" aria-label="Открыть чек">' + icon('receipt') + '</button>'
        : '') +
      '</div>' +
      '</div>'
    );
  }

  function renderQuickActionsHtml() {
    return (
      '<div class="quick-actions" role="group" aria-label="Быстрое добавление операции">' +
      '<button type="button" class="quick-action-btn quick-action-expense" data-action="add-transaction" data-type="expense" aria-label="Добавить расход">− Расход</button>' +
      '<button type="button" class="quick-action-btn quick-action-income" data-action="add-transaction" data-type="income" aria-label="Добавить доход">+ Доход</button>' +
      '<button type="button" class="quick-action-btn quick-action-transfer" data-action="add-transaction" data-type="transfer" aria-label="Добавить перевод">' + icon('swap') + ' Перевод</button>' +
      '</div>'
    );
  }

  function renderTransactionsListHtml(list) {
    if (!list.length) {
      return (
        '<div class="section-card"><div class="section-subtitle" style="margin:0">За этот месяц операций пока нет. Нажмите «− Расход», «+ Доход» или «Перевод», чтобы добавить операцию.</div></div>'
      );
    }
    const groups = new Map();
    list.forEach(function (tx) {
      const date = String(tx.date || '').slice(0, 10) || '—';
      if (!groups.has(date)) groups.set(date, []);
      groups.get(date).push(tx);
    });
    return Array.from(groups.entries())
      .sort(function (a, b) {
        return a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0;
      })
      .map(function (entry) {
        return (
          '<div class="tx-day"><div class="tx-day-title">' +
          dateHtml(formatDateRu(entry[0])) +
          '</div><div class="tx-list">' +
          entry[1].map(renderTransactionItem).join('') +
          '</div></div>'
        );
      })
      .join('');
  }

  function renderOperationsHtml() {
    const month = normalizeMonthKey(state.operationsMonth);
    state.operationsMonth = month;
    const list = getMonthTransactions(month);
    const loading = list === null;
    const summary = getMonthSummary(month) || summarizeTransactionsClient([]);
    const body = loading
      ? '<div class="loader"><div class="spinner"></div><div>Загрузка операций…</div></div>'
      : renderTransactionsListHtml(list || []);
    return (
      '<div class="money-topbar">' +
      renderMonthNav('operations', month) +
      renderQuickActionsHtml() +
      '</div>' +
      '<div class="money-summary-grid">' +
      '<div class="money-stat income"><span>Доходы</span><b>' +
      moneyHtml(summary.income) +
      '</b></div>' +
      '<div class="money-stat expense"><span>Расходы</span><b>' +
      moneyHtml(summary.expense) +
      '</b></div>' +
      '<div class="money-stat ' +
      (summary.net >= 0 ? 'income' : 'expense') +
      '"><span>Итого за месяц</span><b>' +
      nowrapHtml((summary.net >= 0 ? '+' : '−') + fmtMoney(Math.abs(summary.net))) +
      '</b></div>' +
      '</div>' +
      '<div class="money-hint">' +
      esc(formatMonthRu(month)) +
      ' · операций: ' +
      esc(summary.count) +
      '. Расход с кредитной карты увеличивает её долг, расход со счёта — уменьшает баланс; переводы двигают деньги между счетами и картами.</div>' +
      body
    );
  }

  function renderAccountsHtml() {
    const d = state.data;
    const accounts = Array.isArray(d.accounts) ? d.accounts : [];
    const total = round2(
      accounts.reduce(function (sum, a) {
        return sum + (Number(a.balance) || 0);
      }, 0),
    );
    const primary = accounts.find(function (a) {
      return a && a.type === 'savings' && a.is_primary_savings;
    });
    const items = accounts
      .map(function (a) {
        return (
          '<div class="account-card">' +
          '<div class="account-main"><div class="account-ico">' +
          accountIcon(a.type) +
          '</div><div class="account-info"><div class="account-name">' +
          esc(a.name) +
          (a.is_primary_savings
            ? ' <span class="account-badge">основной НС</span>'
            : '') +
          '</div><div class="account-type">' +
          esc(a.type_label || a.type) +
          ' · RUB</div></div></div>' +
          '<div class="account-footer"><div class="account-balance' +
          (Number(a.balance) < 0 ? ' negative' : '') +
          '">' +
          moneyHtml(Number(a.balance) || 0) +
          '</div><div class="account-actions">' +
          '<button type="button" class="btn btn-ghost account-btn" data-action="edit-account" data-id="' +
          esc(a.id) +
          '" aria-label="Редактировать счёт">' + icon('edit') + '</button>' +
          '<button type="button" class="btn btn-ghost danger account-btn" data-action="delete-account" data-id="' +
          esc(a.id) +
          '" aria-label="Удалить счёт">' + icon('trash') + '</button>' +
          '</div></div></div>'
        );
      })
      .join('');
    return (
      '<div class="money-topbar">' +
      '<div class="money-topbar-title">' + icon('bank') + ' Счета</div>' +
      '<button type="button" class="payments-quick-btn" data-action="add-account">+ Счёт</button>' +
      '</div>' +
      '<div class="money-summary-grid">' +
      '<div class="money-stat"><span>Всего на счетах</span><b>' +
      moneyHtml(total) +
      '</b></div>' +
      '<div class="money-stat"><span>Счетов</span><b>' +
      accounts.length +
      '</b></div>' +
      '<div class="money-stat"><span>Основной НС</span><b>' +
      (primary ? esc(primary.name) : 'не выбран') +
      '</b></div>' +
      '</div>' +
      '<div class="money-hint">Дебетовые карты, наличные и накопительные счета. Основной накопительный счёт используется в расчёте кассового разрыва Круглик.</div>' +
      (accounts.length
        ? '<div class="accounts-list">' + items + '</div>'
        : '<div class="section-card"><div class="section-subtitle" style="margin:0">Счетов пока нет. Добавьте дебетовую карту, наличные или накопительный счёт.</div></div>')
    );
  }

  function categoryBreakdownHtml(title, cats, total, kind) {
    const list = Array.isArray(cats) ? cats : [];
    if (!list.length) return '';
    const max = Math.max.apply(
      null,
      list.map(function (c) {
        return Number(c.amount) || 0;
      }).concat([1]),
    );
    return (
      '<div class="section-card category-card"><div class="section-title">' +
      esc(title) +
      '</div>' +
      list
        .map(function (c) {
          const amount = Number(c.amount) || 0;
          const pct = total > 0 ? Math.round((amount / total) * 100) : 0;
          const width = Math.max(3, Math.round((amount / max) * 100));
          return (
            '<div class="cat-row"><div class="cat-head"><span class="cat-name">' +
            categoryIcon(c.category, kind) +
            ' ' +
            esc(c.category) +
            '</span><span class="cat-amount">' +
            moneyHtml(amount) +
            ' · ' +
            percentHtml(pct) +
            '</span></div>' +
            '<div class="cat-bar"><span class="cat-fill ' +
            (kind === 'income' ? 'income' : 'expense') +
            '" style="width:' +
            width +
            '%"></span></div></div>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  function renderAnalyticsHtml() {
    const month = normalizeMonthKey(state.analyticsMonth);
    state.analyticsMonth = month;
    const list = getMonthTransactions(month);
    const loading = list === null;
    const summary = getMonthSummary(month) || summarizeTransactionsClient([]);
    let analysisBody = '<div class="loader"><div class="spinner"></div><div>Загрузка аналитики…</div></div>';
    if (!loading) {
      const hasData = summary.income > 0 || summary.expense > 0;
      analysisBody =
        '<div class="money-summary-grid">' +
        '<div class="money-stat income"><span>Доходы</span><b>' +
        moneyHtml(summary.income) +
        '</b></div>' +
        '<div class="money-stat expense"><span>Расходы</span><b>' +
        moneyHtml(summary.expense) +
        '</b></div>' +
        '<div class="money-stat ' +
        (summary.net >= 0 ? 'income' : 'expense') +
        '"><span>Баланс месяца</span><b>' +
        nowrapHtml((summary.net >= 0 ? '+' : '−') + fmtMoney(Math.abs(summary.net))) +
        '</b></div>' +
        '</div>' +
        (hasData
          ? categoryBreakdownHtml(
              'Расходы по категориям',
              summary.expense_by_category,
              summary.expense,
              'expense',
            ) +
            categoryBreakdownHtml(
              'Доходы по категориям',
              summary.income_by_category,
              summary.income,
              'income',
            )
          : '<div class="section-card"><div class="section-subtitle" style="margin:0">За ' +
            esc(formatMonthRu(month)) +
            ' пока нет доходов и расходов.</div><button type="button" class="btn btn-ghost" data-action="add-transaction" data-type="expense">Добавить расход</button></div>');
    }
    return (
      '<div class="money-topbar">' +
      renderMonthNav('analytics', month) +
      renderQuickActionsHtml() +
      '</div>' +
      analysisBody +
      renderSubscriptionsSection({ showAdd: true })
    );
  }

  return {
    renderMonthNav: renderMonthNav,
    renderTransactionItem: renderTransactionItem,
    renderQuickActionsHtml: renderQuickActionsHtml,
    renderTransactionsListHtml: renderTransactionsListHtml,
    renderOperationsHtml: renderOperationsHtml,
    renderAccountsHtml: renderAccountsHtml,
    categoryBreakdownHtml: categoryBreakdownHtml,
    renderAnalyticsHtml: renderAnalyticsHtml,
  };
}
