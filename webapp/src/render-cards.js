// Рендер вкладки «Карты», подписок, долга, календаря и таймлайна.
// Модуль не импортирует main.js: зависимости передаются через init-объект
// createCardsRenderController().

import { CARD_TEMPLATES, filterSubscriptionTemplates } from './constants.js';
import { getCardTariff } from '../../tgcloud/lib/tariffs.js';
import {
  esc,
  fmtMoney,
  fmtNumber,
  formatCurrencyAmount,
  formatDateRu,
  formatDateTimeMsk,
  formatMonthRu,
  formatCardName,
  daysBetweenClient,
  h,
  normalizeCurrency,
  round2,
} from './format.js';
import {
  currencyHtml,
  currencyTotalsHtml,
  dateHtml,
  moneyHtml,
  moneyText,
  nbspText,
  nowrapHtml,
  percentHtml,
  percentText,
  wrapNumericUnits,
} from './format-ui.js';
import { icon } from './icons.js';
import {
  computeSubscriptionMetrics,
  formatMonthlyCurrencyTotals,
  normalizeSubscriptionSort,
  sortSubscriptionsForDisplay,
  subscriptionMonthlyNative,
  subscriptionMonthlyNote,
  subscriptionPriceLabel,
} from './subscriptions.js';
import { filterIcsEvents, icsScopeCounts } from '../../tgcloud/lib/ics.js';
import { computeFixedNextStatement } from '../../tgcloud/lib/dates.js';
import { calculateCarouselProfit, graceExtensionDueDate } from '../../tgcloud/lib/picker.js';
import {
  calculateSavingsProjection,
  isSavingsSettingsDirty,
  resolveSavingsBalance,
} from '../../tgcloud/lib/savings.js';

