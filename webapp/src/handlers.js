// Делегированные обработчики событий UI Круглика:
// handleViewClick / handleModalClick / handleModalInput / handleModalChange / handleModalSubmit.
// Модуль не импортирует main.js: состояние, DOM-узлы, контроллеры и колбэки
// передаются через init-объект createEventHandlersController().

import {
  NEW_DEVICE_OAUTH_FLAG,
  SUBSCRIPTION_TEMPLATES,
  TEMPLATE_GROUPS,
  addMonthsClamped,
} from './constants.js';
import { addDaysClient, normalizeCurrency, parseDecimal, round2 } from './format.js';
import { moneyText } from './format-ui.js';
import {
  SUBSCRIPTION_SORT_STORAGE_KEY,
  normalizeSubscriptionSort,
  subscriptionRemindDefault,
} from './subscriptions.js';

export function createEventHandlersController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const modalRoot = opts.modalRoot || null;
  const viewEl = opts.viewEl || null;
  const importInput = opts.importInput || null;
  const paymentsViewStorageKey = opts.paymentsViewStorageKey || 'cardminder_payments_view';
  const toast = typeof opts.toast === 'function' ? opts.toast : function () {};
  const haptic = typeof opts.haptic === 'function' ? opts.haptic : function () {};
  const debugLog = typeof opts.debugLog === 'function' ? opts.debugLog : function () {};
  const refresh = typeof opts.refresh === 'function' ? opts.refresh : function () {};
  const render = typeof opts.render === 'function' ? opts.render : function () {};
  const closeModal = typeof opts.closeModal === 'function' ? opts.closeModal : function () {};
  const findTransactionById =
    typeof opts.findTransactionById === 'function'
      ? opts.findTransactionById
      : function () { return null; };
  const todayStr = typeof opts.todayStr === 'function' ? opts.todayStr : function () { return ''; };
  const themeController = opts.themeController || {};
  const apkUpdateController = opts.apkUpdateController || {};
  const paymentPreviewController = opts.paymentPreviewController || {};
  const yandexSyncController = opts.yandexSyncController || {};
  const receiptsUiController = opts.receiptsUiController || {};
  const vaultUiController = opts.vaultUiController || {};
  const callbacks = opts.callbacks && typeof opts.callbacks === 'object' ? opts.callbacks : {};

  const { setThemePreference } = themeController;
  const { checkAndroidUpdate, installAndroidUpdate } = apkUpdateController;
  const {
    updateSpendDeadlinePreview,
    syncCashLimitChipClasses,
    autoFillCardTariffFromName,
    syncSpendCommissionField,
    syncTransactionCommissionField,
    updatePayPreview,
  } = paymentPreviewController;
  const {
    openDonateLink,
    startYandexOAuth,
    openYandexTokenModal,
    runYandexSync,
    openYandexBackupsModal,
    logoutYandexFromUi,
    saveYandexTokenFromModal,
    clearYandexToken,
    runYandexRestore,
    submitSyncPassphrase,
    switchTab,
  } = yandexSyncController;
  const {
    saveReceiptTokenAction,
    clearReceiptTokenAction,
    openReceiptModalById,
    openReceiptScanner,
    pickReceiptImageFile,
    pasteReceiptQrFromClipboard,
    handleScannedQrText,
    stopReceiptScanner,
    setScannerStatus,
    resetReceiptDraft,
    renderPendingReceiptPreview,
    loadReceiptDetailsForTransaction,
    pickReceiptPhotoFile,
    showReceiptPhotoAction,
  } = receiptsUiController;
  const {
    openTransactionModal,
    deleteTransactionAction,
    shiftMoneyMonth,
    openAccountModal,
    deleteAccountAction,
    openYandexTokenLink,
    saveYandexBackupTokenAction,
    clearYandexBackupTokenAction,
    syncYandexBackupNowAction,
    exportIcs,
    saveNotifySettings,
    undoLastPayment,
    openSpendModal,
    openQuickEditModal,
    normalizePaymentsView,
    openOnboardingModal,
    checkOwnerCloudAccess,
    reconcileSplitAction,
    openPayModal,
    openEditModal,
    openTemplatePickerModal,
    openSubscriptionPickerModal,
    openPaymentPickerModal,
    openSubscriptionEditModal,
    advanceSubscriptionAction,
    toggleSubscriptionPaused,
    deleteSubscriptionAction,
    quickKubyshka,
    saveSavings,
    openSavingsRateModal,
    downloadBackup,
    sendTest,
    sendTelegramTest,
    sendPwaPushTest,
    openOwnersEditorModal,
    openSafeSettingsModal,
    openHelpModal,
    markOnboardingSeen,
    renderSubscriptionTemplateList,
    limitRowHtml,
    datedRowHtml,
    renderTemplateList,
    findCardTemplate,
    collectDatedRows,
    runImport,
    handleDeleteCard,
    addOwnerRow,
    removeOwnerRow,
    saveOwnersFromModal,
    confirmOwnerReassign,
    applyYandexManualToken,
    copyYandexManualToken,
    downloadEncryptedBackup,
    exportJsonBackupStandalone,
    shareEncryptedBackup,
    shareJsonBackup,
    renderPaymentPickerResults,
    updatePickerSegmentedUi,
    updateSavingsRateModalPreview,
    updateSubscriptionPeriodFields,
    updateTypeFields,
    syncTransactionTypeFields,
    syncTransactionOperationTypeField,
    syncTransferDestinationForSource,
    submitPayForm,
    submitSpendForm,
    submitQuickEditForm,
    submitSubscriptionForm,
    submitCardForm,
    submitTransactionForm,
    submitAccountForm,
    saveSavingsRateModal,
  } = callbacks;
  const {
    createVaultFromUi,
    openNewDeviceRestoreModal,
    unlockVaultFromUi,
    showVaultRecoveryScreen,
    openVaultGate,
    resetVaultFromUi,
    vaultUnlockWithDeviceFromUi,
    enableDeviceUnlockFromUi,
    disableDeviceUnlockFromUi,
    enablePasswordlessFromUi,
    disablePasswordlessFromUi,
    confirmPasswordlessFromModal,
    openChangePassModal,
    lockVaultNow,
    openLogoutKruglikModal,
    isAppLockedOrEmpty,
    openLocalResetConfirmModal,
    performLocalReset,
    changePassFromModal,
    openSetNewPassModal,
    setNewPassFromModal,
    runNewDeviceDownload,
    runNewDeviceRestore,
    performLogoutKruglik,
  } = vaultUiController;

  function handleViewClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'refresh') {
      refresh();
    } else if (action === 'add-transaction') {
      const quickType = String(btn.dataset.type || '').trim().toLowerCase();
      const type =
        quickType === 'income' || quickType === 'transfer' || quickType === 'expense'
          ? quickType
          : 'expense';
      openTransactionModal(null, { type: type, focusAmount: true });
    } else if (action === 'edit-transaction') {
      const tx = findTransactionById(btn.dataset.id, btn.dataset.month || '');
      if (tx) openTransactionModal(tx);
      else toast('Операция не найдена', 'error');
    } else if (action === 'delete-transaction') {
      deleteTransactionAction(btn.dataset.id, btn.dataset.month || '');
    } else if (action === 'shift-money-month') {
      shiftMoneyMonth(btn.dataset.target || 'operations', Number(btn.dataset.delta) || 0);
    } else if (action === 'add-account') {
      openAccountModal(null);
    } else if (action === 'edit-account') {
      openAccountModal(Number(btn.dataset.id));
    } else if (action === 'delete-account') {
      deleteAccountAction(Number(btn.dataset.id));
    } else if (action === 'open-receipt') {
      openReceiptModalById(btn.dataset.id, btn.dataset.month || '');
    } else if (action === 'save-receipt-token') {
      saveReceiptTokenAction(btn);
    } else if (action === 'clear-receipt-token') {
      clearReceiptTokenAction(btn);
    } else if (action === 'open-yandex-token-link') {
      openYandexTokenLink();
    } else if (action === 'save-yandex-backup-token') {
      saveYandexBackupTokenAction(btn);
    } else if (action === 'clear-yandex-backup-token') {
      clearYandexBackupTokenAction(btn);
    } else if (action === 'sync-yandex-backup-now') {
      syncYandexBackupNowAction(btn);
    } else if (action === 'set-owner') {
      const nextOwner = btn.dataset.owner || 'all';
      const prevOwner = state.ownerFilter || 'all';
      if (nextOwner === 'all') {
        state.ownerFilter = 'all';
        state.selectedBank = null;
        state.bankFilterOpen = false;
      } else if (nextOwner === prevOwner) {
        state.bankFilterOpen = !state.bankFilterOpen;
        if (!state.bankFilterOpen) state.selectedBank = null;
      } else {
        state.ownerFilter = nextOwner;
        state.selectedBank = null;
        state.bankFilterOpen = false;
      }
      try {
        localStorage.setItem('cardminder_owner_filter', state.ownerFilter);
      } catch (err) {
        debugLog('handleViewClick', err);
      }
      haptic('selection');
      render();
    } else if (action === 'set-bank') {
      const bank = String(btn.dataset.bank || '');
      state.selectedBank = bank || null;
      haptic('selection');
      render();
    } else if (action === 'set-horizon') {
      state.timelineHorizon = Number(btn.dataset.days) || 90;
      haptic('selection');
      render();
    } else if (action === 'set-theme') {
      setThemePreference(btn.dataset.themeValue);
    } else if (action === 'export-ics') {
      exportIcs(btn);
    } else if (action === 'save-notify-settings') {
      saveNotifySettings(btn);
    } else if (action === 'undo-payment') {
      undoLastPayment(btn.dataset.historyId, btn);
    } else if (action === 'add-spend') {
      openSpendModal(Number(btn.dataset.id));
    } else if (action === 'quick-edit') {
      openQuickEditModal(Number(btn.dataset.id));
    } else if (action === 'set-payments-view') {
      state.paymentsView = normalizePaymentsView(btn.dataset.view);
      state.selectedBank = null;
      state.bankFilterOpen = false;
      try {
        localStorage.setItem(paymentsViewStorageKey, state.paymentsView);
      } catch (err) {
        debugLog('handleViewClick', err);
      }
      haptic('selection');
      render();
      if (viewEl) viewEl.scrollTop = 0;
    } else if (action === 'toggle-urgent') {
      state.urgentOnly = !state.urgentOnly;
      haptic('selection');
      render();
    } else if (action === 'show-onboarding') {
      openOnboardingModal();
    } else if (action === 'check-owner-cloud-access') {
      checkOwnerCloudAccess(btn);
    } else if (action === 'open-donate') {
      openDonateLink();
    } else if (action === 'check-android-update') {
      checkAndroidUpdate();
    } else if (action === 'install-android-update') {
      installAndroidUpdate();
    } else if (action === 'split-distribute') {
      reconcileSplitAction(Number(btn.dataset.id), 'distribute', btn);
    } else if (action === 'split-separate') {
      reconcileSplitAction(Number(btn.dataset.id), 'separate', btn);
    } else if (action === 'pay') {
      openPayModal(Number(btn.dataset.id));
    } else if (action === 'edit-card') {
      openEditModal(Number(btn.dataset.id));
    } else if (action === 'edit-grace') {
      openEditModal(Number(btn.dataset.id), { focusField: 'grace_days' });
    } else if (action === 'add-card') {
      openTemplatePickerModal();
    } else if (action === 'add-subscription') {
      openSubscriptionPickerModal();
    } else if (action === 'open-payment-picker') {
      openPaymentPickerModal();
    } else if (action === 'toggle-subscriptions-sort') {
      state.subscriptionSort =
        normalizeSubscriptionSort(state.subscriptionSort) === 'amount' ? 'date' : 'amount';
      try {
        localStorage.setItem(SUBSCRIPTION_SORT_STORAGE_KEY, state.subscriptionSort);
      } catch (err) {
        debugLog('handleViewClick', err);
      }
      haptic('selection');
      render();
    } else if (action === 'toggle-subscription-menu') {
      const item = btn.closest('.subscription-item');
      const menu = item ? item.querySelector('[data-subscription-menu]') : null;
      if (menu) {
        const willOpen = menu.classList.contains('hidden');
        Array.prototype.forEach.call(
          viewEl.querySelectorAll('.subscription-menu'),
          function (m) {
            m.classList.add('hidden');
          },
        );
        Array.prototype.forEach.call(
          viewEl.querySelectorAll('.subscription-menu-btn'),
          function (b) {
            b.setAttribute('aria-expanded', 'false');
          },
        );
        if (willOpen) {
          menu.classList.remove('hidden');
          btn.setAttribute('aria-expanded', 'true');
        }
        haptic('selection');
      }
    } else if (action === 'edit-subscription') {
      openSubscriptionEditModal(Number(btn.dataset.id));
    } else if (action === 'advance-subscription') {
      advanceSubscriptionAction(Number(btn.dataset.id), btn);
    } else if (action === 'toggle-subscription-paused') {
      toggleSubscriptionPaused(Number(btn.dataset.id), btn);
    } else if (action === 'delete-subscription') {
      deleteSubscriptionAction(Number(btn.dataset.id));
    } else if (action === 'kubyshka-quick') {
      quickKubyshka(Number(btn.dataset.id));
    } else if (action === 'save-savings') {
      saveSavings(btn);
    } else if (action === 'open-savings-rate-modal') {
      openSavingsRateModal();
    } else if (action === 'download-backup') {
      downloadBackup(btn);
    } else if (action === 'pick-import') {
      importInput.click();
    } else if (action === 'send-test') {
      sendTest(btn);
    } else if (action === 'tg-notify-test') {
      sendTelegramTest(btn);
    } else if (action === 'pwa-push-test') {
      sendPwaPushTest(btn);
    } else if (action === 'vault-create') {
      createVaultFromUi(btn);
    } else if (action === 'vault-new-device-restore') {
      state.newDeviceRestore = null;
      openNewDeviceRestoreModal('');
    } else if (action === 'vault-unlock') {
      unlockVaultFromUi(btn);
    } else if (action === 'vault-forgot') {
      showVaultRecoveryScreen('info');
    } else if (action === 'vault-reset-confirm') {
      showVaultRecoveryScreen('confirm');
    } else if (action === 'vault-back-unlock') {
      openVaultGate();
    } else if (action === 'vault-reset-do') {
      resetVaultFromUi(btn);
    } else if (action === 'vault-device-unlock') {
      vaultUnlockWithDeviceFromUi(btn);
    } else if (action === 'enable-device-unlock') {
      enableDeviceUnlockFromUi(btn);
    } else if (action === 'disable-device-unlock') {
      disableDeviceUnlockFromUi(btn);
    } else if (action === 'enable-passwordless') {
      enablePasswordlessFromUi(btn);
    } else if (action === 'disable-passwordless') {
      disablePasswordlessFromUi(btn);
    } else if (action === 'vault-reload') {
      window.location.reload();
    } else if (action === 'change-passphrase') {
      openChangePassModal();
    } else if (action === 'lock-vault') {
      lockVaultNow();
    } else if (action === 'logout-cardminder') {
      openLogoutKruglikModal();
    } else if (action === 'open-owners-editor') {
      openOwnersEditorModal();
    } else if (action === 'yandex-oauth') {
      startYandexOAuth();
    } else if (action === 'yandex-token-modal') {
      openYandexTokenModal();
    } else if (action === 'yandex-sync-now') {
      runYandexSync({});
    } else if (action === 'yandex-backups') {
      openYandexBackupsModal();
    } else if (action === 'yandex-logout') {
      logoutYandexFromUi(btn);
    }
  }

  function handleModalClick(e) {
    const el = e.target.closest('[data-modal-action]');
    if (!el) return;
    const action = el.dataset.modalAction;
    if (action === 'backdrop') {
      if (e.target === el) closeModal();
    } else if (action === 'close') {
      closeModal();
    } else if (action === 'delete-transaction') {
      deleteTransactionAction(el.dataset.id, el.dataset.month || '');
    } else if (action === 'save-savings-rate-modal') {
      saveSavingsRateModal(el);
    } else if (action === 'open-secondary') {
      const tab = el.dataset.tab || '';
      if (tab === 'backup' && isAppLockedOrEmpty()) {
        openSafeSettingsModal();
        return;
      }
      closeModal();
      if (tab) switchTab(tab);
    } else if (action === 'menu-help') {
      closeModal();
      openHelpModal();
    } else if (action === 'local-reset-open') {
      openLocalResetConfirmModal();
    } else if (action === 'local-reset-do') {
      performLocalReset(el);
    } else if (action === 'check-owner-cloud-access') {
      checkOwnerCloudAccess(el);
    } else if (action === 'receipt-scan-camera') {
      openReceiptScanner();
    } else if (action === 'receipt-pick-file') {
      pickReceiptImageFile();
    } else if (action === 'receipt-paste-clipboard') {
      pasteReceiptQrFromClipboard();
    } else if (action === 'receipt-parse-paste') {
      const input = modalRoot.querySelector('#receipt-qr-text');
      handleScannedQrText(input ? input.value : '', false);
    } else if (action === 'receipt-scan-stop') {
      stopReceiptScanner();
      setScannerStatus('Сканирование остановлено. Вставьте строку QR или выберите фото.');
    } else if (action === 'receipt-clear') {
      resetReceiptDraft();
      renderPendingReceiptPreview();
      haptic('selection');
    } else if (action === 'receipt-load-details') {
      loadReceiptDetailsForTransaction(el.dataset.id || '', el.dataset.month || '');
    } else if (action === 'receipt-upload-photo') {
      pickReceiptPhotoFile(el.dataset.id || '', el.dataset.month || '');
    } else if (action === 'receipt-show-photo') {
      showReceiptPhotoAction(el.dataset.path || '');
    } else if (action === 'pay-fill-statement' || action === 'pay-fill-full') {
      const form = modalRoot.querySelector('#pay-form');
      if (!form) return;
      let partialRadio = null;
      const modeRadios = form.querySelectorAll('input[name="mode"]');
      Array.prototype.forEach.call(modeRadios, function (radio) {
        if (radio.value === 'partial') partialRadio = radio;
      });
      if (partialRadio) partialRadio.checked = true;
      const partialFields = form.querySelector('#partial-fields');
      if (partialFields) partialFields.classList.remove('hidden');
      const amountInput = form.querySelector('input[name="amount"]');
      if (amountInput) amountInput.value = el.dataset.amount || '';
      updatePayPreview();
      haptic('selection');
      if (amountInput) amountInput.focus();
    } else if (action === 'recalc-commission') {
      const formId = el.dataset.form === 'spend-form' ? '#spend-form' : '#transaction-form';
      const form = modalRoot.querySelector(formId);
      const input = form && form.querySelector('input[name="commission_amount"]');
      if (input) input.dataset.touched = '0';
      if (el.dataset.form === 'spend-form') syncSpendCommissionField(true);
      else syncTransactionCommissionField(true);
      haptic('selection');
    } else if (action === 'cash-limit-chip') {
      const presetValue = Number(el.dataset.amount) || 0;
      const limitInput = modalRoot.querySelector('input[name="cash_monthly_limit"]');
      if (limitInput) {
        limitInput.value = presetValue > 0 ? String(presetValue) : '';
        limitInput.dataset.touched = '1';
      }
      syncCashLimitChipClasses(modalRoot, presetValue);
      haptic('selection');
    } else if (action === 'sub-currency-chip') {
      const currency = normalizeCurrency(el.dataset.currency);
      const currencyInput = modalRoot.querySelector('#subscription-form input[name="currency"]');
      if (currencyInput) currencyInput.value = currency;
      const currencyChips = modalRoot.querySelectorAll('.currency-chip');
      Array.prototype.forEach.call(currencyChips, function (chip) {
        const active = normalizeCurrency(chip.dataset.currency) === currency;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const fxFields = modalRoot.querySelector('#subscription-fx-fields');
      if (fxFields) fxFields.classList.toggle('hidden', currency === 'RUB');
      haptic('selection');
    } else if (action === 'close-onboarding') {
      markOnboardingSeen();
      closeModal();
    } else if (action === 'pick-subscription-template') {
      const key = el.dataset.key;
      if (key === 'custom') {
        openSubscriptionEditModal(null, {});
      } else {
        const tpl = SUBSCRIPTION_TEMPLATES.find(function (t) {
          return t.key === key;
        }) || null;
        openSubscriptionEditModal(null, tpl ? { template: tpl } : {});
      }
    } else if (action === 'clear-subscription-search') {
      state.subscriptionQuery = '';
      const input = modalRoot.querySelector('#subscription-search');
      if (input) {
        input.value = '';
        input.focus();
      }
      renderSubscriptionTemplateList();
      haptic('selection');
    } else if (action === 'reset-subscription-search') {
      state.subscriptionQuery = '';
      const input = modalRoot.querySelector('#subscription-search');
      if (input) input.value = '';
      renderSubscriptionTemplateList();
      haptic('selection');
    } else if (action === 'sub-trial-1m' || action === 'sub-trial-3m') {
      const form = modalRoot.querySelector('#subscription-form');
      if (!form) return;
      const check = modalRoot.querySelector('#subscription-is-trial');
      if (check) check.checked = true;
      const dateInput = modalRoot.querySelector('input[name="next_date"]');
      if (dateInput) {
        dateInput.value = addMonthsClamped(todayStr(), action === 'sub-trial-3m' ? 3 : 1);
      }
      haptic('selection');
    } else if (action === 'sub-trial-custom') {
      const check = modalRoot.querySelector('#subscription-is-trial');
      if (check) check.checked = true;
      const dateInput = modalRoot.querySelector('input[name="next_date"]');
      if (dateInput) {
        dateInput.focus();
        try {
          dateInput.showPicker && dateInput.showPicker();
        } catch (err) {
          debugLog('handleModalClick', err);
        }
      }
      haptic('selection');
    } else if (action === 'remove-row') {
      const row = el.closest('.dated-row');
      if (row) row.remove();
    } else if (action === 'add-row') {
      const kind = el.dataset.kind;
      const container = modalRoot.querySelector('.dated-rows[data-kind="' + kind + '"]');
      if (container) {
        container.insertAdjacentHTML(
          'beforeend',
          kind === 'limit' ? limitRowHtml('', '') : datedRowHtml(kind, '', ''),
        );
        haptic('selection');
      }
    } else if (action === 'clear-template-search') {
      state.templateQuery = '';
      const input = modalRoot.querySelector('#template-search');
      if (input) {
        input.value = '';
        input.focus();
      }
      renderTemplateList();
      haptic('selection');
    } else if (action === 'set-template-group') {
      const group = el.dataset.group;
      if (TEMPLATE_GROUPS.some(function (g) { return g.key === group; })) {
        state.templateGroup = group;
        renderTemplateList();
        haptic('selection');
      }
    } else if (action === 'reset-template-filter') {
      state.templateQuery = '';
      state.templateGroup = 'all';
      const input = modalRoot.querySelector('#template-search');
      if (input) input.value = '';
      renderTemplateList();
      haptic('selection');
    } else if (action === 'pick-template') {
      const key = el.dataset.key;
      const tpl = key && key !== 'blank' ? findCardTemplate(key) : null;
      openEditModal(null, tpl ? { template: tpl.card } : {});
    } else if (action === 'kubyshka-6') {
      const dueInput = modalRoot.querySelector('input[name="due_date"]');
      const daysInput = modalRoot.querySelector('input[name="default_days"]');
      const days = Number(daysInput && daysInput.value) || 6;
      if (dueInput) {
        dueInput.value = addDaysClient(todayStr(), days);
        haptic('success');
      }
    } else if (action === 'focus-due') {
      const dueInput = modalRoot.querySelector('input[name="due_date"]');
      if (dueInput) {
        dueInput.focus();
        try {
          dueInput.showPicker && dueInput.showPicker();
        } catch (err) {
          debugLog('handleModalClick', err);
        }
      }
    } else if (action === 'sync-schedule-debt') {
      const form = modalRoot.querySelector('#card-form');
      if (!form) return;
      const rows = collectDatedRows(form, 'schedule');
      const sum = round2(
        rows.reduce(function (acc, row) {
          return acc + row.amount;
        }, 0),
      );
      const debtInput = form.querySelector('input[name="debt"]');
      if (debtInput) {
        debtInput.value = String(sum);
        const offInput = form.querySelector('input[name="off_schedule_amount"]');
        if (offInput) offInput.value = '';
        haptic('success');
        toast('Долг по графику: ' + moneyText(sum));
      }
    } else if (action === 'distribute-schedule-local') {
      const form = modalRoot.querySelector('#card-form');
      if (!form) return;
      const rows = form.querySelectorAll('.dated-rows[data-kind="schedule"] .dated-row');
      const items = [];
      Array.prototype.forEach.call(rows, function (row) {
        const dateEl = row.querySelector('input[name="schedule_date"]');
        const amountEl = row.querySelector('input[name="schedule_amount"]');
        const amount = amountEl ? parseDecimal(amountEl.value) : NaN;
        if (dateEl && dateEl.value && Number.isFinite(amount) && amount > 0) {
          items.push({ amountEl: amountEl, amount: amount });
        }
      });
      const debtInput = form.querySelector('input[name="debt"]');
      const debtVal = debtInput ? parseDecimal(debtInput.value) : NaN;
      if (!items.length) {
        toast('Добавьте хотя бы одно списание в график', 'error');
        return;
      }
      if (!Number.isFinite(debtVal) || debtVal <= 0) {
        toast('Укажите долг больше нуля', 'error');
        return;
      }
      const sum = items.reduce(function (acc, it) {
        return acc + it.amount;
      }, 0);
      const factor = debtVal / sum;
      let newSum = 0;
      items.forEach(function (it, idx) {
        let val = round2(it.amount * factor);
        if (idx === items.length - 1) val = round2(debtVal - newSum);
        else newSum = round2(newSum + val);
        it.amountEl.value = String(val);
      });
      const offInput = form.querySelector('input[name="off_schedule_amount"]');
      if (offInput) offInput.value = '';
      haptic('success');
      toast('Разница распределена по графику — нажмите «Сохранить»');
    } else if (action === 'confirm-import') {
      runImport();
    } else if (action === 'delete-card') {
      handleDeleteCard(el.dataset.id);
    } else if (action === 'vault-change-submit') {
      changePassFromModal(el);
    } else if (action === 'vault-change-no-old') {
      openSetNewPassModal();
    } else if (action === 'vault-set-new-submit') {
      setNewPassFromModal(el);
    } else if (action === 'passwordless-confirm-submit') {
      confirmPasswordlessFromModal(el);
    } else if (action === 'add-owner-row') {
      addOwnerRow();
    } else if (action === 'remove-owner-row') {
      removeOwnerRow(el);
    } else if (action === 'save-owners') {
      saveOwnersFromModal(el);
    } else if (action === 'owner-reassign-back') {
      const draft = state.pendingOwnersSave;
      state.pendingOwnersSave = null;
      openOwnersEditorModal(draft, 'Выберите категорию для переноса карт удаляемых владельцев или верните владельца.');
    } else if (action === 'confirm-owner-reassign') {
      confirmOwnerReassign(el);
    } else if (action === 'yandex-token-save') {
      saveYandexTokenFromModal(el);
    } else if (action === 'yandex-token-clear') {
      clearYandexToken(el);
    } else if (action === 'apply-yandex-manual-token') {
      applyYandexManualToken(el);
    } else if (action === 'copy-yandex-manual-token') {
      copyYandexManualToken(el);
    } else if (action === 'new-device-oauth') {
      try {
        sessionStorage.setItem(NEW_DEVICE_OAUTH_FLAG, '1');
      } catch (err) {
        debugLog('handleModalClick', err);
      }
      startYandexOAuth();
    } else if (action === 'new-device-download') {
      const tokenEl = modalRoot.querySelector('#new-device-token');
      runNewDeviceDownload(tokenEl ? tokenEl.value : '', el);
    } else if (action === 'new-device-restore') {
      runNewDeviceRestore(el);
    } else if (action === 'new-device-cancel') {
      try {
        if (
          window.CardMinderBackend &&
          window.CardMinderBackend.sync &&
          typeof window.CardMinderBackend.sync.cancelNewDevice === 'function'
        ) {
          window.CardMinderBackend.sync.cancelNewDevice();
        }
      } catch (err) {
        debugLog('handleModalClick', err);
      }
      state.newDeviceRestore = null;
      closeModal();
    } else if (action === 'sync-conflict-download') {
      const kind = state.syncConflictKind;
      state.syncConflictKind = null;
      closeModal();
      if (kind === 'bridge') runYandexSync({ bridgeConflictChoice: 'download' });
      else runYandexSync({ conflictChoice: 'download' });
    } else if (action === 'sync-conflict-upload') {
      const kind = state.syncConflictKind;
      state.syncConflictKind = null;
      closeModal();
      if (kind === 'bridge') runYandexSync({ bridgeConflictChoice: 'upload' });
      else runYandexSync({ conflictChoice: 'upload' });
    } else if (action === 'sync-yandex-backup-download') {
      closeModal();
      syncYandexBackupNowAction(null, 'download');
    } else if (action === 'sync-yandex-backup-upload') {
      closeModal();
      syncYandexBackupNowAction(null, 'upload');
    } else if (action === 'sync-passphrase-submit') {
      submitSyncPassphrase(el);
    } else if (action === 'logout-cardminder-confirm') {
      performLogoutKruglik(el);
    } else if (action === 'sync-restore-backup') {
      const path = el.dataset.path || '';
      closeModal();
      if (path) runYandexRestore(path);
    } else if (action === 'export-backup-encrypted') {
      closeModal();
      downloadEncryptedBackup();
    } else if (action === 'export-backup-json') {
      closeModal();
      exportJsonBackupStandalone();
    } else if (action === 'share-backup-encrypted') {
      closeModal();
      shareEncryptedBackup();
    } else if (action === 'share-backup-json') {
      closeModal();
      shareJsonBackup();
    } else if (action === 'share-pending-file') {
      const pending = state.pendingShareFile;
      if (!pending || !pending.file || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
        toast('«Поделиться» недоступно на этом устройстве', 'error');
        return;
      }
      if (el) el.disabled = true;
      navigator
        .share({ files: [pending.file], title: pending.filename })
        .then(function () {
          haptic('success');
          closeModal();
          toast('Файл передан');
        })
        .catch(function (err) {
          if (el) el.disabled = false;
          if (err && err.name === 'AbortError') return;
          toast('Не удалось открыть «Поделиться»', 'error');
        });
    } else if (action === 'picker-chip') {
      const add = parseDecimal(el.dataset.amount || '0');
      const cur = parseDecimal(String(state.pickerAmount || '').trim());
      const base = Number.isFinite(cur) && cur > 0 ? cur : 0;
      state.pickerAmount = String(round2(base + (Number.isFinite(add) ? add : 0)));
      const input = modalRoot.querySelector('#picker-amount');
      if (input) input.value = state.pickerAmount;
      haptic('selection');
      renderPaymentPickerResults();
    } else if (action === 'picker-op') {
      const op = el.dataset.op;
      if (op === 'purchase' || op === 'transfer' || op === 'atm') {
        state.pickerOpType = op;
        updatePickerSegmentedUi();
        haptic('selection');
        renderPaymentPickerResults();
      }
    } else if (action === 'select-picker-card') {
      const id = Number(el.dataset.id);
      const rawAmount = String(state.pickerAmount || '').trim();
      const parsedAmount = parseDecimal(rawAmount);
      const amountVal =
        Number.isFinite(parsedAmount) && parsedAmount > 0 ? round2(parsedAmount) : '';
      haptic('selection');
      closeModal();
      openSpendModal(id, { amount: amountVal, operationType: state.pickerOpType });
    }
  }

  function handleModalInput(e) {
    const target = e.target;
    if (target && target.closest && target.closest('#pay-form')) {
      updatePayPreview();
    }
    if (
      target &&
      target.closest &&
      target.closest('#spend-form') &&
      (target.name === 'spend_date' || target.name === 'recalc_due')
    ) {
      updateSpendDeadlinePreview();
    }
    if (target && target.closest && target.closest('#spend-form')) {
      if (target.name === 'amount') {
        syncSpendCommissionField(false);
      } else if (target.name === 'commission_amount') {
        target.dataset.touched = '1';
        syncSpendCommissionField(false);
      }
    }
    if (target && target.closest && target.closest('#transaction-form')) {
      if (target.name === 'amount') {
        syncTransactionCommissionField(false);
      } else if (target.name === 'commission_amount') {
        target.dataset.touched = '1';
        syncTransactionCommissionField(false);
      }
    }
    if (target && target.closest && target.closest('#card-form')) {
      if (target.dataset && target.dataset.tariffField === '1') {
        target.dataset.touched = '1';
      }
      if (target.name === 'name') {
        autoFillCardTariffFromName(target.closest('#card-form'));
      }
    }
    if (target && target.id === 'template-search') {
      state.templateQuery = target.value || '';
      renderTemplateList();
    } else if (target && target.id === 'subscription-search') {
      state.subscriptionQuery = target.value || '';
      renderSubscriptionTemplateList();
    } else if (
      target &&
      target.name === 'remind_days' &&
      target.closest &&
      target.closest('#subscription-form')
    ) {
      target.closest('#subscription-form').dataset.remindTouched = '1';
    } else if (target && target.id === 'picker-amount') {
      state.pickerAmount = target.value || '';
      renderPaymentPickerResults();
    } else if (target && target.id === 'savings-modal-rate') {
      updateSavingsRateModalPreview();
    } else if (target && target.name === 'cash_monthly_limit') {
      syncCashLimitChipClasses(modalRoot, target.value);
    }
  }

  function handleModalChange(e) {
    const target = e.target;
    if (target && target.name === 'mode') {
      const partial = modalRoot.querySelector('#partial-fields');
      if (partial) partial.classList.toggle('hidden', target.value !== 'partial');
    }
    if (target && target.closest && target.closest('#pay-form')) {
      updatePayPreview();
    }
    if (
      target &&
      target.closest &&
      target.closest('#spend-form') &&
      (target.name === 'spend_date' || target.name === 'recalc_due')
    ) {
      updateSpendDeadlinePreview();
    }
    if (target && target.closest && target.closest('#spend-form') && target.name === 'operation_type') {
      syncSpendCommissionField(false);
    }
    if (target && target.id === 'tx-optype') {
      syncTransactionCommissionField(false);
    }
    if (target && target.id === 'card-type') {
      updateTypeFields();
    }
    if (target && target.id === 'subscription-period') {
      updateSubscriptionPeriodFields();
      const subForm = target.closest && target.closest('#subscription-form');
      if (subForm && subForm.dataset.remindTouched !== '1') {
        const remindInput = subForm.querySelector('input[name="remind_days"]');
        if (remindInput) remindInput.value = String(subscriptionRemindDefault(target.value));
      }
    }
    if (target && target.id === 'tx-type') {
      syncTransactionTypeFields();
    }
    if (target && target.id === 'tx-source') {
      syncTransferDestinationForSource();
      syncTransactionOperationTypeField();
    }
    if (target && target.id === 'account-type') {
      const row = modalRoot.querySelector('#account-primary-row');
      if (row) row.classList.toggle('hidden', target.value !== 'savings');
      const check = modalRoot.querySelector('#account-primary');
      if (check && target.value !== 'savings') check.checked = false;
    }
  }

  function handleModalSubmit(e) {
    const form = e.target;
    if (!form || !form.id) return;
    if (form.id === 'pay-form') {
      e.preventDefault();
      submitPayForm(form);
    } else if (form.id === 'spend-form') {
      e.preventDefault();
      submitSpendForm(form);
    } else if (form.id === 'quick-form') {
      e.preventDefault();
      submitQuickEditForm(form);
    } else if (form.id === 'subscription-form') {
      e.preventDefault();
      submitSubscriptionForm(form);
    } else if (form.id === 'card-form') {
      e.preventDefault();
      submitCardForm(form);
    } else if (form.id === 'transaction-form') {
      e.preventDefault();
      submitTransactionForm(form);
    } else if (form.id === 'account-form') {
      e.preventDefault();
      submitAccountForm(form);
    }
  }

  return {
    handleViewClick: handleViewClick,
    handleModalClick: handleModalClick,
    handleModalInput: handleModalInput,
    handleModalChange: handleModalChange,
    handleModalSubmit: handleModalSubmit,
  };
}
