# Круглик (ранее CardMinder)

<p><img src="webapp/icons/icon-192.png" alt="Логотип Круглик" width="96" height="96" /></p>

Круглик (ранее CardMinder) — учёт беспроцентных периодов кредитных карт и «кредитной карусели», накопительных счетов (Кубышек), рассрочек, регулярных подписок и QR-чеков, а также финансовый трекер: счета, операции и переводы, доходы/расходы по категориям, аналитика и помесячная история. Доступен как Telegram Mini App, офлайн PWA и Android APK.

<p>
  <a href="https://github.com/proshletsov/kruglik/actions/workflows/deploy-pages.yml"><img src="https://github.com/proshletsov/kruglik/actions/workflows/deploy-pages.yml/badge.svg" alt="Deploy PWA to GitHub Pages"></a>
  <a href="https://github.com/proshletsov/kruglik/actions/workflows/release-apk.yml"><img src="https://github.com/proshletsov/kruglik/actions/workflows/release-apk.yml/badge.svg" alt="Build and publish APK"></a>
  <a href="https://github.com/proshletsov/kruglik/releases/latest"><img src="https://img.shields.io/github/v/release/proshletsov/kruglik?label=release&color=2e8b6a" alt="GitHub release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-2e8b6a.svg" alt="License: PolyForm Noncommercial 1.0.0"></a>
</p>

<table>
  <tr>
    <td align="center" width="50%"><img src="promo/screenshots/main-light.png" alt="Круглик: главный экран «Карты» в светлой теме" width="280"><br><b>Светлая тема</b><br><sub>Карты, «Профит от карусели» и грейс-линейка</sub></td>
    <td align="center" width="50%"><img src="promo/screenshots/main-dark.png" alt="Круглик: главный экран «Карты» в тёмной теме" width="280"><br><b>Тёмная тема</b><br><sub>Тот же экран в тёплой тёмной палитре</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="promo/screenshots/picker.png" alt="Круглик: Smart Card Picker" width="280"><br><b>Smart Card Picker</b><br><sub>Подбор карты для покупки, перевода или снятия наличных</sub></td>
    <td align="center" width="50%"><img src="promo/screenshots/operation-qr.png" alt="Круглик: сканер QR-чека в форме операции" width="280"><br><b>Сканер QR-чеков</b><br><sub>Распознавание чека ФНС в модалке «+ Операция»</sub></td>
  </tr>
</table>

Приложение работает **без собственного классического сервера**: данные хранятся на устройстве в зашифрованном сейфе. Облачный `tgcloud` используется для Telegram Mini App — проверки `initData`, облачного профиля в KV, Telegram-напоминаний и опциональной двусторонней синхронизации JSON-бэкапа `app:/backups/kruglik-tg-sync.json` на Яндекс Диске (в том числе с PWA/APK); зашифрованный сейф PWA/APK через `tgcloud` не проходит. Для автономных Web Push-уведомлений standalone PWA используется отдельный Cloudflare Worker `cf-webpush-proxy/` с KV и Cron Trigger — без обращения к `tgcloud` и Telegram-авторизации.