function normalizeBankText(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

function explicitCardBank(card) {
  const c = card && typeof card === 'object' ? card : {};
  const candidates = [c.bank, c.bank_name, c.bank_label];
  for (let i = 0; i < candidates.length; i++) {
    const value = candidates[i];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function templateBankLabel(tpl) {
  if (!tpl) return '';
  const label = String(tpl.label || '').trim();
  if (!label) return '';
  return label.split('·')[0].trim();
}

function templateBankForCard(card) {
  const c = card && typeof card === 'object' ? card : {};
  const templateKey = String(c.template_key || c.template || '').trim();
  if (templateKey) {
    const byKey = CARD_TEMPLATES.find(function (tpl) {
      return tpl && tpl.key === templateKey;
    });
    if (byKey) return templateBankLabel(byKey);
  }
  const name = normalizeBankText(c.name);
  if (!name) return '';
  const exact = CARD_TEMPLATES.find(function (tpl) {
    return tpl && tpl.card && normalizeBankText(tpl.card.name) === name;
  });
  if (exact) return templateBankLabel(exact);
  const prefix = CARD_TEMPLATES.find(function (tpl) {
    const tplName = tpl && tpl.card ? normalizeBankText(tpl.card.name) : '';
    if (!tplName) return false;
    return name.indexOf(tplName + ' ') === 0 || tplName.indexOf(name + ' ') === 0;
  });
  return prefix ? templateBankLabel(prefix) : '';
}

/** Банк карточки: явное поле bank / шаблон / автоопределение по названию. */
export function resolveCardBank(card) {
  const explicit = explicitCardBank(card);
  if (explicit) return explicit;
  const name = card && card.name != null ? String(card.name).trim() : '';
  const tariff = getCardTariff(name);
  if (tariff && tariff.key && tariff.key !== 'other' && tariff.label) return tariff.label;
  const fromTemplate = templateBankForCard(card);
  if (fromTemplate) return fromTemplate;
  return tariff && tariff.label ? tariff.label : 'Другие банки';
}

export function createCardsRenderController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const modalRoot = opts.modalRoot || null;
  const getAppMode =
    typeof opts.getAppMode === 'function' ? opts.getAppMode : function () { return 'telegram'; };
  const todayStr = typeof opts.todayStr === 'function' ? opts.todayStr : function () { return ''; };
  const ownersList = typeof opts.ownersList === 'function' ? opts.ownersList : function () { return []; };
  const isTrancheCardType =
    typeof opts.isTrancheCardType === 'function' ? opts.isTrancheCardType : function () { return false; };
  const normalizePaymentsView =
    typeof opts.normalizePaymentsView === 'function'
      ? opts.normalizePaymentsView
      : function (v) { return v === 'cards' || v === 'subs' ? v : 'all'; };
  const parseSavingsRateValue =
    typeof opts.parseSavingsRateValue === 'function'
      ? opts.parseSavingsRateValue
      : function () { return null; };
  const renderCarouselProfitCard =
    typeof opts.renderCarouselProfitCard === 'function'
      ? opts.renderCarouselProfitCard
      : function () { return ''; };
  const sumForFilter =
    typeof opts.sumForFilter === 'function' ? opts.sumForFilter : function () { return 0; };

  function subscriptionTemplatePriceLabel(tpl) {
    const amount = formatCurrencyAmount(tpl && tpl.amount, tpl && tpl.currency);
    if (tpl && tpl.period === 'yearly') {
      const monthly = subscriptionMonthlyNative(tpl);
      return (
        amount +
        '/год' +
        (monthly !== null ? ' · ≈ ' + formatCurrencyAmount(monthly, tpl.currency) + '/мес' : '')
      );
    }
    if (tpl && tpl.period === 'days') {
      return amount + '/' + (Number(tpl.period_days) || 30) + ' дн.';
    }
    return amount + '/мес';
  }

  function subscriptionTemplateItemsHtml(list) {
    return list
      .map(function (tpl) {
        return (
          '<button type="button" class="subscription-template-item" data-modal-action="pick-subscription-template" data-key="' +
          esc(tpl.key) +
          '"><span class="subscription-template-main"><b>' +
          esc(tpl.label || tpl.name || '') +
          '</b><span class="subscription-template-category">' +
          esc(tpl.category || '') +
          '</span></span><span class="subscription-template-price">' +
          wrapNumericUnits(subscriptionTemplatePriceLabel(tpl)) +
          '</span></button>'
        );
      })
      .join('');
  }

  function renderSubscriptionTemplateList() {
    const listEl = modalRoot.querySelector('#subscription-template-list');
    if (!listEl) return;
    const list = filterSubscriptionTemplates(state.subscriptionQuery);
    if (list.length) {
      listEl.innerHTML = subscriptionTemplateItemsHtml(list);
    } else {
      listEl.innerHTML =
        '<div class="template-empty">' +
        '<div class="template-empty-title">Ничего не найдено</div>' +
        '<div class="template-empty-hint">Попробуйте изменить запрос или создайте «Свою подписку».</div>' +
        '<button type="button" class="btn btn-ghost" data-modal-action="reset-subscription-search">Сбросить поиск</button>' +
        '</div>';
    }
    const clearBtn = modalRoot.querySelector('[data-modal-action="clear-subscription-search"]');
    if (clearBtn) {
      const hasQuery = Boolean(String(state.subscriptionQuery || '').trim());
      clearBtn.hidden = !hasQuery;
      clearBtn.classList.toggle('hidden', !hasQuery);
    }
  }

  function renderSubscriptionItem(s) {
    const trial = Boolean(s.is_trial);
    const paused = Boolean(s.paused);
    const longTerm = Boolean(s.long_term);
    const date = s.next_date ? formatDateRu(s.next_date) : '—';
    const priceLabel = subscriptionPriceLabel(s);
    const monthlyNote = subscriptionMonthlyNote(s);
    let badge = '';
    if (trial) {
      badge = '<span class="subscription-badge subscription-badge-trial">Триал</span>';
    } else if (longTerm) {
      badge = '<span class="subscription-badge subscription-badge-long">Оплачено надолго</span>';
    }
    const pausedBadge = paused
      ? '<span class="subscription-badge subscription-badge-paused">На паузе</span>'
      : '';
    const cardBadge =
      s.card_id && s.card_name
        ? '<span class="subscription-badge subscription-badge-card">' +
          esc(formatCardName(s.card_name)) +
          '</span>'
        : '';
    const badges = [badge, pausedBadge, cardBadge].filter(Boolean).join('');
    const advanceLabel = trial
      ? 'Триал завершён / Перевести в платную'
      : 'Оплачено / Следующий период';
    const subSpan =
      s.period === 'yearly'
        ? 365
        : s.period === 'days'
          ? Math.max(1, Number(s.period_days) || 30)
          : 30;
    const subDaysLeft =
      s.days_left != null && Number.isFinite(Number(s.days_left))
        ? Math.max(0, Math.round(Number(s.days_left)))
        : null;
    const hideSubRuler = subDaysLeft != null && subDaysLeft > 365;
    const subLeft = s.paused ? 0 : subDaysLeft != null ? subDaysLeft : subSpan;
    const subElapsed = Math.max(
      0,
      Math.min(subSpan, subSpan - Math.min(subLeft, subSpan)),
    );
    const subPct = s.paused ? 0 : Math.round((subElapsed / Math.max(subSpan, 1)) * 100);
    const subRulerRight = rulerEdgeLabel(
      subSpan,
      subLeft,
      !s.paused && subDaysLeft != null,
    );
    const subRuler = hideSubRuler
      ? ''
      : '<div class="grace-ruler-wrap grace-ruler-wrap--sub"><span class="grace-ruler-edge">' +
        nowrapHtml('0 дн.') +
        '</span>' +
        graceRulerHtml(subPct, 'grace-ruler--sub') +
        '<span class="grace-ruler-edge">' +
        subRulerRight +
        '</span></div>';
    return (
      '<article class="subscription-item' +
      (paused ? ' paused' : '') +
      (trial ? ' trial' : '') +
      '" data-subscription-id="' +
      esc(s.id) +
      '">' +
      '<div class="subscription-head">' +
      '<div class="subscription-name">' +
      esc(s.name) +
      (s.owner_label
        ? '<span class="card-owner">' + esc(s.owner_label) + '</span>'
        : '') +
      '</div>' +
      '<button type="button" class="subscription-menu-btn" data-action="toggle-subscription-menu" data-id="' +
      esc(s.id) +
      '" aria-label="Действия с подпиской" aria-expanded="false">•••</button>' +
      '</div>' +
      (badges ? '<div class="subscription-badges">' + badges + '</div>' : '') +
      subRuler +
      '<div class="subscription-next-charge">Следующее списание: ' +
      dateHtml(date) +
      ' ' +
      nowrapHtml(esc('• ' + priceLabel)) +
      '</div>' +
      (monthlyNote
        ? '<div class="subscription-monthly">' +
          (trial ? 'После триала ' : '') +
          wrapNumericUnits(monthlyNote) +
          '</div>'
        : '') +
      '<div class="subscription-meta">Напомнить за ' +
      nowrapHtml(esc(s.remind_days) + ' дн.') +
      '</div>' +
      '<div class="subscription-menu hidden" data-subscription-menu="' +
      esc(s.id) +
      '">' +
      '<button type="button" class="subscription-menu-item" data-action="toggle-subscription-paused" data-id="' +
      esc(s.id) +
      '">' +
      (paused ? icon('play') + 'Возобновить' : icon('clock') + 'На паузу') +
      '</button>' +
      '<button type="button" class="subscription-menu-item" data-action="edit-subscription" data-id="' +
      esc(s.id) +
      '">' + icon('edit') + ' Изменить</button>' +
      '<button type="button" class="subscription-menu-item danger" data-action="delete-subscription" data-id="' +
      esc(s.id) +
      '">' + icon('trash') + ' Удалить</button>' +
      '</div>' +
      '<div class="subscription-actions">' +
      '<button type="button" class="btn btn-ghost subscription-advance-btn" data-action="advance-subscription" data-id="' +
      esc(s.id) +
      '">' +
      esc(advanceLabel) +
      '</button>' +
      '</div>' +
      '</article>'
    );
  }

  function subscriptionStatsOf(d) {
    const data = d || {};
    const list = Array.isArray(data.subscriptions) ? data.subscriptions.slice() : [];
    const summary = data.subscription_summary || {};
    const activeCount =
      summary.active_count != null
        ? summary.active_count
        : list.filter(function (s) {
            return !s.paused && !s.is_trial;
          }).length;
    const trialCount =
      summary.trial_count != null
        ? summary.trial_count
        : list.filter(function (s) {
            return !s.paused && s.is_trial;
          }).length;
    const pausedCount =
      summary.paused_count != null
        ? summary.paused_count
        : list.filter(function (s) {
            return Boolean(s.paused);
          }).length;
    const longTermList = list.filter(function (s) {
      return !s.paused && !s.is_trial && s.long_term;
    });
    const longTermCount =
      summary.long_term_count != null ? summary.long_term_count : longTermList.length;
    function addCurrencyTotal(map, currency, value) {
      const code = normalizeCurrency(currency);
      const num = Number(value) || 0;
      map[code] = round2((Number(map[code]) || 0) + num);
    }
    const monthlyLoadByCurrency = {};
    if (summary.monthly_load_by_currency && typeof summary.monthly_load_by_currency === 'object') {
      Object.keys(summary.monthly_load_by_currency).forEach(function (code) {
        addCurrencyTotal(monthlyLoadByCurrency, code, summary.monthly_load_by_currency[code]);
      });
    } else if (summary.monthly_load != null) {
      addCurrencyTotal(monthlyLoadByCurrency, 'RUB', summary.monthly_load);
    } else {
      list.forEach(function (s) {
        if (!s.paused && !s.is_trial && !s.long_term) {
          addCurrencyTotal(monthlyLoadByCurrency, s.currency, s.monthly_load_contribution);
        }
      });
    }
    const longTermByCurrency = {};
    if (
      summary.long_term_total_by_currency &&
      typeof summary.long_term_total_by_currency === 'object'
    ) {
      Object.keys(summary.long_term_total_by_currency).forEach(function (code) {
        addCurrencyTotal(longTermByCurrency, code, summary.long_term_total_by_currency[code]);
      });
    } else if (summary.long_term_total != null) {
      addCurrencyTotal(longTermByCurrency, 'RUB', summary.long_term_total);
    } else {
      longTermList.forEach(function (s) {
        addCurrencyTotal(longTermByCurrency, s.currency, s.amount);
      });
    }
    const longTermMonthlyByCurrency = {};
    longTermList.forEach(function (s) {
      const monthly =
        s.monthly_equivalent != null
          ? Number(s.monthly_equivalent)
          : subscriptionMonthlyNative(s);
      if (Number.isFinite(monthly)) {
        addCurrencyTotal(longTermMonthlyByCurrency, s.currency, monthly);
      }
    });
    return {
      list: list,
      total: summary.total != null ? summary.total : list.length,
      activeCount: activeCount,
      trialCount: trialCount,
      pausedCount: pausedCount,
      longTermCount: longTermCount,
      monthlyLoadByCurrency: monthlyLoadByCurrency,
      longTermByCurrency: longTermByCurrency,
      longTermMonthlyByCurrency: longTermMonthlyByCurrency,
    };
  }

  function rulerEdgeLabel(totalDays, leftDays, showLeft) {
    const total = Math.max(0, Math.round(Number(totalDays) || 0));
    if (!showLeft) return nowrapHtml(esc(total) + ' дн.');
    const left = Math.max(0, Math.round(Number(leftDays) || 0));
    return nowrapHtml(
      esc(total) + ' дн. · ост. ' + esc(left) + ' дн.',
    );
  }

  function renderSubscriptionsCompactSummary() {
    const d = state.data || {};
    const stats = subscriptionStatsOf(d);
    const rates = state.cbrRates && state.cbrRates.rates ? state.cbrRates.rates : {};
    const metrics = computeSubscriptionMetrics(stats.list, rates);
    return (
      '<section class="section-card subscriptions-compact-summary" id="subscriptions-compact-summary" aria-label="Сводка подписок">' +
      '<div class="subscriptions-title-row">' +
      '<div class="section-title">' + icon('repeat') + ' Подписки</div>' +
      '<button type="button" class="subscriptions-add-btn" data-action="set-payments-view" data-view="subs">Все подписки</button>' +
      '</div>' +
      '<div class="subscription-metrics" id="subscriptions-summary">' +
      '<div class="subscription-metric"><span>В год</span><b>' +
      wrapNumericUnits(metrics.annualText) +
      '</b></div>' +
      '<div class="subscription-metric"><span>В среднем в месяц</span><b>' +
      wrapNumericUnits(metrics.monthlyText) +
      '</b></div>' +
      '<div class="subscription-metric"><span>Ближайшее списание</span><b>' +
      wrapNumericUnits(
        metrics.nearest ? formatDateRu(metrics.nearest.next_date) : '—',
      ) +
      '</b></div>' +
      '</div>' +
      '</section>'
    );
  }

  function renderSubscriptionsSection(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const d = state.data || {};
    const stats = subscriptionStatsOf(d);
    const rates = state.cbrRates && state.cbrRates.rates ? state.cbrRates.rates : {};
    const sortMode = normalizeSubscriptionSort(state.subscriptionSort);
    const metrics = computeSubscriptionMetrics(stats.list, rates);
    const sorted = sortSubscriptionsForDisplay(stats.list, sortMode, rates);
    const pausedList = sorted.filter(function (s) {
      return Boolean(s.paused);
    });
    const activeList = sorted.filter(function (s) {
      return !s.paused;
    });
    const longList = activeList.filter(function (s) {
      return Boolean(s.long_term);
    });
    const mainList = activeList.filter(function (s) {
      return !s.long_term;
    });
    let itemsHtml = mainList.map(renderSubscriptionItem).join('');
    if (longList.length) {
      itemsHtml +=
        '<div class="subscription-long-term"><div class="subscription-long-term-title">Оплачено надолго · ' +
        longList.length +
        '</div>' +
        longList.map(renderSubscriptionItem).join('') +
        '</div>';
    }
    if (pausedList.length) {
      itemsHtml +=
        '<div class="subscription-paused-group"><div class="subscription-paused-title">На паузе · ' +
        pausedList.length +
        '</div>' +
        pausedList.map(renderSubscriptionItem).join('') +
        '</div>';
    }
    if (!stats.list.length) {
      itemsHtml =
        '<div class="subscription-empty">Подписок пока нет — нажмите «+ Подписка» сверху и выберите сервис из каталога.</div>';
    }
    const sortLabel = sortMode === 'amount' ? 'По сумме' : 'По дате';
    const sortIcon = sortMode === 'amount' ? icon('wallet') : icon('calendar');
    const showAdd = Boolean(opts.showAdd);
    return (
      '<section class="subscriptions-section" id="subscriptions-section" aria-label="Подписки и регулярные платежи">' +
      '<div class="subscriptions-head">' +
      '<div class="subscriptions-title-row">' +
      '<div class="section-title">' + icon('repeat') + ' Подписки</div>' +
      '<div class="subscriptions-head-actions">' +
      '<button type="button" class="subscriptions-sort-btn" data-action="toggle-subscriptions-sort" aria-label="Сортировка подписок: ' +
      esc(sortLabel) +
      '" title="Сортировка: ' +
      esc(sortLabel) +
      '">' +
      sortIcon + ' ' + esc(sortLabel) +
      '</button>' +
      (showAdd
        ? '<button type="button" class="subscriptions-add-btn" data-action="add-subscription">+ Подписка</button>'
        : '') +
      '</div>' +
      '</div>' +
      '<div class="subscription-metrics" id="subscriptions-summary">' +
      '<div class="subscription-metric"><span>В год</span><b>' +
      wrapNumericUnits(metrics.annualText) +
      '</b></div>' +
      '<div class="subscription-metric"><span>В среднем в месяц</span><b>' +
      wrapNumericUnits(metrics.monthlyText) +
      '</b></div>' +
      '<div class="subscription-metric"><span>Ближайшее списание</span><b>' +
      wrapNumericUnits(metrics.nearestText) +
      '</b></div>' +
      '</div>' +
      '</div>' +
      itemsHtml +
      '</section>'
    );
  }

  function renderPaymentsViewSwitch(view) {
    const views = [
      ['all', 'Все'],
      ['cards', 'Карты'],
      ['subs', 'Подписки'],
    ];
    return (
      '<div class="payments-view-switch" role="group" aria-label="Что показывать">' +
      views
        .map(function (item) {
          const active = view === item[0];
          return (
            '<button type="button" class="payments-view-btn' +
            (active ? ' active' : '') +
            '" data-action="set-payments-view" data-view="' +
            item[0] +
            '" aria-pressed="' +
            (active ? 'true' : 'false') +
            '">' +
            item[1] +
            '</button>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  function renderPaymentsTopbar(view) {
    const showCards = view !== 'subs';
    const showSubs = view !== 'cards';
    return (
      '<div class="payments-topbar">' +
      renderPaymentsViewSwitch(view) +
      '<div class="payments-quick-add">' +
      (showCards
        ? '<button type="button" class="payments-quick-btn" data-action="add-card" aria-label="Добавить карту">+ Карта</button>'
        : '') +
      (showSubs
        ? '<button type="button" class="payments-quick-btn" data-action="add-subscription" aria-label="Добавить подписку">+ Подписка</button>'
        : '') +
      '</div>' +
      '<button type="button" class="payments-picker-btn" data-action="open-payment-picker">' + icon('card') + ' Какой картой платить сегодня?</button>' +
      '</div>'
    );
  }

  function collectBankOptions(ownerKey, view) {
    if (view === 'subs') return [];
    const cards = (state.data && state.data.cards) || [];
    const seen = {};
    const names = [];
    cards.forEach(function (c) {
      if (ownerKey !== 'all' && c.owner !== ownerKey) return;
      const bank = resolveCardBank(c);
      if (!bank || seen[bank]) return;
      seen[bank] = true;
      names.push(bank);
    });
    names.sort(function (a, b) {
      return a.localeCompare(b, 'ru');
    });
    return names;
  }

  function renderPaymentsHtml() {
    const d = state.data;
    const cards = d.cards || [];
    const view = normalizePaymentsView(state.paymentsView);
    const showCards = view !== 'subs';
    const query = state.searchQuery.trim().toLowerCase();
    const bankOptions = collectBankOptions(state.ownerFilter, view);
    const bankFilterOpen =
      state.bankFilterOpen &&
      state.ownerFilter !== 'all' &&
      bankOptions.length > 0;
    const selectedBank =
      state.selectedBank && bankOptions.indexOf(state.selectedBank) >= 0
        ? state.selectedBank
        : null;
    let filtered =
      state.ownerFilter === 'all'
        ? cards.slice()
        : cards.filter(function (c) {
            return c.owner === state.ownerFilter;
          });
    if (selectedBank) {
      filtered = filtered.filter(function (c) {
        return resolveCardBank(c) === selectedBank;
      });
    }
    if (state.urgentOnly) {
      filtered = filtered.filter(function (c) {
        return c.active && c.days_left != null && c.days_left <= 2;
      });
    }
    if (query) {
      filtered = filtered.filter(function (c) {
        const hay = [
          c.name,
          formatCardName(c.name),
          resolveCardBank(c),
          c.type_label,
          c.owner_label,
          c.note || '',
          c.type,
        ]
          .join(' ')
          .toLowerCase();
        return hay.indexOf(query) >= 0;
      });
    }
    const chips = [{ key: 'all', label: 'Все' }]
      .concat(ownersList())
      .map(function (o) {
        const sum = sumForFilter(o.key);
        const active = state.ownerFilter === o.key ? ' active' : '';
        const concreteActive = o.key !== 'all' && state.ownerFilter === o.key;
        const isOpen = concreteActive && bankFilterOpen;
        return (
          '<button type="button" class="owner-chip' +
          active +
          '" data-action="set-owner" data-owner="' +
          o.key +
          '" aria-pressed="' +
          (state.ownerFilter === o.key ? 'true' : 'false') +
          '"' +
          (o.key === 'all'
            ? ''
            : ' aria-expanded="' + (isOpen ? 'true' : 'false') + '"') +
          '><span class="owner-chip-label"><span class="owner-chip-name">' +
          esc(o.label) +
          '</span>' +
          (concreteActive
            ? '<span class="owner-chip-caret" aria-hidden="true">' +
              (isOpen ? '▴' : '▾') +
              '</span>'
            : '') +
          '</span><span class="chip-sum">' +
          moneyHtml(sum) +
          '</span></button>'
        );
      })
      .join('');

    let bankFilterHtml = '';
    if (bankFilterOpen) {
      bankFilterHtml =
        '<div class="bank-filter" id="bank-filter" role="group" aria-label="Фильтр по банку">' +
        '<button type="button" class="bank-chip' +
        (selectedBank ? '' : ' active') +
        '" data-action="set-bank" data-bank="" aria-pressed="' +
        (selectedBank ? 'false' : 'true') +
        '">Все банки</button>' +
        bankOptions
          .map(function (bank) {
            const active = selectedBank === bank;
            return (
              '<button type="button" class="bank-chip' +
              (active ? ' active' : '') +
              '" data-action="set-bank" data-bank="' +
              esc(bank) +
              '" aria-pressed="' +
              (active ? 'true' : 'false') +
              '">' +
              esc(bank) +
              '</button>'
            );
          })
          .join('') +
        '</div>';
    }

    const activeCards = filtered.filter(function (c) {
      return c.active;
    });
    const inactiveCards = filtered.filter(function (c) {
      return !c.active;
    });
    let cardsHtml = '';
    if (!filtered.length) {
      const hasFilter =
        Boolean(query) ||
        state.urgentOnly ||
        Boolean(selectedBank) ||
        state.ownerFilter !== 'all';
      cardsHtml = hasFilter
        ? '<div class="section-card"><div class="section-subtitle" style="margin:0">Карт по выбранному фильтру нет. Сбросьте поиск или выберите другой банк.</div></div>'
        : '<div class="section-card"><div class="section-subtitle" style="margin:0">Карт пока нет. Нажмите «+ Карта» сверху — можно выбрать шаблон (Альфа, ВТБ, WB Кэш, Сбер, Т-Банк, Кубышка, Сплит) или создать пустую карту.</div></div>';
    } else {
      if (activeCards.length) {
        cardsHtml += activeCards.map(renderCardHtml).join('');
      } else {
        cardsHtml +=
          '<div class="section-card"><div class="section-subtitle" style="margin:0">Активных карт по фильтру нет.</div></div>';
      }
      if (inactiveCards.length) {
        cardsHtml +=
          '<details class="inactive-section"><summary>Неактивные / без долга (' +
          inactiveCards.length +
          ')</summary><div class="inactive-list">' +
          inactiveCards.map(renderCardHtml).join('') +
          '</div></details>';
      }
    }

    let cardsPart = '';
    if (showCards) {
      cardsPart =
        '<div class="payments-tools">' +
        '<input id="card-search" class="search-input" type="search" autocomplete="off" aria-label="Поиск карты, банка, владельца" placeholder="Поиск" value="' +
        esc(state.searchQuery) +
        '">' +
        '<button type="button" class="urgent-toggle' +
        (state.urgentOnly ? ' active' : '') +
        '" data-action="toggle-urgent" aria-pressed="' +
        (state.urgentOnly ? 'true' : 'false') +
        '">' + icon('info') + ' ≤2 дн.</button>' +
        '</div>' +
        '<div class="owner-filter">' +
        chips +
        '</div>' +
        bankFilterHtml +
        '<div class="cards-grid">' +
        cardsHtml +
        '</div>';
    }

    return (
      renderPaymentsTopbar(view) +
      renderCarouselProfitCard(d) +
      cardsPart +
      (view === 'subs'
        ? renderSubscriptionsSection({ showAdd: false })
        : view === 'all'
          ? renderSubscriptionsCompactSummary()
          : '')
    );
  }

  function renderItemsDetails(card) {
    if (!Array.isArray(card.next_items) || !card.next_items.length) return '';
    const label = isTrancheCardType(card.type) ? 'Транши' : 'График списаний';
    const rows = card.next_items
      .map(function (item) {
        return (
          '<li><span>' +
          dateHtml(formatDateRu(item.date)) +
          '</span><b>' +
          moneyHtml(item.amount) +
          '</b></li>'
        );
      })
      .join('');
    return (
      '<details><summary>' +
      label +
      ' · ' +
      card.next_items.length +
      '</summary><ul class="items-list">' +
      rows +
      '</ul></details>'
    );
  }

  function graceRulerHtml(progress, modifier, marks) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
    const pins = Array.isArray(marks)
      ? marks
          .map(function (m) {
            const p = Math.max(0, Math.min(100, Math.round(Number(m) || 0)));
            return '<span class="grace-ruler-pin" style="left:' + p + '%"></span>';
          })
          .join('')
      : '';
    return (
      '<span class="grace-ruler' +
      (modifier ? ' ' + modifier : '') +
      '" aria-hidden="true" style="--ruler-pos:' +
      pct +
      '%"><span class="grace-ruler-fill"></span><span class="grace-ruler-mark"></span>' +
      pins +
      '</span>'
    );
  }

  function renderCardHtml(c) {
    const dueText = c.due_date_effective
      ? formatDateRu(c.due_date_effective)
      : 'Нет даты';
    const actualLine = c.actual_due_date
      ? '<div class="actual-due">Факт. срок банка: ' +
        wrapNumericUnits(c.actual_due_date_label || formatDateRu(c.actual_due_date)) +
        '</div>'
      : '';
    const gracePenaltyLine =
      c.active && Number(c.grace_penalty) > 0
        ? '<div class="card-note grace-penalty-note">Проценты без грейса (при мин. платеже): ' +
          nowrapHtml('≈' + fmtMoney(c.grace_penalty)) +
          '</div>'
        : '';
    const penaltyWarningLine =
      c.active &&
      Number(c.debt) > 0.005 &&
      Number(c.penalty_base) > 0.005 &&
      Number(c.daily_penalty) > 0
        ? '<div class="card-note penalty-warning' +
          (c.is_overdue ? ' overdue' : '') +
          '">' + icon('alert') + ' Просрочка мин. платежа: неустойка 20% годовых (' +
          nowrapHtml('≈' + fmtMoney(c.daily_penalty) + '/день') +
          ') + передача в БКИ' +
          (c.is_overdue && Number(c.overdue_days) > 0
            ? ' · накоплено ' +
              nowrapHtml('≈' + fmtMoney(Number(c.overdue_penalty) || 0)) +
              ' за ' +
              nowrapHtml(esc(c.overdue_days) + ' дн.')
            : '') +
          '</div>'
        : '';
    const extensionDays = Number(c.grace_extension_days) || 0;
    const extensionCost =
      c.grace_extension_cost != null && Number(c.grace_extension_cost) > 0
        ? Number(c.grace_extension_cost)
        : null;
    const extensionEnabled = extensionDays > 0 && c.grace_extension_enabled !== false;
    const baseDue = c.base_due_date || c.due_date_effective || c.due_date;
    const extensionDue = graceExtensionDueDate(c, baseDue);
    const graceExtensionLine =
      extensionDays > 0
        ? extensionEnabled
          ? '<div class="card-note grace-extension-note grace-extension-note--enabled">' +
            icon('clock') +
            ' Включено платное продление (' +
            nowrapHtml('+' + extensionDays + ' дн.') +
            (baseDue ? ', базовый срок до ' + dateHtml(formatDateRu(baseDue)) : '') +
            ')' +
            (extensionCost ? ' · ' + moneyHtml(extensionCost) : '') +
            '</div>'
          : '<div class="card-note grace-extension-note">' + icon('clock') + ' ' +
            nowrapHtml('+' + extensionDays + ' дн.') +
            ' при платном продлении' +
            (extensionDue ? ' (до ' + dateHtml(formatDateRu(extensionDue)) + ')' : '') +
            (extensionCost ? ' · ' + moneyHtml(extensionCost) : '') +
            '</div>'
        : '';
    const debtSub =
      c.amount_due !== c.debt
        ? '<small>остаток ' + moneyHtml(c.debt) + '</small>'
        : '';
    const rulerLeft =
      c.active && c.days_left != null ? Math.max(0, Number(c.days_left) || 0) : 0;
    const extensionSpan = extensionEnabled ? extensionDays : 0;
    const baseRulerLeft = Math.max(0, rulerLeft - extensionSpan);
    let rulerSpan = 30;
    if (c.type === 'kubyshka') {
      rulerSpan = Math.max(Number(c.default_days) || 6, baseRulerLeft);
    } else if (c.type === 'fixed_cycle' && c.last_statement_date && baseDue) {
      const cycleSpan = daysBetweenClient(c.last_statement_date, baseDue);
      rulerSpan = cycleSpan && cycleSpan > 0 ? Math.max(cycleSpan, baseRulerLeft) : 30;
    } else {
      rulerSpan = Number(c.grace_days) > 0 ? Number(c.grace_days) : 30;
      if (baseRulerLeft > rulerSpan) rulerSpan = baseRulerLeft;
    }
    rulerSpan += extensionSpan;
    // Длина отрезка показывает именно оставшиеся дни до дедлайна от полного срока.
    const rulerPct =
      c.active && rulerSpan > 0
        ? Math.min(100, Math.max(0, Math.round((rulerLeft / rulerSpan) * 100)))
        : 0;
    const cardRuler =
      '<div class="grace-ruler-wrap"><span class="grace-ruler-edge">0</span>' +
      graceRulerHtml(rulerPct, 'grace-ruler--card') +
      '<span class="grace-ruler-edge">' +
      rulerEdgeLabel(rulerSpan, rulerLeft, c.active && c.days_left != null) +
      '</span></div>';
    const noteLine = c.note
      ? '<div class="card-note">' + esc(c.note) + '</div>'
      : '';
    const scheduleDiffLine =
      c.type === 'installment_schedule' &&
      c.schedule_total != null &&
      Math.abs(Number(c.off_schedule) || 0) >= 0.01
        ? '<div class="card-note">По графику: ' +
          moneyHtml(c.schedule_total) +
          ' · вне графика' +
          (c.off_schedule_explained && c.off_schedule_note
            ? ' (' + esc(c.off_schedule_note) + ')'
            : '') +
          ': ' +
          moneyHtml(c.off_schedule) +
          '</div>'
        : '';
    const splitActions =
      c.type === 'installment_schedule' &&
      Math.abs(Number(c.off_schedule) || 0) >= 0.01
        ? '<div class="card-inline-actions">' +
          '<button type="button" class="inline-edit" data-action="split-distribute" data-id="' +
          c.id +
          '">' + icon('swap') + ' Распределить по графику</button>' +
          (c.off_schedule_explained
            ? ''
            : '<button type="button" class="inline-edit" data-action="split-separate" data-id="' +
              c.id +
              '">' + icon('bank') + ' Вне графика</button>') +
          '</div>'
        : '';
    const nextStatementDate =
      c.type === 'fixed_cycle'
        ? computeFixedNextStatement(c.statement_day, todayStr())
        : null;
    const nextStatementShort = nextStatementDate
      ? formatDateRu(nextStatementDate).slice(0, 5)
      : '';
    const fixedSplitLine =
      c.type === 'fixed_cycle' && c.statement_amount != null
        ? '<div class="card-note fixed-statement-note">Выписка: ' +
          moneyHtml(c.statement_amount) +
          ' · вне выписки: ' +
          moneyHtml(c.current_amount || 0) +
          (nextStatementShort
            ? ' · след. ' + dateHtml(nextStatementShort)
            : '') +
          '</div>'
        : '';
    const minPayLine =
      c.min_payment_amount != null
        ? '<div class="card-note">Мин. платёж ' +
          nowrapHtml('≈ ' + fmtMoney(c.min_payment_amount)) +
          ' (' +
          percentHtml(c.min_payment_percent) +
          ' от долга)</div>'
        : '';
    const limitLine =
      Number(c.credit_limit) > 0
        ? '<div class="card-note">Лимит: ' +
          moneyHtml(c.credit_limit) +
          (c.credit_utilization != null
            ? ' · использовано ' + percentHtml(c.credit_utilization)
            : '') +
          '</div>'
        : '';
    const cashCfg = c.cash_allowance && typeof c.cash_allowance === 'object' ? c.cash_allowance : {};
    const cashLimit = Number(
      c.cash_allowance_limit != null
        ? c.cash_allowance_limit
        : c.cash_allowance_is_first_month && Number(cashCfg.first_month_limit) > 0
          ? cashCfg.first_month_limit
          : cashCfg.monthly_limit,
    );
    let cashLine = '';
    if (Number.isFinite(cashLimit) && cashLimit > 0) {
      const cashRemain =
        c.cash_allowance_remaining != null
          ? Number(c.cash_allowance_remaining)
          : Math.max(0, cashLimit - (Number(c.cash_allowance_used) || 0));
      const resetText =
        cashCfg.reset_type === 'billing'
          ? nextStatementShort
            ? 'сброс ' + nextStatementShort
            : 'сброс в выписку'
          : 'сброс 1-го числа';
      cashLine =
        '<div class="card-note cash-allowance-note' +
        (c.cash_allowance_exceeded ? ' danger' : '') +
        '">Вывод в грейс: ' +
        nowrapHtml(fmtNumber(cashRemain)) +
        ' из ' +
        moneyHtml(cashLimit) +
        ' · ' +
        nowrapHtml(resetText) +
        '</div>';
    }
    const isKub = c.type === 'kubyshka';
    let kubHint = '';
    if (isKub && !c.active) {
      kubHint =
        '<div class="card-note">Нажмите «Взять на ' +
        nowrapHtml((Number(c.default_days) || 6) + ' дн.') +
        '» или «Изменить» и выберите дату возврата.</div>';
    }

    const buttons = [];
    if (c.active) {
      buttons.push(
        '<button type="button" class="btn btn-success" data-action="pay" data-id="' +
          c.id +
          '">' + icon('check') + ' Погашено</button>',
      );
    } else if (isKub) {
      buttons.push(
        '<button type="button" class="btn btn-primary" data-action="kubyshka-quick" data-id="' +
          c.id +
          '">' + icon('zap') + ' Взять на ' +
          nowrapHtml((Number(c.default_days) || 6) + ' дн.') +
          '</button>',
      );
    }
    buttons.push(
      '<button type="button" class="btn btn-ghost" data-action="edit-card" data-id="' +
        c.id +
        '">' + icon('edit') + ' Изменить</button>',
    );

    let typeLine = esc(c.type_label);
    if (c.type === 'floating_grace') {
      typeLine +=
        ' · <span class="grace-pill">' +
        nowrapHtml((Number(c.grace_days) || 0) + ' дн.') +
        '</span>' +
        '<button type="button" class="inline-edit" data-action="edit-grace" data-id="' +
        c.id +
        '">' + icon('edit') + ' изменить</button>';
    }

    return (
      '<article class="card urgency-' +
      esc(c.urgency) +
      '">' +
      '<div class="card-top">' +
      '<div>' +
      '<div class="card-name">' +
      h`${formatCardName(c.name)}<span class="card-owner">${c.owner_label}</span>` +
      '</div>' +
      '<div class="card-type">' +
      typeLine +
      '</div>' +
      '</div>' +
      '<div class="card-amount">' +
      moneyHtml(c.amount_due) +
      debtSub +
      '</div>' +
      '</div>' +
      '<div class="card-meta">' +
      '<div class="card-meta-row"><span>' + icon('calendar') + ' <span class="due-date">' +
      dateHtml(dueText) +
      '</span></span><span class="status-badge status-' +
      esc(c.urgency) +
      '">' +
      esc(c.status_text) +
      '</span></div>' +
      actualLine +
      gracePenaltyLine +
      penaltyWarningLine +
      graceExtensionLine +
      '</div>' +
      cardRuler +
      noteLine +
      limitLine +
      cashLine +
      fixedSplitLine +
      minPayLine +
      scheduleDiffLine +
      splitActions +
      '<div class="card-inline-actions">' +
      '<button type="button" class="inline-edit" data-action="add-spend" data-id="' +
      c.id +
      '">' + icon('plus') + ' Трата</button>' +
      '<button type="button" class="inline-edit" data-action="quick-edit" data-id="' +
      c.id +
      '">' + icon('zap') + ' Долг / дата</button>' +
      '</div>' +
      kubHint +
      renderItemsDetails(c) +
      '<div class="card-actions' +
      (buttons.length === 1 ? ' single' : '') +
      '">' +
      buttons.join('') +
      '</div>' +
      '</article>'
    );
  }

  function renderDebtHtml() {
    const d = state.data;
    const totals = d.totals;
    const carouselHtml = renderCarouselProfitCard(d);
    const breakdown = ownersList()
      .map(function (owner) {
        const key = owner.key;
        return (
          '<div class="breakdown-item"><span class="breakdown-owner">' +
          esc(owner.label) +
          '</span><span class="breakdown-sum">' +
          moneyHtml(totals.by_owner[key] || 0) +
          '</span><span class="breakdown-count">' +
          (totals.active_counts[key] || 0) +
          ' карт</span></div>'
        );
      })
      .join('');

    const history = Array.isArray(d.history) ? d.history : [];
    const historyHtml = history.length
      ? '<div class="history-list">' +
        history
          .slice(0, 12)
          .map(function (h) {
            const modeLabel =
              h.mode === 'partial' ? 'частично' : 'полностью';
            const undoBtn = h.before
              ? '<button type="button" class="h-undo" data-action="undo-payment" data-history-id="' +
                esc(h.id) +
                '">' + icon('undo') + ' Отменить</button>'
              : '';
            return (
              '<div class="history-item"><div><div class="h-name">' +
              esc(formatCardName(h.card_name)) +
              '</div><div class="h-meta">' +
              nowrapHtml(formatDateTimeMsk(h.created_at || '')) +
              ' · ' +
              modeLabel +
              '</div></div><div class="h-right"><div class="h-amount">' +
              moneyHtml(h.amount) +
              '</div>' +
              undoBtn +
              '</div></div>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="field-hint">Платежей пока нет — история появится после первого погашения.</div>';

    const calendar = Array.isArray(d.payment_calendar) ? d.payment_calendar : [];
    let calendarFocusUsed = false;
    const calendarHtml = calendar.length
      ? '<div class="calendar-grid">' +
        calendar
          .map(function (m) {
            const isCalendarFocus = !calendarFocusUsed && m.items.length > 0;
            if (isCalendarFocus) calendarFocusUsed = true;
            const itemsHtml = m.items.length
              ? m.items
                  .slice(0, 8)
                  .map(function (it) {
                    return (
                      '<div class="calendar-item"><span>' +
                      dateHtml(formatDateRu(it.date)) +
                      ' · ' +
                      esc(formatCardName(it.card_name)) +
                      '</span><b>' +
                      moneyHtml(it.amount) +
                      '</b></div>'
                    );
                  })
                  .join('') +
                (m.items.length > 8
                  ? '<div class="field-hint">и ещё ' + (m.items.length - 8) + '…</div>'
                  : '')
              : '<div class="field-hint">Платежей нет</div>';
            const dayMarks = m.items
              .map(function (it) {
                const day = Number(String(it.date || '').slice(8, 10));
                return day ? Math.min(100, Math.round((day / 31) * 100)) : 0;
              })
              .slice(0, 12);
            const firstDay = dayMarks.length ? dayMarks[0] : 0;
            return (
              '<div class="calendar-month' +
              (isCalendarFocus ? ' calendar-month--focus' : '') +
              '"><div class="calendar-head"><span class="calendar-title">' +
              esc(formatMonthRu(m.month)) +
              '</span><b>' +
              moneyHtml(m.total) +
              '</b></div>' +
              '<div class="grace-ruler-wrap grace-ruler-wrap--calendar"><span class="grace-ruler-edge">1</span>' +
              graceRulerHtml(firstDay, 'grace-ruler--calendar', dayMarks) +
              '<span class="grace-ruler-edge">31</span></div>' +
              itemsHtml +
              '</div>'
            );
          })
          .join('') +
        '</div>'
      : '';

    const savingsHistory = Array.isArray(d.savings_history) ? d.savings_history : [];
    const savingsHistoryHtml = savingsHistory.length
      ? '<div class="history-list">' +
        savingsHistory
          .slice(0, 24)
          .map(function (h) {
            return (
              '<div class="history-item"><div><div class="h-name">' +
              esc(formatMonthRu(h.month)) +
              '</div><div class="h-meta">Сумма ' +
              moneyHtml(h.amount) +
              ' · ' +
              percentHtml(h.rate) +
              (h.final ? ' · ставка зафиксирована' : ' · текущий месяц') +
              ' · прогноз ' +
              moneyHtml(h.monthly) +
              (h.updated_at
                ? ' · обновлено ' + nowrapHtml(formatDateTimeMsk(h.updated_at))
                : '') +
              '</div></div><div class="h-amount">' +
              moneyHtml(h.accumulated) +
              '</div></div>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="field-hint">История появится после сохранения ставки или ежедневной cron-проверки.</div>';

    const year = String(d.today || '').slice(0, 4);
    const chartEntries = savingsHistory.slice(0, 12).slice().reverse();
    const maxAccum = Math.max(
      1,
      ...chartEntries.map(function (h) {
        return Number(h.accumulated) || 0;
      }),
    );
    const ytdTotal = savingsHistory
      .filter(function (h) {
        return String(h.month || '').slice(0, 4) === year;
      })
      .reduce(function (sum, h) {
        return sum + (Number(h.accumulated) || 0);
      }, 0);
    const savingsChartHtml = chartEntries.length
      ? '<div class="chart-card"><div class="savings-row"><span>Итого за ' +
        esc(year) +
        ' год</span><b>' +
        moneyHtml(ytdTotal) +
        '</b></div><div class="savings-chart">' +
        chartEntries
          .map(function (h) {
            const val = Number(h.accumulated) || 0;
            const pct = Math.max(6, Math.round((val / maxAccum) * 100));
            return (
              '<div class="chart-col" title="' +
              esc(formatMonthRu(h.month)) +
              ': ' +
              moneyText(val) +
              '"><div class="chart-bar" style="height:' +
              pct +
              '%"></div><div class="chart-label">' +
              esc(String(h.month || '').slice(5, 7)) +
              '</div></div>'
            );
          })
          .join('') +
        '</div></div>'
      : '';

    const gap =
      d.cash_gap_forecast &&
      typeof d.cash_gap_forecast === 'object' &&
      !Array.isArray(d.cash_gap_forecast)
        ? d.cash_gap_forecast
        : null;
    let gapHtml = '';
    if (gap) {
      const gapNeed = round2(
        Number(gap.need_7d != null ? gap.need_7d : gap.need) || 0,
      );
      const gapSavings = round2(
        Number(gap.savings_balance != null ? gap.savings_balance : 0) || 0,
      );
      const gapInterest = round2(
        Number(gap.interest_7d != null ? gap.interest_7d : gap.income) || 0,
      );
      const gapAvailable = round2(
        Number(
          gap.available != null
            ? gap.available
            : gapSavings + gapInterest,
        ) || 0,
      );
      const gapValue = Number(gap.gap != null ? gap.gap : gapNeed - gapAvailable) || 0;
      const gapCovered =
        gap.covered != null ? Boolean(gap.covered) : gapValue <= 0.005;
      const gapAbs = gapCovered
        ? Number(gap.surplus != null ? gap.surplus : Math.max(0, gapAvailable - gapNeed)) || 0
        : Number(gap.deficit != null ? gap.deficit : Math.max(0, gapValue)) || 0;
      const gapSource =
        gap.savings_source === 'primary_account'
          ? 'основной НС'
          : gap.savings_source === 'manual'
            ? 'ручная сумма'
            : 'не указан';
      const unconverted = Array.isArray(gap.unconverted_subscriptions)
        ? gap.unconverted_subscriptions
        : [];
      gapHtml =
        '<div class="section-card">' +
        '<div class="section-title">Прогноз кассового разрыва (7 дней)</div>' +
        '<div class="section-subtitle">С ' +
        dateHtml(formatDateRu(gap.from)) +
        ' по ' +
        dateHtml(formatDateRu(gap.to)) +
        '</div>' +
        '<div class="savings-results">' +
        '<div class="savings-row"><span>Платежи за 7 дней</span><b>' +
        moneyHtml(gapNeed) +
        '</b></div>' +
        '<div class="savings-row"><span>Баланс НС (источник: ' +
        gapSource +
        ')</span><b>' +
        moneyHtml(gapSavings) +
        '</b></div>' +
        '<div class="savings-row"><span>Проценты за 7 дн.</span><b>' +
        moneyHtml(gapInterest) +
        '</b></div>' +
        '<div class="savings-row main"><span>Итог</span><b class="' +
        (gapCovered ? 'gap-positive' : 'gap-negative') +
        '">' +
        (gapCovered
          ? nowrapHtml('Запас: +' + fmtMoney(gapAbs))
          : nowrapHtml('Дефицит: −' + fmtMoney(gapAbs))) +
        '</b></div>' +
        '</div>' +
        (gap.has_explicit_savings === false
          ? '<div class="field-hint" id="gap-no-savings-hint">Баланс НС не указан — укажите основной счёт или сумму в Настройках для точного расчёта.</div>'
          : '') +
        (unconverted.length
          ? '<div class="field-hint" id="gap-unconverted-subs">' + icon('alert') + ' Валютные подписки не включены в ₽-прогноз: ' +
            unconverted
              .map(function (sub) {
                return (
                  esc(sub.subscription_name || 'Подписка') +
                  ' (' +
                  currencyHtml(sub.amount, sub.currency) +
                  ', ' +
                  dateHtml(formatDateRu(sub.date)) +
                  ')'
                );
              })
              .join(', ') +
            '. Укажите сумму в ₽ или курс в подписке.</div>'
          : '') +
        (gap.items && gap.items.length
          ? '<div class="calendar-month">' +
            gap.items
              .map(function (it) {
                const gapName = it.subscription_name
                  ? it.linked_card && it.card_name
                    ? it.subscription_name + ' → ' + formatCardName(it.card_name)
                    : it.subscription_name
                  : formatCardName(it.card_name) || 'Платёж';
                return (
                  '<div class="calendar-item"><span>' +
                  dateHtml(formatDateRu(it.date)) +
                  ' · ' +
                  esc(gapName) +
                  '</span><b>' +
                  moneyHtml(it.amount) +
                  '</b></div>'
                );
              })
              .join('') +
            '</div>'
          : '<div class="field-hint">На ближайшие 7 дней платежей нет.</div>') +
        '</div>';
    }

    const subStats = subscriptionStatsOf(d);
    const upcomingSub =
      subStats.list
        .filter(function (sub) {
          return sub && !sub.paused && sub.next_date;
        })
        .slice()
        .sort(function (a, b) {
          return String(a.next_date).localeCompare(String(b.next_date));
        })[0] || null;
    const upcomingSubValue = upcomingSub
      ? formatDateRu(upcomingSub.next_date) +
        ' · ' +
        formatCurrencyAmount(upcomingSub.amount, upcomingSub.currency) +
        (upcomingSub.is_trial ? ' · триал' : '')
      : 'нет';
    const upcomingSubHint = upcomingSub
      ? esc(upcomingSub.name || 'Подписка') +
        (upcomingSub.is_trial
          ? ' · окончание пробного периода'
          : upcomingSub.period === 'yearly'
            ? ' · раз в год'
            : upcomingSub.period === 'days'
              ? ' · каждые ' + (Number(upcomingSub.period_days) || 30) + ' дн.'
              : ' · раз в месяц')
      : 'Подписок пока нет — добавьте их во вкладке «Платежи».';
    const debtSubsStatsHtml =
      '<div class="section-card" id="debt-subscriptions-stats">' +
      '<div class="section-title">' + icon('repeat') + ' Статистика подписок</div>' +
      '<div class="section-subtitle">Регулярные платежи: активные подписки, триалы, пауза и долгосрочные оплаты.</div>' +
      '<div class="subs-stats-grid">' +
      '<div class="mini-stat"><b>' +
      subStats.total +
      '</b><span>всего</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.activeCount +
      '</b><span>активных</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.trialCount +
      '</b><span>триалов</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.pausedCount +
      '</b><span>на паузе</span></div>' +
      '</div>' +
      '<div class="savings-results">' +
      '<div class="savings-row main"><span>Расход в месяц</span><b>' +
      currencyTotalsHtml(subStats.monthlyLoadByCurrency) +
      '</b></div>' +
      '<div class="savings-row"><span>Оплачено надолго · ' +
      subStats.longTermCount +
      '</span><b>' +
      currencyTotalsHtml(subStats.longTermByCurrency) +
      '</b></div>' +
      (subStats.longTermCount > 0
        ? '<div class="savings-row"><span>Долгосрочные в пересчёте</span><b>' +
          wrapNumericUnits('≈ ' + formatMonthlyCurrencyTotals(subStats.longTermMonthlyByCurrency)) +
          '</b></div>'
        : '') +
      '<div class="savings-row"><span>Ближайшее списание</span><b>' +
      wrapNumericUnits(upcomingSubValue) +
      '</b></div>' +
      '</div>' +
      '<div class="field-hint">Расход в месяц — без триалов, паузы и долгосрочных оплат. ' +
      upcomingSubHint +
      '</div>' +
      '</div>';

    const upcomingSubs = subStats.list
      .filter(function (sub) {
        return sub && !sub.paused && sub.next_date;
      })
      .slice()
      .sort(function (a, b) {
        return String(a.next_date).localeCompare(String(b.next_date));
      });
    const upcomingSubsRows = upcomingSubs
      .slice(0, 8)
      .map(function (sub) {
        const suffix =
          sub.period === 'yearly'
            ? '/год'
            : sub.period === 'days'
              ? '/' + (Number(sub.period_days) || 30) + ' дн.'
              : '/мес';
        const tags =
          (sub.is_trial ? ' · триал' : '') + (sub.long_term ? ' · надолго' : '');
        return (
          '<div class="calendar-item"><span>' +
          dateHtml(formatDateRu(sub.next_date)) +
          ' · ' +
          esc(sub.name || 'Подписка') +
          esc(tags) +
          '</span><b>' +
          nowrapHtml(formatCurrencyAmount(sub.amount, sub.currency) + suffix) +
          '</b></div>'
        );
      })
      .join('');
    const debtSubsUpcomingHtml =
      '<div class="section-card" id="debt-subscriptions-upcoming">' +
      '<div class="section-title">' + icon('calendar') + ' Ближайшие списания подписок</div>' +
      '<div class="section-subtitle">Активные подписки и триалы по дате следующего платежа.</div>' +
      (upcomingSubs.length
        ? '<div class="calendar-month">' +
          upcomingSubsRows +
          (upcomingSubs.length > 8
            ? '<div class="field-hint">и ещё ' + (upcomingSubs.length - 8) + '…</div>'
            : '') +
          '</div>'
        : '<div class="field-hint">Нет активных подписок с датой следующего списания.</div>') +
      '</div>';

    const view = normalizePaymentsView(state.paymentsView);
    const showCards = view !== 'subs';
    const showSubs = view !== 'cards';
    const cardsPart =
      '<div class="hero-card">' +
      '<div class="hero-label">Общий долг по кредиткам</div>' +
      '<div class="hero-value">' +
      moneyHtml(totals.total) +
      '</div>' +
      '<div class="hero-sub">Активных карт: ' +
      (totals.active_counts.me +
        totals.active_counts.wife +
        totals.active_counts.father) +
      ' · ' +
      dateHtml(formatDateRu(d.today)) +
      '</div>' +
      '</div>' +
      '<div class="breakdown-grid">' +
      breakdown +
      '</div>' +
      carouselHtml +
      gapHtml +
      (calendarHtml
        ? '<div class="section-card"><div class="section-title">Календарь платежей</div>' +
          '<div class="section-subtitle">Ближайшие 4 месяца по графикам, траншам и дедлайнам.</div>' +
          calendarHtml +
          '</div>'
        : '') +
      '<div class="section-card">' +
      '<div class="section-title">История по месяцам (Профит карусели)</div>' +
      '<div class="section-subtitle">Ставка месяца фиксируется за 2 дня до его конца; изменение ставки не пересчитывает прошлые месяцы.</div>' +
      savingsChartHtml +
      savingsHistoryHtml +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">История платежей</div>' +
      historyHtml +
      '</div>';
    const subsPart =
      view === 'subs' ? debtSubsStatsHtml + debtSubsUpcomingHtml : debtSubsStatsHtml;
    return (
      '<div class="payments-topbar view-switch-bar">' +
      renderPaymentsViewSwitch(view) +
      '</div>' +
      (showCards ? cardsPart : '') +
      (showSubs ? subsPart : '')
    );
  }

  function updateSavingsPreview() {
    const d = state.data;
    if (!d) return;
    const rateEl = document.getElementById('savings-rate');
    const overrideEl = document.getElementById('savings-override');
    if (!rateEl || !overrideEl) return;
    const parsedRate = parseSavingsRateValue(rateEl.value);
    const safeRate = parsedRate == null ? 0 : parsedRate;
    const today = d.today || todayStr();
    const source = resolveSavingsBalance(d, {
      overrideProvided: true,
      overrideAmount: overrideEl.value.trim(),
    });
    const amount = round2(source.amount);
    const projection = calculateSavingsProjection(amount, safeRate, {
      today: today,
      daysInMonth: d.savings && d.savings.days_in_month,
      dayOfMonth: d.savings && d.savings.day_of_month,
    });
    const set = function (id, text) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    const sourceEl = document.getElementById('sv-source');
    if (sourceEl) {
      sourceEl.innerHTML = wrapNumericUnits(source.status);
      sourceEl.className = 'savings-source savings-source--' + source.source;
    }
    set('sv-amount', moneyText(amount));
    set('sv-daily', moneyText(projection.daily));
    set('sv-monthly', moneyText(projection.monthly));
    const periodEl = document.getElementById('sv-period-label');
    if (periodEl) periodEl.innerHTML = nowrapHtml(projection.monthly_period_label);
    set('sv-accumulated', moneyText(projection.accumulated));
    const dirtyEl = document.getElementById('savings-dirty-hint');
    if (dirtyEl) {
      const dirty = isSavingsSettingsDirty(d, {
        rate: rateEl.value,
        override: overrideEl.value,
      });
      dirtyEl.classList.toggle('hidden', !dirty);
      dirtyEl.hidden = !dirty;
    }
    const profit = calculateCarouselProfit(
      d.cards || [],
      { rate: safeRate, today: today },
      { today: today },
    );
    const profitCard = document.getElementById('carousel-profit-card');
    if (profitCard) {
      const totalDebt = Number(profit.total_grace_debt) || 0;
      const visible = safeRate > 0 && totalDebt > 0;
      profitCard.hidden = !visible;
      if (visible) {
        set('cp-rate', nbspText('ставка НС ' + percentText(safeRate)));
        set('cp-monthly', nbspText('≈' + fmtMoney(profit.monthly_profit) + '/мес'));
        const detailEl = document.getElementById('cp-detail');
        if (detailEl) {
          detailEl.innerHTML =
            'В грейсе: ' +
            moneyHtml(totalDebt) +
            ' · До погашения: ≈' +
            moneyHtml(Math.round(Number(profit.until_due_profit) || 0)) +
            ' · ' +
            nowrapHtml(profit.monthly_period_label || 'в среднем за мес.');
        }
      }
    }
  }

  function timelineRelativeLabel(dateStr) {
    const diff = daysBetweenClient(todayStr(), dateStr);
    if (diff === null) return '';
    if (diff === 0) return 'Сегодня';
    if (diff === 1) return 'Завтра';
    if (diff > 1) return 'Через ' + diff + ' дн.';
    return 'Просрочено';
  }

  function renderIcsExportCard(events, horizon, view) {
    const counts = icsScopeCounts(events);
    const disabled = function (count) {
      return count > 0 ? '' : ' disabled';
    };
    const activeScope =
      view === 'cards' ? 'cards' : view === 'subs' ? 'subscriptions' : 'all';
    const variant = function (scope) {
      return scope === activeScope ? 'btn-primary' : 'btn-ghost';
    };
    return (
      '<div class="section-card ics-export-card" id="ics-export-card">' +
      '<div class="section-title">' + icon('calendar') + ' Сохранить в календарь (.ics)</div>' +
      '<div class="field-hint">Выберите, что сохранить на ' +
      nowrapHtml(horizon + ' дн.') +
      ': только карты, только подписки или всё вместе.</div>' +
      '<div class="ics-export-actions">' +
      '<button type="button" class="btn ' +
      variant('cards') +
      '" data-action="export-ics" data-scope="cards"' +
      disabled(counts.cards) +
      '>' + icon('card') + ' Только карты · ' +
      counts.cards +
      '</button>' +
      '<button type="button" class="btn ' +
      variant('subscriptions') +
      '" data-action="export-ics" data-scope="subscriptions"' +
      disabled(counts.subscriptions) +
      '>' + icon('repeat') + ' Только подписки · ' +
      counts.subscriptions +
      '</button>' +
      '<button type="button" class="btn ' +
      variant('all') +
      '" data-action="export-ics" data-scope="all"' +
      disabled(counts.all) +
      '>' + icon('calendar') + ' Все вместе · ' +
      counts.all +
      '</button>' +
      '</div>' +
      '<div class="field-hint">' +
      (getAppMode() === 'local'
        ? 'Файл сохранится на устройство и откроется в календаре.'
        : 'Файл придёт документом в чат с ботом.') +
      '</div>' +
      '</div>'
    );
  }

  function renderTimelineHtml() {
    const d = state.data;
    const horizon = [30, 90, 180].includes(Number(state.timelineHorizon))
      ? Number(state.timelineHorizon)
      : 90;
    const timelines = d.notification_timelines || {};
    const timelineKey = 'd' + horizon;
    const allEvents = Array.isArray(timelines[timelineKey])
      ? timelines[timelineKey]
      : horizon === 90 && Array.isArray(d.notification_timeline)
        ? d.notification_timeline
        : [];
    const view = normalizePaymentsView(state.paymentsView);
    const exportScope =
      view === 'cards' ? 'cards' : view === 'subs' ? 'subscriptions' : 'all';
    const events = filterIcsEvents(allEvents, exportScope);
    const notificationsViewBar =
      '<div class="payments-topbar view-switch-bar">' +
      renderPaymentsViewSwitch(view) +
      '</div>';
    const hourRaw = Number(d.settings && d.settings.notification_hour_msk);
    const notifyHour =
      Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23
        ? String(hourRaw).padStart(2, '0')
        : '10';
    const horizonButtons = [30, 90, 180]
      .map(function (days) {
        return (
          '<button type="button" class="horizon-btn' +
          (horizon === days ? ' active' : '') +
          '" data-action="set-horizon" data-days="' +
          days +
          '" aria-pressed="' +
          (horizon === days ? 'true' : 'false') +
          '">' +
          nowrapHtml(days + ' дн.') +
          '</button>'
        );
      })
      .join('');
    const horizonSwitch = '<div class="horizon-switch">' + horizonButtons + '</div>';
    const allLog = Array.isArray(d.notification_log) ? d.notification_log : [];
    const log = allLog.filter(function (entry) {
      if (!entry) return false;
      const isSubscription = entry.kind === 'subscription';
      if (view === 'cards') return !isSubscription;
      if (view === 'subs') return isSubscription;
      return true;
    });
    const kindLabels = {
      payment: 'Платёж',
      subscription: 'Подписка',
      limit: 'Лимит',
      min_payment: 'Мин. платёж',
      report: 'Отчёт',
    };
    const logByKey = {};
    log.forEach(function (entry) {
      if (entry && entry.date && entry.tag) {
        const key = entry.date + '|' + entry.tag;
        if (!logByKey[key]) logByKey[key] = entry;
      }
    });
    const icons = {
      payment: icon('wallet'),
      subscription: icon('repeat'),
      limit: icon('card'),
      min_payment: icon('info'),
      report: icon('chart'),
    };
    const logHtml = log.length
      ? '<div class="section-card"><div class="section-title">Журнал отправок</div>' +
        '<div class="section-subtitle">Фактические отправки: дата, тип, карта, статус и message_id.</div>' +
        '<div class="history-list">' +
        log
          .slice(0, 30)
          .map(function (entry) {
            const isSent = entry.status === 'sent';
            const metaParts = [
              formatDateTimeMsk(entry.created_at || ''),
              isSent ? 'отправлено' : 'ошибка',
            ];
            if (entry.message_id != null) metaParts.push('msg ' + entry.message_id);
            if (entry.error) metaParts.push(entry.error);
            return (
              '<div class="history-item"><div><div class="h-name">' +
              esc(kindLabels[entry.kind] || entry.kind || 'Уведомление') +
              (entry.card_name || entry.subscription_name
                ? ' · ' + esc(entry.card_name ? formatCardName(entry.card_name) : entry.subscription_name)
                : '') +
              '</div><div class="h-meta">' +
              esc(metaParts.join(' · ')) +
              '</div><span class="log-status ' +
              (isSent ? 'sent' : 'error') +
              '" aria-label="' +
              (isSent ? 'Отправлено' : 'Ошибка') +
              '"></span></div>'
            );
          })
          .join('') +
        '</div></div>'
      : '';
    if (!allEvents.length) {
      return (
        notificationsViewBar +
        horizonSwitch +
        renderIcsExportCard([], horizon, view) +
        '<div class="section-card">' +
        '<div class="section-title">Уведомления</div>' +
        '<div class="field-hint">На ближайшие ' +
        horizon +
        ' дней уведомлений нет.</div>' +
        '</div>' +
        logHtml
      );
    }
    if (!events.length) {
      const filterName = view === 'cards' ? 'Карты' : 'Подписки';
      return (
        notificationsViewBar +
        horizonSwitch +
        renderIcsExportCard(allEvents, horizon, view) +
        '<div class="section-card">' +
        '<div class="section-title">Уведомления</div>' +
        '<div class="field-hint">В фильтре «' +
        filterName +
        '» на ближайшие ' +
        horizon +
        ' дней событий нет. Переключите фильтр на «Все» или другой раздел.</div>' +
        '</div>' +
        logHtml
      );
    }
    const groups = [];
    let current = null;
    events.forEach(function (ev) {
      if (!current || current.date !== ev.date) {
        current = { date: ev.date, items: [] };
        groups.push(current);
      }
      current.items.push(ev);
    });
    const scopeCounts = icsScopeCounts(events);
    const summaryRight =
      view === 'cards'
        ? 'карты: ' + scopeCounts.cards
        : view === 'subs'
          ? 'подписки: ' + scopeCounts.subscriptions
          : 'карты: ' + scopeCounts.cards + ' · подписки: ' + scopeCounts.subscriptions;
    const groupsHtml = groups
      .map(function (g) {
        const rel = timelineRelativeLabel(g.date);
        const isToday = rel === 'Сегодня';
        const itemsHtml = g.items
          .map(function (ev) {
            const eventIcon = icons[ev.kind] || icon('bell');
            const eventName = ev.card_name
              ? formatCardName(ev.card_name)
              : ev.subscription_name || '';
            const parts = [];
            if (eventName) {
              parts.push(esc(eventName));
              if (ev.owner_label) parts.push(esc(ev.owner_label));
            }
            if (ev.amount != null) {
              parts.push(currencyHtml(ev.amount, ev.currency));
            }
            const sub = parts.join(' · ');
            const logEntry = ev.tag ? logByKey[ev.date + '|' + ev.tag] : null;
            const sentBadge = logEntry
              ? '<div class="timeline-sent ' +
                (logEntry.status === 'sent' ? 'sent' : 'error') +
                '">' +
                (logEntry.status === 'sent' ? 'Отправлено' : 'Ошибка') +
                (logEntry.message_id != null ? ' · msg ' + esc(logEntry.message_id) : '') +
                '</div>'
              : '';
            return (
              '<div class="timeline-item kind-' +
              esc(ev.kind) +
              '"><div class="timeline-ico">' +
              eventIcon +
              '</div><div class="timeline-body"><div class="timeline-title">' +
              esc(ev.title) +
              '</div>' +
              (sub ? '<div class="timeline-sub">' + sub + '</div>' : '') +
              sentBadge +
              '</div><div class="timeline-time">' +
              esc(ev.time_msk || '10:00') +
              ' МСК</div></div>'
            );
          })
          .join('');
        return (
          '<div class="timeline-group"><div class="timeline-day"><span class="timeline-date">' +
          dateHtml(formatDateRu(g.date)) +
          '</span><span class="timeline-rel' +
          (isToday ? ' today' : '') +
          '">' +
          wrapNumericUnits(rel) +
          '</span></div><div class="timeline-items">' +
          itemsHtml +
          '</div></div>'
        );
      })
      .join('');
    return (
      notificationsViewBar +
      horizonSwitch +
      '<div class="timeline-summary"><span><b>' +
      events.length +
      '</b> уведомлений на ' +
      nowrapHtml(horizon + ' дн.') +
      '</span><span>' +
      summaryRight +
      '</span></div>' +
      renderIcsExportCard(allEvents, horizon, view) +
      '<div class="field-hint">Время отправки — ' +
      notifyHour +
      ':00 МСК (настраивается в «Настройки»). Ежедневный дайджест в выбранное время МСК: платежи по дате каждой карты (за ' + nowrapHtml('3/2/1/0 дн.') + '), Сплит (' + nowrapHtml('2/1/0 дн.') + '), Кубышка (' + nowrapHtml('1/0 дн.') + '), минимальные платежи, контроль лимитов по расчётному периоду (в т. ч. Т-Банка) и просрочки ежедневно. За 2 дня до конца месяца — сводный отчёт по доходности.</div>' +
      groupsHtml +
      logHtml
    );
  }

  return {
    subscriptionTemplatePriceLabel: subscriptionTemplatePriceLabel,
    subscriptionTemplateItemsHtml: subscriptionTemplateItemsHtml,
    renderSubscriptionTemplateList: renderSubscriptionTemplateList,
    renderSubscriptionItem: renderSubscriptionItem,
    subscriptionStatsOf: subscriptionStatsOf,
    renderSubscriptionsSection: renderSubscriptionsSection,
    renderPaymentsViewSwitch: renderPaymentsViewSwitch,
    renderPaymentsTopbar: renderPaymentsTopbar,
    renderPaymentsHtml: renderPaymentsHtml,
    renderItemsDetails: renderItemsDetails,
    graceRulerHtml: graceRulerHtml,
    renderCardHtml: renderCardHtml,
    renderDebtHtml: renderDebtHtml,
    updateSavingsPreview: updateSavingsPreview,
    timelineRelativeLabel: timelineRelativeLabel,
    renderIcsExportCard: renderIcsExportCard,
    renderTimelineHtml: renderTimelineHtml,
  };
}
