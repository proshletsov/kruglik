/* Круглик Mini App — runtime-контроллер.
 * Состояние, Telegram-режим, visualViewport, OAuth, localStorage/CBR-кэш,
 * sync-флаги, RPC/Serverless и локальный backend, state cache, refresh,
 * файловые share/download-хелперы и сервисные модалки.
 * Собирается esbuild'ом из webapp/src/*.js в webapp/app.js (scripts/build-app.mjs). */

import {
  parseYandexOAuthHash,
  YANDEX_OAUTH_STATE_KEY,
  YANDEX_OAUTH_TOKEN_MAX_LENGTH,
  YANDEX_OAUTH_ERROR_MAX_LENGTH,
  YANDEX_OAUTH_STATE_MAX_LENGTH,
  NEW_DEVICE_OAUTH_FLAG,
  DEFAULT_OWNERS_UI,
  CARD_TEMPLATES,
} from './constants.js';
import { esc, formatDateTimeMsk } from './format.js';
import { icon } from './icons.js';
import { debugLog as defaultDebugLog } from './debug.js';
import { getInitData, isTelegramMiniApp } from './telegram.js';
import { loadThemePref } from './theme.js';
import {
  SUBSCRIPTION_SORT_STORAGE_KEY,
  CBR_RATES_STORAGE_KEY,
  normalizeSubscriptionSort,
} from './subscriptions.js';

