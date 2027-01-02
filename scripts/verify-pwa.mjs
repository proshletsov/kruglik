// Публичная проверка исходников Круглик (PWA + Android + общее ядро).
// Запуск: node scripts/verify-pwa.mjs (входит в npm run check:pwa).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { finalizeHtmlCsp } from './csp-finalize.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

let failed = 0;
const checks = [];
function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail: detail || 'OK' });
  } catch (err) {
    failed++;
    checks.push({ name, ok: false, detail: err && err.message ? err.message : String(err) });
  }
}
function assert(cond, message) {
  if (!cond) throw new Error(message);
}
function read(rel) {
  const full = path.join(ROOT, rel);
  assert(fs.existsSync(full), `нет файла ${rel}`);
  return fs.readFileSync(full, 'utf8');
}
// Исходники UI в собранном виде (webapp/app.js минифицируется и теряет имена) —
// проверки на наличие фич идут по читаемому исходнику.
function readAppSrc() {
  return [
    'webapp/src/main.js',
    'webapp/src/app-runtime.js',
    'webapp/src/card-modals.js',
  'webapp/src/money-modals.js',
  'webapp/src/settings-modals.js',
    'webapp/src/settings-modals.js',
    'webapp/src/money-modals.js',
    'webapp/src/constants.js',
    'webapp/src/color.js',
    'webapp/src/format.js',
    'webapp/src/format-ui.js',
    'webapp/src/theme.js',
    'webapp/src/apk-update.js',
    'webapp/src/payment-preview.js',
    'webapp/src/yandex-sync.js',
    'webapp/src/receipts-ui.js',
    'webapp/src/handlers.js',
    'webapp/src/vault-ui.js',
    'webapp/src/render-cards.js',
    'webapp/src/render-operations.js',
    'webapp/src/render-settings.js',
    'webapp/src/debug.js',
    'webapp/src/telegram.js',
    'webapp/src/reminders.js',
    'webapp/src/subscriptions.js',
  ]
    .map((rel) => read(rel))
    .join('\n');
}
function pngSize(rel) {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  assert(buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG', `${rel}: не PNG`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const PUBLIC_FILES = [
  'package.json',
  'README.md',
  '.gitignore',
  '.github/workflows/deploy-pages.yml',
  '.github/workflows/release-apk.yml',
  'webapp/index.html',
  'webapp/style.css',
  'webapp/app.js',
  'webapp/style.min.css',
  'webapp/src/main.js',
  'webapp/src/app-runtime.js',
  'webapp/src/card-modals.js',
  'webapp/src/constants.js',
  'webapp/src/color.js',
  'webapp/src/format.js',
  'webapp/src/format-ui.js',
  'webapp/src/theme.js',
  'webapp/src/apk-update.js',
  'webapp/src/payment-preview.js',
  'webapp/src/yandex-sync.js',
  'webapp/src/receipts-ui.js',
  'webapp/src/handlers.js',
  'webapp/src/vault-ui.js',
  'webapp/src/render-cards.js',
  'webapp/src/render-operations.js',
  'webapp/src/render-settings.js',
  'webapp/src/debug.js',
  'webapp/src/telegram.js',
  'webapp/src/reminders.js',
  'webapp/src/subscriptions.js',
  'webapp/manifest.webmanifest',
  'webapp/pwa-register.js',
  'webapp/sw.template.js',
  'webapp/icons/apple-touch-icon.png',
  'webapp/icons/icon-192.png',
  'webapp/icons/icon-512.png',
  'webapp/icons/icon-maskable-512.png',
  'scripts/build-pwa.mjs',
  'scripts/deploy-tgcloud.mjs',
  'scripts/build-app.mjs',
  'scripts/build-offline-bundle.mjs',
  'scripts/build-apk.sh',
  'scripts/serve-pwa.mjs',
  'scripts/test-device-unlock.mjs',
  'scripts/test-format.mjs',
  'scripts/test-initdata.mjs',
  'scripts/test-reminders.mjs',
  'scripts/test-webpush.mjs',
  'scripts/test-templates.mjs',
  'scripts/test-subscriptions.mjs',
  'scripts/test-picker.mjs',
  'scripts/test-tariffs.mjs',
  'scripts/test-telegram-env.mjs',
  'scripts/mock-loader.mjs',
  'scripts/mock-sdk.mjs',
  'scripts/mock-config.mjs',
  'scripts/mock-seed.mjs',
  'scripts/test-ics.mjs',
  'scripts/test-offline.mjs',
  'scripts/test-owners.mjs',
  'scripts/test-pwa.mjs',
  'scripts/test-sync.mjs',
  'scripts/test-security.mjs',
  'scripts/csp-finalize.mjs',
  'cf-webpush-proxy/worker.js',
  'cf-webpush-proxy/wrangler.toml',
  'cf-webpush-proxy/README.md',
  'scripts/release-screenshots.mjs',
  'scripts/publish-release.mjs',
  'scripts/test-vault.mjs',
  'scripts/verify-pwa.mjs',
  'tests/e2e.spec.mjs',
  'playwright.config.mjs',
  'standalone/device-unlock.js',
  'standalone/local-backend-entry.js',
  'standalone/local-config.js',
  'standalone/local-seed.js',
  'standalone/local-sdk.js',
  'standalone/vault-crypto.js',
  'standalone/yandex-sync.js',
  'standalone/exports.js',
  'standalone/telegram-bridge.js',
  'tgcloud/lib/access.js',
  'tgcloud/lib/backup-sync.js',
  'tgcloud/lib/cards.js',
  'tgcloud/lib/cbr.js',
  'tgcloud/lib/dates.js',
  'tgcloud/lib/format.js',
  'tgcloud/lib/http.js',
  'tgcloud/lib/ics.js',
  'tgcloud/lib/initdata.js',
  'tgcloud/lib/ledger.js',
  'tgcloud/lib/money.js',
  'tgcloud/lib/notify.js',
  'tgcloud/lib/owners.js',
  'tgcloud/lib/picker.js',
  'tgcloud/lib/posting.js',
  'tgcloud/lib/receipt-qr.js',
  'tgcloud/lib/receipts.js',
  'tgcloud/lib/reminders-store.js',
  'tgcloud/lib/webpush.js',
  'tgcloud/lib/webpush-store.js',
  'tgcloud/lib/webpush-cron.js',
  'tgcloud/lib/store.js',
  'tgcloud/lib/tariffs.js',
  'tgcloud/lib/yandex-backup.js',
  'tgcloud/endpoints/addSpending.js',
  'tgcloud/endpoints/advanceSubscription.js',
  'tgcloud/endpoints/deleteAccount.js',
  'tgcloud/endpoints/deleteCard.js',
  'tgcloud/endpoints/deleteSubscription.js',
  'tgcloud/endpoints/deleteTransaction.js',
  'tgcloud/endpoints/exportData.js',
  'tgcloud/endpoints/exportIcs.js',
  'tgcloud/endpoints/fetchReceiptDetails.js',
  'tgcloud/endpoints/getCbrRates.js',
  'tgcloud/endpoints/getState.js',
  'tgcloud/endpoints/getTransactionsMonth.js',
  'tgcloud/endpoints/importData.js',
  'tgcloud/endpoints/payCard.js',
  'tgcloud/endpoints/quickEdit.js',
  'tgcloud/endpoints/reconcileSplit.js',
  'tgcloud/endpoints/reminders.js',
  'tgcloud/endpoints/saveAccount.js',
  'tgcloud/endpoints/saveCard.js',
  'tgcloud/endpoints/saveOwners.js',
  'tgcloud/endpoints/saveSettings.js',
  'tgcloud/endpoints/saveSubscription.js',
  'tgcloud/endpoints/saveTransaction.js',
  'tgcloud/endpoints/syncBackupToYandex.js',
  'tgcloud/endpoints/syncYandexBackup.js',
  'tgcloud/endpoints/testNotify.js',
  'tgcloud/endpoints/undoPayment.js',
  'tgcloud/endpoints/updateTransactionReceipt.js',
  'tgcloud/endpoints/webpush.js',
  'android/AndroidManifest.xml',
  'android/java/com/cardminder/app/BootReceiver.java',
  'android/java/com/cardminder/app/LocalNotificationReceiver.java',
  'android/java/com/cardminder/app/LocalNotificationScheduler.java',
  'android/java/com/cardminder/app/LocalStore.java',
  'android/java/com/cardminder/app/MainActivity.java',
  'android/java/com/cardminder/app/PollScheduler.java',
  'android/java/com/cardminder/app/WebBridge.java',
  'android/java/com/cardminder/app/YandexOAuthActivity.java',
  'android/res/mipmap-anydpi-v26/ic_launcher.xml',
  'android/res/drawable-nodpi/ic_launcher_foreground.png',
  'android/res/values/colors.xml',
  'android/res/drawable/ic_notification.xml',
  'android/res/values/strings.xml',
  'android/res/values/styles.xml',
];

check('Ключевые файлы PWA/Android/ядра', () => {
  for (const rel of PUBLIC_FILES) read(rel);
  return `${PUBLIC_FILES.length} файлов на месте`;
});

check('manifest.webmanifest: относительные пути для подпапки Pages', () => {
  const manifest = JSON.parse(read('webapp/manifest.webmanifest'));
  assert(manifest.version === '2.6.3', 'manifest.webmanifest: version должна быть 2.6.3');
  assert(manifest.start_url === './', 'start_url должен быть "./"');
  assert(manifest.scope === './', 'scope должен быть "./"');
  assert(manifest.id === './', 'id должен быть "./"');
  assert(manifest.display === 'standalone', 'display должен быть standalone');
  const sizes = new Set();
  for (const icon of manifest.icons || []) {
    assert(typeof icon.src === 'string' && icon.src.startsWith('./'), `иконка не относительная: ${icon.src}`);
    assert(icon.type === 'image/png', `неверный тип иконки: ${icon.src}`);
    sizes.add(icon.sizes);
  }
  assert(sizes.has('192x192') && sizes.has('512x512'), 'нет иконок 192/512');
  assert((manifest.icons || []).some((i) => i.purpose === 'maskable'), 'нет maskable-иконки');
  return `иконок: ${(manifest.icons || []).length}, start_url=./, scope=./, display=standalone`;
});

check('Иконки PNG (размеры и apple-touch-icon)', () => {
  const expected = {
    'webapp/icons/apple-touch-icon.png': 180,
    'webapp/icons/icon-192.png': 192,
    'webapp/icons/icon-512.png': 512,
    'webapp/icons/icon-maskable-512.png': 512,
  };
  for (const [rel, size] of Object.entries(expected)) {
    const s = pngSize(rel);
    assert(s.width === size && s.height === size, `${rel}: ${s.width}x${s.height}, ожидалось ${size}`);
  }
  return '180/192/512/512 OK';
});

check('Версия релиза 2.6.3 согласована', () => {
  const pkg = JSON.parse(read('package.json'));
  assert(pkg.version === '2.6.3', 'package.json version должна быть 2.6.3');
  const lock = JSON.parse(read('package-lock.json'));
  assert(lock.version === '2.6.3' && lock.packages && lock.packages[''] && lock.packages[''].version === '2.6.3', 'package-lock.json version должна быть 2.6.3');
  const manifest = read('android/AndroidManifest.xml');
  assert(manifest.includes('android:versionCode="20603"') && manifest.includes('android:versionName="2.6.3"'), 'AndroidManifest.xml не обновлён до 2.6.3/20603');
  const constants = read('webapp/src/constants.js');
  assert(constants.includes("APP_VERSION = '2.6.3'"), 'constants.js: APP_VERSION должен быть 2.6.3');
  const main = read('webapp/src/main.js');
  assert(main.includes('APP_VERSION') && main.includes('Круглик'), 'main.js: экран «О приложении» должен использовать APP_VERSION');
  const entry = read('standalone/local-backend-entry.js');
  assert(entry.includes("version: '2.6.3'"), 'local-backend-entry.js: version должен быть 2.6.3');
  return 'package.json, package-lock.json, AndroidManifest.xml, constants.js, main.js и local-backend-entry.js — 2.6.3 / 20603';
});

check('Операции: три кнопки быстрого действия «Расход / Доход / Перевод»', () => {
  const main = readAppSrc();
  for (const marker of [
    'renderQuickActionsHtml',
    'quick-actions',
    'quick-action-btn',
    'quick-action-expense',
    'quick-action-income',
    'quick-action-transfer',
    'data-type="expense"',
    'data-type="income"',
    'data-type="transfer"',
    '− Расход',
    '+ Доход',
    ' Перевод</button>',
    'focusAmount: true',
    'const requestedType =',
    'amountInput.focus()',
  ]) {
    assert(main.includes(marker), `main.js: нет быстрых действий ${marker}`);
  }
  assert(!main.includes('>+ Операция<'), 'main.js: осталась старая кнопка «+ Операция»');
  assert(
    main.includes("renderMonthNav('operations', month) +\n      renderQuickActionsHtml()") &&
      main.includes("renderMonthNav('analytics', month) +\n      renderQuickActionsHtml()"),
    'main.js: три кнопки не встроены в шапки «Операции» и «Аналитика»',
  );
  const css = read('webapp/style.css');
  for (const marker of [
    '.quick-actions',
    '.quick-action-btn',
    '.quick-action-expense',
    '.quick-action-income',
    '.quick-action-transfer',
    'grid-template-columns: repeat(3, 1fr)',
    '@media (max-width: 759px)',
  ]) {
    assert(css.includes(marker), `style.css: нет стилей быстрых действий ${marker}`);
  }
  return 'три кнопки, предвыбор типа, автофокус суммы, адаптив и цвета для двух тем';
});

check('Android: двухшаговое обновление APK (allowlist, провайдер, SHA-256, UI)', () => {
  const manifest = read('android/AndroidManifest.xml');
  assert(
    manifest.includes('<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />'),
    'AndroidManifest.xml: нет REQUEST_INSTALL_PACKAGES',
  );
  assert(
    manifest.includes('android:name=".UpdateFileProvider"') &&
      manifest.includes('android:authorities="com.cardminder.app.fileprovider"') &&
      manifest.includes('android:exported="false"') &&
      manifest.includes('android:grantUriPermissions="true"') &&
      manifest.includes('android:resource="@xml/file_paths"'),
    'AndroidManifest.xml: нет read-only FileProvider для updates/',
  );
  const filePaths = read('android/res/xml/file_paths.xml');
  assert(
    filePaths.includes('<cache-path') && filePaths.includes('path="updates/"'),
    'file_paths.xml: нет cache-path updates/',
  );
  const webBridge = read('android/java/com/cardminder/app/WebBridge.java');
  assert(
    webBridge.includes('@JavascriptInterface') &&
      /public void installApkUpdate\(String apkUrl, String sha256Url\)/.test(webBridge),
    'WebBridge.java: нет installApkUpdate(apkUrl, sha256Url)',
  );
  assert(
    webBridge.includes('https://github.com/proshletsov/kruglik/releases/download/') &&
      webBridge.includes('Kruglik.apk') &&
      webBridge.includes('Kruglik.apk.sha256') &&
      webBridge.includes('isAllowedReleaseUrl') &&
      webBridge.includes('isTrustedPage()') &&
      webBridge.includes('"github.com".equalsIgnoreCase(uri.getHost())') &&
      webBridge.includes('uri.getUserInfo() != null'),
    'WebBridge.java: нет строгого allowlist URL и проверки origin',
  );
  const updater = read('android/java/com/cardminder/app/ApkUpdater.java');
  assert(
    updater.includes('MessageDigest.getInstance("SHA-256")') &&
      updater.includes('MessageDigest.isEqual') &&
      updater.includes('MAX_SHA_BYTES = 1024L') &&
      updater.includes('MAX_APK_BYTES = 50L * 1024L * 1024L') &&
      updater.includes('SHA_TIMEOUT_MS = 10_000') &&
      updater.includes('APK_TIMEOUT_MS = 60_000'),
    'ApkUpdater.java: нет SHA-256, лимитов размера или таймаутов',
  );
  assert(
    updater.includes('canRequestPackageInstalls()') &&
      updater.includes('Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES') &&
      updater.includes('Intent.ACTION_VIEW') &&
      updater.includes('application/vnd.android.package-archive') &&
      updater.includes('FLAG_GRANT_READ_URI_PERMISSION') &&
      updater.includes('UpdateFileProvider.AUTHORITY'),
    'ApkUpdater.java: нет разрешения установки/системного установщика',
  );
  const provider = read('android/java/com/cardminder/app/UpdateFileProvider.java');
  assert(
    provider.includes('extends ContentProvider') &&
      provider.includes('ParcelFileDescriptor.MODE_READ_ONLY') &&
      provider.includes('getCacheDir()') &&
      provider.includes('"r".equals(mode)'),
    'UpdateFileProvider.java: нет read-only ContentProvider для cacheDir/updates',
  );
  const main = read('webapp/src/main.js');
  const apkUpdate = read('webapp/src/apk-update.js');
  const apkSource = main + '\n' + apkUpdate;
  assert(
    main.includes("from './apk-update.js'") &&
      apkUpdate.includes('createApkUpdateController') &&
      apkSource.includes('window.CardMinderAndroid') &&
      apkSource.includes('Проверить обновления') &&
      apkSource.includes('Установить обновление') &&
      apkSource.includes('Установлена актуальная версия (') &&
      apkSource.includes('__onApkUpdateProgress') &&
      apkSource.includes('compareSemver') &&
      apkSource.includes('ANDROID_UPDATE_TIMEOUT_MS = 8000') &&
      apkSource.includes('https://api.github.com/repos/proshletsov/kruglik/releases/latest') &&
      apkSource.includes('check-android-update') &&
      apkSource.includes('install-android-update'),
    'webapp/src/apk-update.js: нет двухшагового UI обновления APK',
  );
  const cspPwa = finalizeHtmlCsp(read('webapp/index.html'), { connectUrls: [] });
  const cspApk = finalizeHtmlCsp(read('webapp/index.html'), { connectUrls: [], noTelegram: true });
  assert(!/connect-src[^;]*https:\/\/api\.github\.com/.test(cspPwa), 'CSP PWA: api.github.com запрещён');
  assert(/connect-src[^;]*https:\/\/api\.github\.com/.test(cspApk), 'CSP APK: api.github.com разрешён');
  return 'REQUEST_INSTALL_PACKAGES + UpdateFileProvider + allowlist + SHA-256 + двухшаговый UI; CSP api.github.com только в APK';
});

check('SW-шаблон и PWA-регистрация', () => {
  const sw = read('webapp/sw.template.js');
  assert(sw.includes('__CACHE_VERSION__') && sw.includes('__PRECACHE__'), 'нет плейсхолдеров сборки');
  assert(sw.includes('skipWaiting') && sw.includes('clients.claim'), 'нет активации новой версии');
  assert(
    sw.includes('precacheAll') &&
      !sw.includes('cache.addAll(') &&
      sw.includes('new URL(url, base)') &&
      sw.includes('cache.put(new Request(absolute)'),
    'SW: precache должен быть по абсолютным URL и без all-or-nothing cache.addAll',
  );
  assert(
    sw.includes("req.mode === 'navigate'") &&
      sw.includes("req.destination === 'document'") &&
      sw.includes('ignoreSearch: true') &&
      sw.includes('matchCachedIndex') &&
      sw.includes('redirected') &&
      sw.includes('Response.error()'),
    'SW: нет безопасного cache-first/fallback навигации при redirect/ошибке fetch',
  );
  const navStart = sw.indexOf('async function handleNavigate');
  const navEnd = sw.indexOf('async function handleAsset');
  assert(
    navStart >= 0 && navEnd > navStart && !sw.slice(navStart, navEnd).includes('return Response.error'),
    'SW: handleNavigate не должен пробрасывать Response.error() (ERR_FAILED)',
  );
  const reg = read('webapp/pwa-register.js');
  assert(reg.includes("register('./sw.js'") && reg.includes("scope: './'"), 'SW регистрируется не относительно');
  assert(reg.includes('updateViaCache') && reg.includes('controllerchange'), 'нет авто-обновления SW');
  assert(reg.includes('startRegistration') && reg.includes('navigator.onLine'), 'SW регистрация не ранняя/без онлайн-проверки');
  assert(
    reg.includes('tgWebAppPlatform=tdesktop') &&
      reg.includes('tdesktop') &&
      reg.includes('unregister'),
    'pwa-register.js: нет отказа/снятия SW в Telegram Desktop',
  );
  assert(
    reg.includes('isOwnRegistration') &&
      reg.includes('filter(isOwnRegistration)') &&
      reg.includes('ownScope'),
    'pwa-register.js: снятие SW должно быть ограничено своим scope/URL',
  );
  const html = read('webapp/index.html');
  assert(html.includes('viewport-fit=cover'), 'index.html: нет viewport-fit=cover для iOS');
  assert(
    html.includes('hasLaunchData') &&
      html.includes('s.async = true') &&
      html.includes('CARDMINDER_TG_SCRIPT') &&
      !html.includes('document.write'),
    'index.html: telegram-web-app.js должен грузиться асинхронно и только при Telegram-контексте',
  );
  assert(
    html.includes('CARDMINDER_PWA') && html.includes('CardMinderAndroid'),
    'index.html: нет PWA/Android-исключения для офлайн-режима',
  );
  assert(
    html.includes('TelegramWebviewProxy'),
    'index.html: нет загрузки скрипта при iOS-мосте TelegramWebviewProxy',
  );
  return 'шаблон SW, регистрация, viewport-fit=cover и безопасный Telegram-загрузчик на месте';
});

check('Шаблоны карт, унифицированные типы и cash_allowance', () => {
  const constants = read('webapp/src/constants.js');
  for (const label of [
    'Альфа-Банк · 100 дней',
    'ВТБ · 110 дней',
    'Сбер · 120 дней',
    'Газпромбанк · 180 дней',
    'Райффайзенбанк · 110 дней',
    'Росбанк · 120 на ВСЁ',
    'ОТП Банк · 120 дней',
    'Почта Банк · Вездедоход',
    'МКБ · Можно больше',
    'МТС Банк · МТС Деньги',
    'Совкомбанк · Халва',
    'Ozon · Рассрочка',
    'Порублю · М.Видео / Эльдорадо',
    'WB Кошелёк / Сбер Фикс',
  ]) {
    assert(constants.includes(label), `constants.js: нет шаблона ${label}`);
  }
  for (const marker of [
    'tranche_monthly',
    'end_of_month',
    'cash_allowance',
    'first_month_limit',
    'reset_type',
    'allowed_channels',
    'CASH_ALLOWANCE_LIMIT_PRESETS',
    '50 000 ₽ (База)',
    '100 000 ₽ (Pro)',
    '200 000 ₽ (Premium)',
    'installment_rule',
    'grace_cycles',
    'grace_start_day',
  ]) {
    assert(constants.includes(marker), `constants.js: нет поля/типа ${marker}`);
  }
  const cards = read('tgcloud/lib/cards.js');
  for (const marker of [
    'tranche_monthly',
    'end_of_month',
    'fixedCycleGraceDue',
    'floatingGraceDueFrom',
    'monthlyTrancheDueDate',
    'buildInstallmentSchedule',
    'cashAllowanceView',
    'cash_allowance_remaining',
    'cash_allowance_exceeded',
    'operation_type',
    'grace_extension_days',
    'grace_extension_cost',
    'grace_extension_enabled',
    'base_due_date',
    'isGraceExtensionEnabled',
  ]) {
    assert(cards.includes(marker), `cards.js: нет логики ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'renderCashAllowanceFields',
    'cash_monthly_limit',
    'cash_first_month_limit',
    'cash_reset_type',
    'cash_allowed_channels',
    'CASH_ALLOWANCE_LIMIT_PRESETS',
    'cash-limit-chip',
    'cash-limit-chips',
    'grace_extension_days',
    'grace_extension_cost',
    'grace_extension_enabled',
    'grace-extension-note',
    'Включено платное продление',
    'operation_type',
    'cash-allowance-note',
    'installment_interval',
  ]) {
    assert(main.includes(marker), `main.js: нет UI cash_allowance/шаблонов ${marker}`);
  }
  const css = read('webapp/style.css');
  assert(css.includes('.cash-allowance-note.danger'), 'style.css: нет стиля предупреждения лимита');
  assert(
    css.includes('.cash-limit-chip') && css.includes('.grace-extension-note'),
    'style.css: нет стилей чипов лимита/продления грейса',
  );
  return 'шаблоны (14+), новые типы, поля и UI cash_allowance на месте';
});

check('Поиск и фильтр шаблонов карт в модалке «Добавить карту»', () => {
  const constants = read('webapp/src/constants.js');
  for (const marker of [
    'normalizeTemplateSearch',
    'TEMPLATE_GROUPS',
    'filterCardTemplates',
    'Кредитки',
    'Рассрочки и BNPL',
    'тинькофф',
    'вайлдберриз',
    'мвидео',
    'эльдорадо',
    'гпб',
    'райф',
  ]) {
    assert(constants.includes(marker), `constants.js: нет поиска/фильтра шаблонов ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'template-search',
    'Поиск банка или шаблона…',
    'template-chips',
    'template-chip',
    'renderTemplateList',
    'set-template-group',
    'clear-template-search',
    'reset-template-filter',
    'template-empty',
    'Ничего не найдено',
    'Сбросить фильтр',
    "state.templateQuery = ''",
    "state.templateGroup = 'all'",
    'handleModalInput',
  ]) {
    assert(main.includes(marker), `main.js: нет UI поиска/фильтра шаблонов ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.template-search-input',
    '.template-search-clear',
    '.template-chips',
    '.template-chip.active',
    '.template-empty',
    '.modal-actions.single',
    'var(--accent-soft)',
    'var(--border-strong)',
  ]) {
    assert(css.includes(marker), `style.css: нет стилей поиска/фильтра шаблонов ${marker}`);
  }
  return 'поиск по label/hint/синонимам, чипы Кредитки/Рассрочки, пустое состояние и стили на месте';
});

check('Telegram Mini App окружение и уведомления', () => {
  const telegram = read('webapp/src/telegram.js');
  assert(
    telegram.includes('is-tg-miniapp') &&
      telegram.includes('applyTelegramMiniAppUi') &&
      telegram.includes('--tg-viewport-safe-area-inset-') &&
      telegram.includes('BackButton') &&
      telegram.includes('initData'),
    'telegram.js: нет is-tg-miniapp/safe-area/BackButton/initData',
  );
  assert(
    telegram.includes('hasIosTelegramBridge') &&
      telegram.includes('TelegramWebviewProxy'),
    'telegram.js: нет iOS-моста TelegramWebviewProxy',
  );
  const main = readAppSrc();
  assert(
    main.includes('waitForTelegramScript') &&
      main.includes('getInitData') &&
      main.includes('handleTelegramBack') &&
      main.includes('queueTelegramNotifications'),
    'main.js: нет интеграции Telegram-окружения/BackButton/напоминаний',
  );
  assert(
    main.includes('tgWebAppPlatform=tdesktop') &&
      main.includes('unregisterServiceWorkersForDesktop') &&
      main.includes('getRegistrations') &&
      main.includes('unregister'),
    'main.js: нет снятия Service Worker в Telegram Desktop',
  );
  assert(
    main.includes('tg-notify-toggle') &&
      main.includes('tg-notify-test') &&
      main.includes('Уведомления в Telegram') &&
      main.includes('Проверить уведомление'),
    'main.js: нет переключателя/кнопки проверки уведомлений',
  );
  assert(
    main.includes('isTelegramMiniApp(tg)') &&
      main.includes("APP_MODE = 'telegram'") &&
      main.includes("APP_MODE = 'local'") &&
      main.includes('isTelegramWebViewWithoutInitData'),
    'main.js: нет выбора облачного/локального режима по Telegram-контексту',
  );
  const reminders = read('webapp/src/reminders.js');
  assert(
    reminders.includes('text/plain') &&
      reminders.includes('Круглик: приближается плановая дата платежа') &&
      reminders.includes('buildNeutralReminders') &&
      reminders.includes('initData'),
    'reminders.js: нет обезличенного текста/simple-request text/plain/initData',
  );
  const css = read('webapp/style.css');
  assert(
    css.includes('body.is-tg-miniapp') &&
      css.includes('--tg-viewport-safe-area-inset-top') &&
      css.includes('--tg-viewport-safe-area-inset-bottom'),
    'style.css: нет is-tg-miniapp/safe-area переменных Telegram',
  );
  const initdata = read('tgcloud/lib/initdata.js');
  assert(
    initdata.includes('WebAppData') &&
      initdata.includes('auth_date') &&
      initdata.includes('bad_signature') &&
      initdata.includes('maxAgeSec'),
    'initdata.js: нет HMAC-SHA256 проверки initData/свежести',
  );
  const store = read('tgcloud/lib/reminders-store.js');
  assert(
    store.includes('cardminder:reminders:') &&
      store.includes('NEUTRAL_REMINDER_TEXT') &&
      store.includes('replaceUserReminders') &&
      store.includes('MAX_REMINDERS_PER_USER'),
    'reminders-store.js: нет per-user replace-all хранилища',
  );
  const endpoint = read('tgcloud/endpoints/reminders.js');
  assert(
    endpoint.includes('verifyTelegramInitData') &&
      endpoint.includes('parseReminderInput') &&
      endpoint.includes('replaceUserReminders') &&
      endpoint.includes('test === true') &&
      endpoint.includes('NOTIFY_TOKEN'),
    'reminders endpoint: нет проверки initData/парсинга text/plain/replace-all',
  );
  return 'telegram.js, is-tg-miniapp, safe-area, BackButton, initData, reminders endpoint/store OK';
});

check('Google Диск удалён: остались Яндекс Диск и локальный файл', () => {
  for (const rel of [
    'webapp/oauth-google.html',
    'standalone/google-drive.js',
    'tgcloud/lib/google-oauth.js',
    'tgcloud/endpoints/googleOAuth.js',
    'scripts/test-google-oauth.mjs',
    'scripts/test-google-drive.mjs',
  ]) {
    assert(!fs.existsSync(path.join(ROOT, rel)), `файл Google Диска всё ещё существует: ${rel}`);
  }
  const app = readAppSrc();
  for (const marker of [
    'renderGoogleDriveHtml',
    'startGoogleOAuth',
    'googleOAuth',
    'googleDrive',
    'CARDMINDER_GOOGLE_CLIENT_ID',
    'oauth-google',
  ]) {
    assert(!app.includes(marker), `main/constants: остался маркер Google Диска ${marker}`);
  }
  const localSdk = read('standalone/local-sdk.js');
  assert(
    !/googleDrive|google-drive|GOOGLE_|googleapis/i.test(localSdk),
    'local-sdk.js: осталась интеграция Google Диска',
  );
  const entry = read('standalone/local-backend-entry.js');
  assert(!/googleDrive/i.test(entry), 'local-backend-entry.js: остался googleDrive');
  const index = read('webapp/index.html');
  assert(
    !/googleapis|accounts\.google\.com|CARDMINDER_GOOGLE/i.test(index),
    'index.html: остались Google-домены/ключи',
  );
  assert(
    index.includes('connect-src') && index.includes('cloud-api.yandex.net'),
    'index.html: нет CSP Яндекс Диска',
  );
  assert(app.includes('renderYandexSyncHtml') && app.includes('Яндекс Диск'), 'main.js: потерян UI Яндекс Диска');
  assert(
    app.includes('Резервная копия и перенос') && app.includes('export-backup-json'),
    'main.js: потерян локальный экспорт/импорт',
  );
  return 'Google Диск удалён, Яндекс Диск и локальный бэкап на месте';
});

check('Подписки и регулярные платежи: каталог, backend, UI и Zero-Knowledge', () => {
  const constants = read('webapp/src/constants.js');
  for (const marker of [
    'SUBSCRIPTION_TEMPLATES',
    'filterSubscriptionTemplates',
    'addMonthsClamped',
    'Яндекс Плюс',
    'СберПрайм',
    'Кинопоиск',
    'ChatGPT Plus',
    'Claude Pro',
    'Netflix',
    'VPN / Прокси',
    'OpenCode Go',
    'Google Gemini',
    'Газпром Бонус',
    'SUBSCRIPTION_CURRENCIES',
  ]) {
    assert(constants.includes(marker), `constants.js: нет каталога подписок ${marker}`);
  }
  const cards = read('tgcloud/lib/cards.js');
  for (const marker of [
    'SUBSCRIPTION_PERIODS',
    'nextSubscriptionDate',
    'saveSubscription',
    'deleteSubscription',
    'advanceSubscription',
    'enrichSubscription',
    'computeSubscriptionSummary',
    'subscription_summary',
    'Окончание пробного периода подписки',
    'Списание за подписку',
    'INVALID_CURRENCY',
    'monthly_load_by_currency',
    'long_term_total_by_currency',
    'normalizeSubscriptionCardId',
    'INVALID_CARD_ID',
    'getUpcomingSubscriptionCharges',
    'subscriptions_need',
  ]) {
    assert(cards.includes(marker), `cards.js: нет логики подписок ${marker}`);
  }
  const store = read('tgcloud/lib/store.js');
  assert(
    store.includes('cardminder:subscriptions') && store.includes('mutateSubscriptions'),
    'store.js: нет KV-ключа/мутатора подписок',
  );
  const ics = read('tgcloud/lib/ics.js');
  assert(ics.includes('subscription:') && ics.includes('Подписка'), 'ics.js: нет событий подписок');
  for (const name of ['saveSubscription', 'deleteSubscription', 'advanceSubscription']) {
    const endpoint = read(`tgcloud/endpoints/${name}.js`);
    assert(
      endpoint.includes('assertOwner') && endpoint.includes(name),
      `endpoint ${name}: нет проверки владельца/вызова`,
    );
  }
  const entry = read('standalone/local-backend-entry.js');
  for (const marker of ['saveSubscription', 'deleteSubscription', 'advanceSubscription']) {
    assert(entry.includes(marker), `local-backend-entry: нет обработчика ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'renderSubscriptionsSection',
    'openSubscriptionPickerModal',
    'openSubscriptionEditModal',
    'subscription-search',
    'subscription-form',
    'Триал',
    'Оплачено надолго',
    'Следующее списание',
    'В среднем в месяц',
    'toggle-subscriptions-sort',
    'toggle-subscription-menu',
    'subscription-menu',
    'computeSubscriptionMetrics',
    'sortSubscriptionsForDisplay',
    'subscriptionMonthlyNote',
    'formatMonthlyCurrencyTotals',
    'subscription-monthly',
    'при оплате за год',
    'Долгосрочные в пересчёте',
    'subscription-remind-days',
    'saveSubscription',
    'deleteSubscription',
    'advanceSubscription',
    'Своя подписка',
    'sub-trial-1m',
    'sub-trial-3m',
    'sub-trial-custom',
    'set-payments-view',
    'payments-topbar',
    'payments-quick-btn',
    'cardminder_payments_view',
    'sub-currency-chip',
    'currency-chip',
    'subscription-currency',
    'formatCurrencyTotals',
    'formatCurrencyAmount',
    'subscription-card',
    'card_id: String(fd.get',
    'subscription-badge-card',
  ]) {
    assert(main.includes(marker), `main.js: нет UI подписок ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.subscriptions-section',
    '.subscription-badge-trial',
    '.subscription-badge-long',
    '.subscription-search-input',
    '.subscription-trial-box',
    '.subscription-long-term',
    '.payments-topbar',
    '.payments-view-switch',
    '.payments-view-btn',
    '.payments-quick-btn',
    '.currency-chip',
    '.currency-chips',
    '.subscription-badge-card',
    '.subscription-metrics',
    '.subscription-next-charge',
    '.subscription-monthly',
    '.subscription-menu-btn',
    '.subscriptions-sort-btn',
  ]) {
    assert(css.includes(marker), `style.css: нет стилей подписок ${marker}`);
  }
  return 'каталог/поиск, модель и endpoints подписок, UI, .ics и стили на месте';
});

check('Шапка: кнопка облачной синхронизации, dirty-индикатор и темы', () => {
  const html = read('webapp/index.html');
  assert(!html.includes('id="refresh-btn"'), 'index.html: старая кнопка обновления #refresh-btn не заменена');
  for (const marker of ['id="sync-btn"', 'sync-cloud-icon', 'sync-arrows', 'sync-dirty-dot']) {
    assert(html.includes(marker), `index.html: нет ${marker}`);
  }
  const main = readAppSrc();
  for (const marker of [
    'cardminder_sync_dirty_v1',
    'cardminder_sync_last_at_v1',
    'MUTATION_ENDPOINTS',
    'handleHeaderSyncClick',
    'syncYandexBackupNowAction',
    'runYandexSync',
    'markSyncDirty',
    'markSyncCompleted',
    'isCloudSyncConfigured',
    'syncLastAt',
    'cloudSyncBusy',
    'Синхронизация завершена',
    'Последняя синхронизация:',
    'Данные синхронизированы',
    'syncYandexBackupNowAction(null, undefined, { silent: true })',
    'saveCard: true',
    'deleteCard: true',
    'saveAccount: true',
    'deleteAccount: true',
    'saveTransaction: true',
    'deleteTransaction: true',
    'saveSubscription: true',
    'deleteSubscription: true',
    'saveOwners: true',
    'saveSettings: true',
    'importData: true',
    'undoPayment: true',
    'updateTransactionReceipt: true',
  ]) {
    assert(main.includes(marker), `main.js: нет логики кнопки синхронизации ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.sync-btn',
    '.sync-cloud-icon',
    '.sync-dirty-dot',
    '.sync-btn.has-dirty .sync-dirty-dot',
    '.sync-btn.is-loading .sync-arrows',
    '--sync-dot: #c78a5a',
    '--sync-dot: #b06a2e',
    '@keyframes sync-icon-rotate',
    'box-shadow: 0 0 0 2px var(--card)',
  ]) {
    assert(css.includes(marker), `style.css: нет стилей кнопки синхронизации ${marker}`);
  }
  return 'SVG-облако, dirty-ключ/мутации, загрузка и темы #c78a5a/#b06a2e на месте';
});

check('Промо-инструменты: генератор коллажа и публикатор релиза', () => {
  const shots = read('scripts/release-screenshots.mjs');
  for (const marker of [
    'deviceScaleFactor: 2',
    'cardminder_theme',
    'dark',
    '--scene',
    'notes/release-preview',
    'buildCollageHtml',
    'setContent',
    'sync-conflict-upload',
    'sync-conflict-download',
    'rgb(240, 138, 75)',
    'rgb(52, 199, 123)',
    'Синхронизация завершена',
    '02-subs-long',
    '03-subs-sort-menu',
    'Оплачено надолго',
    'Следующее списание',
    'По сумме',
  ]) {
    assert(shots.includes(marker), `release-screenshots: нет ${marker}`);
  }
  const publish = read('scripts/publish-release.mjs');
  for (const marker of [
    'TELEGRAM_CAPTION_LIMIT = 1024',
    '--publish',
    '--dry-run',
    '--text-file',
    '--media',
    '--version',
    'notes/.tg-test-session/.env',
    'StringSession',
    'send_file',
    'DRY-RUN OK',
  ]) {
    assert(publish.includes(marker), `publish-release: нет ${marker}`);
  }
  const pkg = JSON.parse(read('package.json'));
  assert(
    pkg.scripts['release:shots'] === 'node scripts/release-screenshots.mjs' &&
      pkg.scripts['release:publish'] === 'node scripts/publish-release.mjs',
    'package.json: неверные release:shots/release:publish',
  );
  const gitignore = read('.gitignore');
  assert(gitignore.includes('notes/release-preview/'), '.gitignore: нет notes/release-preview/');
  return 'release:shots, release:publish, коллаж и dry-run публикатор на месте';
});

check('Smart Card Picker, тарифы, комиссии и неустойка', () => {
  const picker = read('tgcloud/lib/picker.js');
  for (const marker of [
    'normalizeInterestRate',
    'normalizeGraceType',
    'normalizeFrozen',
    'calculateMissedGracePenalty',
    'rankCardsForPayment',
    'DEFAULT_INTEREST_RATE',
    'risk_gap',
    'profit',
    'graceExtensionDueDate',
    'calculateCarouselProfit',
    'resolveSubscriptionRubAmount',
    'getUpcomingSubscriptionCharges',
    'calculateCashCommission',
  ]) {
    assert(picker.includes(marker), `picker.js: нет ${marker}`);
  }
  const tariffs = read('tgcloud/lib/tariffs.js');
  for (const marker of [
    'CARD_TARIFFS',
    'detectBankKey',
    'resolveCardTariff',
    'calculateCashCommission',
    '58.99',
    '69.99',
    '49.8',
    '59.9',
    '5.9',
    '4.9',
    '590',
    '490',
    'freeLimit: 0',
    'freeLimit: 50000',
  ]) {
    assert(tariffs.includes(marker), `tariffs.js: нет ${marker}`);
  }
  const cards = read('tgcloud/lib/cards.js');
  for (const marker of [
    'computeSpendTodayPick',
    'pick_due_date',
    'pick_free_days',
    'grace_penalty',
    'interest_rate_purchase',
    'interest_rate_cash',
    'cash_fee_percent',
    'cash_fee_fixed',
    'cash_debt',
    'penalty_base',
    'daily_penalty',
    'overdue_penalty',
    'resolveCardTariff',
    'calculateCashCommission',
    'commission_amount',
    'total_amount',
    'grace_type',
    'is_frozen',
    'carousel_profit',
    'subscriptions_need',
    'getUpcomingSubscriptionCharges',
    "from './picker.js'",
  ]) {
    assert(cards.includes(marker), `cards.js: нет ${marker}`);
  }
  const notify = read('tgcloud/lib/notify.js');
  assert(
    notify.includes('Проценты без грейса (при мин. платеже)') &&
      notify.includes('card.grace_penalty'),
    'notify.js: нет строки «Проценты без грейса (при мин. платеже)»',
  );
  const main = readAppSrc();
  for (const marker of [
    'openPaymentPickerModal',
    'renderPaymentPickerResults',
    'rankCardsForPayment',
    'open-payment-picker',
    'picker-amount',
    'picker-chip',
    'picker-op',
    'select-picker-card',
    'Какой картой платить сегодня?',
    'Не подходят (',
    'Записать трату этой картой',
    'Профит на НС',
    'grace-penalty-note',
    'Проценты без грейса (при мин. платеже): ',
    'renderGracePenaltyFields',
    'interest_rate_purchase',
    'interest_rate_cash',
    'cash_fee_percent',
    'cash_fee_fixed',
    'Ставка на покупки после грейса (% годовых)',
    'Ставка на снятие наличных и переводы (% годовых)',
    'Комиссия за снятие/перевод, %',
    'Бесплатный лимит в месяц (₽)',
    'autoFillCardTariffFromName',
    'cardCommissionPreview',
    'syncSpendCommissionField',
    'syncTransactionCommissionField',
    'recalc-commission',
    'Комиссия банка: ',
    'Итого в долг пойдёт: ',
    'Покупка (в грейсе)',
    'Снятие наличных / Перевод',
    'penalty-warning',
    'Просрочка мин. платежа: неустойка 20% годовых',
    'передача в БКИ',
    'накоплено ',
    'grace_type',
    'is_frozen',
    'grace_extension_days',
    'grace_extension_cost',
    'grace_extension_enabled',
    'grace-extension-note',
    'graceExtensionDueDate',
    'isGraceExtensionEnabled',
    'Включено платное продление',
    ' при платном продлении',
    ' (до ',
    'calculateCarouselProfit',
    'carousel-profit-card',
    'Профит от карусели',
    'openSavingsRateModal',
    'save-savings-rate-modal',
    'savings-modal-rate',
    'savings-settings-card',
    'open-savings-rate-modal',
    'В грейсе: ',
    'До погашения: ',
    'Нажмите, чтобы изменить ставку',
    'savings-modal-head',
    'modal-savings',
    'база в грейсе',
  ]) {
    assert(main.includes(marker), `main.js: нет UI пикера/грейса ${marker}`);
  }
  const css = read('webapp/style.css');
  for (const marker of [
    '.payments-picker-btn',
    '.picker-chip',
    '.picker-segmented',
    '.picker-seg-btn',
    '.picker-card.top',
    '.picker-card-badge',
    '.picker-ineligible',
    '.grace-penalty-note',
    '.penalty-warning',
    '.penalty-warning.overdue',
    '.commission-field',
    '.commission-hint',
    '.carousel-profit-card',
    '.carousel-profit-value',
    '.carousel-profit-note',
    '.carousel-profit-hint',
    '.carousel-profit-breakdown',
    '.modal-savings',
  ]) {
    assert(css.includes(marker), `style.css: нет стиля пикера/грейса ${marker}`);
  }
  return 'tariffs.js, picker.js, cards.js, notify.js, main.js и style.css — тарифы, комиссии, проценты без грейса и неустойка на месте';
});

check('WebView 83: .app не зависит от CSS inset shorthand', () => {
  const css = read('webapp/style.css');
  const match = /\.app\s*\{[^}]*\}/.exec(css);
  assert(match, 'style.css: не найден блок .app');
  const block = match[0];
  for (const marker of [
    'position: fixed;',
    'top: 0;',
    'right: 0;',
    'bottom: 0;',
    'left: 0;',
  ]) {
    assert(block.includes(marker), `style.css: в .app нет ${marker}`);
  }
  assert(!/\binset\s*:/.test(css), 'style.css: остался inset shorthand (ломает WebView < 87)');
  const buildApp = read('scripts/build-app.mjs');
  assert(
    buildApp.includes("target: ['chrome83']") || buildApp.includes('target: ["chrome83"]'),
    'build-app.mjs: CSS-минификатор должен иметь target chrome83, иначе inset вернётся',
  );
  return '.app использует top/right/bottom/left, CSS-минификатор ориентирован на Chrome 83';
});

