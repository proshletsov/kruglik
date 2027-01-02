/* Круглик Mini App — ядро UI.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import { APP_VERSION } from './constants.js';

import {
  esc,
  formatNumberInput,
  mskDateString,
  formatDateTimeMsk,
} from './format.js';

import { createAppRuntimeController } from './app-runtime.js';
import { createCardModalsController } from './card-modals.js';
import { createMoneyModalsController } from './money-modals.js';
import { createSettingsModalsController } from './settings-modals.js';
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

import { icon } from './icons.js';
import { debugLog } from './debug.js';
import {
  getTg,
  waitForTelegramScript,
  isTelegramMiniApp,
  applyTelegramMiniAppUi,
  setTelegramBackButtonVisible,
} from './telegram.js';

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
    openModal: openModal,
    closeModal: closeModal,
    render: render,
    queueTelegramNotifications: function () {
      return queueTelegramNotifications();
    },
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
    haptic,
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

  const moneyModalsController = createMoneyModalsController({
    state: state,
    modalRoot: modalRoot,
    debugLog: debugLog,
    toast: toast,
    haptic: haptic,
    openModal: openModal,
    closeModal: closeModal,
    callEndpoint: callEndpoint,
    refresh: refresh,
    render: render,
    todayStr: todayStr,
    getCard: getCard,
    resetReceiptDraft: function () {
      return resetReceiptDraft();
    },
    syncTransactionCommissionField: syncTransactionCommissionField,
  });
  const {
    todayMonthKey,
    normalizeMonthKey,
    summarizeTransactionsClient,
    getMonthTransactions,
    getMonthSummary,
    loadTransactionsMonth,
    setMoneyMonth,
    shiftMoneyMonth,
    accountIcon,
    categoryIcon,
    txSourceLabel,
    txBadgeLabel,
    txCategoryOptionsHtml,
    syncTransactionTypeFields,
    syncTransactionOperationTypeField,
    syncTransferDestinationForSource,
    findTransactionById,
    updateTransactionInCache,
    openTransactionModal,
    openAccountModal,
    submitTransactionForm,
    submitAccountForm,
    deleteTransactionAction,
    deleteAccountAction,
    primarySavingsAccountFromData,
    savingsSourceInfo,
    renderCarouselProfitCard,
    parseSavingsRateValue,
    updateSavingsRateModalPreview,
    openSavingsRateModal,
    saveSavingsRateModal,
  } = moneyModalsController;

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
    syncYandexBackupNowAction: function (btn, conflictChoice, opts) {
      return syncYandexBackupNowAction(btn, conflictChoice, opts);
    },
    openTimelineFromPush: function () {
      return openTimelineFromPush();
    },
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

  const settingsModalsController = createSettingsModalsController({
    state: state,
    modalRoot: modalRoot,
    viewEl: viewEl,
    debugLog: debugLog,
    toast: toast,
    haptic: haptic,
    openModal: openModal,
    closeModal: closeModal,
    render: render,
    callEndpoint: callEndpoint,
    refresh: refresh,
    todayStr: todayStr,
    getTg: function () {
      return tg;
    },
    getAppMode: function () {
      return APP_MODE;
    },
    ownersList: ownersList,
    subscriptionTemplateItemsHtml: subscriptionTemplateItemsHtml,
    getPendingYandexManualToken: getPendingYandexManualToken,
    isYandexManualTokenModalShown: isYandexManualTokenModalShown,
    setYandexManualTokenModalShown: setYandexManualTokenModalShown,
    setPendingOAuthToken: setPendingOAuthToken,
    yandexClientId: yandexClientId,
    openExternalUrl: openExternalUrl,
    refreshSyncState: refreshSyncState,
    formatBackupSize: formatBackupSize,
    syncConflictChoiceClasses: syncConflictChoiceClasses,
    markSyncCompleted: markSyncCompleted,
    updateHeaderSyncButton: updateHeaderSyncButton,
    ensureLocalBackend: ensureLocalBackend,
    deliverFile: deliverFile,
    shareBackupFile: shareBackupFile,
    openFileShareModal: openFileShareModal,
    vaultSupport: vaultSupport,
    isPwa: IS_PWA,
    hasAndroidBridge: Boolean(ANDROID_BRIDGE),
  });
  const {
    queueTelegramNotifications,
    openTimelineFromPush,
    handleTimelineHash,
    setTelegramAutoBackup,
    setYandexAutoUpload,
    setTelegramNotifyEnabled,
    sendTelegramTest,
    isPwaPushContext,
    isIosPushClient,
    isStandalonePushMode,
    isPwaPushSupported,
    queuePwaPushNotifications,
    setPwaPushEnabled,
    sendPwaPushTest,
    openOwnersEditorModal,
    addOwnerRow,
    removeOwnerRow,
    saveOwnersFromModal,
    confirmOwnerReassign,
    openSubscriptionPickerModal,
    updateSubscriptionPeriodFields,
    openSubscriptionEditModal,
    submitSubscriptionForm,
    advanceSubscriptionAction,
    toggleSubscriptionPaused,
    deleteSubscriptionAction,
    openYandexTokenLink,
    maybeShowYandexManualTokenModal,
    copyYandexManualToken,
    applyYandexManualToken,
    saveYandexBackupTokenAction,
    clearYandexBackupTokenAction,
    syncYandexBackupNowAction,
    downloadBackup,
    exportIcs,
    saveNotifySettings,
    sendTest,
    markOnboardingSeen,
    maybeShowOnboarding,
    openOnboardingModal,
    openImportPreviewModal,
    runImport,
    undoLastPayment,
    downloadEncryptedBackup,
    exportJsonBackupStandalone,
    shareEncryptedBackup,
    shareJsonBackup,
  } = settingsModalsController;

  /* ---------------- Обновление Android APK ---------------- */

  const apkUpdateController = createApkUpdateController({
    state: state,
    appVersion: APP_VERSION,
    haptic: haptic,
  });
  const { renderAndroidUpdateHtml, handleApkUpdateProgress } = apkUpdateController;

  /* ---------------- Финансовый трекер: счета, операции, аналитика ---------------- */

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
      syncYandexBackupNowAction: function (btn, conflictChoice, opts) {
      return syncYandexBackupNowAction(btn, conflictChoice, opts);
    },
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

  window.__onApkUpdateProgress = handleApkUpdateProgress;
  init();
