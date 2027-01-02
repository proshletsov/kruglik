// Лёгкий E2E smoke-тест Круглик PWA (Chromium, мобильный вьюпорт 390x844).
// Проверяет: загрузку без ошибок, создание сейфа, добавление карты,
// регистрацию Service Worker и перезагрузку в offline.
// Запуск: npm run test:e2e (собирает dist-pwa и поднимает локальный сервер).

import { test, expect } from '@playwright/test';
import { addMonthsClamped } from '../webapp/src/constants.js';
import { computeFixedNextStatement } from '../tgcloud/lib/dates.js';

const PASSPHRASE = 'test-passphrase-123';
const QR_FN = ['92814403', '00012345'].join('');
const QR_FP = ['9876543', '210'].join('');
const QR_STR =
  't=20261225T2030&s=3450.00&fn=' + QR_FN + '&i=123456&fp=' + QR_FP + '&n=1';

function formatRuDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? m[3] + '.' + m[2] + '.' + m[1] : '—';
}

function addDaysIso(iso, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + Number(days) * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

test.beforeEach(async ({ context }) => {
  // Детерминированный кэш курсов ЦБ (USD 80, EUR 90) и запрет реальной сети.
  await context.route('https://www.cbr.ru/**', function (route) {
    return route.abort();
  });
  await context.route('https://www.cbr-xml-daily.ru/**', function (route) {
    return route.abort();
  });
  await context.addInitScript(function () {
    try {
      if (String(location.search || '').indexOf('nocbr=1') >= 0) return;
      if (localStorage.getItem('cardminder_cbr_rates_v1')) return;
      localStorage.setItem(
        'cardminder_cbr_rates_v1',
        JSON.stringify({
          rates: { USD: 80, EUR: 90 },
          date: '2026-12-29',
          fetched_at: new Date().toISOString(),
          source: 'cbr',
        }),
      );
    } catch (e) {}
  });
});

async function patchAutoSyncOffline(page) {
  // После reload токен уже сохранён: чтобы автосинхронизация при разблокировке
  // не меняла dirty-флаг и не открывала модалку при тестовом токене, имитируем
  // отсутствие сети (auto-sync молча оставляет dirty-флаг).
  await page.addInitScript(function () {
    let backendValue = null;
    try {
      Object.defineProperty(window, 'CardMinderBackend', {
        configurable: true,
        get: function () {
          return backendValue;
        },
        set: function (value) {
          backendValue = value;
          if (value && value.sync && typeof value.sync.now === 'function') {
            value.sync.now = async function () {
              const err = new Error('Нет связи с Яндексом');
              err.code = 'NETWORK';
              throw err;
            };
          }
          if (value && value.telegramBridge && typeof value.telegramBridge.now === 'function') {
            value.telegramBridge.now = async function () {
              const err = new Error('Нет связи с Яндексом');
              err.code = 'NETWORK';
              throw err;
            };
          }
        },
      });
    } catch (e) {}
  });
}

function mskMonthNow() {
  return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

async function setOperationsMonth(page, month) {
  await page.locator('input[data-month-target="operations"]').evaluate(function (el, value) {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, month);
}

async function openSecondary(page, tab) {
  await page.click('#menu-btn');
  const item = page.locator(
    '[data-modal-action="open-secondary"][data-tab="' + tab + '"]',
  );
  await expect(item).toBeVisible();
  await item.click();
}


async function openLocalDonateSettings(page, context) {
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });
  await page.addInitScript(function () {
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 25000 });
  await openSecondary(page, 'backup');
  await expect(page.locator('#donate-card')).toBeVisible({ timeout: 10000 });
}

test('PWA: загрузка → сейф → карта → SW offline', async ({ page, context }) => {
  const consoleErrors = [];
  const pageErrors = [];
  const telegramRequests = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  page.on('request', function (req) {
    if (req.url().indexOf('telegram.org') >= 0) telegramRequests.push(req.url());
  });
  // Офлайн-сценарий: внешний telegram-web-app.js недоступен.
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  // 1. Загрузка: экран создания сейфа.
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.evaluate(function () {
    try {
      localStorage.setItem(
        'cardminder_state_cache',
        JSON.stringify({ at: 1, data: { cards: [{ name: 'LEGACY_SECRET', debt: 999 }] } }),
      );
    } catch (e) {}
  });
  await expect(page.locator('[data-action="vault-create"]')).toBeVisible();

  // 2. Создание зашифрованного сейфа (явно включаем «Вход без пароля» для офлайн-авто-входа).
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.check('#vault-passwordless');
  await page.click('[data-action="vault-create"]');

  // Онбординг после создания — закрываем.
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // 3. Вкладка «Платежи» с кнопкой добавления карты.
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 15000 });

  // 4. Добавление карты (пустой шаблон → floating_grace).
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Тестовая карта');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('body')).toContainText('Тестовая карта', { timeout: 15000 });
  // Шкала карты: длина отрезка соответствует оставшимся дням от полного срока.
  const cardRulerInfo = await page
    .locator('.card', { hasText: 'Тестовая карта' })
    .evaluate(function (card) {
      const status = String(
        (card.querySelector('.status-badge') || {}).textContent || '',
      ).trim();
      const edge = String(
        (card.querySelector('.grace-ruler-wrap .grace-ruler-edge:last-child') || {})
          .textContent || '',
      ).trim();
      const statusMatch = /^Через (\d+) дн\.$/.exec(status);
      const spanMatch = /^(\d+)\s*дн\.(?:\s*·\s*ост\.\s*\d+\s*дн\.)?$/.exec(edge);
      const ruler = card.querySelector('.grace-ruler');
      return {
        daysLeft: statusMatch ? Number(statusMatch[1]) : null,
        span: spanMatch ? Number(spanMatch[1]) : null,
        pct: ruler ? parseFloat(ruler.style.getPropertyValue('--ruler-pos')) : NaN,
      };
    });
  expect(cardRulerInfo.daysLeft).toBeGreaterThan(0);
  expect(cardRulerInfo.span).toBeGreaterThan(0);
  expect(cardRulerInfo.pct).toBe(
    Math.min(100, Math.round((cardRulerInfo.daysLeft / cardRulerInfo.span) * 100)),
  );
  // M-4: в local/PWA кэш состояния только в зашифрованном виде, legacy-ключи удалены.
  await expect
    .poll(
      function () {
        return page.evaluate(function () {
          return Boolean(localStorage.getItem('cardminder_state_cache_local_v3'));
        });
      },
      { timeout: 10000 },
    )
    .toBe(true);
  const localCacheDump = await page.evaluate(function () {
    const all = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      all[k] = localStorage.getItem(k);
    }
    return all;
  });
  expect(localCacheDump.cardminder_state_cache).toBeUndefined();
  expect(localCacheDump.cardminder_state_cache_local_v2).toBeUndefined();
  expect(localCacheDump.cardminder_state_cache_local_v3 || '').toContain('cardminder-vault-v1');
  expect(JSON.stringify(localCacheDump)).not.toContain('LEGACY_SECRET');
  expect(localCacheDump.cardminder_state_cache_local_v3 || '').not.toContain('Тестовая карта');
  expect(localCacheDump.cardminder_state_cache_local_v3 || '').not.toContain('5000');

  // Вкладка «Бэкап»: блок «Уведомления в Telegram» доступен без токенов/Chat ID.
  await openSecondary(page, 'backup');
  await expect(page.locator('#tg-notify-toggle')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('body')).toContainText('Уведомления в Telegram');
  await page.click('[data-tab="cards"]');

  // 5. Service Worker: готов и управляет страницей после перезагрузки.
  await page.evaluate(function () {
    return navigator.serviceWorker.ready;
  });
  await page.reload({ waitUntil: 'load' });
  const controlled = await page.evaluate(function () {
    return Boolean(navigator.serviceWorker.controller);
  });
  expect(controlled).toBe(true);

  // 6. Offline: страница должна подняться из кэша SW.
  // Включённый «Вход без пароля» (indexeddb-key) разблокирует сейф автоматически,
  // поэтому офлайн-запуск приводит сразу к списку платежей с нашей картой.
  await context.setOffline(true);
  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('.card-name', { hasText: 'Тестовая карта' })).toBeVisible({
    timeout: 20000,
  });
  await context.setOffline(false);

  // 6b. PWA с экрана «Домой» не тянула внешний telegram-web-app.js (до Telegram Desktop шага).
  expect(telegramRequests).toEqual([]);

  // 6c. Telegram Desktop + повторный переход с длинным #tgWebAppData:
  // SW не должен отдавать ERR_FAILED (даже если navigation fetch падает),
  // а на tdesktop SW обязан сняться (unregister).
  const longTgData =
    '#tgWebAppData=' +
    encodeURIComponent(
      'user=' +
        encodeURIComponent(JSON.stringify({ id: 777, first_name: 'Desktop' })) +
        '&auth_date=1&hash=' +
        'a'.repeat(64),
    ) +
    '&tgWebAppPlatform=tdesktop&tgWebAppVersion=8.0';
  await context.setOffline(true);
  await page.goto('/?reopen=1' + longTgData, { waitUntil: 'load' });
  await expect(page.locator('.card-name', { hasText: 'Тестовая карта' })).toBeVisible({
    timeout: 20000,
  });
  await context.setOffline(false);
  await page.waitForFunction(
    async function () {
      if (!navigator.serviceWorker || !navigator.serviceWorker.getRegistrations) return true;
      return (await navigator.serviceWorker.getRegistrations()).length === 0;
    },
    null,
    { timeout: 10000 },
  );

  // 7. Без необработанных исключений страницы.
  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Вход без пароля: включение в настройках → reload открывает главный экран', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('#vault-passwordless')).not.toBeChecked();
  await expect(page.locator('label[for="vault-passwordless"]')).toHaveText(
    'Не запрашивать пароль на этом устройстве',
  );
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  await page.click('#menu-btn');
  await page.click('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(page.locator('[data-action="enable-passwordless"]')).toBeVisible({
    timeout: 10000,
  });
  await page.click('[data-action="enable-passwordless"]');
  await expect(page.locator('[data-action="disable-passwordless"]')).toBeVisible({
    timeout: 10000,
  });
  await expect(page.locator('body')).toContainText('Вход без пароля: включён');
  const status = await page.evaluate(function () {
    return window.CardMinderBackend.vault.passwordlessUnlockStatus();
  });
  expect(status.enabled).toBe(true);

  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 25000 });
  await expect(page.locator('#vault-pass')).toHaveCount(0);
});

test('Вход без пароля: выключение → блокировка и reload снова просят пароль', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.check('#vault-passwordless');
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 25000 });
  await expect(page.locator('#vault-pass')).toHaveCount(0);

  await page.click('#menu-btn');
  await page.click('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(page.locator('[data-action="disable-passwordless"]')).toBeVisible({
    timeout: 10000,
  });
  await page.click('[data-action="disable-passwordless"]');
  await expect(page.locator('[data-action="enable-passwordless"]')).toBeVisible({
    timeout: 10000,
  });
  await expect(page.locator('body')).toContainText('Вход без пароля: выключен');
  const status = await page.evaluate(function () {
    return window.CardMinderBackend.vault.passwordlessUnlockStatus();
  });
  expect(status.enabled).toBe(false);

  await page.click('[data-action="lock-vault"]');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  await page.fill('#vault-pass', PASSPHRASE);
  await page.click('[data-action="vault-unlock"]');
  await expect(page.locator('#vault-pass')).toHaveCount(0);
  await page.click('.tab-btn[data-tab="cards"]');
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.payments-topbar')).toHaveCount(0);
});

test('Шаблон ВТБ и списание лимита вывода в грейс', async ({ page }) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 15000 });
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="vtb110"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await expect(page.locator('#card-form input[name="name"]')).toHaveValue('ВТБ');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  await expect(page.locator('#card-form input[name="cash_first_month_limit"]')).toHaveValue('100000');

  // Мобильная форма «Новая карта» (ВТБ) не распирает экран по ширине (iOS overflow-x).
  const cardFormOverflow = await page.evaluate(function () {
    const doc = document.documentElement;
    const form = document.querySelector('#card-form');
    const modal = document.querySelector('.modal');
    const fields = Array.from(document.querySelectorAll('#card-form input, #card-form select'));
    const outside = fields
      .map(function (el) {
        const rect = el.getBoundingClientRect();
        return {
          name: el.getAttribute('name') || el.getAttribute('type') || el.tagName,
          left: rect.left,
          right: rect.right,
        };
      })
      .filter(function (item) {
        return item.left < -0.5 || item.right > window.innerWidth + 0.5;
      });
    return {
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      innerWidth: window.innerWidth,
      bodyScrollWidth: document.body.scrollWidth,
      formScrollWidth: form ? form.scrollWidth : 0,
      formClientWidth: form ? form.clientWidth : 0,
      modalRight: modal ? modal.getBoundingClientRect().right : 0,
      outside: outside,
    };
  });
  expect(cardFormOverflow.docScrollWidth).toBeLessThanOrEqual(cardFormOverflow.innerWidth);
  expect(cardFormOverflow.bodyScrollWidth).toBeLessThanOrEqual(cardFormOverflow.innerWidth);
  expect(cardFormOverflow.docClientWidth).toBeLessThanOrEqual(cardFormOverflow.innerWidth);
  expect(cardFormOverflow.formScrollWidth).toBeLessThanOrEqual(cardFormOverflow.formClientWidth + 1);
  expect(cardFormOverflow.modalRight).toBeLessThanOrEqual(cardFormOverflow.innerWidth + 0.5);
  expect(cardFormOverflow.outside).toEqual([]);

  // iOS Safari принудительно зумит экран при фокусе на поле с font-size < 16px.
  const smallFields = await page.evaluate(function () {
    return Array.from(document.querySelectorAll('input, select, textarea'))
      .filter(function (el) {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      })
      .map(function (el) {
        const style = getComputedStyle(el);
        return {
          name: el.getAttribute('name') || el.id || el.getAttribute('type') || el.tagName,
          fontSize: parseFloat(style.fontSize),
        };
      })
      .filter(function (item) {
        return !(item.fontSize >= 16);
      });
  });
  expect(smallFields).toEqual([]);

  await page.fill('#card-form input[name="debt"]', '10000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('body')).toContainText('ВТБ', { timeout: 15000 });
  const cashNote = page.locator('.cash-allowance-note').first();
  await expect(cashNote).toBeVisible();
  await expect(cashNote).toContainText('100 000');

  await page.click('[data-action="add-spend"]');
  await expect(page.locator('#spend-form')).toBeVisible();
  await page.fill('#spend-form input[name="amount"]', '80000');
  await page.selectOption('#spend-form select[name="operation_type"]', 'atm');
  await page.click('#spend-form button[type="submit"]');
  await expect(page.locator('.cash-allowance-note').first()).toContainText('20 000', {
    timeout: 15000,
  });

  // Переключение темы оформления на светлую (вкладка «Бэкап»).
  await openSecondary(page, 'backup');
  const lightThemeBtn = page.locator('[data-action="set-theme"][data-theme-value="light"]');
  await expect(lightThemeBtn).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[data-action="set-theme"][data-theme-value="auto"]')).toBeVisible();
  await expect(page.locator('[data-action="set-theme"][data-theme-value="dark"]')).toBeVisible();
  await lightThemeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(lightThemeBtn).toHaveAttribute('aria-pressed', 'true');
  const lightThemeState = await page.evaluate(function () {
    const meta = document.querySelector('meta[name="theme-color"]');
    return {
      stored: localStorage.getItem('cardminder_theme'),
      meta: meta ? meta.getAttribute('content') : '',
      bg: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(document.body).color,
      docScrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(lightThemeState.stored).toBe('light');
  expect(lightThemeState.meta.toLowerCase()).toBe('#f3efe6');
  expect(lightThemeState.bg).toBe('rgb(243, 239, 230)');
  expect(lightThemeState.text).toBe('rgb(30, 27, 22)');
  expect(lightThemeState.docScrollWidth).toBeLessThanOrEqual(lightThemeState.innerWidth);
});

test('Поиск и чипы-фильтры шаблонов карт', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 15000 });
  await page.click('[data-action="add-card"]');
  const search = page.locator('#template-search');
  const items = page.locator('#template-list .template-item');
  await expect(search).toBeVisible();
  await expect(search).toHaveAttribute('placeholder', 'Поиск банка или шаблона…');
  const total = await items.count();
  expect(total).toBeGreaterThanOrEqual(15);
  await expect(
    page.locator('[data-modal-action="set-template-group"][data-group="all"]'),
  ).toHaveClass(/active/);

  // На узком экране 360px поиск и чипы помещаются без горизонтального скролла страницы.
  const chipsOverflow = await page.evaluate(function () {
    const el = document.querySelector('.template-chips');
    return el ? el.scrollWidth - el.clientWidth : -1;
  });
  expect(chipsOverflow).toBeLessThanOrEqual(1);

  // Поиск по синониму + чип «Кредитки» (AND).
  await search.fill('тинькофф');
  await expect(items).toHaveCount(3);
  await expect(page.locator('#template-list')).toContainText('Т-Банк Платинум');
  await expect(page.locator('[data-modal-action="clear-template-search"]')).toBeVisible();
  await page.click('[data-modal-action="set-template-group"][data-group="credit"]');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#template-list')).not.toContainText('Кубышка');
  await expect(page.locator('#template-list')).toContainText('Т-Банк Кредитка');

  // Пустое состояние: заглушка, сброс и всегда доступная «Пустая карта».
  await search.fill('несуществующийбанк');
  await expect(items).toHaveCount(0);
  await expect(page.locator('.template-empty')).toContainText('Ничего не найдено');
  await expect(page.locator('[data-modal-action="reset-template-filter"]')).toBeVisible();
  await expect(page.locator('[data-modal-action="pick-template"][data-key="blank"]')).toBeVisible();
  await page.click('[data-modal-action="reset-template-filter"]');
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(total);
  await expect(
    page.locator('[data-modal-action="set-template-group"][data-group="all"]'),
  ).toHaveClass(/active/);

  // Чип «Рассрочки и BNPL».
  await page.click('[data-modal-action="set-template-group"][data-group="installment"]');
  await expect(items).toHaveCount(8);
  await expect(page.locator('#template-list')).toContainText('Ozon · Рассрочка');
  await expect(page.locator('#template-list')).toContainText('Сбер · Фикс (старый тариф)');
  await expect(page.locator('#template-list')).toContainText('Порублю · М.Видео / Эльдорадо');
  await expect(page.locator('#template-list')).not.toContainText('Альфа-Банк · 100 дней');

  // Синоним «вайлдберриз» и кнопка очистки поиска (чип сохраняется).
  await search.fill('вайлдберриз');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#template-list')).toContainText('WB Кэш');
  await page.click('[data-modal-action="clear-template-search"]');
  await expect(search).toHaveValue('');
  await expect(items).toHaveCount(8);
  await expect(page.locator('[data-modal-action="clear-template-search"]')).not.toBeVisible();

  // Повторное открытие модалки сбрасывает поиск и чип.
  await page.click('.modal-close[data-modal-action="close"]');
  await page.click('[data-action="add-card"]');
  await expect(page.locator('#template-search')).toHaveValue('');
  await expect(
    page.locator('[data-modal-action="set-template-group"][data-group="all"]'),
  ).toHaveClass(/active/);
  await expect(items).toHaveCount(total);

  // Отфильтрованный шаблон открывает форму карты с нужными данными.
  await page.fill('#template-search', 'гпб');
  await expect(items).toHaveCount(1);
  await page.click('[data-modal-action="pick-template"][data-key="gazprombank180"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await expect(page.locator('#card-form input[name="name"]')).toHaveValue('Газпромбанк');
});

test('Бэкап: только Яндекс Диск и локальный файл, без Google Диска', async ({ page }) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await openSecondary(page, 'backup');
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toMatch(/Google Диск|Google Drive|oauth-google/i);
  await expect(page.locator('body')).toContainText('Яндекс Диск');
  await expect(page.locator('body')).toContainText('Резервная копия и перенос');
  await expect(page.locator('[data-action="google-oauth"]')).toHaveCount(0);
  await expect(page.locator('[data-action="google-manual-modal"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Адрес сервера');
  await expect(page.locator('body')).not.toContainText('Режим и сервер');
});

test('Подписки: каталог, поиск, триал +1/+3 мес, долгосрочная 2031 и сводка', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  const section = page.locator('#subscriptions-section');
  await expect(section).toBeVisible({ timeout: 15000 });
  await expect(section).toContainText('Подписки');
  await expect(section).toContainText('В среднем в месяц');
  await expect(page.locator('[data-action="add-subscription"]')).toBeVisible();

  // Пикер: живой поиск по названию/категории, 16px на iOS, «Своя подписка».
  await page.click('[data-action="add-subscription"]');
  const search = page.locator('#subscription-search');
  await expect(search).toBeVisible();
  const searchFontSize = await search.evaluate(function (el) {
    return parseFloat(getComputedStyle(el).fontSize);
  });
  expect(searchFontSize).toBeGreaterThanOrEqual(16);
  await expect(page.locator('.subscription-template-item', { hasText: 'Яндекс Плюс' })).toBeVisible();
  await expect(page.locator('.subscription-template-item', { hasText: 'ChatGPT Plus' })).toBeVisible();
  await expect(
    page.locator('[data-modal-action="pick-subscription-template"][data-key="custom"]'),
  ).toContainText('Своя подписка');

  await search.fill('кино');
  await expect(page.locator('.subscription-template-item', { hasText: 'Кинопоиск' })).toBeVisible();
  await expect(page.locator('.subscription-template-item', { hasText: 'Яндекс Плюс' })).toHaveCount(0);
  await search.fill('ии');
  await expect(page.locator('.subscription-template-item', { hasText: 'ChatGPT Plus' })).toBeVisible();
  await expect(page.locator('.subscription-template-item', { hasText: 'Кинопоиск' })).toHaveCount(0);
  await page.fill('#subscription-search', 'несуществующийсервис');
  await expect(page.locator('.subscription-template-list .template-empty')).toContainText('Ничего не найдено');
  await page.click('[data-modal-action="reset-subscription-search"]');
  await expect(search).toHaveValue('');
  await expect(page.locator('.subscription-template-item', { hasText: 'Яндекс Плюс' })).toBeVisible();
  await search.fill('касперский');
  await expect(
    page.locator('.subscription-template-item', { hasText: 'Касперский' }),
  ).toContainText('1 199 ₽/год · ≈ 99,92 ₽/мес');
  await search.fill('playstation');
  await expect(
    page.locator('.subscription-template-item', { hasText: 'PlayStation Plus' }),
  ).toContainText('$80/год · ≈ $6,67/мес');

  // Создание из шаблона с триалом +1 мес.
  await search.fill('chatgpt');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="chatgpt_plus"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await expect(page.locator('#subscription-form input[name="name"]')).toHaveValue('ChatGPT Plus');
  await expect(page.locator('#subscription-form input[name="amount"]')).toHaveValue('20');
  await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue('USD');
  await expect(page.locator('.currency-chip[data-currency="USD"]')).toHaveClass(/active/);
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
  const today = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  await page.click('[data-modal-action="sub-trial-1m"]');
  await expect(page.locator('#subscription-is-trial')).toBeChecked();
  await expect(page.locator('#subscription-form input[name="next_date"]')).toHaveValue(
    addMonthsClamped(today, 1),
  );
  await page.click('[data-modal-action="sub-trial-3m"]');
  await expect(page.locator('#subscription-form input[name="next_date"]')).toHaveValue(
    addMonthsClamped(today, 3),
  );
  await page.click('[data-modal-action="sub-trial-1m"]');
  // Для проверки перехода в платную ставим близкую дату окончания триала,
  // чтобы следующее списание гарантированно осталось в пределах 60 дней.
  const inDays = function (dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const trialDate = inDays(today, 3);
  await page.fill('#subscription-form input[name="next_date"]', trialDate);
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(section).toContainText('ChatGPT Plus');
  await expect(section.locator('.subscription-item').first().locator('.subscription-badge-trial')).toContainText('Триал');
  await expect(
    section.locator('.subscription-item').first().locator('.subscription-next-charge'),
  ).toContainText('Следующее списание: ' + formatRuDate(trialDate) + ' • $20/мес');
  await expect(
    section.locator('.subscription-item').first().locator('.subscription-monthly'),
  ).toHaveCount(0);
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('0 ₽');
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'Ближайшее списание' }),
  ).toContainText(formatRuDate(trialDate) + ' · $20/мес');

  // Перевод триала в платную.
  await page.click('[data-action="advance-subscription"]');
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('1 600 ₽', { timeout: 15000 });
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В год' }),
  ).toContainText('19 200 ₽');
  await expect(section.locator('.subscription-badge-trial')).toHaveCount(0);

  // Своя долгосрочная подписка до 2031 года.
  await page.click('[data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await page.fill('#subscription-form input[name="name"]', 'Долгая подписка');
  await page.fill('#subscription-form input[name="amount"]', '5999');
  await page.selectOption('#subscription-period', 'yearly');
  await page.fill('#subscription-form input[name="next_date"]', '2031-05-01');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(section).toContainText('Долгая подписка');
  await expect(section.locator('.subscription-badge-long')).toContainText('Оплачено надолго');
  await expect(section.locator('.subscription-badge-long')).not.toContainText('Оплачено до');
  await expect(
    section.locator('.subscription-item', { hasText: 'Долгая подписка' }).locator('.subscription-next-charge'),
  ).toContainText('Следующее списание: 01.05.2031 • 5 999 ₽/год');
  await expect(
    section.locator('.subscription-item', { hasText: 'Долгая подписка' }).locator('.subscription-monthly'),
  ).toHaveText('≈ 499,92 ₽/мес при оплате за год');
  await expect(section.locator('.subscription-long-term')).toContainText('Оплачено надолго');
  // В год: $20/мес * 12 * 80 = 19 200 ₽ + 5 999 ₽/год = 25 199 ₽; в месяц 2 099,92 ₽.
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В год' }),
  ).toContainText('25 199 ₽');
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('2 099,92 ₽');
});