check('Модульность UI и дедупликация хелперов', () => {
  const buildApp = read('scripts/build-app.mjs');
  assert(buildApp.includes("'webapp', 'src', 'main.js'"), 'build-app не собирает src/main.js');
  assert(buildApp.includes('format:') && buildApp.includes("'iife'"), 'build-app не делает IIFE-бандл');
  assert(buildApp.includes('minify: true'), 'build-app не минифицирует app.js');
  assert(buildApp.includes('style.min.css'), 'build-app не минифицирует style.css');
  const main = read('webapp/src/main.js');
  const appRuntime = read('webapp/src/app-runtime.js');
  assert(
    main.includes("from './app-runtime.js'") &&
      appRuntime.includes('export function createAppRuntimeController') &&
      main.includes('ensureLocalBackend') &&
      appRuntime.includes('CARDMINDER_BACKEND_URL'),
    'app-runtime.js/main.js: нет lazy-загрузки backend или подключения runtime-контроллера',
  );
  const format = read('webapp/src/format.js');
  assert(
    format.includes("'../../tgcloud/lib/format.js'") && format.includes("'../../tgcloud/lib/dates.js'"),
    'format.js не реэкспортирует хелперы из ядра (дублирование)',
  );
  assert(format.includes('export function h(') && format.includes('export function raw('), 'format.js: нет h/raw (XSS-защита)');
  const debug = read('webapp/src/debug.js');
  assert(debug.includes('debugEnabled') && debug.includes('debugLog'), 'debug.js: нет debugEnabled/debugLog');
  const pwaBuild = read('scripts/build-pwa.mjs');
  assert(pwaBuild.includes('CARDMINDER_BACKEND_URL'), 'build-pwa не передаёт URL backend для lazy-загрузки');
  assert(
    pwaBuild.includes("from './build-app.mjs'") &&
      pwaBuild.includes('buildCss') &&
      pwaBuild.includes('buildJs'),
    'build-pwa не минифицирует app/style через esbuild в процессе сборки',
  );
  assert(
    !pwaBuild.includes("copyHashed('webapp/app.js'") &&
      !pwaBuild.includes("copyHashed('webapp/style.min.css'"),
    'build-pwa всё ещё копирует предсобранные app.js/style.min.css',
  );
  assert(pwaBuild.includes('defer'), 'build-pwa не подключает app/регистрацию SW с defer');
  const theme = read('webapp/src/theme.js');
  assert(
    theme.includes('export function createThemeController') &&
      main.includes("from './theme.js'"),
    'theme.js не выделен из main.js через createThemeController',
  );
  const paymentPreview = read('webapp/src/payment-preview.js');
  assert(
    paymentPreview.includes('export function createPaymentPreviewController') &&
      main.includes("from './payment-preview.js'"),
    'payment-preview.js не выделен из main.js через createPaymentPreviewController',
  );
  const yandexSync = read('webapp/src/yandex-sync.js');
  assert(
    yandexSync.includes('export function createYandexSyncController') &&
      main.includes("from './yandex-sync.js'"),
    'yandex-sync.js не выделен из main.js через createYandexSyncController',
  );
  const receiptsUi = read('webapp/src/receipts-ui.js');
  assert(
    receiptsUi.includes('export function createReceiptsUiController') &&
      main.includes("from './receipts-ui.js'"),
    'receipts-ui.js не выделен из main.js через createReceiptsUiController',
  );
  const handlers = read('webapp/src/handlers.js');
  assert(
    handlers.includes('export function createEventHandlersController') &&
      main.includes("from './handlers.js'"),
    'handlers.js не выделен из main.js через createEventHandlersController',
  );
  const vaultUi = read('webapp/src/vault-ui.js');
  assert(
    vaultUi.includes('export function createVaultUiController') &&
      main.includes("from './vault-ui.js'"),
    'vault-ui.js не выделен из main.js через createVaultUiController',
  );
  const apkBuild = read('scripts/build-apk.sh');
  assert(apkBuild.includes('CARDMINDER_BACKEND_URL') && apkBuild.includes('style.min.css'), 'build-apk не lazy-загружает backend/не берёт минифицированный CSS');
  return 'src-модули, esbuild-бандл+minify, единые хелперы ядра, debug-флаг, lazy-backend';
});

