// Генератор промо-кадров и итогового коллажа релиза Круглик.
// Запуск:
//   node scripts/release-screenshots.mjs [--scene=sync|subscriptions|quick-actions|cards|analytics]
//        [--out=notes/release-preview/collage.png] [--frames-dir=notes/release-preview/frames]
//        [--version=2.5.7] [--title="Круглик v2.5.7"]
//
// Скрипт поднимает локальный сервер dist-pwa, открывает приложение в Playwright
// с deviceScaleFactor: 2, принудительно включает тёмную тему, загружает только
// безопасные демо-данные и собирает коллаж через HTML-шаблон в Playwright.

import { chromium } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSPHRASE = 'release-demo-passphrase-2026';

function argValue(name) {
  const args = process.argv.slice(2);
  const pref = `--${name}=`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith(pref)) return arg.slice(pref.length);
    if (arg === `--${name}` && i + 1 < args.length && !args[i + 1].startsWith('--')) {
      return args[i + 1];
    }
  }
  return '';
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = argValue('version') || pkg.version || '2.5.7';
const title = argValue('title') || `Круглик v${version}`;
const scene = String(argValue('scene') || 'sync').trim().toLowerCase();
const outPath = path.resolve(ROOT, argValue('out') || 'notes/release-preview/collage.png');
const framesDir = path.resolve(
  ROOT,
  argValue('frames-dir') || path.join(path.dirname(path.relative(ROOT, outPath)), 'frames'),
);

const SCENE_META = {
  sync: {
    subtitle: 'Быстрая синхронизация, индикатор изменений и умные подсказки при конфликтах',
    frames: [
      {
        key: '01-sync-header',
        heading: 'Кнопка синхронизации в шапке',
        caption: 'Облако с оранжевой точкой #f08a4b — есть несинхронизированные изменения',
      },
      {
        key: '02-sync-conflict',
        heading: 'Умный выбор версии',
        caption: 'Зелёная кнопка #34c77b — свежая версия, оранжевая #f08a4b — более старая',
      },
      {
        key: '03-sync-success',
        heading: 'Синхронизация завершена',
        caption: 'Короткое уведомление после успешного обмена с облаком — точка гаснет',
      },
    ],
  },
  subscriptions: {
    subtitle: 'Единый блок подписок: итоги за год и месяц, курс ЦБ РФ, сортировка и полные даты списаний',
    frames: [
      {
        key: '01-subs-metrics',
        heading: 'Сводка и сортировка',
        caption: '«В год», «В среднем в месяц» и «Ближайшее списание» + сортировка и «+ Подписка»',
      },
      {
        key: '02-subs-long',
        heading: 'Долгосрочная подписка',
        caption: 'Бейдж «Оплачено надолго», полная дата «Следующее списание: …» и компактное меню •••',
      },
      {
        key: '03-subs-sort-menu',
        heading: 'Сортировка и меню действий',
        caption: 'Режим «По сумме» сохраняется, а действия «На паузу / Изменить / Удалить» — в меню •••',
      },
    ],
  },
  'quick-actions': {
    subtitle: 'Быстрый ввод в один клик: «− Расход», «+ Доход» и «⇄ Перевод» — на десктопе в шапке, на смартфоне компактной сеткой',
    frames: [
      {
        key: '01-quick-desktop',
        heading: 'Три кнопки на десктопе',
        caption: '«− Расход», «+ Доход» и «⇄ Перевод» в правой части верхней панели',
      },
      {
        key: '02-quick-mobile',
        heading: 'Компактная сетка на смартфоне',
        caption: 'Ряд из трёх равных кнопок на всю ширину сразу под выбором месяца',
      },
      {
        key: '03-quick-transfer-form',
        heading: 'Перевод в один клик',
        caption: 'Форма открывается с выбранным типом, счетами и автофокусом в поле суммы',
      },
    ],
  },
  cards: {
    subtitle: 'Карты, грейс-периоды и общий долг в одном месте',
    frames: [
      {
        key: '01-cards',
        heading: 'Карты и грейсы',
        caption: 'Ближайшие платежи, лимиты и статусы всех карт',
      },
    ],
  },
  analytics: {
    subtitle: 'Финансовая аналитика месяца и подписки',
    frames: [
      {
        key: '01-analytics',
        heading: 'Аналитика месяца',
        caption: 'Доходы, расходы, категории и блок подписок',
      },
    ],
  },
};

