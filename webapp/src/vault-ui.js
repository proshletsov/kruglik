// Криптосейф UI: экраны создания/разблокировки/повреждения, смена парольной
// фразы, восстановление на новом устройстве, локальный сброс и автоблокировка.
// Модуль не импортирует main.js: state, DOM-узлы и UI/backend-коллбэки
// передаются через init-объект createVaultUiController().

import { AUTO_LOCK_BG_MS, AUTO_LOCK_IDLE_MS, NEW_DEVICE_OAUTH_FLAG } from './constants.js';
import { esc, formatDateTimeMsk } from './format.js';
import { icon } from './icons.js';
import { isTelegramMiniApp } from './telegram.js';

export function createVaultUiController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const viewEl = opts.viewEl || null;
  const modalRoot = opts.modalRoot || null;
  const toast = typeof opts.toast === 'function' ? opts.toast : function () {};
  const haptic = typeof opts.haptic === 'function' ? opts.haptic : function () {};
  const debugLog = typeof opts.debugLog === 'function' ? opts.debugLog : function () {};
  const openModal = typeof opts.openModal === 'function' ? opts.openModal : function () {};
  const closeModal = typeof opts.closeModal === 'function' ? opts.closeModal : function () {};
  const setAppModeUi =
    typeof opts.setAppModeUi === 'function' ? opts.setAppModeUi : function () {};
  const privateModeBannerHtml =
    typeof opts.privateModeBannerHtml === 'function'
      ? opts.privateModeBannerHtml
      : function () { return ''; };
  const getAppMode =
    typeof opts.getAppMode === 'function' ? opts.getAppMode : function () { return 'telegram'; };
  const getTg = typeof opts.getTg === 'function' ? opts.getTg : function () { return null; };
  const refresh =
    typeof opts.refresh === 'function' ? opts.refresh : function () { return Promise.resolve(); };
  const render = typeof opts.render === 'function' ? opts.render : function () {};
  const clearLegacyStateCache =
    typeof opts.clearLegacyStateCache === 'function'
      ? opts.clearLegacyStateCache
      : function () {};
  const ensureLocalBackend =
    typeof opts.ensureLocalBackend === 'function'
      ? opts.ensureLocalBackend
      : function () { return Promise.resolve(); };
  const consumePendingOAuth =
    typeof opts.consumePendingOAuth === 'function'
      ? opts.consumePendingOAuth
      : function () { return { token: null, error: null }; };
  const formatBackupSize =
    typeof opts.formatBackupSize === 'function' ? opts.formatBackupSize : function () { return ''; };
  const processPendingOAuth =
    typeof opts.processPendingOAuth === 'function'
      ? opts.processPendingOAuth
      : function () { return Promise.resolve(); };
  const maybeAutoSync =
    typeof opts.maybeAutoSync === 'function'
      ? opts.maybeAutoSync
      : function () { return Promise.resolve(); };
  const paymentsViewStorageKey = opts.paymentsViewStorageKey || 'cardminder_payments_view';
  const syncDirtyStorageKey = opts.syncDirtyStorageKey || 'cardminder_sync_dirty_v1';
  const syncLastAtStorageKey = opts.syncLastAtStorageKey || 'cardminder_sync_last_at_v1';

  function passphraseStrength(value) {
    const s = String(value || '');
    if (!s) return { score: 0, label: '', color: '' };
    let classes = 0;
    if (/[a-zа-яё]/.test(s)) classes++;
    if (/[A-ZА-ЯЁ]/.test(s)) classes++;
    if (/\d/.test(s)) classes++;
    if (/[^A-Za-zА-Яа-яЁё0-9]/.test(s)) classes++;
    let score = 0;
    if (s.length >= 8) score = 1;
    if (s.length >= 12 && classes >= 2) score = 2;
    if (s.length >= 16 && classes >= 3) score = 3;
    if (s.length >= 24 && classes >= 2) score = Math.max(score, 3);
    if (s.length >= 20 && classes >= 4) score = 4;
    const labels = ['Очень слабая', 'Слабая', 'Средняя', 'Хорошая', 'Надёжная'];
    const colors = [
      'var(--red-text)',
      'var(--red-text)',
      'var(--yellow-text)',
      'var(--green-text)',
      'var(--green-text)',
    ];
    return { score: score, label: labels[score], color: colors[score] };
  }

  function updatePassphraseStrength(inputId, targetId) {
    try {
      const input = document.getElementById(inputId);
      const target = document.getElementById(targetId);
      if (!input || !target) return;
      const st = passphraseStrength(input.value);
      if (!st.label) {
        target.textContent = 'Надёжность фразы: — (минимум 8 символов)';
        target.style.color = '';
        return;
      }
      target.textContent = 'Надёжность фразы: ' + st.label;
      target.style.color = st.color;
    } catch (err) {
      debugLog('updatePassphraseStrength', err);
    }
  }

  function vaultSupport() {
    return Boolean(
      getAppMode() === 'local' &&
        window.CardMinderBackend &&
        window.CardMinderBackend.vault &&
        typeof window.CardMinderBackend.vault.status === 'function',
    );
  }

  function setVaultError(errorText) {
    const el = document.getElementById('vault-error');
    if (el) el.textContent = errorText || '';
  }

  function deviceUnlockMethodLabel(method) {
    if (method === 'webauthn-prf') return 'Face ID / отпечаток';
    if (method === 'android-biometric') return 'экранная блокировка / биометрия';
    if (method === 'android-keystore') return 'Android Keystore';
    if (method === 'indexeddb-key') return 'ключ устройства';
    return 'быстрый вход';
  }

  async function refreshDeviceUnlockState() {
    if (
      !vaultSupport() ||
      !window.CardMinderBackend.vault ||
      typeof window.CardMinderBackend.vault.deviceUnlockStatus !== 'function'
    ) {
      state.deviceUnlock = null;
      state.passwordlessUnlock = null;
      return null;
    }
    try {
      state.deviceUnlock = await window.CardMinderBackend.vault.deviceUnlockStatus();
    } catch (err) {
      state.deviceUnlock = null;
    }
    try {
      if (typeof window.CardMinderBackend.vault.passwordlessUnlockStatus === 'function') {
        state.passwordlessUnlock =
          await window.CardMinderBackend.vault.passwordlessUnlockStatus();
      } else {
        state.passwordlessUnlock = null;
      }
    } catch (err) {
      state.passwordlessUnlock = null;
    }
    return state.deviceUnlock;
  }

  async function ensureDeviceUnlockEnabled() {
    if (
      !vaultSupport() ||
      !window.CardMinderBackend.vault ||
      typeof window.CardMinderBackend.vault.enableDeviceUnlock !== 'function'
    ) {
      return null;
    }
    try {
      const status = await refreshDeviceUnlockState();
      if (status && status.enabled) return status;
      if (status && status.supported === false) return status;
      await window.CardMinderBackend.vault.enableDeviceUnlock();
      return await refreshDeviceUnlockState();
    } catch (err) {
      console.warn('enableDeviceUnlock failed', err);
      return refreshDeviceUnlockState();
    }
  }

  // Открыто в Telegram WebView (есть iOS-мост или платформа Telegram), но без
  // валидного initData: локальное хранилище WebView может быть изолировано от PWA.
  function isTelegramWebViewWithoutInitData() {
    try {
      if (window.TelegramWebviewProxy) return true;
      const tg = getTg();
      if (tg && String(tg.platform || '') && !isTelegramMiniApp(tg)) return true;
    } catch (err) {
      /* ignore */
    }
    return false;
  }

  function showVaultSetupScreen(isLegacy, errorText) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    const title = isLegacy ? 'Защитите данные' : 'Создайте сейф';
    const isolatedHint = isTelegramWebViewWithoutInitData()
      ? '<div class="field-hint">' + icon('alert') + ' Круглик открыт во встроенном браузере Telegram без привязки к аккаунту — локальный сейф здесь может не сохраняться между запусками. Для надёжного хранения установите Круглик на экран «Домой» (PWA) или откройте Mini App из меню бота.</div>'
      : '';
    const subtitle = isLegacy
      ? 'Найдены локальные данные в старом формате. Задайте парольную фразу — они будут зашифрованы на этом устройстве.'
      : 'Данные на устройстве будут зашифрованы; ключ берётся из вашей парольной фразы.';
    const html =
      '<div class="setup-screen">' +
      '<div class="setup-hero"><div class="setup-logo">' + icon('lock') + '</div><div class="setup-title">' +
      title +
      '</div><div class="setup-subtitle">' +
      subtitle +
      '</div></div>' +
      isolatedHint +
      privateModeBannerHtml() +
      '<div class="section-card setup-option">' +
      '<div class="field"><label for="vault-pass">Парольная фраза</label><input id="vault-pass" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" minlength="8" placeholder="не короче 8 символов"></div>' +
      '<div class="field"><label for="vault-pass2">Повторите парольную фразу</label><input id="vault-pass2" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="ещё раз"></div>' +
      '<div class="checkbox-row"><input type="checkbox" id="vault-passwordless"><label for="vault-passwordless">Не запрашивать пароль на этом устройстве</label></div>' +
      '<div class="field-hint">Парольная фраза всё равно понадобится для восстановления из облака в Telegram или при переносе на новое устройство.</div>' +
      '<div class="error-box">' + icon('alert') + ' <b>Восстановить забытую парольную фразу невозможно.</b> Мы её не храним и не можем сбросить. Если забыть фразу, данные на устройстве и в облаке не расшифровать — останется только начать с нового сейфа или импортировать старый JSON-бэкап.</div>' +
      '<div class="field-hint">' + icon('info') + ' Сразу сохраните фразу в менеджере паролей (например, «Google Пароли» или «Пароли» на iPhone) или другом надёжном месте.</div>' +
      '<div class="field-hint" id="vault-strength">Надёжность фразы: — (минимум 8 символов)</div>' +
      '<div class="field-hint">Вход по Face ID / отпечатку (Face ID / Touch ID / WebAuthn / Android Keystore) можно включить в «Настройки» → «Безопасность и доступ».</div>' +
      '<div class="setup-error" id="vault-error">' +
      esc(errorText || '') +
      '</div>' +
      '<button type="button" class="btn btn-primary" data-action="vault-create">' + icon('lock') + ' Создать зашифрованный сейф</button>' +
      '</div>' +
      (!isLegacy
        ? '<div class="section-card setup-option">' +
          '<div class="setup-option-title">' + icon('cloud') + ' Уже есть сейф в Яндекс Диске?</div>' +
          '<div class="field-hint">На новом устройстве восстановите зашифрованный сейф <b>app:/vault.enc</b> из облака — понадобится только парольная фраза. Создавать новый локальный сейф не нужно.</div>' +
          '<button type="button" class="btn btn-ghost" data-action="vault-new-device-restore">' + icon('cloud') + ' Восстановить с Яндекс Диска</button>' +
          '</div>'
        : '') +
      '</div>';
    if (viewEl) viewEl.innerHTML = html;
    const passInput = document.getElementById('vault-pass');
    if (passInput) {
      passInput.addEventListener('input', function () {
        updatePassphraseStrength('vault-pass', 'vault-strength');
      });
    }
    if (viewEl) viewEl.scrollTop = 0;
  }

  function openNewDeviceRestoreModal(errorText) {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('cloud') + ' Восстановление с Яндекс Диска</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">На новом устройстве скачайте зашифрованный сейф <b>app:/vault.enc</b> и расшифруйте его парольной фразой. Локальный сейф будет создан из облачного файла.</div>' +
      '<button type="button" class="btn btn-primary" data-modal-action="new-device-oauth">' + icon('lock') + ' Войти через Яндекс</button>' +
      '<div class="field-hint" style="text-align:center">или вставьте токен вручную</div>' +
      '<div class="field"><label for="new-device-token">OAuth-токен Яндекс Диска</label><textarea id="new-device-token" rows="3" autocomplete="off" spellcheck="false" placeholder="Вставьте токен, полученный для вашего приложения"></textarea></div>' +
      '<div class="setup-error" id="new-device-error">' +
      esc(errorText || '') +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="new-device-download">' + icon('download') + ' Скачать сейф</button></div>';
    openModal(html);
  }

  function openNewDevicePassphraseModal() {
    const meta = (state.newDeviceRestore && state.newDeviceRestore.meta) || {};
    const parts = [];
    if (meta.modified) parts.push(formatDateTimeMsk(meta.modified) + ' МСК');
    if (meta.size != null) parts.push(formatBackupSize(meta.size));
    const info = parts.filter(Boolean).join(' · ');
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('lock') + ' Фраза облачного сейфа</div>' +
      '<button type="button" class="modal-close" data-modal-action="new-device-cancel" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="modal-info"><div>Файл: <b>app:/vault.enc</b>' +
      (info ? ' · ' + esc(info) : '') +
      '</div></div>' +
      '<div class="field-hint">Введите парольную фразу, которой этот сейф был создан на другом устройстве. После расшифровки он станет локальным сейфом на этом устройстве.</div>' +
      '<div class="field"><label for="new-device-pass">Парольная фраза</label><input id="new-device-pass" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="new-device-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="new-device-cancel">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="new-device-restore">' + icon('lock') + ' Расшифровать и восстановить</button></div>';
    openModal(html);
  }

  async function runNewDeviceDownload(token, btn) {
    const value = String(token || '').trim();
    const errEl = modalRoot ? modalRoot.querySelector('#new-device-error') : null;
    if (errEl) errEl.textContent = '';
    if (!value) {
      if (errEl) errEl.textContent = 'Введите OAuth-токен Яндекс Диска';
      else toast('Введите OAuth-токен Яндекс Диска', 'error');
      return;
    }
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      const prep = await window.CardMinderBackend.sync.prepareNewDevice({ token: value });
      state.newDeviceRestore = { meta: prep && prep.meta ? prep.meta : {} };
      openNewDevicePassphraseModal();
    } catch (err) {
      const msg =
        err && (err.message || err.description)
          ? err.message || err.description
          : 'Не удалось скачать сейф из Яндекс Диска';
      haptic('error');
      if (modalRoot && modalRoot.querySelector('#new-device-error')) {
        const el = modalRoot.querySelector('#new-device-error');
        if (el) el.textContent = msg;
        if (btn) btn.disabled = false;
      } else {
        openNewDeviceRestoreModal(msg);
      }
    } finally {
      state.busy = false;
    }
  }

  async function runNewDeviceRestore(btn) {
    if (!vaultSupport() || state.busy) return;
    const passEl = modalRoot.querySelector('#new-device-pass');
    const errEl = modalRoot.querySelector('#new-device-error');
    const pass = passEl ? String(passEl.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (!pass) {
      if (errEl) errEl.textContent = 'Введите парольную фразу';
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.restoreNewDevice({ passphrase: pass });
      if (passEl) passEl.value = '';
      state.newDeviceRestore = null;
      closeModal();
      haptic('success');
      await refreshDeviceUnlockState();
      await onVaultUnlocked();
      toast('Сейф восстановлен из Яндекс Диска');
    } catch (err) {
      const msg =
        err && (err.message || err.description)
          ? err.message || err.description
          : 'Не удалось восстановить сейф';
      if (errEl) errEl.textContent = msg;
      else toast('' + msg, 'error');
      if (passEl) passEl.value = '';
      haptic('error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function maybeResumeNewDeviceRestore() {
    let flag = false;
    try {
      flag = sessionStorage.getItem(NEW_DEVICE_OAUTH_FLAG) === '1';
    } catch (err) {
      flag = false;
    }
    if (!flag) return false;
    try {
      sessionStorage.removeItem(NEW_DEVICE_OAUTH_FLAG);
    } catch (err) {
      debugLog('maybeResumeNewDeviceRestore', err);
    }
    const pending = consumePendingOAuth();
    if (pending && pending.error) {
      openNewDeviceRestoreModal('Ошибка Яндекс OAuth: ' + pending.error);
      return true;
    }
    if (!pending || !pending.token) {
      openNewDeviceRestoreModal('Яндекс OAuth не вернул токен — попробуйте снова');
      return true;
    }
    await runNewDeviceDownload(pending.token, null);
    return true;
  }

  function showVaultUnlockScreen(errorText, deviceInfo) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    const hasDevice = Boolean(deviceInfo && deviceInfo.enabled);
    const deviceBlock = hasDevice
      ? '<button type="button" class="btn btn-primary" data-action="vault-device-unlock">' + icon('lock') + ' Быстрый вход (' +
        esc(deviceUnlockMethodLabel(deviceInfo.method)) +
        ')</button><div class="field-hint" style="text-align:center">или введите парольную фразу</div>'
      : '';
    const html =
      '<div class="setup-screen">' +
      '<div class="setup-hero"><div class="setup-logo">' + icon('lock') + '</div><div class="setup-title">Сейф заблокирован</div><div class="setup-subtitle">' +
      (hasDevice
        ? 'Разблокируйте быстрым входом или введите парольную фразу.'
        : 'Введите парольную фразу, чтобы расшифровать данные на этом устройстве.') +
      '</div></div>' +
      privateModeBannerHtml() +
      '<div class="section-card setup-option">' +
      deviceBlock +
      '<div class="field"><label for="vault-pass">Парольная фраза</label><input id="vault-pass" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" placeholder="парольная фраза"></div>' +
      '<div class="setup-error" id="vault-error">' +
      esc(errorText || '') +
      '</div>' +
      '<button type="button" class="btn ' +
      (hasDevice ? 'btn-ghost' : 'btn-primary') +
      '" data-action="vault-unlock">' + icon('lock') + ' Разблокировать</button>' +
      '<button type="button" class="btn btn-ghost" data-action="vault-forgot">Забыли парольную фразу?</button>' +
      '</div>' +
      '</div>';
    if (viewEl) viewEl.innerHTML = html;
    if (viewEl) viewEl.scrollTop = 0;
  }

  function showVaultCorruptScreen(errorText) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    const html =
      '<div class="setup-screen">' +
      '<div class="setup-hero"><div class="setup-logo">' + icon('alert') + '</div><div class="setup-title">Сейф повреждён</div><div class="setup-subtitle">Не удалось прочитать зашифрованное хранилище на этом устройстве.</div></div>' +
      privateModeBannerHtml() +
      '<div class="section-card setup-option">' +
      '<div class="setup-error">' +
      esc(errorText || 'Файл сейфа повреждён или имеет неизвестный формат. Восстановите данные из JSON-бэкапа после сброса.') +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-action="vault-reload">Обновить</button>' +
      '</div>' +
      '</div>';
    if (viewEl) viewEl.innerHTML = html;
    if (viewEl) viewEl.scrollTop = 0;
  }

  function showVaultRecoveryScreen(step) {
    state.vaultGate = true;
    state.setup = true;
    state.loading = false;
    setAppModeUi();
    let html;
    if (step === 'confirm') {
      html =
        '<div class="setup-screen">' +
        '<div class="setup-hero"><div class="setup-logo">' + icon('alert') + '</div><div class="setup-title">Сбросить локальный сейф?</div></div>' +
        '<div class="section-card setup-option">' +
        '<div class="error-box">Это действие необратимо. На этом устройстве будут удалены зашифрованный сейф, сохранённый быстрый вход, локальный токен Яндекс Диска и кэш. Облачный файл <b>app:/vault.enc</b> не удаляется, но открыть его без старой парольной фразы нельзя.</div>' +
        '<div class="field-hint">После сброса вы сможете создать новую парольную фразу и при необходимости импортировать старый JSON-бэкап в «Настройки» → «Восстановить из JSON / .enc».</div>' +
        '<div class="setup-error" id="vault-error"></div>' +
        '<button type="button" class="btn btn-ghost" data-action="vault-forgot">← Отмена</button>' +
        '<button type="button" class="btn btn-danger" data-action="vault-reset-do">' + icon('trash') + ' Да, удалить локальные данные</button>' +
        '</div>' +
        '</div>';
    } else {
      html =
        '<div class="setup-screen">' +
        '<div class="setup-hero"><div class="setup-logo">' + icon('alert') + '</div><div class="setup-title">Восстановление доступа</div><div class="setup-subtitle">Парольная фраза не хранится — восстановить её невозможно.</div></div>' +
        '<div class="section-card setup-option">' +
        '<div class="error-box">Без парольной фразы зашифрованные данные (локальные и облачные) расшифровать нельзя. Если доступен быстрый вход (Face ID / Android Keystore / ключ устройства), вернитесь и используйте его — затем новую фразу можно задать в «Настройки» → «Безопасность и доступ».</div>' +
        '<div class="field-hint">Если быстрый вход недоступен, единственный вариант на этом устройстве — сбросить локальный сейф и создать новый с новой фразой. Локальные карты и настройки будут удалены; старый JSON-бэкап можно импортировать после сброса.</div>' +
        '<button type="button" class="btn btn-primary" data-action="vault-back-unlock">← Вернуться к разблокировке</button>' +
        '<button type="button" class="btn btn-ghost danger" data-action="vault-reset-confirm">' + icon('trash') + ' Сбросить локальный сейф</button>' +
        '</div>' +
        '</div>';
    }
    if (viewEl) viewEl.innerHTML = html;
    if (viewEl) viewEl.scrollTop = 0;
  }

  async function resetVaultFromUi(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Сброс…';
    }
    try {
      await window.CardMinderBackend.vault.reset();
      closeModal();
      state.data = null;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.deviceUnlock = null;
      state.sync = null;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      try {
        clearLegacyStateCache();
      } catch (err) {
        debugLog('resetVaultFromUi', err);
      }
      haptic('success');
      await openVaultGate();
      toast('Локальный сейф сброшен — создайте новую фразу');
    } catch (err) {
      const el = document.getElementById('vault-error');
      if (el) el.textContent = err && err.message ? err.message : 'Не удалось сбросить сейф';
      haptic('error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Да, удалить локальные данные';
      }
    } finally {
      state.busy = false;
    }
  }

  async function openVaultGate(autoDeviceUnlock) {
    if (autoDeviceUnlock === undefined) autoDeviceUnlock = true;
    if (!vaultSupport()) return false;
    state.vaultGate = true;
    state.setup = true;
    setAppModeUi();
    let status = 'corrupt';
    try {
      status = await window.CardMinderBackend.vault.status();
    } catch (err) {
      status = 'corrupt';
    }
    if (status === 'unlocked') {
      await onVaultUnlocked();
      return true;
    }
    if (status === 'empty') {
      showVaultSetupScreen(false, '');
      await maybeResumeNewDeviceRestore();
    } else if (status === 'legacy') showVaultSetupScreen(true, '');
    else if (status === 'locked') {
      await refreshDeviceUnlockState();
      const deviceInfo = state.deviceUnlock;
      const passwordlessInfo = state.passwordlessUnlock;
      if (
        autoDeviceUnlock &&
        passwordlessInfo &&
        passwordlessInfo.enabled &&
        typeof window.CardMinderBackend.vault.unlockWithPasswordless === 'function'
      ) {
        try {
          const res = await window.CardMinderBackend.vault.unlockWithPasswordless();
          if (res && res.ok) {
            await onVaultUnlocked();
            return true;
          }
          await refreshDeviceUnlockState();
          showVaultUnlockScreen(
            'Не удалось войти без пароля — введите парольную фразу или используйте быстрый вход',
            state.deviceUnlock,
          );
          return true;
        } catch (err) {
          await refreshDeviceUnlockState();
          showVaultUnlockScreen(
            'Не удалось войти без пароля — введите парольную фразу или используйте быстрый вход',
            state.deviceUnlock,
          );
          return true;
        }
      }
      showVaultUnlockScreen('', deviceInfo);
    } else showVaultCorruptScreen('');
    return true;
  }

  async function onVaultUnlocked() {
    state.vaultGate = false;
    state.setup = false;
    state.loading = true;
    state.error = null;
    state.data = null;
    state.offline = false;
    state.cachedAt = null;
    state.deepLinkHandled = false;
    state.pendingImport = null;
    try {
      clearLegacyStateCache();
    } catch (err) {
      debugLog('onVaultUnlocked', err);
    }
    await refreshDeviceUnlockState();
    await processPendingOAuth();
    state.lastActivity = Date.now();
    setAppModeUi();
    refresh().then(function () {
      maybeAutoSync();
    });
  }

  async function createVaultFromUi(btn) {
    if (state.busy) return;
    const passEl = document.getElementById('vault-pass');
    const pass2El = document.getElementById('vault-pass2');
    const pass = passEl ? String(passEl.value || '') : '';
    const pass2 = pass2El ? String(pass2El.value || '') : '';
    setVaultError('');
    if (pass.length < 8) {
      setVaultError('Парольная фраза должна быть не короче 8 символов');
      return;
    }
    if (pass !== pass2) {
      setVaultError('Парольные фразы не совпадают');
      return;
    }
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Шифрование…';
    }
    try {
      const passwordlessEl = document.getElementById('vault-passwordless');
      const passwordless = Boolean(passwordlessEl && passwordlessEl.checked);
      const res = await window.CardMinderBackend.vault.create(pass);
      if (passEl) passEl.value = '';
      if (pass2El) pass2El.value = '';
      let passwordlessError = '';
      try {
        if (passwordless) {
          if (typeof window.CardMinderBackend.vault.enablePasswordlessUnlock !== 'function') {
            throw new Error('Вход без пароля недоступен в этой сборке');
          }
          await window.CardMinderBackend.vault.enablePasswordlessUnlock();
        } else if (
          typeof window.CardMinderBackend.vault.disablePasswordlessUnlock === 'function'
        ) {
          await window.CardMinderBackend.vault.disablePasswordlessUnlock();
        }
      } catch (pwErr) {
        passwordlessError =
          pwErr && pwErr.message ? pwErr.message : 'Не удалось включить вход без пароля';
      }
      haptic(passwordlessError ? 'error' : 'success');
      toast(
        passwordlessError
          ? 'Сейф создан, но вход без пароля не включился: ' + passwordlessError
          : res && res.migrated
            ? 'Данные зашифрованы'
            : 'Сейф создан',
        passwordlessError ? 'error' : undefined,
      );
      await refreshDeviceUnlockState();
      await onVaultUnlocked();
    } catch (err) {
      const msg = err && (err.message || err.description) ? err.message || err.description : 'Не удалось создать сейф';
      setVaultError(msg);
      haptic('error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } finally {
      state.busy = false;
    }
  }

  async function unlockVaultFromUi(btn) {
    if (state.busy) return;
    const passEl = document.getElementById('vault-pass');
    const pass = passEl ? String(passEl.value || '') : '';
    setVaultError('');
    if (!pass) {
      setVaultError('Введите парольную фразу');
      return;
    }
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Расшифровка…';
    }
    try {
      await window.CardMinderBackend.vault.unlock(pass);
      if (passEl) passEl.value = '';
      haptic('success');
      await refreshDeviceUnlockState();
      await onVaultUnlocked();
    } catch (err) {
      const msg = err && (err.message || err.description) ? err.message || err.description : 'Неверная парольная фраза';
      setVaultError(msg);
      haptic('error');
      if (passEl) passEl.value = '';
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } finally {
      state.busy = false;
    }
  }

  async function vaultUnlockWithDeviceFromUi(btn) {
    if (state.busy) return;
    setVaultError('');
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Проверка…';
    }
    try {
      const res = await window.CardMinderBackend.vault.unlockWithDevice();
      if (res && res.ok) {
        haptic('success');
        await onVaultUnlocked();
        return;
      }
      setVaultError('Быстрый вход недоступен — введите парольную фразу');
      haptic('error');
      await refreshDeviceUnlockState();
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } catch (err) {
      setVaultError('Быстрый вход недоступен — введите парольную фразу');
      haptic('error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    } finally {
      state.busy = false;
    }
  }

  async function enableDeviceUnlockFromUi(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.enableDeviceUnlock();
      await refreshDeviceUnlockState();
      haptic('success');
      toast('Быстрый вход включён');
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : 'Не удалось включить быстрый вход'), 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      render();
    }
  }

  async function disableDeviceUnlockFromUi(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.disableDeviceUnlock();
      await refreshDeviceUnlockState();
      haptic('selection');
      toast('Быстрый вход выключен');
    } catch (err) {
      haptic('error');
      toast('Не удалось выключить быстрый вход', 'error');
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      render();
    }
  }

  function openPasswordlessConfirmModal(errorText) {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('lock') + ' Подтвердите парольную фразу</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Ключ сейфа сейчас не удерживается в памяти. Введите текущую парольную фразу, чтобы сохранить локальный ключ для входа без пароля.</div>' +
      '<div class="field"><label for="passwordless-confirm-pass">Текущая фраза</label><input id="passwordless-confirm-pass" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="passwordless-confirm-error">' + esc(errorText || '') + '</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="passwordless-confirm-submit">' + icon('lock') + ' Включить</button></div>';
    openModal(html);
  }

  async function confirmPasswordlessFromModal(btn) {
    const passEl = modalRoot.querySelector('#passwordless-confirm-pass');
    const errEl = modalRoot.querySelector('#passwordless-confirm-error');
    const pass = passEl ? String(passEl.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (!pass) {
      if (errEl) errEl.textContent = 'Введите парольную фразу';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      if (
        !window.CardMinderBackend ||
        !window.CardMinderBackend.vault ||
        typeof window.CardMinderBackend.vault.enablePasswordlessUnlock !== 'function'
      ) {
        throw new Error('Вход без пароля недоступен в этой сборке');
      }
      await window.CardMinderBackend.vault.enablePasswordlessUnlock(pass);
      if (passEl) passEl.value = '';
      closeModal();
      haptic('success');
      toast('Вход без пароля включён');
      await refreshDeviceUnlockState();
      if (!state.vaultGate) render();
    } catch (err) {
      const msg = err && err.message ? err.message : 'Не удалось включить вход без пароля';
      if (errEl) errEl.textContent = msg;
      else toast(msg, 'error');
      haptic('error');
      if (btn) btn.disabled = false;
    }
  }

  async function enablePasswordlessFromUi(btn) {
    if (state.busy) return;
    if (
      !window.CardMinderBackend ||
      !window.CardMinderBackend.vault ||
      typeof window.CardMinderBackend.vault.enablePasswordlessUnlock !== 'function'
    ) {
      toast('Вход без пароля недоступен в этой сборке', 'error');
      return;
    }
    const vaultApi = window.CardMinderBackend.vault;
    const unlockedInMemory =
      typeof vaultApi.isUnlocked === 'function'
        ? Boolean(vaultApi.isUnlocked())
        : isVaultUnlockedLocal();
    if (!unlockedInMemory) {
      openPasswordlessConfirmModal('');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await vaultApi.enablePasswordlessUnlock();
      await refreshDeviceUnlockState();
      haptic('success');
      toast('Вход без пароля включён');
    } catch (err) {
      if (err && err.code === 'VAULT_LOCKED') {
        openPasswordlessConfirmModal('');
      } else {
        haptic('error');
        toast(
          '' + (err && err.message ? err.message : 'Не удалось включить вход без пароля'),
          'error',
        );
      }
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      if (!state.vaultGate) render();
    }
  }

  async function disablePasswordlessFromUi(btn) {
    if (state.busy) return;
    if (
      !window.CardMinderBackend ||
      !window.CardMinderBackend.vault ||
      typeof window.CardMinderBackend.vault.disablePasswordlessUnlock !== 'function'
    ) {
      toast('Вход без пароля недоступен в этой сборке', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.disablePasswordlessUnlock();
      await refreshDeviceUnlockState();
      haptic('selection');
      toast('Вход без пароля выключен');
    } catch (err) {
      haptic('error');
      toast(
        '' + (err && err.message ? err.message : 'Не удалось выключить вход без пароля'),
        'error',
      );
    } finally {
      state.busy = false;
      if (btn) btn.disabled = false;
      if (!state.vaultGate) render();
    }
  }

  function openLogoutKruglikModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('logout') + ' Выйти из Круглика</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="error-box">Локальный сейф на этом устройстве, быстрый вход и локальный токен Яндекс Диска будут удалены. Облачный файл <b>app:/vault.enc</b> не удаляется, но открыть его можно только со старой парольной фразой.</div>' +
      '<div class="field-hint">После выхода откроется экран создания нового сейфа — можно задать фразу другого пользователя и подключить свой Яндекс Диск. Старый JSON-бэкап при необходимости импортируется в «Настройки» → «Восстановить из JSON / .enc». Отозвать доступ приложения к Яндекс Диску можно также в Яндекс ID → «Доступы к данным».</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-danger" data-modal-action="logout-cardminder-confirm">' + icon('logout') + ' Выйти и сменить пользователя</button></div>';
    openModal(html);
  }

  async function performLogoutKruglik(btn) {
    if (state.busy) return;
    state.busy = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Выход…';
    }
    try {
      await window.CardMinderBackend.vault.reset();
      closeModal();
      state.data = null;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.deviceUnlock = null;
      state.sync = null;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      state.ownerFilter = 'all';
      state.selectedBank = null;
      state.bankFilterOpen = false;
      state.paymentsView = 'all';
      state.onboardingChecked = false;
      try {
        localStorage.removeItem('cardminder_owner_filter');
        localStorage.removeItem(paymentsViewStorageKey);
        localStorage.removeItem('cardminder_onboarding_seen_v1');
        clearLegacyStateCache();
      } catch (err) {
        debugLog('performLogoutKruglik', err);
      }
      haptic('success');
      await openVaultGate();
      toast('Вы вышли из Круглика — создайте сейф для нового пользователя');
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : 'Не удалось выйти'), 'error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Выйти и сменить пользователя';
      }
    } finally {
      state.busy = false;
    }
  }

  async function lockVaultNow() {
    if (!vaultSupport()) return;
    try {
      await window.CardMinderBackend.vault.lock();
    } catch (err) {
      debugLog('lockVaultNow', err);
    }
    clearLegacyStateCache();
    closeModal();
    state.data = null;
    state.loading = false;
    state.error = null;
    state.busy = false;
    haptic('selection');
    await openVaultGate(false);
    toast('Сейф заблокирован');
  }

  function openChangePassModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('lock') + ' Сменить парольную фразу</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field"><label for="change-old">Текущая фраза</label><input id="change-old" type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="field"><label for="change-new">Новая фраза</label><input id="change-new" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="не короче 8 символов"></div>' +
      '<div class="field"><label for="change-new2">Повторите новую фразу</label><input id="change-new2" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="setup-error" id="change-error"></div>' +
      '<div class="field-hint">Если не помните текущую фразу, но сейф уже разблокирован быстрым входом, можно задать новую фразу без старой.</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="vault-change-no-old">Задать новую фразу без старой</button>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="vault-change-submit">' + icon('lock') + ' Сменить</button></div>';
    openModal(html);
  }

  function openSetNewPassModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('lock') + ' Новая парольная фраза</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="field-hint">Сейф уже разблокирован. Задайте новую парольную фразу — старая перестанет работать. Новая фраза не хранится и не восстанавливается: сразу сохраните её в менеджере паролей (Google Пароли / Пароли на iPhone).</div>' +
      '<div class="field"><label for="setnew-pass">Новая фраза</label><input id="setnew-pass" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="не короче 8 символов"></div>' +
      '<div class="field"><label for="setnew-pass2">Повторите новую фразу</label><input id="setnew-pass2" type="password" autocomplete="new-password" autocapitalize="off" spellcheck="false"></div>' +
      '<div class="field-hint" id="setnew-strength">Надёжность фразы: — (минимум 8 символов)</div>' +
      '<div class="setup-error" id="setnew-error"></div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-primary" data-modal-action="vault-set-new-submit">' + icon('lock') + ' Сохранить новую фразу</button></div>';
    openModal(html);
    const input = document.getElementById('setnew-pass');
    if (input) {
      input.addEventListener('input', function () {
        updatePassphraseStrength('setnew-pass', 'setnew-strength');
      });
    }
  }

  async function setNewPassFromModal(btn) {
    const passEl = modalRoot.querySelector('#setnew-pass');
    const pass2El = modalRoot.querySelector('#setnew-pass2');
    const errEl = modalRoot.querySelector('#setnew-error');
    const pass = passEl ? String(passEl.value || '') : '';
    const pass2 = pass2El ? String(pass2El.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (pass.length < 8) {
      if (errEl) errEl.textContent = 'Парольная фраза должна быть не короче 8 символов';
      return;
    }
    if (pass !== pass2) {
      if (errEl) errEl.textContent = 'Парольные фразы не совпадают';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.changePassphraseWithCurrentKey(pass);
      closeModal();
      haptic('success');
      toast('Парольная фраза изменена');
      await refreshDeviceUnlockState();
      if (!state.vaultGate) render();
    } catch (err) {
      if (errEl) errEl.textContent = err && err.message ? err.message : 'Не удалось изменить фразу';
      haptic('error');
      if (btn) btn.disabled = false;
    }
  }

  async function changePassFromModal(btn) {
    const oldEl = modalRoot.querySelector('#change-old');
    const newEl = modalRoot.querySelector('#change-new');
    const new2El = modalRoot.querySelector('#change-new2');
    const errEl = modalRoot.querySelector('#change-error');
    const oldPass = oldEl ? String(oldEl.value || '') : '';
    const newPass = newEl ? String(newEl.value || '') : '';
    const newPass2 = new2El ? String(new2El.value || '') : '';
    if (errEl) errEl.textContent = '';
    if (!oldPass) {
      if (errEl) errEl.textContent = 'Введите текущую парольную фразу';
      return;
    }
    if (newPass.length < 8) {
      if (errEl) errEl.textContent = 'Новая фраза должна быть не короче 8 символов';
      return;
    }
    if (newPass !== newPass2) {
      if (errEl) errEl.textContent = 'Новые фразы не совпадают';
      return;
    }
    if (btn) btn.disabled = true;
    try {
      await window.CardMinderBackend.vault.changePassphrase(oldPass, newPass);
      closeModal();
      haptic('success');
      toast('Парольная фраза изменена');
      await refreshDeviceUnlockState();
      if (!state.vaultGate) render();
    } catch (err) {
      const msg = err && (err.message || err.description) ? err.message || err.description : 'Не удалось сменить фразу';
      if (errEl) errEl.textContent = msg;
      haptic('error');
      if (btn) btn.disabled = false;
    }
  }

  function isAppLockedOrEmpty() {
    return Boolean(state.setup || state.vaultGate || !state.data);
  }

  function openLocalResetConfirmModal() {
    const html =
      '<div class="modal-header"><div class="modal-title">' + icon('trash') + ' Сброс локальных данных</div>' +
      '<button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
      '<div class="error-box">Это действие необратимо. На этом устройстве будут удалены зашифрованный локальный сейф, сохранённый быстрый вход, локальный токен Яндекс Диска и кэш. Облачные данные владельца в tgcloud и файлы на вашем Яндекс Диске не затрагиваются.</div>' +
      '<div class="field-hint">После сброса откроется экран создания новой парольной фразы. Старый JSON-бэкап при необходимости импортируется в «Настройки» → «Восстановить из JSON / .enc».</div>' +
      '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Отмена</button>' +
      '<button type="button" class="btn btn-danger" data-modal-action="local-reset-do">' + icon('trash') + ' Да, удалить локальные данные</button></div>';
    openModal(html);
  }

  async function performLocalReset(btn) {
    if (state.busy) return;
    state.busy = true;
    const oldLabel = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Сброс…';
    }
    try {
      await ensureLocalBackend();
      if (
        window.CardMinderBackend &&
        window.CardMinderBackend.vault &&
        typeof window.CardMinderBackend.vault.reset === 'function'
      ) {
        await window.CardMinderBackend.vault.reset();
      }
      closeModal();
      state.data = null;
      state.error = null;
      state.offline = false;
      state.cachedAt = null;
      state.deviceUnlock = null;
      state.sync = null;
      state.pendingImport = null;
      state.pendingSyncInput = null;
      state.syncDirty = false;
      state.syncLastAt = '';
      state.ownerFilter = 'all';
      state.selectedBank = null;
      state.bankFilterOpen = false;
      state.onboardingChecked = false;
      try {
        clearLegacyStateCache();
        localStorage.removeItem('cardminder_owner_filter');
        localStorage.removeItem(paymentsViewStorageKey);
        localStorage.removeItem(syncDirtyStorageKey);
        localStorage.removeItem(syncLastAtStorageKey);
      } catch (err) {
        debugLog('performLocalReset', err);
      }
      haptic('success');
      if (getAppMode() === 'local' && vaultSupport()) {
        await openVaultGate();
        toast('Локальные данные сброшены — создайте новую парольную фразу');
      } else {
        toast('Локальные данные на устройстве сброшены');
        if (!state.vaultGate) render();
      }
    } catch (err) {
      haptic('error');
      toast(
        (err && err.message ? err.message : String(err)),
        'error',
      );
      if (btn) {
        btn.disabled = false;
        btn.textContent = oldLabel || 'Да, удалить локальные данные';
      }
    } finally {
      state.busy = false;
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
    state.passwordlessUnlock = null;
    state.sync = null;
    state.loading = false;
    state.error = null;
    state.busy = false;
    state.lastActivity = Date.now();
    await openVaultGate(false);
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

  return {
    passphraseStrength: passphraseStrength,
    updatePassphraseStrength: updatePassphraseStrength,
    vaultSupport: vaultSupport,
    setVaultError: setVaultError,
    deviceUnlockMethodLabel: deviceUnlockMethodLabel,
    refreshDeviceUnlockState: refreshDeviceUnlockState,
    ensureDeviceUnlockEnabled: ensureDeviceUnlockEnabled,
    enablePasswordlessFromUi: enablePasswordlessFromUi,
    disablePasswordlessFromUi: disablePasswordlessFromUi,
    confirmPasswordlessFromModal: confirmPasswordlessFromModal,
    isTelegramWebViewWithoutInitData: isTelegramWebViewWithoutInitData,
    showVaultSetupScreen: showVaultSetupScreen,
    openNewDeviceRestoreModal: openNewDeviceRestoreModal,
    openNewDevicePassphraseModal: openNewDevicePassphraseModal,
    runNewDeviceDownload: runNewDeviceDownload,
    runNewDeviceRestore: runNewDeviceRestore,
    maybeResumeNewDeviceRestore: maybeResumeNewDeviceRestore,
    showVaultUnlockScreen: showVaultUnlockScreen,
    showVaultCorruptScreen: showVaultCorruptScreen,
    showVaultRecoveryScreen: showVaultRecoveryScreen,
    resetVaultFromUi: resetVaultFromUi,
    openVaultGate: openVaultGate,
    onVaultUnlocked: onVaultUnlocked,
    createVaultFromUi: createVaultFromUi,
    unlockVaultFromUi: unlockVaultFromUi,
    vaultUnlockWithDeviceFromUi: vaultUnlockWithDeviceFromUi,
    enableDeviceUnlockFromUi: enableDeviceUnlockFromUi,
    disableDeviceUnlockFromUi: disableDeviceUnlockFromUi,
    openLogoutKruglikModal: openLogoutKruglikModal,
    performLogoutKruglik: performLogoutKruglik,
    lockVaultNow: lockVaultNow,
    openChangePassModal: openChangePassModal,
    openSetNewPassModal: openSetNewPassModal,
    setNewPassFromModal: setNewPassFromModal,
    changePassFromModal: changePassFromModal,
    isAppLockedOrEmpty: isAppLockedOrEmpty,
    openLocalResetConfirmModal: openLocalResetConfirmModal,
    performLocalReset: performLocalReset,
    isVaultUnlockedLocal: isVaultUnlockedLocal,
    autoLockNow: autoLockNow,
    setupAutoLock: setupAutoLock,
  };
}