check('Скрипты сборки и публичные тесты', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const name of ['build:pwa', 'build:app', 'check:app', 'test:pwa', 'test:format', 'test:templates', 'test:subscriptions', 'test:vault', 'test:device', 'test:owners', 'test:sync', 'test:ics', 'verify:pwa', 'check:pwa', 'test:offline', 'test:e2e', 'lint', 'format', 'format:check', 'release:shots', 'release:publish']) {
    assert(pkg.scripts && pkg.scripts[name], `package.json: нет скрипта ${name}`);
  }
  const build = read('scripts/build-pwa.mjs');
  assert(build.includes('build-offline-bundle.mjs'), 'build-pwa не собирает backend.bundle.js');
  assert(build.includes('manifest.webmanifest') && build.includes('version.json'), 'build-pwa не копирует manifest/version');
  assert(build.includes('precacheUrls') && build.includes('buildServiceWorker'), 'build-pwa не генерирует precache SW');
  const app = readAppSrc();
  for (const marker of ['vaultSupport', 'vault-create', 'vault-unlock', 'vault-device-unlock', 'changePassphrase', 'lock-vault']) {
    assert(app.includes(marker), `app.js: нет UI-хука сейфа ${marker}`);
  }
  assert(app.includes('openVaultGate(false)'), 'app.js: «Заблокировать сейчас» не отключает авто-разблокировку по устройству');
  assert(!/icloud/i.test(app), 'UI: остались упоминания iCloud');
  assert(
    !app.includes("YANDEX_OAUTH_TOKEN_REDIRECT_URI = 'https://yandex.ru'"),
    'UI: OAuth redirect_uri всё ещё указывает на yandex.ru',
  );
  assert(
    !app.includes('Ежедневная проверка идёт в выбранное время МСК') &&
      !app.includes('Платежи: за 3/2/1 день и в день платежа;'),
    'UI: осталась старая склеенная формулировка расписания уведомлений',
  );
  assert(
    !app.includes('data-action="set-sync-mode"') &&
      !app.includes('sync-mode-switch') &&
      !app.includes('Облако Telegram + бэкапы в чат') &&
      !app.includes('Облако Telegram + автовыгрузка на Яндекс Диск'),
    'UI: остались старые кнопки выбора режима синхронизации',
  );
  assert(
    app.includes('Резервное копирование на Яндекс Диск, в Telegram и экспорт в файл доступны в «Настройках»'),
    'UI: «О приложении» не содержит актуальную формулировку резервного копирования',
  );
  for (const marker of [
    'navigator.share',
    'navigator.canShare',
    'openFileShareModal',
    'await deliverFile',
    'share-pending-file',
    'data:text/calendar;charset=utf-8,',
    'window.location.href = dataUrl',
    'iosCalendar: true',
    'allowShare: false',
    'ics-export-card',
    'Сохранить в календарь (.ics)',
    'Восстановить забытую парольную фразу невозможно',
    'Резервное копирование на Яндекс Диск, в Telegram и экспорт в файл доступны в «Настройках»',
    'Данные хранятся в облаке Telegram Mini App',
    'Ежедневный дайджест в выбранное время МСК: платежи по дате каждой карты (за ',
    "nowrapHtml('3/2/1/0 дн.')",
    'tg_auto_backup',
    'tg-auto-backup',
    'Автоматический бэкап в чат Telegram',
    'Резервная копия JSON приходит в чат с ботом по понедельникам в 11:00 МСК',
    'yandex_auto_upload',
    'yandex-auto-upload',
    'Автовыгрузка на Яндекс Диск',
    'Сервер бота автоматически сохраняет JSON-бэкап на Яндекс Диск (Приложения/CardMinder/backups/kruglik-tg-sync.json) при фоновом запуске и по кнопке',
    'Google Пароли',
    'ownersList',
    'openOwnersEditorModal',
    'confirmOwnerReassign',
    'saveOwners',
    'YANDEX_OAUTH_CLIENT_ID_DEFAULT',
    'fc908c9a6cb54b8bb14514c71d6025a4',
    "YANDEX_OAUTH_TOKEN_REDIRECT_URI = 'https://proshletsov.github.io/kruglik/'",
    'apply-yandex-manual-token',
    'history.replaceState',
    'response_type=token',
    'yandex-oauth',
    'yandex-sync-now',
    'telegramBridge',
    'sync-yandex-backup-now',
    'sync-yandex-backup-download',
    'sync-yandex-backup-upload',
    'syncYandexBackup',
    'yandex-logout',
    'logoutYandexFromUi',
    'Выйти из аккаунта Яндекса',
    'yandex-backups',
    'openYandexBackupsModal',
    'sync-restore-backup',
    'runYandexRestore',
    'openBackupExportModal',
    'export-backup-encrypted',
    'export-backup-json',
    'share-backup-encrypted',
    'share-backup-json',
    'shareBackupFile',
    'new File([jsonString], filename, { type: \'application/json\' })',
    "title: 'Круглик Backup'",
    'Сохранить в Файлы',
    'downloadEncryptedBackup',
    'JSON-файл содержит все карты, суммы и историю',
    'exportEncrypted',
    'importEncrypted',
    'handleEncryptedImport',
    'passphraseStrength',
    'updatePassphraseStrength',
    'AUTO_LOCK_BG_MS',
    'setupAutoLock',
    'maybeAutoSync',
    'YANDEX_OAUTH_STATE_KEY',
    'randomOAuthState',
    'android-biometric',
    'Восстановить из JSON / .enc',
    'openSyncConflictModal',
    'sync-passphrase-submit',
    'await syncLocalNotifications();',
    'vault-forgot',
    'showVaultRecoveryScreen',
    'vault-reset-do',
    'subscriptionStatsOf',
    'debt-subscriptions-stats',
    'debt-subscriptions-upcoming',
    'renderOperationsHtml',
    'renderAccountsHtml',
    'renderAnalyticsHtml',
    'openSecondaryMenuModal',
    'open-secondary',
    'add-transaction',
    'add-account',
    'account-primary',
    'is_primary_savings',
    'saveAccount',
    'deleteAccount',
    'saveTransaction',
    'deleteTransaction',
    'getTransactionsMonth',
    'data-month-target',
    'tx-source',
    'EXPENSE_CATEGORIES',
    'INCOME_CATEGORIES',
    'parseReceiptQr',
    'receipt-scan-camera',
    'receipt-parse-paste',
    'receipt-paste-clipboard',
    'receipt-pending-preview',
    'receipt-upload-photo',
    'receipt-show-photo',
    'receipt-load-details',
    'fetchReceiptDetails',
    'updateTransactionReceipt',
    'receipt_api_token',
    'CARDMINDER_QR_DECODER_URL',
    'CardMinderDecodeQr',
    'app:/receipts/',
    'Сканировать QR чека',
    'Прикрепить фото чека (Яндекс Диск)',
    'Проверка чеков',
    'renderPaymentsViewSwitch',
    'view-switch-bar',
    'renderIcsExportCard',
    'data-scope="cards"',
    'data-scope="subscriptions"',
    'icsScopeCounts',
    'applyStandaloneViewportHeight',
    'logout-cardminder',
    'openLogoutKruglikModal',
    'performLogoutKruglik',
    'Выйти из Круглика',
    'changePassphraseWithCurrentKey',
    'vault-set-new-submit',
    'Забыли парольную фразу?',
    'Сбросить локальный сейф',
    'syncBadgeInfo',
    'openNewDeviceRestoreModal',
    'maybeResumeNewDeviceRestore',
    'new-device-oauth',
    'NEW_DEVICE_OAUTH_FLAG',
    'navigator.share',
  ]) {
    assert(app.includes(marker), `app.js: нет UI-доработки ${marker}`);
  }
  const icsLib = read('tgcloud/lib/ics.js');
  assert(icsLib.includes('BEGIN:VALARM') && icsLib.includes('ACTION:DISPLAY'), 'ics.js: нет VALARM');
  assert(icsLib.includes('TRIGGER;VALUE=DATE-TIME:'), 'ics.js: нет абсолютного UTC-триггера');
  assert(
    icsLib.includes('filterIcsEvents') &&
      icsLib.includes('icsScopeCounts') &&
      icsLib.includes('normalizeIcsScope'),
    'ics.js: нет раздельного экспорта cards/subscriptions/all',
  );
  const styleCss = read('webapp/style.css');
  assert(
    app.includes("setProperty('--vv-offset-top', '0px')") &&
      app.includes("setProperty('--app-offset-top', '0px')") &&
      app.includes("modalClass: 'modal-picker'"),
    'main.js: нет фиксации шторок/visualViewport offsetTop',
  );
  assert(
    app.includes("setProperty('--vvh'") &&
      app.includes("setProperty('--vv-top'") &&
      app.includes('viewportStableHeight') &&
      app.includes('lockBodyScrollForModal') &&
      app.includes('modal-body'),
    'main.js: нет iOS visualViewport/body-lock/модального тела',
  );
  assert(
    styleCss.includes('--vvh') &&
      styleCss.includes('--vv-top') &&
      styleCss.includes('.modal-body') &&
      styleCss.includes('scroll-margin-bottom: 16px') &&
      styleCss.includes('max-height: calc(var(--vvh, 100dvh) - 16px)'),
    'style.css: нет iOS-верстки модалок (--vvh/--vv-top/modal-body)',
  );
  assert(
    !app.includes('openScreenDiagnosticsModal') && !app.includes('screen-diagnostics'),
    'main.js: диагностика экрана не удалена',
  );
  assert(
    styleCss.includes('.modal-picker') && styleCss.includes('overscroll-behavior: contain'),
    'style.css: нет modal-picker/contain-скролла',
  );
  assert(
    styleCss.includes('.ics-export-actions') && styleCss.includes('.subs-stats-grid'),
    'style.css: нет стилей экспорта .ics/статистики подписок',
  );
  for (const inset of [
    'safe-area-inset-top',
    'safe-area-inset-bottom',
    'safe-area-inset-left',
    'safe-area-inset-right',
  ]) {
    assert(styleCss.includes('env(' + inset + ')'), `style.css: нет env(${inset})`);
  }
  assert(
    styleCss.includes('(display-mode: standalone)') &&
      styleCss.includes('--app-height') &&
      !styleCss.includes('height: 100lvh'),
    'style.css: нет standalone --app-height (или остался height:100lvh)',
  );
  assert(
    styleCss.includes('--tap-size') &&
      styleCss.includes('min-height: var(--tap-size)') &&
      styleCss.includes('focus-visible'),
    'style.css: нет тап-таргетов 44px/focus-visible',
  );
  assert(
    styleCss.includes('orientation: landscape') &&
      styleCss.includes('--app-offset-top') &&
      styleCss.includes('--vv-height'),
    'style.css: нет ландшафта/учёта клавиатуры (--vv-height)',
  );
  const crypto = read('standalone/vault-crypto.js');
  assert(crypto.includes('cardminder-vault-v1') && crypto.includes('AES-256-GCM'), 'vault-crypto: нет формата/шифра');
  assert(crypto.includes('PBKDF2-SHA256') && crypto.includes('310000'), 'vault-crypto: нет PBKDF2 310000');
  assert(crypto.includes('deriveVaultKeyRaw') && crypto.includes('importVaultKey'), 'vault-crypto: нет raw-key API для устройства');
  const localSdk = read('standalone/local-sdk.js');
  assert(localSdk.includes('vault-crypto.js') && localSdk.includes('VAULT_LOCKED'), 'local-sdk не подключён к сейфу');
  assert(localSdk.includes('device-unlock.js') && localSdk.includes('unlockWithDevice'), 'local-sdk не подключён к быстрой разблокировке');
  const device = read('standalone/device-unlock.js');
  assert(device.includes('webauthn-prf') && device.includes('indexeddb-key') && device.includes('android-keystore'), 'device-unlock: нет методов разблокировки');
  assert(device.includes('vaultKeySave') && device.includes('vaultKeyLoad'), 'device-unlock: нет Android-моста');
  const yandex = read('standalone/yandex-sync.js');
  assert(yandex.includes('cloud-api.yandex.net') && yandex.includes('app:/vault.enc'), 'yandex-sync: нет API/пути сейфа');
  assert(yandex.includes('app:/backups') && yandex.includes('backupRemoteVault'), 'yandex-sync: нет бэкапов/ротации');
  assert(yandex.includes('fetchWithRetry'), 'yandex-sync: нет retry/backoff');
  assert(localSdk.includes('yandex-sync.js') && localSdk.includes('syncNow'), 'local-sdk: нет синхронизации Яндекс Диска');
  assert(localSdk.includes('importEncryptedVault') && localSdk.includes('VAULT_COOLDOWN'), 'local-sdk: нет импорта .enc/задержки попыток');
  assert(
    localSdk.includes('prepareNewDevice') &&
      localSdk.includes('restoreNewDevice') &&
      localSdk.includes('local_changed'),
    'local-sdk: нет восстановления на новом устройстве/индикатора изменений',
  );
  const mainActivity = read('android/java/com/cardminder/app/MainActivity.java');
  assert(mainActivity.includes('https://appassets.androidplatform.net'), 'MainActivity: нет secure origin для WebView');
  assert(mainActivity.includes('shouldInterceptRequest') && mainActivity.includes('getAssets().open'), 'MainActivity: нет раздачи assets по HTTPS-origin');
  assert(mainActivity.includes('startVaultKeyAuth') && mainActivity.includes('createConfirmDeviceCredentialIntent'), 'MainActivity: нет подтверждения личности для быстрого входа');
  const webBridge = read('android/java/com/cardminder/app/WebBridge.java');
  for (const m of ['vaultKeySave', 'vaultKeyLoad', 'vaultKeyAvailable', 'vaultKeyClear', 'vaultKeyAuthRequired', 'vaultKeyRequestAuth', 'AndroidKeyStore']) {
    assert(webBridge.includes(m), `WebBridge: нет ${m}`);
  }
  return 'build:pwa, test:pwa, test:vault, test:device, test:owners, test:sync, verify:pwa, check:pwa, test:offline; UI, крипто, owners, sync и platform-хуки на месте';
});