test('Подписки: новые шаблоны и валюты RUB / USD / EUR, сводка по валютам', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  const section = page.locator('#subscriptions-section');
  await expect(section).toBeVisible({ timeout: 15000 });

  async function addTemplateCard(searchText, key, expected) {
    await page.click('[data-action="add-subscription"]');
    const search = page.locator('#subscription-search');
    await expect(search).toBeVisible();
    await search.fill(searchText);
    const tpl = page.locator(
      '[data-modal-action="pick-subscription-template"][data-key="' + key + '"]',
    );
    await expect(tpl).toBeVisible();
    await expect(tpl).toContainText(expected.price);
    await tpl.click();
    await expect(page.locator('#subscription-form')).toBeVisible();
    await expect(page.locator('#subscription-form input[name="name"]')).toHaveValue(expected.name);
    await expect(page.locator('#subscription-form input[name="amount"]')).toHaveValue(
      expected.amount,
    );
    await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue(
      expected.currency,
    );
    await expect(
      page.locator('.currency-chip[data-currency="' + expected.currency + '"]'),
    ).toHaveClass(/active/);
    const chips = page.locator('.currency-chip');
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toContainText('₽ RUB');
    await expect(chips.nth(1)).toContainText('$ USD');
    await expect(chips.nth(2)).toContainText('€ EUR');
    const formOverflow = await page.evaluate(function () {
      const form = document.querySelector('#subscription-form');
      return form ? form.scrollWidth - form.clientWidth : -1;
    });
    expect(formOverflow).toBeLessThanOrEqual(1);
    await page.click('#subscription-form button[type="submit"]');
    await expect(page.locator('#subscription-form')).toHaveCount(0);
    await expect(section).toContainText(expected.name);
    await expect(section.locator('.subscription-item', { hasText: expected.name })).toContainText(
      expected.listPrice,
    );
  }

  await addTemplateCard('opencode', 'opencode_go', {
    name: 'OpenCode Go',
    amount: '10',
    currency: 'USD',
    price: '$10/мес',
    listPrice: '$10/мес',
  });
  await addTemplateCard('gemini', 'google_gemini', {
    name: 'Google Gemini',
    amount: '20',
    currency: 'USD',
    price: '$20/мес',
    listPrice: '$20/мес',
  });
  await addTemplateCard('газпром', 'gazprom_bonus', {
    name: 'Газпром Бонус',
    amount: '399',
    currency: 'RUB',
    price: '399 ₽/мес',
    listPrice: '399 ₽/мес',
  });

  // Своя подписка в EUR через чип валюты.
  await page.click('[data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await page.fill('#subscription-form input[name="name"]', 'Евро сервис');
  await page.fill('#subscription-form input[name="amount"]', '15');
  await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue('RUB');
  await page.click('.currency-chip[data-currency="EUR"]');
  await expect(page.locator('#subscription-form input[name="currency"]')).toHaveValue('EUR');
  await expect(page.locator('.currency-chip[data-currency="EUR"]')).toHaveClass(/active/);
  await expect(page.locator('.currency-chip[data-currency="RUB"]')).not.toHaveClass(/active/);
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(section.locator('.subscription-item', { hasText: 'Евро сервис' })).toContainText(
    '€15/мес',
  );

  // Сводка пересчитывает валюты по курсу ЦБ: $30*80 + €15*90 + 399 ₽ = 4 149 ₽/мес.
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('4 149 ₽');
  await expect(
    section.locator('#subscriptions-summary .subscription-metric', { hasText: 'В год' }),
  ).toContainText('49 788 ₽');
  await openSecondary(page, 'debt');
  await expect(page.locator('#debt-subscriptions-stats')).toContainText('399 ₽ + $30 + €15');

  // Таймлайн уведомлений показывает валюту события.
  await openSecondary(page, 'timeline');
  await expect(
    page.locator('.timeline-item', { hasText: 'OpenCode Go' }).first(),
  ).toContainText('$10');
  await expect(
    page.locator('.timeline-item', { hasText: 'Газпром Бонус' }).first(),
  ).toContainText('399 ₽');

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Подписки на Аналитике: единый блок, сводка с курсом ЦБ, сортировка, карточки и меню', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await page.click('[data-tab="analytics"]');
  const section = page.locator('#subscriptions-section');
  const summary = section.locator('#subscriptions-summary');
  await expect(section).toBeVisible({ timeout: 15000 });
  // Единый блок на Аналитике: нет второго дублирующего заголовка.
  await expect(page.locator('.analytics-subs-head')).toHaveCount(0);
  await expect(page.locator('#subscriptions-section')).toHaveCount(1);
  await expect(section.locator('.section-title')).toHaveText('Подписки');
  await expect(section.locator('[data-action="toggle-subscriptions-sort"]')).toContainText('По дате');
  await expect(section.locator('[data-action="add-subscription"]')).toBeVisible();

  const today = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const inDays = function (dateStr, days) {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const urgentDate = inDays(today, 5);

  // 1. RUB 399/мес (Яндекс Плюс).
  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await expect(page.locator('#subscription-remind-days')).toHaveValue('2');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // 2. USD 10/мес (OpenCode Go) — курс ЦБ в кэше: 80 ₽/$.
  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'opencode');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="opencode_go"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // 3. Срочная RUB 700/мес с ближайшей датой today+5.
  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await page.fill('#subscription-form input[name="name"]', 'Срочная подписка');
  await page.fill('#subscription-form input[name="amount"]', '700');
  await page.fill('#subscription-form input[name="next_date"]', urgentDate);
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // 4. Автоподстановка напоминания «за 3 дня» для годовых (если поле не меняли вручную).
  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-remind-days')).toHaveValue('2');
  await page.selectOption('#subscription-period', 'yearly');
  await expect(page.locator('#subscription-remind-days')).toHaveValue('3');
  // Ручное значение не затирается сменой периода.
  await page.fill('#subscription-remind-days', '5');
  await page.selectOption('#subscription-period', 'monthly');
  await expect(page.locator('#subscription-remind-days')).toHaveValue('5');
  await page.selectOption('#subscription-period', 'yearly');
  await expect(page.locator('#subscription-remind-days')).toHaveValue('5');
  await page.click('.modal-close[data-modal-action="close"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // 5. Годовая 5 999 ₽/год (долгосрочная, до 2031) — дефолт напоминания 3 дня.
  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await page.fill('#subscription-form input[name="name"]', 'Долгий годовой');
  await page.fill('#subscription-form input[name="amount"]', '5999');
  await page.selectOption('#subscription-period', 'yearly');
  await expect(page.locator('#subscription-remind-days')).toHaveValue('3');
  await page.fill('#subscription-form input[name="next_date"]', '2031-05-01');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // Сводка из 3 метрик: (399*12 + 700*12 + 10*80*12 + 5999) = 28 787 ₽/год; /12 = 2 398,92 ₽.
  await expect(summary.locator('.subscription-metric', { hasText: 'В год' })).toContainText(
    '28 787 ₽',
  );
  await expect(
    summary.locator('.subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('2 398,92 ₽');
  await expect(
    summary.locator('.subscription-metric', { hasText: 'Ближайшее списание' }),
  ).toContainText(formatRuDate(urgentDate) + ' · 700 ₽/мес');

  // Полная дата на карточке долгой подписки + бейдж «Оплачено надолго».
  const longCard = section.locator('.subscription-item', { hasText: 'Долгий годовой' });
  await expect(longCard.locator('.subscription-badge-long')).toHaveText('Оплачено надолго');
  await expect(longCard.locator('.subscription-next-charge')).toHaveText(
    'Следующее списание: 01.05.2031 • 5 999 ₽/год',
  );
  await expect(longCard.locator('.subscription-monthly')).toHaveText(
    '≈ 499,92 ₽/мес при оплате за год',
  );
  await expect(longCard.locator('.subscription-meta')).toContainText('Напомнить за 3 дн.');
  await expect(longCard).not.toContainText('Оплачено до');
  // Для долгой подписки (> 365 дн.) шкала не рендерится вообще.
  await expect(longCard.locator('.grace-ruler-wrap--sub')).toHaveCount(0);

  const itemNames = function () {
    return section.locator('.subscription-item .subscription-name').evaluateAll(function (els) {
      return els.map(function (el) {
        return String(el.textContent || '').trim();
      });
    });
  };

  // По дате: срочная (today+5) → Яндекс Плюс / OpenCode (одинаковая дата) → долгосрочная.
  await expect
    .poll(async function () {
      return (await itemNames()).slice(0, 3);
    })
    .toEqual(['Срочная подписка', 'Яндекс Плюс', 'OpenCode Go']);
  await expect.poll(itemNames).toEqual([
    'Срочная подписка',
    'Яндекс Плюс',
    'OpenCode Go',
    'Долгий годовой',
  ]);

  // Компактная карточка: видима только «Оплачено / Следующий период», остальное в «•••».
  const urgentCard = section.locator('.subscription-item', { hasText: 'Срочная подписка' });
  // Шкала ≤ 365 дн.: слева 0 дн., справа остаток, маркер ближе к правому краю.
  const urgentRuler = urgentCard.locator('.grace-ruler-wrap--sub');
  await expect(urgentRuler.locator('.grace-ruler-edge').first()).toHaveText('0 дн.');
  await expect(urgentRuler.locator('.grace-ruler-edge').last()).toHaveText(
    '30 дн. · ост. 5 дн.',
  );
  const urgentRulerPos = await urgentRuler
    .locator('.grace-ruler')
    .evaluate(function (el) {
      return parseFloat(el.style.getPropertyValue('--ruler-pos'));
    });
  expect(urgentRulerPos).toBeGreaterThan(80);
  await expect(urgentCard.locator('[data-action="advance-subscription"]')).toBeVisible();
  await expect(urgentCard.locator('.subscription-menu')).toHaveClass(/hidden/);
  await expect(urgentCard.locator('[data-action="edit-subscription"]')).toBeHidden();
  await urgentCard.locator('.subscription-menu-btn').click();
  await expect(urgentCard.locator('.subscription-menu')).not.toHaveClass(/hidden/);
  await expect(urgentCard.locator('[data-action="toggle-subscription-paused"]')).toBeVisible();
  await expect(urgentCard.locator('[data-action="edit-subscription"]')).toBeVisible();
  await expect(urgentCard.locator('[data-action="delete-subscription"]')).toBeVisible();
  await urgentCard.locator('.subscription-menu-btn').click();
  await expect(urgentCard.locator('.subscription-menu')).toHaveClass(/hidden/);

  // Сортировка по сумме: OpenCode $10*80=800 → срочная 700 → Яндекс 399.
  await section.locator('[data-action="toggle-subscriptions-sort"]').click();
  await expect(section.locator('[data-action="toggle-subscriptions-sort"]')).toContainText(
    'По сумме',
  );
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_subscriptions_sort');
  })).toBe('amount');
  await expect.poll(async function () {
    return (await itemNames()).slice(0, 3);
  }).toEqual(['OpenCode Go', 'Срочная подписка', 'Яндекс Плюс']);

  // Пауза: карточка уходит в самый низ списка и исключается из сводки.
  const yandexCard = section.locator('.subscription-item', { hasText: 'Яндекс Плюс' });
  await yandexCard.locator('.subscription-menu-btn').click();
  await yandexCard.locator('[data-action="toggle-subscription-paused"]').click();
  await expect(section.locator('.subscription-paused-group')).toContainText('На паузе · 1');
  await expect(section.locator('.subscription-paused-group')).toContainText('Яндекс Плюс');
  await expect
    .poll(async function () {
      const names = await itemNames();
      return names[names.length - 1];
    })
    .toBe('Яндекс Плюс');
  // 28 787 − 4 788 = 23 999 ₽/год; 1 999,92 ₽/мес.
  await expect(summary.locator('.subscription-metric', { hasText: 'В год' })).toContainText(
    '23 999 ₽',
  );
  await expect(
    summary.locator('.subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('1 999,92 ₽');

  // Режим сортировки сохраняется после перезагрузки.
  await page.reload({ waitUntil: 'load' });
  const gate = page.locator('#vault-pass');
  if (await gate.isVisible().catch(function () {
    return false;
  })) {
    await gate.fill(PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('#subscriptions-section')).toBeVisible({ timeout: 20000 });
  await expect(
    page.locator('#subscriptions-section [data-action="toggle-subscriptions-sort"]'),
  ).toContainText('По сумме');
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Подписки на Аналитике без кэша ЦБ: валюты показываются отдельно «X ₽ + $Y»', async ({
  page,
}) => {
  await page.goto('/?nocbr=1', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await page.click('[data-tab="analytics"]');
  const section = page.locator('#subscriptions-section');
  await expect(section).toBeVisible({ timeout: 15000 });

  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  await page.click('#subscriptions-section [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'opencode');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="opencode_go"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  const summary = section.locator('#subscriptions-summary');
  await expect(summary.locator('.subscription-metric', { hasText: 'В год' })).toContainText(
    '4 788 ₽ + $120',
  );
  await expect(
    summary.locator('.subscription-metric', { hasText: 'В среднем в месяц' }),
  ).toContainText('399 ₽ + $10');
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_cbr_rates_v1');
  })).toBeNull();
});

test('Шапка: облачная синхронизация PWA — dirty-точка, reload, loading и успешный toast', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('#sync-btn')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#refresh-btn')).toHaveCount(0);
  await expect(page.locator('#sync-btn svg.sync-cloud-icon')).toBeVisible();
  await expect(page.locator('#sync-btn .sync-arrows')).toBeVisible();

  // Сохраняем токен локального облака (без сетевой проверки) и время прошлой синхронизации.
  await page.evaluate(async function () {
    await window.CardMinderBackend.sync.setToken({ token: 'pwa-header-sync-token', validate: false });
    localStorage.setItem('cardminder_sync_last_at_v1', '2026-12-29T12:30:00.000Z');
  });
  await patchAutoSyncOffline(page);
  await page.reload({ waitUntil: 'load' });
  const gate = page.locator('#vault-pass');
  if (await gate.isVisible().catch(function () {
    return false;
  })) {
    await gate.fill(PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 20000 });
  await expect
    .poll(async function () {
      return page.locator('#sync-btn').getAttribute('aria-label');
    })
    .toContain('Данные синхронизированы');
  await expect(page.locator('#sync-btn')).toHaveAttribute(
    'aria-label',
    /Данные синхронизированы • 29\.12 15:30/,
  );
  await expect(page.locator('.sync-dirty-dot')).toBeHidden();

  // Локальное изменение — появляется оранжевая точка и dirty сохраняется.
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта синхронизации');
  await page.fill('#card-form input[name="debt"]', '1000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.card-name', { hasText: 'Карта синхронизации' })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.locator('#sync-btn')).toHaveClass(/has-dirty/);
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();
  await expect(page.locator('#sync-btn')).toHaveAttribute(
    'aria-label',
    /Есть несинхронизированные изменения • Последняя синхронизация: 29\.12 15:30/,
  );
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_dirty_v1');
  })).toBe('1');
  await page.evaluate(function () {
    document.documentElement.dataset.theme = 'dark';
  });
  const darkDot = await page.locator('.sync-dirty-dot').evaluate(function (el) {
    return getComputedStyle(el).backgroundColor;
  });
  expect(darkDot).toBe('rgb(199, 138, 90)');
  await page.evaluate(function () {
    document.documentElement.dataset.theme = 'light';
  });
  const lightDot = await page.locator('.sync-dirty-dot').evaluate(function (el) {
    return getComputedStyle(el).backgroundColor;
  });
  expect(lightDot).toBe('rgb(176, 106, 46)');
  await page.evaluate(function () {
    document.documentElement.dataset.theme = 'dark';
  });

  // Dirty-состояние переживает перезагрузку.
  await page.reload({ waitUntil: 'load' });
  const gate2 = page.locator('#vault-pass');
  if (await gate2.isVisible().catch(function () {
    return false;
  })) {
    await gate2.fill(PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await expect(page.locator('.card-name', { hasText: 'Карта синхронизации' })).toBeVisible({
    timeout: 20000,
  });
  await expect(page.locator('#sync-btn')).toHaveClass(/has-dirty/);
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_dirty_v1');
  })).toBe('1');

  // Ошибка сети: понятный toast, точка и флаг сохраняются.
  await page.evaluate(function () {
    window.CardMinderBackend.telegramBridge.now = async function () {
      return { ok: true, status: 'up_to_date', last_synced_at: '2026-12-29T16:00:00.000Z' };
    };
    window.CardMinderBackend.sync.now = async function () {
      const err = new Error('Нет связи с Яндексом');
      err.code = 'NETWORK';
      throw err;
    };
  });
  await page.click('#sync-btn');
  await expect(page.locator('#toast')).toContainText('Нет связи с Яндексом');
  await expect(page.locator('#sync-btn')).not.toHaveClass(/is-loading/);
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_dirty_v1');
  })).toBe('1');

  // Успешная синхронизация: кнопка заблокирована и крутится, затем точка исчезает.
  await page.evaluate(function () {
    window.CardMinderBackend.sync.now = function () {
      return new Promise(function (resolve) {
        window.__finishHeaderSync = function () {
          resolve({
            ok: true,
            status: 'uploaded',
            last_synced_at: '2026-12-29T16:05:00.000Z',
          });
        };
      });
    };
  });
  await page.click('#sync-btn');
  await expect(page.locator('#sync-btn')).toHaveClass(/is-loading/);
  await expect(page.locator('#sync-btn')).toBeDisabled();
  await expect(page.locator('#sync-btn')).toHaveAttribute('aria-label', 'Синхронизация…');
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return typeof window.__finishHeaderSync === 'function';
      });
    })
    .toBe(true);
  await page.evaluate(function () {
    window.__finishHeaderSync();
  });
  await expect(page.locator('#sync-btn')).not.toHaveClass(/is-loading/, { timeout: 15000 });
  await expect(page.locator('#sync-btn')).toBeEnabled();
  await expect(page.locator('.sync-dirty-dot')).toBeHidden();
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_dirty_v1');
  })).toBeNull();
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_last_at_v1');
  })).toBe('2026-12-29T16:05:00.000Z');
  await expect(page.locator('#sync-btn')).toHaveAttribute(
    'aria-label',
    /Данные синхронизированы • 29\.12 19:05/,
  );
  await expect(page.locator('#toast')).toContainText('Синхронизация завершена');
});

test('Шапка: синхронизация без настроенного облака открывает настройки с подсказкой', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Локальное изменение есть, но облако не настроено — точка не показывается.
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта без облака');
  await page.fill('#card-form input[name="debt"]', '500');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.card-name', { hasText: 'Карта без облака' })).toBeVisible({
    timeout: 15000,
  });
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_dirty_v1');
  })).toBe('1');
  await expect(page.locator('.sync-dirty-dot')).toBeHidden();
  await expect(page.locator('#sync-btn')).not.toHaveClass(/has-dirty/);
  await expect(page.locator('#sync-btn')).toHaveAttribute(
    'aria-label',
    /Есть несинхронизированные изменения • Облачная синхронизация не настроена/,
  );

  await page.click('#sync-btn');
  await expect(page.locator('#toast')).toContainText('Подключите Яндекс Диск в настройках');
  await expect(page.locator('#yandex-sync-settings')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#view')).toContainText('Яндекс Диск');
  await expect(page.locator('#sync-btn')).toBeEnabled();
});

test('Шапка: конфликт синхронизации открывается из шапки и сбрасывает dirty при принятии облака', async ({
  page,
}) => {
  const pageErrors = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await page.evaluate(async function () {
    await window.CardMinderBackend.sync.setToken({ token: 'pwa-conflict-token', validate: false });
  });
  await patchAutoSyncOffline(page);
  await page.reload({ waitUntil: 'load' });
  const gate = page.locator('#vault-pass');
  if (await gate.isVisible().catch(function () {
    return false;
  })) {
    await gate.fill(PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 20000 });
  await expect
    .poll(async function () {
      return page.locator('#sync-btn').getAttribute('aria-label');
    })
    .toContain('Данные синхронизированы');

  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для конфликта');
  await page.fill('#card-form input[name="debt"]', '1500');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.card-name', { hasText: 'Карта для конфликта' })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();

  await page.evaluate(function () {
    window.CardMinderBackend.telegramBridge.now = async function () {
      return { ok: true, status: 'up_to_date', last_synced_at: '2026-12-29T15:00:00.000Z' };
    };
    window.CardMinderBackend.sync.now = async function (input) {
      if (input && input.conflictChoice === 'download') {
        return {
          ok: true,
          status: 'conflict_resolved_download',
          key_changed: false,
          last_synced_at: '2026-12-29T15:40:00.000Z',
        };
      }
      return {
        ok: true,
        status: 'conflict',
        local: { cards: 2, updated_at: '2026-12-29T15:37:00.000Z' },
        remote: {
          cards: 2,
          updated_at: '2026-12-29T15:34:00.000Z',
          size: 22000,
          md5: 'abcdef0123456789abcdef0123456789',
        },
      };
    };
  });
  await page.click('#sync-btn');
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toContainText('Конфликт синхронизации', { timeout: 10000 });
  await expect(modal.locator('[data-modal-action="sync-conflict-upload"]')).toHaveClass(
    /sync-choice-newer/,
  );
  await expect(modal.locator('[data-modal-action="sync-conflict-download"]')).toHaveClass(
    /sync-choice-older/,
  );
  await expect(page.locator('#sync-btn')).not.toHaveClass(/is-loading/);
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();

  await modal.locator('[data-modal-action="sync-conflict-download"]').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.sync-dirty-dot')).toBeHidden({ timeout: 15000 });
  expect(await page.evaluate(function () {
    return localStorage.getItem('cardminder_sync_dirty_v1');
  })).toBeNull();
  await expect(page.locator('#sync-btn')).toHaveAttribute(
    'aria-label',
    /Данные синхронизированы/,
  );
  expect(pageErrors).toEqual([]);
});

test('iPhone 17 (402×874): верхние кнопки добавления и фильтр Все / Карты / Подписки', async ({
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const topbar = page.locator('.payments-topbar');
  await expect(topbar).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toBeVisible();
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toBeVisible();

  // Верхняя панель с фильтром и кнопками видна в первом экране iPhone 17 (402×874) без прокрутки.
  const layout = await page.evaluate(function () {
    const rect = function (el) {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const view = document.querySelector('#view');
    const bar = document.querySelector('.payments-topbar');
    const switchEl = document.querySelector('.payments-view-switch');
    const addCard = bar.querySelector('[data-action="add-card"]');
    const addSub = bar.querySelector('[data-action="add-subscription"]');
    const tabbar = document.querySelector('.tabbar');
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollTop: view.scrollTop,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bar: rect(bar),
      addCard: rect(addCard),
      addSub: rect(addSub),
      tabbarTop: tabbar ? tabbar.getBoundingClientRect().top : window.innerHeight,
      barOverflow: bar.scrollWidth > bar.clientWidth + 1,
      switchOverflow: switchEl.scrollWidth > switchEl.clientWidth + 1,
      buttonOverflow: Array.from(bar.querySelectorAll('.payments-view-btn'))
        .filter(function (b) {
          return b.scrollWidth > b.clientWidth + 1;
        })
        .map(function (b) {
          return b.textContent.trim();
        }),
    };
  });
  expect(layout.width).toBe(402);
  expect(layout.height).toBe(874);
  expect(layout.scrollTop).toBe(0);
  expect(layout.docOverflow).toBeLessThanOrEqual(1);
  expect(layout.barOverflow).toBe(false);
  expect(layout.switchOverflow).toBe(false);
  expect(layout.buttonOverflow).toEqual([]);
  expect(layout.addCard.top).toBeGreaterThan(0);
  expect(layout.addSub.right).toBeLessThanOrEqual(layout.width - 8);
  expect(layout.addCard.bottom).toBeLessThanOrEqual(layout.tabbarTop);
  expect(layout.addSub.bottom).toBeLessThanOrEqual(layout.tabbarTop);

  // «Все» по умолчанию: видны карты и компактная сводка подписок; старых кнопок добавления внизу списков нет.
  await expect(page.locator('.cards-grid')).toBeVisible();
  await expect(page.locator('#subscriptions-compact-summary')).toBeVisible();
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);
  await expect(page.locator('.payments-view-btn.active')).toHaveText('Все');
  await expect(page.locator('.cards-grid [data-action="add-card"]')).toHaveCount(0);
  await expect(page.locator('#subscriptions-compact-summary [data-action="add-subscription"]')).toHaveCount(0);

  // Режим «Подписки»: карты и их фильтры скрыты, остаётся только «+ Подписка».
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.cards-grid')).toHaveCount(0);
  await expect(page.locator('.owner-filter')).toHaveCount(0);
  await expect(page.locator('#card-search')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toBeVisible();
  await expect(page.locator('.payments-view-btn[data-view="subs"]')).toHaveClass(/active/);
  expect(
    await page.evaluate(function () {
      return localStorage.getItem('cardminder_payments_view');
    }),
  ).toBe('subs');

  // Добавление подписки из верхней кнопки в режиме «Подписки».
  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);
  await expect(page.locator('#subscriptions-section')).toContainText('Яндекс Плюс');
  const subsGap = await page.evaluate(function () {
    const bar = document.querySelector('.payments-topbar').getBoundingClientRect();
    const sec = document.querySelector('#subscriptions-section').getBoundingClientRect();
    return { top: sec.top - bar.bottom, scrollTop: document.querySelector('#view').scrollTop };
  });
  expect(subsGap.scrollTop).toBe(0);
  expect(subsGap.top).toBeLessThan(80);

  // Режим «Карты»: подписки скрыты, доступна только «+ Карта».
  await page.click('[data-action="set-payments-view"][data-view="cards"]');
  await expect(page.locator('.cards-grid')).toBeVisible();
  await expect(page.locator('.owner-filter')).toBeVisible();
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toHaveCount(0);
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toBeVisible();
  expect(
    await page.evaluate(function () {
      return localStorage.getItem('cardminder_payments_view');
    }),
  ).toBe('cards');

  // Добавление карты из верхней кнопки в режиме «Карты».
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'iPhone 17 Карта');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.cards-grid')).toContainText('iPhone 17 Карта');
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);

  // Возврат «Все»: видны карта и компактная сводка подписок, обе кнопки; горизонтального overflow нет.
  await page.click('[data-action="set-payments-view"][data-view="all"]');
  await expect(page.locator('.cards-grid')).toContainText('iPhone 17 Карта');
  await expect(page.locator('#subscriptions-compact-summary')).toBeVisible();
  await expect(page.locator('.payments-topbar [data-action="add-card"]')).toBeVisible();
  await expect(page.locator('.payments-topbar [data-action="add-subscription"]')).toBeVisible();
  const finalOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(finalOverflow).toBeLessThanOrEqual(1);

  // Залипающая панель: у шапки нет прозрачного зазора, карточки уходят под неё.
  const sticky = await page.evaluate(function () {
    const view = document.querySelector('#view');
    view.scrollTop = 300;
    const header = document.querySelector('.app-header').getBoundingClientRect();
    const bar = document.querySelector('.payments-topbar').getBoundingClientRect();
    const cs = getComputedStyle(view);
    return {
      scrollTop: view.scrollTop,
      gap: bar.top - header.bottom,
      viewPaddingTop: parseFloat(cs.paddingTop),
      viewBg: cs.backgroundColor,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    };
  });
  expect(sticky.scrollTop).toBeGreaterThan(0);
  expect(Math.abs(sticky.gap)).toBeLessThanOrEqual(0.5);
  expect(sticky.viewPaddingTop).toBe(0);
  expect(sticky.viewBg).toBe(sticky.bodyBg);
  expect(sticky.viewBg).not.toBe('rgba(0, 0, 0, 0)');
});