if (!SCENE_META[scene]) {
  console.error(
    `Неизвестная сцена «${scene}». Доступные: ${Object.keys(SCENE_META).join(', ')}`,
  );
  process.exit(1);
}

function demoDate(offsetDays) {
  const ms = Date.now() + 3 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function buildDemoSeed() {
  return [
    ['saveAccount', { name: 'Дебетовая карта', type: 'debit', balance: 128500 }],
    [
      'saveAccount',
      {
        name: 'Накопительный счёт',
        type: 'savings',
        balance: 250000,
        is_primary_savings: true,
      },
    ],
    ['saveAccount', { name: 'Наличные', type: 'cash', balance: 12000 }],
    [
      'saveCard',
      {
        type: 'floating_grace',
        owner: 'me',
        name: 'Альфа-Банк 100 дней',
        debt: 54800,
        due_date: demoDate(12),
        grace_days: 100,
      },
    ],
    [
      'saveCard',
      {
        type: 'floating_grace',
        owner: 'me',
        name: 'ВТБ 110 дней',
        debt: 99261.64,
        due_date: demoDate(25),
        grace_days: 110,
      },
    ],
    [
      'saveCard',
      {
        type: 'end_of_month_offset',
        owner: 'me',
        name: 'WB Кэш',
        debt: 96509.45,
        offset_days: 1,
        due_date: demoDate(20),
      },
    ],
    [
      'saveCard',
      {
        type: 'tranche_grace',
        owner: 'me',
        name: 'СберКарта 120 дней',
        debt: 147116.22,
        tranches: [
          { date: demoDate(28), amount: 36936.16 },
          { date: demoDate(58), amount: 66558.35 },
          { date: demoDate(88), amount: 43621.71 },
        ],
        min_payment_reminder_day: 27,
        min_payment_percent: 5,
        min_payment_min: 0,
      },
    ],
    [
      'saveCard',
      {
        type: 'installment_schedule',
        owner: 'me',
        name: 'Яндекс Сплит',
        debt: 128450,
        credit_limit: 250000,
        off_schedule_amount: 0,
        schedule: [
          { date: demoDate(3), amount: 26895.68 },
          { date: demoDate(18), amount: 17101.0 },
          { date: demoDate(33), amount: 20668.74 },
          { date: demoDate(48), amount: 18587.0 },
          { date: demoDate(63), amount: 15200.0 },
          { date: demoDate(78), amount: 14997.58 },
          { date: demoDate(93), amount: 15000.0 },
        ],
      },
    ],
    [
      'saveCard',
      {
        type: 'fixed_cycle',
        owner: 'me',
        name: 'Т-Банк Платинум',
        debt: 100000,
        statement_day: 10,
        due_day: 3,
        next_due_date: demoDate(35),
        statement_amount: 100000,
        current_amount: 0,
        last_statement_date: demoDate(-19),
      },
    ],
    [
      'saveSubscription',
      {
        name: 'Яндекс Плюс',
        amount: 399,
        currency: 'RUB',
        period: 'monthly',
        next_date: demoDate(3),
        remind_days: 3,
        owner: 'me',
        card_id: '1',
      },
    ],
    [
      'saveSubscription',
      {
        name: 'Кинопоиск',
        amount: 299,
        currency: 'RUB',
        period: 'monthly',
        next_date: demoDate(5),
        remind_days: 3,
        owner: 'me',
        card_id: '1',
      },
    ],
    [
      'saveSubscription',
      {
        name: 'Т-Банк Pro',
        amount: 199,
        currency: 'RUB',
        period: 'monthly',
        next_date: demoDate(8),
        remind_days: 3,
        owner: 'me',
        card_id: '6',
      },
    ],
    [
      'saveSubscription',
      {
        name: 'ChatGPT Plus',
        amount: 20,
        currency: 'USD',
        period: 'monthly',
        next_date: demoDate(12),
        remind_days: 3,
        owner: 'me',
        card_id: '2',
      },
    ],
    [
      'saveSubscription',
      {
        name: 'Google One',
        amount: 2.99,
        currency: 'USD',
        period: 'monthly',
        next_date: demoDate(15),
        remind_days: 3,
        owner: 'me',
        card_id: '3',
      },
    ],
    [
      'saveSubscription',
      {
        name: 'Касперский',
        amount: 1199,
        currency: 'RUB',
        period: 'yearly',
        next_date: demoDate(820),
        remind_days: 3,
        owner: 'me',
      },
    ],
    [
      'saveTransaction',
      {
        type: 'income',
        amount: 185000,
        currency: 'RUB',
        category: 'Зарплата',
        merchant: 'ООО «Вектор»',
        note: 'Зарплата за месяц',
        date: demoDate(-5),
        account_id: 1,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'income',
        amount: 3250,
        currency: 'RUB',
        category: 'Кэшбэк и проценты',
        merchant: 'Банк',
        note: 'Проценты на остаток',
        date: demoDate(-4),
        account_id: 2,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 6540,
        currency: 'RUB',
        category: 'Продукты',
        merchant: 'Пятёрочка',
        date: demoDate(-1),
        account_id: 1,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 1850,
        currency: 'RUB',
        category: 'Кафе и рестораны',
        merchant: 'Шоколадница',
        date: demoDate(-2),
        account_id: 1,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 890,
        currency: 'RUB',
        category: 'Транспорт',
        merchant: 'Яндекс Go',
        date: demoDate(-3),
        account_id: 1,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 4500,
        currency: 'RUB',
        category: 'Дом и ЖКХ',
        merchant: 'Мосэнерго',
        date: demoDate(-5),
        account_id: 1,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 3400,
        currency: 'RUB',
        category: 'АЗС и авто',
        merchant: 'Лукойл',
        date: demoDate(-6),
        card_id: 1,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 5290,
        currency: 'RUB',
        category: 'Маркетплейсы',
        merchant: 'Wildberries',
        date: demoDate(-7),
        card_id: 3,
      },
    ],
    [
      'saveTransaction',
      {
        type: 'expense',
        amount: 1290,
        currency: 'RUB',
        category: 'Кафе и рестораны',
        merchant: 'Кофемания',
        date: demoDate(-2),
        card_id: 1,
      },
    ],
  ];
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (err) {
      /* сервер ещё стартует */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Локальный сервер не запустился: ' + url);
}

function ensureDistBuilt() {
  const index = path.join(ROOT, 'dist-pwa', 'index.html');
  if (fs.existsSync(index)) return;
  console.log('dist-pwa не найден — собираю PWA...');
  const res = spawnSync(process.execPath, ['scripts/build-pwa.mjs'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (res.status !== 0) throw new Error('Не удалось собрать dist-pwa');
}

async function expectCount(page, selector, expected) {
  const count = await page.locator(selector).count();
  if (count !== expected) {
    throw new Error(`Ожидалось элементов ${selector}: ${expected}, найдено ${count}`);
  }
}

async function unlockIfNeeded(page) {
  const gate = page.locator('#vault-pass');
  if (await gate.isVisible().catch(() => false)) {
    await gate.fill(PASSPHRASE);
    await page.click('[data-action="vault-unlock"]');
  }
  await page.waitForSelector('.payments-topbar', { timeout: 25000 });
}

async function scrollViewTo(page, selector, offset = 0) {
  await page.evaluate(
    function (arg) {
      const view = document.getElementById('view');
      const el = document.querySelector(arg.selector);
      if (!view || !el) return;
      const top = el.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop;
      view.scrollTop = Math.max(0, top - arg.offset);
    },
    { selector: selector, offset: offset },
  );
  await page.waitForTimeout(350);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildCollageHtml(sceneInfo, frames) {
  const columns = frames.length >= 3 ? 3 : frames.length === 2 ? 2 : 1;
  const width = columns === 3 ? 1900 : columns === 2 ? 1360 : 820;
  const cardsHtml = frames
    .map(function (frame, idx) {
      const dataUrl =
        'data:image/png;base64,' + fs.readFileSync(frame.file).toString('base64');
      return (
        '<figure class="shot-card">' +
        '<div class="shot-frame"><img src="' +
        dataUrl +
        '" alt="' +
        escapeHtml(frame.heading) +
        '"></div>' +
        '<figcaption><span class="num">' +
        String(idx + 1).padStart(2, '0') +
        '</span><div><h2>' +
        escapeHtml(frame.heading) +
        '</h2><p>' +
        escapeHtml(frame.caption) +
        '</p></div></figcaption>' +
        '</figure>'
      );
    })
    .join('');
  return (
    '<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>' +
    '*{box-sizing:border-box}html,body{margin:0;padding:0;background:#080c16}' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#f4f5f7}' +
    '.collage{width:' +
    width +
    'px;padding:66px 68px 54px;background:' +
    'radial-gradient(1100px 540px at 10% -10%, rgba(43,217,194,.16), transparent 62%),' +
    'radial-gradient(980px 520px at 100% 0%, rgba(240,138,75,.14), transparent 58%),' +
    'linear-gradient(145deg,#090e1b 0%,#111a2e 46%,#0b1120 100%);}' +
    '.hero{display:flex;align-items:flex-end;justify-content:space-between;gap:32px;margin-bottom:42px}' +
    '.hero-main{min-width:0}' +
    '.eyebrow{display:inline-flex;align-items:center;padding:8px 15px;border-radius:999px;' +
    'border:1px solid rgba(43,217,194,.35);background:rgba(43,217,194,.10);color:#8af5e6;' +
    'font-size:18px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}' +
    'h1{margin:16px 0 10px;font-size:60px;line-height:1.02;letter-spacing:-.035em;color:#fff;font-weight:800}' +
    '.hero p{margin:0;max-width:1180px;color:#9aa9bb;font-size:24px;line-height:1.38}' +
    '.version-chip{flex:0 0 auto;padding:12px 20px;border-radius:16px;border:1px solid rgba(255,255,255,.13);' +
    'background:rgba(22,33,56,.78);color:#f4f5f7;font-size:22px;font-weight:750;white-space:nowrap}' +
    '.grid{display:grid;grid-template-columns:repeat(' +
    columns +
    ',minmax(0,1fr));gap:30px;align-items:start}' +
    '.shot-card{margin:0;padding:16px;border-radius:28px;' +
    'background:linear-gradient(180deg,rgba(22,33,56,.97),rgba(13,19,34,.97));' +
    'border:1px solid rgba(255,255,255,.12);box-shadow:0 26px 64px rgba(0,0,0,.42)}' +
    '.shot-frame{border-radius:20px;overflow:hidden;border:1px solid rgba(255,255,255,.10);background:#0d1322}' +
    '.shot-frame img{display:block;width:100%;height:auto}' +
    'figcaption{display:flex;gap:14px;align-items:flex-start;padding:18px 6px 4px}' +
    '.num{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:42px;height:42px;' +
    'border-radius:13px;background:rgba(43,217,194,.13);border:1px solid rgba(43,217,194,.34);' +
    'color:#8af5e6;font-size:17px;font-weight:800}' +
    'figcaption h2{margin:0 0 6px;font-size:25px;line-height:1.15;color:#f4f5f7;font-weight:760}' +
    'figcaption p{margin:0;color:#aab7c8;font-size:18px;line-height:1.4}' +
    'footer{display:flex;justify-content:space-between;gap:24px;margin-top:36px;padding-top:22px;' +
    'border-top:1px solid rgba(255,255,255,.10);color:#7d8da3;font-size:17px}' +
    '</style></head><body><div class="collage">' +
    '<header class="hero"><div class="hero-main"><div class="eyebrow">Круглик · обновление</div>' +
    '<h1>' +
    escapeHtml(title) +
    '</h1><p>' +
    escapeHtml(sceneInfo.subtitle) +
    '</p></div><div class="version-chip">v' +
    escapeHtml(version) +
    '</div></header>' +
    '<main class="grid">' +
    cardsHtml +
    '</main>' +
    '<footer><span>Круглик · личный финансовый учёт</span>' +
    '<span>Telegram Mini App · PWA · Android</span></footer>' +
    '</div></body></html>'
  );
}

async function renderCollage(browser, sceneInfo, frames, targetPath) {
  const columns = frames.length >= 3 ? 3 : frames.length === 2 ? 2 : 1;
  const width = columns === 3 ? 1900 : columns === 2 ? 1360 : 820;
  const context = await browser.newContext({
    viewport: { width: width, height: 1200 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    locale: 'ru-RU',
  });
  const page = await context.newPage();
  try {
    await page.setContent(buildCollageHtml(sceneInfo, frames), { waitUntil: 'load' });
    await page.evaluate(async function () {
      const images = Array.from(document.images);
      await Promise.all(
        images.map(function (img) {
          if (img.complete) return Promise.resolve();
          return new Promise(function (resolve) {
            img.onload = resolve;
            img.onerror = resolve;
          });
        }),
      );
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
    });
    const height = await page.evaluate(function () {
      return Math.ceil(document.documentElement.scrollHeight);
    });
    await page.setViewportSize({ width: width, height: height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: targetPath, type: 'png', fullPage: true });
  } finally {
    await context.close();
  }
}

async function main() {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.mkdirSync(framesDir, { recursive: true });
  ensureDistBuilt();

  const port = await findFreePort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(
    process.execPath,
    ['scripts/serve-pwa.mjs', '--port', String(port), '--dir', 'dist-pwa'],
    { cwd: ROOT, stdio: 'ignore' },
  );
  let browser = null;
  try {
    await waitForServer(`${base}/index.html`);
    browser = await chromium.launch({
      args: ['--lang=ru-RU', '--force-color-profile=srgb'],
      env: { ...process.env, LANG: 'ru_RU.UTF-8', LANGUAGE: 'ru_RU:ru' },
    });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      colorScheme: 'dark',
      locale: 'ru-RU',
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    });
    await context.route('https://telegram.org/**', (route) => route.abort());
    await context.route('https://cloud-api.yandex.net/**', (route) => route.abort());
    await context.route('https://*.disk.yandex.ru/**', (route) => route.abort());
    await context.route('https://disk.yandex.ru/**', (route) => route.abort());
    await context.addInitScript(function () {
      try {
        localStorage.setItem('cardminder_onboarding_seen_v1', '1');
        localStorage.setItem('cardminder_theme', 'dark');
      } catch (err) {
        /* noop */
      }
      // Фоновая автосинхронизация не должна сбрасывать dirty-флаг на демо-стенде.
      let backendValue = null;
      try {
        Object.defineProperty(window, 'CardMinderBackend', {
          configurable: true,
          get: function () {
            return backendValue;
          },
          set: function (value) {
            backendValue = value;
            const offline = async function () {
              const error = new Error('Нет связи с Яндексом');
              error.code = 'NETWORK';
              throw error;
            };
            if (value && value.sync && typeof value.sync.now === 'function') {
              value.sync.now = offline;
            }
            if (
              value &&
              value.telegramBridge &&
              typeof value.telegramBridge.now === 'function'
            ) {
              value.telegramBridge.now = offline;
            }
          },
        });
      } catch (err) {
        /* noop */
      }
    });

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => {
      pageErrors.push(String(err && err.message ? err.message : err));
    });

    await page.goto(base + '/', { waitUntil: 'load' });
    await page.waitForSelector('#vault-pass', { timeout: 25000 });
    await page.fill('#vault-pass', PASSPHRASE);
    await page.fill('#vault-pass2', PASSPHRASE);
    await page.click('[data-action="vault-create"]');
    await page.waitForSelector('[data-action="add-card"]', { timeout: 25000 });

    const seed = buildDemoSeed();
    const seedErrors = await page.evaluate(async function (calls) {
      const errors = [];
      for (const [name, payload] of calls) {
        try {
          await window.CardMinderBackend.invoke(name, payload);
        } catch (err) {
          errors.push(name + ': ' + (err && err.message ? err.message : String(err)));
        }
      }
      return errors;
    }, seed);
    if (seedErrors.length) {
      throw new Error('Не удалось загрузить демо-данные: ' + seedErrors.join('; '));
    }

    if (scene === 'sync') {
      await page.evaluate(async function () {
        await window.CardMinderBackend.sync.setToken({
          token: 'demo-release-token',
          validate: false,
        });
        localStorage.setItem('cardminder_sync_dirty_v1', '1');
        localStorage.setItem(
          'cardminder_sync_last_at_v1',
          new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        );
      });
    }

    await page.reload({ waitUntil: 'load' });
    await unlockIfNeeded(page);
    await page.waitForSelector('.card-name', { timeout: 25000 });
    const theme = await page.evaluate(function () {
      return document.documentElement.dataset.theme || '';
    });
    if (theme !== 'dark') {
      throw new Error('Не удалось принудительно включить тёмную тему (theme=' + theme + ')');
    }

    const captured = new Map();
    async function shootFrame(key, waitMs = 320) {
      await page.waitForTimeout(waitMs);
      const file = path.join(framesDir, key + '.png');
      await page.screenshot({ path: file, type: 'png', fullPage: false });
      captured.set(key, file);
      console.log('кадр:', path.relative(ROOT, file));
    }

    if (scene === 'sync') {
      await page.waitForFunction(
        function () {
          const btn = document.getElementById('sync-btn');
          return Boolean(btn && btn.classList.contains('has-dirty'));
        },
        null,
        { timeout: 15000 },
      );
      const dotColor = await page.locator('.sync-dirty-dot').evaluate(function (el) {
        return getComputedStyle(el).backgroundColor;
      });
      if (dotColor !== 'rgb(240, 138, 75)') {
        throw new Error('Ожидался цвет индикатора #f08a4b, получен ' + dotColor);
      }
      await shootFrame('01-sync-header');

      await page.evaluate(function () {
        window.CardMinderBackend.telegramBridge.now = async function () {
          return { ok: true, status: 'up_to_date', last_synced_at: new Date().toISOString() };
        };
        window.CardMinderBackend.sync.now = async function (input) {
          if (input && input.conflictChoice === 'upload') {
            return {
              ok: true,
              status: 'conflict_resolved_upload',
              last_synced_at: new Date().toISOString(),
            };
          }
          return {
            ok: true,
            status: 'conflict',
            local: { cards: 6, updated_at: '2026-12-29T15:42:00.000Z' },
            remote: {
              cards: 6,
              updated_at: '2026-12-29T14:30:00.000Z',
              size: 48210,
              md5: 'demo-conflict-md5',
            },
          };
        };
      });
      await page.click('#sync-btn');
      const modal = page.locator('#modal-root .modal');
      await modal.waitFor({ state: 'visible', timeout: 15000 });
      const conflictColors = await page.evaluate(function () {
        const newer = document.querySelector(
          '[data-modal-action="sync-conflict-upload"].sync-choice-newer',
        );
        const older = document.querySelector(
          '[data-modal-action="sync-conflict-download"].sync-choice-older',
        );
        return {
          newer: newer ? getComputedStyle(newer).backgroundColor : '',
          older: older ? getComputedStyle(older).backgroundColor : '',
        };
      });
      if (conflictColors.newer !== 'rgb(52, 199, 123)') {
        throw new Error(
          'Ожидался зелёный цвет свежей версии #34c77b, получен ' + conflictColors.newer,
        );
      }
      if (conflictColors.older !== 'rgb(240, 138, 75)') {
        throw new Error(
          'Ожидался оранжевый цвет старой версии #f08a4b, получен ' + conflictColors.older,
        );
      }
      await shootFrame('02-sync-conflict', 420);
      await modal.locator('.modal-close').click();
      await page.waitForTimeout(250);

      await page.evaluate(function () {
        window.CardMinderBackend.sync.now = async function () {
          return { ok: true, status: 'uploaded', last_synced_at: new Date().toISOString() };
        };
      });
      await page.click('#sync-btn');
      await page.waitForFunction(
        function () {
          const toast = document.getElementById('toast');
          return Boolean(
            toast &&
              toast.classList.contains('show') &&
              /Синхронизация завершена/.test(toast.textContent || ''),
          );
        },
        null,
        { timeout: 15000 },
      );
      await shootFrame('03-sync-success', 100);
    } else if (scene === 'subscriptions') {
      await page.click('[data-tab="analytics"]');
      await page.waitForSelector('#subscriptions-section', { timeout: 15000 });
      await scrollViewTo(page, '#subscriptions-section', 8);
      const headOk = await page.evaluate(function () {
        const section = document.getElementById('subscriptions-section');
        const text = section ? section.textContent || '' : '';
        const sortBtn = section && section.querySelector('[data-action="toggle-subscriptions-sort"]');
        const addBtn = section && section.querySelector('[data-action="add-subscription"]');
        return Boolean(
          section &&
            text.includes('В год') &&
            text.includes('В среднем в месяц') &&
            text.includes('Ближайшее списание') &&
            sortBtn &&
            /По дате/.test(sortBtn.textContent || '') &&
            addBtn,
        );
      });
      if (!headOk) {
        throw new Error('В блоке подписок не найдены сводка, сортировка или кнопка «+ Подписка»');
      }
      await shootFrame('01-subs-metrics');

      await page.evaluate(function () {
        const view = document.getElementById('view');
        const block = view && view.querySelector('.subscription-long-term');
        if (!view || !block) return;
        const top =
          block.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop;
        view.scrollTop = Math.max(0, top - 10);
      });
      await page.waitForTimeout(260);
      const longOk = await page.evaluate(function () {
        const card = Array.from(document.querySelectorAll('.subscription-item')).find(function (el) {
          return (el.textContent || '').includes('Касперский');
        });
        if (!card) return false;
        const text = card.textContent || '';
        return Boolean(
          text.includes('Оплачено надолго') &&
            text.includes('Следующее списание:') &&
            text.includes('₽/год') &&
            card.querySelector('.subscription-menu-btn'),
        );
      });
      if (!longOk) {
        throw new Error('Карточка долгой подписки: нет полной даты/бейджа/кнопки меню •••');
      }
      await shootFrame('02-subs-long', 320);

      await page.click('[data-action="toggle-subscriptions-sort"]');
      await page.waitForFunction(
        function () {
          const btn = document.querySelector('[data-action="toggle-subscriptions-sort"]');
          return Boolean(btn && /По сумме/.test(btn.textContent || ''));
        },
        null,
        { timeout: 5000 },
      );
      await scrollViewTo(page, '#subscriptions-section', 8);
      const firstCard = page.locator('#subscriptions-section .subscription-item').first();
      await firstCard.locator('.subscription-menu-btn').click();
      await page.waitForSelector('#subscriptions-section .subscription-menu:not(.hidden)', {
        timeout: 5000,
      });
      await shootFrame('03-subs-sort-menu', 320);
    } else if (scene === 'quick-actions') {
      await page.click('[data-tab="operations"]');
      await page.waitForSelector('#view .quick-actions', { timeout: 15000 });
      await expectCount(page, '#view .quick-action-btn', 3);

      // 1. Десктопная верхняя панель: три цветные кнопки справа в одной строке с месяцем.
      await page.setViewportSize({ width: 1100, height: 640 });
      await page.waitForTimeout(350);
      await page.evaluate(function () {
        const view = document.getElementById('view');
        if (view) view.scrollTop = 0;
      });
      await page.waitForTimeout(180);
      const desktopLayout = await page.evaluate(function () {
        const topbar = document.querySelector('#view .money-topbar');
        const nav = topbar && topbar.querySelector('.month-nav');
        const qa = topbar && topbar.querySelector('.quick-actions');
        if (!topbar || !nav || !qa) return null;
        const tb = topbar.getBoundingClientRect();
        const nr = nav.getBoundingClientRect();
        const qr = qa.getBoundingClientRect();
        const colors = Array.from(qa.querySelectorAll('.quick-action-btn')).map(function (btn) {
          const cs = getComputedStyle(btn);
          return cs.backgroundColor + '|' + cs.color;
        });
        return {
          sameRow: qr.left > nr.right && qr.top < nr.bottom && qr.bottom > nr.top,
          rightAligned: Math.abs(qr.right - tb.right) <= 2,
          colors: colors,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      if (
        !desktopLayout ||
        !desktopLayout.sameRow ||
        !desktopLayout.rightAligned ||
        desktopLayout.overflow > 1
      ) {
        throw new Error(
          'Десктопная панель быстрых действий: ' + JSON.stringify(desktopLayout),
        );
      }
      if (new Set(desktopLayout.colors).size !== 3) {
        throw new Error('У кнопок быстрых действий должны быть три разных акцента');
      }
      await shootFrame('01-quick-desktop', 320);

      // 2. Смартфон 390×844: компактная сетка из трёх равных кнопок под выбором месяца.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(350);
      await page.evaluate(function () {
        const view = document.getElementById('view');
        if (view) view.scrollTop = 0;
      });
      await page.waitForTimeout(180);
      const mobileLayout = await page.evaluate(function () {
        const topbar = document.querySelector('#view .money-topbar');
        const nav = topbar && topbar.querySelector('.month-nav');
        const qa = topbar && topbar.querySelector('.quick-actions');
        if (!topbar || !nav || !qa) return null;
        const nr = nav.getBoundingClientRect();
        const qr = qa.getBoundingClientRect();
        const cs = getComputedStyle(qa);
        const rects = Array.from(qa.querySelectorAll('.quick-action-btn')).map(function (btn) {
          const r = btn.getBoundingClientRect();
          return {
            top: r.top,
            width: r.width,
            clipped: btn.scrollWidth > btn.clientWidth + 1,
          };
        });
        return {
          display: cs.display,
          columns: cs.gridTemplateColumns.split(' ').filter(Boolean).length,
          belowMonth: qr.top >= nr.bottom - 1,
          sameWidth: Math.abs(qr.width - topbar.getBoundingClientRect().width) <= 2,
          rects: rects,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      if (
        !mobileLayout ||
        mobileLayout.display !== 'grid' ||
        mobileLayout.columns !== 3 ||
        !mobileLayout.belowMonth ||
        !mobileLayout.sameWidth ||
        mobileLayout.overflow > 1 ||
        mobileLayout.rects.some(function (r) {
          return r.clipped;
        })
      ) {
        throw new Error(
          'Мобильная сетка быстрых действий: ' + JSON.stringify(mobileLayout),
        );
      }
      await shootFrame('02-quick-mobile', 320);

      // 3. Форма перевода: тип предвыбран, сумма в фокусе.
      await page.click('#view .quick-action-transfer');
      await page.waitForSelector('#transaction-form', { timeout: 15000 });
      const transferState = await page.evaluate(function () {
        const type = document.querySelector('#tx-type');
        const toField = document.querySelector('#tx-to-field');
        const amount = document.querySelector('#tx-amount');
        return {
          type: type ? type.value : '',
          toVisible: Boolean(toField && !toField.classList.contains('hidden')),
          focusedId: document.activeElement ? document.activeElement.id : '',
          amountId: amount ? amount.id : '',
        };
      });
      if (
        transferState.type !== 'transfer' ||
        !transferState.toVisible ||
        transferState.focusedId !== transferState.amountId
      ) {
        throw new Error('Форма перевода открылась не в том режиме: ' + JSON.stringify(transferState));
      }
      await page.fill('#tx-amount', '15000');
      const toOption = await page.locator('#tx-to option[value="account:2"]').count();
      if (toOption > 0) await page.selectOption('#tx-to', 'account:2');
      await shootFrame('03-quick-transfer-form', 320);
    } else if (scene === 'cards') {
      await page.evaluate(function () {
        const view = document.getElementById('view');
        if (view) view.scrollTop = 0;
      });
      await shootFrame('01-cards');
    } else if (scene === 'analytics') {
      await page.click('[data-tab="analytics"]');
      await page.waitForSelector('#subscriptions-section', { timeout: 15000 });
      await shootFrame('01-analytics');
    }

    const sceneInfo = SCENE_META[scene];
    const frames = sceneInfo.frames.map(function (meta) {
      const file = captured.get(meta.key);
      if (!file || !fs.existsSync(file)) {
        throw new Error('Кадр не снят: ' + meta.key);
      }
      return { ...meta, file };
    });
    await renderCollage(browser, sceneInfo, frames, outPath);
    console.log('коллаж:', path.relative(ROOT, outPath));
    if (pageErrors.length) {
      throw new Error('Ошибки страницы: ' + pageErrors.join('; '));
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill('SIGTERM');
  }
}

main().catch(function (err) {
  console.error('Ошибка release-screenshots:', err && err.message ? err.message : err);
  process.exit(1);
});