check('GitHub Actions: деплой только dist-pwa', () => {
  const wf = read('.github/workflows/deploy-pages.yml');
  assert(wf.includes('branches: [main]'), 'workflow не на main');
  assert(wf.includes('permissions:') && wf.includes('pages: write') && wf.includes('id-token: write'), 'нет прав Pages');
  assert(wf.includes('npm run check:pwa'), 'workflow не запускает публичные проверки');
  assert(wf.includes('scripts/build-pwa.mjs'), 'workflow не собирает PWA');
  assert(wf.includes('path: dist-pwa'), 'workflow деплоит не dist-pwa');
  assert(wf.includes('actions/checkout@v7'), 'checkout не обновлён до v7 (Node 24)');
  assert(wf.includes('actions/setup-node@v7'), 'setup-node не обновлён до v7 (Node 24)');
  assert(wf.includes('actions/configure-pages@v6'), 'configure-pages не обновлён до v6 (Node 24)');
  assert(wf.includes('actions/upload-pages-artifact@v5'), 'upload-pages-artifact не обновлён до v5');
  assert(wf.includes('actions/deploy-pages@v5'), 'deploy-pages не обновлён до v5 (Node 24)');
  assert(!/@v4\b/.test(wf) && !/configure-pages@v5/.test(wf) && !/upload-pages-artifact@v3/.test(wf), 'остались старые версии действий с Node 20');
  assert(!wf.includes('secrets.'), 'workflow не должен использовать secrets');
  return 'push в main → check:pwa → build-pwa → Pages(dist-pwa); действия на Node 24';
});