test('Фильтр по банкам у активного владельца: раскрытие, выбор банка и сброс (375×812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  async function addTemplateCard(templateKey, owner, debt) {
    await page.click('.payments-topbar [data-action="add-card"]');
    await page.click('[data-modal-action="pick-template"][data-key="' + templateKey + '"]');
    await expect(page.locator('#card-form')).toBeVisible();
    await page.selectOption('#card-form select[name="owner"]', owner);
    await page.fill('#card-form input[name="debt"]', String(debt));
    await page.click('#card-form button[type="submit"]');
    await expect(page.locator('#card-form')).toHaveCount(0);
  }

  await addTemplateCard('alfa100', 'me', 10000);
  await addTemplateCard('sber120', 'wife', 20000);
  await addTemplateCard('tbank10', 'wife', 30000);
  await expect(page.locator('.cards-grid')).toContainText('Альфа-Банк');
  await expect(page.locator('.cards-grid')).toContainText('СберКарта 120 дней');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');

  const wifeChip = page.locator('.owner-chip[data-owner="wife"]');
  await expect(page.locator('.bank-filter')).toHaveCount(0);

  // Первый клик по неактивному владельцу выбирает его, но панель банков не раскрывает.
  await wifeChip.click();
  await expect(wifeChip).toHaveClass(/active/);
  await expect(wifeChip).toHaveAttribute('aria-expanded', 'false');
  await expect(wifeChip.locator('.owner-chip-caret')).toHaveText('▾');
  await expect(page.locator('.bank-filter')).toHaveCount(0);
  await expect(page.locator('.cards-grid')).toContainText('СберКарта 120 дней');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');
  await expect(page.locator('.cards-grid')).not.toContainText('Альфа-Банк');

  // Повторный клик по активному владельцу раскрывает полоску уникальных банков.
  await wifeChip.click();
  const bankFilter = page.locator('.bank-filter');
  await expect(bankFilter).toBeVisible();
  await expect(wifeChip).toHaveAttribute('aria-expanded', 'true');
  await expect(wifeChip.locator('.owner-chip-caret')).toHaveText('▴');
  await expect(bankFilter.locator('.bank-chip')).toHaveText(['Все банки', 'Сбербанк', 'Т-Банк']);
  await expect(bankFilter.locator('.bank-chip').first()).toHaveClass(/active/);
  const bankLayout = await page.evaluate(function () {
    const strip = document.querySelector('.bank-filter');
    const style = getComputedStyle(strip);
    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      wrap: style.flexWrap,
      overflowX: style.overflowX,
    };
  });
  expect(bankLayout.docOverflow).toBeLessThanOrEqual(1);
  expect(bankLayout.wrap).toBe('nowrap');
  expect(bankLayout.overflowX).toBe('auto');

  // Выбор банка фильтрует карточки владельца; поиск по выбранному банку даёт пустое состояние.
  await bankFilter.locator('.bank-chip[data-bank="Т-Банк"]').click();
  await expect(page.locator('.bank-chip[data-bank="Т-Банк"]')).toHaveClass(/active/);
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');
  await expect(page.locator('.cards-grid')).not.toContainText('СберКарта 120 дней');
  await page.fill('#card-search', 'несуществующийбанк');
  await expect(page.locator('.cards-grid')).toContainText('Карт по выбранному фильтру нет.');
  await expect(page.locator('.bank-filter')).toBeVisible();
  await page.fill('#card-search', '');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');

  // Переключение на «Все банки» возвращает обе карты владельца.
  await page.locator('.bank-chip[data-bank=""]').click();
  await expect(page.locator('.cards-grid')).toContainText('СберКарта 120 дней');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');

  // Повторный клик по активному владельцу сворачивает панель и сбрасывает выбранный банк.
  await page.locator('.bank-chip[data-bank="Т-Банк"]').click();
  await expect(page.locator('.cards-grid')).not.toContainText('СберКарта 120 дней');
  await wifeChip.click();
  await expect(page.locator('.bank-filter')).toHaveCount(0);
  await expect(wifeChip).toHaveAttribute('aria-expanded', 'false');
  await expect(wifeChip.locator('.owner-chip-caret')).toHaveText('▾');
  await expect(page.locator('.cards-grid')).toContainText('СберКарта 120 дней');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');

  // Смена владельца сбрасывает фильтр банка и закрывает панель.
  await wifeChip.click();
  await page.locator('.bank-chip[data-bank="Т-Банк"]').click();
  await expect(page.locator('.bank-filter')).toBeVisible();
  await page.locator('.owner-chip[data-owner="me"]').click();
  await expect(page.locator('.bank-filter')).toHaveCount(0);
  await expect(page.locator('.cards-grid')).toContainText('Альфа-Банк');
  await expect(page.locator('.cards-grid')).not.toContainText('Т-Банк Платинум');
  await wifeChip.click();
  await expect(page.locator('.bank-filter')).toHaveCount(0);
  await expect(page.locator('.cards-grid')).toContainText('СберКарта 120 дней');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');

  // Чип «Все»: панель банков не открывается, возвращаются все карты.
  await wifeChip.click();
  await expect(page.locator('.bank-filter')).toBeVisible();
  await page.locator('.owner-chip[data-owner="all"]').click();
  await expect(page.locator('.bank-filter')).toHaveCount(0);
  await expect(page.locator('.owner-chip[data-owner="all"]')).toHaveClass(/active/);
  await expect(page.locator('.owner-chip-caret')).toHaveCount(0);
  await expect(page.locator('.cards-grid')).toContainText('Альфа-Банк');
  await expect(page.locator('.cards-grid')).toContainText('СберКарта 120 дней');
  await expect(page.locator('.cards-grid')).toContainText('Т-Банк Платинум');
  await page.locator('.owner-chip[data-owner="all"]').click();
  await expect(page.locator('.bank-filter')).toHaveCount(0);
});

test('Т-Банк лимиты Pro/Premium, продление грейса и пикер (390×844)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // 1. T-Банк: базовый лимит 50 000 и быстрые чипы 50k/100k/200k.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="tbank10"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Т-Банк Платинум');
  await page.fill('#card-form input[name="debt"]', '1000');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  const chips = page.locator('.cash-limit-chip');
  await expect(chips).toHaveCount(3);
  await expect(chips.nth(0)).toContainText('50 000 ₽ (База)');
  await expect(chips.nth(1)).toContainText('100 000 ₽ (Pro)');
  await expect(chips.nth(2)).toContainText('200 000 ₽ (Premium)');
  await expect(chips.nth(0)).toHaveClass(/active/);

  // Pro → 100 000, затем Premium → 200 000, возвращаем Pro и сохраняем.
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="100000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('100000');
  await expect(chips.nth(1)).toHaveClass(/active/);
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="200000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('200000');
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="100000"]');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await expect(page.locator('.card', { hasText: 'Т-Банк Платинум' })).toContainText('100 000');

  // Пикер: перевод 80 000 проходит при лимите Pro 100 000.
  await page.click('.payments-picker-btn');
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '80000');
  await expect(page.locator('.picker-card')).toHaveCount(1);
  await expect(page.locator('.picker-ineligible')).toHaveCount(0);
  await page.click('.modal-close[data-modal-action="close"]');

  // Переключаем на Базовый 50 000 → перевод 80 000 не проходит.
  await page
    .locator('.card', { hasText: 'Т-Банк Платинум' })
    .locator('[data-action="edit-card"]')
    .click();
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="50000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await page.click('.payments-picker-btn');
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '80000');
  await expect(page.locator('.picker-card')).toHaveCount(0);
  await expect(page.locator('.picker-ineligible')).toContainText(
    'Лимит вывода в грейс превышен',
  );
  await page.click('.modal-close[data-modal-action="close"]');

  // Переключаем на Premium 200 000 → перевод 150 000 проходит.
  await page
    .locator('.card', { hasText: 'Т-Банк Платинум' })
    .locator('[data-action="edit-card"]')
    .click();
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="200000"]');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  await page.click('.payments-picker-btn');
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '150000');
  await expect(page.locator('.picker-card')).toHaveCount(1);
  await page.click('.modal-close[data-modal-action="close"]');

  // 2. Платное продление грейса: подсказка на карточке и в пикере.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Альфа 60 → 100');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.selectOption('#card-form select[name="type"]', 'floating_grace');
  await page.fill('#card-form input[name="grace_days"]', '60');
  await page.fill('#card-form input[name="due_date"]', '2027-02-23');
  await page.fill('#card-form input[name="grace_extension_days"]', '40');
  await page.fill('#card-form input[name="grace_extension_cost"]', '1200');
  const formOverflow = await page.evaluate(function () {
    const form = document.querySelector('#card-form');
    return form ? form.scrollWidth - form.clientWidth : -1;
  });
  expect(formOverflow).toBeLessThanOrEqual(1);
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const alfaCard = page.locator('.card', { hasText: 'Альфа 60 → 100' });
  await expect(alfaCard).toContainText('+40 дн. при платном продлении');
  await expect(alfaCard).toContainText('(до 04.04.2027)');
  await expect(alfaCard).toContainText('1 200');
  await expect(alfaCard.locator('.due-date')).toHaveText('23.02.2027');
  await expect(
    alfaCard.locator('.grace-ruler-wrap .grace-ruler-edge').last(),
  ).toHaveText(/^60\s+дн\.\s*·\s*ост\.\s*\d+\s+дн\.$/);

  await page.click('.payments-picker-btn');
  const alfaPickerCard = page.locator('.picker-card', { hasText: 'Альфа 60 → 100' });
  await expect(alfaPickerCard).toContainText('+40 дн. при платном продлении');
  await expect(alfaPickerCard).toContainText('(до 04.04.2027)');
  await expect(alfaPickerCard).toContainText('1 200');
  await expect(alfaPickerCard).toContainText('23.02.2027');
  await page.click('.modal-close[data-modal-action="close"]');

  // 3. Включённое платное продление: дата, бейдж, шкала и пикер — по продлённому сроку.
  const todayMsk = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const extBaseDue = addDaysIso(todayMsk, 57);
  const extDue = addDaysIso(todayMsk, 97);
  const extBaseDueRu = formatRuDate(extBaseDue);
  const extDueRu = formatRuDate(extDue);
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Альфа 60 → 100 (продлено)');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.selectOption('#card-form select[name="type"]', 'floating_grace');
  await page.fill('#card-form input[name="grace_days"]', '60');
  await page.fill('#card-form input[name="due_date"]', extBaseDue);
  await page.fill('#card-form input[name="grace_extension_days"]', '40');
  await page.fill('#card-form input[name="grace_extension_cost"]', '1200');
  await page.check('#card-form input[name="grace_extension_enabled"]');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const extCard = page.locator('.card', { hasText: 'Альфа 60 → 100 (продлено)' });
  await expect(extCard.locator('.due-date')).toHaveText(extDueRu);
  await expect(extCard.locator('.status-badge')).toHaveText('Через 97 дн.');
  await expect(
    extCard.locator('.grace-ruler-wrap .grace-ruler-edge').last(),
  ).toHaveText(/^100\s+дн\.\s*·\s*ост\.\s*\d+\s+дн\.$/);
  const extRulerPos = await extCard
    .locator('.grace-ruler')
    .evaluate(function (el) {
      return parseFloat(el.style.getPropertyValue('--ruler-pos'));
    });
  expect(extRulerPos).toBe(97);
  await expect(extCard).toContainText('Включено платное продление');
  await expect(extCard).toContainText('+40 дн.');
  await expect(extCard).toContainText('базовый срок до ' + extBaseDueRu);
  await expect(extCard).toContainText('1 200');

  // Пикер показывает продлённый дедлайн и поясняет базовый срок.
  await page.click('.payments-picker-btn');
  const extPickerCard = page.locator('.picker-card', {
    hasText: 'Альфа 60 → 100 (продлено)',
  });
  await expect(extPickerCard).toContainText(extDueRu);
  await expect(extPickerCard).toContainText('Включено платное продление');
  await expect(extPickerCard).toContainText('базовый срок до ' + extBaseDueRu);
  await page.click('.modal-close[data-modal-action="close"]');

  // Фильтр «≤2 дн.» учитывает продлённую дату: база t+1 с +40 дн. уже не срочная.
  const urgentBaseDue = addDaysIso(todayMsk, 1);
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Альфа 60 → 100 (база завтра)');
  await page.fill('#card-form input[name="debt"]', '1000');
  await page.selectOption('#card-form select[name="type"]', 'floating_grace');
  await page.fill('#card-form input[name="grace_days"]', '60');
  await page.fill('#card-form input[name="due_date"]', urgentBaseDue);
  await page.fill('#card-form input[name="grace_extension_days"]', '40');
  await page.check('#card-form input[name="grace_extension_enabled"]');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const urgentExtCard = page.locator('.card', { hasText: 'Альфа 60 → 100 (база завтра)' });
  await expect(urgentExtCard.locator('.status-badge')).toHaveText('Через 41 дн.');
  await page.click('.urgent-toggle');
  await expect(page.locator('.card', { hasText: 'Альфа 60 → 100 (база завтра)' })).toHaveCount(0);
  await page.click('.urgent-toggle');
  await expect(urgentExtCard).toBeVisible();

  const finalOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(finalOverflow).toBeLessThanOrEqual(1);
});

test('Компактная карточка fixed_cycle: строка выписки, вывод в грейс и модалка (375×812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  const today = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const nextStatementRu = formatRuDate(computeFixedNextStatement(10, today));
  const nextStatementShort = nextStatementRu.slice(0, 5);

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="tbank10"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="debt"]', '150000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  const fixedCard = page.locator('.card', { hasText: 'Т-Банк Платинум' });
  const statementNote = fixedCard.locator('.fixed-statement-note');
  const cashNote = fixedCard.locator('.cash-allowance-note');
  await expect(statementNote).toHaveCount(1);
  await expect(fixedCard.locator('.fixed-next-statement')).toHaveCount(0);
  await expect(cashNote).toHaveCount(1);

  async function readCardLayout() {
    return fixedCard.evaluate(function (card) {
      const stmt = card.querySelector('.fixed-statement-note');
      const cash = card.querySelector('.cash-allowance-note');
      function info(el) {
        if (!el) return null;
        const cs = getComputedStyle(el);
        const nowrapNodes = Array.from(el.querySelectorAll('.nowrap'));
        return {
          text: String(el.textContent || '').replace(/\u00A0/g, ' '),
          whiteSpace: cs.whiteSpace,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          height: el.getBoundingClientRect().height,
          lineHeight: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2,
          nowrapCount: nowrapNodes.length,
          nowrapAll: nowrapNodes.every(function (node) {
            return getComputedStyle(node).whiteSpace === 'nowrap';
          }),
        };
      }
      return {
        cardOverflow: card.scrollWidth - card.clientWidth,
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        stmt: info(stmt),
        cash: info(cash),
      };
    });
  }

  function expectSingleLine(layout, expectedStmt, expectedCash) {
    expect(layout.cardOverflow).toBeLessThanOrEqual(1);
    expect(layout.docOverflow).toBeLessThanOrEqual(1);
    expect(layout.stmt).not.toBeNull();
    expect(layout.stmt.text).toBe(expectedStmt);
    expect(layout.stmt.whiteSpace).toBe('nowrap');
    expect(layout.stmt.nowrapAll).toBe(true);
    expect(layout.stmt.nowrapCount).toBeGreaterThanOrEqual(3);
    expect(layout.stmt.scrollWidth).toBeLessThanOrEqual(layout.stmt.clientWidth + 1);
    expect(layout.stmt.height).toBeLessThanOrEqual(layout.stmt.lineHeight * 1.5);
    expect(layout.cash).not.toBeNull();
    expect(layout.cash.text).toBe(expectedCash);
    expect(layout.cash.whiteSpace).toBe('nowrap');
    expect(layout.cash.nowrapAll).toBe(true);
    expect(layout.cash.scrollWidth).toBeLessThanOrEqual(layout.cash.clientWidth + 1);
    expect(layout.cash.height).toBeLessThanOrEqual(layout.cash.lineHeight * 1.5);
  }

  const firstLayout = await readCardLayout();
  expectSingleLine(
    firstLayout,
    'Выписка: 150 000 ₽ · вне выписки: 0 ₽ · след. ' + nextStatementShort,
    'Вывод в грейс: 50 000 из 50 000 ₽ · сброс ' + nextStatementShort,
  );

  await fixedCard.locator('[data-action="quick-edit"]').click();
  await expect(page.locator('#quick-form')).toBeVisible();
  const modalInfo = page.locator('.modal-next-statement');
  await expect(modalInfo).toContainText('Следующая выписка: ' + nextStatementRu);
  await expect(modalInfo).toContainText('Траты до этой даты попадут в следующую выписку.');
  const modalLayout = await page.evaluate(function () {
    const modal = document.querySelector('.modal');
    const info = document.querySelector('.modal-next-statement');
    const dateEl = info ? info.querySelector('.nowrap') : null;
    return {
      modalOverflow: modal ? modal.scrollWidth - modal.clientWidth : -1,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      dateWhiteSpace: dateEl ? getComputedStyle(dateEl).whiteSpace : '',
    };
  });
  expect(modalLayout.modalOverflow).toBeLessThanOrEqual(1);
  expect(modalLayout.docOverflow).toBeLessThanOrEqual(1);
  expect(modalLayout.dateWhiteSpace).toBe('nowrap');

  // Увеличиваем долг до 300 000 → обе суммы в строке выписки шестизначные.
  await page.fill('#quick-form input[name="debt"]', '300000');
  await page.click('#quick-form button[type="submit"]');
  await expect(page.locator('#quick-form')).toHaveCount(0);
  await expect
    .poll(
      async function () {
        return (await readCardLayout()).stmt.text;
      },
      { timeout: 10000 },
    )
    .toBe('Выписка: 150 000 ₽ · вне выписки: 150 000 ₽ · след. ' + nextStatementShort);
  const sixLayout = await readCardLayout();
  expectSingleLine(
    sixLayout,
    'Выписка: 150 000 ₽ · вне выписки: 150 000 ₽ · след. ' + nextStatementShort,
    'Вывод в грейс: 50 000 из 50 000 ₽ · сброс ' + nextStatementShort,
  );

  // Не-фиксированная карта: строки выписки нет ни в карточке, ни в модалке.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="alfa100"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const alfaCard = page.locator('.card', { hasText: 'Альфа-Банк' });
  await expect(alfaCard.locator('.fixed-statement-note')).toHaveCount(0);
  await expect(alfaCard).not.toContainText('вне выписки:');
  await alfaCard.locator('[data-action="quick-edit"]').click();
  await expect(page.locator('#quick-form')).toBeVisible();
  await expect(page.locator('.modal-next-statement')).toHaveCount(0);
  await expect(page.locator('.modal')).not.toContainText('Следующая выписка:');
  await page.click('.modal-close[data-modal-action="close"]');
});

test('Модалки поиска: visualViewport offsetTop не сдвигает шторку (подписки и рассрочки/BNPL)', async ({
  page,
}) => {
  // Симуляция iOS: visualViewport.offsetTop становится большим при фокусе в поиске
  // и скролле списка. fixed-слой не должен из-за этого уезжать вниз.
  await page.addInitScript(function () {
    var listeners = {};
    var fake = {
      width: 402,
      height: 874,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: function (type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener: function () {},
    };
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get: function () {
        return fake;
      },
    });
    Object.defineProperty(navigator, 'standalone', {
      configurable: true,
      get: function () {
        return true;
      },
    });
    window.__setFakeVV = function (height, offsetTop) {
      fake.height = height;
      fake.offsetTop = offsetTop;
      (listeners.resize || []).forEach(function (fn) {
        fn();
      });
      (listeners.scroll || []).forEach(function (fn) {
        fn();
      });
    };
  });
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const readPickerState = function (args) {
    const listSelector = args[0];
    const searchSelector = args[1];
    const css = getComputedStyle(document.documentElement);
    const backdrop = document.querySelector('.modal-backdrop');
    const modal = document.querySelector('.modal');
    const list = document.querySelector(listSelector);
    const search = document.querySelector(searchSelector);
    const br = backdrop.getBoundingClientRect();
    const mr = modal.getBoundingClientRect();
    const sr = search.getBoundingClientRect();
    return {
      vvOffset: css.getPropertyValue('--vv-offset-top').trim(),
      vvHeight: css.getPropertyValue('--vv-height').trim(),
      vvh: css.getPropertyValue('--vvh').trim(),
      vvTop: css.getPropertyValue('--vv-top').trim(),
      appOffset: css.getPropertyValue('--app-offset-top').trim(),
      appHeight: css.getPropertyValue('--app-height').trim(),
      backdropTop: Math.round(br.top),
      backdropHeight: Math.round(br.height),
      modalTop: Math.round(mr.top),
      modalBottom: Math.round(mr.bottom),
      modalOverflowY: getComputedStyle(modal).overflowY,
      modalScrollable: modal.scrollHeight > modal.clientHeight + 1,
      modalScrollTop: modal.scrollTop,
      listOverflowY: getComputedStyle(list).overflowY,
      listOverscroll: getComputedStyle(list).overscrollBehaviorY,
      listScrollable: list.scrollHeight > list.clientHeight + 1,
      listScrollTop: list.scrollTop,
      searchTop: Math.round(sr.top),
      searchBottom: Math.round(sr.bottom),
    };
  };

  // 1. Подписки: ввод буквы + скролл списка при смещённом visualViewport.
  await page.click('.payments-topbar [data-action="add-subscription"]');
  await expect(page.locator('.modal.modal-picker')).toBeVisible();
  await page.fill('#subscription-search', 'г');
  await page.evaluate(function () {
    window.__setFakeVV(500, 300);
  });
  await expect
    .poll(function () {
      return page.evaluate(function () {
        return getComputedStyle(document.documentElement).getPropertyValue('--vv-height').trim();
      });
    })
    .toBe('500px');
  await page.waitForTimeout(300);
  let subs = await page.evaluate(readPickerState, ['#subscription-template-list', '#subscription-search']);
  expect(subs.vvOffset).toBe('0px');
  expect(subs.vvHeight).toBe('500px');
  expect(subs.vvh).toBe('500px');
  expect(subs.vvTop).toBe('300px');
  expect(subs.appOffset).toBe('0px');
  expect(subs.appHeight).toBe('500px');
  expect(subs.backdropTop).toBe(300);
  expect(subs.backdropHeight).toBe(500);
  expect(subs.modalTop).toBeGreaterThanOrEqual(300);
  expect(subs.modalBottom).toBeLessThanOrEqual(800);
  expect(subs.modalOverflowY).toBe('hidden');
  expect(subs.modalScrollable).toBe(false);
  expect(subs.listScrollable).toBe(true);
  expect(subs.listOverscroll).toBe('contain');
  expect(subs.searchTop).toBeGreaterThanOrEqual(300);
  expect(subs.searchBottom).toBeLessThanOrEqual(800);

  await page.evaluate(function () {
    const list = document.querySelector('#subscription-template-list');
    list.scrollTop = list.scrollHeight;
    window.__setFakeVV(500, 300);
  });
  await page.waitForTimeout(80);
  const subsAfter = await page.evaluate(readPickerState, [
    '#subscription-template-list',
    '#subscription-search',
  ]);
  expect(subsAfter.listScrollTop).toBeGreaterThan(0);
  expect(subsAfter.modalScrollTop).toBe(0);
  expect(subsAfter.backdropTop).toBe(300);
  expect(subsAfter.searchTop).toBe(subs.searchTop);
  expect(subsAfter.searchBottom).toBe(subs.searchBottom);
  await page.click('.modal-close[data-modal-action="close"]');

  // 2. Карты: чип «Рассрочки и BNPL», буква в поиске и скролл списка.
  await page.click('.payments-topbar [data-action="add-card"]');
  await expect(page.locator('.modal.modal-picker')).toBeVisible();
  await page.click('[data-modal-action="set-template-group"][data-group="installment"]');
  await page.fill('#template-search', 'а');
  await page.evaluate(function () {
    window.__setFakeVV(500, 300);
  });
  await expect
    .poll(function () {
      return page.evaluate(function () {
        return getComputedStyle(document.documentElement).getPropertyValue('--vv-height').trim();
      });
    })
    .toBe('500px');
  await page.waitForTimeout(300);
  const cards = await page.evaluate(readPickerState, ['#template-list', '#template-search']);
  expect(cards.vvOffset).toBe('0px');
  expect(cards.vvh).toBe('500px');
  expect(cards.vvTop).toBe('300px');
  expect(cards.appOffset).toBe('0px');
  expect(cards.backdropTop).toBe(300);
  expect(cards.backdropHeight).toBe(500);
  expect(cards.modalTop).toBeGreaterThanOrEqual(300);
  expect(cards.modalBottom).toBeLessThanOrEqual(800);
  expect(cards.modalOverflowY).toBe('hidden');
  expect(cards.modalScrollable).toBe(false);
  expect(cards.listScrollable).toBe(true);
  expect(cards.listOverscroll).toBe('contain');
  expect(cards.searchTop).toBeGreaterThanOrEqual(300);
  expect(cards.searchBottom).toBeLessThanOrEqual(800);

  await page.evaluate(function () {
    const list = document.querySelector('#template-list');
    list.scrollTop = list.scrollHeight;
    window.__setFakeVV(500, 300);
  });
  await page.waitForTimeout(80);
  const cardsAfter = await page.evaluate(readPickerState, ['#template-list', '#template-search']);
  expect(cardsAfter.listScrollTop).toBeGreaterThan(0);
  expect(cardsAfter.modalScrollTop).toBe(0);
  expect(cardsAfter.backdropTop).toBe(300);
  expect(cardsAfter.searchTop).toBe(cards.searchTop);
  expect(cardsAfter.searchBottom).toBe(cards.searchBottom);
});

test('iOS: visualViewport 450px, модалка «Новый счёт» и выбор без автофокуса (390×844)', async ({
  page,
}) => {
  await page.addInitScript(function () {
    var listeners = {};
    var fake = {
      width: 390,
      height: 844,
      offsetTop: 0,
      offsetLeft: 0,
      scale: 1,
      addEventListener: function (type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener: function () {},
    };
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get: function () {
        return fake;
      },
    });
    try {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        get: function () {
          return 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
        },
      });
    } catch (e) {}
    window.__setFakeVV = function (height, offsetTop) {
      fake.height = height;
      fake.offsetTop = offsetTop;
      (listeners.resize || []).forEach(function (fn) {
        fn();
      });
      (listeners.scroll || []).forEach(function (fn) {
        fn();
      });
    };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const readModalGeom = function () {
    function rect(sel) {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    }
    const rootCss = getComputedStyle(document.documentElement);
    const body = document.body;
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      scrollY: window.scrollY,
      vvh: rootCss.getPropertyValue('--vvh').trim(),
      vvTop: rootCss.getPropertyValue('--vv-top').trim(),
      bodyPosition: body.style.position,
      bodyOverflow: body.style.overflow,
      bodyWidth: body.style.width,
      modal: rect('#modal-root .modal'),
      header: rect('#modal-root .modal-header'),
      close: rect('#modal-root .modal-header .modal-close'),
      submit: rect('#modal-root form button[type="submit"]'),
      activeId: document.activeElement ? document.activeElement.id : '',
    };
  };

  // 1. Модалка «Новый счёт»: фокус в поля при клавиатуре (visualViewport 450px).
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await expect(page.locator('#account-form')).toBeVisible();
  await page.waitForTimeout(260);
  await page.locator('#account-name').focus();
  await page.evaluate(function () {
    window.__setFakeVV(450, 0);
  });
  await page.waitForTimeout(120);
  let geom = await page.evaluate(readModalGeom);
  expect(geom.vvh).toBe('450px');
  expect(geom.vvTop).toBe('0px');
  expect(geom.bodyPosition).toBe('fixed');
  expect(geom.bodyOverflow).toBe('hidden');
  expect(geom.bodyWidth).toBe('100%');
  expect(geom.modal).toBeTruthy();
  expect(geom.modal.top).toBeGreaterThanOrEqual(0);
  expect(geom.modal.bottom).toBeLessThanOrEqual(450);
  expect(geom.header.top).toBeGreaterThanOrEqual(0);
  expect(geom.close.top).toBeGreaterThanOrEqual(0);
  expect(geom.close.bottom).toBeLessThanOrEqual(450);
  expect(geom.submit.top).toBeGreaterThanOrEqual(0);
  expect(geom.submit.bottom).toBeLessThanOrEqual(450);

  await page.locator('#account-balance').focus();
  await page.evaluate(function () {
    window.__setFakeVV(450, 0);
  });
  await page.waitForTimeout(120);
  geom = await page.evaluate(readModalGeom);
  expect(geom.activeId).toBe('account-balance');
  expect(geom.modal.top).toBeGreaterThanOrEqual(0);
  expect(geom.modal.bottom).toBeLessThanOrEqual(450);
  expect(geom.header.top).toBeGreaterThanOrEqual(0);
  expect(geom.close.bottom).toBeLessThanOrEqual(450);
  expect(geom.submit.bottom).toBeLessThanOrEqual(450);
  const balanceRect = await page.locator('#account-balance').boundingBox();
  expect(balanceRect).toBeTruthy();
  expect(balanceRect.y).toBeGreaterThanOrEqual(0);
  expect(balanceRect.y + balanceRect.height).toBeLessThanOrEqual(450);

  // Закрытие возвращает обычную прокрутку body.
  await page.evaluate(function () {
    window.__setFakeVV(844, 0);
  });
  await page.click('#account-form [data-modal-action="close"]');
  await expect(page.locator('#account-form')).toHaveCount(0);
  const afterClose = await page.evaluate(function () {
    return {
      position: document.body.style.position,
      overflow: document.body.style.overflow,
      modalOpenClass: document.documentElement.classList.contains('modal-open'),
      vvh: getComputedStyle(document.documentElement).getPropertyValue('--vvh').trim(),
    };
  });
  expect(afterClose.position).toBe('');
  expect(afterClose.overflow).toBe('');
  expect(afterClose.modalOpenClass).toBe(false);
  expect(afterClose.vvh).toBe('844px');

  // 2. Модалки выбора с главного экрана: поиск не в автофокусе, шапка не обрезана.
  await page.click('[data-tab="cards"]');
  await page.click('.payments-topbar [data-action="add-subscription"]');
  await expect(page.locator('.modal.modal-picker')).toBeVisible();
  await page.waitForTimeout(260);
  let picker = await page.evaluate(readModalGeom);
  expect(picker.activeId).not.toBe('subscription-search');
  expect(picker.modal.top).toBeGreaterThanOrEqual(0);
  expect(picker.header.top).toBeGreaterThanOrEqual(0);
  expect(picker.close.top).toBeGreaterThanOrEqual(0);
  expect(picker.close.bottom).toBeLessThanOrEqual(844);
  await page.click('.modal-close[data-modal-action="close"]');
  await expect(page.locator('.modal.modal-picker')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-card"]');
  await expect(page.locator('.modal.modal-picker')).toBeVisible();
  await page.waitForTimeout(260);
  picker = await page.evaluate(readModalGeom);
  expect(picker.activeId).not.toBe('template-search');
  expect(picker.modal.top).toBeGreaterThanOrEqual(0);
  expect(picker.header.top).toBeGreaterThanOrEqual(0);
  expect(picker.close.top).toBeGreaterThanOrEqual(0);
  expect(picker.close.bottom).toBeLessThanOrEqual(844);
  await page.click('.modal-close[data-modal-action="close"]');
  await expect(page.locator('.modal.modal-picker')).toHaveCount(0);
});

