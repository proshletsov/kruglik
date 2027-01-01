// Рендер вкладки «Настройки» и вспомогательных блоков (уведомления, Web Push,
// накопительный счёт). Модуль не импортирует main.js: зависимости передаются
// через init-объект createSettingsRenderController().

import { APP_VERSION } from './constants.js';
import { esc, formatDateTimeMsk, formatNumberInput, round2 } from './format.js';
import { moneyHtml, nowrapHtml, wrapNumericUnits } from './format-ui.js';
import { icon } from './icons.js';
import { getInitData } from './telegram.js';
import { getNotifyPref, getPwaPushPref, hasWebPushConfig } from './reminders.js';
import { SAVINGS_DIRTY_HINT } from '../../tgcloud/lib/savings.js';

export function createSettingsRenderController(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const state = opts.state;
  const getAppMode = typeof opts.getAppMode === 'function' ? opts.getAppMode : function () { return 'telegram'; };
  const getTg = typeof opts.getTg === 'function' ? opts.getTg : function () { return null; };
  const privateModeBannerHtml = typeof opts.privateModeBannerHtml === 'function' ? opts.privateModeBannerHtml : function () { return ''; };
  const ownersList = typeof opts.ownersList === 'function' ? opts.ownersList : function () { return []; };
  const themeOptionHtml = typeof opts.themeOptionHtml === 'function' ? opts.themeOptionHtml : function () { return ''; };
  const renderTelegramSyncHtml = typeof opts.renderTelegramSyncHtml === 'function' ? opts.renderTelegramSyncHtml : function () { return ''; };
  const renderYandexSyncHtml = typeof opts.renderYandexSyncHtml === 'function' ? opts.renderYandexSyncHtml : function () { return ''; };
  const renderReceiptIntegrationHtml = typeof opts.renderReceiptIntegrationHtml === 'function' ? opts.renderReceiptIntegrationHtml : function () { return ''; };
  const vaultSupport = typeof opts.vaultSupport === 'function' ? opts.vaultSupport : function () { return false; };
  const deviceUnlockMethodLabel = typeof opts.deviceUnlockMethodLabel === 'function' ? opts.deviceUnlockMethodLabel : function () { return ''; };
  const renderAndroidUpdateHtml = typeof opts.renderAndroidUpdateHtml === 'function' ? opts.renderAndroidUpdateHtml : function () { return ''; };
  const subscriptionStatsOf = typeof opts.subscriptionStatsOf === 'function' ? opts.subscriptionStatsOf : function () { return { total: 0, activeCount: 0 }; };
  const primarySavingsAccountFromData = typeof opts.primarySavingsAccountFromData === 'function' ? opts.primarySavingsAccountFromData : function () { return null; };
  const savingsSourceInfo = typeof opts.savingsSourceInfo === 'function' ? opts.savingsSourceInfo : function () { return { label: '', amount: 0 }; };
  const isPwaPushContext = typeof opts.isPwaPushContext === 'function' ? opts.isPwaPushContext : function () { return false; };
  const isIosPushClient = typeof opts.isIosPushClient === 'function' ? opts.isIosPushClient : function () { return false; };
  const isStandalonePushMode = typeof opts.isStandalonePushMode === 'function' ? opts.isStandalonePushMode : function () { return false; };
  const isPwaPushSupported = typeof opts.isPwaPushSupported === 'function' ? opts.isPwaPushSupported : function () { return false; };

  function renderPwaPushHtml() {
    if (!isPwaPushContext()) return '';
    const enabled = getPwaPushPref();
    const iosBlocked = isIosPushClient() && !isStandalonePushMode();
    const supported = isPwaPushSupported();
    const configured = hasWebPushConfig();
    let hint = 'Push-уведомления приходят в этот браузер, когда приложение закрыто. Текст всегда нейтральный: «Круглик: приближается плановая дата платежа».';
    if (iosBlocked) {
      hint = 'Сначала добавьте сайт на экран «Домой» — в iOS Web Push работает только в standalone-режиме.';
    } else if (!supported) {
      hint = 'Браузер не поддерживает Web Push или Service Worker.';
    } else if (!configured) {
      hint = 'Web Push в этой сборке не настроен.';
    }
    const disabled = iosBlocked || !supported || !configured;
    return (
      '<div class="section-card" id="pwa-push-card">' +
      '<div class="section-title">' + icon('bell') + ' Уведомления в браузере (PWA)</div>' +
      '<div class="field-hint" id="pwa-push-hint">' + esc(hint) + '</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="pwa-push-toggle"' +
      (enabled ? ' checked' : '') +
      (disabled ? ' disabled' : '') +
      '><label for="pwa-push-toggle">Web Push в этом браузере</label></div>' +
      '<button type="button" class="btn btn-ghost" data-action="pwa-push-test"' +
      (disabled || !enabled ? ' disabled' : '') +
      '>' + icon('bell') + ' Проверить push</button>' +
      '</div>'
    );
  }

  function renderTelegramNotifyHtml() {
    const enabled = getNotifyPref();
    const inTelegram = Boolean(getInitData(getTg()));
    return (
      '<div class="section-card">' +
      '<div class="section-title">' + icon('bell') + ' Уведомления в Telegram</div>' +
      '<div class="field-hint">Обезличенные напоминания в чат с ботом: только «Круглик: приближается плановая дата платежа». Названия банков, карт, суммы и остатки не передаются.</div>' +
      '<div class="checkbox-row"><input type="checkbox" id="tg-notify-toggle"' +
      (enabled ? ' checked' : '') +
      '><label for="tg-notify-toggle">Уведомления в Telegram</label></div>' +
      '<button type="button" class="btn btn-ghost" data-action="tg-notify-test"' +
      (inTelegram ? '' : ' disabled') +
      '>' + icon('bell') + ' Проверить уведомление</button>' +
      '<div class="field-hint" id="tg-notify-hint">' +
      (inTelegram
        ? 'При сохранении изменений ближайшие даты напоминаний отправляются в бот автоматически. Токены и Chat ID вводить не нужно.'
        : 'Переключатель работает внутри Telegram Mini App. Сейчас приложение открыто вне Telegram — напоминания не отправляются.') +
      '</div>' +
      '</div>'
    );
  }

  function renderBackupHtml() {
    const d = state.data;
    const cards = d.cards || [];
    const cardsCount = cards.length;
    const historyCount = (d.history || []).length;
    const subStats = subscriptionStatsOf(d);
    const s = d.settings || {};
    const isLocalMode = getAppMode() === 'local';
    const lastBackupText = s.last_backup_at
      ? formatDateTimeMsk(s.last_backup_at) + ' МСК'
      : isLocalMode
        ? 'ещё не скачивался'
        : 'ещё не делался';
    const hourRaw = Number(s.notification_hour_msk);
    const notifyHour =
      Number.isInteger(hourRaw) && hourRaw >= 0 && hourRaw <= 23 ? hourRaw : 10;
    const reportEnabled = s.report_enabled !== false;
    const hourOptions = [9, 10, 12]
      .map(function (h) {
        return (
          '<option value="' +
          h +
          '"' +
          (notifyHour === h ? ' selected' : '') +
          '>' +
          String(h).padStart(2, '0') +
          ':00 МСК</option>'
        );
      })
      .join('');
    const lastRun = s.last_daily_run;
    let lastRunText = 'ещё не запускался';
    if (lastRun && lastRun.at) {
      lastRunText =
        formatDateTimeMsk(lastRun.at) +
        ' МСК — ' +
        (lastRun.ok ? 'OK' : 'ОШИБКА') +
        (lastRun.ok
          ? ', сообщений: ' + (lastRun.sent != null ? lastRun.sent : 0)
          : lastRun.error
            ? ': ' + lastRun.error
            : '');
    }
    return (
      privateModeBannerHtml() +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('chart') + ' Данные и подписки</div>' +
      '<div class="field-hint">Краткая сводка по сейфу: карты, подписки и история платежей.</div>' +
      '<div class="backup-counts">' +
      '<div class="mini-stat"><b>' +
      cardsCount +
      '</b><span>карт</span></div>' +
      '<div class="mini-stat"><b>' +
      subStats.total +
      '</b><span>подписок</span></div>' +
      '<div class="mini-stat"><b>' +
      historyCount +
      '</b><span>платежей</span></div>' +
      '</div>' +
      '</div>' +
      renderSavingsSettingsCard() +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('settings') + ' Оформление</div>' +
      '<div class="field-hint">«Системная» следует теме устройства, а внутри Telegram — теме Telegram. Выбор сохраняется на этом устройстве.</div>' +
      '<div class="theme-switch" role="group" aria-label="Тема оформления">' +
      themeOptionHtml('auto', 'Системная') +
      themeOptionHtml('light', 'Светлая') +
      themeOptionHtml('dark', 'Тёмная') +
      '</div>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('users') + ' Владельцы карт</div>' +
      '<div class="field-hint">Владельцы: ' +
      esc(
        ownersList()
          .map(function (o) {
            return o.label;
          })
          .join(', '),
      ) +
      '. Здесь можно переименовать владельцев и переназначить карты.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="open-owners-editor">' + icon('edit') + ' Редактировать владельцев</button>' +
      '</div>' +
      renderTelegramSyncHtml() +
      renderYandexSyncHtml() +
      renderReceiptIntegrationHtml() +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('archive') + ' Резервная копия и перенос</div>' +
      '<div class="field-hint">Полный бэкап: карты, подписки, настройки и история. ' +
      (isLocalMode
        ? 'Файл JSON или зашифрованный .enc сохранится в «Загрузки».'
        : 'Файл придёт документом в чат с ботом (как команда /export).') +
      ' Автобэкап в Telegram — каждый понедельник в 11:00 МСК (переключатель в «Синхронизация и бэкапы»). Импорт полностью заменит текущие данные.</div>' +
      '<div class="field-hint">' +
      (isLocalMode ? 'Локальный файл: ' : 'Последний бэкап: ') +
      esc(lastBackupText) +
      (s.last_backup_error ? ' · ошибка: ' + esc(s.last_backup_error) : '') +
      '</div>' +
      '<button type="button" class="btn btn-primary" data-action="download-backup">' +
      (isLocalMode ? icon('download') + 'Скачать локальный бэкап' : icon('upload') + 'Отправить бэкап в чат') +
      '</button>' +
      '<button type="button" class="btn btn-ghost" data-action="pick-import">' + icon('download') + ' Восстановить из JSON / .enc</button>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">' + icon('clock') + ' Расписание уведомлений</div>' +
      '<div class="field-hint">Ежедневный дайджест в выбранное время МСК: платежи по дате каждой карты (за ' + nowrapHtml('3/2/1/0 дн.') + '), Сплит (' + nowrapHtml('2/1/0 дн.') + '), Кубышка (' + nowrapHtml('1/0 дн.') + '), минимальные платежи, контроль лимитов по расчётному периоду (в т. ч. Т-Банка) и просрочки ежедневно. За 2 дня до конца месяца — сводный отчёт по доходности.</div>' +
      '<div class="field"><label for="notify-hour">Время уведомлений (МСК)</label><select id="notify-hour">' +
      hourOptions +
      '</select></div>' +
      '<div class="checkbox-row"><input type="checkbox" id="notify-report"' +
      (reportEnabled ? ' checked' : '') +
      '><label for="notify-report">Ежемесячный отчёт по доходности</label></div>' +
      '<button type="button" class="btn btn-ghost" data-action="save-notify-settings">' + icon('download') + ' Сохранить расписание</button>' +
      '<button type="button" class="btn btn-ghost" data-action="send-test">' + icon('bell') + ' Отправить тестовое уведомление</button>' +
      '</div>' +
      renderTelegramNotifyHtml() +
      renderPwaPushHtml() +
      (vaultSupport()
        ? '<div class="section-card">' +
          '<div class="section-title">' + icon('lock') + ' Безопасность и доступ</div>' +
          '<div class="field-hint">Данные на устройстве зашифрованы. Ключ получается из вашей парольной фразы и на устройстве не хранится.</div>' +
          '<div class="field-hint">Быстрый вход: <b>' +
          (state.deviceUnlock && state.deviceUnlock.enabled
            ? 'включён (' + esc(deviceUnlockMethodLabel(state.deviceUnlock.method)) + ')'
            : 'выключен') +
          '</b></div>' +
          (state.deviceUnlock && state.deviceUnlock.enabled
            ? '<button type="button" class="btn btn-ghost" data-action="disable-device-unlock">' + icon('lock') + ' Выключить быстрый вход</button>'
            : '<button type="button" class="btn btn-ghost" data-action="enable-device-unlock">' + icon('lock') + ' Включить быстрый вход</button>') +
          '<div class="field-hint">Вход без пароля: <b>' +
          (state.passwordlessUnlock && state.passwordlessUnlock.enabled ? 'включён' : 'выключен') +
          '</b></div>' +
          '<div class="field-hint">Ключ разблокировки хранится только на этом устройстве. Парольная фраза всё равно понадобится для восстановления из облака или на новом устройстве.</div>' +
          (state.passwordlessUnlock && state.passwordlessUnlock.enabled
            ? '<button type="button" class="btn btn-ghost" data-action="disable-passwordless">' + icon('lock') + ' Выключить вход без пароля</button>'
            : '<button type="button" class="btn btn-ghost" data-action="enable-passwordless">' + icon('lock') + ' Входить без пароля</button>') +
          '<button type="button" class="btn btn-ghost" data-action="change-passphrase">' + icon('lock') + ' Сменить парольную фразу</button>' +
          '<button type="button" class="btn btn-ghost" data-action="lock-vault">' + icon('lock') + ' Заблокировать сейчас</button>' +
          '<button type="button" class="btn btn-ghost danger" data-action="logout-cardminder">' + icon('logout') + ' Выйти из Круглика</button>' +
          '</div>'
        : '') +
      '<div class="section-card" id="owner-cloud-access-card">' +
      '<div class="section-title">' + icon('cloud') + ' Облако владельца</div>' +
      '<div class="field-hint">' +
      (getAppMode() === 'local'
        ? 'Сейчас включён приватный локальный режим. Если вы владелец бота и хотите вернуться в облако tgcloud, проверьте доступ — локальный флаг для вашего Telegram-аккаунта будет сброшен. Для остальных пользователей облако недоступно, и приложение останется в приватном локальном режиме.'
        : 'Сейчас используется облачный профиль tgcloud владельца. Проверка переподключит облако и сбросит локальный флаг для вашего Telegram-аккаунта.') +
      '</div>' +
      '<button type="button" class="btn btn-ghost" data-action="check-owner-cloud-access"' +
      (state.busy ? ' disabled' : '') +
      '>' + icon('cloud') + ' Проверить облачный доступ владельца</button>' +
      '</div>' +
      '<div class="section-card">' +
      '<div class="section-title">' +
      (getAppMode() === 'local' ? icon('info') + 'О приложении' : icon('info') + 'О боте') +
      '</div>' +
      // Версия приложения: 2.6.3 (отображается из APP_VERSION).
      '<div class="field-hint">Круглик ' + esc(APP_VERSION) + ' — кредитные карты и «кредитная карусель», счета, операции, подписки, аналитика и QR-чеки.' +
      (getAppMode() === 'local'
        ? ' Локальный зашифрованный сейф — данные только на этом устройстве. Резервное копирование на Яндекс Диск, в Telegram и экспорт в файл доступны в «Настройках».'
        : ' Telegram Mini App: бот @kruglikapp, владелец ' +
          esc(d.owner_id) +
          '. Данные шифруются на устройстве, в облако передаются только зашифрованные файлы.') +
      '<br>Часовой пояс: Europe/Moscow (UTC+3)<br>Последний запуск cron: ' +
      esc(lastRunText) +
      '<br>Cron: уведомления — 09/10/12 МСК; автобэкап — понедельник 11:00 МСК.</div>' +
      '<button type="button" class="btn btn-ghost" data-action="show-onboarding">' + icon('info') + ' Как это работает</button>' +
      renderAndroidUpdateHtml() +
      '</div>' +
      '<div class="section-card donate-card" id="donate-card">' +
      '<div class="section-title">' + icon('wallet') + ' Поддержать развитие Круглика</div>' +
      '<div class="field-hint">Приложение полностью бесплатное. Добровольный донат помогает развивать проект.</div>' +
      '<button type="button" class="btn btn-ghost donate-btn" data-action="open-donate">Поддержать</button>' +
      '</div>'
    );
  }

  function renderSavingsSettingsCard() {
    const d = state.data || {};
    const s = d.savings || {};
    const totals = d.totals || {};
    const rate = Number.isFinite(Number(s.rate)) ? Number(s.rate) : 0;
    const primary = primarySavingsAccountFromData(d);
    const source = savingsSourceInfo(d);
    const hasPrimary = Boolean(primary) || source.source === 'primary_account';
    const primaryBalance = round2(
      Number(
        primary && primary.balance != null
          ? primary.balance
          : hasPrimary
            ? s.balance != null
              ? s.balance
              : s.amount
            : 0,
      ) || 0,
    );
    const savedManual =
      source.manualAmount != null
        ? source.manualAmount
        : s.savings_override != null
          ? s.savings_override
          : d.settings && d.settings.savings_override != null
            ? d.settings.savings_override
            : null;
    const overrideDisplay = hasPrimary
      ? String(primaryBalance)
      : savedManual == null
        ? ''
        : esc(formatNumberInput(savedManual));
    const overrideAttrs = hasPrimary ? ' disabled readonly aria-readonly="true"' : '';
    const overrideLabel = hasPrimary
      ? 'Сумма на счёте, ₽ (из основного НС)'
      : 'Сумма на счёте, ₽';
    const overrideHint = hasPrimary
      ? '<div class="field-hint" id="savings-override-hint">Берётся из основного накопительного счёта' +
        (primary && primary.name ? ' «' + esc(primary.name) + '»' : '') +
        '. Ручное значение не используется, пока выбран основной НС.</div>'
      : '<div class="field-hint" id="savings-override-hint">Ручная сумма для расчёта. Если выбрать основной НС в «Счетах», сумма будет браться из него.</div>';
    const periodLabel =
      s.monthly_period_label ||
      (s.days_in_month ? 'за ' + s.days_in_month + ' дн.' : 'в среднем за мес.');
    const sourceText = source.status || source.label || '';
    return (
      '<div class="section-card" id="savings-settings-card">' +
      '<div class="section-title">' + icon('wallet') + ' Накопительный счёт (НС)</div>' +
      '<div class="section-subtitle">Ставка и сумма для расчёта дохода по НС и кассового разрыва. Дробные значения — через точку или запятую.</div>' +
      '<div class="field-row">' +
      '<div class="field"><label for="savings-rate">Ставка, % годовых</label>' +
      '<input id="savings-rate" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="например, 16,5" value="' +
      esc(rate) +
      '"></div>' +
      '<div class="field"><label for="savings-override">' +
      overrideLabel +
      '</label>' +
      '<input id="savings-override" type="text" inputmode="decimal" autocomplete="off" placeholder="' +
      (hasPrimary ? '' : esc(round2(totals.total || 0))) +
      '" value="' +
      overrideDisplay +
      '"' +
      overrideAttrs +
      '>' +
      overrideHint +
      '</div>' +
      '</div>' +
      '<div class="field-hint savings-dirty-hint hidden" id="savings-dirty-hint" role="status">' +
      esc(SAVINGS_DIRTY_HINT) +
      '</div>' +
      '<button type="button" class="btn btn-primary" data-action="save-savings">' + icon('download') + ' Сохранить ставку</button>' +
      '<div class="savings-results">' +
      '<div class="savings-row savings-row--source"><span>Источник суммы</span><b id="sv-source" class="savings-source savings-source--' +
      esc(source.source || 'fallback') +
      '">' +
      wrapNumericUnits(sourceText) +
      '</b></div>' +
      '<div class="savings-row"><span>Сумма для расчёта</span><b id="sv-amount">' +
      moneyHtml(source.amount != null ? source.amount : s.amount) +
      '</b></div>' +
      '<div class="savings-row"><span>Доход в день</span><b id="sv-daily">' +
      moneyHtml(s.daily) +
      '</b></div>' +
      '<div class="savings-row main"><span>Доход за месяц (<span id="sv-period-label">' +
      nowrapHtml(periodLabel) +
      '</span>)</span><b id="sv-monthly">' +
      moneyHtml(s.monthly) +
      '</b></div>' +
      '<div class="savings-row"><span>Накоплено к сегодня (' +
      esc(s.day_of_month) +
      '-е число)</span><b id="sv-accumulated">' +
      moneyHtml(s.accumulated) +
      '</b></div>' +
      '<div class="savings-formula">Формула: Сумма × (Ставка / 100) × (Дней_в_месяце / 365). ' +
      'Дней в текущем месяце: ' +
      esc(s.days_in_month) +
      '.</div>' +
      '</div>' +
      '</div>'
    );
  }

  return {
    renderPwaPushHtml: renderPwaPushHtml,
    renderTelegramNotifyHtml: renderTelegramNotifyHtml,
    renderBackupHtml: renderBackupHtml,
    renderSavingsSettingsCard: renderSavingsSettingsCard,
  };
}