export function createAppRuntimeController(deps) {
  const debugLog = deps.debugLog || defaultDebugLog;
  const toast = deps.toast;
  const openModal = deps.openModal;
  const closeModal = deps.closeModal;
  const render = deps.render;
  const queueTelegramNotifications = deps.queueTelegramNotifications;
  function haptic(kind) {
    const tg = deps.getTg();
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


  function queuePwaPushNotifications() {
    return deps.queuePwaPushNotifications();
  }
  function refreshSyncState() {
    return deps.refreshSyncState();
  }
  function maybeOpenDeepLink() {
    return deps.maybeOpenDeepLink();
  }
  function maybeShowOnboarding() {
    return deps.maybeShowOnboarding();
  }
  function vaultSupport() {
    return deps.vaultSupport();
  }
  function openVaultGate() {
    return deps.openVaultGate();
  }
  function isAppLockedOrEmpty() {
    return deps.isAppLockedOrEmpty();
  }
  function maybeResumeNewDeviceRestore() {
    return deps.maybeResumeNewDeviceRestore();
  }
  function processPendingOAuth() {
    return deps.processPendingOAuth();
  }
  function hasSyncSupport() {
    return deps.hasSyncSupport();
  }
  function hasYandexBackupToken() {
    return deps.hasYandexBackupToken();
  }
  function isYandexAutoUploadEnabled(settings) {
    return deps.isYandexAutoUploadEnabled(settings);
  }

  const TG_LOCAL_MODE_PREFIX = 'cardminder_tg_local_mode_';

  function currentTelegramUserId() {
    try {
      const unsafe = deps.getTg() && deps.getTg().initDataUnsafe;
      if (unsafe && unsafe.user && unsafe.user.id != null) return String(unsafe.user.id);
    } catch (err) {
      debugLog('currentTelegramUserId.unsafe', err);
    }
    try {
      const raw = getInitData(deps.getTg());
      if (raw) {
        const params = new URLSearchParams(raw);
        const userRaw = params.get('user');
        if (userRaw) {
          const parsed = JSON.parse(userRaw);
          if (parsed && parsed.id != null) return String(parsed.id);
        }
      }
    } catch (err) {
      debugLog('currentTelegramUserId.initData', err);
    }
    return '';
  }

  function telegramLocalModeKey() {
    const userId = currentTelegramUserId();
    return userId ? TG_LOCAL_MODE_PREFIX + userId : '';
  }

  function isTelegramLocalModePreferred() {
    const key = telegramLocalModeKey();
    if (!key) return false;
    try {
      return localStorage.getItem(key) === '1';
    } catch (err) {
      debugLog('isTelegramLocalModePreferred', err);
      return false;
    }
  }

  function setTelegramLocalModeFlag(enabled) {
    const key = telegramLocalModeKey();
    if (!key) return;
    try {
      if (enabled) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch (err) {
      debugLog('setTelegramLocalModeFlag', err);
    }
  }

  function isOwnerAccessDeniedError(err) {
    if (!err) return false;
    const rawCode =
      err.parameters && err.parameters.code
        ? err.parameters.code
        : err.code
          ? err.code
          : '';
    const code = String(rawCode).toUpperCase();
    if (code === 'FORBIDDEN') return true;
    const message = String(err.message || err.description || err).toLowerCase();
    return message.includes('доступ разрешён только владельцу') ||
      message.includes('доступ разрешен только владельцу');
  }

  function isTelegramPrivateLocalMode() {
    return deps.getAppMode() === 'local' && isTelegramMiniApp(deps.getTg());
  }

  function privateModeBannerHtml() {
    if (!isTelegramPrivateLocalMode()) return '';
    return (
      '<div class="private-mode-banner" role="note">' + icon('lock') + ' <b>Приватный режим:</b> ' +
      'ваши данные шифруются и хранятся локально на вашем устройстве. ' +
      'Для переноса между устройствами подключите ваш Яндекс Диск или используйте локальный файл в настройках.</div>'
    );
  }

  function readTelegramViewportHeights() {
    const result = { current: 0, stable: 0 };
    const apps = [];
    try {
      if (deps.getTg() && typeof deps.getTg() === 'object') apps.push(deps.getTg());
    } catch (err) {
      debugLog('readTelegramViewportHeights.tg', err);
    }
    try {
      const webApp = window.Telegram && window.Telegram.WebApp;
      if (webApp && apps.indexOf(webApp) < 0) apps.push(webApp);
    } catch (err) {
      debugLog('readTelegramViewportHeights.window', err);
    }
    for (let i = 0; i < apps.length; i++) {
      const app = apps[i];
      const current = Number(app && app.viewportHeight);
      const stable = Number(app && app.viewportStableHeight);
      if (Number.isFinite(current) && current > 0) {
        result.current = result.current > 0 ? Math.min(result.current, current) : current;
      }
      if (Number.isFinite(stable) && stable > 0) {
        result.stable = result.stable > 0 ? Math.min(result.stable, stable) : stable;
      }
    }
    return result;
  }

  function applyStandaloneViewportHeight() {
    try {
      const standalone =
        (window.navigator && window.navigator.standalone === true) ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      const vv = window.visualViewport;
      const vvHeightRaw = vv ? Number(vv.height) : 0;
      const vvHeight =
        Number.isFinite(vvHeightRaw) && vvHeightRaw > 0 ? vvHeightRaw : 0;
      const tgViewport = readTelegramViewportHeights();
      let vh = vvHeight;
      if (tgViewport.current > 0) {
        vh = vh > 0 ? Math.min(vh, tgViewport.current) : tgViewport.current;
      }
      if (!(vh > 0) && tgViewport.stable > 0) vh = tgViewport.stable;
      if (!(vh > 0)) vh = Number(window.innerHeight) || 0;
      const target = Math.round(vh);
      const rawOffset = vv ? Number(vv.offsetTop) : 0;
      const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.round(rawOffset) : 0;
      const root = document.documentElement;
      // Видимая область над клавиатурой и её смещение в layout viewport.
      if (target > 0) {
        root.style.setProperty('--vvh', target + 'px');
        root.style.setProperty('--vv-height', target + 'px');
      } else {
        root.style.removeProperty('--vvh');
        root.style.removeProperty('--vv-height');
      }
      root.style.setProperty('--vv-top', offset + 'px');
      // Совместимость с оболочкой/старыми проверками: fixed-шелл не сдвигаем.
      root.style.setProperty('--vv-offset-top', '0px');
      if (!standalone) {
        root.style.removeProperty('--app-height');
        root.style.removeProperty('--app-offset-top');
        return;
      }
      // Берём реальную видимую высоту WebView (visualViewport/Telegram/innerHeight).
      // В iOS standalone innerHeight иногда = screen.height - safe-area-top —
      // именно на эту высоту и должен приходиться низ .app, иначе tabbar уходит за экран.
      if (target > 0) {
        root.style.setProperty('--app-height', target + 'px');
      }
      root.style.setProperty('--app-offset-top', '0px');
    } catch (err) {
      debugLog('applyStandaloneViewportHeight', err);
    }
  }
  applyStandaloneViewportHeight();
  window.addEventListener('load', applyStandaloneViewportHeight);
  window.addEventListener('resize', applyStandaloneViewportHeight);
  window.addEventListener('orientationchange', function () {
    applyStandaloneViewportHeight();
    setTimeout(applyStandaloneViewportHeight, 150);
  });
  if (window.visualViewport && window.visualViewport.addEventListener) {
    window.visualViewport.addEventListener('resize', applyStandaloneViewportHeight);
    window.visualViewport.addEventListener('scroll', applyStandaloneViewportHeight);
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(applyStandaloneViewportHeight);
  }
  setTimeout(applyStandaloneViewportHeight, 150);
  setTimeout(applyStandaloneViewportHeight, 600);
  let pendingOAuthToken = null;
  let pendingOAuthError = null;
  let pendingYandexManualToken = null;
  let yandexManualTokenModalShown = false;

  function consumePendingOAuth() {
    const token = pendingOAuthToken;
    const error = pendingOAuthError;
    pendingOAuthToken = null;
    pendingOAuthError = null;
    return { token: token, error: error };
  }

  function randomOAuthState() {
    try {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes)
        .map(function (b) {
          return b.toString(16).padStart(2, '0');
        })
        .join('');
    } catch (err) {
      return Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }

  function clearYandexOAuthHash() {
    try {
      if (window.location.hash) {
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search,
        );
      }
    } catch (e) {
      debugLog('clearYandexOAuthHash', e);
    }
  }

  function captureOAuthRedirect() {
    try {
      const hash = String(window.location.hash || '');
      if (!hash || hash.length < 2) return;
      const parsed = parseYandexOAuthHash(hash);
      const token = parsed.token;
      const err = parsed.error;
      const returnedState = parsed.state;
      if (!token && !err) return;
      let stored = null;
      try {
        const raw = localStorage.getItem(YANDEX_OAUTH_STATE_KEY);
        stored = raw ? JSON.parse(raw) : null;
      } catch (e) {
        stored = null;
      }
      const storedState = stored && stored.state ? String(stored.state) : '';
      // Сразу убираем access_token/error из адресной строки и истории браузера.
      clearYandexOAuthHash();
      if (token && !storedState) {
        // Обычный браузер/автономный режим без активной OAuth-сессии
        // (например, возврат после кнопки «Получить OAuth-токен»):
        // показываем окно с токеном, кнопкой копирования и локальным применением.
        pendingYandexManualToken = token;
        return;
      }
      try {
        localStorage.removeItem(YANDEX_OAUTH_STATE_KEY);
      } catch (e) {
        debugLog('captureOAuthRedirect', e);
      }
      if (token) {
        if (!storedState || storedState !== returnedState) {
          pendingOAuthError = 'Проверка state не пройдена — повторите вход через Яндекс';
        } else {
          pendingOAuthToken = token;
          pendingYandexManualToken = token;
        }
      }
      if (err) pendingOAuthError = err;
    } catch (err) {
      debugLog('captureOAuthRedirect', err);
    }
  }
  captureOAuthRedirect();

  function hasControlChars(value) {
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
  }

  function cleanOAuthText(value, maxLength) {
    const source = String(value == null ? '' : value);
    let out = '';
    for (let i = 0; i < source.length && out.length < maxLength; i++) {
      const code = source.charCodeAt(i);
      if (code >= 0x20 && code !== 0x7f) out += source.charAt(i);
    }
    return out.trim();
  }

  function normalizeExternalOAuthResult(result) {
    const source = result && typeof result === 'object' ? result : {};
    const rawToken = String(source.token == null ? '' : source.token).trim();
    const token =
      rawToken.length > YANDEX_OAUTH_TOKEN_MAX_LENGTH || hasControlChars(rawToken)
        ? ''
        : rawToken;
    const error = cleanOAuthText(source.error, YANDEX_OAUTH_ERROR_MAX_LENGTH);
    const state = cleanOAuthText(source.state, YANDEX_OAUTH_STATE_MAX_LENGTH);
    return { token: token, error: error, state: state };
  }

  function handleExternalYandexOAuthResult(result) {
    const parsed = normalizeExternalOAuthResult(result);
    const token = parsed.token;
    const error = parsed.error;
    const returnedState = parsed.state;
    let stored = null;
    try {
      const raw = localStorage.getItem(YANDEX_OAUTH_STATE_KEY);
      stored = raw ? JSON.parse(raw) : null;
    } catch (err) {
      stored = null;
    }
    const storedState = stored && stored.state ? String(stored.state) : '';
    try {
      localStorage.removeItem(YANDEX_OAUTH_STATE_KEY);
    } catch (err) {
      debugLog('handleExternalYandexOAuthResult', err);
    }
    let pendingError = '';
    if (error) {
      pendingError = error === 'cancelled' ? 'Вход через Яндекс отменён' : error;
    } else if (!token) {
      pendingError = 'Яндекс OAuth не вернул токен';
    } else if (storedState && storedState !== returnedState) {
      pendingError = 'Проверка state не пройдена — повторите вход через Яндекс';
    }
    if (pendingError) {
      pendingOAuthToken = null;
      pendingOAuthError = pendingError;
      pendingYandexManualToken = null;
    } else {
      pendingOAuthToken = token;
      pendingOAuthError = null;
      pendingYandexManualToken = token;
    }
    let hasRestoreFlag = false;
    try {
      hasRestoreFlag = sessionStorage.getItem(NEW_DEVICE_OAUTH_FLAG) === '1';
    } catch (err) {
      hasRestoreFlag = false;
    }
    if (hasRestoreFlag) {
      maybeResumeNewDeviceRestore();
      return;
    }
    if (pendingError) {
      const message = pendingError;
      pendingOAuthError = null;
      haptic('error');
      toast('Яндекс OAuth: ' + message, 'error');
      return;
    }
    processPendingOAuth()
      .then(function () {
        return refreshSyncState();
      })
      .then(function () {
        if (!state.vaultGate) render();
      })
      .catch(function (err) {
        debugLog('handleExternalYandexOAuthResult', err);
      });
  }

  window.__onYandexOAuthResult = handleExternalYandexOAuthResult;
  function ownersList() {
    if (state.data && Array.isArray(state.data.owners) && state.data.owners.length) {
      return state.data.owners;
    }
    return DEFAULT_OWNERS_UI;
  }

  function loadOwnerFilter() {
    try {
      const saved = localStorage.getItem('cardminder_owner_filter');
      if (saved === 'all') return 'all';
      if (saved && /^[a-z0-9_-]{1,32}$/.test(saved)) return saved;
    } catch (err) {
      debugLog('loadOwnerFilter', err);
    }
    return 'all';
  }

  const PAYMENTS_VIEW_STORAGE_KEY = 'cardminder_payments_view';

  function normalizePaymentsView(value) {
    return value === 'cards' || value === 'subs' ? value : 'all';
  }

  function loadPaymentsView() {
    try {
      return normalizePaymentsView(localStorage.getItem(PAYMENTS_VIEW_STORAGE_KEY));
    } catch (err) {
      debugLog('loadPaymentsView', err);
      return 'all';
    }
  }

  function isEndOfMonthCardType(type) {
    return type === 'end_of_month_offset' || type === 'end_of_month';
  }

  function isTrancheCardType(type) {
    return type === 'tranche_grace' || type === 'tranche_monthly';
  }

  function findCardTemplate(key) {
    for (let i = 0; i < CARD_TEMPLATES.length; i++) {
      if (CARD_TEMPLATES[i].key === key) return CARD_TEMPLATES[i];
    }
    return null;
  }

  const CBR_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

  function loadSubscriptionSort() {
    try {
      return normalizeSubscriptionSort(localStorage.getItem(SUBSCRIPTION_SORT_STORAGE_KEY));
    } catch (err) {
      debugLog('loadSubscriptionSort', err);
      return 'date';
    }
  }

  function loadCbrRatesCache() {
    const empty = { rates: {}, date: '', fetched_at: '', source: '' };
    try {
      const raw = localStorage.getItem(CBR_RATES_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.rates || typeof parsed.rates !== 'object') {
        return empty;
      }
      const rates = {};
      Object.keys(parsed.rates).forEach(function (key) {
        const code = String(key).trim().toUpperCase();
        const value = Number(parsed.rates[key]);
        if (/^[A-Z]{3}$/.test(code) && Number.isFinite(value) && value > 0) {
          rates[code] = value;
        }
      });
      return {
        rates: rates,
        date: String(parsed.date || ''),
        fetched_at: String(parsed.fetched_at || ''),
        source: String(parsed.source || ''),
      };
    } catch (err) {
      debugLog('loadCbrRatesCache', err);
      return empty;
    }
  }

  function saveCbrRatesCache(payload) {
    try {
      localStorage.setItem(CBR_RATES_STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      debugLog('saveCbrRatesCache', err);
    }
  }

  const SYNC_DIRTY_STORAGE_KEY = 'cardminder_sync_dirty_v1';
  const SYNC_LAST_AT_STORAGE_KEY = 'cardminder_sync_last_at_v1';
  const MUTATION_ENDPOINTS = {
    saveCard: true,
    deleteCard: true,
    saveSubscription: true,
    deleteSubscription: true,
    advanceSubscription: true,
    payCard: true,
    addSpending: true,
    quickEdit: true,
    reconcileSplit: true,
    saveAccount: true,
    deleteAccount: true,
    saveTransaction: true,
    deleteTransaction: true,
    updateTransactionReceipt: true,
    saveSettings: true,
    saveOwners: true,
    importData: true,
    undoPayment: true,
  };

  function loadSyncDirty() {
    try {
      return localStorage.getItem(SYNC_DIRTY_STORAGE_KEY) === '1';
    } catch (err) {
      debugLog('loadSyncDirty', err);
      return false;
    }
  }

  function loadSyncLastAt() {
    try {
      return String(localStorage.getItem(SYNC_LAST_AT_STORAGE_KEY) || '');
    } catch (err) {
      debugLog('loadSyncLastAt', err);
      return '';
    }
  }

  const state = {
    tab: 'cards',
    loading: true,
    error: null,
    data: null,
    ownerFilter: loadOwnerFilter(),
    selectedBank: null,
    bankFilterOpen: false,
    paymentsView: loadPaymentsView(),
    themePref: loadThemePref(debugLog),
    busy: false,
    editId: null,
    editOpts: null,
    pendingImport: null,
    pendingImportName: '',
    deepLinkHandled: false,
    timelineHorizon: 90,
    searchQuery: '',
    templateQuery: '',
    templateGroup: 'all',
    subscriptionQuery: '',
    subscriptionSort: loadSubscriptionSort(),
    cbrRates: loadCbrRatesCache(),
    syncDirty: loadSyncDirty(),
    syncLastAt: loadSyncLastAt(),
    cloudSyncBusy: false,
    urgentOnly: false,
    pickerAmount: '',
    pickerOpType: 'purchase',
    offline: false,
    cachedAt: null,
    onboardingChecked: false,
    setup: false,
    vaultGate: false,
    deviceUnlock: null,
    passwordlessUnlock: null,
    pendingShareFile: null,
    pendingFileUrl: null,
    pendingOwnersSave: null,
    sync: null,
    pendingSyncInput: null,
    newDeviceRestore: null,
    syncBusy: false,
    syncConflictKind: null,
    autoLockBound: false,
    lastActivity: 0,
    hiddenAt: null,
    lastAutoSyncAt: 0,
    operationsMonth: '',
    analyticsMonth: '',
    txByMonth: {},
    txSummaryByMonth: {},
    txMonths: null,
    txLoadingMonth: '',
    pendingReceipt: null,
    receiptScan: null,
    receiptDetailsLoading: false,
    receiptDetailsError: '',
    receiptPhotoBusy: false,
    receiptDetailsBusy: false,
    androidUpdate: null,
  };

  let cbrRatesFetchPromise = null;

  function ensureCbrRates(force) {
    const current = state.cbrRates || { rates: {} };
    const hasRates = Boolean(current.rates && Object.keys(current.rates).length > 0);
    const fetchedMs = Date.parse(current.fetched_at || '');
    const fresh =
      hasRates &&
      Number.isFinite(fetchedMs) &&
      Date.now() >= fetchedMs &&
      Date.now() - fetchedMs < CBR_CACHE_TTL_MS;
    if (fresh && !force) return Promise.resolve(current);
    if (cbrRatesFetchPromise) return cbrRatesFetchPromise;
    cbrRatesFetchPromise = callEndpoint('getCbrRates', {})
      .then(function (res) {
        if (!res || res.ok === false || !res.rates || typeof res.rates !== 'object') {
          return current;
        }
        const rates = {};
        Object.keys(res.rates).forEach(function (key) {
          const code = String(key).trim().toUpperCase();
          const value = Number(res.rates[key]);
          if (/^[A-Z]{3}$/.test(code) && Number.isFinite(value) && value > 0) {
            rates[code] = value;
          }
        });
        if (!Object.keys(rates).length) return current;
        const next = {
          rates: rates,
          date: String(res.date || ''),
          fetched_at: String(res.fetched_at || new Date().toISOString()),
          source: String(res.source || 'cbr'),
        };
        state.cbrRates = next;
        saveCbrRatesCache(next);
        if (!state.loading && state.data && !state.vaultGate && !state.setup) render();
        return next;
      })
      .catch(function (err) {
        debugLog('ensureCbrRates', err);
        return current;
      })
      .finally(function () {
        cbrRatesFetchPromise = null;
      });
    return cbrRatesFetchPromise;
  }

  function formatSyncTimeShort(iso) {
    const full = formatDateTimeMsk(iso);
    if (!full) return '';
    const m = /^(\d{2}\.\d{2})\.\d{4} (\d{2}:\d{2})$/.exec(full);
    return m ? m[1] + ' ' + m[2] : full;
  }

  function currentSyncLastIso() {
    const candidates = [];
    if (state.syncLastAt) candidates.push(state.syncLastAt);
    if (deps.getAppMode() === 'local') {
      const meta = state.sync && state.sync.meta;
      if (meta && meta.last_synced_at) candidates.push(meta.last_synced_at);
    } else if (state.data && state.data.settings) {
      const last = state.data.settings.yandex_backup_last_sync;
      if (last && last.ok && last.at) candidates.push(last.at);
    }
    let best = '';
    let bestMs = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
      const value = String(candidates[i] || '');
      const ms = Date.parse(value);
      if (Number.isFinite(ms) && ms >= bestMs) {
        bestMs = ms;
        best = value;
      }
    }
    return best;
  }

  function rememberSyncLastAt(iso) {
    const value = String(iso || '');
    const ms = Date.parse(value);
    if (!value || !Number.isFinite(ms)) return;
    const prevMs = Date.parse(state.syncLastAt || '');
    if (Number.isFinite(prevMs) && prevMs > ms) return;
    state.syncLastAt = value;
    try {
      localStorage.setItem(SYNC_LAST_AT_STORAGE_KEY, value);
    } catch (err) {
      debugLog('rememberSyncLastAt', err);
    }
  }

  function isCloudSyncConfigured() {
    if (deps.getAppMode() === 'local') {
      return Boolean(hasSyncSupport() && state.sync && state.sync.hasToken);
    }
    if (deps.getAppMode() === 'telegram') {
      const settings = state.data && state.data.settings;
      return Boolean(
        settings && hasYandexBackupToken() && isYandexAutoUploadEnabled(settings),
      );
    }
    return false;
  }

  function updateHeaderSyncButton() {
    const btn = document.getElementById('sync-btn');
    if (!btn) return;
    const busy = Boolean(state.cloudSyncBusy || state.syncBusy);
    const configured = isCloudSyncConfigured();
    const dirty = Boolean(state.syncDirty);
    const lastIso = currentSyncLastIso();
    const lastShort = lastIso ? formatSyncTimeShort(lastIso) : '';
    let label;
    if (busy) {
      label = 'Синхронизация…';
    } else if (configured) {
      if (dirty) {
        label =
          'Есть несинхронизированные изменения' +
          (lastShort ? ' • Последняя синхронизация: ' + lastShort : '');
      } else {
        label = 'Данные синхронизированы' + (lastShort ? ' • ' + lastShort : '');
      }
    } else if (dirty) {
      label = 'Есть несинхронизированные изменения • Облачная синхронизация не настроена';
    } else {
      label = 'Облачная синхронизация не настроена — открыть настройки';
    }
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.classList.toggle('is-loading', busy);
    btn.classList.toggle('has-dirty', dirty && configured);
    btn.disabled = busy;
  }

  function setSyncDirty(dirty) {
    state.syncDirty = Boolean(dirty);
    try {
      if (state.syncDirty) localStorage.setItem(SYNC_DIRTY_STORAGE_KEY, '1');
      else localStorage.removeItem(SYNC_DIRTY_STORAGE_KEY);
    } catch (err) {
      debugLog('setSyncDirty', err);
    }
    updateHeaderSyncButton();
  }

  function markSyncDirty() {
    if (!state.syncDirty) setSyncDirty(true);
    else updateHeaderSyncButton();
  }

  function markSyncCompleted(lastIso) {
    state.syncDirty = false;
    try {
      localStorage.removeItem(SYNC_DIRTY_STORAGE_KEY);
    } catch (err) {
      debugLog('markSyncCompleted', err);
    }
    rememberSyncLastAt(lastIso || new Date().toISOString());
    updateHeaderSyncButton();
  }
  /* ---------------- API ---------------- */

  function makeEndpointError(message, type, parameters) {
    const error = new Error(message);
    if (type) error.type = type;
    if (parameters) error.parameters = parameters;
    return error;
  }

  // Локальный офлайн-бэкенд (backend.bundle.js) грузится по требованию:
  // при первом обращении к callEndpoint в локальном режиме или при старте.
  // Промис кэшируется, чтобы параллельные вызовы не грузили скрипт дважды.
  let backendLoadPromise = null;

  function backendUrl() {
    if (window.CARDMINDER_BACKEND_URL) return window.CARDMINDER_BACKEND_URL;
    return './backend.bundle.js'; // fallback для APK
  }

  function ensureLocalBackend() {
    if (window.CardMinderBackend && typeof window.CardMinderBackend.invoke === 'function') {
      return Promise.resolve(window.CardMinderBackend);
    }
    if (!backendLoadPromise) {
      backendLoadPromise = new Promise(function (resolve, reject) {
        const script = document.createElement('script');
        script.src = backendUrl();
        script.onload = function () {
          if (window.CardMinderBackend && typeof window.CardMinderBackend.invoke === 'function') {
            resolve(window.CardMinderBackend);
          } else {
            reject(new Error('Локальный бэкенд не загрузился'));
          }
        };
        script.onerror = function () {
          backendLoadPromise = null; // разрешаем повторную попытку
          reject(new Error('Не удалось загрузить локальный бэкенд'));
        };
        document.head.appendChild(script);
      });
    }
    return backendLoadPromise;
  }

  function isCasConflictError(err) {
    try {
      if (!err) return false;
      const params =
        err.parameters && typeof err.parameters === 'object' ? err.parameters : {};
      const code = params.code || err.code || '';
      const status = Number(params.status || params.http_status || err.status || 0);
      return code === 'CAS_CONFLICT' || status === 409;
    } catch (e) {
      return false;
    }
  }

  function callEndpointOnce(name, payload) {
    if (deps.getAppMode() === 'local') {
      return ensureLocalBackend()
        .then(function () {
          return window.CardMinderBackend.invoke(name, payload || {});
        })
        .catch(function (err) {
          const message =
            err && (err.description || err.message)
              ? err.description || err.message
              : 'Ошибка локального запроса';
          throw makeEndpointError(message, err && err.type, err && err.parameters);
        });
    }
    if (!deps.getTg() || !deps.getTg().Serverless || typeof deps.getTg().Serverless.call !== 'function') {
      return Promise.reject(new Error('Откройте Mini App из Telegram'));
    }
    return new Promise(function (resolve, reject) {
      deps.getTg().Serverless.call(name, payload || {}, function (err, result) {
        if (err) {
          const message = err.message || err.description || 'Ошибка запроса';
          reject(makeEndpointError(message, err.type, err.parameters));
          return;
        }
        resolve(result);
      });
    });
  }

  async function callEndpoint(name, payload) {
    const maxAttempts = 3;
    let lastError = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = await callEndpointOnce(name, payload);
        if (MUTATION_ENDPOINTS[name]) markSyncDirty();
        return result;
      } catch (err) {
        lastError = err;
        if (!isCasConflictError(err) || attempt >= maxAttempts - 1) throw err;
        const delay = 120 * Math.pow(2, attempt) + Math.floor(Math.random() * 80);
        await new Promise(function (resolve) {
          setTimeout(resolve, delay);
        });
      }
    }
    throw lastError;
  }

  function isIosDevice() {
    try {
      const nav = window.navigator || {};
      const ua = String(nav.userAgent || '');
      return /iPad|iPhone|iPod/.test(ua) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    } catch (err) {
      return false;
    }
  }

  function shouldAutoFocusPickerInput() {
    try {
      if (isIosDevice()) return false;
      if (window.matchMedia && window.matchMedia('(max-width: 767px)').matches) return false;
      if (Number(window.innerWidth) > 0 && Number(window.innerWidth) < 768) return false;
      return true;
    } catch (err) {
      return false;
    }
  }

  async function shareBackupFile(filename, jsonString) {
    const content = jsonString == null ? '' : String(jsonString);
    const downloadName = String(filename || 'kruglik-backup.json');
    const file = new File([jsonString], filename, { type: 'application/json' });
    let canShare = false;
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    ) {
      try {
        canShare = Boolean(navigator.canShare({ files: [file] }));
      } catch (err) {
        canShare = false;
      }
    }
    if (canShare) {
      try {
        await navigator.share({ files: [file], title: 'Круглик Backup' });
        return {
          shared: true,
          cancelled: false,
          downloaded: false,
          message: 'Файл передан через меню «Поделиться»',
        };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { shared: false, cancelled: true, downloaded: false, message: '' };
        }
        console.warn('shareBackupFile failed', err);
      }
    }
    // Fallback: обычное скачивание через <a download>.
    try {
      const blob = new Blob([content], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadName;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 60000);
      return {
        shared: false,
        cancelled: false,
        downloaded: true,
        message: 'Файл скачан: ' + downloadName,
      };
    } catch (err) {
      return {
        shared: false,
        cancelled: false,
        downloaded: false,
        message: err && err.message ? err.message : String(err),
      };
    }
  }

  async function deliverFile(filename, mime, content, options) {
    if (window.CardMinderAndroid && typeof window.CardMinderAndroid.saveFile === 'function') {
      try {
        const nativeMessage = window.CardMinderAndroid.saveFile(
          filename,
          mime || 'application/octet-stream',
          content || '',
        );
        const msg = String(nativeMessage || '');
        if (/^(Ошибка|Не удалось)/.test(msg)) {
          return { saved: false, native: true, message: msg };
        }
        return {
          saved: true,
          native: true,
          message: msg || 'Файл сохранён в Загрузки',
        };
      } catch (err) {
        console.warn('native saveFile failed', err);
      }
    }
    const opts = options && typeof options === 'object' ? options : {};
    const type = mime || 'application/octet-stream';
    const text = content || '';
    const isIcs = type === 'text/calendar' || /\.ics$/i.test(String(filename || ''));
    try {
      // iOS PWA: календарь открывается только прямым переходом на data:text/calendar,
      // через системный share sheet приложение «Календарь» недоступно.
      if (opts.iosCalendar && isIosDevice()) {
        const dataUrl = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(text);
        window.location.href = dataUrl;
        return {
          saved: true,
          calendarOpened: true,
          native: false,
          message: 'Открываем добавление в Календарь',
        };
      }
      const blob = new Blob([text], { type: type });
      let file = null;
      try {
        if (typeof File !== 'undefined') file = new File([blob], filename, { type: type });
      } catch (err) {
        file = null;
      }
      const allowShare =
        opts.allowShare === true || (opts.allowShare !== false && !isIcs);
      let canShare = false;
      if (
        allowShare &&
        file &&
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function'
      ) {
        try {
          canShare = Boolean(navigator.canShare({ files: [file] }));
        } catch (err) {
          canShare = false;
        }
      }
      if (allowShare && canShare) {
        try {
          await navigator.share({ files: [file], title: filename });
          return {
            saved: true,
            shared: true,
            native: false,
            message: 'Файл передан через «Поделиться»: ' + filename,
          };
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return { saved: false, cancelled: true, message: 'Отправка отменена' };
          }
          console.warn('navigator.share failed', err);
        }
      }
      if (isIosDevice()) {
        return {
          saved: false,
          fallback: true,
          filename: filename,
          mime: type,
          content: text,
          message: 'Выберите способ сохранить файл',
        };
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 60000);
      return { saved: true, native: false, message: 'Файл сохранён: ' + filename };
    } catch (err) {
      return { saved: false, message: err && err.message ? err.message : String(err) };
    }
  }

  function openFileShareModal(filename, mime, content, notice) {
    try {
      const type = mime || 'application/octet-stream';
      const blob = new Blob([content || ''], { type: type });
      const url = URL.createObjectURL(blob);
      let file = null;
      try {
        if (typeof File !== 'undefined') file = new File([blob], filename, { type: type });
      } catch (err) {
        file = null;
      }
      let canShare = false;
      try {
        canShare = Boolean(
          file &&
            typeof navigator !== 'undefined' &&
            typeof navigator.share === 'function' &&
            typeof navigator.canShare === 'function' &&
            navigator.canShare({ files: [file] }),
        );
      } catch (err) {
        canShare = false;
      }
      state.pendingShareFile = file ? { filename: filename, mime: type, file: file } : null;
      state.pendingFileUrl = url;
      const html =
        '<div class="modal-header"><div class="modal-title">' + icon('info') + ' Сохранение файла</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        '<div class="modal-info"><div><b>' +
        esc(filename) +
        '</b></div><div class="field-hint">' +
        esc(notice || 'Файл готов. Сохраните его или откройте в подходящем приложении.') +
        '</div></div>' +
        '<a class="btn btn-primary" href="' +
        url +
        '" download="' +
        esc(filename) +
        '" target="_blank" rel="noopener">' + icon('download') + ' Скачать / открыть файл</a>' +
        (canShare
          ? '<button type="button" class="btn btn-primary" data-modal-action="share-pending-file">' + icon('upload') + ' Поделиться (Календарь / Файлы)</button>'
          : '') +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
      openModal(html);
    } catch (err) {
      toast('Не удалось подготовить файл', 'error');
    }
  }
  /* ---------------- Загрузка ---------------- */

  const LEGACY_STATE_CACHE_KEYS = [
    'cardminder_state_cache_local_v2',
    'cardminder_state_cache',
  ];

  function clearLegacyStateCache() {
    try {
      LEGACY_STATE_CACHE_KEYS.forEach(function (key) {
        localStorage.removeItem(key);
      });
    } catch (err) {
      debugLog('clearLegacyStateCache', err);
    }
  }

  function cleanStateForCache(data) {
    if (
      data &&
      data.settings &&
      (data.settings.receipt_api_token || data.settings.yandex_backup_token)
    ) {
      const cleanSettings = { ...data.settings };
      delete cleanSettings.receipt_api_token;
      delete cleanSettings.yandex_backup_token;
      return { ...data, settings: cleanSettings };
    }
    return data;
  }

  async function loadStateCache() {
    clearLegacyStateCache();
    // В Telegram Mini App открытый дамп финансовых данных в localStorage не храним.
    if (deps.getAppMode() !== 'local') return null;
    try {
      if (
        !window.CardMinderBackend ||
        !window.CardMinderBackend.stateCache ||
        typeof window.CardMinderBackend.stateCache.load !== 'function'
      ) {
        return null;
      }
      const parsed = await window.CardMinderBackend.stateCache.load();
      if (parsed && parsed.data && typeof parsed.data === 'object') return parsed;
    } catch (err) {
      debugLog('loadStateCache', err);
    }
    return null;
  }

  async function saveStateCache(data) {
    clearLegacyStateCache();
    // В Telegram Mini App кэш состояния не сохраняется в открытом localStorage.
    if (deps.getAppMode() !== 'local') return;
    try {
      if (
        !window.CardMinderBackend ||
        !window.CardMinderBackend.stateCache ||
        typeof window.CardMinderBackend.stateCache.save !== 'function'
      ) {
        return;
      }
      const result = await window.CardMinderBackend.stateCache.save({
        at: Date.now(),
        data: cleanStateForCache(data),
      });
      if (result && result.ok === false) {
        debugLog('saveStateCache', result.code || result);
      }
    } catch (err) {
      debugLog('saveStateCache', err);
    }
  }

  async function syncLocalNotifications() {
    const androidBridge = deps.getAndroidBridge();
    if (deps.getAppMode() !== 'local' || !androidBridge) return;
    if (typeof androidBridge.scheduleLocalNotifications !== 'function') return;
    if (!window.CardMinderBackend || typeof window.CardMinderBackend.buildNotificationSchedule !== 'function') {
      return;
    }
    try {
      const items = await window.CardMinderBackend.buildNotificationSchedule(90);
      androidBridge.scheduleLocalNotifications(JSON.stringify(items || []));
    } catch (err) {
      console.warn('syncLocalNotifications failed', err);
    }
  }

  async function enterTelegramLocalMode(options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (opts.remember !== false) setTelegramLocalModeFlag(true);
    closeModal();
    deps.setAppMode('local');
    clearLegacyStateCache();
    state.data = null;
    state.error = null;
    state.offline = false;
    state.cachedAt = null;
    state.loading = false;
    state.vaultGate = false;
    state.setup = false;
    state.sync = null;
    state.deviceUnlock = null;
    state.passwordlessUnlock = null;
    state.deepLinkHandled = false;
    state.pendingImport = null;
    state.pendingSyncInput = null;
    setAppModeUi();
    try {
      await ensureLocalBackend();
    } catch (err) {
      state.error =
        err && err.message ? err.message : 'Не удалось загрузить локальный модуль';
      render();
      return false;
    }
    if (vaultSupport()) {
      await openVaultGate();
      return true;
    }
    await refresh();
    return true;
  }

  async function refresh() {
    if (state.vaultGate) return;
    state.loading = true;
    state.error = null;
    render();
    try {
      const data = await callEndpoint('getState', {});
      if (
        state.ownerFilter !== 'all' &&
        !(Array.isArray(data.owners) ? data.owners : []).some(function (o) {
          return o && o.key === state.ownerFilter;
        })
      ) {
        state.ownerFilter = 'all';
        state.selectedBank = null;
        state.bankFilterOpen = false;
        try {
          localStorage.removeItem('cardminder_owner_filter');
        } catch (err) {
          debugLog('refresh', err);
        }
      }
      state.data = data;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      await saveStateCache(data);
      ensureCbrRates();
      queueTelegramNotifications();
      queuePwaPushNotifications();
      if (deps.getAppMode() === 'local') {
        syncLocalNotifications();
        await refreshSyncState();
      }
    } catch (err) {
      if (
        deps.getAppMode() === 'telegram' &&
        isTelegramMiniApp(deps.getTg()) &&
        isOwnerAccessDeniedError(err)
      ) {
        state.error = null;
        state.offline = false;
        state.cachedAt = null;
        state.loading = false;
        await enterTelegramLocalMode({ remember: true });
        return;
      }
      state.error = err && err.message ? err.message : String(err);
      const cached = await loadStateCache();
      if (cached) {
        state.data = cached.data;
        state.cachedAt = cached.at || null;
        state.offline = true;
      } else if (state.data) {
        state.offline = true;
        toast('' + state.error, 'error');
      }
    } finally {
      state.loading = false;
      render();
      maybeOpenDeepLink();
      if (!state.setup) maybeShowOnboarding();
    }
  }

  /* ---------------- Оболочка приложения ---------------- */

  function setAppModeUi() {
    const showSetup = Boolean(state.vaultGate);
    const tabbar = document.getElementById('tabbar');
    if (tabbar) tabbar.style.display = showSetup ? 'none' : '';
    const syncBtn = document.getElementById('sync-btn');
    if (syncBtn) syncBtn.style.display = showSetup ? 'none' : '';
    updateHeaderSyncButton();
    // Меню доступно всегда: при загрузке, сетевой ошибке и до разблокировки сейфа.
    const menuBtn = document.getElementById('menu-btn');
    if (menuBtn) menuBtn.style.display = '';
  }
  function openSecondaryMenuModal() {
    const locked = isAppLockedOrEmpty();
    const unlockedItems = locked
      ? ''
      : '<button type="button" class="secondary-menu-item" data-modal-action="open-secondary" data-tab="debt"><b>' + icon('chart') + ' Сводка</b><span>Накопления, профит карусели, платежи и календарь</span></button>' +
        '<button type="button" class="secondary-menu-item" data-modal-action="open-secondary" data-tab="timeline"><b>' + icon('bell') + ' Уведомления</b><span>Лента напоминаний и экспорт .ics</span></button>';
    const settingsHint = locked
      ? 'Доступ к облаку владельца, справка, сброс локальных данных'
      : 'Резервная копия и перенос, сейф, синхронизация, владельцы';
    openModal(
      '<div class="modal-header"><div class="modal-title">Разделы Круглика</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        (locked
          ? '<div class="field-hint">Сейф пока не разблокирован. Настройки, справка и сброс локальных данных доступны сразу.</div>'
          : '') +
        '<div class="secondary-menu">' +
        unlockedItems +
        '<button type="button" class="secondary-menu-item" data-modal-action="open-secondary" data-tab="backup"><b>' + icon('settings') + ' Настройки</b><span>' +
        settingsHint +
        '</span></button>' +
        '<button type="button" class="secondary-menu-item" data-modal-action="menu-help"><b>' + icon('info') + ' Справка</b><span>Приватный режим, шифрование, перенос между устройствами</span></button>' +
        '<button type="button" class="secondary-menu-item" data-modal-action="local-reset-open"><b>' + icon('trash') + ' Сброс локальных данных</b><span>Удалить локальный сейф и настройки на этом устройстве</span></button>' +
        '</div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>',
    );
  }

  function openSafeSettingsModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('settings') + ' Настройки</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      privateModeBannerHtml() +
      '<div class="field-hint">Сейф пока не разблокирован — полные настройки синхронизации и резервных копий откроются после входа. В локальном режиме для переноса между устройствами подключите свой Яндекс Диск или используйте локальный файл в настройках после разблокировки.</div>' +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('cloud') + ' Облако владельца</div>' +
      '<div class="field-hint">Облачный профиль tgcloud доступен только владельцу бота. Кнопка ниже сбрасывает локальный режим для вашего Telegram-аккаунта и проверяет доступ к облаку.</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="check-owner-cloud-access"' +
      (state.busy ? ' disabled' : '') +
      '>' + icon('cloud') + ' Проверить облачный доступ владельца</button>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('trash') + ' Локальные данные</div>' +
      '<div class="field-hint">Удаляет только зашифрованный локальный сейф, быстрый вход и локальные токены на этом устройстве. Облачные данные владельца не затрагиваются.</div>' +
      '<button type="button" class="btn btn-ghost danger" data-modal-action="local-reset-open"' +
      (state.busy ? ' disabled' : '') +
      '>' + icon('trash') + ' Сброс локальных данных</button>' +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="close">Закрыть</button></div>';
    openModal(html);
  }

  function openHelpModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('info') + ' Справка Круглика</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      (deps.getAppMode() === 'local' ? privateModeBannerHtml() : '') +
      '<div class="field-hint"><b>Приватный локальный режим.</b> Данные шифруются на устройстве (AES-256-GCM, ключ из вашей парольной фразы) и не отправляются на сервер. Он включается автоматически для участников сообщества, у которых нет доступа к облаку владельца.</div>' +
      '<div class="field-hint"><b>Перенос между устройствами.</b> В локальном режиме подключите свой Яндекс Диск или используйте локальный файл: «' + icon('info') + '» → «Настройки» → «Яндекс Диск» / «Резервная копия и перенос» (после разблокировки сейфа). Файл сейфа шифруется до загрузки.</div>' +
      '<div class="field-hint"><b>Облако Telegram.</b> Облачный профиль tgcloud доступен только владельцу бота. Если вы владелец и случайно включили локальный режим, нажмите «Проверить облачный доступ владельца» в настройках — локальный флаг сбросится, приложение попробует загрузить облако.</div>' +
      '<div class="field-hint"><b>Сброс локальных данных.</b> Удаляет локальный сейф и сохранённые локальные токены на этом устройстве. Облачные файлы на Яндекс Диске и данные владельца в tgcloud не удаляются.</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-primary" data-modal-action="close">Понятно</button></div>';
    openModal(html);
  }

  async function checkOwnerCloudAccess(btn) {
    if (state.busy) return;
    if (!deps.getTg() || !deps.getTg().Serverless || typeof deps.getTg().Serverless.call !== 'function') {
      toast('Проверка облачного доступа доступна в Telegram Mini App', 'error');
      return;
    }
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Проверка…';
    }
    const prevMode = deps.getAppMode();
    const prevVaultGate = state.vaultGate;
    const prevSetup = state.setup;
    const prevData = state.data;
    const prevError = state.error;
    const prevOffline = state.offline;
    const prevCachedAt = state.cachedAt;
    setTelegramLocalModeFlag(false);
    deps.setAppMode('telegram');
    try {
      let data;
      try {
        data = await callEndpoint('getState', {});
      } catch (err) {
        if (isTelegramMiniApp(deps.getTg()) && isOwnerAccessDeniedError(err)) {
          await enterTelegramLocalMode({ remember: true });
          haptic('selection');
          toast('Облако доступно только владельцу — включён приватный локальный режим');
          return;
        }
        deps.setAppMode(prevMode);
        state.vaultGate = prevVaultGate;
        state.setup = prevSetup;
        state.data = prevData;
        state.error = prevError;
        state.offline = prevOffline;
        state.cachedAt = prevCachedAt;
        if (prevMode === 'local') setTelegramLocalModeFlag(true);
        setAppModeUi();
        toast(
          'Не удалось проверить облачный доступ: ' +
            (err && err.message ? err.message : String(err)),
          'error',
        );
        return;
      }
      state.data = data;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.loading = false;
      state.vaultGate = false;
      state.setup = false;
      state.deviceUnlock = null;
      state.passwordlessUnlock = null;
      state.sync = null;
      state.deepLinkHandled = false;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      try {
        clearLegacyStateCache();
      } catch (err) {
        debugLog('checkOwnerCloudAccess', err);
      }
      await saveStateCache(data);
      queueTelegramNotifications();
      queuePwaPushNotifications();
      closeModal();
      setAppModeUi();
      render();
      haptic('success');
      toast('Облако владельца доступно — включён облачный режим Telegram');
    } catch (err) {
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      if (btn && document.body.contains(btn)) {
        btn.disabled = false;
        btn.textContent = oldLabel || 'Проверить облачный доступ владельца';
      }
    }
  }

  function getPendingYandexManualToken() {
    return pendingYandexManualToken;
  }

  function setPendingYandexManualToken(value) {
    pendingYandexManualToken = value;
  }

  function isYandexManualTokenModalShown() {
    return yandexManualTokenModalShown;
  }

  function setYandexManualTokenModalShown(value) {
    yandexManualTokenModalShown = Boolean(value);
  }

  function setPendingOAuthToken(value) {
    pendingOAuthToken = value;
  }

  return {
    state: state,
    PAYMENTS_VIEW_STORAGE_KEY: PAYMENTS_VIEW_STORAGE_KEY,
    SYNC_DIRTY_STORAGE_KEY: SYNC_DIRTY_STORAGE_KEY,
    SYNC_LAST_AT_STORAGE_KEY: SYNC_LAST_AT_STORAGE_KEY,
    isTelegramLocalModePreferred: isTelegramLocalModePreferred,
    setTelegramLocalModeFlag: setTelegramLocalModeFlag,
    isOwnerAccessDeniedError: isOwnerAccessDeniedError,
    isTelegramPrivateLocalMode: isTelegramPrivateLocalMode,
    privateModeBannerHtml: privateModeBannerHtml,
    applyStandaloneViewportHeight: applyStandaloneViewportHeight,
    consumePendingOAuth: consumePendingOAuth,
    randomOAuthState: randomOAuthState,
    clearYandexOAuthHash: clearYandexOAuthHash,
    handleExternalYandexOAuthResult: handleExternalYandexOAuthResult,
    getPendingYandexManualToken: getPendingYandexManualToken,
    setPendingYandexManualToken: setPendingYandexManualToken,
    isYandexManualTokenModalShown: isYandexManualTokenModalShown,
    setYandexManualTokenModalShown: setYandexManualTokenModalShown,
    setPendingOAuthToken: setPendingOAuthToken,
    ownersList: ownersList,
    normalizePaymentsView: normalizePaymentsView,
    loadPaymentsView: loadPaymentsView,
    isEndOfMonthCardType: isEndOfMonthCardType,
    isTrancheCardType: isTrancheCardType,
    findCardTemplate: findCardTemplate,
    ensureCbrRates: ensureCbrRates,
    formatSyncTimeShort: formatSyncTimeShort,
    currentSyncLastIso: currentSyncLastIso,
    rememberSyncLastAt: rememberSyncLastAt,
    isCloudSyncConfigured: isCloudSyncConfigured,
    updateHeaderSyncButton: updateHeaderSyncButton,
    setSyncDirty: setSyncDirty,
    markSyncDirty: markSyncDirty,
    markSyncCompleted: markSyncCompleted,
    callEndpoint: callEndpoint,
    ensureLocalBackend: ensureLocalBackend,
    shouldAutoFocusPickerInput: shouldAutoFocusPickerInput,
    shareBackupFile: shareBackupFile,
    deliverFile: deliverFile,
    openFileShareModal: openFileShareModal,
    clearLegacyStateCache: clearLegacyStateCache,
    saveStateCache: saveStateCache,
    syncLocalNotifications: syncLocalNotifications,
    enterTelegramLocalMode: enterTelegramLocalMode,
    refresh: refresh,
    haptic: haptic,
    setAppModeUi: setAppModeUi,
    openSecondaryMenuModal: openSecondaryMenuModal,
    openSafeSettingsModal: openSafeSettingsModal,
    openHelpModal: openHelpModal,
    checkOwnerCloudAccess: checkOwnerCloudAccess,
  };
}