test('Долг/Уведомления/Настройки: статистика подписок, раздельный .ics, без диагностики', async ({
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  // Карта и две подписки: обычная (399 ₽/мес) и долгосрочная до 2031 (5 999 ₽/год).
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для статистики');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await page.fill('#subscription-form input[name="name"]', 'Долгая подписка');
  await page.fill('#subscription-form input[name="amount"]', '5999');
  await page.selectOption('#subscription-period', 'yearly');
  await page.fill('#subscription-form input[name="next_date"]', '2031-05-01');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // 1. Вкладка «Долг»: статистика подписок в самом низу.
  await openSecondary(page, 'debt');
  const debtStats = page.locator('#debt-subscriptions-stats');
  await expect(debtStats).toBeAttached();
  await debtStats.scrollIntoViewIfNeeded();
  await expect(debtStats).toBeVisible();
  await expect(debtStats).toContainText('Статистика подписок');
  await expect(debtStats).toContainText('Расход в месяц');
  await expect(debtStats).toContainText('399 ₽');
  await expect(debtStats).toContainText('Оплачено надолго · 1');
  await expect(debtStats).toContainText('5 999 ₽');
  await expect(debtStats).toContainText('Долгосрочные в пересчёте');
  await expect(debtStats).toContainText('≈ 499,92 ₽/мес');
  await expect(debtStats).toContainText('Ближайшее списание');
  await expect(debtStats).toContainText('Яндекс Плюс');
  await expect(debtStats.locator('.mini-stat')).toHaveCount(4);
  const debtStatsPos = await page.evaluate(function () {
    const view = document.querySelector('#view');
    const cards = Array.from(view.querySelectorAll('.section-card'));
    const stats = document.querySelector('#debt-subscriptions-stats');
    return {
      isLast: cards[cards.length - 1] === stats,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(debtStatsPos.isLast).toBe(true);
  expect(debtStatsPos.overflow).toBeLessThanOrEqual(1);

  // 2. Вкладка «Уведомления»: три кнопки .ics — карты / подписки / всё вместе.
  await openSecondary(page, 'timeline');
  const exportCard = page.locator('#ics-export-card');
  await expect(exportCard).toBeVisible({ timeout: 15000 });
  await expect(exportCard).toContainText('Сохранить в календарь (.ics)');
  await expect(exportCard).toContainText('Выберите, что сохранить на 90 дн.:');
  await expect(exportCard).not.toContainText('9090');
  await page.click('.horizon-btn[data-days="30"]');
  await expect(page.locator('#ics-export-card')).toContainText(
    'Выберите, что сохранить на 30 дн.:',
  );
  await expect(page.locator('#ics-export-card')).not.toContainText('3030');
  await page.click('.horizon-btn[data-days="180"]');
  await expect(page.locator('#ics-export-card')).toContainText(
    'Выберите, что сохранить на 180 дн.:',
  );
  await expect(page.locator('#ics-export-card')).not.toContainText('180180');
  await page.click('.horizon-btn[data-days="90"]');
  await expect(page.locator('#ics-export-card')).toContainText(
    'Выберите, что сохранить на 90 дн.:',
  );
  const cardsBtn = exportCard.locator('[data-action="export-ics"][data-scope="cards"]');
  const subsBtn = exportCard.locator('[data-action="export-ics"][data-scope="subscriptions"]');
  const allBtn = exportCard.locator('[data-action="export-ics"][data-scope="all"]');
  await expect(cardsBtn).toBeVisible();
  await expect(subsBtn).toBeVisible();
  await expect(allBtn).toBeVisible();
  await expect(cardsBtn).toBeEnabled();
  await expect(subsBtn).toBeEnabled();
  await expect(allBtn).toBeEnabled();
  const countsText = await exportCard.locator('.ics-export-actions').innerText();
  const countCards = Number((/Только карты · (\d+)/.exec(countsText) || [])[1]);
  const countSubs = Number((/Только подписки · (\d+)/.exec(countsText) || [])[1]);
  const countAll = Number((/Все вместе · (\d+)/.exec(countsText) || [])[1]);
  expect(countCards).toBeGreaterThan(0);
  expect(countSubs).toBeGreaterThan(0);
  expect(countAll).toBe(countCards + countSubs);
  const timelineOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(timelineOverflow).toBeLessThanOrEqual(1);

  // 3. «Настройки» доступны из меню в шапке: понятные блоки, без «Диагностики экрана».
  await page.click('#menu-btn');
  const backupTab = page.locator('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(backupTab).toContainText('Настройки');
  await expect(backupTab).not.toContainText('Бэкап');
  await backupTab.click();
  await expect(page.locator('body')).toContainText('Данные и подписки');
  await expect(page.locator('body')).toContainText('Резервная копия и перенос');
  await expect(page.locator('body')).toContainText('Расписание уведомлений');
  await expect(page.locator('body')).toContainText(
    'Ежедневный дайджест в выбранное время МСК: платежи по дате каждой карты (за 3/2/1/0 дн.), Сплит (2/1/0 дн.), Кубышка (1/0 дн.), минимальные платежи, контроль лимитов по расчётному периоду (в т. ч. Т-Банка) и просрочки ежедневно. За 2 дня до конца месяца — сводный отчёт по доходности.',
  );
  await expect(page.locator('body')).not.toContainText(
    'Ежедневная проверка идёт в выбранное время МСК',
  );
  await expect(page.locator('body')).toContainText('О приложении');
  await expect(page.locator('body')).toContainText('Круглик 2.6.3 —');
  await expect(page.locator('[data-action="screen-diagnostics"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Диагностика экрана');
  // Онбординг ссылается на «Настройки», а не на «Бэкап».
  await page.click('[data-action="show-onboarding"]');
  const onboarding = page.locator('#modal-root .modal');
  await expect(onboarding).toContainText('Возможности Круглика 2.6.3');
  await expect(onboarding).toContainText('Умный выбор карты и кредитная карусель');
  await expect(onboarding).toContainText('Единый учёт счетов, операций и подписок');
  await expect(onboarding).toContainText('Сканер QR-чеков и архив');
  await expect(onboarding).toContainText('Приватность и кроссплатформенность');
  await expect(onboarding).toContainText('AES-256-GCM');
  await expect(onboarding).toContainText('«Настройки»');
  await expect(onboarding).not.toContainText('«Бэкап»');
  await page.click('.modal-close[data-modal-action="close-onboarding"]');
  const settingsOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(settingsOverflow).toBeLessThanOrEqual(1);
  // Тап по логотипу возвращает на главный экран и не открывает скрытую диагностику.
  await page.click('.brand');
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  await expect(page.locator('.tab-btn[data-tab="cards"]')).toHaveClass(/active/);
});

test('Логотип в шапке возвращает на «Карты» в режим «Все» и сбрасывает фильтры', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для возврата');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('[data-action="set-payments-view"][data-view="cards"]');
  await page.fill('#card-search', 'несуществующая');
  await page.click('.owner-chip[data-owner="me"]');
  await page.click('[data-action="toggle-urgent"]');
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('[data-tab="analytics"]')).toHaveClass(/active/);

  await expect(page.locator('.brand-btn')).toHaveAttribute('aria-label', 'На главный экран');
  await page.click('.brand-btn');

  await expect(page.locator('.tab-btn[data-tab="cards"]')).toHaveClass(/active/);
  await expect(page.locator('.payments-view-btn.active')).toHaveText('Все');
  await expect(page.locator('#card-search')).toHaveValue('');
  await expect(page.locator('.owner-chip.active')).toHaveAttribute('data-owner', 'all');
  await expect(page.locator('[data-action="toggle-urgent"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.bank-filter')).toHaveCount(0);
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
});


test('Профит от карусели: настройка ставки в «Настройках», модалка и 375px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  const today = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const due = new Date(today + 'T00:00:00Z');
  due.setUTCDate(due.getUTCDate() + 30);
  const dueDate = due.toISOString().slice(0, 10);

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для карусели');
  await page.fill('#card-form input[name="debt"]', '100000');
  await page.fill('#card-form input[name="due_date"]', dueDate);
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // 1. «Сводка»: полей ставки/суммы нет, карточка профита кликабельна и доступна с клавиатуры.
  await openSecondary(page, 'debt');
  const profitCard = page.locator('#carousel-profit-card');
  await expect(profitCard).toBeVisible({ timeout: 15000 });
  await expect(profitCard).toContainText('Профит от карусели');
  await expect(profitCard).toContainText('ставка НС 16,5%');
  await expect(profitCard.locator('.carousel-profit-edit svg')).toBeVisible();
  await expect(profitCard).toHaveAttribute('role', 'button');
  await expect(profitCard).toHaveAttribute('tabindex', '0');
  await expect(page.locator('#savings-rate')).toHaveCount(0);
  await expect(page.locator('#savings-override')).toHaveCount(0);
  await expect(page.locator('[data-action="save-savings"]')).toHaveCount(0);

  // 2. «Настройки»: финансовый раздел ставки НС, сохранение и валидация (точка/запятая).
  await openSecondary(page, 'backup');
  const settingsCard = page.locator('#savings-settings-card');
  await expect(settingsCard).toBeVisible({ timeout: 15000 });
  await expect(settingsCard).toContainText('Накопительный счёт (НС)');
  await expect(page.locator('#savings-rate')).toHaveValue('16.5');
  await expect(page.locator('#savings-rate')).toHaveAttribute('inputmode', 'decimal');
  await expect(page.locator('#savings-override')).toBeVisible();

  async function saveSettingsSavings(rate, override) {
    await page.fill('#savings-rate', rate);
    await page.fill('#savings-override', override);
    await page.click('[data-action="save-savings"]');
    await page.waitForFunction(function () {
      const btn = document.querySelector('[data-action="save-savings"]');
      return Boolean(btn && !btn.disabled && document.querySelector('#savings-rate'));
    });
  }

  // Невалидная ставка не сохраняется.
  await page.fill('#savings-rate', '101');
  await page.click('[data-action="save-savings"]');
  await expect(page.locator('.toast')).toContainText('Ставка должна быть числом от 0 до 100%');
  await expect(page.locator('#savings-settings-card')).toBeVisible();

  // Ставка 0 → плашка в «Сводке» скрыта.
  await saveSettingsSavings('0', '');
  await openSecondary(page, 'debt');
  await expect(page.locator('#carousel-profit-card')).toBeHidden({ timeout: 15000 });
  await openSecondary(page, 'backup');
  await expect(page.locator('#savings-rate')).toHaveValue('0');

  // Запятая как десятичный разделитель: 20,5% → 100 000 × 20,5% / 12 ≈ 1 708 ₽/мес.
  await saveSettingsSavings('20,5', '');
  await expect(page.locator('#savings-rate')).toHaveValue('20.5');
  await openSecondary(page, 'debt');
  await expect(profitCard).toBeVisible({ timeout: 15000 });
  await expect(profitCard).toContainText('ставка НС 20,5%');
  await expect(profitCard).toContainText('≈1 708 ₽/мес');
  await expect(profitCard).toContainText('В грейсе: 100 000 ₽');
  await expect(profitCard).toContainText('До погашения: ≈');
  await expect(profitCard).toContainText('Нажмите, чтобы изменить ставку');
  await expect(profitCard).not.toContainText('Как считается');
  await expect(profitCard.locator('.carousel-profit-breakdown')).toHaveCount(0);
  await expect(profitCard.locator('#cp-note')).toHaveCount(0);
  const compactBox = await profitCard.boundingBox();
  expect(compactBox && compactBox.height).toBeLessThanOrEqual(150);

  // 3. Модалка по клику: автофокус, inputmode=decimal, живое превью.
  const modal = page.locator('#modal-root .modal');
  await profitCard.click();
  await expect(modal).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(260);
  await expect(modal).toContainText('Ставка НС');
  const modalRate = page.locator('#savings-modal-rate');
  await expect(modalRate).toHaveValue('20.5');
  await expect(modalRate).toHaveAttribute('inputmode', 'decimal');
  const focusedId = await page.evaluate(function () {
    return document.activeElement ? document.activeElement.id : '';
  });
  expect(focusedId).toBe('savings-modal-rate');
  await modalRate.fill('10');
  await expect(page.locator('#savings-modal-preview')).toContainText('≈833 ₽/мес');
  const modalGeometry = await page.evaluate(function () {
    function rect(el) {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    }
    const input = document.querySelector('#savings-modal-rate');
    const cancel = document.querySelector('.savings-modal-actions [data-modal-action="close"]');
    const save = document.querySelector('.savings-modal-actions [data-modal-action="save-savings-rate-modal"]');
    const breakdown = document.querySelector('.carousel-profit-breakdown');
    const modalEl = document.querySelector('#modal-root .modal');
    const previewEl = document.querySelector('#savings-modal-preview');
    const style = breakdown ? getComputedStyle(breakdown) : null;
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      input: rect(input),
      cancel: rect(cancel),
      save: rect(save),
      breakdownOverflow: style ? style.overflowY : '',
      modalWidth: modalEl.clientWidth,
      modalScrollWidth: modalEl.scrollWidth,
      previewWidth: previewEl.clientWidth,
      previewScrollWidth: previewEl.scrollWidth,
      modalHeight: modalEl.getBoundingClientRect().height,
    };
  });
  expect(modalGeometry.input).toBeTruthy();
  expect(modalGeometry.cancel).toBeTruthy();
  expect(modalGeometry.save).toBeTruthy();
  expect(modalGeometry.input.top).toBeGreaterThanOrEqual(0);
  expect(modalGeometry.input.bottom).toBeLessThanOrEqual(modalGeometry.vh);
  expect(modalGeometry.cancel.top).toBeGreaterThanOrEqual(0);
  expect(modalGeometry.cancel.bottom).toBeLessThanOrEqual(modalGeometry.vh);
  expect(modalGeometry.save.bottom).toBeLessThanOrEqual(modalGeometry.vh);
  expect(modalGeometry.cancel.right).toBeLessThanOrEqual(modalGeometry.vw);
  expect(modalGeometry.save.left).toBeGreaterThanOrEqual(0);
  expect(modalGeometry.breakdownOverflow).toBe('auto');
  expect(modalGeometry.modalScrollWidth).toBeLessThanOrEqual(modalGeometry.modalWidth);
  expect(modalGeometry.previewScrollWidth).toBeLessThanOrEqual(modalGeometry.previewWidth);
  expect(modalGeometry.modalHeight).toBeLessThanOrEqual(modalGeometry.vh - 100);
  await expect(modal.locator('.savings-formula-details summary')).toHaveText('Как считается');
  await expect(modal.locator('.savings-formula-details')).toContainText('В месяц = база в грейсе');
  await modal.locator('.savings-breakdown-details summary').click();
  const breakdownText = await page.locator('.carousel-profit-breakdown').innerText();
  expect(breakdownText).not.toContain('₽ ₽');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);

  // Закрытие по клику на фон.
  await profitCard.click();
  await expect(modal).toBeVisible();
  await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } });
  await expect(modal).toHaveCount(0);

  // Доступность с клавиатуры: Enter на карточке открывает модалку.
  await profitCard.focus();
  await page.keyboard.press('Enter');
  await expect(modal).toBeVisible({ timeout: 10000 });

  // Невалидное значение: ошибка внутри модалки, окно не закрывается.
  await page.locator('#savings-modal-rate').fill('abc');
  await page.click('[data-modal-action="save-savings-rate-modal"]');
  await expect(page.locator('#savings-modal-error')).toContainText('от 0 до 100%');
  await expect(modal).toBeVisible();

  // Сохранение из модалки через запятую 20,0 → закрытие, toast, пересчёт без перезагрузки.
  await page.locator('#savings-modal-rate').fill('20,0');
  await page.click('[data-modal-action="save-savings-rate-modal"]');
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('Ставка НС сохранена');
  await expect(profitCard).toBeVisible({ timeout: 15000 });
  await expect(profitCard).toContainText('ставка НС 20%');
  await expect(profitCard).toContainText('≈1 667 ₽/мес');

  // Значение в «Настройках» обновилось без перезагрузки страницы.
  await openSecondary(page, 'backup');
  await expect(page.locator('#savings-rate')).toHaveValue('20');

  // Баланс НС больше не влияет на профит от карусели: 50 000 ₽ на счёте не меняют расчёт по долгу 100 000 ₽.
  await saveSettingsSavings('20', '50000');
  await openSecondary(page, 'debt');
  await expect(profitCard).toBeVisible({ timeout: 15000 });
  await expect(profitCard).toContainText('≈1 667 ₽/мес');
  await expect(profitCard).toContainText('В грейсе: 100 000 ₽');
  await expect(profitCard.locator('#cp-note')).toHaveCount(0);
  await expect(profitCard).not.toContainText('Баланс НС');
  await expect(profitCard).not.toContainText('На НС');

  // Превью в модалке считается только от базы в грейсе; «Отмена» не меняет ставку.
  await profitCard.click();
  await expect(modal).toBeVisible();
  await expect(modal).not.toContainText('сумма НС');
  await expect(modal).not.toContainText('Баланс НС');
  await expect(modal).not.toContainText('при сохранении суммы на НС');
  await page.locator('#savings-modal-rate').fill('10');
  await expect(page.locator('#savings-modal-preview')).toContainText('≈833 ₽/мес');
  await modal.getByRole('button', { name: 'Отмена' }).click();
  await expect(modal).toHaveCount(0);
  await expect(profitCard).toContainText('ставка НС 20%');

  const lightCheck = await page.evaluate(function () {
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      bg: getComputedStyle(document.querySelector('#carousel-profit-card')).backgroundColor,
    };
  });
  expect(lightCheck.overflow).toBeLessThanOrEqual(1);
  expect(lightCheck.bg).not.toBe('rgba(0, 0, 0, 0)');

  // Светлая и тёмная темы: карточка и модалка видны, фон меняется, переполнения нет.
  await openSecondary(page, 'backup');
  await page.click('[data-action="set-theme"][data-theme-value="light"]');
  await openSecondary(page, 'debt');
  await expect(profitCard).toBeVisible({ timeout: 10000 });
  const lightBg = await profitCard.evaluate(function (el) {
    return getComputedStyle(el).backgroundColor;
  });
  await profitCard.click();
  await expect(modal).toBeVisible();
  const lightModalCheck = await page.evaluate(function () {
    const m = document.querySelector('#modal-root .modal');
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      bg: m ? getComputedStyle(m).backgroundColor : '',
    };
  });
  expect(lightModalCheck.overflow).toBeLessThanOrEqual(1);
  expect(lightModalCheck.bg).not.toBe('');
  await page.keyboard.press('Escape');
  await openSecondary(page, 'backup');
  await page.click('[data-action="set-theme"][data-theme-value="dark"]');
  await openSecondary(page, 'debt');
  await expect(profitCard).toBeVisible({ timeout: 10000 });
  const darkBg = await profitCard.evaluate(function (el) {
    return getComputedStyle(el).backgroundColor;
  });
  expect(lightBg).not.toBe(darkBg);
  const finalOverflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(finalOverflow).toBeLessThanOrEqual(1);
});

