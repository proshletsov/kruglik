// Домен чеков: настройки токена проверки, QR-сканер, черновик чека,
// просмотр позиций, фото чека на Яндекс Диске и загрузка товаров по API.
// Модуль не импортирует main.js: state, modalRoot и UI/backend-коллбэки
// передаются через init-объект createReceiptsUiController().

import { parseReceiptQr } from '../../tgcloud/lib/receipt-qr.js';
import { EXPENSE_CATEGORIES } from './constants.js';
import { esc, fmtMoney, formatDateRu } from './format.js';
import { dateHtml, moneyHtml, nbspText, nowrapHtml, wrapNumericUnits } from './format-ui.js';
import { icon } from './icons.js';

export function createReceiptsUiController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const modalRoot = opts.modalRoot || null;
  const toast = typeof opts.toast === 'function' ? opts.toast : function () {};
  const haptic = typeof opts.haptic === 'function' ? opts.haptic : function () {};
  const debugLog = typeof opts.debugLog === 'function' ? opts.debugLog : function () {};
  const callEndpoint =
    typeof opts.callEndpoint === 'function'
      ? opts.callEndpoint
      : function () { return Promise.reject(new Error('callEndpoint недоступен')); };
  const openModal = typeof opts.openModal === 'function' ? opts.openModal : function () {};
  const refresh =
    typeof opts.refresh === 'function'
      ? opts.refresh
      : function () { return Promise.resolve(); };
  const findTransactionById =
    typeof opts.findTransactionById === 'function'
      ? opts.findTransactionById
      : function () { return null; };
  const updateTransactionInCache =
    typeof opts.updateTransactionInCache === 'function'
      ? opts.updateTransactionInCache
      : function () {};
  const hasSyncSupport =
    typeof opts.hasSyncSupport === 'function' ? opts.hasSyncSupport : function () { return false; };
  const todayMonthKey =
    typeof opts.todayMonthKey === 'function' ? opts.todayMonthKey : function () { return ''; };

  function renderReceiptIntegrationHtml() {
    const hasToken = hasReceiptApiToken();
    return (
      '<div class="section-card">' +
      '<div class="section-title">' + icon('receipt') + ' Проверка чеков</div>' +
      '<div class="field-hint">Необязательный токен API proverkacheka.com: по QR чека подтягивает магазин и список товаров. Без токена операция сохраняется с суммой, датой и реквизитами ФНС. Токен не попадает в JSON-бэкап и не логируется.</div>' +
      '<div class="field"><label for="receipt-api-token">Токен API проверки чеков</label><input id="receipt-api-token" type="password" autocomplete="off" spellcheck="false" placeholder="' +
      (hasToken ? '•••••••• (токен сохранён)' : 'Вставьте токен proverkacheka.com') +
      '"></div>' +
      '<div class="field-hint">Статус: <b>' +
      (hasToken ? 'токен задан' : 'токен не задан') +
      '</b>. Токен хранится в сейфе/KV и не включается в резервную копию.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="save-receipt-token">' + icon('download') + ' Сохранить токен</button>' +
      (hasToken
        ? '<button type="button" class="btn btn-ghost danger" data-action="clear-receipt-token">Очистить токен</button>'
        : '') +
      '</div>'
    );
  }

  let qrDecoderPromise = null;

  function hasReceiptApiToken() {
    const settings = state.data && state.data.settings;
    if (!settings || typeof settings !== 'object') return false;
    if (settings.receipt_api_token_set === true) return true;
    // Совместимость со старым кэшем состояния, где ещё мог остаться сам токен.
    return (
      typeof settings.receipt_api_token === 'string' && Boolean(settings.receipt_api_token.trim())
    );
  }

  function hasReceiptPhotoSupport() {
    return Boolean(
      hasSyncSupport() &&
        window.CardMinderBackend.sync &&
        typeof window.CardMinderBackend.sync.uploadReceiptPhoto === 'function' &&
        typeof window.CardMinderBackend.sync.downloadReceiptPhoto === 'function',
    );
  }

  function canAttachReceiptPhoto() {
    return hasReceiptPhotoSupport() && Boolean(state.sync && state.sync.hasToken);
  }

  function stopReceiptScanner() {
    const scan = state.receiptScan;
    const video = modalRoot.querySelector('#receipt-scanner-video');
    if (scan) {
      scan.cancelled = true;
      if (scan.timer) clearTimeout(scan.timer);
      try {
        if (scan.stream && typeof scan.stream.getTracks === 'function') {
          scan.stream.getTracks().forEach(function (track) {
            try {
              track.stop();
            } catch (err) {
              /* noop */
            }
          });
        }
      } catch (err) {
        /* noop */
      }
      state.receiptScan = null;
    }
    if (video) {
      try {
        video.pause();
      } catch (err) {
        /* noop */
      }
      try {
        video.srcObject = null;
      } catch (err) {
        /* noop */
      }
    }
    const panel = modalRoot.querySelector('#receipt-scanner-panel');
    if (panel) panel.classList.add('hidden');
  }

  function setScannerStatus(text) {
    const el = modalRoot.querySelector('#receipt-scanner-status');
    if (el) el.textContent = String(text || '');
  }

  function loadQrDecoderScript() {
    if (typeof window !== 'undefined' && typeof window.CardMinderDecodeQr === 'function') {
      return Promise.resolve(true);
    }
    if (qrDecoderPromise) return qrDecoderPromise;
    qrDecoderPromise = new Promise(function (resolve) {
      try {
        const script = document.createElement('script');
        script.src =
          (typeof window !== 'undefined' && window.CARDMINDER_QR_DECODER_URL) ||
          './qr-decoder.js';
        script.async = true;
        script.onload = function () {
          resolve(typeof window.CardMinderDecodeQr === 'function');
        };
        script.onerror = function () {
          qrDecoderPromise = null;
          resolve(false);
        };
        document.head.appendChild(script);
      } catch (err) {
        qrDecoderPromise = null;
        resolve(false);
      }
    });
    return qrDecoderPromise;
  }

  function renderPendingReceiptPreview() {
    const box = modalRoot.querySelector('#receipt-pending-preview');
    if (!box) return;
    const r = state.pendingReceipt;
    if (!r) {
      box.innerHTML = '';
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    let statusText = '';
    if (state.receiptDetailsLoading) statusText = 'Загружаем товары чека…';
    else if (state.receiptDetailsError) statusText = '' + state.receiptDetailsError;
    else if (Array.isArray(r.items) && r.items.length) {
      statusText = 'Товаров в чеке: ' + r.items.length;
    } else if (!hasReceiptApiToken()) {
      statusText = 'Токен проверки чеков не задан — сохранены сумма, дата и реквизиты.';
    } else {
      statusText = 'Товары чека не загружены.';
    }
    const req = [];
    if (r.fn) req.push('ФН ' + r.fn);
    if (r.fd) req.push('ФД ' + r.fd);
    if (r.fp) req.push('ФП ' + r.fp);
    box.innerHTML =
      '<div class="receipt-preview-head"><b>' + icon('receipt') + ' Чек распознан</b>' +
      '<button type="button" class="inline-edit" data-modal-action="receipt-clear">Убрать чек</button></div>' +
      '<div class="receipt-preview-meta">' +
      (r.amount != null ? moneyHtml(Number(r.amount) || 0) : '—') +
      (r.date ? ' · ' + dateHtml(formatDateRu(r.date)) : '') +
      (r.time ? ' ' + nowrapHtml(esc(r.time)) : '') +
      '</div>' +
      (req.length ? '<div class="receipt-preview-req">' + esc(req.join(' · ')) + '</div>' : '') +
      (r.merchant ? '<div class="receipt-preview-merchant">' + esc(r.merchant) + '</div>' : '') +
      '<div class="receipt-preview-status">' +
      esc(statusText) +
      '</div>';
  }

  async function fetchPendingReceiptDetails(qrRaw) {
    const current = state.pendingReceipt;
    if (!hasReceiptApiToken() || !current || current.qr_raw !== qrRaw) {
      renderPendingReceiptPreview();
      return;
    }
    state.receiptDetailsLoading = true;
    state.receiptDetailsError = '';
    renderPendingReceiptPreview();
    try {
      const res = await callEndpoint('fetchReceiptDetails', { qr_raw: qrRaw });
      if (!state.pendingReceipt || state.pendingReceipt.qr_raw !== qrRaw) return;
      state.receiptDetailsLoading = false;
      const receipt = state.pendingReceipt;
      if (res && res.merchant) {
        receipt.merchant = String(res.merchant).slice(0, 120);
        const merchantInput = modalRoot.querySelector('#tx-merchant');
        if (merchantInput && !merchantInput.value.trim()) merchantInput.value = receipt.merchant;
      }
      if (res && Array.isArray(res.items)) receipt.items = res.items;
      if (
        res &&
        res.category_suggestion &&
        EXPENSE_CATEGORIES.indexOf(res.category_suggestion) >= 0
      ) {
        const catSelect = modalRoot.querySelector('#tx-category');
        if (catSelect) catSelect.value = res.category_suggestion;
      }
      renderPendingReceiptPreview();
    } catch (err) {
      if (!state.pendingReceipt || state.pendingReceipt.qr_raw !== qrRaw) return;
      state.receiptDetailsLoading = false;
      state.receiptDetailsError = (
        err && err.message
          ? err.message
          : 'Не удалось загрузить товары — сумма и дата уже подставлены'
      ).slice(0, 300);
      renderPendingReceiptPreview();
    }
  }

  function applyParsedReceipt(parsed) {
    state.pendingReceipt = {
      qr_raw: parsed.qr_raw || '',
      fn: parsed.fn || '',
      fd: parsed.fd || '',
      fp: parsed.fp || '',
      n: parsed.n != null ? parsed.n : null,
      date: parsed.date || '',
      time: parsed.time || '',
      amount: parsed.amount != null ? parsed.amount : null,
      merchant: '',
      items: [],
      yadisk_path: '',
    };
    state.receiptDetailsLoading = false;
    state.receiptDetailsError = '';
    const amountEl = modalRoot.querySelector('#tx-amount');
    if (amountEl && parsed.amount != null) amountEl.value = String(parsed.amount);
    const dateEl = modalRoot.querySelector('#tx-date');
    if (dateEl && parsed.date) dateEl.value = parsed.date;
    const qrTextEl = modalRoot.querySelector('#receipt-qr-text');
    if (qrTextEl) qrTextEl.value = '';
    renderPendingReceiptPreview();
    haptic('success');
    toast(
      nbspText(
        'Чек распознан: ' +
          fmtMoney(Number(parsed.amount) || 0) +
          ' · ' +
          formatDateRu(parsed.date),
      ),
    );
    fetchPendingReceiptDetails(parsed.qr_raw);
  }

  function handleScannedQrText(raw, fromCamera) {
    const parsed = parseReceiptQr(raw);
    if (!parsed.valid) {
      if (fromCamera) return false;
      toast('Строка не похожа на QR чека ФНС', 'error');
      return false;
    }
    stopReceiptScanner();
    applyParsedReceipt(parsed);
    return true;
  }

  async function openReceiptScanner() {
    const panel = modalRoot.querySelector('#receipt-scanner-panel');
    const video = modalRoot.querySelector('#receipt-scanner-video');
    const canvas = modalRoot.querySelector('#receipt-scanner-canvas');
    if (!panel || !video) return;
    stopReceiptScanner();
    panel.classList.remove('hidden');
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setScannerStatus('Камера недоступна — вставьте строку QR или выберите фото с QR.');
      return;
    }
    const scan = {
      cancelled: false,
      stream: null,
      timer: null,
      detector: null,
      video: video,
      canvas: canvas,
    };
    state.receiptScan = scan;
    setScannerStatus('Запрашиваем доступ к камере…');
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (err) {
      if (state.receiptScan === scan) {
        setScannerStatus(
          'Не удалось открыть камеру. Разрешите доступ или используйте вставку строки/фото.',
        );
      }
      return;
    }
    if (state.receiptScan !== scan || scan.cancelled) {
      try {
        stream.getTracks().forEach(function (track) {
          track.stop();
        });
      } catch (err) {
        /* noop */
      }
      return;
    }
    scan.stream = stream;
    try {
      video.srcObject = stream;
      await video.play();
    } catch (err) {
      setScannerStatus('Не удалось запустить камеру. Вставьте строку QR или выберите фото.');
      return;
    }
    if (typeof window.BarcodeDetector === 'function') {
      try {
        scan.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (err) {
        scan.detector = null;
      }
    }
    if (!scan.detector) {
      const loaded = await loadQrDecoderScript();
      if (!loaded && state.receiptScan === scan) {
        setScannerStatus(
          'JS-декодер QR недоступен — используйте вставку строки QR или фото.',
        );
      }
    }
    if (state.receiptScan !== scan || scan.cancelled) return;
    setScannerStatus('Наведите камеру на QR-код чека…');
    const tick = async function () {
      if (state.receiptScan !== scan || scan.cancelled) return;
      try {
        if (video.readyState >= 2 && video.videoWidth > 0) {
          let rawText = '';
          if (scan.detector) {
            const codes = await scan.detector.detect(video);
            if (codes && codes.length && codes[0].rawValue) {
              rawText = String(codes[0].rawValue);
            }
          }
          if (!rawText && scan.canvas) {
            if (typeof window.CardMinderDecodeQr !== 'function' && scan.detector) {
              if (!scan.fallbackRequested) {
                scan.fallbackRequested = true;
                await loadQrDecoderScript();
              }
            }
            if (state.receiptScan !== scan || scan.cancelled) return;
            if (typeof window.CardMinderDecodeQr === 'function') {
              const vw = video.videoWidth || 640;
              const vh = video.videoHeight || 480;
              const scale = Math.min(1, 720 / Math.max(vw, vh));
              const w = Math.max(1, Math.round(vw * scale));
              const h = Math.max(1, Math.round(vh * scale));
              scan.canvas.width = w;
              scan.canvas.height = h;
              const ctx = scan.canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, w, h);
                const imageData = ctx.getImageData(0, 0, w, h);
                rawText = window.CardMinderDecodeQr(imageData, { maxAttempts: 1 }) || '';
              }
            }
          }
          if (rawText) {
            const handled = handleScannedQrText(rawText, true);
            if (handled) return;
            setScannerStatus('QR найден, но это не строка чека ФНС. Наведите на QR чека…');
          }
        }
      } catch (err) {
        debugLog('receiptScannerTick', err);
      }
      if (state.receiptScan === scan && !scan.cancelled) {
        scan.timer = setTimeout(tick, 180);
      }
    };
    scan.timer = setTimeout(tick, 250);
  }

  async function handleReceiptImageFile(file) {
    if (!file || !/^image\//.test(String(file.type || ''))) {
      toast('Выберите изображение с QR-кодом чека', 'error');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast('Фото слишком большое (максимум 15 МБ)', 'error');
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise(function (resolve, reject) {
        const image = new Image();
        image.onload = function () {
          resolve(image);
        };
        image.onerror = function () {
          reject(new Error('Не удалось открыть изображение'));
        };
        image.src = url;
      });
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error('Некорректное изображение');
      const scale = Math.min(1, 1600 / Math.max(w0, h0));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas недоступен');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let rawText = '';
      if (typeof window.BarcodeDetector === 'function') {
        try {
          const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          const codes = await detector.detect(canvas);
          if (codes && codes.length && codes[0].rawValue) rawText = String(codes[0].rawValue);
        } catch (err) {
          rawText = '';
        }
      }
      if (!rawText) {
        const loaded = await loadQrDecoderScript();
        if (loaded) {
          toast('Распознаём QR-код…');
          await new Promise(function (resolve) {
            setTimeout(resolve, 20);
          });
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          rawText = window.CardMinderDecodeQr(imageData) || '';
        }
      }
      if (!rawText) {
        toast(
          'Не удалось найти QR-код на изображении — попробуйте фото чётче или вставьте строку QR',
          'error',
        );
        return;
      }
      handleScannedQrText(rawText, false);
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : 'Не удалось распознать QR'), 'error');
    } finally {
      try {
        URL.revokeObjectURL(url);
      } catch (err) {
        /* noop */
      }
    }
  }

  function pickReceiptImageFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      input.remove();
      if (file) handleReceiptImageFile(file);
    });
    document.body.appendChild(input);
    input.click();
  }

  async function pasteReceiptQrFromClipboard() {
    const input = modalRoot.querySelector('#receipt-qr-text');
    let text = '';
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.readText === 'function'
      ) {
        text = await navigator.clipboard.readText();
      }
    } catch (err) {
      text = '';
    }
    text = String(text == null ? '' : text).trim();
    if (!text) {
      if (input) input.focus();
      toast('Буфер обмена пуст или недоступен — вставьте строку QR в поле вручную', 'error');
      return;
    }
    if (input) input.value = text;
    handleScannedQrText(text, false);
  }

  function openReceiptModalById(id, month) {
    const tx = findTransactionById(id, month);
    if (!tx) {
      toast('Операция не найдена', 'error');
      return;
    }
    openReceiptModal(tx);
  }

  function openReceiptModal(tx) {
    const receipt = tx && tx.receipt_json && typeof tx.receipt_json === 'object' ? tx.receipt_json : {};
    const items = Array.isArray(receipt.items) ? receipt.items : [];
    const month = String(tx.date || '').slice(0, 7) || todayMonthKey();
    const row = function (label, value) {
      return (
        '<div class="receipt-info-row"><span>' +
        esc(label) +
        '</span><b>' +
        wrapNumericUnits(value || '—') +
        '</b></div>'
      );
    };
    const itemsHtml = items.length
      ? '<div class="receipt-items">' +
        items
          .map(function (it) {
            const name = it && it.name ? it.name : 'Позиция';
            const qty = it && it.quantity != null ? Number(it.quantity) : null;
            const price = it && it.price != null ? Number(it.price) : null;
            const sum = it && it.sum != null ? Number(it.sum) : null;
            const meta = [];
            if (qty != null && Number.isFinite(qty)) meta.push(qty + ' шт.');
            if (price != null && Number.isFinite(price)) meta.push(fmtMoney(price) + '/шт.');
            return (
              '<div class="receipt-item"><div class="receipt-item-main"><div class="receipt-item-name">' +
              esc(name) +
              '</div>' +
              (meta.length ? '<div class="receipt-item-meta">' + wrapNumericUnits(meta.join(' · ')) + '</div>' : '') +
              '</div><div class="receipt-item-sum">' +
              (sum != null && Number.isFinite(sum) ? moneyHtml(sum) : '') +
              '</div></div>'
            );
          })
          .join('') +
        '</div>'
      : '<div class="field-hint" id="receipt-details-status">Позиции чека пока не загружены.</div>';
    const hasToken = hasReceiptApiToken();
    const loadDetailsBtn =
      !items.length && receipt.qr_raw && hasToken
        ? '<button type="button" class="btn btn-ghost" data-modal-action="receipt-load-details" data-id="' +
          esc(String(tx.id)) +
          '" data-month="' +
          esc(month) +
          '">' + icon('refresh') + ' Загрузить товары по чеку</button>'
        : '';
    const canAttach = canAttachReceiptPhoto();
    const uploadDisabled = canAttach ? '' : ' disabled';
    let photoHint = '';
    if (!hasReceiptPhotoSupport()) {
      photoHint = 'Доступно в PWA/APK с подключённым Яндекс Диском.';
    } else if (!state.sync || !state.sync.hasToken) {
      photoHint = 'Подключите Яндекс Диск в Настройках, чтобы прикрепить фото чека.';
    } else {
      photoHint =
        'Фото сжимается до 1600px (JPEG) и сохраняется на Яндекс Диск: ' +
        (receipt.yadisk_path || 'app:/receipts/' + month + '/' + tx.id + '.jpg');
    }
    const photoHtml =
      '<div class="section-title receipt-photo-title">' + icon('cloud') + ' Фото чека</div>' +
      '<div class="field-hint">' +
      esc(photoHint) +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-modal-action="receipt-upload-photo" data-id="' +
      esc(String(tx.id)) +
      '" data-month="' +
      esc(month) +
      '"' +
      uploadDisabled +
      '>' + icon('cloud') + ' Прикрепить фото чека (Яндекс Диск)</button>' +
      (receipt.yadisk_path
        ? '<button type="button" class="btn btn-ghost" data-modal-action="receipt-show-photo" data-path="' +
          esc(receipt.yadisk_path) +
          '">' + icon('info') + ' Просмотреть фото</button>'
        : '') +
      '<div id="receipt-photo-box" class="receipt-photo-box"></div>';
    const title = tx.merchant || receipt.merchant || tx.category || 'Чек';
    openModal(
      '<div class="modal-header"><div class="modal-title">' + icon('receipt') + ' Чек · ' +
        esc(title) +
        '</div><button type="button" class="modal-close" data-modal-action="close" aria-label="Закрыть">' + icon('x') + '</button></div>' +
        '<div class="receipt-info">' +
        row('Магазин', tx.merchant || receipt.merchant || '') +
        row('Сумма', fmtMoney(Number(tx.amount) || 0)) +
        row(
          'Дата и время',
          formatDateRu(tx.date) + (receipt.time ? ' ' + receipt.time : ''),
        ) +
        row('Категория', tx.category || '') +
        '</div>' +
        '<div class="receipt-info receipt-requisites">' +
        row('ФН', receipt.fn || '') +
        row('ФД', receipt.fd || '') +
        row('ФП', receipt.fp || '') +
        row('Признак расчёта', receipt.n != null ? String(receipt.n) : '') +
        '</div>' +
        (receipt.qr_raw
          ? '<details class="receipt-qr-details"><summary>Строка QR</summary><code class="receipt-qr-raw">' +
            esc(receipt.qr_raw) +
            '</code></details>'
          : '') +
        '<div class="section-title receipt-items-title">' + icon('cart') + ' Позиции</div>' +
        itemsHtml +
        loadDetailsBtn +
        '<div class="receipt-photo-section">' +
        photoHtml +
        '</div>' +
        '<div class="modal-actions"><button type="button" class="btn btn-ghost" data-modal-action="close">Закрыть</button></div>',
    );
  }

  async function loadReceiptDetailsForTransaction(id, month) {
    if (state.receiptDetailsBusy) return;
    const tx = findTransactionById(id, month);
    if (!tx || !tx.receipt_json || !tx.receipt_json.qr_raw) {
      toast('В операции нет строки QR чека', 'error');
      return;
    }
    if (!hasReceiptApiToken()) {
      toast('Укажите токен проверки чеков в Настройках', 'error');
      return;
    }
    state.receiptDetailsBusy = true;
    const statusEl = modalRoot.querySelector('#receipt-details-status');
    if (statusEl) statusEl.textContent = 'Загружаем товары чека…';
    const btn = modalRoot.querySelector('[data-modal-action="receipt-load-details"]');
    if (btn) btn.disabled = true;
    const m = month || String(tx.date || '').slice(0, 7);
    try {
      const res = await callEndpoint('fetchReceiptDetails', {
        qr_raw: tx.receipt_json.qr_raw,
      });
      const receipt = { ...tx.receipt_json };
      if (res && res.merchant) receipt.merchant = res.merchant;
      if (res && Array.isArray(res.items)) receipt.items = res.items;
      if (res && res.total != null && receipt.amount == null) receipt.amount = res.total;
      const upd = await callEndpoint('updateTransactionReceipt', {
        id: String(tx.id),
        month: m,
        receipt_json: receipt,
      });
      const updatedTx = upd && upd.transaction ? upd.transaction : { ...tx, receipt_json: receipt };
      updateTransactionInCache(updatedTx, m);
      haptic('success');
      toast('Товары чека загружены');
      await refresh();
      openReceiptModal(findTransactionById(id, m) || updatedTx);
    } catch (err) {
      haptic('error');
      const msg = err && err.message ? err.message : String(err);
      if (statusEl) statusEl.textContent = '' + msg;
      toast('' + msg, 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.receiptDetailsBusy = false;
    }
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : '');
      };
      reader.onerror = function () {
        reject(new Error('Не удалось прочитать изображение'));
      };
      reader.readAsDataURL(blob);
    });
  }

  async function compressReceiptPhoto(file) {
    if (!file || !/^image\//.test(String(file.type || ''))) {
      throw new Error('Выберите изображение');
    }
    if (file.size > 20 * 1024 * 1024) throw new Error('Фото слишком большое (максимум 20 МБ)');
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise(function (resolve, reject) {
        const image = new Image();
        image.onload = function () {
          resolve(image);
        };
        image.onerror = function () {
          reject(new Error('Не удалось открыть фото'));
        };
        image.src = url;
      });
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) throw new Error('Некорректное изображение');
      const scale = Math.min(1, 1600 / Math.max(w0, h0));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas недоступен');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(function (resolve) {
        canvas.toBlob(resolve, 'image/jpeg', 0.8);
      });
      if (!blob) throw new Error('Не удалось сжать фото');
      const base64 = await blobToBase64(blob);
      return { base64: base64, mime: 'image/jpeg' };
    } finally {
      try {
        URL.revokeObjectURL(url);
      } catch (err) {
        /* noop */
      }
    }
  }

  function pickReceiptPhotoFile(id, month) {
    if (!canAttachReceiptPhoto()) {
      toast('Подключите Яндекс Диск в Настройках', 'error');
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', function () {
      const file = input.files && input.files[0];
      input.remove();
      if (file) uploadReceiptPhotoAction(file, id, month);
    });
    document.body.appendChild(input);
    input.click();
  }

  async function uploadReceiptPhotoAction(file, id, month) {
    if (state.receiptPhotoBusy) return;
    if (!canAttachReceiptPhoto()) {
      toast('Подключите Яндекс Диск в Настройках', 'error');
      return;
    }
    const tx = findTransactionById(id, month);
    if (!tx) {
      toast('Операция не найдена', 'error');
      return;
    }
    state.receiptPhotoBusy = true;
    const box = modalRoot.querySelector('#receipt-photo-box');
    if (box) box.innerHTML = '<div class="field-hint">' + icon('clock') + ' Сжимаем и загружаем фото…</div>';
    const m = month || String(tx.date || '').slice(0, 7);
    try {
      const compressed = await compressReceiptPhoto(file);
      const up = await window.CardMinderBackend.sync.uploadReceiptPhoto({
        tx_id: String(id),
        month: m,
        base64: compressed.base64,
        mime: compressed.mime,
      });
      const receipt = {
        ...(tx.receipt_json || {}),
        yadisk_path: (up && (up.yadisk_path || up.path)) || '',
      };
      const upd = await callEndpoint('updateTransactionReceipt', {
        id: String(id),
        month: m,
        receipt_json: receipt,
      });
      const updatedTx = upd && upd.transaction ? upd.transaction : { ...tx, receipt_json: receipt };
      updateTransactionInCache(updatedTx, m);
      haptic('success');
      toast('Фото чека загружено на Яндекс Диск');
      await refresh();
      openReceiptModal(findTransactionById(id, m) || updatedTx);
    } catch (err) {
      haptic('error');
      const msg = err && err.message ? err.message : String(err);
      if (box) box.innerHTML = '<div class="field-hint">' + icon('alert') + ' ' + esc(msg) + '</div>';
      toast('' + msg, 'error');
    } finally {
      state.receiptPhotoBusy = false;
    }
  }

  async function showReceiptPhotoAction(path) {
    if (
      !hasReceiptPhotoSupport() ||
      typeof window.CardMinderBackend.sync.downloadReceiptPhoto !== 'function'
    ) {
      toast('Фото доступно только в PWA/APK', 'error');
      return;
    }
    const box = modalRoot.querySelector('#receipt-photo-box');
    if (box) box.innerHTML = '<div class="field-hint">' + icon('clock') + ' Загружаем фото с Яндекс Диска…</div>';
    try {
      const res = await window.CardMinderBackend.sync.downloadReceiptPhoto({
        yadisk_path: path,
      });
      const base64 = String((res && res.base64) || '').trim();
      if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        throw new Error('Повреждённые данные фото чека');
      }
      if (box) {
        box.innerHTML =
          '<img class="receipt-photo-img" src="data:image/jpeg;base64,' +
          base64 +
          '" alt="Фото чека">';
      }
    } catch (err) {
      haptic('error');
      const msg = err && err.message ? err.message : String(err);
      if (box) box.innerHTML = '<div class="field-hint">' + icon('alert') + ' ' + esc(msg) + '</div>';
      toast('' + msg, 'error');
    }
  }

  async function saveReceiptTokenAction(btn) {
    if (state.busy) return;
    const input = document.getElementById('receipt-api-token');
    const value = String(input ? input.value : '').trim();
    if (!value) {
      toast('Введите токен проверки чеков', 'error');
      return;
    }
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', { receipt_api_token: value });
      haptic('success');
      toast('Токен проверки чеков сохранён');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function clearReceiptTokenAction(btn) {
    if (state.busy) return;
    if (!window.confirm('Очистить токен проверки чеков?')) return;
    state.busy = true;
    if (btn) btn.disabled = true;
    try {
      await callEndpoint('saveSettings', { receipt_api_token: '' });
      haptic('success');
      toast('Токен проверки чеков очищен');
      await refresh();
    } catch (err) {
      haptic('error');
      toast('' + (err && err.message ? err.message : String(err)), 'error');
      if (btn) btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  function resetReceiptDraft() {
    stopReceiptScanner();
    state.pendingReceipt = null;
    state.receiptDetailsLoading = false;
    state.receiptDetailsError = '';
  }

  return {
    renderReceiptIntegrationHtml: renderReceiptIntegrationHtml,
    hasReceiptApiToken: hasReceiptApiToken,
    hasReceiptPhotoSupport: hasReceiptPhotoSupport,
    canAttachReceiptPhoto: canAttachReceiptPhoto,
    stopReceiptScanner: stopReceiptScanner,
    setScannerStatus: setScannerStatus,
    loadQrDecoderScript: loadQrDecoderScript,
    renderPendingReceiptPreview: renderPendingReceiptPreview,
    fetchPendingReceiptDetails: fetchPendingReceiptDetails,
    applyParsedReceipt: applyParsedReceipt,
    handleScannedQrText: handleScannedQrText,
    openReceiptScanner: openReceiptScanner,
    handleReceiptImageFile: handleReceiptImageFile,
    pickReceiptImageFile: pickReceiptImageFile,
    pasteReceiptQrFromClipboard: pasteReceiptQrFromClipboard,
    openReceiptModalById: openReceiptModalById,
    openReceiptModal: openReceiptModal,
    loadReceiptDetailsForTransaction: loadReceiptDetailsForTransaction,
    blobToBase64: blobToBase64,
    compressReceiptPhoto: compressReceiptPhoto,
    pickReceiptPhotoFile: pickReceiptPhotoFile,
    uploadReceiptPhotoAction: uploadReceiptPhotoAction,
    showReceiptPhotoAction: showReceiptPhotoAction,
    saveReceiptTokenAction: saveReceiptTokenAction,
    clearReceiptTokenAction: clearReceiptTokenAction,
    resetReceiptDraft: resetReceiptDraft,
  };
}
