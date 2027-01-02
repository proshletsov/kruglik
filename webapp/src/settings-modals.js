/* Круглик Mini App — модалки настроек, владельцев, подписок, синхронизации и онбординга.
 * Редактор владельцев, подписки, Yandex-токены и конфликт синхронизации,
 * экспорт/импорт бэкапов (JSON/.enc) и .ics, уведомления/тестовые отправки,
 * Web Push UI, онбординг, импорт и undo платежа.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import {
  APP_VERSION,
  buildYandexTokenAuthUrl,
  SUBSCRIPTION_TEMPLATES,
  SUBSCRIPTION_CURRENCIES,
  addMonthsClamped,
} from './constants.js';
import { normalizeIcsScope } from '../../tgcloud/lib/ics.js';
import {
  esc,
  round2,
  normalizeCurrency,
  parseDecimal,
  formatCardName,
  formatDateRu,
  formatDateTimeMsk,
  addDaysClient,
  h,
} from './format.js';
import { percentHtml } from './format-ui.js';
import { subscriptionRemindDefault } from './subscriptions.js';
import { icon } from './icons.js';
import { getInitData, isTelegramMiniApp } from './telegram.js';
import {
  getNotifyPref,
  setNotifyPref,
  getReminderEndpoint,
  queueTelegramReminders,
  sendTelegramReminders,
  postReminders,
  sendTestReminder,
  createPwaPushUiController,
} from './reminders.js';

export function createSettingsModalsController(deps) {
  const state = deps.state;
  const modalRoot = deps.modalRoot;
  const viewEl = deps.viewEl;
  const debugLog = deps.debugLog;
  const toast = deps.toast;
  const haptic = deps.haptic;
  const openModal = deps.openModal;
  const closeModal = deps.closeModal;
  const render = deps.render;
  const callEndpoint = deps.callEndpoint;
  const refresh = deps.refresh;
  const todayStr = deps.todayStr;
  const getTg = deps.getTg;
  const getAppMode = deps.getAppMode;
  const ownersList = deps.ownersList;
  const subscriptionTemplateItemsHtml = deps.subscriptionTemplateItemsHtml;
  const getPendingYandexManualToken = deps.getPendingYandexManualToken;
  const isYandexManualTokenModalShown = deps.isYandexManualTokenModalShown;
  const setYandexManualTokenModalShown = deps.setYandexManualTokenModalShown;
  const setPendingOAuthToken = deps.setPendingOAuthToken;
  const yandexClientId = deps.yandexClientId;
  const openExternalUrl = deps.openExternalUrl;
  const refreshSyncState = deps.refreshSyncState;
  const formatBackupSize = deps.formatBackupSize;
  const syncConflictChoiceClasses = deps.syncConflictChoiceClasses;
  const markSyncCompleted = deps.markSyncCompleted;
  const updateHeaderSyncButton = deps.updateHeaderSyncButton;
  const ensureLocalBackend = deps.ensureLocalBackend;
  const deliverFile = deps.deliverFile;
  const shareBackupFile = deps.shareBackupFile;
  const openFileShareModal = deps.openFileShareModal;
  const vaultSupport = deps.vaultSupport;
  const isPwa = deps.isPwa;
  const hasAndroidBridge = deps.hasAndroidBridge;

  function queueTelegramNotifications() {
    if (!getNotifyPref() || !state.data) return;
    const initData = getInitData(getTg());
    if (!initData) return;
    queueTelegramReminders({
      enabled: true,
      webApp: getTg(),
      data: state.data,
      endpoint: getReminderEndpoint(),
      onError: function (err) {
        debugLog('telegramReminders', err);
      },
    });
  }

  async function clearTelegramReminders() {
    const initData = getInitData(getTg());
    if (!initData) return;
    try {
      await postReminders(
        { initData, reminders: [] },
        { endpoint: getReminderEndpoint() },
      );
    } catch (err) {
      debugLog('clearTelegramReminders', err);
    }
  }

  async function setTelegramAutoBackup(enabled) {
    if (state.busy) return;
    const nextValue = Boolean(enabled);
    state.busy = true;
    let saved = false;
    try {
      await callEndpoint('saveSettings', { tg_auto_backup: nextValue });
      if (state.data && state.data.settings) {
        state.data.settings.tg_auto_backup = nextValue;
      }
      haptic('success');
      toast(
        nextValue
          ? 'Автоматический бэкап в чат Telegram включён'
          : 'Автоматический бэкап в чат Telegram отключён',
      );
      saved = true;
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
    if (saved) await refresh();
    else if (state.tab === 'backup' && !state.vaultGate) render();
  }

  async function setYandexAutoUpload(enabled) {
    if (state.busy) return;
    const nextValue = Boolean(enabled);
    state.busy = true;
    let saved = false;
    try {
      await callEndpoint('saveSettings', { yandex_auto_upload: nextValue });
      if (state.data && state.data.settings) {
        state.data.settings.yandex_auto_upload = nextValue;
        state.data.settings.yandex_backup_mode = nextValue ? 'yandex_disk' : 'telegram';
      }
      haptic('success');
      toast(
        nextValue
          ? 'Автовыгрузка на Яндекс Диск включена'
          : 'Автовыгрузка на Яндекс Диск отключена',
      );
      saved = true;
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
    if (saved) await refresh();
    else if (state.tab === 'backup' && !state.vaultGate) render();
  }

  async function setTelegramNotifyEnabled(enabled) {
    setNotifyPref(Boolean(enabled));
    haptic('selection');
    if (enabled) {
      const initData = getInitData(getTg());
      if (!initData) {
        toast('Доступно внутри Telegram Mini App');
      } else {
        await sendTelegramReminders({
          enabled: true,
          initData: initData,
          webApp: getTg(),
          data: state.data,
          endpoint: getReminderEndpoint(),
        }).catch(function (err) {
          debugLog('telegramRemindersEnable', err);
        });
        toast('Уведомления в Telegram включены');
      }
    } else {
      await clearTelegramReminders();
      toast('Уведомления в Telegram выключены');
    }
    if (state.tab === 'backup' && !state.vaultGate) render();
  }

  async function sendTelegramTest(btn) {
    if (state.busy) return;
    const initData = getInitData(getTg());
    if (!initData) {
      toast('Откройте Круглик внутри Telegram', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await sendTestReminder({ initData, endpoint: getReminderEndpoint() });
      haptic('success');
      toast('Тестовое уведомление отправлено в Telegram');
    } catch (err) {
      haptic('error');
      debugLog('sendTelegramTest', err);
      toast(
        (err && err.message ? err.message : 'Не удалось отправить уведомление'),
        'error',
      );
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }
  const pwaPushUiController = createPwaPushUiController({
    state: state,
    isPwa: isPwa,
    hasAndroidBridge: Boolean(hasAndroidBridge),
    getTg: function () {
      return getTg();
    },
    toast: toast,
    haptic: haptic,
    render: render,
  });
  const {
    isPwaPushContext,
    isIosPushClient,
    isStandalonePushMode,
    isPwaPushSupported,
    queuePwaPushNotifications,
    setPwaPushEnabled,
    sendPwaPushTest,
  } = pwaPushUiController;
  function openOwnersEditorModal(draft, notice) {
    const list =
      Array.isArray(draft) && draft.length
        ? draft
        : ownersList().map(function (o) {
            return { key: o.key, label: o.label };
          });
    const rows = list
      .map(function (o) {
        return (
          '<div class="owner-row" data-owner-key="' +
          esc(o.key) +
          '" style="display:flex;gap:8px;align-items:center;margin-bottom:8px">' +
          '<input class="owner-row-input" type="text" maxlength="40" placeholder="Название категории" value="' +
          esc(o.label) +
          '" style="flex:1">' +
          '<button type="button" class="icon-btn danger" data-modal-action="remove-owner-row" aria-label="Удалить владельца">' + icon('x') + '</button>' +
          '</div>'
        );
      })
      .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('users') + ' Владельцы карт</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Переименуйте категории или добавьте свои (например «Муж», «Семья», «Бизнес»). Ключи карт не меняются при переименовании. При удалении владельца его карты можно перенести в другую категорию — карты не удаляются.</div>' +
      '<div id="owner-rows">' +
      rows +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="add-owner-row">' + icon('plus') + ' Добавить владельца</button>' +
      '<div class="setup-error" id="owners-error">' +
      esc(notice || '') +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="save-owners">' + icon('download') + ' Сохранить</button></div>';
    state.pendingOwnersSave = null;
    openModal(html);
  }

  function collectOwnerRows() {
    const rows = modalRoot.querySelectorAll('.owner-row');
    const out = [];
    Array.prototype.forEach.call(rows, function (row) {
      const input = row.querySelector('.owner-row-input');
      out.push({
        key: row.dataset.ownerKey || '',
        label: input ? String(input.value || '').trim() : '',
      });
    });
    return out;
  }

  function addOwnerRow() {
    const container = modalRoot.querySelector('#owner-rows');
    if (!container) return;
    const key = 'cat_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const wrap = document.createElement('div');
    wrap.className = 'owner-row';
    wrap.dataset.ownerKey = key;
    wrap.setAttribute('style', 'display:flex;gap:8px;align-items:center;margin-bottom:8px');
    wrap.innerHTML =
      '<input class="owner-row-input" type="text" maxlength="40" placeholder="Название категории" style="flex:1">' +
      '<button type="button" class="icon-btn danger" data-modal-action="remove-owner-row" aria-label="Удалить владельца">' + icon('x') + '</button>';
    container.appendChild(wrap);
    const input = wrap.querySelector('input');
    if (input) input.focus();
    haptic('selection');
  }

  function removeOwnerRow(btn) {
    const row = btn && btn.closest ? btn.closest('.owner-row') : null;
    const rows = modalRoot.querySelectorAll('.owner-row');
    const errEl = modalRoot.querySelector('#owners-error');
    if (!row) return;
    if (rows.length <= 1) {
      if (errEl) errEl.textContent = 'Нужен хотя бы один владелец';
      return;
    }
    row.remove();
    if (errEl) errEl.textContent = '';
    haptic('selection');
  }

  async function saveOwnersFromModal(btn) {
    if (state.busy) return;
    const errEl = modalRoot.querySelector('#owners-error');
    const next = collectOwnerRows();
    if (!next.length) {
      if (errEl) errEl.textContent = 'Нужен хотя бы один владелец';
      return;
    }
    if (
      next.some(function (o) {
        return !o.label || o.label.length > 40;
      })
    ) {
      if (errEl) errEl.textContent = 'У каждого владельца должно быть имя (1–40 символов)';
      return;
    }
    const existing = ownersList();
    const nextKeys = {};
    next.forEach(function (o) {
      nextKeys[o.key] = true;
    });
    const removed = existing.filter(function (o) {
      return !nextKeys[o.key];
    });
    const cards = state.data && Array.isArray(state.data.cards) ? state.data.cards : [];
    const affected = removed
      .map(function (o) {
        return {
          owner: o,
          cards: cards.filter(function (c) {
            return c.owner === o.key;
          }).length,
        };
      })
      .filter(function (x) {
        return x.cards > 0;
      });
    if (affected.length) {
      const totalCards = affected.reduce(function (s, x) {
        return s + x.cards;
      }, 0);
      const names = affected
        .map(function (x) {
          return x.owner.label + ': ' + x.cards + ' карт';
        })
        .join(', ');
      const options = next
        .map(function (o) {
          return '<option value="' + esc(o.key) + '">' + esc(o.label) + '</option>';
        })
        .join('');
      const html =
        '<div class="modal-header"><div class="modal-title">' + icon('alert') + ' Удаление владельца</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        '<div class="error-box">У удаляемых владельцев есть карты (' +
        esc(names) +
        ' — всего ' +
        totalCards +
        '). Карты не будут удалены: они перейдут в выбранную категорию.</div>' +
        '<div class="field"><label for="owner-reassign">Перенести карты в</label><select id="owner-reassign">' +
        options +
        '</select></div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="owner-reassign-back">Назад</button>' +
        '<button type="button" class="btn btn-primary" data-modal-action="confirm-owner-reassign">Перенести и сохранить</button></div>';
      state.pendingOwnersSave = next;
      openModal(html);
      return;
    }
    await submitOwners(next, null, null, btn);
  }

  async function submitOwners(next, reassignTo, successExtra, btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const payload = { owners: next };
      if (reassignTo) payload.reassignTo = reassignTo;
      const res = await callEndpoint('saveOwners', payload);
      state.pendingOwnersSave = null;
      closeModal();
      haptic('success');
      toast(
        'Владельцы сохранены' +
          (successExtra ||
            (res && res.reassigned
              ? ' · перенесено карт: ' + res.reassigned
              : '')),
      );
      await refresh();
    } catch (err) {
      haptic('error');
      const msg = err && (err.message || err.description) ? err.message || err.description : String(err);
      const errEl = modalRoot.querySelector('#owners-error') || modalRoot.querySelector('#owner-reassign-error');
      if (errEl) errEl.textContent = msg;
      else toast('' + msg, 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function confirmOwnerReassign(btn) {
    const next = state.pendingOwnersSave;
    if (!Array.isArray(next)) return;
    const select = modalRoot.querySelector('#owner-reassign');
    const target = select ? String(select.value || '') : '';
    await submitOwners(next, target, '', btn);
  }
  function findSubscription(id) {
    const list =
      state.data && Array.isArray(state.data.subscriptions) ? state.data.subscriptions : [];
    return (
      list.find(function (s) {
        return Number(s.id) === Number(id);
      }) || null
    );
  }
  function openSubscriptionPickerModal() {
    state.subscriptionQuery = '';
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('repeat') + ' Добавить подписку</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Выберите сервис из каталога или создайте «Свою подписку». Поиск работает по названию сервиса и категории.</div>' +
      '<div class="template-search-wrap">' +
      '<input id="subscription-search" class="template-search-input subscription-search-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Поиск по названию или категории…" aria-label="Поиск подписки" value="">' +
      '<button type="button" class="template-search-clear" data-modal-action="clear-subscription-search" aria-label="Очистить поиск" hidden>×</button>' +
      '</div>' +
      '<div class="subscription-template-list" id="subscription-template-list">' +
      subscriptionTemplateItemsHtml(SUBSCRIPTION_TEMPLATES) +
      '</div>' +
      '<div class="modal-actions single"><button type="button" class="btn btn-primary" data-modal-action="pick-subscription-template" data-key="custom">' + icon('edit') + ' Своя подписка</button></div>';
    openModal(html, { modalClass: 'modal-picker' });
  }

  function updateSubscriptionPeriodFields() {
    const periodEl = modalRoot.querySelector('#subscription-period');
    const wrap = modalRoot.querySelector('#subscription-period-days-wrap');
    if (!periodEl || !wrap) return;
    const isDays = periodEl.value === 'days';
    wrap.classList.toggle('hidden', !isDays);
  }

  function openSubscriptionEditModal(id, opts) {
    const existing = id ? findSubscription(id) : null;
    if (id && !existing) return;
    const tpl = opts && opts.template ? opts.template : null;
    const today = todayStr();
    let period = existing
      ? existing.period
      : tpl && tpl.period
        ? tpl.period
        : 'monthly';
    if (!['monthly', 'yearly', 'days'].includes(period)) period = 'monthly';
    let periodDays = existing
      ? existing.period_days
      : tpl && tpl.period_days
        ? tpl.period_days
        : 30;
    if (!Number.isInteger(Number(periodDays)) || Number(periodDays) < 1) periodDays = 30;
    let nextDate = existing && existing.next_date ? existing.next_date : '';
    if (!nextDate) {
      nextDate =
        period === 'yearly'
          ? addMonthsClamped(today, 12)
          : period === 'days'
            ? addDaysClient(today, Number(periodDays) || 30)
            : addMonthsClamped(today, 1);
    }
    const name = existing ? existing.name : tpl ? tpl.label || tpl.name || '' : '';
    const amount = existing ? existing.amount : tpl ? tpl.amount : '';
    const currency = existing
      ? normalizeCurrency(existing.currency)
      : tpl
        ? normalizeCurrency(tpl.currency)
        : 'RUB';
    const rubAmountValue =
      existing && existing.rub_amount != null ? existing.rub_amount : '';
    const exchangeRateValue =
      existing && existing.exchange_rate != null ? existing.exchange_rate : '';
    const isForeignCurrency = currency !== 'RUB';
    const currencyChips = SUBSCRIPTION_CURRENCIES.map(function (item) {
      const active = item.code === currency;
      return (
        '<button type="button" class="currency-chip' +
        (active ? ' active' : '') +
        '" data-modal-action="sub-currency-chip" data-currency="' +
        item.code +
        '" aria-pressed="' +
        (active ? 'true' : 'false') +
        '">' +
        esc(item.label) +
        '</button>'
      );
    }).join('');
    const isTrial = existing ? Boolean(existing.is_trial) : false;
    const remindDays =
      existing && existing.remind_days != null
        ? existing.remind_days
        : subscriptionRemindDefault(period);
    const paused = existing ? Boolean(existing.paused) : false;
    const owner = existing ? existing.owner || '' : '';
    const periodOptions = [
      ['monthly', 'Ежемесячно'],
      ['yearly', 'Ежегодно'],
      ['days', 'Каждые N дней'],
    ]
      .map(function (o) {
        return (
          '<option value="' +
          o[0] +
          '"' +
          (period === o[0] ? ' selected' : '') +
          '>' +
          o[1] +
          '</option>'
        );
      })
      .join('');
    const ownerOptions =
      '<option value="">Без владельца</option>' +
      ownersList()
        .map(function (o) {
          return (
            '<option value="' +
            esc(o.key) +
            '"' +
            (owner === o.key ? ' selected' : '') +
            '>' +
            esc(o.label || o.key) +
            '</option>'
          );
        })
        .join('');
    const currentCardId = existing && existing.card_id ? String(existing.card_id) : '';
    const activeCards = ((state.data && state.data.cards) || []).filter(function (c) {
      return c && !c.is_frozen;
    });
    const cardOptions =
      '<option value="">Не выбрана</option>' +
      activeCards
        .map(function (c) {
          const value = String(c.id);
          return (
            '<option value="' +
            esc(value) +
            '"' +
            (currentCardId === value ? ' selected' : '') +
            '>' +
            esc(formatCardName(c.name || 'Карта')) +
            '</option>'
          );
        })
        .join('');
    const title = existing ? 'Редактировать подписку' : 'Новая подписка';
    const submitLabel = existing ? icon('download') + 'Сохранить' : icon('plus') + 'Добавить';
    const html =
      '<div class="modal-header"><div class="modal-title">' +
      title +
      '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<form id="subscription-form" class="modal-form" data-id="' +
      (existing ? existing.id : '') +
      '" data-remind-touched="' +
      (existing ? '1' : '0') +
      '">' +
      '<div class="field"><label>Название сервиса</label><input name="name" type="text" maxlength="120" required placeholder="например Яндекс Плюс" value="' +
      esc(name) +
      '"></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Сумма списания</label><input name="amount" type="number" step="0.01" inputmode="decimal" min="0" required placeholder="например 399" value="' +
      (amount === '' || amount == null ? '' : esc(amount)) +
      '"></div>' +
      '<div class="field"><label>Период</label><select id="subscription-period" name="period">' +
      periodOptions +
      '</select></div>' +
      '</div>' +
      '<input type="hidden" id="subscription-currency" name="currency" value="' +
      esc(currency) +
      '">' +
      '<div class="currency-chips" role="group" aria-label="Валюта подписки">' +
      currencyChips +
      '</div>' +
      '<div id="subscription-fx-fields" class="' +
      (isForeignCurrency ? '' : ' hidden') +
      '">' +
      '<div class="section-heading">Сумма в ₽ (или курс для прогноза)</div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="subscription-rub-amount">Сумма в ₽ для прогноза</label><input id="subscription-rub-amount" name="rub_amount" type="text" inputmode="decimal" autocomplete="off" placeholder="например 2700" value="' +
      (rubAmountValue === '' ? '' : esc(rubAmountValue)) +
      '"></div>' +
      '<div class="field"><label for="subscription-exchange-rate">Курс валюты к ₽</label><input id="subscription-exchange-rate" name="exchange_rate" type="text" inputmode="decimal" autocomplete="off" placeholder="например 90" value="' +
      (exchangeRateValue === '' ? '' : esc(exchangeRateValue)) +
      '"></div>' +
      '</div>' +
      '<div class="field-hint">Нужно для ₽-прогноза кассового разрыва: укажите сумму в рублях или курс. Если заполнены оба поля, приоритет у суммы в ₽. Без них валютная подписка попадёт в список «не включено в прогноз».</div>' +
      '</div>' +
      '<div class="field"><label for="subscription-card">Карта оплаты</label><select id="subscription-card" name="card_id">' +
      cardOptions +
      '</select><div class="field-hint">Если выбрана карта — списание увеличит её долг; «Не выбрана» — прямой расход с накопительного счёта.</div></div>' +
      '<div class="field' +
      (period === 'days' ? '' : ' hidden') +
      '" id="subscription-period-days-wrap"><label>Интервал, дней</label><input name="period_days" type="number" inputmode="numeric" min="1" max="36500" value="' +
      esc(periodDays) +
      '"><div class="field-hint">Используется для периода «Каждые N дней».</div></div>' +
      '<div class="field-row">' +
      '<div class="field"><label>Следующее списание / конец триала</label><input name="next_date" type="date" required value="' +
      esc(nextDate) +
      '"><div class="field-hint">Любой год, включая 2030+ (например, до 2031 года).</div></div>' +
      '<div class="field"><label>Напомнить за, дней</label><input id="subscription-remind-days" name="remind_days" type="number" inputmode="numeric" min="0" max="365" value="' +
      esc(remindDays) +
      '"></div>' +
      '</div>' +
      '<div class="field"><label>Владелец (опционально)</label><select name="owner">' +
      ownerOptions +
      '</select></div>' +
      '<div class="subscription-trial-box">' +
      '<label class="checkbox-row" for="subscription-is-trial"><input type="checkbox" id="subscription-is-trial" name="is_trial"' +
      (isTrial ? ' checked' : '') +
      '><span>Бесплатный пробный период (триал)</span></label>' +
      '<div class="quick-buttons subscription-trial-quick">' +
      '<button type="button" class="btn btn-ghost" data-modal-action="sub-trial-1m">+1 мес</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="sub-trial-3m">+3 мес</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="sub-trial-custom">Свой срок / дата</button>' +
      '</div>' +
      '<div class="field-hint">Кнопки +1/+3 мес включают триал и ставят дату окончания от сегодня. Для долгосрочной предоплаты укажите дату в поле выше.</div>' +
      '</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="subscription-paused" name="paused"' +
      (paused ? ' checked' : '') +
      '><label for="subscription-paused">На паузе</label></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="submit" class="btn btn-primary">' +
      submitLabel +
      '</button></div>' +
      '</form>';
    openModal(html);
  }

  async function submitSubscriptionForm(form) {
    if (state.busy) return;
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    if (!name) {
      toast('Укажите название подписки', 'error');
      return;
    }
    const amountRaw = String(fd.get('amount') == null ? '' : fd.get('amount')).trim();
    const amount = amountRaw === '' ? 0 : parseDecimal(amountRaw);
    if (!Number.isFinite(amount) || amount < 0) {
      toast('Некорректная сумма подписки', 'error');
      return;
    }
    const period = String(fd.get('period') || 'monthly').trim();
    let periodDays = null;
    if (period === 'days') {
      const parsed = Number(String(fd.get('period_days') || '').trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 36500) {
        toast('Укажите интервал в днях (1–36500)', 'error');
        return;
      }
      periodDays = parsed;
    }
    const nextDate = String(fd.get('next_date') || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      toast('Укажите дату следующего списания или окончания триала', 'error');
      return;
    }
    const remindRaw = String(fd.get('remind_days') || '').trim();
    const remindDays = remindRaw === '' ? subscriptionRemindDefault(period) : Number(remindRaw);
    if (!Number.isInteger(remindDays) || remindDays < 0 || remindDays > 365) {
      toast('Напомнить за: целое число дней 0–365', 'error');
      return;
    }
    const currency = String(fd.get('currency') || 'RUB').trim().toUpperCase();
    let rubAmount = null;
    let exchangeRate = null;
    if (currency !== 'RUB') {
      const rubRaw = String(fd.get('rub_amount') == null ? '' : fd.get('rub_amount')).trim();
      if (rubRaw !== '') {
        const parsedRub = parseDecimal(rubRaw);
        if (!Number.isFinite(parsedRub) || parsedRub <= 0) {
          toast('Сумма в ₽ для прогноза должна быть больше 0', 'error');
          return;
        }
        rubAmount = round2(parsedRub);
      }
      const rateRaw = String(
        fd.get('exchange_rate') == null ? '' : fd.get('exchange_rate'),
      ).trim();
      if (rateRaw !== '') {
        const parsedRate = parseDecimal(rateRaw);
        if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
          toast('Курс для прогноза должен быть больше 0', 'error');
          return;
        }
        exchangeRate = Math.round(parsedRate * 10000) / 10000;
      }
    }
    const payload = {
      name: name,
      amount: round2(amount),
      currency: currency,
      rub_amount: rubAmount,
      exchange_rate: exchangeRate,
      card_id: String(fd.get('card_id') || '').trim() || null,
      period: period,
      period_days: periodDays,
      next_date: nextDate,
      is_trial: Boolean(fd.get('is_trial')),
      remind_days: remindDays,
      paused: Boolean(fd.get('paused')),
      owner: String(fd.get('owner') || '').trim(),
    };
    if (form.dataset.id) payload.id = Number(form.dataset.id);
    state.busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSubscription', payload);
      closeModal();
      haptic('success');
      toast(form.dataset.id ? 'Подписка обновлена' : 'Подписка добавлена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function advanceSubscriptionAction(id, btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('advanceSubscription', { id: Number(id) });
      const sub = res && res.subscription ? res.subscription : null;
      haptic('success');
      toast(
        'Следующее списание: ' +
          (sub && sub.next_date ? formatDateRu(sub.next_date) : '—'),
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

  async function toggleSubscriptionPaused(id, btn) {
    const sub = findSubscription(id);
    if (!sub || state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSubscription', { id: Number(id), paused: !sub.paused });
      haptic('success');
      toast(sub.paused ? 'Подписка возобновлена' : 'Подписка на паузе');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function deleteSubscriptionAction(id) {
    const sub = findSubscription(id);
    if (!sub || state.busy) return;
    if (!window.confirm('Удалить подписку «' + sub.name + '»?')) return;
    state.busy = true;
    try {
      await callEndpoint('deleteSubscription', { id: Number(id) });
      haptic('success');
      toast('Подписка удалена');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
    }
  }
  function openYandexTokenLink() {
    const clientId = yandexClientId();
    if (!clientId) {
      toast('Не указан Client ID приложения Яндекс OAuth', 'error');
      return;
    }
    const url = buildYandexTokenAuthUrl(clientId);
    openExternalUrl(url);
    haptic('selection');
  }

  function openYandexManualTokenModal() {
    if (!getPendingYandexManualToken()) return;
    const standalone = !isTelegramMiniApp(getTg());
    const hint =
      'Яндекс вернул токен. Скопируйте его и вставьте в Telegram Mini App → «Настройки» → «Синхронизация и бэкапы» → «OAuth-токен Яндекс Диска».' +
      (standalone
        ? ' В автономном режиме токен также можно сразу применить в локальном сейфе на этом устройстве.'
        : '');
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('cloud') + ' Ваш OAuth-токен Яндекс Диска</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">' +
      hint +
      '</div>' +
      '<div class="field"><label for="yandex-manual-token">Токен</label><textarea id="yandex-manual-token" rows="3" readonly autocomplete="off" spellcheck="false">' +
      esc(getPendingYandexManualToken()) +
      '</textarea></div>' +
      '<div class="modal-actions">' +
      (standalone
        ? '<button type="button" class="btn btn-ghost" data-modal-action="apply-yandex-manual-token">' + icon('download') + ' Применить токен локально</button>'
        : '') +
      '<button type="button" class="btn btn-primary" data-modal-action="copy-yandex-manual-token">' + icon('copy') + ' Скопировать токен</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
    openModal(html);
  }

  function maybeShowYandexManualTokenModal() {
    if (isYandexManualTokenModalShown() || !getPendingYandexManualToken()) return;
    if (modalRoot.innerHTML.trim()) return;
    setYandexManualTokenModalShown(true);
    openYandexManualTokenModal();
  }

  async function copyYandexManualToken(btn) {
    const token = getPendingYandexManualToken();
    if (!token) return;
    const area = modalRoot.querySelector('#yandex-manual-token');
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(token);
        copied = true;
      }
    } catch (err) {
      copied = false;
    }
    if (!copied && area) {
      try {
        area.focus();
        area.select();
        copied = Boolean(document.execCommand && document.execCommand('copy'));
      } catch (err) {
        copied = false;
      }
    }
    if (copied) {
      haptic('success');
      if (btn) btn.textContent = 'Токен скопирован';
      toast('Токен скопирован — вставьте его в Telegram Mini App');
    } else {
      if (area) {
        area.focus();
        area.select();
      }
      haptic('error');
      toast('Не удалось скопировать — выделите токен и скопируйте вручную', 'error');
    }
  }

  async function applyYandexManualToken(btn) {
    const token = getPendingYandexManualToken();
    if (!token || state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await ensureLocalBackend();
      const backend = window.CardMinderBackend;
      if (!backend || !backend.sync || typeof backend.sync.setToken !== 'function') {
        toast('Локальный сейф недоступен', 'error');
        if (btn) btn.disabled = false;
        return;
      }
      let status = 'unlocked';
      try {
        if (backend.vault && typeof backend.vault.status === 'function') {
          status = await backend.vault.status();
        }
      } catch (err) {
        status = 'unlocked';
      }
      if (status !== 'unlocked') {
        setPendingOAuthToken(token);
        haptic('selection');
        toast(
          status === 'empty'
            ? 'Создайте сейф — токен применится автоматически'
            : 'Разблокируйте сейф — токен применится автоматически',
        );
        closeModal();
        return;
      }
      await backend.sync.setToken({ token: token, validate: true });
      haptic('success');
      toast('Яндекс Диск подключён на этом устройстве');
      closeModal();
      await refreshSyncState();
    } catch (err) {
      haptic('error');
      toast(
        'Не удалось применить токен: ' +
          (err && err.message ? err.message : String(err)),
        'error',
      );
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function saveYandexBackupTokenAction(btn) {
    if (state.busy) return;
    const input = document.getElementById('yandex-backup-token');
    const value = String(input ? input.value : '').trim();
    if (!value) {
      toast('Введите OAuth-токен Яндекс Диска', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    let saved = false;
    try {
      await callEndpoint('saveSettings', { yandex_backup_token: value });
      if (input) input.value = '';
      haptic('success');
      toast('Токен Яндекс Диска сохранён');
      saved = true;
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
    if (saved) await refresh();
  }

  async function clearYandexBackupTokenAction(btn) {
    if (state.busy) return;
    if (!window.confirm('Очистить OAuth-токен Яндекс Диска?')) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    let cleared = false;
    try {
      await callEndpoint('saveSettings', { yandex_backup_token: '' });
      haptic('success');
      toast('Токен Яндекс Диска очищен');
      cleared = true;
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
    if (cleared) await refresh();
  }

  function openTelegramSyncConflictModal(res) {
    const local = (res && res.local) || {};
    const remote = (res && res.remote) || {};
    const localCards = local.cards != null ? local.cards : '?';
    const remoteCards = remote.cards != null ? remote.cards : '?';
    const fmtOpt = function (v) {
      return v ? formatDateTimeMsk(v) + ' МСК' : '—';
    };
    const localIso = local.updated_at || local.exported_at || local.last_synced_at;
    const remoteIso = remote.modified || remote.exported_at;
    const choiceClasses = syncConflictChoiceClasses(localIso, remoteIso);
    const remoteSize = remote.size != null ? formatBackupSize(remote.size) : '—';
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('alert') + ' Конфликт синхронизации с Яндекс Диском</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="error-box">Данные в облаке Telegram и в файле <b>app:/backups/kruglik-getTg()-sync.json</b> на Яндекс Диске отличаются. Выберите, какую версию оставить.</div>' +
      '<div class="modal-info">' +
      '<div><b>Облако Telegram:</b> карт ' +
      esc(String(localCards)) +
      ' · дата ' +
      esc(fmtOpt(localIso)) +
      '</div>' +
      '<div><b>Яндекс-бэкап:</b> карт ' +
      esc(String(remoteCards)) +
      ' · дата ' +
      esc(fmtOpt(remoteIso)) +
      ' · размер ' +
      esc(remoteSize) +
      (remote.md5 ? ' · md5 ' + esc(String(remote.md5).slice(0, 8)) : '') +
      '</div></div>' +
      '<div class="modal-actions" style="flex-direction:column;align-items:stretch">' +
      '<button type="button" class="' +
      choiceClasses.remote +
      '" data-modal-action="sync-yandex-backup-download">' + icon('download') + ' Скачать из Яндекс Диска (заменить облако Telegram)</button>' +
      '<button type="button" class="' +
      choiceClasses.local +
      '" data-modal-action="sync-yandex-backup-upload">' + icon('upload') + ' Загрузить облако Telegram на Яндекс Диск</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '</div>';
    openModal(html);
  }

  async function syncYandexBackupNowAction(btn, conflictChoice, opts) {
    if (state.busy) return { ok: false, busy: true };
    const silent = Boolean(opts && opts.silent);
    state.busy = true;
    if (btn) btn.disabled = true;
    updateHeaderSyncButton();
    let synced = false;
    let result = { ok: false };
    try {
      const payload = conflictChoice ? { conflictChoice: conflictChoice } : {};
      const res = await callEndpoint('syncYandexBackup', payload);
      if (res && res.status === 'conflict') {
        openTelegramSyncConflictModal(res);
        result = { ok: false, conflict: true };
        return result;
      }
      haptic('success');
      synced = true;
      markSyncCompleted((res && res.at) || new Date().toISOString());
      if (res && res.action === 'downloaded') {
        if (!silent) {
          toast(
            'Данные обновлены из Яндекс Диска' +
              (res.cards != null ? ' · карт: ' + res.cards : ''),
          );
        }
        // Снимаем busy до refresh, чтобы кнопки настроек не остались disabled.
        state.busy = false;
        await refresh();
        result = { ok: true, action: 'downloaded' };
        return result;
      }
      if (!silent) {
        if (res && res.action === 'uploaded') {
          toast(
            'Данные выгружены на Яндекс Диск' +
              (res.cards != null ? ' · карт: ' + res.cards : ''),
          );
        } else if (res && res.action === 'up_to_date') {
          toast('Синхронизировано: изменений нет');
        } else {
          toast(
            'Синхронизация завершена' +
              (res && res.cards != null ? ' · карт: ' + res.cards : ''),
          );
        }
      }
      result = { ok: true, action: res && res.action ? res.action : '' };
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      result = { ok: false, error: err };
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      updateHeaderSyncButton();
    }
    if (synced) await refresh();
    return result;
  }
  function openBackupExportModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('download') + ' Экспорт бэкапа</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="error-box">JSON-файл содержит все карты, суммы и историю <b>в открытом виде</b>. Не пересылайте его в мессенджерах и не храните в облаке без защиты. Для хранения и переноса лучше скачать зашифрованный сейф.</div>' +
      '<div class="field-hint">Зашифрованный файл <b>.enc</b> защищён вашей парольной фразой; для его открытия понадобится та же фраза.</div>' +
      '<button type="button" class="btn btn-primary" data-modal-action="export-backup-encrypted">' + icon('lock') + ' Скачать зашифрованный сейф (.enc)</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="share-backup-encrypted">' + icon('upload') + ' Сохранить в Файлы (.enc)</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="export-backup-json">' + icon('receipt') + ' Скачать JSON (не зашифрован)</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="share-backup-json">' + icon('upload') + ' Сохранить в Файлы</button>' +
      '<div class="field-hint">На iPhone кнопка «Сохранить в Файлы» открывает системное меню «Поделиться»: выберите «Сохранить в Файлы». Если меню недоступно, файл скачается обычным способом.</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button></div>';
    openModal(html);
  }

  async function exportJsonBackupStandalone(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('exportBackupFile', {});
      const saved = await deliverFile(
        res.filename || 'kruglik-backup.json',
        res.mime || 'application/json',
        res.content || '',
      );
      if (saved.cancelled) return;
      if (saved.fallback) {
        openFileShareModal(
          saved.filename || res.filename || 'kruglik-backup.json',
          saved.mime || res.mime || 'application/json',
          saved.content || res.content || '',
          'Файл бэкапа готов. Нажмите «Скачать / открыть» или «Поделиться», чтобы сохранить JSON.',
        );
        return;
      }
      if (!saved.saved) throw new Error(saved.message || 'Не удалось сохранить файл');
      haptic('success');
      toast(
        (saved.shared ? 'Бэкап передан: ' : 'Бэкап сохранён: ') +
          (res.filename || 'kruglik-backup.json') +
          ' (' +
          (res.cards != null ? res.cards : 15) +
          ' карт)',
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function shareJsonBackup(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('exportBackupFile', {});
      const filename = res.filename || 'kruglik-backup.json';
      const result = await shareBackupFile(filename, res.content || '');
      if (result.cancelled) return;
      if (!result.shared && !result.downloaded) {
        throw new Error(result.message || 'Не удалось сохранить файл');
      }
      haptic('success');
      toast(
        (result.shared ? 'Бэкап передан в «Файлы»: ' : 'Бэкап сохранён: ') +
          filename +
          ' (' +
          (res.cards != null ? res.cards : 15) +
          ' карт)',
      );
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function shareEncryptedBackup(btn) {
    if (state.busy) return;
    if (
      !vaultSupport() ||
      typeof window.CardMinderBackend.vault.exportEncrypted !== 'function'
    ) {
      toast('Зашифрованный экспорт недоступен', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await window.CardMinderBackend.vault.exportEncrypted();
      const filename = res.filename || 'kruglik-vault.enc';
      const result = await shareBackupFile(filename, res.content || '');
      if (result.cancelled) return;
      if (!result.shared && !result.downloaded) {
        throw new Error(result.message || 'Не удалось сохранить файл');
      }
      haptic('success');
      toast(
        (result.shared
          ? 'Зашифрованный сейф передан в «Файлы»: '
          : 'Зашифрованный сейф сохранён: ') + filename,
      );
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function downloadEncryptedBackup(btn) {
    if (state.busy) return;
    if (
      !vaultSupport() ||
      typeof window.CardMinderBackend.vault.exportEncrypted !== 'function'
    ) {
      toast('Зашифрованный экспорт недоступен', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const res = await window.CardMinderBackend.vault.exportEncrypted();
      const saved = await deliverFile(
        res.filename || 'kruglik-vault.enc',
        res.mime || 'application/octet-stream',
        res.content || '',
      );
      if (saved.cancelled) return;
      if (saved.fallback) {
        openFileShareModal(
          saved.filename || res.filename || 'kruglik-vault.enc',
          saved.mime || res.mime || 'application/octet-stream',
          saved.content || res.content || '',
          'Зашифрованный сейф готов. Нажмите «Скачать / открыть» или «Поделиться».',
        );
        return;
      }
      if (!saved.saved) throw new Error(saved.message || 'Не удалось сохранить файл');
      haptic('success');
      toast(
        (saved.shared ? 'Зашифрованный сейф передан: ' : 'Зашифрованный сейф сохранён: ') +
          (res.filename || 'kruglik-vault.enc'),
      );
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function downloadBackup(btn) {
    if (state.busy) return;
    if (getAppMode() === 'local' && vaultSupport()) {
      openBackupExportModal();
      return;
    }
    if (getAppMode() === 'local') {
      await exportJsonBackupStandalone(btn);
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const data = await callEndpoint('exportData', {});
      haptic('success');
      toast(
        'Бэкап отправлен в чат с ботом (' +
          (data.cards != null ? data.cards : 15) +
          ' карт)',
      );
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function exportIcs(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    const scope = normalizeIcsScope(btn && btn.dataset ? btn.dataset.scope : 'all');
    const scopeLabel =
      scope === 'cards'
        ? 'карты'
        : scope === 'subscriptions'
          ? 'подписки'
          : 'все уведомления';
    const payload = { horizon: state.timelineHorizon, scope: scope };
    try {
      if (getAppMode() === 'local') {
        const res = await callEndpoint('exportIcsFile', payload);
        const defaultFilename =
          'kruglik-' +
          (scope === 'all' ? 'notifications' : scope) +
          '-' +
          state.timelineHorizon +
          'd.ics';
        const saved = await deliverFile(
          res.filename || defaultFilename,
          res.mime || 'text/calendar',
          res.content || '',
          { iosCalendar: true, allowShare: false },
        );
        if (saved.cancelled) return;
        if (saved.calendarOpened) {
          haptic('success');
          toast('Открываем добавление в Календарь…');
          return;
        }
        if (saved.fallback) {
          openFileShareModal(
            saved.filename || res.filename || defaultFilename,
            saved.mime || res.mime || 'text/calendar',
            saved.content || res.content || '',
            'Файл .ics готов. Нажмите «Скачать / открыть» или «Поделиться» и выберите «Календарь» / «Файлы».',
          );
          return;
        }
        if (!saved.saved) throw new Error(saved.message || 'Не удалось сохранить файл');
        haptic('success');
        toast(
          (saved.shared ? '.ics передан (' : '.ics сохранён (') +
            scopeLabel +
            ' · ' +
            (res.events != null ? res.events : 0) +
            ' событий на ' +
            (res.horizon || state.timelineHorizon) +
            ' дн.)',
        );
      } else {
        const res = await callEndpoint('exportIcs', payload);
        haptic('success');
        toast(
          '.ics отправлен в чат (' +
            scopeLabel +
            ' · ' +
            (res.events != null ? res.events : 0) +
            ' событий на ' +
            (res.horizon || state.timelineHorizon) +
            ' дн.)',
        );
      }
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function saveNotifySettings(btn) {
    if (state.busy) return;
    const hourEl = document.getElementById('notify-hour');
    const reportEl = document.getElementById('notify-report');
    const hour = hourEl ? Number(hourEl.value) : 10;
    const reportEnabled = reportEl ? Boolean(reportEl.checked) : true;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', {
        notification_hour_msk: hour,
        report_enabled: reportEnabled,
      });
      haptic('success');
      toast('Настройки уведомлений сохранены');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function sendTest(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('testNotify', {});
      haptic('success');
      toast(
        getAppMode() === 'local'
          ? 'Тестовое уведомление показано'
          : 'Тестовое уведомление отправлено',
      );
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }
  const ONBOARDING_KEY = 'cardminder_onboarding_seen_v1';

  function isOnboardingSeen() {
    try {
      return localStorage.getItem(ONBOARDING_KEY) === '1';
    } catch (err) {
      return true;
    }
  }

  function markOnboardingSeen() {
    try {
      localStorage.setItem(ONBOARDING_KEY, '1');
    } catch (err) {
      debugLog('markOnboardingSeen', err);
    }
  }

  function maybeShowOnboarding() {
    if (state.onboardingChecked) return;
    state.onboardingChecked = true;
    if (isOnboardingSeen()) return;
    if (modalRoot.innerHTML.trim()) return;
    openOnboardingModal();
  }

  function openOnboardingModal() {
    const features = [
      [
        '1. ' + icon('card') + ' Умный выбор карты и кредитная карусель',
        'Подбор самой выгодной карты перед покупкой («Какой картой платить сегодня?»), расчёт цены пропуска грейса и счётчик пассивного дохода на накопительном счёте.',
      ],
      [
        '2. ' + icon('receipt') + ' Единый учёт счетов, операций и подписок',
        '4 вкладки — Карты, Операции, Счета и Аналитика; сквозная бухгалтерия: траты, пополнения и переводы с кредиток на накопительный счёт; подписки в разных валютах.',
      ],
      [
        '3. ' + icon('receipt') + ' Сканер QR-чеков и архив',
        'Распознавание кассовых чеков камерой, по фото или по строке QR; загрузка товаров и сохранение фото чеков на Яндекс Диск.',
      ],
      [
        '4. ' + icon('lock') + ' Приватность и кроссплатформенность',
        'Нативный Telegram Mini App, зашифрованный офлайн-сейф (AES-256-GCM) в PWA и Android, синхронизация с Яндекс Диском или локальный экспорт/импорт (подключение — в разделе «Настройки»).',
      ],
    ];
    const featuresHtml = features
      .map(function (f) {
        return '<div class="rule-item"><b>' + f[0] + '</b><br>' + f[1] + '</div>';
      })
      .join('');
    const html =
      '<div class="modal-header"><div class="modal-title">Возможности Круглика ' + esc(APP_VERSION) + '</div>' +
      '<button type="button" class="modal-close" data-modal-action="close-onboarding" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Ключевые возможности:</div>' +
      '<div class="rules-list">' +
      featuresHtml +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="close-onboarding">Понятно, начать</button></div>';
    openModal(html);
  }

  function openImportPreviewModal(parsed, filename) {
    const data = parsed && parsed.backup && !Array.isArray(parsed.cards) ? parsed.backup : parsed;
    if (!data || !Array.isArray(data.cards)) {
      toast('В файле нет массива cards — это не бэкап Круглика', 'error');
      return;
    }
    const cardsCount = Array.isArray(data && data.cards) ? data.cards.length : 0;
    const historyCount = Array.isArray(data && data.history) ? data.history.length : 0;
    const savingsCount = Array.isArray(data && data.savings_history)
      ? data.savings_history.length
      : 0;
    const rate =
      data && data.settings && Number.isFinite(Number(data.settings.rate))
        ? Number(data.settings.rate)
        : null;
    const names = Array.isArray(data && data.cards)
      ? data.cards
          .slice(0, 8)
          .map(function (c) {
            return '<li>' + esc(formatCardName((c && c.name) || '') || '—') + '</li>';
          })
          .join('')
      : '';
    state.pendingImport = parsed;
    state.pendingImportName = filename;
    const html =
      '<div class="modal-header"><div class="modal-title">Импорт из JSON</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="modal-info"><div>Файл: <b>' +
      h`${filename}` +
      '</b></div><div>Карт: <b>' +
      cardsCount +
      '</b> · история: <b>' +
      historyCount +
      '</b> · месяцев доходности: <b>' +
      savingsCount +
      '</b></div>' +
      (rate != null ? '<div>Ставка в бэкапе: <b>' + percentHtml(rate) + '</b></div>' : '') +
      (names ? '<div>Карты: <ul class="items-list">' + names + '</ul></div>' : '') +
      '</div>' +
      '<div class="error-box">Импорт полностью заменит текущие карты, настройки, историю платежей и доходности. При ошибке данные автоматически вернутся как были.</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="confirm-import">' + icon('download') + ' Импортировать</button></div>';
    openModal(html);
  }

  async function runImport() {
    if (state.busy || state.pendingImport == null) return;
    const parsed = state.pendingImport;
    state.busy = true;
    const btn = modalRoot.querySelector('[data-modal-action="confirm-import"]');
    if (btn) btn.disabled = true;
    try {
      const res = await callEndpoint('importData', { backup: parsed });
      state.pendingImport = null;
      closeModal();
      haptic('success');
      toast('Импортировано карт: ' + (res.cards || 0));
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function undoLastPayment(historyId, btn) {
    if (state.busy) return;
    if (!window.confirm('Отменить платёж и вернуть прежние долг/дату/график карты?')) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('undoPayment', { history_id: historyId || undefined });
      haptic('success');
      toast('Платёж отменён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  function openTimelineFromPush() {
    closeModal();
    if (state.tab !== 'timeline') {
      state.tab = 'timeline';
      if (state.data && !state.vaultGate) {
        render();
        if (viewEl) viewEl.scrollTop = 0;
      }
    }
  }

  function handleTimelineHash() {
    try {
      const hash = String((window.location && window.location.hash) || '').toLowerCase();
      if (hash === '#timeline' || hash.indexOf('#timeline&') === 0) {
        openTimelineFromPush();
      }
    } catch (err) {
      debugLog('handleTimelineHash', err);
    }
  }


  return {
    queueTelegramNotifications: queueTelegramNotifications,
    openTimelineFromPush: openTimelineFromPush,
    handleTimelineHash: handleTimelineHash,
    clearTelegramReminders: clearTelegramReminders,
    setTelegramAutoBackup: setTelegramAutoBackup,
    setYandexAutoUpload: setYandexAutoUpload,
    setTelegramNotifyEnabled: setTelegramNotifyEnabled,
    sendTelegramTest: sendTelegramTest,
    isPwaPushContext: isPwaPushContext,
    isIosPushClient: isIosPushClient,
    isStandalonePushMode: isStandalonePushMode,
    isPwaPushSupported: isPwaPushSupported,
    queuePwaPushNotifications: queuePwaPushNotifications,
    setPwaPushEnabled: setPwaPushEnabled,
    sendPwaPushTest: sendPwaPushTest,
    openOwnersEditorModal: openOwnersEditorModal,
    collectOwnerRows: collectOwnerRows,
    addOwnerRow: addOwnerRow,
    removeOwnerRow: removeOwnerRow,
    saveOwnersFromModal: saveOwnersFromModal,
    submitOwners: submitOwners,
    confirmOwnerReassign: confirmOwnerReassign,
    findSubscription: findSubscription,
    openSubscriptionPickerModal: openSubscriptionPickerModal,
    updateSubscriptionPeriodFields: updateSubscriptionPeriodFields,
    openSubscriptionEditModal: openSubscriptionEditModal,
    submitSubscriptionForm: submitSubscriptionForm,
    advanceSubscriptionAction: advanceSubscriptionAction,
    toggleSubscriptionPaused: toggleSubscriptionPaused,
    deleteSubscriptionAction: deleteSubscriptionAction,
    openYandexTokenLink: openYandexTokenLink,
    openYandexManualTokenModal: openYandexManualTokenModal,
    maybeShowYandexManualTokenModal: maybeShowYandexManualTokenModal,
    copyYandexManualToken: copyYandexManualToken,
    applyYandexManualToken: applyYandexManualToken,
    saveYandexBackupTokenAction: saveYandexBackupTokenAction,
    clearYandexBackupTokenAction: clearYandexBackupTokenAction,
    openTelegramSyncConflictModal: openTelegramSyncConflictModal,
    syncYandexBackupNowAction: syncYandexBackupNowAction,
    openBackupExportModal: openBackupExportModal,
    exportJsonBackupStandalone: exportJsonBackupStandalone,
    shareJsonBackup: shareJsonBackup,
    shareEncryptedBackup: shareEncryptedBackup,
    downloadEncryptedBackup: downloadEncryptedBackup,
    downloadBackup: downloadBackup,
    exportIcs: exportIcs,
    saveNotifySettings: saveNotifySettings,
    sendTest: sendTest,
    isOnboardingSeen: isOnboardingSeen,
    markOnboardingSeen: markOnboardingSeen,
    maybeShowOnboarding: maybeShowOnboarding,
    openOnboardingModal: openOnboardingModal,
    openImportPreviewModal: openImportPreviewModal,
    runImport: runImport,
    undoLastPayment: undoLastPayment,
  };
}