test('Профит от карусели: компактная карточка и скролл разбивки (375×812 / 390×844)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  const created = await page.evaluate(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const base = new Date(st.today + 'T00:00:00Z');
    for (let i = 0; i < 22; i++) {
      const d = new Date(base.getTime());
      d.setUTCDate(d.getUTCDate() + 10 + i);
      await window.CardMinderBackend.invoke('saveCard', {
        name: 'Карта ' + (i + 1),
        owner: 'me',
        type: 'floating_grace',
        grace_days: 100,
        debt: 1000 + i * 500,
        due_date: d.toISOString().slice(0, 10),
      });
    }
    return true;
  });
  expect(created).toBe(true);
  await page.reload({ waitUntil: 'load' });
  const carouselGate = page.locator('#vault-pass');
  if (await carouselGate.isVisible().catch(function () {
    return false;
  })) {
    await carouselGate.fill(PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await expect(page.locator('.card-name', { hasText: 'Карта 22' })).toBeAttached({ timeout: 15000 });

  const configs = [
    { width: 375, height: 812, theme: 'dark' },
    { width: 375, height: 812, theme: 'light' },
    { width: 390, height: 844, theme: 'dark' },
    { width: 390, height: 844, theme: 'light' },
  ];
  for (const cfg of configs) {
    await page.setViewportSize({ width: cfg.width, height: cfg.height });
    await openSecondary(page, 'backup');
    await page.click('[data-action="set-theme"][data-theme-value="' + cfg.theme + '"]');
    await openSecondary(page, 'debt');
    const card = page.locator('#carousel-profit-card');
    await expect(card).toBeVisible({ timeout: 10000 });
    const cardBox = await card.boundingBox();
    expect(cardBox).toBeTruthy();
    expect(cardBox.height).toBeLessThanOrEqual(150);
    await card.click();
    const modal = page.locator('#modal-root .modal');
    await expect(modal).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(260);
    await modal.locator('.savings-breakdown-details summary').click();
    await expect(modal.locator('.carousel-profit-breakdown')).toBeVisible();
    const geom = await page.evaluate(function () {
      function rect(sel) {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      }
      const bd = document.querySelector('.carousel-profit-breakdown');
      return {
        vh: window.innerHeight,
        vw: window.innerWidth,
        input: rect('#savings-modal-rate'),
        cancel: rect('.savings-modal-actions [data-modal-action="close"]'),
        save: rect('.savings-modal-actions [data-modal-action="save-savings-rate-modal"]'),
        modal: rect('#modal-root .modal'),
        bdClient: bd ? bd.clientHeight : 0,
        bdScroll: bd ? bd.scrollHeight : 0,
        bdOverflow: bd ? getComputedStyle(bd).overflowY : '',
      };
    });
    expect(geom.input).toBeTruthy();
    expect(geom.cancel).toBeTruthy();
    expect(geom.save).toBeTruthy();
    expect(geom.modal).toBeTruthy();
    expect(geom.input.top).toBeGreaterThanOrEqual(0);
    expect(geom.input.bottom).toBeLessThanOrEqual(geom.vh);
    expect(geom.cancel.bottom).toBeLessThanOrEqual(geom.vh);
    expect(geom.save.bottom).toBeLessThanOrEqual(geom.vh);
    expect(geom.cancel.top).toBeGreaterThanOrEqual(0);
    expect(geom.save.top).toBeGreaterThanOrEqual(0);
    expect(geom.modal.bottom).toBeLessThanOrEqual(geom.vh + 1);
    expect(geom.modal.top).toBeGreaterThanOrEqual(-1);
    expect(geom.bdOverflow).toBe('auto');
    expect(geom.bdScroll).toBeGreaterThan(geom.bdClient);
    expect(geom.bdClient).toBeLessThanOrEqual(Math.ceil(geom.vh * 0.36) + 2);
    const overflow = await page.evaluate(function () {
      return document.documentElement.scrollWidth - window.innerWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  }
});

test('Подписка: выбор карты оплаты в форме и бейдж карты в списке', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для подписки');
  await page.fill('#card-form input[name="debt"]', '1000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);
  const cardName = page.locator('.card-name', { hasText: 'Карта для подписки' });
  await expect(cardName).toBeVisible();
  const cardId = await cardName.evaluate(function (el) {
    const card = el.closest('.card');
    const btn = card && card.querySelector('[data-action="edit-card"]');
    return btn ? String(btn.dataset.id || '') : '';
  });
  expect(cardId).not.toBe('');

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="custom"]');
  await expect(page.locator('#subscription-form')).toBeVisible();
  const cardSelect = page.locator('#subscription-form select[name="card_id"]');
  await expect(cardSelect).toBeVisible();
  await expect(cardSelect.locator('option').first()).toHaveText('Не выбрана');
  await expect(cardSelect.locator('option', { hasText: 'Карта для подписки' })).toHaveCount(1);
  await page.fill('#subscription-form input[name="name"]', 'Подписка на карту');
  await page.fill('#subscription-form input[name="amount"]', '399');
  await cardSelect.selectOption(cardId);
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  await page.click('#subscriptions-compact-summary [data-action="set-payments-view"][data-view="subs"]');
  const subItem = page.locator('.subscription-item', { hasText: 'Подписка на карту' });
  await expect(subItem).toBeVisible({ timeout: 15000 });
  const cardBadge = subItem.locator('.subscription-badge-card');
  await expect(cardBadge).toBeVisible();
  await expect(cardBadge).toContainText('Карта для подписки');

  // Действия скрыты в меню «•••»; при редактировании выбранная карта сохраняется в селекте.
  await expect(subItem.locator('.subscription-menu')).toHaveClass(/hidden/);
  await subItem.locator('.subscription-menu-btn').click();
  await expect(subItem.locator('.subscription-menu')).not.toHaveClass(/hidden/);
  await subItem.locator('[data-action="edit-subscription"]').click();
  await expect(page.locator('#subscription-form select[name="card_id"]')).toHaveValue(cardId);
  await page.click('.modal-close[data-modal-action="close"]');

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Сводка и общий фильтр Все/Карты/Подписки в Платежах, Сводке и Уведомлениях', async ({
  page,
}) => {
  await page.setViewportSize({ width: 402, height: 874 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await page.waitForSelector('.payments-topbar');

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Карта для сводки');
  await page.fill('#card-form input[name="debt"]', '10000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('.payments-topbar [data-action="add-subscription"]');
  await page.fill('#subscription-search', 'яндекс');
  await page.click('[data-modal-action="pick-subscription-template"][data-key="yandex_plus"]');
  await page.click('#subscription-form button[type="submit"]');
  await expect(page.locator('#subscription-form')).toHaveCount(0);

  // «Сводка» доступна из меню в шапке.
  await page.click('#menu-btn');
  const debtTab = page.locator('[data-modal-action="open-secondary"][data-tab="debt"]');
  await expect(debtTab).toContainText('Сводка');
  await expect(debtTab).not.toContainText('Долг');
  await page.click('.modal-close[data-modal-action="close"]');
  await expect(page.locator('.payments-view-btn.active')).toHaveText('Все');

  // Переключаем «Подписки» в «Платежах» → в «Сводке» тот же фильтр.
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.cards-grid')).toHaveCount(0);
  await openSecondary(page, 'debt');
  await expect(page.locator('.payments-view-btn[data-view="subs"]')).toHaveClass(/active/);
  await expect(page.locator('#debt-subscriptions-stats')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-upcoming')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-upcoming')).toContainText('Яндекс Плюс');
  await expect(page.locator('.hero-card')).toHaveCount(0);
  await expect(page.locator('.breakdown-grid')).toHaveCount(0);

  // Переключаем «Карты» в «Сводке» → в «Платежах» тот же фильтр.
  await page.click('[data-action="set-payments-view"][data-view="cards"]');
  await expect(page.locator('.hero-card')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-stats')).toHaveCount(0);
  await expect(page.locator('#debt-subscriptions-upcoming')).toHaveCount(0);
  await page.click('[data-tab="cards"]');
  await expect(page.locator('.payments-view-btn[data-view="cards"]')).toHaveClass(/active/);
  await expect(page.locator('.cards-grid')).toBeVisible();
  await expect(page.locator('#subscriptions-section')).toHaveCount(0);

  // В «Уведомлениях» тот же фильтр: «Карты» — только события карт.
  await openSecondary(page, 'timeline');
  await expect(page.locator('.payments-view-btn[data-view="cards"]')).toHaveClass(/active/);
  await expect(page.locator('.timeline-item.kind-payment').first()).toBeVisible();
  await expect(page.locator('.timeline-item.kind-subscription')).toHaveCount(0);
  await expect(page.locator('.timeline-summary')).toContainText('карты:');
  await expect(page.locator('.timeline-summary')).not.toContainText('подписки:');
  await expect(page.locator('#ics-export-card [data-scope="cards"]')).toHaveClass(/btn-primary/);
  // Кнопки раздельного/совместного .ics остаются все три.
  await expect(page.locator('#ics-export-card [data-action="export-ics"]')).toHaveCount(3);

  // «Подписки» в «Уведомлениях» — только события подписок.
  await page.click('[data-action="set-payments-view"][data-view="subs"]');
  await expect(page.locator('.timeline-item.kind-subscription').first()).toBeVisible();
  await expect(page.locator('.timeline-item.kind-payment')).toHaveCount(0);
  await expect(page.locator('.timeline-summary')).toContainText('подписки:');
  await expect(
    page.locator('#ics-export-card [data-scope="subscriptions"]'),
  ).toHaveClass(/btn-primary/);

  // «Все» в «Уведомлениях» — оба типа событий.
  await page.click('[data-action="set-payments-view"][data-view="all"]');
  await expect(page.locator('.timeline-item.kind-payment').first()).toBeVisible();
  await expect(page.locator('.timeline-item.kind-subscription').first()).toBeVisible();
  await expect(page.locator('#ics-export-card [data-scope="all"]')).toHaveClass(/btn-primary/);

  // Возврат в «Сводку» с фильтром «Все»: оба блока, статистика подписок внизу.
  await openSecondary(page, 'debt');
  await expect(page.locator('.payments-view-btn[data-view="all"]')).toHaveClass(/active/);
  await expect(page.locator('.hero-card')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-stats')).toBeVisible();
  await expect(page.locator('#debt-subscriptions-upcoming')).toHaveCount(0);
  const lastIsStats = await page.evaluate(function () {
    const cards = Array.from(document.querySelectorAll('#view .section-card'));
    return cards[cards.length - 1] === document.querySelector('#debt-subscriptions-stats');
  });
  expect(lastIsStats).toBe(true);
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('WB Кэш и Сбер · Фикс: шаблоны, конец месяца и пикер перевода 80 000 ₽ (390×844)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  // Последний день текущего календарного месяца (МСК) — ожидаемый дедлайн.
  const todayMsk = await page.evaluate(function () {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  });
  const [year, month] = todayMsk.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const expectedDue =
    String(lastDay).padStart(2, '0') + '.' + String(month).padStart(2, '0') + '.' + year;

  async function addEndOfMonthTemplateCard(opts) {
    await page.click('.payments-topbar [data-action="add-card"]');
    await page.click('[data-modal-action="pick-template"][data-key="' + opts.key + '"]');
    await expect(page.locator('#card-form')).toBeVisible();
    await expect(page.locator('#card-form select[name="type"]')).toHaveValue('end_of_month');
    await expect(page.locator('#card-form input[name="offset_days"]')).toHaveValue('0');
    await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue(
      opts.limitRaw,
    );
    await expect(page.locator('#card-form select[name="cash_reset_type"]')).toHaveValue('calendar');
    await expect(page.locator('#card-form input[name="name"]')).toHaveValue(opts.defaultName);
    await page.fill('#card-form input[name="name"]', opts.name);
    await page.fill('#card-form input[name="debt"]', '1000');
    await page.click('#card-form button[type="submit"]');
    await expect(page.locator('#card-form')).toHaveCount(0);
    const card = page.locator('.card', { hasText: opts.name });
    await expect(card).toBeVisible();
    await expect(card.locator('.due-date')).toHaveText(expectedDue);
    await expect(card.locator('.cash-allowance-note')).toContainText('из ' + opts.limitText + ' ₽');
  }

  await addEndOfMonthTemplateCard({
    key: 'wb',
    name: 'WB Кэш',
    defaultName: 'WB Кэш',
    limitRaw: '100000',
    limitText: '100 000',
  });
  await addEndOfMonthTemplateCard({
    key: 'sberfix',
    name: 'Сбер Фикс (новый)',
    defaultName: 'СберКарта Фикс',
    limitRaw: '50000',
    limitText: '50 000',
  });
  await addEndOfMonthTemplateCard({
    key: 'sberfix_old',
    name: 'Сбер Фикс (старый)',
    defaultName: 'СберКарта Фикс (старый тариф)',
    limitRaw: '100000',
    limitText: '100 000',
  });

  // Пикер: перевод 80 000 ₽ — WB Кэш и Сбер · Фикс (старый) проходят,
  // Сбер · Фикс (новый) с лимитом 50 000 ₽ уходит в «Не подходят».
  await page.click('.payments-picker-btn');
  await expect(page.locator('#picker-amount')).toBeVisible();
  await page.click('[data-modal-action="picker-op"][data-op="transfer"]');
  await page.fill('#picker-amount', '80000');
  await expect(page.locator('.picker-card')).toHaveCount(2);
  const wbPickerCard = page.locator('.picker-card', { hasText: 'WB Кэш' });
  const oldSberPickerCard = page.locator('.picker-card', { hasText: 'Сбер Фикс (старый)' });
  await expect(wbPickerCard).toContainText('Дедлайн: ' + expectedDue);
  await expect(oldSberPickerCard).toContainText('Дедлайн: ' + expectedDue);
  await expect(page.locator('.picker-ineligible')).toContainText('Не подходят (1)');
  await expect(page.locator('.picker-ineligible')).toContainText('Сбер Фикс (новый)');
  await expect(page.locator('.picker-ineligible')).toContainText(
    'Лимит вывода в грейс превышен',
  );
  await expect(page.locator('.picker-card', { hasText: 'Сбер Фикс (новый)' })).toHaveCount(0);

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Smart Card Picker: выбор карты, лимит, «Не подходят» и префилл траты (375×812)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });
  const pickerBtn = page.locator('.payments-picker-btn');
  await expect(pickerBtn).toBeVisible();
  await expect(pickerBtn).toContainText('Какой картой платить');
  const overflowBefore = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflowBefore).toBeLessThanOrEqual(1);

  // Карта с длинным грейсом и включаемым лимитом вывода 50 000 ₽ (у Альфы по умолчанию 0).
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="alfa100"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('0');
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="50000"]');
  await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue('50000');
  await page.fill('#card-form input[name="name"]', 'Альфа 100 дней');
  await page.fill('#card-form input[name="debt"]', '0');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // Карта с маленьким лимитом — попадёт в «Не подходят».
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Ограниченная');
  await page.fill('#card-form input[name="credit_limit"]', '3000');
  await page.fill('#card-form input[name="debt"]', '0');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // Открываем пикер.
  await page.click('.payments-picker-btn');
  await expect(page.locator('#picker-amount')).toBeVisible();
  await expect(page.locator('.picker-segmented')).toBeVisible();

  // Пустая сумма — рейтинг по остатку беспроцентного периода (обе карты).
  await expect(page.locator('.picker-card')).toHaveCount(2);

  // Сумма 5000: «Ограниченная» уходит в «Не подходят (1)».
  await page.fill('#picker-amount', '5000');
  await expect(page.locator('.picker-card')).toHaveCount(1);
  await expect(page.locator('.picker-card').first()).toContainText('Альфа 100 дней');
  await expect(page.locator('.picker-card-badge')).toContainText('Топ-1');
  await expect(page.locator('.picker-ineligible')).toContainText('Не подходят (1)');
  await expect(page.locator('.picker-ineligible')).toContainText('Ограниченная');
  await expect(page.locator('.picker-ineligible')).toContainText('лимита');

  // Чип +5 000 добавляет к сумме.
  await page.click('[data-modal-action="picker-chip"][data-amount="5000"]');
  await expect(page.locator('#picker-amount')).toHaveValue('10000');

  // «Наличные»: у Альфы вывод 50 000 ₽, 10 000 ₽ проходят.
  await page.click('[data-modal-action="picker-op"][data-op="atm"]');
  await expect(page.locator('.picker-card').first()).toContainText('Альфа 100 дней');

  // Выбираем карту → форма траты с префиллом суммы и типа операции.
  await page.click('[data-modal-action="select-picker-card"]');
  await expect(page.locator('#spend-form')).toBeVisible();
  await expect(page.locator('#spend-form input[name="amount"]')).toHaveValue('10000');
  await expect(page.locator('#spend-form select[name="operation_type"]')).toHaveValue('atm');

  const overflowAfter = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflowAfter).toBeLessThanOrEqual(1);
});


test('Бэкап: «Сохранить в Файлы» — JSON и .enc через navigator.share', async ({
  page,
}) => {
  await page.addInitScript(function () {
    window.__shareCalls = [];
    window.__downloads = [];
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: function (data) {
        return Boolean(data && Array.isArray(data.files) && data.files.length > 0);
      },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async function (data) {
        const files = (data.files || []).map(function (f) {
          return { name: f.name, type: f.type, size: f.size };
        });
        const texts = await Promise.all(
          (data.files || []).map(function (f) {
            return f.text();
          }),
        );
        window.__shareCalls.push({ title: data.title, files: files, texts: texts });
      },
    });
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute && this.hasAttribute('download')) {
        window.__downloads.push(this.download);
        return;
      }
      return origClick.apply(this, arguments);
    };
  });

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await openSecondary(page, 'backup');

  // JSON-бэкап.
  await page.click('[data-action="download-backup"]');
  const shareJsonBtn = page.locator('[data-modal-action="share-backup-json"]');
  await expect(shareJsonBtn).toBeVisible();
  await expect(shareJsonBtn).toContainText('Сохранить в Файлы');
  await shareJsonBtn.click();
  await page.waitForFunction(function () {
    return window.__shareCalls.length === 1;
  });
  const jsonShare = await page.evaluate(function () {
    return window.__shareCalls[0];
  });
  expect(jsonShare.title).toBe('Круглик Backup');
  expect(jsonShare.files).toHaveLength(1);
  expect(jsonShare.files[0].name).toMatch(/^kruglik-backup-.*\.json$/);
  expect(jsonShare.files[0].type).toBe('application/json');
  const jsonBackup = JSON.parse(jsonShare.texts[0]);
  expect(Array.isArray(jsonBackup.cards)).toBe(true);
  await expect(page.locator('#toast')).toContainText('Бэкап передан в «Файлы»');

  // Зашифрованный сейф .enc.
  await page.click('[data-action="download-backup"]');
  const shareEncBtn = page.locator('[data-modal-action="share-backup-encrypted"]');
  await expect(shareEncBtn).toBeVisible();
  await expect(shareEncBtn).toContainText('Сохранить в Файлы (.enc)');
  await shareEncBtn.click();
  await page.waitForFunction(function () {
    return window.__shareCalls.length === 2;
  });
  const encShare = await page.evaluate(function () {
    return window.__shareCalls[1];
  });
  expect(encShare.title).toBe('Круглик Backup');
  expect(encShare.files).toHaveLength(1);
  expect(encShare.files[0].name).toMatch(/^kruglik-vault-.*\.enc$/);
  expect(encShare.texts[0]).toContain('cardminder-vault-v1');

  // При успешном share обычное скачивание <a download> не вызывалось.
  const downloads = await page.evaluate(function () {
    return window.__downloads;
  });
  expect(downloads).toEqual([]);
});

test('Бэкап: AbortError без ошибки, ошибка share и отсутствие API → fallback <a download>', async ({
  page,
}) => {
  await page.addInitScript(function () {
    window.__shareBehavior = 'ok';
    window.__shareEnabled = true;
    window.__shareCalls = 0;
    window.__downloads = [];
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: function (data) {
        return Boolean(
          window.__shareEnabled && data && Array.isArray(data.files) && data.files.length > 0,
        );
      },
    });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: function () {
        window.__shareCalls++;
        if (window.__shareBehavior === 'abort') {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          return Promise.reject(err);
        }
        if (window.__shareBehavior === 'error') {
          return Promise.reject(new Error('Share failed'));
        }
        return Promise.resolve();
      },
    });
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute && this.hasAttribute('download')) {
        window.__downloads.push(this.download);
        return;
      }
      return origClick.apply(this, arguments);
    };
  });

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await openSecondary(page, 'backup');

  async function clickShareJson() {
    await page.click('[data-action="download-backup"]');
    await page.click('[data-modal-action="share-backup-json"]');
  }

  // AbortError: пользователь отменил меню — ни ошибки, ни скачивания.
  await page.evaluate(function () {
    window.__shareBehavior = 'abort';
  });
  await clickShareJson();
  await page.waitForFunction(function () {
    return window.__shareCalls === 1;
  });
  await expect(page.locator('#toast')).not.toContainText('⚠');
  expect(
    await page.evaluate(function () {
      return window.__downloads.length;
    }),
  ).toBe(0);

  // Другая ошибка share → fallback на <a download>.
  await page.evaluate(function () {
    window.__shareBehavior = 'error';
  });
  await clickShareJson();
  await page.waitForFunction(function () {
    return window.__downloads.length === 1;
  });
  const firstDownload = await page.evaluate(function () {
    return window.__downloads[0];
  });
  expect(firstDownload).toMatch(/^kruglik-backup-.*\.json$/);

  // API отсутствует (navigator.share/canShare undefined) → fallback на <a download>.
  await page.evaluate(function () {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
  });
  await clickShareJson();
  await page.waitForFunction(function () {
    return window.__downloads.length === 2;
  });
  const secondDownload = await page.evaluate(function () {
    return window.__downloads[1];
  });
  expect(secondDownload).toMatch(/^kruglik-backup-.*\.json$/);
});

test('Финансовый трекер: 4 вкладки, счета, операции, связка с картой, аналитика и откат', async ({
  page,
}) => {
  page.on('dialog', function (dialog) {
    dialog.accept();
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Ровно 4 вкладки нижнего Tab Bar.
  await expect(page.locator('#tabbar .tab-btn')).toHaveCount(4);
  await expect(page.locator('[data-tab="cards"]')).toContainText('Карты');
  await expect(page.locator('[data-tab="operations"]')).toContainText('Операции');
  await expect(page.locator('[data-tab="accounts"]')).toContainText('Счета');
  await expect(page.locator('[data-tab="analytics"]')).toContainText('Аналитика');

  // Счета: дебетовый и основной накопительный.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toContainText('10 000 ₽');

  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Копилка');
  await page.selectOption('#account-type', 'savings');
  await expect(page.locator('#account-primary-row')).toBeVisible();
  await page.fill('#account-balance', '50000');
  await page.check('#account-primary');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Копилка' })).toContainText('основной НС');

  // Доход и расход со счёта.
  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '5000');
  await page.selectOption('#tx-type', 'income');
  await page.fill('#tx-merchant', 'Работодатель');
  await page.fill('#tx-note', 'Зарплата');
  await page.selectOption('#tx-category', 'Зарплата');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  await expect(page.locator('.tx-item', { hasText: 'Работодатель' })).toContainText('+5 000 ₽');

  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '1500');
  await page.selectOption('#tx-category', 'Продукты');
  await page.fill('#tx-merchant', 'Пятёрочка');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Пятёрочка' })).toContainText('−1 500 ₽');

  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(13500);
  expect(state.primary_savings_account_id).toBe(2);
  expect(state.savings.balance).toBe(50000);
  expect(Array.isArray(state.transactions)).toBe(true);
  expect(state.transactions.length).toBe(2);

  // Карта и расход с неё: долг растёт автоматически.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка');
  await page.fill('#card-form input[name="debt"]', '0');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '2000');
  await page.selectOption('#tx-category', 'Кафе и рестораны');
  await page.fill('#tx-merchant', 'Кафе');
  await page.selectOption('#tx-source', 'card:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Кафе' })).toContainText('−2 000 ₽');

  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.cards.find((c) => c.name === 'Кредитка').debt).toBe(2000);
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(13500);

  // Удаление расхода с карты откатывает долг.
  const cafeItem = page.locator('.tx-item', { hasText: 'Кафе' });
  await cafeItem.click();
  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Кафе' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка');
    return Boolean(card && Number(card.debt) === 0);
  });

  // Аналитика: категории доходов и расходов + раздел подписок.
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('body')).toContainText('Продукты');
  await expect(page.locator('body')).toContainText('Зарплата');
  await expect(page.locator('body')).toContainText('Расходы по категориям');
  await expect(page.locator('#subscriptions-section')).toBeVisible();
  await expect(page.locator('.month-input')).toHaveValue(/^\d{4}-\d{2}$/);

  // Старые разделы доступны из меню в шапке.
  await page.click('#menu-btn');
  await expect(page.locator('[data-modal-action="open-secondary"][data-tab="backup"]')).toContainText(
    'Настройки',
  );
  await page.click('[data-modal-action="open-secondary"][data-tab="debt"]');
  await expect(page.locator('#carousel-profit-card')).toBeAttached();

  // Нет горизонтального переполнения на мобильном экране.
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Операции: три кнопки быстрого действия, предвыбор типа, автофокус и адаптив', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Счета и кредитная карта, чтобы у всех типов операций были доступные источники.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toBeVisible();

  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Копилка');
  await page.selectOption('#account-type', 'savings');
  await page.fill('#account-balance', '50000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Копилка' })).toBeVisible();

  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  await page.click('[data-tab="operations"]');
  const expenseBtn = page.locator('#view .quick-action-expense');
  const incomeBtn = page.locator('#view .quick-action-income');
  const transferBtn = page.locator('#view .quick-action-transfer');
  await expect(page.locator('#view .quick-actions .quick-action-btn')).toHaveCount(3);
  await expect(expenseBtn).toHaveText('− Расход');
  await expect(incomeBtn).toHaveText('+ Доход');
  await expect(transferBtn).toHaveText('Перевод');
  await expect(page.locator('#view')).not.toContainText('+ Операция');

  // Разные цветовые акценты у трёх кнопок.
  const accents = await page.evaluate(function () {
    return ['.quick-action-expense', '.quick-action-income', '.quick-action-transfer'].map(
      function (sel) {
        const el = document.querySelector('#view ' + sel);
        const cs = el ? getComputedStyle(el) : null;
        return cs ? { bg: cs.backgroundColor, color: cs.color } : null;
      },
    );
  });
  expect(accents.every(Boolean)).toBe(true);
  expect(new Set(accents.map((a) => a.bg)).size).toBe(3);

  // Мобильный 390×844: ряд из трёх равных кнопок под строкой выбора месяца, без overflow.
  const mobileLayout = await page.evaluate(function () {
    const topbar = document.querySelector('#view .money-topbar');
    const nav = topbar.querySelector('.month-nav');
    const qa = topbar.querySelector('.quick-actions');
    const qaRect = qa.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    const topbarRect = topbar.getBoundingClientRect();
    const cs = getComputedStyle(qa);
    const buttons = Array.from(qa.querySelectorAll('.quick-action-btn')).map(function (btn) {
      const r = btn.getBoundingClientRect();
      return {
        top: r.top,
        width: r.width,
        clientWidth: btn.clientWidth,
        scrollWidth: btn.scrollWidth,
      };
    });
    return {
      display: cs.display,
      columns: cs.gridTemplateColumns.split(' ').filter(Boolean).length,
      qaTop: qaRect.top,
      qaWidth: qaRect.width,
      topbarWidth: topbarRect.width,
      navBottom: navRect.bottom,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      buttons: buttons,
    };
  });
  expect(mobileLayout.display).toBe('grid');
  expect(mobileLayout.columns).toBe(3);
  expect(mobileLayout.qaTop).toBeGreaterThanOrEqual(mobileLayout.navBottom - 1);
  expect(Math.abs(mobileLayout.qaWidth - mobileLayout.topbarWidth)).toBeLessThanOrEqual(2);
  expect(mobileLayout.overflow).toBeLessThanOrEqual(1);
  expect(mobileLayout.buttons).toHaveLength(3);
  const rowTop = mobileLayout.buttons[0].top;
  for (const btn of mobileLayout.buttons) {
    expect(Math.abs(btn.top - rowTop)).toBeLessThanOrEqual(1);
    expect(btn.scrollWidth).toBeLessThanOrEqual(btn.clientWidth + 1);
  }
  expect(Math.abs(mobileLayout.buttons[0].width - mobileLayout.buttons[1].width)).toBeLessThanOrEqual(2);
  expect(Math.abs(mobileLayout.buttons[1].width - mobileLayout.buttons[2].width)).toBeLessThanOrEqual(2);

  // «− Расход»: expense, категории расходов, фокус в сумме, переключатель типа остаётся.
  await expenseBtn.click();
  await expect(page.locator('#transaction-form')).toBeVisible();
  await expect(page.locator('#tx-type')).toHaveValue('expense');
  await expect(page.locator('#tx-category-field')).toBeVisible();
  await expect(page.locator('#tx-category')).toHaveValue('Продукты');
  await expect(page.locator('#tx-amount')).toBeFocused();
  await page.selectOption('#tx-type', 'income');
  await expect(page.locator('#tx-category')).toHaveValue('Зарплата');
  await expect(page.locator('#tx-source-label')).toContainText('зачисления');
  await page.click('#modal-root .modal-close');
  await expect(page.locator('#transaction-form')).toHaveCount(0);

  // «+ Доход»: income, счёт зачисления и доходные категории, фокус в сумме.
  await incomeBtn.click();
  await expect(page.locator('#transaction-form')).toBeVisible();
  await expect(page.locator('#tx-type')).toHaveValue('income');
  await expect(page.locator('#tx-category-field')).toBeVisible();
  await expect(page.locator('#tx-category')).toHaveValue('Зарплата');
  await expect(page.locator('#tx-source-label')).toContainText('Счёт / Карта зачисления');
  expect(await page.locator('#tx-source').inputValue()).toMatch(/^account:/);
  await expect(page.locator('#tx-amount')).toBeFocused();
  await page.click('#modal-root .modal-close');
  await expect(page.locator('#transaction-form')).toHaveCount(0);

  // «⇄ Перевод»: transfer, поля «Откуда/Куда», категория скрыта, фокус в сумме.
  await transferBtn.click();
  await expect(page.locator('#transaction-form')).toBeVisible();
  await expect(page.locator('#tx-type')).toHaveValue('transfer');
  await expect(page.locator('#tx-category-field')).toBeHidden();
  await expect(page.locator('#tx-to-field')).toBeVisible();
  await expect(page.locator('#tx-source-label')).toContainText('Откуда');
  const transferPair = await page.evaluate(function () {
    const from = document.querySelector('#tx-source').value;
    const to = document.querySelector('#tx-to').value;
    return { from: from, to: to };
  });
  expect(transferPair.from).toBeTruthy();
  expect(transferPair.to).toBeTruthy();
  expect(transferPair.from).not.toBe(transferPair.to);
  await expect(page.locator('#tx-amount')).toBeFocused();
  await page.click('#modal-root .modal-close');
  await expect(page.locator('#transaction-form')).toHaveCount(0);

  // На «Аналитике» тот же ряд из трёх кнопок и открытие нужного режима.
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('#view .quick-action-btn')).toHaveCount(3);
  await page.locator('#view .quick-action-transfer').click();
  await expect(page.locator('#tx-type')).toHaveValue('transfer');
  await expect(page.locator('#tx-to-field')).toBeVisible();
  await page.click('#modal-root .modal-close');

  // Десктоп 1024px: кнопки в одной строке с выбором месяца справа, без overflow.
  await page.click('[data-tab="operations"]');
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(page.locator('#view .quick-action-btn')).toHaveCount(3);
  const desktopLayout = await page.evaluate(function () {
    const topbar = document.querySelector('#view .money-topbar');
    const nav = topbar.querySelector('.month-nav');
    const qa = topbar.querySelector('.quick-actions');
    const topbarRect = topbar.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    const qaRect = qa.getBoundingClientRect();
    const buttons = Array.from(qa.querySelectorAll('.quick-action-btn')).map(function (btn) {
      const r = btn.getBoundingClientRect();
      return { top: r.top };
    });
    return {
      display: getComputedStyle(qa).display,
      navRight: navRect.right,
      qaLeft: qaRect.left,
      qaRight: qaRect.right,
      topbarRight: topbarRect.right,
      sameRow:
        qaRect.top < navRect.bottom &&
        qaRect.bottom > navRect.top &&
        qaRect.left > navRect.right,
      buttonsSameRow: buttons.every(function (b) {
        return Math.abs(b.top - buttons[0].top) <= 1;
      }),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(desktopLayout.display).toBe('flex');
  expect(desktopLayout.sameRow).toBe(true);
  expect(desktopLayout.buttonsSameRow).toBe(true);
  expect(Math.abs(desktopLayout.qaRight - desktopLayout.topbarRight)).toBeLessThanOrEqual(2);
  expect(desktopLayout.overflow).toBeLessThanOrEqual(1);
});

test('Операции: пополнение кредитки (income) и перевод со счёта на карту (transfer) с откатом', async ({
  page,
}) => {
  page.on('dialog', function (dialog) {
    dialog.accept();
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Счёт и кредитная карта с долгом 5000.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toContainText('10 000 ₽');

  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // 1. Пополнение кредитной карты через income (в списке есть и счёт, и карта).
  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '1500');
  await page.selectOption('#tx-type', 'income');
  await expect(page.locator('#tx-source option[value="card:1"]')).toHaveCount(1);
  await expect(page.locator('#tx-source option[value="account:1"]')).toHaveCount(1);
  await page.selectOption('#tx-source', 'card:1');
  await page.selectOption('#tx-category', 'Переводы');
  await page.fill('#tx-merchant', 'Пополнение');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const incomeItem = page.locator('.tx-item', { hasText: 'Пополнение' });
  await expect(incomeItem).toContainText('Погашение: Кредитка');
  await expect(incomeItem).toContainText('+1 500 ₽');

  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.cards.find((c) => c.name === 'Кредитка').debt).toBe(3500);
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(10000);

  // Удаление пополнения возвращает долг.
  await incomeItem.click();
  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Пополнение' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return Number(st.cards.find((c) => c.name === 'Кредитка').debt) === 5000;
  });

  // 2. Расход 300 для проверки аналитики.
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '300');
  await page.selectOption('#tx-category', 'Прочее');
  await page.fill('#tx-merchant', 'Расход');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Расход' })).toContainText('−300 ₽');

  // 3. Перевод со счёта на кредитную карту: Откуда — счёт, Куда — карта.
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '2000');
  await page.selectOption('#tx-type', 'transfer');
  await expect(page.locator('#tx-category-field')).toHaveClass(/hidden/);
  await expect(page.locator('#tx-source option[value="card:1"]')).toHaveCount(1);
  await expect(page.locator('#tx-source option[value="account:1"]')).toHaveCount(1);
  await page.selectOption('#tx-source', 'account:1');
  await expect(page.locator('#tx-to option[value="card:1"]')).toHaveCount(1);
  await page.selectOption('#tx-to', 'card:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const transferItem = page.locator('.tx-item', { hasText: 'Дебетовая → Кредитка' });
  await expect(transferItem).toContainText('Дебетовая → Кредитка');
  await expect(transferItem).toContainText('2 000 ₽');

  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(7700);
  expect(state.cards.find((c) => c.name === 'Кредитка').debt).toBe(3000);

  // Аналитика не считает transfer доходом/расходом: только расход 300.
  await page.click('[data-tab="analytics"]');
  await expect(page.locator('.money-stat.expense', { hasText: 'Расходы' })).toContainText(
    '300 ₽',
  );
  await expect(page.locator('.money-stat.income', { hasText: 'Доходы' })).toContainText('0 ₽');

  // 4. Удаление перевода откатывает и счёт, и долг карты.
  await page.click('[data-tab="operations"]');
  await transferItem.click();
  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Дебетовая → Кредитка' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const acc = st.accounts.find((a) => a.name === 'Дебетовая');
    const card = st.cards.find((c) => c.name === 'Кредитка');
    return Number(acc.balance) === 9700 && Number(card.debt) === 5000;
  });
});