check('GitHub Actions: автосборка APK по тегу', () => {
  const wf = read('.github/workflows/release-apk.yml');
  assert(wf.includes("tags:") && wf.includes("'v*'"), 'нет триггера push тега v*');
  assert(wf.includes('workflow_dispatch'), 'нет ручного запуска workflow_dispatch');
  assert(wf.includes('permissions:') && wf.includes('contents: write'), 'нет прав на публикацию Release');
  assert(wf.includes('actions/checkout@v7') && wf.includes('actions/setup-node@v7') && wf.includes('actions/setup-java@v6'), 'действия не на Node 24');
  assert(wf.includes('npm run check:pwa') && wf.includes('bash scripts/build-apk.sh'), 'workflow не проверяет и не собирает APK');
  assert(wf.includes('APK_VERSION_NAME') && wf.includes('APK_VERSION_CODE'), 'workflow не передаёт версию из тега');
  assert(wf.includes('secrets.ANDROID_KEYSTORE_BASE64') && wf.includes('secrets.ANDROID_KEYSTORE_PASS'), 'не подписывает APK ключом из секретов');
  assert(wf.includes('gh release upload') && wf.includes('dist/Kruglik.apk'), 'APK не прикрепляется к GitHub Release');
  assert(
    wf.includes('dry_run') &&
      wf.includes('ALLOW_GENERATE_APK_KEY') &&
      wf.includes('exit 1') &&
      !wf.includes('APK будет подписан новым ключом'),
    'release-apk.yml: запрещён небезопасный fallback подписи новым ключом',
  );
  assert(wf.includes('--no-telegram') || read('scripts/build-apk.sh').includes('--no-telegram'), 'build-apk.sh: APK CSP без telegram.org');
  const build = read('scripts/build-apk.sh');
  assert(
    build.includes('APK_VERSION_NAME') &&
      build.includes('APK_VERSION_CODE') &&
      build.includes('--replace-version') &&
      build.includes('CARDMINDER_KEY_DIR'),
    'build-apk.sh не умеет версию из env/каталог ключа',
  );
  assert(
    build.includes('ALLOW_GENERATE_APK_KEY') &&
      build.includes('Verified using v3 scheme') &&
      !/умолчанию.*сгенериру/i.test(build),
    'build-apk.sh: нет обязательной проверки v3 и запрета автогенерации ключа',
  );
  return 'тег vX.Y[.Z] → check:pwa → APK с versionName/versionCode → Release (APK + sha256)';
});