- **Android APK** — WebView + общее JS-ядро и офлайн-бэкенд (`backend.bundle.js`), локальные уведомления через `AlarmManager`. Актуальный APK публикуется в [GitHub Releases](https://github.com/proshletsov/kruglik/releases/latest) (последний релиз — `v2.6.3`).
- **PWA для iPhone** — та же статическая сборка `webapp/`, публикуется на GitHub Pages: `https://proshletsov.github.io/kruglik/`. В standalone-режиме с экрана «Домой» доступны Web Push-уведомления (также работают в standalone PWA на Android и десктопе).
- **Telegram Mini App** — открывается из бота, проверяет подпись `initData`; напоминания приходят в Telegram без токенов и Chat ID на устройстве.
- **Хранение и синхронизация** — локальный зашифрованный сейф (`cardminder-vault-v1`), синхронизация с Яндекс Диском и локальный экспорт/импорт файлов. В Telegram Mini App данные хранятся в облаке Telegram, а в «Настройки → Синхронизация и бэкапы» есть два независимых переключателя (их можно включать в любой комбинации): «Автоматический бэкап в чат Telegram» (`tg_auto_backup`, по умолчанию включён — JSON-бэкап приходит в чат по понедельникам в 11:00 МСК) и «Автовыгрузка на Яндекс Диск» (`yandex_auto_upload` — двусторонняя серверная синхронизация JSON-бэкапа в `app:/backups/kruglik-tg-sync.json` в задачах `runDaily`/`autoBackup` и по кнопке «Синхронизировать»; при выключении токен сохраняется). При наличии этого файла PWA/Android также обмениваются с ним данными при нажатии «Синхронизировать» — так один Яндекс-аккаунт синхронизирует PWA и Telegram Mini App. Для обратной совместимости поддерживается старое поле `yandex_backup_mode` (`telegram`/`yandex_disk`).
- **Владельцы карт** — редактируемый список категорий внутри сейфа (добавление, переименование, удаление с переносом карт).

## Возможности

### Карты, лимиты и шаблоны

- **Правила расчёта**: фиксированный цикл (выписка/платёж), погашение до конца месяца (`end_of_month` и старый `end_of_month_offset`), плавающий грейс, траншевый помесячный/старый грейс, Кубышка, график списаний и рассрочки.
- **21 шаблон карты** с поиском и чипами «Все / Кредитки / Рассрочки и BNPL»: Альфа-Банк 100 дней, ВТБ 110 дней, WB Кэш, Сбер 120 дней, Сбер · Фикс (новый тариф — 50 000 ₽/мес и старый тариф — 100 000 ₽/мес), Т-Банк Платинум и Кредитка, Т-Банк Кубышка, Яндекс Сплит, Газпромбанк, Райффайзенбанк, Росбанк, ОТП Банк, Почта Банк, МКБ, МТС Банк, Халва, Ozon Рассрочка, Порублю, WB Кошелёк / Сбер Фикс.
- **Погашение до последнего дня месяца включительно**: `WB Кэш` и `Сбер · Фикс` (оба тарифа) используют `end_of_month` с `offset_days: 0` — на `25.12.2026` дедлайн `31.12.2026` (6 дней).
- **Лимиты бесплатного вывода/перевода в грейс** (`cash_allowance`) с периодом `calendar` или `billing`, лимитом первого месяца и быстрыми чипами Т-Банка: База 50 000 ₽, Pro 100 000 ₽, Premium 200 000 ₽. В каталоге подписок есть `Т-Банк Pro` и `Т-Банк Premium`.
- **Платное продление грейса**: поля `grace_extension_days`, `grace_extension_cost` и флаг включения `grace_extension_enabled`. При включённой опции карточка, шкала срока, сортировка, пикер и «Профит от карусели» используют продлённый дедлайн (`grace_days + extension_days`), а под карточкой показывается пояснение с базовым сроком; при выключенной — прежний базовый дедлайн и подсказка `+40 дн. при платном продлении (до ДД.ММ.ГГГГ)`.
- **Smart Card Picker** — кнопка «Какой картой платить сегодня?»: подбирает карту под покупку, перевод или снятие наличных с учётом беспроцентных дней, лимита вывода, заморозки и цены пропуска грейса.
- Шаблоны — это стартовые настройки для новых карт; уже сохранённые карты в БД не перезаписываются автоматически.

### Интерфейс v2.6.3

- **Минималистичный редизайн** с 4px-ритмом, тёплой светлой/тёмной темой и одним банковским зелёным акцентом на экран; компактные модалки и карточки, исправленные переносы и горизонтальное переполнение на узких экранах.
- **Единая система SVG-иконок** вместо разнородных эмодзи в навигации и действиях; числа, суммы, даты и проценты (формат `51,4%`) не разрываются на переносах.
- **Фирменный логотип** «Круглик»: inline SVG в шапке и единые PNG-иконки PWA/APK (обычные, maskable, apple-touch-icon, foreground для Android-уведомлений).
- **Грейс-линейка сроков** на карточках, в календаре и подписках: показывает прогресс беспроцентного периода/срока слева направо; у подписок с остатком более 365 дней линейка скрывается, у остальных подписи `0 дн.` / `ост. N дн.`.
- **Плавные детали** для iPhone: safe-area, visualViewport при открытой клавиатуре, тап-таргеты не меньше 44px и доступные `focus-visible`/`aria-*` состояния.

### Разделы приложения

Нижний Tab Bar содержит 4 вкладки: **💳 Карты**, **🧾 Операции**, **🏦 Счета**, **📊 Аналитика**. Старые разделы **Сводка**, **Уведомления** и **Настройки** вынесены в меню `☰` в шапке.

- **Карты** — карты и подписки, быстрые действия «Погасил полностью / Частично», «+ Трата», «Кубышка», фильтры по владельцу, поиск, переключатель Все / Карты / Подписки, пикер карты и плашка «Профит от карусели».
- **Операции** — лента доходов и расходов за выбранный месяц (`YYYY-MM`), переключение месяцев, кнопка `+ Операция`: расход с кредитной карты увеличивает её долг, расход со счёта уменьшает баланс, доход увеличивает баланс; при удалении операции баланс/долг откатываются.
- **Счета** — дебетовые карты, наличные и накопительные счета; один накопительный счёт можно отметить основным — его баланс используется в расчёте кассового разрыва и профита карусели.
- **Аналитика** — доходы, расходы и баланс месяца, разбивка по категориям (Продукты, Кафе и рестораны, Транспорт, АЗС и авто, Дом и ЖКХ, Здоровье, Маркетплейсы, Подписки, Развлечения, Прочее; доходы: Зарплата, Кэшбэк и проценты, Переводы, Прочее) и раздел подписок.
- **Сводка** (меню в шапке) — прогноз кассового разрыва на 7 дней (с учётом предстоящих списаний активных подписок; привязанные к карте увеличивают долг к её дедлайну, остальные — расход с накопительного счёта), статистика подписок, ближайшие списания, календарь платежей, накопительный счёт с блоком «Профит от карусели» и история платежей.
- **Уведомления** (меню в шапке) — таймлайн на 30/90/180 дней, экспорт `.ics` для Календаря, журнал отправок, переключатель Telegram-уведомлений и Web Push для standalone PWA (включение только по клику, тестовый push, отключение с удалением подписки).
- **Настройки** (меню в шапке) — данные и подписки, темы оформления, владельцы карт, резервные копии (JSON, `.enc`, облако), расписание уведомлений, безопасность и доступ.
- **Подписки** — каталог сервисов (Яндекс Плюс, СберПрайм, Т-Банк Pro/Premium, Газпром Бонус, OpenCode Go, Google Gemini, ChatGPT Plus и др.), привязка к карте оплаты (селект в форме и бейдж карты в списке), выбор валюты `₽ RUB` / `$ USD` / `€ EUR`, поиск, пробные периоды `+1 мес.` / `+3 мес.`, пауза, продление, статистика и напоминания о списаниях. Итоги по подпискам группируются по валютам (например, `399 ₽ + $30`), а не складываются как одинаковые числа.
- **Хранение операций** — помесячные шарды `cardminder:tx:YYYY-MM` и индекс `cardminder:tx_months`; при старте `getState` загружает только текущий и предыдущий месяц, исторический месяц подгружается через `getTransactionsMonth({ month })`. Полный экспорт/бэкап и зашифрованный сейф включают все шарды за всё время.
- **Чеки и QR ФНС** — в модалке `+ Операция` кнопка «📷 Сканировать QR чека» (камера через `getUserMedia`, нативный `BarcodeDetector`, ленивый `jsQR`-fallback), вставка строки QR (кнопка «📋 Вставить из буфера» — удобно после встроенного сканера iPhone), Enter в поле и выбор фото с QR. Для «дырявых» термочеков ленивый декодер после `jsQR` пробует порог по яркости бумаги и морфологическое открытие (заполняет белые пропуски печати); камера перебирает варианты по кадрам, а если `BarcodeDetector` не нашёл QR, подключается `jsQR`. Парсер `parseReceiptQr()` извлекает сумму, дату/время, ФН/ФД/ФП и признак расчёта; они сохраняются в `receipt_json`. Опциональный токен proverkacheka.com в «Настройки» → «Проверка чеков» подтягивает магазин, позиции и категорию через облачный эндпоинт `fetchReceiptDetails`; без токена/сети операция сохраняется мгновенно с суммой, датой и реквизитами. В ленте операций чек открывается по иконке 🧾; фото бумажного чека сжимается на клиенте до 1600px JPEG 0.8 и загружается в `app:/receipts/YYYY-MM/<tx_id>.jpg` на подключённый Яндекс Диск (в облачном Telegram-режиме без локального OAuth-токена кнопка недоступна).

### Уведомления и календарь

- Ежедневный дайджест в выбранное время МСК: платежи по дате каждой карты (за 3/2/1/0 дн.), Сплит (2/1/0 дн.), Кубышка (1/0 дн.), минимальные платежи, контроль лимитов по расчётному периоду (в т. ч. Т-Банка) и просрочки ежедневно. За 2 дня до конца месяца — сводный отчёт по доходности.
- Android APK: локальные уведомления через `AlarmManager` на 90 дней с пересчётом после синхронизации.
- Telegram Mini App: список `{ id, at }` и `initData` уходят в `/api/reminders` (same-origin `Serverless.call`); сервер сам подставляет нейтральный текст, названия карт и суммы не передаются.
- **Standalone PWA (iOS с экрана «Домой», Android, десктоп): Web Push** через автономный Cloudflare Worker `cf-webpush-proxy/`. На сервер уходят только `deviceToken` (клиент хранит случайный 32-байтный токен), push-подписка и нейтральные `{ id, at }`; Worker хранит SHA-256-хэш токена, подписку и даты/время в `WEBPUSH_KV`, без названий карт, банков и сумм. Cron `*/15 * * * *` отправляет наступившие напоминания пустым VAPID-тиклем; текст всегда «Круглик: приближается плановая дата платежа», нажатие открывает `#timeline`. Мёртвые подписки (`404`/`410`) и отправленные записи удаляются автоматически.
- Экспорт `.ics` с `VALARM`: на iPhone открывается через диалог «Добавить в Календарь», на Android сохраняется в «Загрузки/Круглик».

## Быстрый старт

### Android (APK)

1. Скачайте `Kruglik.apk` из [GitHub Releases](https://github.com/proshletsov/kruglik/releases/latest) (Android 10+, `minSdk 29`) или соберите локально: `npm run apk`.
2. Установите APK и задайте парольную фразу локального сейфа.
3. Быстрый вход — Android Keystore (WebView работает на HTTPS-origin `https://appassets.androidplatform.net`).
4. Импортируйте JSON-бэкап или подключите Яндекс Диск в «Настройки» → «Бэкап».
5. Проверьте локальные уведомления и экспорт `.ics` в «Загрузки/Круглик».

### iPhone (PWA)

1. Откройте PWA в Safari: `https://proshletsov.github.io/kruglik/`.
2. «Поделиться» → «На экран „Домой“».
3. При первом запуске задайте парольную фразу сейфа и сохраните её в менеджере паролей. Восстановить забытую фразу невозможно.
4. Быстрый вход: Face ID / отпечаток через WebAuthn PRF (при поддержке) или неизвлекаемый ключ в IndexedDB; парольная фраза остаётся запасным входом.
5. «Настройки» → «Бэкап»: подключите Яндекс Диск (OAuth implicit без `client_secret` для PWA/APK) или используйте локальный экспорт/импорт JSON и `.enc`.
6. Web Push: в standalone-режиме откройте «Настройки» → «Уведомления» → включите «Web Push в этом браузере» (разрешение запрашивается только по клику) и при желании нажмите «Проверить push». Уведомления приходят при закрытом приложении; клик открывает `#timeline`. Отключение удаляет подписку на сервере.
7. «Уведомления» → «📅 Добавить в Календарь» — на iOS открывается `data:text/calendar;charset=utf-8,...` и системный диалог добавления событий.
8. Telegram-уведомления: откройте Mini App из бота и включите переключатель в «Настройках» → «Уведомления в Telegram». Токены и Chat ID не нужны.
9. Офлайн-запуск: Service Worker кэширует оболочку, бэкенд и хешированные ассеты; PWA открывается с экрана «Домой» без сети.

## Структура

```
webapp/                  # PWA/Mini App: index.html, style.css, app.js
  src/                   # модули UI-ядра: main.js (точка входа), app-runtime.js, card-modals.js, money-modals.js, settings-modals.js, constants.js, format.js, color.js, debug.js
  src/app-runtime.js     # состояние, Telegram-режим/OAuth/viewport, RPC/Serverless, state cache, refresh, share/download
  src/card-modals.js     # Smart Card Picker, модалки карт/платежей/трат, формы карты, шаблоны, лимиты/грейс/неустойка
  src/money-modals.js    # месяцы и шарды tx, операции и счета, опции селектов, «Профит от карусели», ставка НС
  src/settings-modals.js # владельцы, подписки, Yandex-токены и конфликт синхронизации, бэкапы/ICS, уведомления, онбординг
  src/format.js          # форматирование чисел/дат, h/raw и реэкспорты ядра
  src/format-ui.js       # nowrap-обёртки, NBSP, проценты/суммы/даты для UI
  src/theme.js           # тема оформления (Telegram/системная/ручная), createThemeController
  src/apk-update.js      # проверка и установка обновлений APK из GitHub Releases
  src/payment-preview.js # превью платежей, комиссий и тарифов
  src/receipts-ui.js     # чеки: QR-сканер, позиции, фото, токен проверки
  src/handlers.js        # делегированные обработчики событий UI
  src/vault-ui.js        # криптосейф, разблокировка, смена фразы, автоблокировка
  src/render-cards.js    # рендер карт, подписок, долга, календаря и таймлайна
  src/render-operations.js # рендер счетов, операций и аналитики
  src/render-settings.js # рендер настроек, уведомлений и Web Push-блока
  src/yandex-sync.js     # OAuth, Яндекс Диск, облачные бэкапы и синхронизация
  src/telegram.js        # Telegram WebApp: initData, BackButton, тема, haptic
  src/reminders.js       # локальные напоминания, Telegram и Web Push хелперы
  manifest.webmanifest   # PWA-манифест (относительные пути ./)
  pwa-register.js        # регистрация и авто-обновление Service Worker
  sw.template.js         # шаблон SW (кэш, push, notificationclick, #timeline)
  icons/                 # логотип и иконки PWA/apple-touch-icon
scripts/
  build-pwa.mjs          # сборка dist-pwa/ для GitHub Pages
  build-app.mjs          # сборка webapp/app.js и style.min.css
  build-offline-bundle.mjs # сборка backend.bundle.js (общее ядро)
  build-apk.sh           # сборка Android APK (WebView без Gradle)
  verify-pwa.mjs         # публичные проверки структуры, маркеров и секретов
  test-logic.mjs         # логика карт, грейсов и лимитов
  test-failures.mjs      # обработка ошибок и валидация
  test-offline.mjs       # офлайн-бэкенд
  test-vault.mjs         # шифрование cardminder-vault-v1
  test-device-unlock.mjs # Keystore/WebAuthn/IndexedDB быстрый вход
  test-owners.mjs        # редактируемые владельцы карт
  test-sync.mjs          # синхронизация Яндекс Диска (mock API)
  test-ics.mjs           # .ics и напоминания VALARM
  test-format.mjs        # форматирование дат и сумм
  test-initdata.mjs      # проверка подписи initData
  test-reminders.mjs     # хранилище и рассылка напоминаний
  test-templates.mjs     # поиск и фильтры шаблонов карт
  test-subscriptions.mjs # каталог и расчёты подписок
  test-picker.mjs        # Smart Card Picker, лимиты и цена пропуска грейса
  test-money.mjs         # счета, операции, шарды tx и связка с картами
  test-receipts.mjs      # QR чека ФНС, товары, токен, карточка чека и бэкапы
  test-telegram-env.mjs  # Telegram-окружение и уведомления
  test-webpush.mjs       # Web Push: VAPID, allowlist, KV-модель, Worker fetch/scheduled
  test-pwa.mjs           # PWA-сборка и Service Worker
cf-webpush-proxy/        # автономный Cloudflare Worker Web Push (KV + Cron, без tgcloud)
  worker.js              # CORS, WEBPUSH_KV, VAPID ES256, режимы subscribe/test/unsubscribe, scheduled()
  wrangler.toml          # KV binding WEBPUSH_KV и Cron Trigger */15 * * * *
  README.md              # настройка Cloudflare Dashboard / Wrangler
standalone/              # локальный SDK, сейф, device-unlock, yandex-sync
tgcloud/lib/             # общая логика (карты, владельцы, .ics, хранилище, webpush-cron)
tgcloud/endpoints/       # операции Mini App: карты, напоминания, синхронизация
tgcloud/handlers/        # Telegram-команды и inline-кнопки (приватно, не коммитится)
tgcloud/tasks/           # cron-задачи уведомлений и автобэкапа (приватно, не коммитится)
android/                 # Android-оболочка (Java, ресурсы, манифест)
.github/workflows/       # деплой PWA на GitHub Pages и релиз APK по тегу
```

## Сборка и проверки

```bash
npm ci

# Сборка для GitHub Pages: публичные переменные (секреты в репозиторий не попадают):
# REMINDER_ENDPOINT_URL  — URL Telegram-эндпоинта /api/reminders на tgcloud
# WEBPUSH_ENDPOINT_URL   — URL автономного Cloudflare Worker Web Push
# VAPID_PUBLIC_KEY       — публичный VAPID P-256 ключ (base64url) для pushManager.subscribe
REMINDER_ENDPOINT_URL="https://<tgcloud-эндпоинт>/api/reminders" \
WEBPUSH_ENDPOINT_URL="https://<worker-url>" \
VAPID_PUBLIC_KEY="<публичный VAPID P-256 base64url>" \
npm run build:pwa

# Только Web Push-тесты (входят в check:pwa)
npm run test:webpush

# Публичные проверки (используются в CI)
npm run check:pwa

# Линтер и основные проверки
npm run lint
npm run check
npm run test:e2e

# Сборка PWA в dist-pwa/ (можно указать явную версию кэша SW)
npm run build:pwa
node scripts/build-pwa.mjs --out dist-pwa --version 2026-12-25.1

# Пересборка JS-бандла, офлайн-бандла и Android APK
npm run build:app
npm run build:bundle
npm run apk
```

## GitHub Pages

Workflow `.github/workflows/deploy-pages.yml` на каждый push в `main`:

1. устанавливает зависимости и запускает `npm run check:pwa`;
2. собирает `dist-pwa/` (`node scripts/build-pwa.mjs`);
3. публикует на GitHub Pages: `https://proshletsov.github.io/kruglik/`.

Сборка использует относительные пути `./`, поэтому корректно работает в подпапке `https://<user>.github.io/<repo>/`. Версия кэша Service Worker меняется при каждой сборке, старые кэши удаляются при активации нового SW.

В настройках репозитория: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

Переменные репозитория (**Settings → Secrets and variables → Actions → Variables**), которые workflow передаёт в `build-pwa.mjs`:

- `REMINDER_ENDPOINT_URL` — URL Telegram-эндпоинта `/api/reminders` (tgcloud);
- `WEBPUSH_ENDPOINT_URL` — URL автономного Cloudflare Worker Web Push;
- `VAPID_PUBLIC_KEY` — публичный VAPID-ключ (используется `PushManager.subscribe` на клиенте).

Origin worker'а и Telegram-эндпоинта автоматически добавляются в CSP `connect-src` собранной страницы. Приватный VAPID JWK в GitHub Actions, репозиторий и собранную PWA не попадает.

## Автономный Web Push Worker (Cloudflare)

Standalone PWA отправляет события в `POST <WEBPUSH_ENDPOINT_URL>` (CORS разрешён только для origin GitHub Pages):

- `subscribe` / replace-all — `{ deviceToken, subscription, reminders: [{ id, at }] }` → сохраняет устройство и нейтральные напоминания;
- `test: true` — `{ deviceToken, subscription, test: true }` → сразу отправляет тестовый push;
- `unsubscribe: true` — `{ deviceToken, unsubscribe: true }` → удаляет запись устройства и индекс.

Модель Zero-Knowledge и ограничения Worker (`cf-webpush-proxy/worker.js`):

- в `WEBPUSH_KV` хранятся ключ `webpush:<sha256(deviceToken)>` (SHA-256-хэш токена, push-подписка, `updated_at`, список напоминаний с нейтральным текстом) и индекс `webpush_index`; имена карт/банков, суммы и остатки не принимаются и не сохраняются;
- `deviceToken` — случайные 32 байта base64url, проверяется по хэшу без раскрытия исходного токена; `tokenHash` сверяется constant-time;
- allowlist push-хостов: `fcm.googleapis.com`, `android.googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`; только HTTPS без userinfo и нестандартных портов; `fetch` не следует редиректам (`redirect: 'error'`);
- лимит тела запроса 64 КБ, до 100 напоминаний на устройство (id только `[A-Za-z0-9._:-]{1,64}`), `Content-Type` ответа — JSON;
- защита от флуда: не более 5 тестовых push за 10 минут и 20 новых подписок в час с одного IP (`caches.default`), при заполненном `webpush_index` (10 000 устройств) новые подписки получают `429 INDEX_FULL`;
- VAPID ES256 через `crypto.subtle`: пустой POST-тикль с `Authorization: vapid t=<JWT>, k=<VAPID_PUBLIC_KEY>`, `TTL: 86400`, `Urgency: normal`;
- Cron Trigger `*/15 * * * *` вызывает `scheduled(event, env, ctx)`: курсор `webpush_cursor` ротирует очередь (до 200 устройств за тик, без голодания при >200), отправляет наступившие напоминания, оставляет будущие, удаляет отправленные без остатка и подписки с ответом `404`/`410`, временные ошибки оставляют запись до следующего тика.

Секреты Worker задаются только в Cloudflare (**Settings → Variables and Secrets** или `wrangler secret put`):

- `VAPID_PUBLIC_KEY` — публичный VAPID-ключ P-256 (base64url; тот же, что в `VAPID_PUBLIC_KEY` GitHub Actions);
- `VAPID_PRIVATE_JWK` — приватный VAPID JWK (только Secret, в репозитории отсутствует);
- `VAPID_SUBJECT` — контакт владельца приложения, например `https://t.me/<bot>`;
- привязка KV: `WEBPUSH_KV`; Cron Trigger: `*/15 * * * *`.

Переменные `BOT_TOKEN` и `TGCLOUD_WEBPUSH_URL` Worker'у не нужны. Пошаговая настройка через Cloudflare Dashboard и Wrangler — в [cf-webpush-proxy/README.md](cf-webpush-proxy/README.md).

## Релиз APK по тегу

Workflow `.github/workflows/release-apk.yml` запускается на `git push --tags` (тег `vX.Y` или `vX.Y.Z`) или вручную через `workflow_dispatch`.

1. Запускает `npm run check:pwa`, ставит JDK 21 и Android SDK 35.
2. Поднимает версию APK из тега: `v2.6.3` → `versionName=2.6.3`, `versionCode=20603` (`major * 10000 + minor * 100 + patch`), передаёт в `scripts/build-apk.sh` через `APK_VERSION_NAME` / `APK_VERSION_CODE` (`aapt2 --replace-version`).
3. Подписывает APK ключом из секретов репозитория `ANDROID_KEYSTORE_BASE64` и `ANDROID_KEYSTORE_PASS` (чтобы обновление устанавливалось поверх прежней версии). Если секреты не заданы — собирает с новым ключом и предупреждает в логе.
4. Создаёт/обновляет GitHub Release для тега и прикрепляет `Kruglik.apk` (~220 KB) + `Kruglik.apk.sha256`.

Последний опубликованный релиз: [`v2.6.3` — Круглик 2.6.3](https://github.com/proshletsov/kruglik/releases/tag/v2.6.3).

Локальная сборка с явной версией:

```bash
APK_VERSION_NAME=2.6.3 APK_VERSION_CODE=20603 npm run apk
# или свой каталог ключа подписи:
CARDMINDER_KEY_DIR=/path/to/keys npm run apk
```

## Многопользовательский бот и уведомления

- `/start` отвечает любому пользователю Telegram приветствием и кнопкой `web_app` на публичную PWA; данные владельца не раскрываются. Каждый пользователь создаёт свой локальный зашифрованный сейф (Zero-Knowledge).
- Клиент Telegram Mini App отправляет в `/api/reminders` только `initData` и список `{ id, at }` (same-origin через `Telegram.WebApp.Serverless.call`). Названия банков, карт, суммы и остатки не передаются; сервер сам подставляет нейтральный текст.
- Сервер проверяет подпись `initData` (HMAC-SHA256 по спецификации Telegram Web Apps, `auth_date` ≤ 24 ч), хранит напоминания по ключу пользователя (`replace-all`) и cron `*/15 * * * *` рассылает наступившие с кнопкой «Открыть Круглик».
- **Web Push для standalone PWA** работает отдельно от Telegram: клиент отправляет `deviceToken`, push-подписку и нейтральные `{ id, at }` в автономный Cloudflare Worker (`cf-webpush-proxy/`), который хранит только SHA-256-хэш токена, подписку и даты/время в `WEBPUSH_KV` и рассылает тикли по Cron `*/15 * * * *`. Telegram-авторизация, `initData` и `tgcloud` в этом пути не используются.
- Секреты Telegram-части (`BOT_TOKEN`, опциональный `NOTIFY_TOKEN`) задаются в env или приватном `tgcloud/lib/config.js`. Секреты Worker (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_JWK`, `VAPID_SUBJECT`) задаются только в Cloudflare Worker (**Variables and Secrets** / `wrangler secret put`) и не коммитятся. Для сборки GitHub Pages используются публичные переменные репозитория `REMINDER_ENDPOINT_URL`, `WEBPUSH_ENDPOINT_URL` и `VAPID_PUBLIC_KEY` (публичный ключ).
- Если включён Telegram-контекст (`tgWebAppData`), `telegram-web-app.js` грузится асинхронно; в обычной PWA с экрана «Домой» и в APK офлайн-запрос к `telegram.org` не выполняется.

## Безопасность

- В репозитории нет токенов, паролей, ключей подписи, реальных данных владельца, приватных URL и Telegram-конфигурации — они исключены через `.gitignore`; `scripts/verify-pwa.mjs` сканирует публичные файлы и сборку на секреты/внутренние адреса.
- **Web Push Zero-Knowledge:** Worker принимает только `deviceToken`, push-подписку и нейтральные `{ id, at }`; в `WEBPUSH_KV` хранятся SHA-256-хэш токена, подписка, `updated_at` и нейтральные даты/время (`{ id, at, text }`), без имён карт/банков и сумм. CORS разрешён только для origin GitHub Pages, тело ограничено 64 КБ, push-хосты — по HTTPS-allowlist, напоминаний не больше 100 на устройство; `unsubscribe` удаляет запись и индекс. VAPID-тикли пустые (`TTL: 86400`, `Urgency: normal`), приватный JWK хранится только в Cloudflare Secrets; запросы с других origin получают `403`.
- Токен Яндекс Диска вводится на устройстве (кнопка «Войти через Яндекс» — OAuth implicit flow с публичным Client ID по умолчанию, либо вручную) и хранится только локально в зашифрованном виде; в репозитории его нет.
- Синхронизация Яндекс Диска: `app:/vault.enc`; перед перезаписью облака автоматически создаётся копия в `app:/backups/` (ротация 12); при одновременных изменениях показывается выбор версии, без тихой перезаписи. У Яндекс Диска нет атомарного CAS, поэтому окно гонки между двумя устройствами минимизировано проверкой md5/revision и бэкапом перед записью.
- Мост PWA/Android ↔ Telegram Mini App: если в Яндекс-аккаунте уже есть `app:/backups/kruglik-tg-sync.json` (создаётся Telegram-стороной), кнопка «Синхронизировать» в локальном сейфе читает/обновляет этот JSON-бэкап через `restoreBackup`/`buildBackup`, а серверная кнопка «Синхронизировать» в Telegram читает/обновляет тот же файл через `syncYandexBackup`. При расхождении обеих версий показывается выбор «скачать/загрузить»; тихой перезаписи нет. Локальный клиент не создаёт этот открытый JSON, если файла ещё нет.
- Данные в локальном хранилище и облаке шифруются на устройстве: формат `cardminder-vault-v1`, AES-256-GCM, ключ из парольной фразы через PBKDF2-SHA256 (310 000 итераций, своя соль). В PWA сейф хранится в IndexedDB, в Android — в зашифрованном файле через мост.
- Импорт данных: JSON-бэкап (с предупреждением, что он не зашифрован), зашифрованный `.enc`-файл (парольная фраза при импорте) и восстановление из бэкапов `app:/backups/` Яндекс Диска. JSON-бэкап включает все карты, подписки, счета, операции за все месяцы, настройки и историю; старые бэкапы без `accounts`/`transactions` восстанавливаются с пустыми разделами.
- Резервная копия на iPhone: в «Настройки» → «Резервная копия и перенос» → «Экспорт бэкапа» кнопки «📤 Сохранить в Файлы» (JSON и `.enc`) открывают системное меню Web Share API; при отмене меню ошибка не показывается, при недоступности API выполняется обычное скачивание через `<a download>`.
- Токен проверки чеков proverkacheka.com хранится в настройках (в локальном сейфе зашифрован, в облаке — в KV), в UI маскируется, не включается в JSON-бэкап и не перезаписывается при восстановлении. Запрос `fetchReceiptDetails` передаёт токен в теле POST и не логирует его. Фото чеков лежат на Яндекс Диске в `app:/receipts/YYYY-MM/<tx_id>.jpg` — в той же базовой папке `app:/`, что и сейф/бэкапы, чтобы работать с текущим OAuth-токеном.
- Токен автовыгрузки на Яндекс Диск (`yandex_backup_token`) хранится в настройках владельца в KV, не возвращается в `getState`/`saveSettings`/`updateSettings` (только флаг `yandex_backup_token_set` и статус `yandex_backup_last_sync`), не попадает в JSON-бэкап и сохраняется при импорте; серверные эндпоинты `syncBackupToYandex` (выгрузка) и `syncYandexBackup` (двусторонняя синхронизация) доступны только владельцу, ходят только в `https://cloud-api.yandex.net` с заголовком `Authorization: OAuth …`, а ссылки загрузки/скачивания (`href`) проверяются по allowlist HTTPS-хостов Яндекса (включая `*.disk.yandex.ru` и `*.dst.yandex.net`). Токен не логируется.
- Новое устройство: на экране создания сейфа есть «☁️ Восстановить с Яндекс Диска» — скачивает `app:/vault.enc` до создания локального сейфа, запрашивает парольную фразу и создаёт локальный сейф из облачного файла (OAuth или ручной токен).
- Индикатор синхронизации в «Бэкап»: «не подключено» / «ожидает первой синхронизации» / «есть локальные изменения — не отправлены в облако» / «синхронизировано» + дата последней синхронизации.
- Авто-блокировка сейфа при уходе приложения в фон (5 мин) и по неактивности (15 мин); задержка после нескольких неверных парольных фраз; индикатор надёжности фразы при создании/смене.
- Синхронизация: retry/backoff при сетевых сбоях, автосинхронизация при входе/возврате в приложение, в диалоге конфликта показываются дата, размер и число карт локальной и облачной версий; OAuth `state` проверяется при редиректе.
- iPhone safe-area: `viewport-fit=cover`, учёт вырезов в портрете и ландшафте, `--app-height` и `--app-offset-top` по `visualViewport` (клавиатура не перекрывает модалки), поля ввода 16px без автозума.
- Доступность: тап-таргеты не меньше 44px (кнопки, вкладки, поля, крестики, чипы), видимый `focus-visible`, `role="dialog" aria-modal="true"` у модалок, подписи/`aria-pressed` у кнопок и полей.
- Быстрая разблокировка без ввода фразы: Android — обёртка мастер-ключа в Android Keystore (WebView работает на HTTPS-origin `appassets.androidplatform.net`), перед быстрым входом при включённой блокировке устройства запрашивается системное подтверждение (PIN/графический ключ/биометрия); iPhone PWA — WebAuthn PRF (Face ID / отпечаток) с fallback на неизвлекаемый CryptoKey в IndexedDB. Если защищённое хранилище недоступно или ключ сброшен, всегда остаётся вход по парольной фразе.
- Для сборки Android APK ключ подписи ищется вне репозитория в `/root/.config/cardminder/` (в репозиторий не попадает).

## Проверка на устройствах

- **PWA:** установка на «Домой», создание сейфа, предупреждение о фразе, блокировка/разблокировка Face ID или фразой, сохранение данных после перезапуска, офлайн-режим, OAuth/ручной токен Яндекса, восстановление на новом устройстве из Яндекса, синхронизация двух устройств, статус-индикатор синхронизации, конфликт и бэкап в `app:/backups/`, локальный экспорт/импорт JSON и `.enc`, «Добавить в Календарь» (iOS), Web Push в standalone (включение по клику, тестовый push, приход при закрытом приложении, клик открывает `#timeline`, отключение удаляет подписку), safe-area в портрете/ландшафте и с открытой клавиатурой, тап-таргеты 44px.
- **Android APK:** установка, миграция старых данных, быстрый вход Keystore, локальные уведомления (включая пересчёт после синхронизации), экспорт `.ics`/JSON, синхронизация с Яндекс Диском и локальный экспорт/импорт, разрешение CAMERA для сканера QR, отсутствие секретов в APK.
- **Безопасность:** CSP в `webapp/index.html` с sha256-хэшами inline-скриптов и `connect-src` только для нужных API; токен проверки чеков и токен автовыгрузки на Яндекс Диск не возвращаются в `getState`/`saveSettings` (только флаги `receipt_api_token_set`/`yandex_backup_token_set`) и не попадают в JSON-бэкап; эндпоинты `syncBackupToYandex`/`syncYandexBackup` — только для владельца, с allowlist хостов Яндекса и проверкой формата/лимита JSON-бэкапа; лимиты на размер чеков/записей KV; Web Push Worker — CORS только для GitHub Pages, лимит тела 64 КБ, allowlist push-хостов, SHA-256-хэш `deviceToken`, без хранения имён/сумм, VAPID private JWK только в Cloudflare Secrets; Android WebView без file/cleartext/mixed-content, с проверкой origin для камеры, блокировкой внешней навигации и подтверждением Keyguard перед выдачей ключа сейфа.
- **Шаблоны и расчёты:** чипы/фильтры шаблонов, WB Кэш и Сбер · Фикс (дедлайн в последний день месяца, лимиты 100 000 / 50 000 / 100 000 ₽/мес), чипы Т-Банка Pro/Premium, подсказка платного продления грейса, пикер карты, подписки и уведомления.

## Переименование CardMinder → Круглик

Проект переименован в «Круглик» (kruglik). Для совместимости с уже установленными приложениями и существующими данными сохранены прежние внутренние идентификаторы:

- ключи localStorage/IndexedDB: `cardminder_theme`, `cardminder_owner_filter`, `cardminder_payments_view`, `cardminder_onboarding_seen_v1`, `cardminder_tg_local_mode_*`, `cardminder_state_cache*`, `cardminder_local_kv_v1`, `cardminder-pwa`, `cardminder-device`, а также ключи OAuth/токенов `cardminder_yandex_*`;
- формат сейфа: `cardminder-vault-v1`; имена файлов экспорта/бэкапов: `kruglik-vault.enc`, `kruglik-vault-*.enc`, `kruglik-backup-*`, `kruglik-backup.json`, `kruglik-backup.enc`;
- облачные ключи KV в `tgcloud`: `cardminder:*` и `cardminder:lock:*`; путь серверного бэкапа на Яндекс Диске: `app:/backups/kruglik-tg-sync.json` (папка `Приложения/CardMinder/backups`);
- Android: `applicationId`/package `com.cardminder.app`, имя файла локального хранилища `cardminder-local-kv.json`, канал уведомлений `cardminder`, JS-мост `CardMinderAndroid`;
- мост и ядро: `CardMinderBackend`, `CardMinderDecodeQr`, `CardMinderHandleBack`, `CardMinderDeviceUnlockCallback`, флаги сборки `CARDMINDER_*`;
- Service Worker: префикс кэша `cardminder-` (старые кэши обновляются штатно);
- `.ics`: UID событий `@cardminder` (чтобы повторный импорт не создавал дубликаты);
- окружение и подпись APK: `CARDMINDER_KEY_DIR`, `/root/.config/cardminder/`, alias ключа `cardminder`.

Новые названия: интерфейс, манифест, README и документация, ссылки `https://github.com/proshletsov/kruglik` и `https://proshletsov.github.io/kruglik/`, APK-файл `Kruglik.apk`, имена файлов бэкапов/экспорта `kruglik-backup-*.json`, `kruglik-backup.json`, `kruglik-vault-*.enc`, `app:/backups/kruglik-tg-sync.json`, `.ics`-файлы `kruglik-*.ics`, Android `app_name` «Круглик».

## Лицензия / License

Проект распространяется под лицензией **PolyForm Noncommercial License 1.0.0** — полный текст в [LICENSE](LICENSE).

Разрешается свободно использовать, изучать, изменять и распространять исходный код и сборки в некоммерческих целях при сохранении указания авторства (`Required Notice: Copyright 2026 proshletsov`). Продажа приложения, его копий и производных версий, а также любое коммерческое использование или монетизация без предварительного письменного согласия автора запрещены.

License: **PolyForm Noncommercial 1.0.0**. Commercial use, sale or monetization requires prior written permission from the author.