test('Бухгалтерия: перевод с кредитки на НС, правка с чеком и синхронизация Карт с Операциями', async ({
  page,
}) => {
  page.on('dialog', function (dialog) {
    dialog.accept();
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Счета: дебетовый (id=1) и основной накопительный (id=2).
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toBeVisible();

  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Копилка');
  await page.selectOption('#account-type', 'savings');
  await page.fill('#account-balance', '50000');
  await page.check('#account-primary');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Копилка' })).toContainText('основной НС');

  // Кредитная карта с лимитом бесплатного вывода в грейс (шаблон Альфа 100 дней).
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="alfa100"]');
  await page.click('[data-modal-action="cash-limit-chip"][data-amount="50000"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка Альфа');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  // 1. Перевод с кредитной карты на накопительный счёт.
  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.selectOption('#tx-type', 'transfer');
  await expect(page.locator('#tx-source option[value="card:1"]')).toHaveCount(1);
  await expect(page.locator('#tx-source option[value="account:2"]')).toHaveCount(1);
  await page.selectOption('#tx-source', 'card:1');
  // Ту же самую карту нельзя выбрать получателем.
  await expect(page.locator('#tx-to option[value="card:1"]')).toHaveCount(0);
  await expect(page.locator('#tx-to option[value="account:2"]')).toHaveCount(1);
  await page.selectOption('#tx-to', 'account:2');
  await page.fill('#tx-amount', '3000');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const cardToAcc = page.locator('.tx-item', { hasText: 'Кредитка Альфа' }).filter({
    hasText: 'Копилка',
  });
  await expect(cardToAcc.locator('.tx-title')).toContainText(
    'Кредитка Альфа → Копилка',
  );
  await expect(cardToAcc).toContainText('3 000 ₽');

  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  let cardNow = state.cards.find((c) => c.name === 'Кредитка Альфа');
  expect(cardNow.debt).toBe(8000);
  expect(cardNow.cash_allowance_used).toBe(3000);
  expect(state.accounts.find((a) => a.name === 'Копилка').balance).toBe(53000);

  await cardToAcc.click();

  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Копилка' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return (
      Number(card.debt) === 5000 &&
      Number(card.cash_allowance_used) === 0 &&
      Number(acc.balance) === 50000
    );
  });

  // 2. Редактирование операции с QR-чеком: сумма, категория и счёт меняются, чек остаётся.
  await page.click('[data-action="add-transaction"]');
  await page.selectOption('#tx-category', 'Прочее');
  await page.fill('#receipt-qr-text', QR_STR);
  await page.click('[data-modal-action="receipt-parse-paste"]');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Чек распознан');
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await page.fill('#tx-merchant', 'Чек-правка');
  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const createdTx = await page.evaluate(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return st.transactions.find((t) => t.merchant === 'Чек-правка') || null;
  });
  expect(createdTx).toBeTruthy();
  expect(createdTx.receipt_json.qr_raw).toBe(QR_STR);
  expect(createdTx.receipt_json.fn).toBe(QR_FN);
  await setOperationsMonth(page, String(createdTx.date || '').slice(0, 7));

  const receiptItem = page.locator('.tx-item', { hasText: 'Чек-правка' });
  await expect(receiptItem).toContainText('−3 450 ₽');
  await receiptItem.click();
  await expect(page.locator('#transaction-form')).toBeVisible();
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await expect(page.locator('#tx-merchant')).toHaveValue('Чек-правка');
  await expect(page.locator('#tx-source')).toHaveValue('account:1');
  await expect(page.locator('#tx-date')).toHaveValue(createdTx.date);
  await expect(page.locator('#transaction-form button[type="submit"]')).toContainText(
    'Сохранить изменения',
  );
  await page.fill('#tx-amount', '4000');
  await page.selectOption('#tx-category', 'Кафе и рестораны');
  await page.selectOption('#tx-source', 'account:2');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  const editedItem = page.locator('.tx-item', { hasText: 'Чек-правка' });
  await expect(editedItem).toContainText('−4 000 ₽');
  await expect(editedItem.locator('[data-action="open-receipt"]')).toHaveCount(1);
  await editedItem.locator('[data-action="open-receipt"]').click();
  const receiptModal = page.locator('#modal-root .modal');
  await expect(receiptModal).toContainText(QR_FN);
  await receiptModal.locator('.modal-close').click();

  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  const editedTx = state.transactions.find((t) => t.id === createdTx.id);
  expect(editedTx.amount).toBe(4000);
  expect(editedTx.category).toBe('Кафе и рестораны');
  expect(editedTx.account_id).toBe(2);
  expect(editedTx.card_id).toBeNull();
  expect(editedTx.receipt_json.qr_raw).toBe(QR_STR);
  expect(editedTx.receipt_json.fn).toBe(QR_FN);
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(10000);
  expect(state.accounts.find((a) => a.name === 'Копилка').balance).toBe(46000);

  // Удаление правленой операции возвращает баланс счёта.
  await editedItem.click();
  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Чек-правка' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return Number(st.accounts.find((a) => a.name === 'Копилка').balance) === 50000;
  });

  // 3a. Быстрая трата из «Карт» автоматически появляется в «Операциях» без дублей.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="add-spend"]');
  await expect(page.locator('#spend-form')).toBeVisible();
  await expect(page.locator('#spend-category')).toHaveValue('Прочее');
  await page.selectOption('#spend-category', 'Продукты');
  await page.fill('#spend-form input[name="amount"]', '777');
  await page.click('#spend-form button[type="submit"]');
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    return Boolean(card && Number(card.debt) === 5777);
  });
  await page.click('[data-tab="operations"]');
  await setOperationsMonth(page, mskMonthNow());
  const spendItem = page.locator('.tx-item', { hasText: 'Продукты' });
  await expect(spendItem).toHaveCount(1);
  await expect(spendItem).toContainText('−777 ₽');
  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.transactions.filter((t) => t.type === 'expense' && t.amount === 777).length).toBe(
    1,
  );
  expect(state.cards.find((c) => c.name === 'Кредитка Альфа').debt).toBe(5777);
  await spendItem.click();
  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Продукты' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    return (
      Number(card.debt) === 5000 &&
      st.transactions.filter((t) => t.amount === 777).length === 0
    );
  });

  // 3b. Погашение из «Карт»: по умолчанию списание с основного НС → transfer в ленте.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="pay"]');
  await expect(page.locator('#pay-form')).toBeVisible();
  await expect(page.locator('#pay-account')).toHaveValue('2');
  await page.check('#pay-form input[name="mode"][value="partial"]');
  await page.fill('#pay-form input[name="amount"]', '2000');
  await page.click('#pay-form button[type="submit"]');
  await expect(page.locator('#pay-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return Number(card.debt) === 3000 && Number(acc.balance) === 48000;
  });
  await page.click('[data-tab="operations"]');
  const payTransferItem = page.locator('.tx-item', { hasText: 'Копилка → Кредитка Альфа' });
  await expect(payTransferItem).toHaveCount(1);
  await expect(payTransferItem).toContainText('2 000 ₽');
  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(
    state.transactions.filter((t) => t.type === 'transfer' && t.amount === 2000).length,
  ).toBe(1);
  expect(state.transactions.find((t) => t.type === 'transfer' && t.amount === 2000).account_id).toBe(2);

  await payTransferItem.click();

  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Копилка → Кредитка Альфа' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return Number(card.debt) === 5000 && Number(acc.balance) === 50000;
  });

  // 3c. Погашение «извне» создаёт income (пополнение карты) без списания счёта.
  await page.click('[data-tab="cards"]');
  await page.click('[data-action="pay"]');
  await expect(page.locator('#pay-account')).toHaveValue('2');
  await page.selectOption('#pay-account', '');
  await page.check('#pay-form input[name="mode"][value="partial"]');
  await page.fill('#pay-form input[name="amount"]', '500');
  await page.click('#pay-form button[type="submit"]');
  await expect(page.locator('#pay-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const card = st.cards.find((c) => c.name === 'Кредитка Альфа');
    const acc = st.accounts.find((a) => a.name === 'Копилка');
    return Number(card.debt) === 4500 && Number(acc.balance) === 50000;
  });
  await page.click('[data-tab="operations"]');
  const externalPayItem = page.locator('.tx-item', { hasText: 'Погашение: Кредитка Альфа' });
  await expect(externalPayItem).toHaveCount(1);
  await expect(externalPayItem).toContainText('+500 ₽');
  state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.transactions.filter((t) => t.type === 'income' && t.amount === 500).length).toBe(1);
  expect(state.transactions.find((t) => t.type === 'income' && t.amount === 500).account_id).toBeNull();

  await externalPayItem.click();

  await page.locator('#transaction-form [data-modal-action="delete-transaction"]').click();
  await expect(page.locator('.tx-item', { hasText: 'Погашение: Кредитка Альфа' })).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    return Number(st.cards.find((c) => c.name === 'Кредитка Альфа').debt) === 5000;
  });

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Чек: вставка QR в форму операции, проверка товаров по токену и карточка чека', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  // Мок ответа API проверки чеков на уровне локального бэкенда.
  await page.evaluate(function () {
    const backend = window.CardMinderBackend;
    const orig = backend.invoke.bind(backend);
    window.__receiptFetches = [];
    backend.invoke = async function (name, input) {
      if (name === 'fetchReceiptDetails') {
        window.__receiptFetches.push(input);
        return {
          ok: true,
          merchant: 'ООО Ромашка',
          items: [
            { name: 'Молоко 3,2%', price: 100, quantity: 2, sum: 200 },
            { name: 'Хлеб', price: 50, quantity: 1, sum: 50 },
          ],
          total: 3450,
          category_suggestion: 'Продукты',
        };
      }
      return orig(name, input);
    };
  });

  // Счёт для списания.
  await page.click('[data-tab="accounts"]');
  await page.click('[data-action="add-account"]');
  await page.fill('#account-name', 'Дебетовая');
  await page.fill('#account-balance', '10000');
  await page.click('#account-form button[type="submit"]');
  await expect(page.locator('.account-card', { hasText: 'Дебетовая' })).toBeVisible();

  // Токен проверки чеков в настройках.
  await openSecondary(page, 'backup');
  await expect(page.locator('body')).toContainText('Проверка чеков');
  await page.fill('#receipt-api-token', 'test-receipt-token');
  await page.click('[data-action="save-receipt-token"]');
  await expect(page.locator('body')).toContainText('токен задан');
  const maskedState = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(maskedState.settings.receipt_api_token).toBeUndefined();
  expect(maskedState.settings.receipt_api_token_set).toBe(true);
  await page.click('[data-tab="operations"]');

  // Вставка QR-строки в модалку + Операция.
  await page.click('[data-action="add-transaction"]');
  await page.selectOption('#tx-category', 'Прочее');
  const qr = QR_STR;
  // Копия строки QR из буфера (например, со встроенного сканера iPhone)
  // распознаётся одной кнопкой и подставляет сумму/дату.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(function (text) {
    return navigator.clipboard.writeText(text);
  }, qr);
  await page.click('[data-modal-action="receipt-paste-clipboard"]');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Чек распознан');
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await expect(page.locator('#tx-date')).toHaveValue('2026-12-25');
  await page.click('[data-modal-action="receipt-clear"]');
  await page.evaluate(function () {
    window.__receiptFetches = [];
  });
  await page.selectOption('#tx-category', 'Прочее');

  // Ручная вставка строки QR в поле и кнопка «Распознать».
  await page.fill('#receipt-qr-text', qr);
  await page.click('[data-modal-action="receipt-parse-paste"]');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Чек распознан');
  await expect(page.locator('#receipt-pending-preview')).toContainText('ФН ' + QR_FN);
  await expect(page.locator('#tx-amount')).toHaveValue('3450');
  await expect(page.locator('#tx-date')).toHaveValue('2026-12-25');

  // Опциональная проверка по токену подтянула магазин, позиции и категорию.
  await expect(page.locator('#tx-merchant')).toHaveValue('ООО Ромашка');
  await expect(page.locator('#tx-category')).toHaveValue('Продукты');
  await expect(page.locator('#receipt-pending-preview')).toContainText('Товаров в чеке: 2');
  const fetches = await page.evaluate(function () {
    return window.__receiptFetches;
  });
  expect(fetches.length).toBe(1);
  expect(fetches[0].qr_raw).toBe(qr);
  expect(fetches[0].token).toBeUndefined();

  await page.selectOption('#tx-source', 'account:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('#transaction-form')).toHaveCount(0);
  await setOperationsMonth(page, '2026-12');

  // В ленте есть иконка чека 🧾, по клику — реквизиты и позиции.
  const txItem = page.locator('.tx-item', { hasText: 'ООО Ромашка' });
  await expect(txItem).toContainText('−3 450 ₽');
  await txItem.locator('[data-action="open-receipt"]').click();
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toContainText('ООО Ромашка');
  await expect(modal).toContainText(QR_FN);
  await expect(modal).toContainText('123456');
  await expect(modal).toContainText(QR_FP);
  await expect(modal).toContainText('Молоко 3,2%');
  await expect(modal).toContainText('Хлеб');
  const uploadBtn = modal.locator('[data-modal-action="receipt-upload-photo"]');
  await expect(uploadBtn).toContainText('Прикрепить фото чека (Яндекс Диск)');
  await expect(uploadBtn).toBeDisabled();

  // Баланс счёта уменьшился на сумму чека.
  const state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  expect(state.accounts.find((a) => a.name === 'Дебетовая').balance).toBe(6550);
  expect(state.transactions.find((t) => t.merchant === 'ООО Ромашка').receipt_json.fn).toBe(
    QR_FN,
  );
});

test('Telegram Mini App: валидный initData → облачный режим без локального сейфа', async ({
  page,
  context,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });

  // Внешний telegram-web-app.js блокируем: Telegram-контекст инжектим сами,
  // как это делает Telegram на iOS (TelegramWebviewProxy + initData).
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  const state = {
    today: '2026-12-25',
    owners: [
      { key: 'me', label: 'Я' },
      { key: 'wife', label: 'Жена' },
      { key: 'father', label: 'Отец' },
    ],
    cards: [
      {
        id: 1,
        name: 'Карта для карусели',
        owner: 'me',
        owner_label: 'Я',
        type: 'floating_grace',
        type_label: 'Плавающий грейс',
        grace_days: 100,
        debt: 100000,
        amount_due: 100000,
        active: true,
        due_date: '2027-01-24',
        due_date_effective: '2027-01-24',
        days_left: 30,
        status_text: 'Через 30 дн.',
        urgency: 'green',
        credit_limit: 0,
        cash_allowance_limit: 0,
        cash_allowance_remaining: 0,
        is_frozen: false,
        pick_due_date: '2027-01-24',
        pick_free_days: 30,
        grace_penalty: 0,
      },
    ],
    subscriptions: [],
    subscription_summary: {
      total: 0,
      active_count: 0,
      trial_count: 0,
      paused_count: 0,
      long_term_count: 0,
      monthly_load: 0,
      long_term_total: 0,
    },
    settings: {
      rate: 16.5,
      savings_override: null,
      notification_hour_msk: 10,
      report_enabled: true,
    },
    history: [],
    savings_history: [],
    notification_timeline: [],
    notification_timelines: { d30: [], d90: [], d180: [] },
    payment_calendar: [],
    cash_gap_forecast: [],
    notification_log: [],
    totals: {
      total: 100000,
      by_owner: { me: 100000, wife: 0, father: 0 },
      active_counts: { me: 1, wife: 0, father: 0 },
    },
    savings: {
      rate: 16.5,
      savings_override: null,
      amount: 100000,
      balance: 100000,
      days_in_month: 31,
      day_of_month: 25,
      daily: 45.21,
      monthly: 1401.37,
      accumulated: 1130.14,
    },
    carousel_profit: {
      total_grace_debt: 100000,
      working_amount: 100000,
      monthly_profit: 1375,
      until_due_profit: 2712.33,
      rate: 16.5,
    },
    card_types: {},
    mini_app_url: 'https://example.com/',
    owner_id: 1,
  };

  await page.addInitScript(function (payload) {
    window.__serverlessCalls = [];
    window.__casRetried = false;
    try {
      localStorage.setItem(
        'cardminder_state_cache',
        JSON.stringify({ at: 1, data: { cards: [{ name: 'LEGACY_SECRET', debt: 999 }] } }),
      );
    } catch (e) {}
    window.Telegram = {
      WebApp: {
        initData:
          'user=' +
          encodeURIComponent(JSON.stringify({ id: 1, first_name: 'Owner' })) +
          '&auth_date=1&hash=' +
          'a'.repeat(64),
        initDataUnsafe: { user: { id: 1, first_name: 'Owner' }, auth_date: 1 },
        platform: 'ios',
        colorScheme: 'dark',
        themeParams: {},
        safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        ready: function () {},
        expand: function () {},
        disableVerticalSwipes: function () {},
        BackButton: {
          onClick: function () {},
          show: function () {},
          hide: function () {},
        },
        HapticFeedback: {
          notificationOccurred: function () {},
          selectionChanged: function () {},
          impactOccurred: function () {},
        },
        onEvent: function () {},
        setHeaderColor: function () {},
        setBackgroundColor: function () {},
        Serverless: {
          call: function (name, input, cb) {
            window.__serverlessCalls.push(name);
            if (name === 'getState') {
              if (!window.__casRetried) {
                window.__casRetried = true;
                cb({
                  message: 'Конфликт одновременных запросов',
                  type: 'ENDPOINT_ERROR',
                  parameters: { code: 'CAS_CONFLICT', status: 409, http_status: 409 },
                });
                return;
              }
              cb(null, payload);
              return;
            }
            if (name === 'saveSettings') {
              window.__savedSettings = input;
              const rate = Number(String(input && input.rate != null ? input.rate : '').replace(',', '.'));
              if (Number.isFinite(rate)) {
                payload.settings.rate = rate;
                payload.savings.rate = rate;
                payload.savings.monthly =
                  Math.round(payload.savings.amount * (rate / 100) * (payload.savings.days_in_month / 365) * 100) / 100;
                payload.carousel_profit.rate = rate;
                payload.carousel_profit.monthly_profit = Math.round(
                  payload.carousel_profit.working_amount * (rate / 100) / 12,
                );
              }
              cb(null, { settings: payload.settings, savings_history_entry: null });
              return;
            }
            cb({ message: 'not implemented' });
          },
        },
      },
    };
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  }, state);

  await page.goto('/#tgWebAppData=user%3D%7B%22id%22%3A1%7D', { waitUntil: 'load' });

  // Облачный режим: нет экрана создания локального сейфа, приложение отрисовано.
  await expect(page.locator('#vault-pass')).toHaveCount(0);
  await expect(page.locator('.tabbar')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-action="open-payment-picker"]')).toBeVisible();

  // Состояние запрошено из облака через tg.Serverless.call.
  // Первый getState получил 409 CAS_CONFLICT — фронтенд повторил запрос.
  const calls = await page.evaluate(function () {
    return window.__serverlessCalls;
  });
  expect(calls).toContain('getState');
  expect(calls.filter(function (n) { return n === 'getState'; }).length).toBeGreaterThanOrEqual(2);
  // M-4: в Telegram Mini App нет открытого дампа состояния в localStorage.
  const cloudStorage = await page.evaluate(function () {
    const all = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      all[k] = localStorage.getItem(k);
    }
    return all;
  });
  expect(cloudStorage.cardminder_state_cache).toBeUndefined();
  expect(cloudStorage.cardminder_state_cache_local_v2).toBeUndefined();
  expect(JSON.stringify(cloudStorage)).not.toContain('LEGACY_SECRET');
  expect(JSON.stringify(cloudStorage)).not.toContain('Карта для карусели');
  expect(JSON.stringify(cloudStorage)).not.toContain('100000');

  // Плашка «Профит от карусели» работает и в Telegram Mini App (облачный getState).
  await openSecondary(page, 'debt');
  const tgProfit = page.locator('#carousel-profit-card');
  await expect(tgProfit).toBeVisible({ timeout: 10000 });
  await expect(tgProfit).toContainText('Профит от карусели');
  await expect(tgProfit).toContainText('≈1 375 ₽/мес');
  await expect(tgProfit).toContainText('В грейсе: 100 000 ₽');
  await expect(page.locator('#savings-rate')).toHaveCount(0);

  // Сохранение ставки из модалки в серверном (Telegram Mini App) режиме.
  await tgProfit.click();
  const tgModal = page.locator('#modal-root .modal');
  await expect(tgModal).toBeVisible({ timeout: 10000 });
  await page.locator('#savings-modal-rate').fill('18,5');
  await page.click('[data-modal-action="save-savings-rate-modal"]');
  await expect(tgModal).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('Ставка НС сохранена');
  await expect(tgProfit).toContainText('ставка НС 18,5%');
  await expect(tgProfit).toContainText('≈1 542 ₽/мес');
  const tgServerSave = await page.evaluate(function () {
    return {
      calls: window.__serverlessCalls,
      saved: window.__savedSettings,
    };
  });
  expect(tgServerSave.calls).toContain('saveSettings');
  expect(tgServerSave.saved && tgServerSave.saved.rate).toBe(18.5);

  // В «Настройках» отображается сохранённая из модалки ставка.
  await openSecondary(page, 'backup');
  await expect(page.locator('#savings-settings-card')).toBeVisible();
  await expect(page.locator('#savings-rate')).toHaveValue('18.5');
  await openSecondary(page, 'debt');

  // Кнопка «Проверить облачный доступ владельца» в настройках: у владельца
  // облако остаётся доступным, красной ошибки нет.
  await openSecondary(page, 'backup');
  await expect(page.locator('#owner-cloud-access-card')).toBeVisible();
  await page.click('#owner-cloud-access-card [data-action="check-owner-cloud-access"]');
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect(page.locator('#owner-cloud-access-card')).toBeVisible();
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return window.__serverlessCalls.filter(function (n) {
          return n === 'getState';
        }).length;
      });
    })
    .toBeGreaterThanOrEqual(2);

  // Без необработанных исключений.
  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Яндекс OAuth: #access_token в обычном браузере → окно копирования токена', async ({
  page,
  context,
}) => {
  const pageErrors = [];
  const consoleMessages = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  page.on('console', function (msg) {
    consoleMessages.push(msg.text());
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#access_token=yandex-e2e-token-123&expires_in=3600', {
    waitUntil: 'load',
  });
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toBeVisible({ timeout: 20000 });
  await expect(modal).toContainText('Ваш OAuth-токен Яндекс Диска');
  await expect(modal).toContainText('Скопируйте его и вставьте в Telegram Mini App');
  const tokenArea = page.locator('#yandex-manual-token');
  await expect(tokenArea).toHaveValue('yandex-e2e-token-123');
  const copyBtn = modal.locator('[data-modal-action="copy-yandex-manual-token"]');
  await expect(copyBtn).toContainText('Скопировать токен');
  await expect(modal.locator('[data-modal-action="apply-yandex-manual-token"]')).toBeVisible();
  // Защитные meta-теги и отсутствие токена в хранилищах/логах.
  const metaReferrer = await page.evaluate(function () {
    const meta = document.querySelector('meta[name="referrer"]');
    return meta ? meta.getAttribute('content') : '';
  });
  expect(metaReferrer).toBe('no-referrer');
  const storageWhileOpen = await page.evaluate(function () {
    const ls = [];
    const ss = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      ls.push(k + '=' + localStorage.getItem(k));
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      ss.push(k + '=' + sessionStorage.getItem(k));
    }
    return ls.join('\n') + '\n' + ss.join('\n');
  });
  expect(storageWhileOpen).not.toContain('yandex-e2e-token-123');
  // access_token сразу извлечён и удалён из адресной строки/истории.
  const hashWhileOpen = await page.evaluate(function () {
    return window.location.hash;
  });
  expect(hashWhileOpen).not.toContain('access_token');
  expect(hashWhileOpen).toBe('');

  await copyBtn.click();
  const clipboardText = await page.evaluate(function () {
    return navigator.clipboard.readText();
  });
  expect(clipboardText).toBe('yandex-e2e-token-123');
  await expect(copyBtn).toContainText('Токен скопирован');

  // Закрытие окна убирает токен из DOM; hash уже очищен при загрузке.
  await modal.locator('.modal-close[data-modal-action="close"]').click();
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  await expect(page.locator('#yandex-manual-token')).toHaveCount(0);
  const hashAfterClose = await page.evaluate(function () {
    return window.location.hash;
  });
  expect(hashAfterClose).not.toContain('access_token');
  const storageAfterClose = await page.evaluate(function () {
    const all = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      all.push(k + '=' + localStorage.getItem(k));
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      all.push(k + '=' + sessionStorage.getItem(k));
    }
    return all.join('\n');
  });
  expect(storageAfterClose).not.toContain('yandex-e2e-token-123');
  expect(consoleMessages.join('\n')).not.toContain('yandex-e2e-token-123');
  expect(pageErrors).toEqual([]);
});

test('Яндекс Диск: CSP разрешает скачивание и загрузку (downloader/uploader)', async ({
  page,
  context,
}) => {
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, PUT, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type',
  };
  await context.route('https://downloader.disk.yandex.ru/**', function (route) {
    return route.fulfill({ status: 200, headers: cors, body: 'vault' });
  });
  await context.route('https://mds.storage.yandex.net/**', function (route) {
    return route.fulfill({ status: 200, headers: cors, body: 'vault' });
  });
  await context.route('https://upload.disk.yandex.ru/**', function (route) {
    return route.fulfill({ status: 200, headers: cors, body: 'ok' });
  });
  await context.route('https://uploader7.dst.yandex.net/**', function (route) {
    return route.fulfill({ status: 200, headers: cors, body: 'ok' });
  });
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  const statuses = await page.evaluate(async function () {
    const urls = [
      'https://downloader.disk.yandex.ru/disk/test',
      'https://mds.storage.yandex.net/rdisk/test',
      'https://upload.disk.yandex.ru/upload-target/test',
      'https://uploader7.dst.yandex.net/upload/test',
    ];
    const out = [];
    for (let i = 0; i < urls.length; i++) {
      try {
        const res = await fetch(urls[i]);
        out.push(res.status);
      } catch (err) {
        out.push(String(err && err.message ? err.message : err));
      }
    }
    return out;
  });
  expect(statuses).toEqual([200, 200, 200, 200]);
});