check('.gitignore: секреты и legacy исключены', () => {
  const gi = read('.gitignore');
  for (const pattern of [
    'token.txt',
    '.env',
    '*.bak_*',
    'tgcloud/lib/config.js',
    'tgcloud/lib/seed.js',
    'tgcloud/handlers/',
    'tgcloud/tasks/',
    'standalone/server.js',
    'scripts/test-logic.mjs',
    'notes/',
    'dist-pwa/',
    '*.keystore',
    'android-keystore.pass',
  ]) {
    assert(gi.includes(pattern), `.gitignore: нет паттерна ${pattern}`);
  }
  return 'секреты, seed/config, legacy-бот/сервер и артефакты исключены';
});

check('Защитные meta-теги PWA (CSP и Referrer-Policy)', () => {
  const mainHtml = read('webapp/index.html');
  assert(
    /<meta\s+name="referrer"\s+content="no-referrer"/i.test(mainHtml),
    'webapp/index.html: нет meta referrer no-referrer',
  );
  assert(
    /http-equiv="Content-Security-Policy"/i.test(mainHtml),
    'webapp/index.html: нет meta Content-Security-Policy',
  );
  assert(
    !fs.existsSync(path.join(ROOT, 'webapp/oauth-google.html')),
    'webapp/oauth-google.html: удалённая страница всё ещё существует',
  );
  assert(
    /script-src[^;]*__CSP_SCRIPT_HASHES__/.test(mainHtml),
    'index.html: script-src должен подставлять sha256-хэши',
  );
  assert(
    !/script-src[^;]*'unsafe-inline'/.test(mainHtml) &&
      !/script-src[^;]*'unsafe-eval'/.test(mainHtml) &&
      /object-src 'none'/.test(mainHtml),
    'index.html: CSP без unsafe-inline/eval и с object-src none',
  );
  assert(
    /connect-src[^;]*https:\/\/\*\.disk\.yandex\.ru/.test(mainHtml) &&
      /connect-src[^;]*https:\/\/\*\.disk\.yandex\.net/.test(mainHtml) &&
      /connect-src[^;]*https:\/\/\*\.storage\.yandex\.net/.test(mainHtml) &&
      /connect-src[^;]*https:\/\/\*\.dst\.yandex\.net/.test(mainHtml),
    'index.html: CSP connect-src без хостов скачивания/загрузки/storage Яндекс Диска',
  );
  return 'referrer=no-referrer, CSP index hash-only';
});

