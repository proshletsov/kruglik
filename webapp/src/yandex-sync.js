// Домен Яндекс Диска, OAuth-авторизации и облачных бэкапов (PWA/APK/Telegram).
// Модуль не импортирует main.js: state, DOM-узлы и UI/backend-коллбэки
// передаются через init-объект createYandexSyncController().

import {
  AUTO_LOCK_BG_MS,
  AUTO_LOCK_IDLE_MS,
  DONATE_URL,
  YANDEX_CLIENT_ID_STORAGE,
  YANDEX_OAUTH_CLIENT_ID_DEFAULT,
  YANDEX_OAUTH_REDIRECT_FALLBACK,
  YANDEX_OAUTH_STATE_KEY,
} from './constants.js';
import { esc, formatDateTimeMsk } from './format.js';
import { icon } from './icons.js';
import { isTelegramMiniApp } from './telegram.js';

export function createYandexSyncController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const modalRoot = opts.modalRoot || null;
  const viewEl = opts.viewEl || null;
  const ANDROID_BRIDGE = opts.androidBridge || null;
  const getAppMode =
    typeof opts.getAppMode === 'function'
      ? opts.getAppMode
      : function () {
          return 'telegram';
        };
  const getTg =
    typeof opts.getTg === 'function'
      ? opts.getTg
      : function () {
          return null;
        };
  const toast = typeof opts.toast === 'function' ? opts.toast : function () {};
  const haptic = typeof opts.haptic === 'function' ? opts.haptic : function () {};
  const debugLog = typeof opts.debugLog === 'function' ? opts.debugLog : function () {};
  const openModal = typeof opts.openModal === 'function' ? opts.openModal : function () {};
  const closeModal = typeof opts.closeModal === 'function' ? opts.closeModal : function () {};
  const render = typeof opts.render === 'function' ? opts.render : function () {};
  const refresh = typeof opts.refresh === 'function' ? opts.refresh : function () {};
  const updateHeaderSyncButton =
    typeof opts.updateHeaderSyncButton === 'function'
      ? opts.updateHeaderSyncButton
      : function () {};
  const rememberSyncLastAt =
    typeof opts.rememberSyncLastAt === 'function' ? opts.rememberSyncLastAt : function () {};
  const vaultSupport =
    typeof opts.vaultSupport === 'function' ? opts.vaultSupport : function () { return false; };
  const refreshDeviceUnlockState =
    typeof opts.refreshDeviceUnlockState === 'function'
      ? opts.refreshDeviceUnlockState
      : function () { return Promise.resolve(null); };
  const ensureDeviceUnlockEnabled =
    typeof opts.ensureDeviceUnlockEnabled === 'function'
      ? opts.ensureDeviceUnlockEnabled
      : function () { return Promise.resolve(null); };
  const syncLocalNotifications =
    typeof opts.syncLocalNotifications === 'function'
      ? opts.syncLocalNotifications
      : function () { return Promise.resolve(); };
  const markSyncDirty =
    typeof opts.markSyncDirty === 'function' ? opts.markSyncDirty : function () {};
  const markSyncCompleted =
    typeof opts.markSyncCompleted === 'function' ? opts.markSyncCompleted : function () {};
  const openVaultGate =
    typeof opts.openVaultGate === 'function'
      ? opts.openVaultGate
      : function () { return Promise.resolve(); };
  const isCloudSyncConfigured =
    typeof opts.isCloudSyncConfigured === 'function'
      ? opts.isCloudSyncConfigured
      : function () { return false; };
  const syncYandexBackupNowAction =
    typeof opts.syncYandexBackupNowAction === 'function'
      ? opts.syncYandexBackupNowAction
      : function () { return Promise.resolve({ ok: false }); };
  const openTimelineFromPush =
    typeof opts.openTimelineFromPush === 'function' ? opts.openTimelineFromPush : function () {};
  const getCard =
    typeof opts.getCard === 'function' ? opts.getCard : function () { return null; };
  const openPayModal =
    typeof opts.openPayModal === 'function' ? opts.openPayModal : function () {};
  const randomOAuthState =
    typeof opts.randomOAuthState === 'function'
      ? opts.randomOAuthState
      : function () { return String(Date.now()); };
  const consumePendingOAuth =
    typeof opts.consumePendingOAuth === 'function'
      ? opts.consumePendingOAuth
      : function () { return { token: null, error: null }; };

  function hasSyncSupport() {
    if (getAppMode() !== 'local') return false;
    return Boolean(
      window.CardMinderBackend &&
        window.CardMinderBackend.sync &&
        typeof window.CardMinderBackend.sync.now === 'function',
    );
  }

  function yandexClientId() {
    try {
      return localStorage.getItem(YANDEX_CLIENT_ID_STORAGE) || YANDEX_OAUTH_CLIENT_ID_DEFAULT;
    } catch (err) {
      return YANDEX_OAUTH_CLIENT_ID_DEFAULT;
    }
  }

  function saveYandexClientId(value) {
    try {
      const v = String(value || '').trim();
      if (!v || v === YANDEX_OAUTH_CLIENT_ID_DEFAULT) {
        localStorage.removeItem(YANDEX_CLIENT_ID_STORAGE);
      } else {
        localStorage.setItem(YANDEX_CLIENT_ID_STORAGE, v);
      }
    } catch (err) {
      debugLog('saveYandexClientId', err);
    }
  }

  function yandexRedirectUri() {
    try {
      const host = String(window.location.hostname || '');
      if (host.endsWith('github.io')) {
        let path = String(window.location.pathname || '/');
        if (path.endsWith('/index.html')) path = path.slice(0, -10);
        if (!path.endsWith('/')) path += '/';
        return window.location.origin + path;
      }
    } catch (err) {
      debugLog('yandexRedirectUri', err);
    }
    return YANDEX_OAUTH_REDIRECT_FALLBACK;
  }

  function startYandexOAuth() {
    const clientId = yandexClientId();
    if (!clientId) {
      toast('Укажите Client ID приложения Яндекс OAuth', 'error');
      return;
    }
    const oauthState = randomOAuthState();
    try {
      localStorage.setItem(
        YANDEX_OAUTH_STATE_KEY,
        JSON.stringify({ state: oauthState, at: Date.now() }),
      );
    } catch (err) {
      debugLog('startYandexOAuth', err);
    }
    const url =
      'https://oauth.yandex.ru/authorize?response_type=token&client_id=' +
      encodeURIComponent(clientId) +
      '&redirect_uri=' +
      encodeURIComponent(yandexRedirectUri()) +
      '&state=' +
      encodeURIComponent(oauthState);
    if (ANDROID_BRIDGE && typeof ANDROID_BRIDGE.startYandexOAuth === 'function') {
      try {
        ANDROID_BRIDGE.startYandexOAuth(url);
        haptic('selection');
        return;
      } catch (err) {
        debugLog('startYandexOAuth.android', err);
      }
    }
    if (ANDROID_BRIDGE && typeof ANDROID_BRIDGE.openExternalUrl === 'function') {
      try {
        ANDROID_BRIDGE.openExternalUrl(url);
        haptic('selection');
        return;
      } catch (err) {
        debugLog('startYandexOAuth.androidExternal', err);
      }
    }
    window.location.href = url;
  }

  async function refreshSyncState() {
    if (!hasSyncSupport() || typeof window.CardMinderBackend.sync.status !== 'function') {
      state.sync = null;
      updateHeaderSyncButton();
      return null;
    }
    try {
      state.sync = await window.CardMinderBackend.sync.status();
    } catch (err) {
      state.sync = null;
    }
    if (state.sync && state.sync.meta && state.sync.meta.last_synced_at) {
      rememberSyncLastAt(state.sync.meta.last_synced_at);
    }
    updateHeaderSyncButton();
    return state.sync;
  }

  async function processPendingOAuth() {
    const pending = consumePendingOAuth();
    if (!pending || (!pending.token && !pending.error)) return;
    const token = pending.token;
    const errText = pending.error;
    if (errText) {
      toast('Яндекс OAuth: ' + errText, 'error');
      return;
    }
    if (!token || !hasSyncSupport()) return;
    try {
      await window.CardMinderBackend.sync.setToken({ token: token, validate: true });
      haptic('success');
      toast('Яндекс Диск подключён');
    } catch (err) {
      toast(
        'Не удалось сохранить токен Яндекса: ' +
          (err && err.message ? err.message : String(err)),
        'error',
      );
    }
  }

  function openYandexTokenModal() {
    const hasToken = Boolean(state.sync && state.sync.hasToken);
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('cloud') + ' Яндекс Диск</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Токен хранится только на этом устройстве в зашифрованном виде и не попадает в репозиторий. Синхронизация идёт с вашим файлом <b>app:/vault.enc</b>.</div>' +
      '<div class="field"><label for="yandex-client-id">Client ID приложения Яндекс OAuth</label><input id="yandex-client-id" type="text" autocomplete="off" spellcheck="false" value="' +
      esc(yandexClientId()) +
      '"><div class="field-hint">По умолчанию встроен Client ID Круглика; можно указать свой.</div></div>' +
      '<div class="field"><label for="yandex-token">OAuth-токен Яндекс Диска</label><textarea id="yandex-token" rows="3" autocomplete="off" spellcheck="false" placeholder="Вставьте токен, полученный для вашего приложения"></textarea></div>' +
      '<div class="setup-error" id="yandex-error"></div>' +
      '<div class="modal-actions">' +
      (hasToken
        ? '<button type="button" class="btn btn-danger" data-modal-action="yandex-token-clear">Отключить</button>'
        : '') +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="yandex-token-save">' + icon('download') + ' Сохранить токен</button>' +
      '</div>';
    openModal(html);
  }

  async function saveYandexTokenFromModal(btn) {
    const clientEl = modalRoot.querySelector('#yandex-client-id');
    const tokenEl = modalRoot.querySelector('#yandex-token');
    const errEl = modalRoot.querySelector('#yandex-error');
    saveYandexClientId(clientEl ? clientEl.value : '');
    const token = tokenEl ? String(tokenEl.value || '').trim() : '';
    if (errEl) errEl.textContent = '';
    if (!token) {
      if (errEl) errEl.textContent = 'Вставьте OAuth-токен Яндекс Диска';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.sync.setToken({ token: token, validate: true });
      closeModal();
      haptic('success');
      toast('Яндекс Диск подключён');
      await refreshSyncState();
      render();
    } catch (err) {
      if (errEl) {
        errEl.textContent = err && (err.message || err.description) ? err.message || err.description : 'Не удалось проверить токен';
      }
      if (btn) btn.disabled = false;
      haptic('error');
    }
  }

  async function clearYandexToken(btn) {
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.sync.clearToken();
      closeModal();
      haptic('selection');
      toast('Яндекс Диск отключён');
      await refreshSyncState();
      render();
    } catch (err) {
      const errEl = modalRoot.querySelector('#yandex-error');
      if (errEl) errEl.textContent = err && err.message ? err.message : 'Не удалось отключить';
      if (btn) btn.disabled = false;
    }
  }

  function formatBackupSize(size) {
    const n = Number(size);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' КБ';
    return (n / (1024 * 1024)).toFixed(1) + ' МБ';
  }

  async function handleEncryptedImport(filename, content, passphrase) {
    if (
      !vaultSupport() ||
      typeof window.CardMinderBackend.vault.importEncrypted !== 'function'
    ) {
      toast('Импорт зашифрованного сейфа недоступен', 'error');
      return;
    }
    if (state.busy) return;
    state.busy = true;
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    try {
      const input = { content: content };
      if (passphrase) input.passphrase = passphrase;
      const res = await window.CardMinderBackend.vault.importEncrypted(input);
      if (res && res.key_changed) {
        await refreshDeviceUnlockState();
        if (hadDevice) await ensureDeviceUnlockEnabled();
      }
      await syncLocalNotifications();
      markSyncDirty();
      haptic('success');
      toast('Сейф восстановлен из файла: ' + filename);
      await refresh();
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = {
          __importEncrypted: content,
          __importName: filename,
        };
        openSyncPassphraseModal();
        return;
      }
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      await refreshSyncState();
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function openYandexBackupsModal() {
    if (!hasSyncSupport() || state.busy) return;
    state.busy = true;
    try {
      const items = await window.CardMinderBackend.sync.listBackups({});
      const rows = Array.isArray(items) && items.length
        ? items
            .map(function (it) {
              const name = it.name || String(it.path || '').split('/').pop();
              const when = it.created ? formatDateTimeMsk(it.created) + ' МСК' : '';
              const size = formatBackupSize(it.size);
              const path = it.path || 'app:/backups/' + name;
              return (
                '<button type="button" class="btn btn-ghost" style="justify-content:flex-start;text-align:left" data-modal-action="sync-restore-backup" data-path="' +
                esc(path) +
                '">' + icon('archive') + ' <b>' +
                esc(name) +
                '</b>' +
                (when ? ' · ' + esc(when) : '') +
                (size ? ' · ' + esc(size) : '') +
                '</button>'
              );
            })
            .join('')
        : '<div class="field-hint">На Яндекс Диске пока нет резервных копий в app:/backups/.</div>';
      const html =
        '<div class="modal-header"><div class="modal-title">' + icon('archive') + ' Восстановить из бэкапа</div>' +
        '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        '<div class="error-box">Восстановление заменит локальные данные версией из выбранного бэкапа. Текущий облачный <b>app:/vault.enc</b> не изменится до следующей синхронизации (перед загрузкой будет создана ещё одна копия).</div>' +
        '<div class="field-hint">Если бэкап создан с другой парольной фразой, приложение запросит её.</div>' +
        rows +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>';
      openModal(html);
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : 'Не удалось получить список бэкапов'), 'error');
    } finally {
      state.busy = false;
    }
  }

  async function runYandexRestore(path, passphrase) {
    if (!hasSyncSupport() || state.busy) return;
    state.busy = true;
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    try {
      const input = { path: path };
      if (passphrase) input.passphrase = passphrase;
      const res = await window.CardMinderBackend.sync.restoreBackup(input);
      if (res && res.key_changed) {
        await refreshDeviceUnlockState();
        if (hadDevice) await ensureDeviceUnlockEnabled();
      }
      await syncLocalNotifications();
      markSyncDirty();
      haptic('success');
      toast('Сейф восстановлен из бэкапа — нажмите «Синхронизировать», чтобы обновить облако');
      await refresh();
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = { __restorePath: path };
        openSyncPassphraseModal();
        return;
      }
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
    } finally {
      state.busy = false;
      await refreshSyncState();
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  async function logoutYandexFromUi(btn) {
    if (state.busy) return;
    if (
      !window.confirm(
        'Выйти из аккаунта Яндекс Диска? Токен и данные синхронизации будут удалены с этого устройства, синхронизация остановится. Локальный сейф и файл в облаке останутся.',
      )
    ) {
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.sync.clearToken();
      state.sync = null;
      haptic('success');
      toast('Вы вышли из аккаунта Яндекса');
      await refreshSyncState();
      if (!state.vaultGate) render();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : 'Не удалось выйти из аккаунта'), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  function isVaultUnlockedLocal() {
    return Boolean(
      vaultSupport() &&
        !state.vaultGate &&
        state.data &&
        window.CardMinderBackend &&
        window.CardMinderBackend.vault &&
        typeof window.CardMinderBackend.vault.isUnlocked === 'function' &&
        window.CardMinderBackend.vault.isUnlocked(),
    );
  }

  async function autoLockNow(reason) {
    if (!vaultSupport() || state.vaultGate) return;
    try {
      await window.CardMinderBackend.vault.lock();
    } catch (err) {
      debugLog('autoLockNow', err);
    }
    closeModal();
    state.data = null;
    state.deviceUnlock = null;
    state.sync = null;
    state.loading = false;
    state.error = null;
    state.busy = false;
    state.lastActivity = Date.now();
    await openVaultGate();
    toast(
      reason === 'idle'
        ? 'Сейф заблокирован по неактивности'
        : 'Сейф заблокирован (приложение было в фоне)',
    );
  }

  function setupAutoLock() {
    if (state.autoLockBound) return;
    state.autoLockBound = true;
    state.lastActivity = Date.now();
    const touch = function () {
      state.lastActivity = Date.now();
    };
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
      document.addEventListener(ev, touch, { passive: true });
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        state.hiddenAt = Date.now();
        return;
      }
      const away = state.hiddenAt ? Date.now() - state.hiddenAt : 0;
      state.hiddenAt = null;
      state.lastActivity = Date.now();
      if (!isVaultUnlockedLocal()) return;
      if (away >= AUTO_LOCK_BG_MS) {
        autoLockNow('background');
      } else {
        maybeAutoSync();
      }
    });
    setInterval(function () {
      if (!isVaultUnlockedLocal()) return;
      if (state.lastActivity && Date.now() - state.lastActivity >= AUTO_LOCK_IDLE_MS) {
        autoLockNow('idle');
      }
    }, 30000);
  }

  function openSyncSettingsWithHint(hint) {
    closeModal();
    haptic('selection');
    state.tab = 'backup';
    render();
    if (viewEl) viewEl.scrollTop = 0;
    if (hint) toast(hint);
    const targetId = getAppMode() === 'local' ? 'yandex-sync-settings' : 'telegram-sync-settings';
    setTimeout(function () {
      const el = document.getElementById(targetId);
      if (el && typeof el.scrollIntoView === 'function') {
        try {
          el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        } catch (err) {
          el.scrollIntoView();
        }
      }
    }, 40);
  }

  async function handleHeaderSyncClick() {
    if (state.cloudSyncBusy || state.syncBusy || state.busy) return;
    haptic('selection');
    if (getAppMode() === 'local') {
      if (hasSyncSupport()) await refreshSyncState();
      if (!isCloudSyncConfigured()) {
        openSyncSettingsWithHint(
          !hasSyncSupport()
            ? icon('cloud') + 'Разблокируйте локальный сейф, чтобы настроить синхронизацию'
            : icon('cloud') + 'Подключите Яндекс Диск в настройках: «Войти через Яндекс» или «Ввести токен вручную»',
        );
        return;
      }
    } else if (!isCloudSyncConfigured()) {
      const settings = (state.data && state.data.settings) || {};
      openSyncSettingsWithHint(
        !isYandexAutoUploadEnabled(settings)
          ? icon('cloud') + 'Включите «Автовыгрузка на Яндекс Диск» и укажите OAuth-токен в настройках'
          : icon('cloud') + 'Укажите OAuth-токен Яндекс Диска в настройках синхронизации',
      );
      return;
    }
    state.cloudSyncBusy = true;
    updateHeaderSyncButton();
    try {
      if (getAppMode() === 'telegram') {
        const res = await syncYandexBackupNowAction(null, undefined, { silent: true });
        if (res && res.ok) toast('Синхронизация завершена');
      } else {
        const res = await runYandexSync({}, { silent: true });
        if (res && res.ok) toast('Синхронизация завершена');
      }
    } finally {
      state.cloudSyncBusy = false;
      updateHeaderSyncButton();
    }
  }

  async function maybeAutoSync() {
    if (!hasSyncSupport() || state.busy || state.vaultGate) return;
    if (!isVaultUnlockedLocal()) return;
    if (modalRoot && modalRoot.innerHTML.trim()) return;
    const info = state.sync || (await refreshSyncState());
    if (!info || !info.hasToken) return;
    const now = Date.now();
    if (state.lastAutoSyncAt && now - state.lastAutoSyncAt < 60000) return;
    state.lastAutoSyncAt = now;
    await runYandexSync({}, { auto: true });
  }

  function syncConflictTimeMs(value) {
    if (value === null || value === undefined || value === '') return NaN;
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    const ms = Date.parse(String(value));
    return Number.isFinite(ms) ? ms : NaN;
  }

  /**
   * Классы кнопок конфликта синхронизации: более новая версия — зелёная,
   * более старая — оранжевая. Если даты равны/не распознаны — обе нейтральные.
   */
  function syncConflictChoiceClasses(localValue, remoteValue) {
    const localMs = syncConflictTimeMs(localValue);
    const remoteMs = syncConflictTimeMs(remoteValue);
    const neutral = { local: 'btn btn-primary', remote: 'btn btn-primary' };
    if (!Number.isFinite(localMs) || !Number.isFinite(remoteMs) || localMs === remoteMs) {
      return neutral;
    }
    const localNewer = localMs > remoteMs;
    return {
      local: localNewer ? 'btn sync-choice-newer' : 'btn sync-choice-older',
      remote: localNewer ? 'btn sync-choice-older' : 'btn sync-choice-newer',
    };
  }

  function openSyncConflictModal(res) {
    const isBridge = Boolean(res && res.kind === 'telegram_bridge');
    state.syncConflictKind = isBridge ? 'bridge' : 'vault';
    const remote = (res && res.remote) || {};
    const local = (res && res.local) || {};
    const fmtOpt = function (v) {
      return v ? formatDateTimeMsk(v) + ' МСК' : '—';
    };
    const localCards = local.cards != null ? local.cards : '?';
    const remoteCards = remote.cards != null ? remote.cards : '?';
    const localIso = local.updated_at || local.last_synced_at;
    const remoteIso = remote.updated_at || remote.modified;
    const localDate = fmtOpt(localIso);
    const remoteDate = fmtOpt(remoteIso);
    const choiceClasses = syncConflictChoiceClasses(localIso, remoteIso);
    const remoteSize = remote.size != null ? formatBackupSize(remote.size) : '—';
    const html =
      '<div class="modal-header"><div class="modal-title">' +
      (isBridge ? icon('alert') + 'Конфликт синхронизации с Telegram' : icon('alert') + 'Конфликт синхронизации') +
      '</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="error-box">' +
      (isBridge
        ? 'Данные в облаке Telegram и в файле <b>app:/backups/kruglik-tg-sync.json</b> на Яндекс Диске отличаются. Выберите, какую версию оставить.'
        : 'Данные изменились и на этом устройстве, и в облаке. Выберите, какую версию оставить. Перед перезаписью облака автоматически создаётся резервная копия в <b>app:/backups/</b>.') +
      '</div>' +
      '<div class="modal-info">' +
      '<div><b>Локальная версия:</b> карт ' +
      esc(String(localCards)) +
      ' · изменена ' +
      esc(localDate) +
      (local.last_synced_at ? ' · последняя синхронизация ' + esc(fmtOpt(local.last_synced_at)) : '') +
      '</div>' +
      '<div><b>' +
      (isBridge ? 'Версия Telegram на Яндекс Диске:' : 'Облачная версия:') +
      '</b> карт ' +
      esc(String(remoteCards)) +
      ' · изменена ' +
      esc(remoteDate) +
      ' · размер ' +
      esc(remoteSize) +
      (remote.md5 ? ' · md5 ' + esc(String(remote.md5).slice(0, 8)) : '') +
      '</div></div>' +
      '<div class="modal-actions" style="flex-direction:column;align-items:stretch">' +
      '<button type="button" class="' +
      choiceClasses.remote +
      '" data-modal-action="sync-conflict-download">' +
      (isBridge
        ? icon('download') + 'Скачать версию из Telegram-бэкапа (заменить локальные)'
        : icon('download') + 'Скачать из облака (заменить локальные)') +
      '</button>' +
      '<button type="button" class="' +
      choiceClasses.local +
      '" data-modal-action="sync-conflict-upload">' +
      (isBridge
        ? icon('upload') + 'Загрузить локальные данные в Telegram-бэкап'
        : icon('upload') + 'Загрузить мои данные (с бэкапом облака)') +
      '</button>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '</div>';
    openModal(html);
  }

  function openSyncPassphraseModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('lock') + ' Парольная фраза облачного сейфа</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Облачный сейф создан на другом устройстве с другой солью. Введите парольную фразу этого сейфа, чтобы расшифровать его и принять данные.</div>' +
      '<div class="field"><label for="sync-passphrase">Парольная фраза</label><input id="sync-passphrase" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="sync-passphrase-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="sync-passphrase-submit">' + icon('lock') + ' Расшифровать и синхронизировать</button></div>';
    openModal(html);
  }

  async function submitSyncPassphrase(btn) {
    const passEl = modalRoot.querySelector('#sync-passphrase');
    const errEl = modalRoot.querySelector('#sync-passphrase-error');
    const pass = passEl ? String(passEl.value || '') : '';
    if (!pass) {
      if (errEl) errEl.textContent = 'Введите парольную фразу';
      return;
    }
    const baseInput = state.pendingSyncInput || {};
    if (baseInput.__restorePath) {
      const restorePath = baseInput.__restorePath;
      state.pendingSyncInput = null;
      closeModal();
      await runYandexRestore(restorePath, pass);
      return;
    }
    if (baseInput.__importEncrypted) {
      const content = baseInput.__importEncrypted;
      const name = baseInput.__importName || 'backup.enc';
      state.pendingSyncInput = null;
      closeModal();
      await handleEncryptedImport(name, content, pass);
      return;
    }
    const input = Object.assign({}, baseInput, { passphrase: pass });
    state.pendingSyncInput = null;
    closeModal();
    await runYandexSync(input);
  }

  async function runYandexSync(input, opts) {
    if (!hasSyncSupport()) return { ok: false, error: 'NO_SUPPORT' };
    if (state.busy) return { ok: false, busy: true };
    const silent = Boolean(opts && opts.silent);
    state.busy = true;
    state.syncBusy = true;
    updateHeaderSyncButton();
    if (state.tab === 'backup' && !state.vaultGate) render();
    const hadDevice = Boolean(state.deviceUnlock && state.deviceUnlock.enabled);
    const backend = window.CardMinderBackend;
    const bridge =
      backend && backend.telegramBridge && typeof backend.telegramBridge.now === 'function'
        ? backend.telegramBridge
        : null;
    let bridgeRes = null;
    let bridgeLocalChanged = false;
    try {
      if (bridge) {
        bridgeRes = await bridge.now({
          conflictChoice: input && input.bridgeConflictChoice,
        });
        if (bridgeRes && bridgeRes.status === 'conflict') {
          openSyncConflictModal(bridgeRes);
          return { ok: false, conflict: true };
        }
        bridgeLocalChanged = Boolean(
          bridgeRes &&
            (bridgeRes.status === 'downloaded' ||
              bridgeRes.status === 'conflict_resolved_download'),
        );
      }
      const syncInput = Object.assign({}, input || {});
      delete syncInput.bridgeConflictChoice;
      const res = await backend.sync.now(syncInput);
      if (res && res.status === 'conflict') {
        openSyncConflictModal(res);
        return { ok: false, conflict: true };
      }
      const vaultLocalChanged = Boolean(
        res && (res.status === 'downloaded' || res.status === 'conflict_resolved_download'),
      );
      let bridgeAfter = null;
      if (vaultLocalChanged && bridge) {
        bridgeAfter = await bridge.now({});
        if (bridgeAfter && bridgeAfter.status === 'conflict') {
          openSyncConflictModal(bridgeAfter);
          return { ok: false, conflict: true };
        }
        if (
          bridgeAfter &&
          (bridgeAfter.status === 'downloaded' ||
            bridgeAfter.status === 'conflict_resolved_download')
        ) {
          bridgeLocalChanged = true;
        }
      }
      const localDataChanged = bridgeLocalChanged || vaultLocalChanged;
      haptic('success');
      await syncLocalNotifications();
      markSyncCompleted(
        (res && res.last_synced_at) ||
          (bridgeAfter && bridgeAfter.last_synced_at) ||
          (bridgeRes && bridgeRes.last_synced_at) ||
          new Date().toISOString(),
      );
      if (localDataChanged) {
        if (vaultLocalChanged && res.key_changed) {
          await refreshDeviceUnlockState();
          if (hadDevice) await ensureDeviceUnlockEnabled();
        }
        if (!silent) {
          toast(
            bridgeLocalChanged && !vaultLocalChanged
              ? 'Данные обновлены из синхронизации с Telegram'
              : 'Сейф обновлён из облака',
          );
        }
        await refresh();
        return { ok: true, status: localDataChanged ? 'downloaded' : 'up_to_date' };
      } else if (res && (res.status === 'uploaded' || res.status === 'conflict_resolved_upload')) {
        if (!silent) {
          toast(
            res.backup
              ? 'Загружено в Яндекс Диск · бэкап облака создан'
              : 'Загружено в Яндекс Диск',
          );
        }
      } else if (
        (bridgeRes &&
          (bridgeRes.status === 'uploaded' || bridgeRes.status === 'conflict_resolved_upload')) ||
        (bridgeAfter &&
          (bridgeAfter.status === 'uploaded' || bridgeAfter.status === 'conflict_resolved_upload'))
      ) {
        if (!silent) toast('Данные выгружены на Яндекс Диск');
      } else {
        if (!silent) toast('Синхронизировано: изменений нет');
      }
      return { ok: true, status: res && res.status ? res.status : 'up_to_date' };
    } catch (err) {
      if (err && err.code === 'PASSPHRASE_REQUIRED') {
        state.pendingSyncInput = input || {};
        openSyncPassphraseModal();
        return { ok: false, passphraseRequired: true };
      }
      if (err && err.code === 'AUTH') {
        haptic('error');
        toast('Токен Яндекс Диска недействителен — переподключите аккаунт', 'error');
        if (!modalRoot || !modalRoot.innerHTML.trim()) openYandexTokenModal();
        return { ok: false, auth: true };
      }
      if (
        opts &&
        opts.auto &&
        err &&
        (err.code === 'NETWORK' || err.code === 'SERVER' || err.code === 'RATE_LIMIT')
      ) {
        console.warn('auto sync failed', err);
        return { ok: false, error: err };
      }
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      return { ok: false, error: err };
    } finally {
      state.busy = false;
      state.syncBusy = false;
      await refreshSyncState();
      updateHeaderSyncButton();
      if (state.tab === 'backup' && !state.vaultGate) render();
    }
  }

  function syncBadgeInfo(info, busy) {
    if (busy) {
      return { state: 'busy', label: 'Синхронизация…', detail: 'идёт обмен с Яндекс Диском' };
    }
    if (!info || !info.hasToken) {
      return { state: 'idle', label: 'Не подключено', detail: 'войдите через Яндекс или введите токен' };
    }
    const meta = info.meta || {};
    const when = meta.last_synced_at
      ? formatDateTimeMsk(meta.last_synced_at) + ' МСК'
      : '';
    if (!info.synced_once && !meta.last_synced_at) {
      return { state: 'pending', label: 'Ожидает первой синхронизации', detail: 'нажмите «Синхронизировать»' };
    }
    if (info.local_changed) {
      return {
        state: 'dirty',
        label: 'Есть локальные изменения',
        detail: 'не отправлены в облако' + (when ? ' · последняя синхронизация ' + when : ''),
      };
    }
    return {
      state: 'ok',
      label: 'Синхронизировано',
      detail: when ? 'последняя синхронизация ' + when : 'изменений нет',
    };
  }

  function openExternalUrl(url) {
    const tg = getTg();
    if (ANDROID_BRIDGE && typeof ANDROID_BRIDGE.openExternalUrl === 'function') {
      try {
        ANDROID_BRIDGE.openExternalUrl(url);
        return 'external';
      } catch (err) {
        debugLog('openExternalUrl.android', err);
      }
    }
    if (tg && isTelegramMiniApp(tg) && typeof tg.openLink === 'function') {
      try {
        tg.openLink(url);
        return 'external';
      } catch (err) {
        debugLog('openExternalUrl.tg', err);
      }
    }
    let popup = null;
    try {
      popup = window.open(url, 'cardminder-external', 'width=520,height=720');
    } catch (err) {
      popup = null;
    }
    if (popup) return 'popup';
    window.location.href = url;
    return 'redirect';
  }

  // Добровольная поддержка проекта: открывает DONATE_URL в подходящем окружении.
  // Telegram — во внешнем браузере (СБП/T-Pay), APK — через мост, PWA — новая вкладка.
  function openDonateLink(url = DONATE_URL) {
    const target = url || DONATE_URL;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast('Для перехода на страницу поддержки нужен интернет', 'error');
      return 'offline';
    }
    const tgApp = window.Telegram && window.Telegram.WebApp;
    if (tgApp && typeof tgApp.openLink === 'function') {
      try {
        tgApp.openLink(target, { try_instant_view: false });
        return 'telegram';
      } catch (err) {
        debugLog('openDonateLink.tg', err);
      }
    }
    const androidBridge = window.CardMinderAndroid;
    if (androidBridge && typeof androidBridge.openExternalUrl === 'function') {
      try {
        androidBridge.openExternalUrl(target);
        return 'android';
      } catch (err) {
        debugLog('openDonateLink.android', err);
      }
    }
    let popup = null;
    try {
      popup = window.open(target, '_blank', 'noopener,noreferrer');
    } catch (err) {
      debugLog('openDonateLink.open', err);
      popup = null;
    }
    if (popup) return 'popup';
    try {
      window.location.href = target;
      return 'redirect';
    } catch (err) {
      debugLog('openDonateLink.location', err);
      toast('Не удалось открыть страницу поддержки', 'error');
      return 'error';
    }
  }

  function hasYandexBackupToken() {
    const settings = state.data && state.data.settings;
    if (!settings || typeof settings !== 'object') return false;
    if (settings.yandex_backup_token_set === true) return true;
    return (
      typeof settings.yandex_backup_token === 'string' &&
      Boolean(settings.yandex_backup_token.trim())
    );
  }

  function isYandexAutoUploadEnabled(settings) {
    if (settings && typeof settings.yandex_auto_upload === 'boolean') {
      return settings.yandex_auto_upload;
    }
    return Boolean(settings && settings.yandex_backup_mode === 'yandex_disk');
  }

  function renderTelegramSyncHtml() {
    if (getAppMode() === 'local') return '';
    const settings = (state.data && state.data.settings) || {};
    const yandexAutoUpload = isYandexAutoUploadEnabled(settings);
    const hasToken = hasYandexBackupToken();
    const lastSync =
      settings.yandex_backup_last_sync && typeof settings.yandex_backup_last_sync === 'object'
        ? settings.yandex_backup_last_sync
        : null;
    let lastSyncText = 'ещё не синхронизировалось';
    if (lastSync && lastSync.at) {
      const when = formatDateTimeMsk(lastSync.at);
      lastSyncText =
        (when || String(lastSync.at)) +
        ' • ' +
        (lastSync.ok ? 'OK' : 'Ошибка' + (lastSync.error ? ': ' + lastSync.error : ''));
    } else if (lastSync && lastSync.ok === false && lastSync.error) {
      lastSyncText = 'Ошибка: ' + lastSync.error;
    }
    const autoBackupEnabled = settings.tg_auto_backup !== false;
    const disabled = state.busy ? ' disabled' : '';
    return (
      '<div class="section-card" id="telegram-sync-settings">' +
      '<div class="section-title">' + icon('cloud') + ' Синхронизация и бэкапы</div>' +
      '<div class="field-hint">Данные хранятся в облаке Telegram Mini App и доступны на всех ваших устройствах внутри Telegram. Каналы резервного копирования ниже работают независимо: можно включить оба, один или ни одного.</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="tg-auto-backup"' +
      (autoBackupEnabled ? ' checked' : '') +
      '><label for="tg-auto-backup">Автоматический бэкап в чат Telegram</label></div>' +
      '<div class="field-hint" id="tg-auto-backup-hint">Резервная копия JSON приходит в чат с ботом по понедельникам в 11:00 МСК.</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="yandex-auto-upload"' +
      (yandexAutoUpload ? ' checked' : '') +
      '><label for="yandex-auto-upload">Автовыгрузка на Яндекс Диск</label></div>' +
      '<div class="field-hint" id="yandex-auto-upload-hint">Сервер бота автоматически сохраняет JSON-бэкап на Яндекс Диск (Приложения/CardMinder/backups/kruglik-tg-sync.json) при фоновом запуске и по кнопке.</div>' +
      (yandexAutoUpload
        ? '<div class="yandex-backup-box">' +
          '<div class="field-hint">Токен хранится в настройках владельца, не возвращается в интерфейс и не попадает в JSON-бэкап.</div>' +
          '<button type="button" class="btn btn-ghost yandex-token-link" data-action="open-yandex-token-link">Получить OAuth-токен Яндекс Диска</button>' +
          '<div class="field"><label for="yandex-backup-token">OAuth-токен Яндекс Диска</label><input id="yandex-backup-token" type="password" autocomplete="off" spellcheck="false" placeholder="' +
          (hasToken ? '•••••••• (токен сохранён)' : 'Вставьте OAuth-токен Яндекс Диска') +
          '"></div>' +
          '<div class="field-hint">Статус токена: <b>' +
          (hasToken ? 'токен задан' : 'токен не задан') +
          '</b>. Токен не возвращается в интерфейс и не включается в резервную копию.</div>' +
          '<div class="yandex-backup-actions">' +
          '<button type="button" class="btn btn-primary" data-action="save-yandex-backup-token"' +
          disabled +
          '>' + icon('download') + ' Сохранить токен</button>' +
          (hasToken
            ? '<button type="button" class="btn btn-ghost danger" data-action="clear-yandex-backup-token"' +
              disabled +
              '>Очистить</button>'
            : '') +
          '<button type="button" class="btn btn-primary" data-action="sync-yandex-backup-now"' +
          (state.busy || !hasToken ? ' disabled' : '') +
          '>' + icon('refresh') + ' Синхронизировать</button>' +
          '</div>' +
          '<div class="field-hint yandex-backup-status">Последняя синхронизация: <b>' +
          esc(lastSyncText) +
          '</b></div>' +
          '</div>'
        : hasToken
          ? '<div class="field-hint" id="yandex-token-kept-hint">Сохранённый токен Яндекс Диска не удалён — он снова понадобится при включении автовыгрузки.</div>'
          : '') +
      '</div>'
    );
  }

  function renderYandexSyncHtml() {
    if (!hasSyncSupport()) return '';
    const info = state.sync || {};
    const meta = info.meta || {};
    const hasToken = Boolean(info.hasToken);
    const lastSync = meta.last_synced_at
      ? formatDateTimeMsk(meta.last_synced_at) + ' МСК'
      : 'ещё не синхронизировалось';
    const badge = syncBadgeInfo(info, state.syncBusy);
    return (
      '<div class="section-card" id="yandex-sync-settings">' +
      '<div class="section-title">' + icon('cloud') + ' Яндекс Диск</div>' +
      '<div class="field-hint">Синхронизация напрямую с вашим Яндекс Диском: <b>app:/vault.enc</b>, резервные копии — <b>app:/backups/</b>. Токен хранится только на устройстве в зашифрованном виде.</div>' +
      '<div class="sync-status sync-' +
      esc(badge.state) +
      '" role="status" aria-live="polite"><span class="sync-dot" aria-hidden="true"></span><span><b>' +
      esc(badge.label) +
      '</b>' +
      (badge.detail ? ' <span class="sync-detail">· ' + esc(badge.detail) + '</span>' : '') +
      '</span></div>' +
      (hasToken
        ? '<div class="field-hint">Статус: <b>подключено</b><br>Последняя синхронизация: ' +
          esc(lastSync) +
          '</div>' +
          '<button type="button" class="btn btn-primary" data-action="yandex-sync-now"' +
          (state.syncBusy ? ' disabled' : '') +
          '>' +
          (state.syncBusy ? icon('clock') + 'Синхронизация…' : icon('refresh') + 'Синхронизировать') +
          '</button>' +
          '<button type="button" class="btn btn-ghost" data-action="yandex-backups"' +
          (state.syncBusy ? ' disabled' : '') +
          '>' + icon('archive') + ' Восстановить из бэкапа</button>' +
          '<button type="button" class="btn btn-ghost" data-action="yandex-token-modal">' + icon('settings') + ' Токен / настройки</button>' +
          '<button type="button" class="btn btn-ghost danger" data-action="yandex-logout">' + icon('logout') + ' Выйти из аккаунта Яндекса</button>'
        : '<div class="field-hint">Статус: <b>не подключено</b></div>' +
          '<button type="button" class="btn btn-primary" data-action="yandex-oauth">' + icon('lock') + ' Войти через Яндекс</button>' +
          '<button type="button" class="btn btn-ghost" data-action="yandex-token-modal">' + icon('edit') + ' Ввести токен вручную</button>') +
      '</div>'
    );
  }

  function maybeOpenDeepLink() {
    if (state.deepLinkHandled || !state.data) return;
    state.deepLinkHandled = true;
    try {
      const hash = String(window.location.hash || '').toLowerCase();
      if (hash === '#timeline' || hash.indexOf('#timeline&') === 0) {
        openTimelineFromPush();
        return;
      }
      const params = new URLSearchParams(window.location.search || '');
      let cardId = Number(params.get('card'));
      let mode = params.get('pay') === 'partial' ? 'partial' : 'full';
      if (!Number.isFinite(cardId) || cardId <= 0) {
      const tg = getTg();
      const start = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param;
        const m = /^pay_(\d+)(_partial)?$/.exec(String(start || ''));
        if (m) {
          cardId = Number(m[1]);
          if (m[2]) mode = 'partial';
        }
      }
      if (Number.isFinite(cardId) && cardId > 0 && getCard(cardId)) {
        openPayModal(cardId, { mode: mode });
      }
    } catch (err) {
      console.warn('deep link warning', err);
    }
  }

  function switchTab(tab) {
    if (state.tab === tab) return;
    state.tab = tab;
    haptic('selection');
    closeModal();
    render();
    if (viewEl) viewEl.scrollTop = 0;
  }

  return {
    hasSyncSupport: hasSyncSupport,
    yandexClientId: yandexClientId,
    saveYandexClientId: saveYandexClientId,
    yandexRedirectUri: yandexRedirectUri,
    startYandexOAuth: startYandexOAuth,
    refreshSyncState: refreshSyncState,
    processPendingOAuth: processPendingOAuth,
    openYandexTokenModal: openYandexTokenModal,
    saveYandexTokenFromModal: saveYandexTokenFromModal,
    clearYandexToken: clearYandexToken,
    formatBackupSize: formatBackupSize,
    handleEncryptedImport: handleEncryptedImport,
    openYandexBackupsModal: openYandexBackupsModal,
    runYandexRestore: runYandexRestore,
    logoutYandexFromUi: logoutYandexFromUi,
    isVaultUnlockedLocal: isVaultUnlockedLocal,
    autoLockNow: autoLockNow,
    setupAutoLock: setupAutoLock,
    openSyncSettingsWithHint: openSyncSettingsWithHint,
    handleHeaderSyncClick: handleHeaderSyncClick,
    maybeAutoSync: maybeAutoSync,
    syncConflictTimeMs: syncConflictTimeMs,
    syncConflictChoiceClasses: syncConflictChoiceClasses,
    openSyncConflictModal: openSyncConflictModal,
    openSyncPassphraseModal: openSyncPassphraseModal,
    submitSyncPassphrase: submitSyncPassphrase,
    runYandexSync: runYandexSync,
    syncBadgeInfo: syncBadgeInfo,
    openExternalUrl: openExternalUrl,
    openDonateLink: openDonateLink,
    hasYandexBackupToken: hasYandexBackupToken,
    isYandexAutoUploadEnabled: isYandexAutoUploadEnabled,
    renderTelegramSyncHtml: renderTelegramSyncHtml,
    renderYandexSyncHtml: renderYandexSyncHtml,
    maybeOpenDeepLink: maybeOpenDeepLink,
    switchTab: switchTab,
  };
}
