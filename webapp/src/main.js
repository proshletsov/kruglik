/* Круглик Mini App — ядро UI.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import {
  APP_VERSION,
  buildYandexTokenAuthUrl,
  SUBSCRIPTION_TEMPLATES,
  SUBSCRIPTION_CURRENCIES,
  addMonthsClamped,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  ACCOUNT_TYPES,
  TRANSACTION_TYPES_UI,
} from './constants.js';

import { normalizeIcsScope } from '../../tgcloud/lib/ics.js';

import { calculateCarouselProfit } from '../../tgcloud/lib/picker.js';


import {
  esc,
  round2,
  fmtMoney,
  normalizeCurrency,
  parseDecimal,
  formatNumberInput,
  formatCardName,
  mskDateString,
  formatDateRu,
  formatDateTimeMsk,
  addDaysClient,
  h,
} from './format.js';

import { resolveSavingsBalance } from '../../tgcloud/lib/savings.js';

import {
  nowrapHtml,
  moneyHtml,
  percentText,
  percentHtml,
  moneyText,
} from './format-ui.js';

import { createAppRuntimeController } from './app-runtime.js';
import { createCardModalsController } from './card-modals.js';
import { createThemeController } from './theme.js';
import { createApkUpdateController } from './apk-update.js';
import { createPaymentPreviewController } from './payment-preview.js';
import { createYandexSyncController } from './yandex-sync.js';
import { createReceiptsUiController } from './receipts-ui.js';
import { createEventHandlersController } from './handlers.js';
import { createVaultUiController } from './vault-ui.js';
import { createCardsRenderController } from './render-cards.js';
import { createOperationsRenderController } from './render-operations.js';
import { createSettingsRenderController } from './render-settings.js';

import { subscriptionRemindDefault } from './subscriptions.js';

import { icon } from './icons.js';
import { debugLog } from './debug.js';
import {
  getTg,
  waitForTelegramScript,
  getInitData,
  isTelegramMiniApp,
  applyTelegramMiniAppUi,
  setTelegramBackButtonVisible,
} from './telegram.js';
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

  let tg = getTg();

  const ANDROID_BRIDGE = window.CardMinderAndroid || null;
  const IS_PWA = Boolean(window.CARDMINDER_PWA);
  // Режим определяется в init() после загрузки telegram-web-app.js:
  // внутри Telegram Mini App (валидный initData/WebApp) — облачный профиль tgcloud
  // для владельца; остальные участники сообщества работают в приватном локальном
  // режиме (флаг cardminder_tg_local_mode_<userId>). PWA/APK — локальный сейф.
  let APP_MODE = 'telegram';

  const appRuntimeController = createAppRuntimeController({
    debugLog: debugLog,
    getTg: function () {
      return tg;
    },
    setTg: function (value) {
      tg = value;
    },
    getAppMode: function () {
      return APP_MODE;
    },
    setAppMode: function (value) {
      APP_MODE = value;
    },
    getAndroidBridge: function () {
      return ANDROID_BRIDGE;
    },
    toast: toast,
    haptic: haptic,
    openModal: openModal,
    closeModal: closeModal,
    render: render,
    queueTelegramNotifications: queueTelegramNotifications,
    queuePwaPushNotifications: function () {
      return queuePwaPushNotifications();
    },
    refreshSyncState: function () {
      return refreshSyncState();
    },
    maybeOpenDeepLink: function () {
      return maybeOpenDeepLink();
    },
    maybeShowOnboarding: function () {
      return maybeShowOnboarding();
    },
    vaultSupport: function () {
      return vaultSupport();
    },
    openVaultGate: function () {
      return openVaultGate();
    },
    isAppLockedOrEmpty: function () {
      return isAppLockedOrEmpty();
    },
    maybeResumeNewDeviceRestore: function () {
      return maybeResumeNewDeviceRestore();
    },
    processPendingOAuth: function () {
      return processPendingOAuth();
    },
    hasSyncSupport: function () {
      return hasSyncSupport();
    },
    hasYandexBackupToken: function () {
      return hasYandexBackupToken();
    },
    isYandexAutoUploadEnabled: function (settings) {
      return isYandexAutoUploadEnabled(settings);
    },
  });
  const {
    state,
    PAYMENTS_VIEW_STORAGE_KEY,
    SYNC_DIRTY_STORAGE_KEY,
    SYNC_LAST_AT_STORAGE_KEY,
    isTelegramLocalModePreferred,
    privateModeBannerHtml,
    applyStandaloneViewportHeight,
    consumePendingOAuth,
    randomOAuthState,
    clearYandexOAuthHash,
    getPendingYandexManualToken,
    setPendingYandexManualToken,
    isYandexManualTokenModalShown,
    setYandexManualTokenModalShown,
    setPendingOAuthToken,
    ownersList,
    normalizePaymentsView,
    isEndOfMonthCardType,
    isTrancheCardType,
    findCardTemplate,
    rememberSyncLastAt,
    isCloudSyncConfigured,
    updateHeaderSyncButton,
    markSyncDirty,
    markSyncCompleted,
    callEndpoint,
    ensureLocalBackend,
    shouldAutoFocusPickerInput,
    shareBackupFile,
    deliverFile,
    openFileShareModal,
    clearLegacyStateCache,
    syncLocalNotifications,
    refresh,
    setAppModeUi,
    openSecondaryMenuModal,
    openSafeSettingsModal,
    openHelpModal,
    checkOwnerCloudAccess,
  } = appRuntimeController;

  let toastTimer = null;

  const viewEl = document.getElementById('view');
  const modalRoot = document.getElementById('modal-root');
  const pullEl = document.getElementById('pull-indicator');
  const toastEl = document.getElementById('toast');
  const importInput = document.getElementById('import-input');
  const tabbarEl = document.getElementById('tabbar');

  /* ---------------- Тема оформления ---------------- */

  const themeController = createThemeController({
    state: state,
    getTg: function () {
      return tg;
    },
    getViewEl: function () {
      return viewEl;
    },
    debugLog: debugLog,
    haptic: haptic,
  });
  const {
    bindThemeMediaListener,
    updateThemeOptionButtons,
    applyTheme,
    applyTelegramTheme,
    applyStandaloneTheme,
    themeOptionHtml,
    handleThemeStorageChange,
  } = themeController;

  /* ---------------- Telegram ---------------- */

  function handleTelegramBack() {
    if (modalRoot.innerHTML.trim()) closeModal();
    else if (state.tab !== 'cards') switchTab('cards');
  }

  function isTelegramDesktopEnv() {
    try {
      if (tg && String(tg.platform || '').toLowerCase() === 'tdesktop') return true;
      const raw =
        String((window.location && window.location.hash) || '') +
        '&' +
        String((window.location && window.location.search) || '');
      return /[?&#]tgWebAppPlatform=tdesktop(?:&|#|$)/i.test(raw);
    } catch (err) {
      return false;
    }
  }

  function isOwnServiceWorkerRegistration(reg) {
    try {
      if (!reg) return false;
      let ownScope = '';
      let ownScript = '';
      try {
        ownScope = new URL('./', window.location.href).href;
        ownScript = new URL('./sw.js', window.location.href).href;
      } catch (err) {
        return false;
      }
      if (ownScope && String(reg.scope || '') === ownScope) return true;
      const workers = [reg.active, reg.waiting, reg.installing].filter(Boolean);
      return Boolean(
        ownScript &&
          workers.some(function (w) {
            return String((w && w.scriptURL) || '') === ownScript;
          }),
      );
    } catch (err) {
      return false;
    }
  }

  function unregisterServiceWorkersForDesktop() {
    if (!isTelegramDesktopEnv()) return false;
    try {
      if (
        navigator.serviceWorker &&
        typeof navigator.serviceWorker.getRegistrations === 'function'
      ) {
        navigator.serviceWorker
          .getRegistrations()
          .then(function (regs) {
            (regs || [])
              .filter(isOwnServiceWorkerRegistration)
              .forEach(function (reg) {
                try {
                  reg.unregister().catch(function () {});
                } catch (err) {
                  /* ignore */
                }
              });
          })
          .catch(function () {});
      }
    } catch (err) {
      debugLog('unregisterServiceWorkersForDesktop', err);
    }
    return true;
  }

  function initTelegram() {
    unregisterServiceWorkersForDesktop();
    tg = getTg();
    bindThemeMediaListener();
    applyStandaloneViewportHeight();
    if (!tg) {
      applyStandaloneTheme();
      return;
    }
    try {
      tg.ready && tg.ready();
      tg.expand && tg.expand();
      applyTheme();
      if (tg.onEvent) {
        tg.onEvent('themeChanged', applyTelegramTheme);
        tg.onEvent('viewportChanged', applyStandaloneViewportHeight);
      }
      tg.disableVerticalSwipes && tg.disableVerticalSwipes();
      if (isTelegramMiniApp(tg)) {
        applyTelegramMiniAppUi(tg, {
          onBack: handleTelegramBack,
          onTheme: applyTelegramTheme,
        });
      } else if (tg.BackButton) {
        tg.BackButton.onClick(handleTelegramBack);
      }
    } catch (err) {
      console.warn('Telegram init warning', err);
    }
    updateBackButton();
  }

  function updateBackButton() {
    if (!tg || !tg.BackButton) return;
    try {
      const hasModal = Boolean(modalRoot.innerHTML.trim());
      setTelegramBackButtonVisible(tg, hasModal || state.tab !== 'cards');
    } catch (err) {
      debugLog('updateBackButton', err);
    }
  }

  function queueTelegramNotifications() {
    if (!getNotifyPref() || !state.data) return;
    const initData = getInitData(tg);
    if (!initData) return;
    queueTelegramReminders({
      enabled: true,
      webApp: tg,
      data: state.data,
      endpoint: getReminderEndpoint(),
      onError: function (err) {
        debugLog('telegramReminders', err);
      },
    });
  }

  async function clearTelegramReminders() {
    const initData = getInitData(tg);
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
      const initData = getInitData(tg);
      if (!initData) {
        toast('Доступно внутри Telegram Mini App');
      } else {
        await sendTelegramReminders({
          enabled: true,
          initData: initData,
          webApp: tg,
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
    const initData = getInitData(tg);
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
    isPwa: IS_PWA,
    hasAndroidBridge: Boolean(ANDROID_BRIDGE),
    getTg: function () {
      return tg;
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

  function haptic(kind) {
    const hf = tg && tg.HapticFeedback;
    if (!hf) return;
    try {
      if (kind === 'success' || kind === 'error' || kind === 'warning') {
        hf.notificationOccurred(kind);
      } else if (kind === 'selection') {
        hf.selectionChanged();
      } else {
        hf.impactOccurred('light');
      }
    } catch (err) {
      debugLog('haptic', err);
    }
  }

  /* ---------------- Форматирование ---------------- */

  function todayStr() {
    return (state.data && state.data.today) || mskDateString();
  }

  const cardModalsController = createCardModalsController({
    state: state,
    modalRoot: modalRoot,
    debugLog: debugLog,
    toast: toast,
    haptic: haptic,
    openModal: openModal,
    closeModal: closeModal,
    callEndpoint: callEndpoint,
    refresh: refresh,
    todayStr: todayStr,
    isTrancheCardType: isTrancheCardType,
    isEndOfMonthCardType: isEndOfMonthCardType,
    ownersList: ownersList,
    shouldAutoFocusPickerInput: shouldAutoFocusPickerInput,
    txCategoryOptionsHtml: function (type, selected) {
      return txCategoryOptionsHtml(type, selected);
    },
    accountIcon: function (type) {
      return accountIcon(type);
    },
    parseSavingsRateValue: function (raw) {
      return parseSavingsRateValue(raw);
    },
    primarySavingsAccountFromData: function (data) {
      return primarySavingsAccountFromData(data);
    },
    formatShortRuDate: function (value) {
      return formatShortRuDate(value);
    },
    fixedSpendDateChain: function (today, card) {
      return fixedSpendDateChain(today, card);
    },
    updateSpendDeadlinePreview: function () {
      return updateSpendDeadlinePreview();
    },
    syncSpendCommissionField: function (reset) {
      return syncSpendCommissionField(reset);
    },
    updatePayPreview: function () {
      return updatePayPreview();
    },
    getTg: function () {
      return tg;
    },
  });
  const {
    getCard,
    limitRowHtml,
    datedRowHtml,
    openQuickEditModal,
    openSpendModal,
    renderPaymentPickerResults,
    updatePickerSegmentedUi,
    openPaymentPickerModal,
    openPayModal,
    updateTypeFields,
    renderTemplateList,
    openTemplatePickerModal,
    openEditModal,
    collectDatedRows,
    submitPayForm,
    submitCardForm,
    submitQuickEditForm,
    submitSpendForm,
    reconcileSplitAction,
    handleDeleteCard,
    quickKubyshka,
    saveSavings,
  } = cardModalsController;

  const paymentPreviewController = createPaymentPreviewController({
    state: state,
    modalRoot: modalRoot,
    getCard: getCard,
    getToday: todayStr,
    isEndOfMonthCardType: isEndOfMonthCardType,
  });
  const {
    formatShortRuDate,
    fixedSpendDateChain,
    updateSpendDeadlinePreview,
    syncSpendCommissionField,
    syncTransactionCommissionField,
    updatePayPreview,
  } = paymentPreviewController;

  function toast(text, kind) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.className = 'toast show' + (kind === 'error' ? ' error' : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.className = 'toast';
    }, 2600);
  }

  /* ---------------- Криптосейф: создание, разблокировка, смена фразы ---------------- */

  let yandexSyncController = null;
  const vaultUiController = createVaultUiController({
    state: state,
    viewEl: viewEl,
    modalRoot: modalRoot,
    toast: toast,
    haptic: haptic,
    debugLog: debugLog,
    openModal: openModal,
    closeModal: closeModal,
    setAppModeUi: setAppModeUi,
    privateModeBannerHtml: privateModeBannerHtml,
    getAppMode: function () {
      return APP_MODE;
    },
    getTg: function () {
      return tg;
    },
    refresh: refresh,
    render: render,
    clearLegacyStateCache: clearLegacyStateCache,
    ensureLocalBackend: ensureLocalBackend,
    consumePendingOAuth: consumePendingOAuth,
    formatBackupSize: function (size) {
      return yandexSyncController ? yandexSyncController.formatBackupSize(size) : '';
    },
    processPendingOAuth: function () {
      return yandexSyncController
        ? yandexSyncController.processPendingOAuth()
        : Promise.resolve();
    },
    maybeAutoSync: function () {
      return yandexSyncController ? yandexSyncController.maybeAutoSync() : Promise.resolve();
    },
    paymentsViewStorageKey: PAYMENTS_VIEW_STORAGE_KEY,
    syncDirtyStorageKey: SYNC_DIRTY_STORAGE_KEY,
    syncLastAtStorageKey: SYNC_LAST_AT_STORAGE_KEY,
  });
  const {
    vaultSupport,
    deviceUnlockMethodLabel,
    maybeResumeNewDeviceRestore,
    openVaultGate,
    setupAutoLock,
    isAppLockedOrEmpty,
  } = vaultUiController;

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

  /* ---------------- Синхронизация с Яндекс Диском ---------------- */

  yandexSyncController = createYandexSyncController({
    state: state,
    modalRoot: modalRoot,
    viewEl: viewEl,
    androidBridge: ANDROID_BRIDGE,
    getAppMode: function () {
      return APP_MODE;
    },
    getTg: function () {
      return tg;
    },
    toast: toast,
    haptic: haptic,
    debugLog: debugLog,
    openModal: openModal,
    closeModal: closeModal,
    render: render,
    refresh: refresh,
    updateHeaderSyncButton: updateHeaderSyncButton,
    rememberSyncLastAt: rememberSyncLastAt,
    vaultSupport: function () {
      return vaultUiController.vaultSupport();
    },
    refreshDeviceUnlockState: function () {
      return vaultUiController.refreshDeviceUnlockState();
    },
    ensureDeviceUnlockEnabled: function () {
      return vaultUiController.ensureDeviceUnlockEnabled();
    },
    isVaultUnlockedLocal: function () {
      return vaultUiController.isVaultUnlockedLocal();
    },
    syncLocalNotifications: syncLocalNotifications,
    markSyncDirty: markSyncDirty,
    markSyncCompleted: markSyncCompleted,
    isCloudSyncConfigured: isCloudSyncConfigured,
    syncYandexBackupNowAction: syncYandexBackupNowAction,
    openTimelineFromPush: openTimelineFromPush,
    getCard: getCard,
    openPayModal: openPayModal,
    randomOAuthState: randomOAuthState,
    consumePendingOAuth: consumePendingOAuth,
  });
  const {
    hasSyncSupport,
    yandexClientId,
    refreshSyncState,
    processPendingOAuth,
    formatBackupSize,
    handleEncryptedImport,
    handleHeaderSyncClick,
    syncConflictChoiceClasses,
    openExternalUrl,
    hasYandexBackupToken,
    isYandexAutoUploadEnabled,
    renderTelegramSyncHtml,
    renderYandexSyncHtml,
    maybeOpenDeepLink,
    switchTab,
  } = yandexSyncController;

  /* ---------------- Рендер ---------------- */

  /** Высота залипающей панели фильтров → отступ sticky-чипов владельцев под ней. */
  function syncPaymentsTopbarHeight() {
    if (!viewEl) return;
    const bar = viewEl.querySelector('.payments-topbar');
    if (!bar) {
      viewEl.style.removeProperty('--payments-topbar-h');
      return;
    }
    const h = Math.ceil(bar.getBoundingClientRect().height || 0);
    if (h > 0) viewEl.style.setProperty('--payments-topbar-h', h + 'px');
    else viewEl.style.removeProperty('--payments-topbar-h');
  }

  function render() {
    if (!viewEl || state.setup) return;
    Array.prototype.forEach.call(tabbarEl.querySelectorAll('[data-tab]'), function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });
    updateBackButton();
    updateHeaderSyncButton();

    if (state.loading && !state.data) {
      viewEl.innerHTML =
        '<div class="loader"><div class="spinner"></div><div>Загрузка…</div></div>';
      return;
    }
    if (state.error && !state.data) {
      viewEl.innerHTML =
        '<div class="error-box">Не удалось загрузить данные: ' +
        esc(state.error) +
        '<br><br><button type="button" class="btn btn-primary" data-action="refresh">Повторить</button></div>';
      return;
    }
    if (!state.data) return;

    let html;
    if (state.tab === 'cards') html = renderPaymentsHtml();
    else if (state.tab === 'operations') html = renderOperationsHtml();
    else if (state.tab === 'accounts') html = renderAccountsHtml();
    else if (state.tab === 'analytics') html = renderAnalyticsHtml();
    else if (state.tab === 'debt') html = renderDebtHtml();
    else if (state.tab === 'timeline') html = renderTimelineHtml();
    else html = renderBackupHtml();

    if (state.offline) {
      const when = state.cachedAt
        ? ' от ' + formatDateTimeMsk(new Date(state.cachedAt).toISOString())
        : '';
      html =
        '<div class="offline-banner">' + icon('alert') + ' Офлайн-режим: показаны последние сохранённые данные' +
        esc(when) +
        '. Изменения не сохранятся, пока нет связи.</div>' +
        html;
    }
    viewEl.innerHTML = html;
    syncPaymentsTopbarHeight();
    updateThemeOptionButtons();

    if (state.tab === 'backup') updateSavingsPreview();
    if (state.tab === 'operations' || state.tab === 'analytics') {
      const wanted = state.tab === 'operations' ? state.operationsMonth : state.analyticsMonth;
      if (wanted) loadTransactionsMonth(wanted);
    }
  }

  function goHome() {
    closeModal();
    state.tab = 'cards';
    state.paymentsView = 'all';
    state.ownerFilter = 'all';
    state.selectedBank = null;
    state.bankFilterOpen = false;
    state.searchQuery = '';
    state.urgentOnly = false;
    try {
      localStorage.setItem(PAYMENTS_VIEW_STORAGE_KEY, 'all');
      localStorage.setItem('cardminder_owner_filter', 'all');
    } catch (err) {
      debugLog('goHome', err);
    }
    haptic('selection');
    render();
    if (viewEl) viewEl.scrollTop = 0;
    try {
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (err) {
      debugLog('goHome', err);
      try {
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          window.scrollTo(0, 0);
        }
      } catch (fallbackErr) {
        debugLog('goHome', fallbackErr);
      }
    }
  }

  function sumForFilter(filter) {
    const cards = state.data.cards || [];
    return cards.reduce(function (sum, c) {
      if (filter !== 'all' && c.owner !== filter) return sum;
      const debt = Number(c.debt) || 0;
      return sum + (debt > 0 ? debt : 0);
    }, 0);
  }

  /* ---------------- Подписки и регулярные платежи ---------------- */

  function findSubscription(id) {
    const list =
      state.data && Array.isArray(state.data.subscriptions) ? state.data.subscriptions : [];
    return (
      list.find(function (s) {
        return Number(s.id) === Number(id);
      }) || null
    );
  }

  /* ---------------- Рендер: карты, подписки, долг и таймлайн ---------------- */

  const cardsRenderController = createCardsRenderController({
    state: state,
    viewEl: viewEl,
    modalRoot: modalRoot,
    getAppMode: function () {
      return APP_MODE;
    },
    todayStr: todayStr,
    ownersList: ownersList,
    isTrancheCardType: isTrancheCardType,
    normalizePaymentsView: normalizePaymentsView,
    parseSavingsRateValue: parseSavingsRateValue,
    renderCarouselProfitCard: renderCarouselProfitCard,
    sumForFilter: sumForFilter,
  });
  const {
    subscriptionTemplateItemsHtml,
    renderSubscriptionTemplateList,
    subscriptionStatsOf,
    renderSubscriptionsSection,
    renderPaymentsHtml,
    renderDebtHtml,
    updateSavingsPreview,
    renderTimelineHtml,
  } = cardsRenderController;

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

  /* ---------------- Обновление Android APK ---------------- */

  const apkUpdateController = createApkUpdateController({
    state: state,
    appVersion: APP_VERSION,
    haptic: haptic,
  });
  const { renderAndroidUpdateHtml, handleApkUpdateProgress } = apkUpdateController;

  /* ---------------- Финансовый трекер: счета, операции, аналитика ---------------- */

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

  /* ---------------- Рендер: счета, операции, аналитика ---------------- */

  const operationsRenderController = createOperationsRenderController({
    state: state,
    accountIcon: accountIcon,
    categoryIcon: categoryIcon,
    txSourceLabel: txSourceLabel,
    txBadgeLabel: txBadgeLabel,
    getMonthTransactions: getMonthTransactions,
    getMonthSummary: getMonthSummary,
    summarizeTransactionsClient: summarizeTransactionsClient,
    normalizeMonthKey: normalizeMonthKey,
    renderSubscriptionsSection: renderSubscriptionsSection,
  });
  const {
    renderOperationsHtml,
    renderAccountsHtml,
    renderAnalyticsHtml,
  } = operationsRenderController;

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

  /* ---------------- Чеки, QR-сканер и фото чека ---------------- */

  const receiptsUiController = createReceiptsUiController({
    state: state,
    modalRoot: modalRoot,
    toast: toast,
    haptic: haptic,
    debugLog: debugLog,
    callEndpoint: callEndpoint,
    openModal: openModal,
    refresh: refresh,
    findTransactionById: findTransactionById,
    updateTransactionInCache: updateTransactionInCache,
    hasSyncSupport: hasSyncSupport,
    todayMonthKey: todayMonthKey,
  });
  const {
    renderReceiptIntegrationHtml,
    resetReceiptDraft,
    handleScannedQrText,
  } = receiptsUiController;

  /* ---------------- Рендер: настройки и резервные копии ---------------- */

  const settingsRenderController = createSettingsRenderController({
    state: state,
    getAppMode: function () {
      return APP_MODE;
    },
    getTg: function () {
      return tg;
    },
    privateModeBannerHtml: privateModeBannerHtml,
    ownersList: ownersList,
    themeOptionHtml: themeOptionHtml,
    renderTelegramSyncHtml: renderTelegramSyncHtml,
    renderYandexSyncHtml: renderYandexSyncHtml,
    renderReceiptIntegrationHtml: renderReceiptIntegrationHtml,
    vaultSupport: vaultSupport,
    deviceUnlockMethodLabel: deviceUnlockMethodLabel,
    renderAndroidUpdateHtml: renderAndroidUpdateHtml,
    subscriptionStatsOf: subscriptionStatsOf,
    primarySavingsAccountFromData: primarySavingsAccountFromData,
    savingsSourceInfo: savingsSourceInfo,
    isPwaPushContext: isPwaPushContext,
    isIosPushClient: isIosPushClient,
    isStandalonePushMode: isStandalonePushMode,
    isPwaPushSupported: isPwaPushSupported,
  });
  const {
    renderBackupHtml,
  } = settingsRenderController;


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
    const standalone = !isTelegramMiniApp(tg);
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
      '<div class="error-box">Данные в облаке Telegram и в файле <b>app:/backups/kruglik-tg-sync.json</b> на Яндекс Диске отличаются. Выберите, какую версию оставить.</div>' +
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

  /* ---------------- Модалки ---------------- */

  let modalBodyLock = null;

  function lockBodyScrollForModal() {
    if (modalBodyLock) return;
    const body = document.body;
    if (!body) return;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    modalBodyLock = {
      scrollY: scrollY,
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
    };
    body.style.position = 'fixed';
    body.style.top = '-' + scrollY + 'px';
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    document.documentElement.classList.add('modal-open');
  }

  function unlockBodyScrollForModal() {
    if (!modalBodyLock) return;
    const lock = modalBodyLock;
    modalBodyLock = null;
    const body = document.body;
    if (body) {
      body.style.position = lock.position || '';
      body.style.top = lock.top || '';
      body.style.left = lock.left || '';
      body.style.right = lock.right || '';
      body.style.width = lock.width || '';
      body.style.overflow = lock.overflow || '';
    }
    document.documentElement.classList.remove('modal-open');
    try {
      window.scrollTo(0, lock.scrollY);
    } catch (err) {
      debugLog('unlockBodyScrollForModal', err);
    }
  }

  function wrapModalContent(modalEl) {
    if (!modalEl) return;
    if (
      modalEl.classList.contains('modal-picker') ||
      modalEl.classList.contains('modal-savings')
    ) {
      return;
    }
    const forms = Array.prototype.slice.call(modalEl.children).filter(function (el) {
      return el && el.tagName === 'FORM';
    });
    if (forms.length) {
      forms.forEach(function (form) {
        const nodes = Array.prototype.slice.call(form.childNodes);
        const actions = nodes.filter(function (node) {
          return (
            node.nodeType === 1 &&
            node.classList &&
            node.classList.contains('modal-actions')
          );
        });
        const bodyNodes = nodes.filter(function (node) {
          return actions.indexOf(node) < 0;
        });
        if (!bodyNodes.length) return;
        const body = document.createElement('div');
        body.className = 'modal-body modal-form-body';
        bodyNodes.forEach(function (node) {
          body.appendChild(node);
        });
        if (actions.length && actions[0].parentNode === form) {
          form.insertBefore(body, actions[0]);
        } else {
          form.appendChild(body);
        }
      });
      return;
    }
    const bodyNodes = Array.prototype.slice.call(modalEl.childNodes).filter(function (node) {
      if (node.nodeType !== 1) return true;
      if (!node.classList) return true;
      return (
        !node.classList.contains('modal-header') &&
        !node.classList.contains('modal-actions') &&
        !node.classList.contains('modal-body')
      );
    });
    if (!bodyNodes.length) return;
    const body = document.createElement('div');
    body.className = 'modal-body';
    const first = bodyNodes[0];
    modalEl.insertBefore(body, first);
    bodyNodes.forEach(function (node) {
      body.appendChild(node);
    });
  }

  function openModal(innerHtml, opts) {
    const modalClass =
      opts && opts.modalClass
        ? ' ' + String(opts.modalClass).replace(/[^a-z0-9_-]/gi, '')
        : '';
    modalRoot.innerHTML =
      '<div class="modal-backdrop" data-modal-action="backdrop"><div class="modal' +
      modalClass +
      '" role="dialog" aria-modal="true">' +
      innerHtml +
      '</div></div>';
    wrapModalContent(modalRoot.querySelector('.modal'));
    lockBodyScrollForModal();
    updateBackButton();
  }

  function closeModal() {
    resetReceiptDraft();
    if (state.pendingFileUrl) {
      try {
        URL.revokeObjectURL(state.pendingFileUrl);
      } catch (err) {
        debugLog('closeModal', err);
      }
      state.pendingFileUrl = null;
    }
    state.pendingShareFile = null;
    if (state.newDeviceRestore) {
      state.newDeviceRestore = null;
      try {
        if (
          window.CardMinderBackend &&
          window.CardMinderBackend.sync &&
          typeof window.CardMinderBackend.sync.cancelNewDevice === 'function'
        ) {
          window.CardMinderBackend.sync.cancelNewDevice();
        }
      } catch (err) {
        debugLog('closeModal', err);
      }
    }
    modalRoot.innerHTML = '';
    unlockBodyScrollForModal();
    state.editId = null;
    state.editOpts = null;
    if (getPendingYandexManualToken()) {
      setPendingYandexManualToken(null);
      clearYandexOAuthHash();
    }
    updateBackButton();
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
    if (APP_MODE === 'local' && vaultSupport()) {
      openBackupExportModal();
      return;
    }
    if (APP_MODE === 'local') {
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
      if (APP_MODE === 'local') {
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
        APP_MODE === 'local'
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

  /* ---------------- События ---------------- */

  /* ---------------- Делегированные обработчики событий ---------------- */

  const handlersController = createEventHandlersController({
    state: state,
    modalRoot: modalRoot,
    viewEl: viewEl,
    importInput: importInput,
    paymentsViewStorageKey: PAYMENTS_VIEW_STORAGE_KEY,
    toast: toast,
    haptic: haptic,
    debugLog: debugLog,
    refresh: refresh,
    render: render,
    closeModal: closeModal,
    findTransactionById: findTransactionById,
    todayStr: todayStr,
    themeController: themeController,
    apkUpdateController: apkUpdateController,
    paymentPreviewController: paymentPreviewController,
    yandexSyncController: yandexSyncController,
    receiptsUiController: receiptsUiController,
    vaultUiController: vaultUiController,
    callbacks: {
      openTransactionModal: openTransactionModal,
      deleteTransactionAction: deleteTransactionAction,
      shiftMoneyMonth: shiftMoneyMonth,
      openAccountModal: openAccountModal,
      deleteAccountAction: deleteAccountAction,
      openYandexTokenLink: openYandexTokenLink,
      saveYandexBackupTokenAction: saveYandexBackupTokenAction,
      clearYandexBackupTokenAction: clearYandexBackupTokenAction,
      syncYandexBackupNowAction: syncYandexBackupNowAction,
      exportIcs: exportIcs,
      saveNotifySettings: saveNotifySettings,
      undoLastPayment: undoLastPayment,
      openSpendModal: openSpendModal,
      openQuickEditModal: openQuickEditModal,
      normalizePaymentsView: normalizePaymentsView,
      openOnboardingModal: openOnboardingModal,
      checkOwnerCloudAccess: checkOwnerCloudAccess,
      reconcileSplitAction: reconcileSplitAction,
      openPayModal: openPayModal,
      openEditModal: openEditModal,
      openTemplatePickerModal: openTemplatePickerModal,
      openSubscriptionPickerModal: openSubscriptionPickerModal,
      openPaymentPickerModal: openPaymentPickerModal,
      openSubscriptionEditModal: openSubscriptionEditModal,
      advanceSubscriptionAction: advanceSubscriptionAction,
      toggleSubscriptionPaused: toggleSubscriptionPaused,
      deleteSubscriptionAction: deleteSubscriptionAction,
      quickKubyshka: quickKubyshka,
      saveSavings: saveSavings,
      openSavingsRateModal: openSavingsRateModal,
      downloadBackup: downloadBackup,
      sendTest: sendTest,
      sendTelegramTest: sendTelegramTest,
      sendPwaPushTest: sendPwaPushTest,
      openOwnersEditorModal: openOwnersEditorModal,
      openSafeSettingsModal: openSafeSettingsModal,
      openHelpModal: openHelpModal,
      enablePasswordlessFromUi: vaultUiController.enablePasswordlessFromUi,
      disablePasswordlessFromUi: vaultUiController.disablePasswordlessFromUi,
      confirmPasswordlessFromModal: vaultUiController.confirmPasswordlessFromModal,
      markOnboardingSeen: markOnboardingSeen,
      renderSubscriptionTemplateList: renderSubscriptionTemplateList,
      limitRowHtml: limitRowHtml,
      datedRowHtml: datedRowHtml,
      renderTemplateList: renderTemplateList,
      findCardTemplate: findCardTemplate,
      collectDatedRows: collectDatedRows,
      runImport: runImport,
      handleDeleteCard: handleDeleteCard,
      addOwnerRow: addOwnerRow,
      removeOwnerRow: removeOwnerRow,
      saveOwnersFromModal: saveOwnersFromModal,
      confirmOwnerReassign: confirmOwnerReassign,
      applyYandexManualToken: applyYandexManualToken,
      copyYandexManualToken: copyYandexManualToken,
      downloadEncryptedBackup: downloadEncryptedBackup,
      exportJsonBackupStandalone: exportJsonBackupStandalone,
      shareEncryptedBackup: shareEncryptedBackup,
      shareJsonBackup: shareJsonBackup,
      renderPaymentPickerResults: renderPaymentPickerResults,
      updatePickerSegmentedUi: updatePickerSegmentedUi,
      updateSavingsRateModalPreview: updateSavingsRateModalPreview,
      updateSubscriptionPeriodFields: updateSubscriptionPeriodFields,
      updateTypeFields: updateTypeFields,
      syncTransactionTypeFields: syncTransactionTypeFields,
      syncTransactionOperationTypeField: syncTransactionOperationTypeField,
      syncTransferDestinationForSource: syncTransferDestinationForSource,
      submitPayForm: submitPayForm,
      submitSpendForm: submitSpendForm,
      submitQuickEditForm: submitQuickEditForm,
      submitSubscriptionForm: submitSubscriptionForm,
      submitCardForm: submitCardForm,
      submitTransactionForm: submitTransactionForm,
      submitAccountForm: submitAccountForm,
      saveSavingsRateModal: saveSavingsRateModal,
    },
  });
  const {
    handleViewClick,
    handleModalClick,
    handleModalInput,
    handleModalChange,
    handleModalSubmit,
  } = handlersController;

  async function init() {
    // Меню ' + icon('info') + ' и его модальные действия доступны ещё до загрузки Telegram-скрипта.
    const menuBtn = document.getElementById('menu-btn');
    if (menuBtn) {
      menuBtn.addEventListener('click', function () {
        openSecondaryMenuModal();
      });
    }
    modalRoot.addEventListener('click', handleModalClick);
    const loadedTg = await waitForTelegramScript(2500);
    tg = loadedTg || getTg();
    // Внутри Telegram Mini App (есть валидный initData/WebApp):
    // владелец получает облако tgcloud; остальные — приватный локальный режим
    // (флаг cardminder_tg_local_mode_<userId> запоминается после первого отказа).
    if (isTelegramMiniApp(tg)) {
      APP_MODE = isTelegramLocalModePreferred() ? 'local' : 'telegram';
    } else if (ANDROID_BRIDGE || IS_PWA) {
      APP_MODE = 'local';
    } else {
      APP_MODE = 'telegram';
    }
    initTelegram();
    setupAutoLock();
    window.CardMinderHandleBack = function () {
      if (modalRoot.innerHTML.trim()) {
        closeModal();
        return true;
      }
      if (state.tab !== 'cards') {
        switchTab('cards');
        return true;
      }
      return false;
    };
    const syncBtnEl = document.getElementById('sync-btn');
    if (syncBtnEl) {
      syncBtnEl.addEventListener('click', function () {
        handleHeaderSyncClick();
      });
    }
    const brandBtnEl = document.querySelector('[data-action="go-home"]');
    if (brandBtnEl) {
      brandBtnEl.addEventListener('click', function () {
        goHome();
      });
    }
    updateHeaderSyncButton();
    tabbarEl.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-tab]');
      if (btn) switchTab(btn.dataset.tab);
    });
    viewEl.addEventListener('click', handleViewClick);
    viewEl.addEventListener('keydown', function (e) {
      if (!e.target || !e.target.matches) return;
      if (
        (e.key === 'Enter' || e.key === ' ') &&
        e.target.matches('[role="button"][data-action]')
      ) {
        e.preventDefault();
        e.target.click();
      }
    });
    window.addEventListener('resize', syncPaymentsTopbarHeight);
    window.addEventListener('hashchange', handleTimelineHash);
    if (
      typeof navigator !== 'undefined' &&
      navigator.serviceWorker &&
      typeof navigator.serviceWorker.addEventListener === 'function'
    ) {
      navigator.serviceWorker.addEventListener('message', function (event) {
        if (event && event.data && event.data.type === 'OPEN_TIMELINE') {
          openTimelineFromPush();
        }
      });
    }
    handleTimelineHash();
    if (window.visualViewport && window.visualViewport.addEventListener) {
      window.visualViewport.addEventListener('resize', syncPaymentsTopbarHeight);
    }
    viewEl.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'card-search') {
        const val = e.target.value || '';
        const len = val.length;
        state.searchQuery = val;
        const scroll = viewEl.scrollTop;
        render();
        const input = document.getElementById('card-search');
        if (input) {
          input.focus();
          try {
            input.setSelectionRange(len, len);
          } catch (err) {
            debugLog('init', err);
          }
        }
        viewEl.scrollTop = scroll;
        return;
      }
      if (e.target && (e.target.id === 'savings-rate' || e.target.id === 'savings-override')) {
        updateSavingsPreview();
      }
    });
    viewEl.addEventListener('focusout', function (e) {
      const target = e.target;
      if (target && target.id === 'savings-override') {
        const formatted = formatNumberInput(target.value);
        if (formatted !== target.value) target.value = formatted;
        updateSavingsPreview();
      }
    });
    viewEl.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'tg-notify-toggle') {
        setTelegramNotifyEnabled(Boolean(e.target.checked));
      }
      if (e.target && e.target.id === 'pwa-push-toggle') {
        setPwaPushEnabled(Boolean(e.target.checked));
      }
      if (e.target && e.target.id === 'tg-auto-backup') {
        setTelegramAutoBackup(Boolean(e.target.checked));
      }
      if (e.target && e.target.id === 'yandex-auto-upload') {
        setYandexAutoUpload(Boolean(e.target.checked));
      }
      if (e.target && e.target.getAttribute && e.target.getAttribute('data-month-target')) {
        setMoneyMonth(e.target.getAttribute('data-month-target'), e.target.value);
      }
    });
    modalRoot.addEventListener('focusout', function (e) {
      const target = e.target;
      if (target && target.id === 'tx-amount') {
        const formatted = formatNumberInput(target.value);
        if (formatted !== target.value) target.value = formatted;
      }
    });
    modalRoot.addEventListener('input', handleModalInput);
    modalRoot.addEventListener('change', handleModalChange);
    modalRoot.addEventListener('submit', handleModalSubmit);
    window.addEventListener('storage', handleThemeStorageChange);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.id === 'receipt-qr-text') {
        e.preventDefault();
        handleScannedQrText(e.target.value, false);
        return;
      }
      if (e.key === 'Enter' && e.target && e.target.id === 'savings-modal-rate') {
        e.preventDefault();
        const saveBtn = modalRoot.querySelector('[data-modal-action="save-savings-rate-modal"]');
        saveSavingsRateModal(saveBtn);
        return;
      }
      if (e.key === 'Escape' && modalRoot.innerHTML.trim()) closeModal();
    });

    // Pull-to-refresh (мобильные Telegram WebView)
    let pullStartY = null;
    let pullDelta = 0;
    let pulling = false;
    const resetPull = function () {
      if (!pullEl) return;
      pullEl.classList.remove('visible', 'ready');
      pullEl.style.transform = '';
      pullEl.textContent = 'Потяните для обновления';
    };
    viewEl.addEventListener(
      'touchstart',
      function (e) {
        if (state.setup || modalRoot.innerHTML.trim()) return;
        if (viewEl.scrollTop <= 0 && e.touches && e.touches.length === 1) {
          pullStartY = e.touches[0].clientY;
          pullDelta = 0;
          pulling = false;
        } else {
          pullStartY = null;
        }
      },
      { passive: true },
    );
    viewEl.addEventListener(
      'touchmove',
      function (e) {
        if (pullStartY == null || !e.touches || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - pullStartY;
        if (dy > 0 && viewEl.scrollTop <= 0) {
          pullDelta = dy;
          if (dy > 8) {
            pulling = true;
            if (e.cancelable) e.preventDefault();
            if (pullEl) {
              const offset = Math.min(84, dy * 0.55);
              pullEl.classList.add('visible');
              pullEl.classList.toggle('ready', dy >= 70);
              pullEl.style.transform =
                'translateX(-50%) translateY(' + (offset - 60) + 'px)';
              pullEl.textContent =
                dy >= 70 ? 'Отпустите для обновления' : 'Потяните для обновления';
            }
          }
        } else if (dy < 0) {
          pullStartY = null;
        }
      },
      { passive: false },
    );
    viewEl.addEventListener(
      'touchend',
      function () {
        if (pullStartY != null && pulling && pullDelta >= 70) {
          if (pullEl) pullEl.textContent = 'Обновление…';
          haptic('selection');
          refresh().finally(function () {
            resetPull();
          });
        } else {
          resetPull();
        }
        pullStartY = null;
        pullDelta = 0;
        pulling = false;
      },
      { passive: true },
    );

    importInput.addEventListener('change', async function () {
      const file = importInput.files && importInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (err) {
          toast('Файл не является корректным JSON', 'error');
          return;
        }
        if (!parsed || typeof parsed !== 'object') {
          toast('Файл не похож на бэкап Круглика', 'error');
          return;
        }
        if (parsed.format === 'cardminder-vault-v1') {
          await handleEncryptedImport(file.name || 'backup.enc', text);
          return;
        }
        openImportPreviewModal(parsed, file.name || 'backup.json');
      } catch (err) {
        haptic('error');
        toast('' + (err && err.message ? err.message : String(err)), 'error');
      } finally {
        importInput.value = '';
      }
    });

    maybeShowYandexManualTokenModal();
    if (APP_MODE === 'local') {
      setAppModeUi();
      ensureLocalBackend()
        .then(function () {
          if (vaultSupport()) openVaultGate();
          else refresh();
        })
        .catch(function () {
          refresh();
        });
    } else {
      setAppModeUi();
      if (vaultSupport()) openVaultGate();
      else refresh();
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

  window.__onApkUpdateProgress = handleApkUpdateProgress;
  init();