check('Публичный приватный режим Telegram Mini App', () => {
  const src = readAppSrc();
  const app = read('webapp/app.js');
  for (const marker of [
    'cardminder_tg_local_mode_',
    'isTelegramLocalModePreferred',
    'isOwnerAccessDeniedError',
    'enterTelegramLocalMode',
    'privateModeBannerHtml',
    'Приватный режим:',
    'Проверить облачный доступ владельца',
    'openSafeSettingsModal',
    'openHelpModal',
    'performLocalReset',
    'openLocalResetConfirmModal',
  ]) {
    assert(src.includes(marker), `main.js: нет маркера приватного режима ${marker}`);
  }
  assert(
    app.includes('Проверить облачный доступ владельца') &&
      app.includes('Приватный режим:'),
    'app.js: нет UI приватного режима/проверки облака',
  );
  const getState = read('tgcloud/endpoints/getState.js');
  const access = read('tgcloud/lib/access.js');
  assert(
    getState.includes('assertOwner(ctx)') &&
      access.includes('code: \'FORBIDDEN\''),
    'getState/access: облако владельца по-прежнему закрыто assertOwner',
  );
  const style = read('webapp/style.css');
  assert(
    style.includes('.private-mode-banner') &&
      read('webapp/style.min.css').includes('private-mode-banner'),
    'style: нет стилей плашки приватного режима',
  );
  return 'флаг локального режима, плашка, меню и защита getState на месте';
});