test('Telegram Mini App: не-владелец → приватный локальный режим, меню ☰ и проверка облака', async ({
  page,
  context,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  await page.addInitScript(function () {
    window.__serverlessCalls = [];
    window.Telegram = {
      WebApp: {
        initData:
          'user=' +
          encodeURIComponent(JSON.stringify({ id: 777, first_name: 'Community' })) +
          '&auth_date=1&hash=' +
          'a'.repeat(64),
        initDataUnsafe: { user: { id: 777, first_name: 'Community' }, auth_date: 1 },
        platform: 'ios',
        colorScheme: 'dark',
        themeParams: {},
        safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        ready: function () {},
        expand: function () {},
        disableVerticalSwipes: function () {},
        BackButton: {
          onClick: function () {},
          show: function () {},
          hide: function () {},
        },
        HapticFeedback: {
          notificationOccurred: function () {},
          selectionChanged: function () {},
          impactOccurred: function () {},
        },
        onEvent: function () {},
        setHeaderColor: function () {},
        setBackgroundColor: function () {},
        setBottomBarColor: function () {},
        openLink: function () {},
        Serverless: {
          call: function (name, input, cb) {
            window.__serverlessCalls.push(name);
            if (name === 'getState') {
              cb({
                message: 'Доступ разрешён только владельцу.',
                type: 'ENDPOINT_ERROR',
                parameters: { code: 'FORBIDDEN' },
              });
              return;
            }
            cb({ message: 'not implemented' });
          },
        },
      },
    };
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  });

  await page.goto('/#tgWebAppData=user%3D%7B%22id%22%3A777%7D', { waitUntil: 'load' });

  // Бесшовный переход: нет красной ошибки, показан локальный сейф и плашка.
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  const banner = page.locator('.private-mode-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Приватный режим:');
  await expect(banner).toContainText(
    'ваши данные шифруются и хранятся локально на вашем устройстве',
  );
  await expect(banner).toContainText(
    'подключите ваш Яндекс Диск или используйте локальный файл в настройках',
  );
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');

  // Меню ☰ доступно до разблокировки сейфа: настройки, справка, сброс.
  await expect(page.locator('#menu-btn')).toBeVisible();
  await page.click('#menu-btn');
  await expect(page.locator('.modal')).toBeVisible();
  await expect(page.locator('[data-modal-action="menu-help"]')).toBeVisible();
  await expect(page.locator('[data-modal-action="local-reset-open"]')).toBeVisible();
  await page.click('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(page.locator('#modal-root')).toContainText('Настройки');
  const lockedCheckBtn = page.locator('[data-modal-action="check-owner-cloud-access"]');
  await expect(lockedCheckBtn).toContainText('Проверить облачный доступ владельца');
  // Проверка облака не-владельцем из модалки настроек: без красной ошибки,
  // приложение возвращается к локальному сейфу, модалка закрыта.
  await lockedCheckBtn.click();
  await expect(page.locator('#modal-root .modal')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');
  await expect(page.locator('.private-mode-banner')).toBeVisible();

  await page.click('#menu-btn');
  await page.click('[data-modal-action="menu-help"]');
  await expect(page.locator('#modal-root')).toContainText('Справка Круглик');
  await page.locator('#modal-root .modal-close[data-modal-action="close"]').click();

  await page.click('#menu-btn');
  await page.click('[data-modal-action="local-reset-open"]');
  await expect(page.locator('#modal-root')).toContainText('Сброс локальных данных');
  await page.locator('#modal-root .modal-close[data-modal-action="close"]').click();

  // Создание локального сейфа, карта и операция работают в приватном режиме.
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 25000 });

  await page.click('[data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  await page.fill('#card-form input[name="name"]', 'Карта сообщества');
  await page.fill('#card-form input[name="debt"]', '1000');
  await page.fill('#card-form input[name="due_date"]', '2027-02-01');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('body')).toContainText('Карта сообщества');

  await page.click('[data-tab="operations"]');
  await page.click('[data-action="add-transaction"]');
  await page.fill('#tx-amount', '500');
  await page.selectOption('#tx-category', 'Продукты');
  await page.fill('#tx-merchant', 'Тест операции');
  await page.selectOption('#tx-source', 'card:1');
  await page.click('#transaction-form button[type="submit"]');
  await expect(page.locator('.tx-item', { hasText: 'Тест операции' })).toContainText('−500 ₽');

  // Меню ☰ и после входа; в настройках есть проверка облачного доступа владельца.
  await page.click('#menu-btn');
  await expect(page.locator('[data-modal-action="open-secondary"][data-tab="debt"]')).toBeVisible();
  await page.click('[data-modal-action="open-secondary"][data-tab="backup"]');
  await expect(page.locator('#owner-cloud-access-card')).toBeVisible();
  await expect(
    page.locator('#owner-cloud-access-card [data-action="check-owner-cloud-access"]'),
  ).toContainText('Проверить облачный доступ владельца');
  await page.click('#owner-cloud-access-card [data-action="check-owner-cloud-access"]');

  // Не-владельцу облако недоступно: снова локальный режим, без красной ошибки.
  await expect(page.locator('body')).not.toContainText('Не удалось загрузить данные');
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');
  const callsAfterCheck = await page.evaluate(function () {
    return window.__serverlessCalls;
  });
  expect(callsAfterCheck.filter(function (n) { return n === 'getState'; }).length).toBe(3);

  // Повторный вход с флагом не делает облачный getState; данные сейфа на месте.
  await page.reload({ waitUntil: 'load' });
  const card = page.locator('.card-name', { hasText: 'Карта сообщества' });
  const unlock = page.locator('#vault-pass');
  await expect
    .poll(async function () {
      return (await card.count()) + (await unlock.count());
    })
    .toBeGreaterThan(0);
  if (await unlock.isVisible()) {
    await page.fill('#vault-pass', PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await expect(card).toBeVisible({ timeout: 25000 });
  const callsAfterReload = await page.evaluate(function () {
    return window.__serverlessCalls;
  });
  expect(callsAfterReload).not.toContain('getState');
  await expect
    .poll(async function () {
      return page.evaluate(function () {
        return localStorage.getItem('cardminder_tg_local_mode_777');
      });
    })
    .toBe('1');

  // Сброс локальных данных из меню ☰ очищает сейф и возвращает к созданию нового.
  await page.click('#menu-btn');
  await page.click('[data-modal-action="local-reset-open"]');
  await expect(page.locator('#modal-root')).toContainText('Сброс локальных данных');
  await page.click('[data-modal-action="local-reset-do"]');
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 25000 });
  await expect(page.locator('body')).toContainText('Создайте сейф');
  await expect(page.locator('.private-mode-banner')).toBeVisible();
  await expect(page.locator('#menu-btn')).toBeVisible();

  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Поддержка проекта: PWA — window.open, офлайн-тост и карточка в настройках', async ({
  page,
  context,
}) => {
  const pageErrors = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await openLocalDonateSettings(page, context);
  const card = page.locator('#donate-card');
  await expect(card).toContainText('Поддержать развитие Круглика');
  await expect(card).toContainText(
    'Приложение полностью бесплатное. Добровольный донат помогает развивать проект.',
  );
  const donateBtn = card.locator('[data-action="open-donate"]');
  await expect(donateBtn).toHaveText('Поддержать');

  await page.evaluate(function () {
    window.__openedDonate = [];
    window.open = function (url, target, features) {
      window.__openedDonate.push({ url: url, target: target, features: features });
      return { closed: false };
    };
  });
  await donateBtn.click();
  const opened = await page.evaluate(function () {
    return window.__openedDonate;
  });
  expect(opened).toEqual([
    {
      url: 'https://pay.cloudtips.ru/p/a0b85197',
      target: '_blank',
      features: 'noopener,noreferrer',
    },
  ]);

  // Офлайн: клик не ломает интерфейс, показывает понятный тост и не открывает окно.
  await page.evaluate(function () {
    Object.defineProperty(window.navigator, 'onLine', {
      value: false,
      configurable: true,
    });
    const toast = document.getElementById('toast');
    if (toast) toast.textContent = '';
  });
  await donateBtn.click();
  await expect(page.locator('#toast')).toContainText(
    'Для перехода на страницу поддержки нужен интернет',
  );
  const openedAfterOffline = await page.evaluate(function () {
    return window.__openedDonate.length;
  });
  expect(openedAfterOffline).toBe(1);
  await expect(card).toBeVisible();
  await expect(donateBtn).toBeEnabled();
  await page.evaluate(function () {
    Object.defineProperty(window.navigator, 'onLine', {
      value: true,
      configurable: true,
    });
  });
  expect(pageErrors).toEqual([]);
});

test('Поддержка проекта: Telegram Mini App — openLink(url, { try_instant_view: false })', async ({
  page,
  context,
}) => {
  await openLocalDonateSettings(page, context);
  await page.evaluate(function () {
    window.__tgOpenCalls = [];
    window.__openedDonate = [];
    window.open = function () {
      window.__openedDonate.push(Array.from(arguments));
      return {};
    };
    window.Telegram = {
      WebApp: {
        openLink: function (url, options) {
          window.__tgOpenCalls.push({ url: url, options: options });
        },
      },
    };
  });
  await page.locator('#donate-card [data-action="open-donate"]').click();
  const calls = await page.evaluate(function () {
    return {
      tg: window.__tgOpenCalls,
      webOpen: window.__openedDonate.length,
    };
  });
  expect(calls.tg).toEqual([
    {
      url: 'https://pay.cloudtips.ru/p/a0b85197',
      options: { try_instant_view: false },
    },
  ]);
  expect(calls.webOpen).toBe(0);
});

test('Android APK: OAuth Яндекса из восстановления и настроек через встроенный мост', async ({
  page,
  context,
}) => {
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type, Accept',
  };
  await context.route('https://cloud-api.yandex.net/**', async function (route) {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const u = new URL(req.url());
    if (
      u.pathname.startsWith('/v1/disk/resources') &&
      u.searchParams.get('path') === 'app:/vault.enc'
    ) {
      await route.fulfill({
        status: 404,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({ error: 'DiskNotFoundError', description: 'not found' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: '{}',
    });
  });
  await page.addInitScript(function () {
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
    window.__oauthUrls = [];
    window.__openExternalUrls = [];
    window.CardMinderAndroid = {
      startYandexOAuth: function (url) {
        window.__oauthUrls.push(url);
      },
      openExternalUrl: function (url) {
        window.__openExternalUrls.push(url);
      },
      saveFile: function () {
        return 'Файл сохранён';
      },
      setSystemBars: function () {},
      installApkUpdate: function () {},
    };
  });
  const pageErrors = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });

  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });

  // 1. «Восстановить с Яндекс Диска» открывает модалку, «Войти через Яндекс» вызывает мост.
  await page.click('[data-action="vault-new-device-restore"]');
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toBeVisible({ timeout: 10000 });
  await expect(modal).toContainText('Восстановление с Яндекс Диска');
  await modal.locator('[data-modal-action="new-device-oauth"]').click();
  let oauthState = await page.evaluate(function () {
    const raw = localStorage.getItem('cardminder_yandex_oauth_state');
    return {
      urls: window.__oauthUrls.slice(),
      external: window.__openExternalUrls.slice(),
      stored: raw ? JSON.parse(raw) : null,
      flag: sessionStorage.getItem('cardminder_restore_after_oauth'),
    };
  });
  expect(oauthState.urls).toHaveLength(1);
  expect(oauthState.urls[0]).toMatch(
    /^https:\/\/oauth\.yandex\.ru\/authorize\?response_type=token&client_id=/,
  );
  expect(oauthState.urls[0]).toContain(
    'redirect_uri=' + encodeURIComponent('https://proshletsov.github.io/kruglik/'),
  );
  expect(oauthState.external).toEqual([]);
  expect(oauthState.flag).toBe('1');
  expect(oauthState.stored && oauthState.stored.state).toBeTruthy();

  // 2. Неверный state отклоняется.
  await page.evaluate(function () {
    window.__onYandexOAuthResult({
      token: 'yandex-token-bad-state',
      error: '',
      state: 'wrong-state',
    });
  });
  await expect(modal).toContainText('Проверка state не пройдена', { timeout: 10000 });

  // 3. Отмена входа показывается понятной ошибкой.
  await modal.locator('[data-modal-action="new-device-oauth"]').click();
  oauthState = await page.evaluate(function () {
    return JSON.parse(localStorage.getItem('cardminder_yandex_oauth_state') || 'null');
  });
  expect(oauthState && oauthState.state).toBeTruthy();
  await page.evaluate(function () {
    window.__onYandexOAuthResult({ token: '', error: 'cancelled', state: '' });
  });
  await expect(modal).toContainText('Вход через Яндекс отменён', { timeout: 10000 });

  // 4. Успешный токен продолжает восстановление (идёт запрос сейфа к Яндекс Диску).
  await modal.locator('[data-modal-action="new-device-oauth"]').click();
  oauthState = await page.evaluate(function () {
    return JSON.parse(localStorage.getItem('cardminder_yandex_oauth_state') || 'null');
  });
  await page.evaluate(function (state) {
    window.__onYandexOAuthResult({
      token: 'yandex-token-restore',
      error: '',
      state: state,
    });
  }, oauthState.state);
  await expect(modal).toContainText('В облаке нет сейфа app:/vault.enc', { timeout: 15000 });
  await modal.locator('.modal-close[data-modal-action="close"]').click();

  // 5. В настройках локального сейфа «Войти через Яндекс» сохраняет токен.
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 25000 });
  await openSecondary(page, 'backup');
  const yandexConnect = page.locator('[data-action="yandex-oauth"]');
  await expect(yandexConnect).toBeVisible({ timeout: 10000 });
  await yandexConnect.click();
  oauthState = await page.evaluate(function () {
    const raw = localStorage.getItem('cardminder_yandex_oauth_state');
    return {
      urls: window.__oauthUrls.slice(),
      stored: raw ? JSON.parse(raw) : null,
      flag: sessionStorage.getItem('cardminder_restore_after_oauth'),
    };
  });
  expect(oauthState.urls).toHaveLength(4);
  expect(oauthState.urls[3]).toContain('redirect_uri=');
  expect(oauthState.flag).toBeNull();
  await page.evaluate(function (state) {
    window.__onYandexOAuthResult({
      token: 'yandex-token-settings',
      error: '',
      state: state,
    });
  }, oauthState.stored.state);
  await expect(page.locator('#toast')).toContainText('Яндекс Диск подключён', { timeout: 15000 });
  await expect(page.locator('#view')).toContainText('Статус: подключено', { timeout: 15000 });
  expect(pageErrors).toEqual([]);
});

test('Поддержка проекта: Android APK — CardMinderAndroid.openExternalUrl(url)', async ({
  page,
  context,
}) => {
  await openLocalDonateSettings(page, context);
  await page.evaluate(function () {
    window.__androidDonateUrls = [];
    window.__openedDonate = [];
    window.open = function () {
      window.__openedDonate.push(Array.from(arguments));
      return {};
    };
    window.CardMinderAndroid = {
      openExternalUrl: function (url) {
        window.__androidDonateUrls.push(url);
      },
    };
  });
  await page.locator('#donate-card [data-action="open-donate"]').click();
  const calls = await page.evaluate(function () {
    return {
      android: window.__androidDonateUrls,
      webOpen: window.__openedDonate.length,
    };
  });
  expect(calls.android).toEqual(['https://pay.cloudtips.ru/p/a0b85197']);
  expect(calls.webOpen).toBe(0);
});

test('Конфликт синхронизации PWA: новее — зелёная кнопка, старее — оранжевая', async ({
  page,
  context,
}) => {
  const pageErrors = [];
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await openLocalDonateSettings(page, context);
  await page.evaluate(async function () {
    await window.CardMinderBackend.sync.setToken({ token: 'conflict-token', validate: false });
    window.CardMinderBackend.telegramBridge.now = async function () {
      return { ok: true, status: 'up_to_date' };
    };
    window.__conflictDates = {
      local: '2026-12-29T15:37:00.000Z',
      remote: '2026-12-29T15:34:00.000Z',
    };
    window.CardMinderBackend.sync.now = async function () {
      return {
        ok: true,
        status: 'conflict',
        local: { cards: 2, updated_at: window.__conflictDates.local },
        remote: {
          cards: 2,
          updated_at: window.__conflictDates.remote,
          size: 22000,
          md5: 'abcdef0123456789abcdef0123456789',
        },
      };
    };
  });
  await page.click('#sync-btn');
  const modal = page.locator('#modal-root .modal');
  await expect(modal).toContainText('Конфликт синхронизации', { timeout: 10000 });
  await expect(modal.locator('[data-modal-action="sync-conflict-upload"]')).toHaveClass(
    /sync-choice-newer/,
  );
  await expect(modal.locator('[data-modal-action="sync-conflict-download"]')).toHaveClass(
    /sync-choice-older/,
  );
  await modal.locator('.modal-close[data-modal-action="close"]').click();
  await page.evaluate(function () {
    window.__conflictDates.local = '2026-12-29T15:30:00.000Z';
    window.__conflictDates.remote = '2026-12-29T15:40:00.000Z';
  });
  await page.click('#sync-btn');
  await expect(modal).toContainText('Конфликт синхронизации', { timeout: 10000 });
  await expect(modal.locator('[data-modal-action="sync-conflict-download"]')).toHaveClass(
    /sync-choice-newer/,
  );
  await expect(modal.locator('[data-modal-action="sync-conflict-upload"]')).toHaveClass(
    /sync-choice-older/,
  );
  expect(pageErrors).toEqual([]);
});

test('Telegram Mini App: режим синхронизации/бэкапов и автовыгрузка на Яндекс Диск', async ({
  page,
  context,
}) => {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', function (msg) {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', function (err) {
    pageErrors.push(String(err && err.message ? err.message : err));
  });
  await context.route('https://telegram.org/**', function (route) {
    return route.abort();
  });

  const state = {
    today: '2026-12-25',
    owners: [
      { key: 'me', label: 'Я' },
      { key: 'wife', label: 'Жена' },
      { key: 'father', label: 'Отец' },
    ],
    cards: [
      {
        id: 1,
        name: 'Карта для синхронизации',
        owner: 'me',
        owner_label: 'Я',
        type: 'floating_grace',
        type_label: 'Плавающий грейс',
        grace_days: 100,
        debt: 100000,
        amount_due: 100000,
        active: true,
        due_date: '2027-01-24',
        due_date_effective: '2027-01-24',
        days_left: 30,
        status_text: 'Через 30 дн.',
        urgency: 'green',
        credit_limit: 0,
        cash_allowance_limit: 0,
        cash_allowance_remaining: 0,
        is_frozen: false,
        pick_due_date: '2027-01-24',
        pick_free_days: 30,
        grace_penalty: 0,
      },
    ],
    subscriptions: [],
    subscription_summary: {
      total: 0,
      active_count: 0,
      trial_count: 0,
      paused_count: 0,
      long_term_count: 0,
      monthly_load: 0,
      long_term_total: 0,
    },
    settings: {
      rate: 16.5,
      savings_override: null,
      notification_hour_msk: 10,
      report_enabled: true,
      tg_auto_backup: true,
      yandex_auto_upload: false,
      yandex_backup_mode: 'telegram',
      yandex_backup_token_set: false,
      yandex_backup_last_sync: null,
    },
    history: [],
    savings_history: [],
    notification_timeline: [],
    notification_timelines: { d30: [], d90: [], d180: [] },
    payment_calendar: [],
    cash_gap_forecast: [],
    notification_log: [],
    totals: {
      total: 100000,
      by_owner: { me: 100000, wife: 0, father: 0 },
      active_counts: { me: 1, wife: 0, father: 0 },
    },
    savings: {
      rate: 16.5,
      savings_override: null,
      amount: 100000,
      balance: 100000,
      days_in_month: 31,
      day_of_month: 25,
      daily: 45.21,
      monthly: 1401.37,
      accumulated: 1130.14,
    },
    carousel_profit: {
      total_grace_debt: 100000,
      working_amount: 100000,
      monthly_profit: 1375,
      until_due_profit: 2712.33,
      rate: 16.5,
    },
    card_types: {},
    mini_app_url: 'https://example.com/',
    owner_id: 1,
  };

  await page.addInitScript(function (payload) {
    window.__mockState = payload;
    window.__serverlessCalls = [];
    window.__serverlessLog = [];
    window.__openLinks = [];
    window.confirm = function () {
      return true;
    };
    function sanitize(settings) {
      const copy = Object.assign({}, settings);
      delete copy.yandex_backup_token;
      delete copy.receipt_api_token;
      return copy;
    }
    window.Telegram = {
      WebApp: {
        initData:
          'user=' +
          encodeURIComponent(JSON.stringify({ id: 1, first_name: 'Owner' })) +
          '&auth_date=1&hash=' +
          'a'.repeat(64),
        initDataUnsafe: { user: { id: 1, first_name: 'Owner' }, auth_date: 1 },
        platform: 'ios',
        colorScheme: 'dark',
        themeParams: {},
        safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
        ready: function () {},
        expand: function () {},
        disableVerticalSwipes: function () {},
        BackButton: {
          onClick: function () {},
          show: function () {},
          hide: function () {},
        },
        HapticFeedback: {
          notificationOccurred: function () {},
          selectionChanged: function () {},
          impactOccurred: function () {},
        },
        onEvent: function () {},
        setHeaderColor: function () {},
        setBackgroundColor: function () {},
        openLink: function (url) {
          window.__openLinks.push(String(url));
        },
        Serverless: {
          call: function (name, input, cb) {
            window.__serverlessCalls.push(name);
            window.__serverlessLog.push({ name: name, input: input || {} });
            if (name === 'getState') {
              cb(null, payload);
              return;
            }
            if (name === 'saveSettings') {
              if (
                input &&
                Object.prototype.hasOwnProperty.call(input, 'yandex_auto_upload')
              ) {
                payload.settings.yandex_auto_upload = input.yandex_auto_upload !== false;
                payload.settings.yandex_backup_mode = payload.settings.yandex_auto_upload
                  ? 'yandex_disk'
                  : 'telegram';
              }
              if (input && input.yandex_backup_mode) {
                payload.settings.yandex_backup_mode =
                  input.yandex_backup_mode === 'yandex_disk' ? 'yandex_disk' : 'telegram';
                payload.settings.yandex_auto_upload =
                  payload.settings.yandex_backup_mode === 'yandex_disk';
              }
              if (
                input &&
                Object.prototype.hasOwnProperty.call(input, 'tg_auto_backup')
              ) {
                payload.settings.tg_auto_backup = input.tg_auto_backup !== false;
              }
              if (
                input &&
                Object.prototype.hasOwnProperty.call(input, 'yandex_backup_token')
              ) {
                payload.settings.yandex_backup_token_set = Boolean(
                  String(input.yandex_backup_token || '').trim(),
                );
              }
              cb(null, { settings: sanitize(payload.settings) });
              return;
            }
            if (name === 'syncYandexBackup') {
              const result = window.__yandexSyncResult || {
                ok: true,
                synced: true,
                status: 'uploaded',
                action: 'uploaded',
                at: '2026-12-25T20:10:00.000Z',
                path: 'app:/backups/kruglik-tg-sync.json',
                cards: 1,
              };
              payload.settings.yandex_backup_last_sync = {
                at: result.at || '2026-12-25T20:10:00.000Z',
                ok: result.ok !== false,
                path: result.path || 'app:/backups/kruglik-tg-sync.json',
                cards: result.cards != null ? result.cards : 1,
                action: result.action || 'uploaded',
              };
              cb(null, result);
              return;
            }
            cb({ message: 'not implemented' });
          },
        },
      },
    };
    try {
      localStorage.setItem('cardminder_onboarding_seen_v1', '1');
    } catch (e) {}
  }, state);

  await page.goto('/#tgWebAppData=user%3D%7B%22id%22%3A1%7D', { waitUntil: 'load' });
  await expect(page.locator('.tabbar')).toBeVisible({ timeout: 20000 });

  // Настройки → Синхронизация и бэкапы в облачном Telegram-режиме.
  await openSecondary(page, 'backup');
  const settingsView = page.locator('#view');
  await expect(settingsView).toContainText('Синхронизация и бэкапы');
  await expect(page.locator('[data-action="set-sync-mode"]')).toHaveCount(0);
  await expect(page.locator('.sync-mode-switch')).toHaveCount(0);
  await expect(settingsView).not.toContainText('Облако Telegram + бэкапы в чат');
  await expect(settingsView).not.toContainText('Облако Telegram + автовыгрузка на Яндекс Диск');
  await expect(settingsView).toContainText('Данные хранятся в облаке Telegram Mini App');
  await expect(settingsView).toContainText(
    'Каналы резервного копирования ниже работают независимо: можно включить оба, один или ни одного',
  );

  const autoBackupToggle = page.locator('#tg-auto-backup');
  const yandexUploadToggle = page.locator('#yandex-auto-upload');
  await expect(autoBackupToggle).toBeVisible();
  await expect(autoBackupToggle).toBeChecked();
  await expect(settingsView).toContainText('Автоматический бэкап в чат Telegram');
  await expect(settingsView).toContainText(
    'Резервная копия JSON приходит в чат с ботом по понедельникам в 11:00 МСК',
  );
  await expect(yandexUploadToggle).toBeVisible();
  await expect(yandexUploadToggle).not.toBeChecked();
  await expect(settingsView).toContainText('Автовыгрузка на Яндекс Диск');
  await expect(settingsView).toContainText(
    'Сервер бота автоматически сохраняет JSON-бэкап на Яндекс Диск (Приложения/CardMinder/backups/kruglik-tg-sync.json) при фоновом запуске и по кнопке',
  );
  await expect(page.locator('#yandex-backup-token')).toHaveCount(0);

  async function lastSaveInput(field) {
    return page.evaluate(function (key) {
      const calls = window.__serverlessLog.filter(function (c) {
        return c.name === 'saveSettings' && c.input && key in c.input;
      });
      return calls.length ? calls[calls.length - 1].input[key] : null;
    }, field);
  }

  // Переключатель Telegram-чата независимо выключается и включается.
  await autoBackupToggle.uncheck();
  await expect(autoBackupToggle).not.toBeChecked();
  await expect(yandexUploadToggle).not.toBeChecked();
  expect(await lastSaveInput('tg_auto_backup')).toBe(false);
  let mockSettings = await page.evaluate(function () {
    return window.__mockState.settings;
  });
  expect(mockSettings.tg_auto_backup).toBe(false);
  expect(mockSettings.yandex_auto_upload).toBe(false);
  await autoBackupToggle.check();
  await expect(autoBackupToggle).toBeChecked();
  expect(await lastSaveInput('tg_auto_backup')).toBe(true);

  // Включаем Яндекс Диск: Telegram-бэкап остаётся включённым (оба канала сразу).
  await yandexUploadToggle.check();
  await expect(yandexUploadToggle).toBeChecked();
  await expect(autoBackupToggle).toBeChecked();
  expect(await lastSaveInput('yandex_auto_upload')).toBe(true);
  mockSettings = await page.evaluate(function () {
    return window.__mockState.settings;
  });
  expect(mockSettings.yandex_auto_upload).toBe(true);
  expect(mockSettings.yandex_backup_mode).toBe('yandex_disk');
  expect(mockSettings.tg_auto_backup).toBe(true);
  const tokenInput = page.locator('#yandex-backup-token');
  await expect(tokenInput).toBeVisible();
  await expect(tokenInput).toHaveAttribute('type', 'password');
  await expect(settingsView).toContainText('Статус токена: токен не задан');
  await expect(settingsView).toContainText('Последняя синхронизация: ещё не синхронизировалось');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toHaveCount(0);
  await expect(page.locator('[data-action="sync-yandex-backup-now"]')).toBeDisabled();

  // Ссылка на получение OAuth-токена открывается через tg.openLink с Client ID проекта.
  await page.locator('[data-action="open-yandex-token-link"]').click();
  const openLinks = await page.evaluate(function () {
    return window.__openLinks;
  });
  expect(openLinks.length).toBe(1);
  expect(openLinks[0]).toBe(
    'https://oauth.yandex.ru/authorize?response_type=token&client_id=fc908c9a6cb54b8bb14514c71d6025a4&redirect_uri=https%3A%2F%2Fproshletsov.github.io%2Fkruglik%2F',
  );
  expect(openLinks[0]).toContain('client_id=fc908c9a6cb54b8bb14514c71d6025a4');
  expect(openLinks[0]).toContain(
    'redirect_uri=' + encodeURIComponent('https://proshletsov.github.io/kruglik/'),
  );
  expect(openLinks[0]).not.toContain('redirect_uri=' + encodeURIComponent('https://yandex.ru'));

  // Сохранение токена (маскированное поле, токен не отображается в UI).
  await tokenInput.fill('yandex-e2e-token-123');
  await page.locator('[data-action="save-yandex-backup-token"]').click();
  await expect(settingsView).toContainText('Статус токена: токен задан');
  await expect(tokenInput).toHaveValue('');
  await expect(tokenInput).toHaveAttribute('placeholder', /токен сохранён/);
  await expect(settingsView).not.toContainText('yandex-e2e-token-123');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toBeVisible();
  await expect(page.locator('[data-action="sync-yandex-backup-now"]')).toBeEnabled();
  // После локальных изменений и сохранения токена в шапке видна dirty-точка.
  await expect(page.locator('#sync-btn')).toHaveClass(/has-dirty/);
  await expect(page.locator('.sync-dirty-dot')).toBeVisible();

  // «Синхронизировать» → двусторонняя синхронизация и статус с датой/временем и OK.
  await page.locator('[data-action="sync-yandex-backup-now"]').click();
  await expect(settingsView).toContainText('Последняя синхронизация: 25.12.2026 23:10 • OK');
  await expect(page.locator('.sync-dirty-dot')).toBeHidden();
  await expect(page.locator('#sync-btn')).toHaveAttribute(
    'aria-label',
    /Данные синхронизированы • 25\.12 23:10/,
  );
  const callsAfterSync = await page.evaluate(function () {
    return window.__serverlessLog;
  });
  expect(callsAfterSync.some(function (c) { return c.name === 'syncYandexBackup'; })).toBe(true);
  const tokenSaveCall = callsAfterSync.find(function (c) {
    return c.name === 'saveSettings' && c.input && c.input.yandex_backup_token;
  });
  expect(tokenSaveCall).toBeTruthy();
  expect(tokenSaveCall.input.yandex_backup_token).toBe('yandex-e2e-token-123');

  // Конфликт синхронизации с Яндексом: показать выбор и применить download/upload.
  await page.evaluate(function () {
    window.__yandexSyncResult = {
      ok: true,
      synced: false,
      status: 'conflict',
      at: '2026-12-25T20:15:00.000Z',
      path: 'app:/backups/kruglik-tg-sync.json',
      local: { cards: 1, exported_at: '2026-12-25T20:15:00.000Z' },
      remote: {
        cards: 2,
        modified: '2026-12-25T20:14:00.000Z',
        size: 12345,
        md5: 'abcdef0123456789abcdef0123456789',
      },
    };
  });
  await page.click('#sync-btn');
  const yandexConflictModal = page.locator('#modal-root .modal');
  await expect(yandexConflictModal).toContainText('Конфликт синхронизации с Яндекс Диском');
  await expect(yandexConflictModal).toContainText('Яндекс-бэкап');
  await expect(yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-download"]')).toBeVisible();
  await expect(yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-upload"]')).toBeVisible();
  // Облако Telegram новее (20:15 vs 20:14): загрузка зелёная, скачивание оранжевое.
  await expect(
    yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-upload"]'),
  ).toHaveClass(/sync-choice-newer/);
  await expect(
    yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-download"]'),
  ).toHaveClass(/sync-choice-older/);
  await page.evaluate(function () {
    window.__yandexSyncResult = {
      ok: true,
      synced: true,
      status: 'downloaded',
      action: 'downloaded',
      at: '2026-12-25T20:16:00.000Z',
      path: 'app:/backups/kruglik-tg-sync.json',
      cards: 2,
    };
  });
  await yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-download"]').click();
  await expect(page.locator('#view')).toContainText('Последняя синхронизация: 25.12.2026 23:16 • OK');
  const conflictCalls = await page.evaluate(function () {
    return window.__serverlessLog.filter(function (c) { return c.name === 'syncYandexBackup'; });
  });
  expect(conflictCalls[conflictCalls.length - 1].input.conflictChoice).toBe('download');
  // Обратный случай: Яндекс-бэкап новее облака Telegram.
  await page.evaluate(function () {
    window.__yandexSyncResult = {
      ok: true,
      synced: false,
      status: 'conflict',
      at: '2026-12-25T20:17:00.000Z',
      path: 'app:/backups/kruglik-tg-sync.json',
      local: { cards: 1, exported_at: '2026-12-25T20:13:00.000Z' },
      remote: {
        cards: 2,
        modified: '2026-12-25T20:16:00.000Z',
        size: 12345,
        md5: 'abcdef0123456789abcdef0123456789',
      },
    };
  });
  await page.click('#sync-btn');
  await expect(yandexConflictModal).toBeVisible();
  await expect(
    yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-download"]'),
  ).toHaveClass(/sync-choice-newer/);
  await expect(
    yandexConflictModal.locator('[data-modal-action="sync-yandex-backup-upload"]'),
  ).toHaveClass(/sync-choice-older/);
  await yandexConflictModal.locator('.modal-close[data-modal-action="close"]').click();
  await page.evaluate(function () {
    window.__yandexSyncResult = null;
  });

  // Выключение автовыгрузки скрывает блок Яндекса, но сохраняет токен и Telegram-бэкап.
  await yandexUploadToggle.uncheck();
  await expect(yandexUploadToggle).not.toBeChecked();
  await expect(autoBackupToggle).toBeChecked();
  await expect(page.locator('#yandex-backup-token')).toHaveCount(0);
  await expect(settingsView).toContainText('Сохранённый токен Яндекс Диска не удалён');
  expect(await lastSaveInput('yandex_auto_upload')).toBe(false);
  mockSettings = await page.evaluate(function () {
    return window.__mockState.settings;
  });
  expect(mockSettings.yandex_auto_upload).toBe(false);
  expect(mockSettings.yandex_backup_token_set).toBe(true);
  expect(mockSettings.tg_auto_backup).toBe(true);

  // Повторное включение показывает сохранённый токен без повторного ввода.
  await yandexUploadToggle.check();
  await expect(yandexUploadToggle).toBeChecked();
  await expect(autoBackupToggle).toBeChecked();
  await expect(page.locator('#yandex-backup-token')).toBeVisible();
  await expect(page.locator('#yandex-backup-token')).toHaveAttribute('placeholder', /токен сохранён/);
  await expect(settingsView).toContainText('Статус токена: токен задан');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toBeVisible();

  // Отключение Telegram-бэкапа не мешает автовыгрузке на Яндекс Диск.
  await autoBackupToggle.uncheck();
  await expect(autoBackupToggle).not.toBeChecked();
  await expect(yandexUploadToggle).toBeChecked();
  await expect(page.locator('#yandex-backup-token')).toBeVisible();
  mockSettings = await page.evaluate(function () {
    return window.__mockState.settings;
  });
  expect(mockSettings.tg_auto_backup).toBe(false);
  expect(mockSettings.yandex_auto_upload).toBe(true);
  expect(mockSettings.yandex_backup_mode).toBe('yandex_disk');
  await autoBackupToggle.check();
  await expect(autoBackupToggle).toBeChecked();

  // Очистка токена.
  await page.locator('[data-action="clear-yandex-backup-token"]').click();
  await expect(settingsView).toContainText('Статус токена: токен не задан');
  await expect(page.locator('[data-action="clear-yandex-backup-token"]')).toHaveCount(0);
  await expect(page.locator('[data-action="sync-yandex-backup-now"]')).toBeDisabled();

  // Выключение автовыгрузки скрывает блок Яндекса.
  await yandexUploadToggle.uncheck();
  await expect(yandexUploadToggle).not.toBeChecked();
  await expect(autoBackupToggle).toBeChecked();
  await expect(page.locator('#yandex-backup-token')).toHaveCount(0);
  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);

  expect(pageErrors).toEqual([]);
  const jsErrors = consoleErrors.filter(function (m) {
    return /TypeError|ReferenceError|is not defined|Uncaught|SyntaxError/.test(m);
  });
  expect(jsErrors).toEqual([]);
});

