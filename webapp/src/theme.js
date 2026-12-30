// Управление темой оформления Круглика.
// Модуль не импортирует main.js: state, Telegram WebApp, viewEl, haptic и debugLog
// передаются через init-объект createThemeController().

import { luminance } from './color.js';
import { isTelegramMiniApp } from './telegram.js';

export const THEME_STORAGE_KEY = 'cardminder_theme';

export function normalizeThemePref(value) {
  return value === 'light' || value === 'dark' || value === 'auto' ? value : 'auto';
}

export function loadThemePref(debugLog, storage) {
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    return normalizeThemePref(store ? store.getItem(THEME_STORAGE_KEY) : null);
  } catch (err) {
    if (typeof debugLog === 'function') debugLog('loadThemePref', err);
    return 'auto';
  }
}

export function createThemeController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const getTg = typeof opts.getTg === 'function' ? opts.getTg : function () { return null; };
  const getViewEl =
    typeof opts.getViewEl === 'function' ? opts.getViewEl : function () { return null; };
  const debugLog = typeof opts.debugLog === 'function' ? opts.debugLog : function () {};
  const haptic = typeof opts.haptic === 'function' ? opts.haptic : function () {};

  let themeMediaQuery = null;
  let themeMediaListenerBound = false;

  function getTelegramColorScheme() {
    const tg = getTg();
    if (!tg || !isTelegramMiniApp(tg)) return '';
    try {
      const scheme = String(tg.colorScheme || '').toLowerCase();
      if (scheme === 'light' || scheme === 'dark') return scheme;
      const tp = (tg && tg.themeParams) || {};
      const providedBg = tp.bg_color || tp.secondary_bg_color || '';
      if (providedBg) return luminance(providedBg) < 0.5 ? 'dark' : 'light';
    } catch (err) {
      debugLog('getTelegramColorScheme', err);
    }
    return '';
  }

  function systemPrefersLight() {
    try {
      return Boolean(
        window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches,
      );
    } catch (err) {
      return false;
    }
  }

  function bindThemeMediaListener() {
    if (themeMediaListenerBound) return;
    themeMediaListenerBound = true;
    try {
      themeMediaQuery = window.matchMedia
        ? window.matchMedia('(prefers-color-scheme: light)')
        : null;
      if (!themeMediaQuery) return;
      const onChange = function () {
        if (state.themePref === 'auto') applyTheme();
      };
      if (themeMediaQuery.addEventListener) {
        themeMediaQuery.addEventListener('change', onChange);
      } else if (themeMediaQuery.addListener) {
        themeMediaQuery.addListener(onChange);
      }
    } catch (err) {
      debugLog('bindThemeMediaListener', err);
    }
  }

  function updateThemeOptionButtons() {
    const viewEl = getViewEl();
    if (!viewEl) return;
    const buttons = viewEl.querySelectorAll('[data-action="set-theme"]');
    Array.prototype.forEach.call(buttons, function (btn) {
      const active = normalizeThemePref(btn.dataset.themeValue) === state.themePref;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyTheme() {
    const root = document.documentElement;
    const pref = normalizeThemePref(state.themePref);
    let attr = pref;
    if (pref === 'auto') {
      const tgScheme = getTelegramColorScheme();
      if (tgScheme) attr = tgScheme;
    }
    root.dataset.theme = attr;
    const resolved = attr === 'auto' ? (systemPrefersLight() ? 'light' : 'dark') : attr;
    const bg = resolved === 'light' ? '#f3efe6' : '#141311';
    root.style.colorScheme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bg);
    try {
      const tg = getTg();
      if (tg) {
        tg.setHeaderColor && tg.setHeaderColor(bg);
        tg.setBackgroundColor && tg.setBackgroundColor(bg);
        tg.setBottomBarColor && tg.setBottomBarColor(bg);
      }
    } catch (err) {
      debugLog('applyTheme', err);
    }
    try {
      if (window.CardMinderAndroid && window.CardMinderAndroid.setSystemBars) {
        window.CardMinderAndroid.setSystemBars(bg, resolved === 'light');
      }
    } catch (err) {
      debugLog('applyThemeAndroid', err);
    }
    updateThemeOptionButtons();
  }

  function applyTelegramTheme() {
    applyTheme();
  }

  function applyStandaloneTheme() {
    applyTheme();
  }

  function setThemePreference(value) {
    state.themePref = normalizeThemePref(value);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, state.themePref);
    } catch (err) {
      debugLog('setThemePreference', err);
    }
    haptic('selection');
    applyTheme();
  }

  function themeOptionHtml(value, label) {
    const active = normalizeThemePref(state.themePref) === value;
    return (
      '<button type="button" class="theme-option' +
      (active ? ' active' : '') +
      '" data-action="set-theme" data-theme-value="' +
      value +
      '" aria-pressed="' +
      (active ? 'true' : 'false') +
      '">' +
      label +
      '</button>'
    );
  }

  function handleThemeStorageChange(e) {
    if (!e || e.key !== THEME_STORAGE_KEY) return;
    state.themePref = loadThemePref(debugLog);
    applyTheme();
  }

  return {
    getTelegramColorScheme: getTelegramColorScheme,
    systemPrefersLight: systemPrefersLight,
    bindThemeMediaListener: bindThemeMediaListener,
    updateThemeOptionButtons: updateThemeOptionButtons,
    applyTheme: applyTheme,
    applyTelegramTheme: applyTelegramTheme,
    applyStandaloneTheme: applyStandaloneTheme,
    setThemePreference: setThemePreference,
    themeOptionHtml: themeOptionHtml,
    handleThemeStorageChange: handleThemeStorageChange,
  };
}