check('Синтаксис публичных JS-файлов', () => {
  const files = PUBLIC_FILES.filter((rel) => rel.endsWith('.js') || rel.endsWith('.mjs'));
  for (const rel of files) {
    execFileSync(process.execPath, ['--check', rel], { stdio: 'pipe' });
  }
  return `node --check OK для ${files.length} файлов`;
});

check('Скан публичных файлов на секреты и реальные данные', () => {
  const patterns = [
    [new RegExp('tg' + 'cloud\\.ai', 'i'), 'внешний Telegram-адрес'],
    [new RegExp('cloud-' + 'backup', 'i'), 'путь к реальному бэкапу'],
    [/BEGIN (?:RSA |EC )?PRIVATE KEY/, 'приватный ключ'],
    [/\b192\.168\.\d{1,3}\.\d{1,3}\b/, 'внутренний IP'],
    [/\b\d{9,}\b/, '9+ значный идентификатор'],
    [new RegExp("['\"]client" + "_secret['\"]\\s*:", 'i'), 'JSON-поле client_secret'],
    [new RegExp("client" + "_secret\\s*[:=]\\s*['\"][A-Za-z0-9._-]{12,}['\"]", 'i'), 'присваивание client_secret'],
    [new RegExp('client' + '_secret_[A-Za-z0-9._-]+\\.json', 'i'), 'файл client_secret*.json'],
  ];
  const filesToScan = [];
  for (const rel of PUBLIC_FILES) {
    if (rel.endsWith('.png')) continue;
    if (fs.existsSync(path.join(ROOT, rel))) filesToScan.push(rel);
  }
  for (const dirRel of ['dist-pwa', 'android/build/assets/www']) {
    const full = path.join(ROOT, dirRel);
    if (!fs.existsSync(full)) continue;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const child = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(child);
        else if (/\.(?:html|css|js|mjs|json|txt|webmanifest)$/i.test(entry.name)) {
          filesToScan.push(path.relative(ROOT, child));
        }
      }
    };
    walk(full);
  }
  const hits = [];
  for (const rel of new Set(filesToScan)) {
    const text = read(rel);
    for (const [re, label] of patterns) {
      const scanText =
        label === '9+ значный идентификатор'
          ? text
              // Хеши ассетов (app/backend/style/pwa-register) могут состоять из одних цифр.
              .replace(/\b(?:app|backend|style|pwa-register|qr-decoder)\.[0-9a-f]{10}\.(?:js|css)\b/g, '')
          : text;
      if (re.test(scanText)) hits.push(`${rel}: ${label}`);
    }
  }
  assert(hits.length === 0, `найдено: ${hits.join('; ')}`);
  return `${new Set(filesToScan).size} публичных/собранных файлов чисто`;
});

for (const c of checks) {
  console.log(`${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`);
}
console.log(`\nИтого: ${checks.filter((c) => c.ok).length}/${checks.length} OK`);
if (failed > 0) process.exit(1);