test('Тарифы карт: автоподстановка ставок и комиссий для Альфы, Сбера, ВТБ и Т-Банка', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();
  await expect(page.locator('.payments-topbar')).toBeVisible({ timeout: 15000 });

  async function checkTemplate(key, expected) {
    await page.click('.payments-topbar [data-action="add-card"]');
    await page.click('[data-modal-action="pick-template"][data-key="' + key + '"]');
    await expect(page.locator('#card-form')).toBeVisible();
    await expect(page.locator('#card-form input[name="interest_rate_purchase"]')).toHaveValue(
      expected.purchase,
    );
    await expect(page.locator('#card-form input[name="interest_rate_cash"]')).toHaveValue(
      expected.cash,
    );
    await expect(page.locator('#card-form input[name="cash_fee_percent"]')).toHaveValue(
      expected.feePercent,
    );
    await expect(page.locator('#card-form input[name="cash_fee_fixed"]')).toHaveValue(
      expected.feeFixed,
    );
    await expect(page.locator('#card-form input[name="cash_monthly_limit"]')).toHaveValue(
      expected.limit,
    );
    await page.click('#modal-root .modal-close');
    await expect(page.locator('#card-form')).toHaveCount(0);
  }

  await checkTemplate('alfa100', {
    purchase: '58.99',
    cash: '69.99',
    feePercent: '5.9',
    feeFixed: '590',
    limit: '0',
  });
  await checkTemplate('sber120', {
    purchase: '49.8',
    cash: '49.8',
    feePercent: '5.9',
    feeFixed: '590',
    limit: '50000',
  });
  await checkTemplate('vtb110', {
    purchase: '49.9',
    cash: '59.9',
    feePercent: '5.9',
    feeFixed: '590',
    limit: '50000',
  });
  await checkTemplate('tbank10', {
    purchase: '49.9',
    cash: '59.9',
    feePercent: '4.9',
    feeFixed: '490',
    limit: '50000',
  });

  // Автоопределение банка по названию новой карты (пустой шаблон).
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await expect(page.locator('#card-form')).toBeVisible();
  const nameInput = page.locator('#card-form input[name="name"]');
  const purchase = page.locator('#card-form input[name="interest_rate_purchase"]');
  const cash = page.locator('#card-form input[name="interest_rate_cash"]');
  const feePercent = page.locator('#card-form input[name="cash_fee_percent"]');
  const feeFixed = page.locator('#card-form input[name="cash_fee_fixed"]');
  const limit = page.locator('#card-form input[name="cash_monthly_limit"]');

  await nameInput.fill('Альфа-Банк *8888');
  await expect(purchase).toHaveValue('58.99');
  await expect(cash).toHaveValue('69.99');
  await expect(feePercent).toHaveValue('5.9');
  await expect(feeFixed).toHaveValue('590');
  await expect(limit).toHaveValue('0');

  await nameInput.fill('Сбербанк *1111');
  await expect(purchase).toHaveValue('49.8');
  await expect(cash).toHaveValue('49.8');
  await expect(limit).toHaveValue('50000');

  await nameInput.fill('ВТБ *2222');
  await expect(purchase).toHaveValue('49.9');
  await expect(cash).toHaveValue('59.9');
  await expect(feePercent).toHaveValue('5.9');
  await expect(feeFixed).toHaveValue('590');
  await expect(limit).toHaveValue('50000');

  await nameInput.fill('Т-Банк Платинум');
  await expect(purchase).toHaveValue('49.9');
  await expect(cash).toHaveValue('59.9');
  await expect(feePercent).toHaveValue('4.9');
  await expect(feeFixed).toHaveValue('490');
  await expect(limit).toHaveValue('50000');

  // Ручная ставка из договора не перетирается автоподстановкой.
  await purchase.fill('41.5');
  await nameInput.fill('Сбербанк *3333');
  await expect(purchase).toHaveValue('41.5');
  await expect(cash).toHaveValue('49.8');
  await page.click('#modal-root .modal-close');
});

test('Комиссии за снятие/перевод с кредитки, процента без грейса и БКИ', async ({ page }) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="alfa100"]');
  await page.fill('#card-form input[name="name"]', 'Кредитка Альфа');
  await page.fill('#card-form input[name="debt"]', '5000');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  const card = page.locator('.card', { hasText: 'Кредитка Альфа' });
  await expect(card.locator('.grace-penalty-note')).toContainText(
    'Проценты без грейса (при мин. платеже): ≈',
  );
  await expect(card.locator('.penalty-warning')).toContainText(
    'Просрочка мин. платежа: неустойка 20% годовых',
  );
  await expect(card.locator('.penalty-warning')).toContainText('₽/день) + передача в БКИ');

  // 1. «Трата / увеличить долг»: снятие наличных 10 000 → комиссия 5.9% + 590 = 1180.
  await card.locator('[data-action="add-spend"]').click();
  await expect(page.locator('#spend-form')).toBeVisible();
  await page.fill('#spend-form input[name="amount"]', '10000');
  await page.selectOption('#spend-form select[name="operation_type"]', 'atm');
  await expect(page.locator('#spend-commission')).toHaveValue('1180');
  await expect(page.locator('#spend-commission-hint')).toHaveText(
    'Комиссия банка: 1 180 ₽ • Итого в долг пойдёт: 11 180 ₽',
  );
  await page.click('#spend-form button[type="submit"]');
  await expect(page.locator('#spend-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const c = st.cards.find((x) => x.name === 'Кредитка Альфа');
    return Boolean(c && Number(c.debt) === 16180 && Number(c.cash_debt) === 11180);
  });
  let state = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  const cashTx = state.transactions.find((t) => t.type === 'expense' && t.amount === 10000);
  expect(cashTx).toBeTruthy();
  expect(cashTx.commission_amount).toBe(1180);
  expect(cashTx.operation_type).toBe('atm');

  // 2. Ручное обнуление комиссии: в долг идёт только сумма операции.
  await card.locator('[data-action="add-spend"]').click();
  await page.fill('#spend-form input[name="amount"]', '1000');
  await page.selectOption('#spend-form select[name="operation_type"]', 'atm');
  await expect(page.locator('#spend-commission-hint')).toHaveText(
    'Комиссия банка: 649 ₽ • Итого в долг пойдёт: 1 649 ₽',
  );
  await page.fill('#spend-commission', '0');
  await expect(page.locator('#spend-commission-hint')).toHaveText(
    'Комиссия банка: 0 ₽ • Итого в долг пойдёт: 1 000 ₽',
  );
  await page.click('#spend-form button[type="submit"]');
  await expect(page.locator('#spend-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const c = st.cards.find((x) => x.name === 'Кредитка Альфа');
    return Boolean(c && Number(c.debt) === 17180);
  });

  // 3. Операция «Расход» с кредитной карты: переключатель и та же подсказка.
  await page.click('[data-tab="operations"]');
  await page.click('#view .quick-action-expense');
  await expect(page.locator('#transaction-form')).toBeVisible();
  await page.selectOption('#tx-source', 'card:1');
  await expect(page.locator('#tx-optype-field')).toBeVisible();
  await page.selectOption('#tx-optype', 'atm');
  await page.fill('#tx-amount', '2000');
  await expect(page.locator('#tx-commission')).toHaveValue('708');
  await expect(page.locator('#tx-commission-hint')).toHaveText(
    'Комиссия банка: 708 ₽ • Итого в долг пойдёт: 2 708 ₽',
  );
  await page.click('#modal-root .modal-close');
  await expect(page.locator('#transaction-form')).toHaveCount(0);

  // 4. Операция «Перевод» с кредитной карты: комиссия тоже рассчитывается.
  await page.click('[data-action="add-transaction"][data-type="transfer"]');
  await expect(page.locator('#tx-type')).toHaveValue('transfer');
  await page.selectOption('#tx-source', 'card:1');
  await page.fill('#tx-amount', '2000');
  await expect(page.locator('#tx-commission-field')).toBeVisible();
  await expect(page.locator('#tx-commission')).toHaveValue('708');
  await expect(page.locator('#tx-commission-hint')).toContainText(
    'Комиссия банка: 708 ₽ • Итого в долг пойдёт: 2 708 ₽',
  );
  await page.click('#modal-root .modal-close');
});

test('Проценты без грейса для покупок и наличных, неустойка 20% и просрочка БКИ', async ({
  page,
}) => {
  await page.goto('/', { waitUntil: 'load' });
  await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
  await page.fill('#vault-pass', PASSPHRASE);
  await page.fill('#vault-pass2', PASSPHRASE);
  await page.click('[data-action="vault-create"]');
  const onboardOk = page.getByRole('button', { name: 'Понятно, начать' });
  await expect(onboardOk).toBeVisible({ timeout: 25000 });
  await onboardOk.click();

  const dates = await page.evaluate(function () {
    const today = new Date(Date.now() + 3 * 60 * 60 * 1000);
    const future = new Date(today.getTime());
    future.setUTCDate(future.getUTCDate() + 30);
    const overdue = new Date(today.getTime());
    overdue.setUTCDate(overdue.getUTCDate() - 10);
    return {
      future: future.toISOString().slice(0, 10),
      overdue: overdue.toISOString().slice(0, 10),
    };
  });

  // Карта Альфа с покупками, мин. платежом 5% и будущим дедлайном.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Альфа-Банк *5001');
  await expect(page.locator('#card-form input[name="interest_rate_purchase"]')).toHaveValue(
    '58.99',
  );
  await page.fill('#card-form input[name="debt"]', '100000');
  await page.fill('#card-form input[name="due_date"]', dates.future);
  await page.fill('#card-form input[name="min_payment_percent"]', '5');
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  const firstCard = page.locator('.card', { hasText: 'Альфа-Банк *5001' });
  await expect(firstCard.locator('.grace-penalty-note')).toContainText(
    'Проценты без грейса (при мин. платеже): ≈',
  );
  await expect(firstCard.locator('.penalty-warning')).not.toHaveClass(/overdue/);
  await expect(firstCard.locator('.penalty-warning')).toContainText('≈2,74 ₽/день');
  await expect(firstCard.locator('.penalty-warning')).toContainText('+ передача в БКИ');

  let before = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  const beforeCard = before.cards.find((c) => c.name === 'Альфа-Банк *5001');
  expect(beforeCard.grace_penalty).toBeGreaterThan(0);
  expect(beforeCard.daily_penalty).toBe(2.74);

  // Снятие наличных: долг по наличным учитывается по повышенной ставке 69.99%.
  await firstCard.locator('[data-action="add-spend"]').click();
  await page.fill('#spend-form input[name="amount"]', '10000');
  await page.selectOption('#spend-form select[name="operation_type"]', 'atm');
  await page.click('#spend-form button[type="submit"]');
  await expect(page.locator('#spend-form')).toHaveCount(0);
  await page.waitForFunction(async function () {
    const st = await window.CardMinderBackend.invoke('getState', {});
    const c = st.cards.find((x) => x.name === 'Альфа-Банк *5001');
    return Boolean(c && Number(c.cash_debt) === 11180);
  });
  let after = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  const afterCard = after.cards.find((c) => c.name === 'Альфа-Банк *5001');
  expect(afterCard.grace_penalty).toBeGreaterThan(beforeCard.grace_penalty);
  await expect(firstCard.locator('.grace-penalty-note')).toContainText('Проценты без грейса');

  // Просроченная карта: плашка overdue и накопленная неустойка за 10 дней.
  await page.click('.payments-topbar [data-action="add-card"]');
  await page.click('[data-modal-action="pick-template"][data-key="blank"]');
  await page.fill('#card-form input[name="name"]', 'Просроченная карта');
  await page.fill('#card-form input[name="debt"]', '100000');
  await page.fill('#card-form input[name="due_date"]', dates.overdue);
  await page.click('#card-form button[type="submit"]');
  await expect(page.locator('#card-form')).toHaveCount(0);

  const overdueCard = page.locator('.card', { hasText: 'Просроченная карта' });
  await expect(overdueCard.locator('.penalty-warning.overdue')).toBeVisible();
  await expect(overdueCard.locator('.penalty-warning.overdue')).toContainText(
    'неустойка 20% годовых',
  );
  await expect(overdueCard.locator('.penalty-warning.overdue')).toContainText(
    'накоплено ≈',
  );
  await expect(overdueCard.locator('.penalty-warning.overdue')).toContainText('за 10 дн.');
  const stateAfterOverdue = await page.evaluate(function () {
    return window.CardMinderBackend.invoke('getState', {});
  });
  const overdueState = stateAfterOverdue.cards.find((c) => c.name === 'Просроченная карта');
  expect(overdueState.is_overdue).toBe(true);
  expect(overdueState.overdue_days).toBe(10);
  expect(overdueState.overdue_penalty).toBeGreaterThan(500);

  const overflow = await page.evaluate(function () {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

function androidReleasePayload(tag, options) {
  const opts = options || {};
  const version = String(tag || '').replace(/^v/, '');
  const base =
    'https://github.com/proshletsov/kruglik/releases/download/' + tag + '/';
  const assets = [];
  if (opts.apk !== false) {
    assets.push({ name: 'Kruglik.apk', browser_download_url: base + 'Kruglik.apk' });
  }
  if (opts.sha !== false) {
    assets.push({
      name: 'Kruglik.apk.sha256',
      browser_download_url: base + 'Kruglik.apk.sha256',
    });
  }
  return {
    tag_name: tag,
    name: 'Круглик ' + version,
    body: opts.body || 'Краткое описание изменений релиза.',
    assets: assets,
  };
}

test.describe('Android APK: обновление из GitHub Releases', () => {
  test.use({ bypassCSP: true });

  test('проверка только по кнопке, semver-отбор и установка с прогрессом', async ({
    page,
    context,
  }) => {
    await context.route('https://telegram.org/**', function (route) {
      return route.abort();
    });
    await page.addInitScript(function () {
      try {
        localStorage.setItem('cardminder_onboarding_seen_v1', '1');
      } catch (e) {}
      window.__androidInstallCalls = [];
      window.CardMinderAndroid = {
        openExternalUrl: function () {},
        saveFile: function () {
          return 'Файл сохранён';
        },
        setSystemBars: function () {},
        installApkUpdate: function (apkUrl, sha256Url) {
          window.__androidInstallCalls.push({ apkUrl: apkUrl, sha256Url: sha256Url });
        },
      };
    });

    const githubRequests = [];
    page.on('request', function (req) {
      if (
        req.method() === 'GET' &&
        req.url().indexOf('https://api.github.com/') === 0
      ) {
        githubRequests.push(req.url());
      }
    });

    let currentRelease = androidReleasePayload('v2.6.3');
    await page.route('https://api.github.com/**', async function (route) {
      const req = route.request();
      if (req.method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET',
            'access-control-allow-headers': '*',
          },
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(currentRelease),
      });
    });

    await page.goto('/', { waitUntil: 'load' });
    await expect(page.locator('#vault-pass')).toBeVisible({ timeout: 20000 });
    await page.fill('#vault-pass', PASSPHRASE);
    await page.fill('#vault-pass2', PASSPHRASE);
    await page.click('[data-action="vault-create"]');
    await expect(page.locator('[data-action="add-card"]')).toBeVisible({ timeout: 25000 });
    await openSecondary(page, 'backup');

    const updateCard = page.locator('#android-update-card');
    await expect(updateCard).toBeVisible({ timeout: 10000 });
    await expect(updateCard).toContainText('Текущая версия: 2.6.3');
    await expect(updateCard).toContainText('Проверить обновления');
    await expect(updateCard).not.toContainText('Установить обновление');
    await expect(page.locator('[data-action="install-android-update"]')).toHaveCount(0);
    // До нажатия «Проверить обновления» запросов к GitHub API нет.
    await page.waitForTimeout(400);
    expect(githubRequests).toEqual([]);

    // Актуальная версия: статус без кнопки установки.
    currentRelease = androidReleasePayload('v2.6.3');
    await updateCard.locator('[data-action="check-android-update"]').click();
    await expect(updateCard).toContainText('Установлена актуальная версия (2.6.3)');
    await expect(page.locator('[data-action="install-android-update"]')).toHaveCount(0);
    expect(githubRequests).toEqual([
      'https://api.github.com/repos/proshletsov/kruglik/releases/latest',
    ]);

    // Старая версия (ниже текущей по semver) не предлагается к установке.
    currentRelease = androidReleasePayload('v2.5.1');
    await updateCard.locator('[data-action="check-android-update"]').click();
    await expect(updateCard).toContainText('Установлена актуальная версия (2.6.3)');
    await expect(page.locator('[data-action="install-android-update"]')).toHaveCount(0);
    await expect.poll(function () {
      return githubRequests.length;
    }).toBe(2);

    // Новая версия без обязательного .sha256 не предлагается к установке.
    currentRelease = androidReleasePayload('v2.6.4', { sha: false });
    await updateCard.locator('[data-action="check-android-update"]').click();
    await expect(updateCard).toContainText(
      'В релизе отсутствуют проверенные ассеты Kruglik.apk и Kruglik.apk.sha256',
    );
    await expect(page.locator('[data-action="install-android-update"]')).toHaveCount(0);

    // Новая версия с обоими ассетами: описание и кнопка установки.
    currentRelease = androidReleasePayload('v2.6.4', {
      body: 'Что нового:\n- двухшаговое обновление APK\n- проверка SHA-256',
    });
    await updateCard.locator('[data-action="check-android-update"]').click();
    await expect(updateCard).toContainText('Доступна новая версия 2.6.4');
    await expect(updateCard).toContainText('двухшаговое обновление APK');
    const installBtn = updateCard.locator('[data-action="install-android-update"]');
    await expect(installBtn).toHaveText('Установить обновление (2.6.4)');
    await installBtn.click();

    await expect(updateCard).toContainText('Скачивание: 0%…');
    await page.evaluate(function () {
      window.__onApkUpdateProgress(
        JSON.stringify({ stage: 'downloading', percent: 45, message: 'Скачивание: 45%…' }),
      );
    });
    await expect(updateCard).toContainText('Скачивание: 45%…');
    await expect(updateCard.locator('[role="progressbar"]')).toHaveAttribute('aria-valuenow', '45');
    await expect(updateCard.locator('.update-loading-btn')).toBeDisabled();

    await page.evaluate(function () {
      window.__onApkUpdateProgress(
        JSON.stringify({ stage: 'verifying', percent: 100, message: 'Проверка подписи SHA-256…' }),
      );
    });
    await expect(updateCard).toContainText('Проверка подписи SHA-256…');

    await page.evaluate(function () {
      window.__onApkUpdateProgress(
        JSON.stringify({ stage: 'installing', percent: 100, message: 'Открытие установщика…' }),
      );
    });
    await expect(updateCard).toContainText('Открытие установщика…');

    // Нет разрешения на установку из этого источника: показываем инструкцию,
    // кнопка «Установить обновление» снова доступна.
    await page.evaluate(function () {
      window.__onApkUpdateProgress(
        JSON.stringify({
          stage: 'permission',
          percent: 100,
          message:
            'Разрешите установку из этого источника в настройках и нажмите «Установить обновление» ещё раз',
        }),
      );
    });
    await expect(updateCard).toContainText('Разрешите установку из этого источника');
    const retryInstallBtn = updateCard.locator('[data-action="install-android-update"]');
    await expect(retryInstallBtn).toBeEnabled();
    await expect(retryInstallBtn).toHaveText('Установить обновление (2.6.4)');

    // Ошибка целостности от нативного загрузчика отображается в UI.
    await page.evaluate(function () {
      window.__onApkUpdateProgress(
        JSON.stringify({
          stage: 'error',
          percent: 0,
          message: 'Ошибка целостности: SHA-256 скачанного APK не совпадает с .sha256',
        }),
      );
    });
    await expect(updateCard).toContainText('Ошибка целостности: SHA-256');

    const installCalls = await page.evaluate(function () {
      return window.__androidInstallCalls;
    });
    expect(installCalls).toEqual([
      {
        apkUrl: 'https://github.com/proshletsov/kruglik/releases/download/v2.6.4/Kruglik.apk',
        sha256Url:
          'https://github.com/proshletsov/kruglik/releases/download/v2.6.4/Kruglik.apk.sha256',
      },
    ]);
  });

  test('в PWA без Android-моста блок обновления не показывается', async ({
    page,
    context,
  }) => {
    await context.route('https://telegram.org/**', function (route) {
      return route.abort();
    });
    await openLocalDonateSettings(page, context);
    await expect(page.locator('#android-update-card')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Проверить обновления');
  });
});
