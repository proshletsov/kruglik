// Unit-тесты подписок и регулярных платежей:
// каталог/поиск, создание из шаблона и вручную, триалы, сдвиг дат (включая 31-е),
// пауза, долгосрочная подписка 2031, .ics, бэкап и Zero-Knowledge в Telegram.
// Запуск: node scripts/test-subscriptions.mjs

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./mock-loader.mjs', import.meta.url);

const { kv, sentMessages } = await import('./mock-sdk.mjs');
const cardsLib = await import('../tgcloud/lib/cards.js');
const notify = await import('../tgcloud/lib/notify.js');
const { buildIcs, filterIcsEvents } = await import('../tgcloud/lib/ics.js');
const { REMINDER_TEXT, buildNeutralReminders } = await import('../webapp/src/reminders.js');
const {
  SUBSCRIPTION_TEMPLATES,
  SUBSCRIPTION_CURRENCIES,
  filterSubscriptionTemplates,
  addMonthsClamped,
} = await import('../webapp/src/constants.js');
const {
  SUPPORTED_CURRENCIES,
  normalizeCurrency,
  formatCurrencyAmount,
  formatCurrencyTotals,
} = await import('../tgcloud/lib/format.js');
const {
  computeSubscriptionMetrics,
  sortSubscriptionsForDisplay,
  subscriptionAnnualNative,
  subscriptionMonthlyNative,
  subscriptionMonthlyNote,
  formatMonthlyCurrencyTotals,
  subscriptionMonthlyRub,
  subscriptionPriceLabel,
  subscriptionRemindDefault,
  normalizeSubscriptionSort,
} = await import('../webapp/src/subscriptions.js');
const {
  parseCbrXmlRates,
  parseCbrMirrorRates,
  fetchCbrRates,
  CBR_CACHE_KEY,
} = await import('../tgcloud/lib/cbr.js');

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(actual, expected, `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  checks++;
}

const REAL_NOW = Date.now;
const NOW = Date.parse('2026-12-22T10:00:00Z');
function setNow() {
  Date.now = () => NOW;
}
function restoreNow() {
  Date.now = REAL_NOW;
}

try {
  setNow();

  /* 1. Каталог шаблонов и живой поиск по названию/категории */
  const requiredLabels = [
    'Яндекс Плюс',
    'СберПрайм',
    'Т-Банк Pro',
    'Т-Банк Premium',
    'МТС Premium',
    'Ozon Premium',
    'ВК Музыка / VK Combo',
    'Кинопоиск',
    'Иви',
    'Okko',
    'Wink',
    'Start',
    'Premier',
    'Литрес',
    'Яндекс 360 (Диск)',
    'Облако Mail.ru',
    'Касперский',
    'Мобильная связь / Интернет',
    'Telegram Premium',
    'ChatGPT Plus',
    'Claude Pro',
    'Midjourney',
    'GitHub Copilot',
    'Spotify',
    'YouTube Premium',
    'Apple One',
    'Netflix',
    'PlayStation Plus',
    'Xbox Game Pass',
    'Google One',
    'Adobe Creative Cloud',
    'Notion',
    'VPN / Прокси',
    'OpenCode Go',
    'Google Gemini',
    'Газпром Бонус',
  ];
  const labels = SUBSCRIPTION_TEMPLATES.map((t) => t.label);
  for (const label of requiredLabels) ok(labels.includes(label), `каталог: нет сервиса ${label}`);
  eq(new Set(SUBSCRIPTION_TEMPLATES.map((t) => t.key)).size, SUBSCRIPTION_TEMPLATES.length, 'ключи подписок уникальны');
  for (const tpl of SUBSCRIPTION_TEMPLATES) {
    ok(
      Boolean(tpl.key && tpl.label && tpl.name && tpl.category) &&
        Number.isFinite(Number(tpl.amount)) &&
        Number(tpl.amount) >= 0 &&
        ['monthly', 'yearly', 'days'].includes(tpl.period) &&
        SUPPORTED_CURRENCIES.includes(tpl.currency),
      `${tpl.key}: неполный шаблон подписки`,
    );
  }

  /* 1b. Новые шаблоны подписок и валюты */
  const tplByKey = (key) => SUBSCRIPTION_TEMPLATES.find((t) => t.key === key);
  const opencode = tplByKey('opencode_go');
  eq(opencode.label, 'OpenCode Go', 'OpenCode Go: название');
  eq(opencode.category, 'AI / Разработка', 'OpenCode Go: категория');
  eq(opencode.amount, 10, 'OpenCode Go: сумма 10');
  eq(opencode.currency, 'USD', 'OpenCode Go: валюта USD');
  eq(opencode.period, 'monthly', 'OpenCode Go: ежемесячно');

  const gemini = tplByKey('google_gemini');
  eq(gemini.label, 'Google Gemini', 'Google Gemini: название');
  eq(gemini.category, 'AI / Сервисы', 'Google Gemini: категория');
  eq(gemini.amount, 20, 'Google Gemini: сумма 20');
  eq(gemini.currency, 'USD', 'Google Gemini: валюта USD');
  eq(gemini.period, 'monthly', 'Google Gemini: ежемесячно');
  ok(gemini.hint.includes('Google AI Pro / Advanced'), 'Google Gemini: подсказка Google AI Pro / Advanced');

  const gazprom = tplByKey('gazprom_bonus');
  eq(gazprom.label, 'Газпром Бонус', 'Газпром Бонус: название');
  eq(gazprom.category, 'Экосистемы / Сервисы', 'Газпром Бонус: категория');
  eq(gazprom.amount, 399, 'Газпром Бонус: сумма 399');
  eq(gazprom.currency, 'RUB', 'Газпром Бонус: валюта RUB');
  eq(gazprom.period, 'monthly', 'Газпром Бонус: ежемесячно');

  for (const key of [
    'chatgpt_plus',
    'claude_pro',
    'midjourney',
    'github_copilot',
    'google_gemini',
    'opencode_go',
    'spotify',
    'youtube_premium',
    'apple_one',
    'netflix',
    'playstation_plus',
    'xbox_game_pass',
    'google_one',
    'adobe_creative_cloud',
    'notion',
  ]) {
    eq(tplByKey(key).currency, 'USD', `${key}: зарубежный шаблон в USD`);
  }
  for (const key of ['yandex_plus', 'sberprime', 'tbank_pro', 'tbank_premium', 'gazprom_bonus']) {
    eq(tplByKey(key).currency, 'RUB', `${key}: российский шаблон в RUB`);
  }
  eq(
    SUBSCRIPTION_CURRENCIES.map((c) => c.code + ':' + c.label).join('|'),
    'RUB:₽ RUB|USD:$ USD|EUR:€ EUR',
    'чипы валют подписок',
  );

  /* 1c. Форматирование валют и группировка итогов */
  eq(normalizeCurrency(undefined), 'RUB', 'normalizeCurrency: default RUB');
  eq(normalizeCurrency('usd'), 'USD', 'normalizeCurrency: регистронезависимо');
  eq(normalizeCurrency('GBP'), 'RUB', 'normalizeCurrency: неизвестная → RUB');
  eq(formatCurrencyAmount(10, 'USD'), '$10', 'формат $10');
  eq(formatCurrencyAmount(20, 'USD'), '$20', 'формат $20');
  eq(formatCurrencyAmount(399, 'RUB'), '399\u00A0₽', 'формат 399\u00A0₽');
  eq(formatCurrencyAmount(15, 'EUR'), '€15', 'формат €15');
  eq(formatCurrencyTotals({ RUB: 1490, USD: 30 }), '1\u00A0490\u00A0₽ + $30', 'итоги: 1\u00A0490\u00A0₽ + $30');
  eq(
    formatCurrencyTotals({ EUR: 5, USD: 30, RUB: 1490 }),
    '1\u00A0490\u00A0₽ + $30 + €5',
    'итоги: порядок RUB → USD → EUR',
  );
  eq(formatCurrencyTotals({}), '0\u00A0₽', 'итоги: пусто → 0\u00A0₽');
  const searchLabels = (q) => filterSubscriptionTemplates(q).map((t) => t.label);
  ok(searchLabels('ии').includes('OpenCode Go'), 'поиск "ии" находит OpenCode Go');
  ok(searchLabels('ии').includes('Google Gemini'), 'поиск "ии" находит Google Gemini');
  ok(searchLabels('экосистемы').includes('Газпром Бонус'), 'поиск "экосистемы" находит Газпром Бонус');
  for (const label of ['Кинопоиск', 'Иви', 'Okko', 'Wink', 'Start', 'Premier', 'Netflix']) {
    ok(searchLabels('кино').includes(label), `поиск "кино" должен находить ${label}`);
  }
  for (const label of ['ChatGPT Plus', 'Claude Pro', 'Midjourney', 'GitHub Copilot']) {
    ok(searchLabels('ии').includes(label), `поиск "ии" должен находить ${label}`);
  }
  for (const label of ['Яндекс Плюс', 'СберПрайм', 'Т-Банк Pro', 'Т-Банк Premium', 'МТС Premium', 'Ozon Premium']) {
    ok(searchLabels('экосистемы').includes(label), `поиск по категории "экосистемы" должен находить ${label}`);
  }
  ok(searchLabels('ЯНДЕКС').includes('Яндекс Плюс'), 'поиск по названию Яндекс');
  ok(searchLabels('яндекс').includes('Яндекс 360 (Диск)'), 'поиск по названию Яндекс 360');
  ok(searchLabels('vpn').includes('VPN / Прокси'), 'поиск VPN');
  eq(searchLabels('несуществующийсервис').length, 0, 'неизвестный запрос даёт пустой список');

  /* 2. Быстрые даты триала +1/+3 месяца и 31-е число */
  eq(addMonthsClamped('2026-12-22', 1), '2027-01-22', 'триал +1 мес');
  eq(addMonthsClamped('2026-12-22', 3), '2027-03-22', 'триал +3 мес');
  eq(addMonthsClamped('2027-01-31', 1), '2027-02-28', '31 января +1 мес = 28 февраля');
  eq(addMonthsClamped('2028-01-31', 1), '2028-02-29', '31 января 2028 +1 мес = 29 февраля');
  eq(addMonthsClamped('2028-02-29', 12), '2029-02-28', '29 февраля +1 год = 28 февраля');

  /* 3. Создание вручную, из шаблона, пауза, триал и переход в платную */
  kv._reset();
  let state = await cardsLib.buildState();
  eq(state.subscriptions.length, 0, 'старый сейф: subscriptions = [] по умолчанию');
  eq(state.subscription_summary.monthly_load, 0, 'пустые подписки: расход в месяц 0');

  const manual = await cardsLib.saveSubscription({
    name: 'Своя подписка',
    amount: '450.50',
    period: 'monthly',
    next_date: '2027-01-15',
    remind_days: 5,
    owner: 'me',
  });
  eq(manual.ok, true, 'saveSubscription вручную: ok');
  eq(manual.subscription.id, 1, 'saveSubscription вручную: id 1');
  eq(manual.subscription.amount, 450.5, 'saveSubscription вручную: сумма');
  eq(manual.subscription.currency, 'RUB', 'saveSubscription вручную: валюта по умолчанию RUB');
  eq(manual.subscription.period_days, null, 'saveSubscription вручную: period_days null для monthly');
  eq(manual.subscription.owner, 'me', 'saveSubscription вручную: владелец');
  eq(manual.subscription.owner_label, 'Я', 'saveSubscription вручную: подпись владельца');
  eq(manual.subscription.remind_days, 5, 'saveSubscription вручную: remind_days');

  const tpl = SUBSCRIPTION_TEMPLATES.find((t) => t.key === 'chatgpt_plus');
  const fromTemplate = await cardsLib.saveSubscription({
    name: tpl.name,
    amount: tpl.amount,
    currency: tpl.currency,
    period: tpl.period,
    next_date: '2026-12-30',
    is_trial: true,
    remind_days: 2,
  });
  eq(fromTemplate.ok, true, 'saveSubscription из шаблона: ok');
  eq(fromTemplate.subscription.name, 'ChatGPT Plus', 'saveSubscription из шаблона: имя');
  eq(fromTemplate.subscription.amount, 20, 'saveSubscription из шаблона: сумма 20');
  eq(fromTemplate.subscription.currency, 'USD', 'saveSubscription из шаблона: валюта USD');
  eq(fromTemplate.subscription.is_trial, true, 'saveSubscription из шаблона: триал');
  eq(fromTemplate.subscription.remind_days, 2, 'по умолчанию remind_days = 2');

  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 2, 'getState: 2 подписки');
  eq(state.subscription_summary.active_count, 1, 'сводка: активных 1');
  eq(state.subscription_summary.trial_count, 1, 'сводка: триалов 1');
  eq(state.subscription_summary.monthly_load, 450.5, 'триал не входит в расход в месяц');

  const paused = await cardsLib.saveSubscription({ id: 1, paused: true });
  eq(paused.subscription.paused, true, 'пауза: paused true');
  eq(paused.subscription.name, 'Своя подписка', 'пауза сохраняет остальные поля');
  eq(paused.subscription.amount, 450.5, 'пауза сохраняет сумму');
  state = await cardsLib.buildState();
  eq(state.subscription_summary.paused_count, 1, 'сводка: на паузе 1');
  eq(state.subscription_summary.monthly_load, 0, 'подписка на паузе не входит в расход');
  ok(
    !state.notification_timelines.d90.some((ev) => ev.kind === 'subscription' && ev.subscription_id === 1),
    'подписка на паузе не попадает в таймлайн',
  );
  await cardsLib.saveSubscription({ id: 1, paused: false });
  state = await cardsLib.buildState();
  eq(state.subscription_summary.paused_count, 0, 'пауза снята');
  eq(state.subscription_summary.monthly_load, 450.5, 'после снятия паузы расход снова учитывается');

  const advancedTrial = await cardsLib.advanceSubscription({ id: 2 });
  eq(advancedTrial.subscription.is_trial, false, 'триал завершён: is_trial false');
  eq(advancedTrial.subscription.next_date, '2027-01-30', 'триал завершён: дата сдвинута на +1 мес');
  state = await cardsLib.buildState();
  eq(state.subscription_summary.trial_count, 0, 'после перевода триала: триалов 0');
  eq(state.subscription_summary.monthly_load, 450.5, 'после перевода триала RUB-расход без смешивания с USD');
  eq(state.subscription_summary.monthly_load_by_currency.USD, 20, 'после перевода триала USD-расход 20');
  eq(
    formatCurrencyTotals(state.subscription_summary.monthly_load_by_currency),
    '450,50\u00A0₽ + $20',
    'итоги после перевода триала по валютам',
  );

  // Просроченный триал: остаётся платной с текущей даты
  const overdueTrial = await cardsLib.saveSubscription({
    name: 'Просроченный триал',
    amount: 100,
    period: 'monthly',
    next_date: '2026-12-20',
    is_trial: true,
  });
  const overdueAdv = await cardsLib.advanceSubscription({ id: overdueTrial.id });
  eq(overdueAdv.subscription.is_trial, false, 'просроченный триал: is_trial false');
  eq(overdueAdv.subscription.next_date, '2026-12-22', 'просроченный триал: платная с текущей даты');

  /* 4. Сдвиг периодов: +1 мес с 31-го, +1 год, +N дней; удаление */
  kv._reset();
  const d31 = await cardsLib.saveSubscription({
    name: 'Сдвиг 31',
    amount: 300,
    period: 'monthly',
    next_date: '2027-01-31',
  });
  const d31Next = await cardsLib.advanceSubscription({ id: d31.id });
  eq(d31Next.subscription.next_date, '2027-02-28', 'advance 31.01 +1 мес = 28.02');

  const yearLeap = await cardsLib.saveSubscription({
    name: 'Годовой високосный',
    amount: 1200,
    period: 'yearly',
    next_date: '2028-02-29',
  });
  const yearNext = await cardsLib.advanceSubscription({ id: yearLeap.id });
  eq(yearNext.subscription.next_date, '2029-02-28', 'advance 29.02.2028 +1 год = 28.02.2029');

  const daysSub = await cardsLib.saveSubscription({
    name: 'Каждые 45 дней',
    amount: 900,
    period: 'days',
    period_days: 45,
    next_date: '2027-01-01',
  });
  eq(daysSub.subscription.period_days, 45, 'period_days сохранён');
  const daysNext = await cardsLib.advanceSubscription({ id: daysSub.id });
  eq(daysNext.subscription.next_date, '2027-02-15', 'advance +45 дней');

  const deleted = await cardsLib.deleteSubscription({ id: daysSub.id });
  eq(deleted.deleted, true, 'deleteSubscription: deleted');
  state = await cardsLib.buildState();
  ok(!state.subscriptions.some((s) => s.id === daysSub.id), 'удалённая подписка исчезла из состояния');

  /* 5. Долгосрочная 2031, таймлайн/ICS/Zero-Knowledge и бэкап */
  kv._reset();
  const regular = await cardsLib.saveSubscription({
    name: 'Секретный сервис',
    amount: 777,
    period: 'monthly',
    next_date: '2026-12-25',
    remind_days: 2,
  });
  const trial = await cardsLib.saveSubscription({
    name: 'Пробный сервис',
    amount: 999,
    period: 'monthly',
    next_date: '2026-12-24',
    is_trial: true,
    remind_days: 1,
  });
  const longTerm = await cardsLib.saveSubscription({
    name: 'Далёкий сервис',
    amount: 9999,
    period: 'yearly',
    next_date: '2031-05-01',
    remind_days: 2,
  });
  const pausedSub = await cardsLib.saveSubscription({
    name: 'Пауза сервис',
    amount: 555,
    period: 'monthly',
    next_date: '2026-12-23',
    paused: true,
  });

  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 4, 'состояние: 4 подписки');
  eq(state.subscription_summary.active_count, 2, 'сводка: активных 2 (включая долгосрочную)');
  eq(state.subscription_summary.trial_count, 1, 'сводка: триалов 1');
  eq(state.subscription_summary.long_term_count, 1, 'сводка: долгосрочных 1');
  eq(state.subscription_summary.monthly_load, 777, 'расход в месяц без триала/долгосрочной/паузы');
  eq(state.subscription_summary.long_term_total, 9999, 'долгосрочная сумма учтена отдельно');
  eq(state.subscriptions.find((s) => s.id === longTerm.id).long_term, true, '2031 помечена long_term');
  eq(state.subscriptions.find((s) => s.id === longTerm.id).next_date, '2031-05-01', 'дата 2031 хранится');

  const d90 = state.notification_timelines.d90;
  const subEvents = d90.filter((ev) => ev.kind === 'subscription');
  ok(
    subEvents.some((ev) => ev.subscription_id === regular.id) &&
      subEvents.some((ev) => ev.subscription_id === trial.id),
    'таймлайн d90 содержит активные подписки',
  );
  ok(
    !subEvents.some((ev) => ev.subscription_id === longTerm.id),
    '2031 не попадает в 90-дневный таймлайн',
  );
  ok(
    !state.notification_timelines.d180.some((ev) => ev.kind === 'subscription' && ev.subscription_id === longTerm.id),
    '2031 не попадает и в 180-дневный таймлайн',
  );
  ok(
    !subEvents.some((ev) => ev.subscription_id === pausedSub.id),
    'подписка на паузе отсутствует в таймлайне',
  );

  // Zero-Knowledge: в Telegram уходят только даты/время и нейтральный текст
  const neutral = buildNeutralReminders(state, NOW);
  ok(neutral.length > 0, 'обезличенные напоминания не пусты');
  ok(
    neutral.every(
      (item) =>
        Object.keys(item).sort().join(',') === 'at,id,text' &&
        item.text === REMINDER_TEXT &&
        /^rem-\d{8}-\d{4}$/.test(item.id),
    ),
    'напоминания содержат только id/at/нейтральный text',
  );
  ok(
    neutral.some((item) => item.id === 'rem-20261223-1000'),
    'в напоминаниях есть дата списания/окончания триала',
  );
  const neutralText = JSON.stringify(neutral);
  for (const secret of ['Секретный сервис', 'Пробный сервис', 'Далёкий сервис', 'Пауза сервис', 'Я', 'Жена', 'amount', 'owner']) {
    ok(!neutralText.includes(secret), `Zero-Knowledge: в Telegram не утекло "${secret}"`);
  }

  // .ics: подписки в пределах горизонта попадают, 2031 — нет
  const ics = buildIcs(d90, state.today);
  ok(ics.includes('BEGIN:VCALENDAR') && ics.includes('BEGIN:VALARM'), 'ICS: календарь и VALARM');
  ok(ics.includes('Подписка') && ics.includes('Секретный сервис'), 'ICS: подписка и название сервиса');
  ok(ics.includes('Пробный сервис'), 'ICS: триал');
  ok(!ics.includes('Далёкий сервис'), 'ICS d90 не содержит подписку 2031');
  const icsSubOnly = filterIcsEvents(d90, 'subscriptions');
  const icsCardsOnly = filterIcsEvents(d90, 'cards');
  ok(icsSubOnly.length > 0, 'ICS subscriptions: события подписок есть');
  ok(
    icsSubOnly.every((ev) => ev.kind === 'subscription' || ev.subscription_id != null),
    'ICS subscriptions: только события подписок',
  );
  ok(
    icsCardsOnly.every((ev) => ev.kind !== 'subscription' && ev.subscription_id == null),
    'ICS cards: без событий подписок',
  );
  eq(
    icsSubOnly.length + icsCardsOnly.length,
    d90.length,
    'ICS scope: подписки + карты = все события горизонта',
  );

  // Бэкап: подписки сохраняются, старый бэкап без subscriptions даёт []
  const backup = await cardsLib.buildBackup();
  eq(Array.isArray(backup.subscriptions) && backup.subscriptions.length, 4, 'bэкап содержит 4 подписки');
  const backupJson = JSON.stringify(backup);
  ok(backupJson.includes('2031-05-01'), 'бэкап сохраняет дату 2031');
  await cardsLib.deleteSubscription({ id: regular.id });
  const restored = await cardsLib.restoreBackup({ backup });
  eq(restored.restored, true, 'restoreBackup: restored');
  eq(restored.subscriptions, 4, 'restoreBackup: подписок 4');
  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 4, 'после restore 4 подписки');
  eq(state.subscriptions.find((s) => s.id === longTerm.id).next_date, '2031-05-01', 'после restore 2031 сохранён');

  const oldBackup = JSON.parse(JSON.stringify(backup));
  delete oldBackup.subscriptions;
  const oldRestored = await cardsLib.restoreBackup({ backup: oldBackup });
  eq(oldRestored.subscriptions, 0, 'старый бэкап без subscriptions: 0');
  state = await cardsLib.buildState();
  eq(state.subscriptions.length, 0, 'старый бэкап: subscriptions = [] без ошибок');

  /* 6. Валюты подписок: модель, сводка по валютам, таймлайн/ICS, бэкап */
  kv._reset();
  const rub1 = await cardsLib.saveSubscription({
    name: 'Яндекс Плюс',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2027-01-10',
    remind_days: 2,
  });
  await cardsLib.saveSubscription({
    name: 'Газпром Бонус',
    amount: 399,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2027-01-11',
    remind_days: 2,
  });
  await cardsLib.saveSubscription({
    name: 'Российский сервис',
    amount: 692,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2027-01-12',
    remind_days: 2,
  });
  const opencodeSub = await cardsLib.saveSubscription({
    name: 'OpenCode Go',
    amount: 10,
    currency: 'USD',
    period: 'monthly',
    next_date: '2027-01-13',
    remind_days: 2,
  });
  await cardsLib.saveSubscription({
    name: 'Google Gemini',
    amount: 20,
    currency: 'USD',
    period: 'monthly',
    next_date: '2027-01-14',
    remind_days: 2,
  });
  const eurSub = await cardsLib.saveSubscription({
    name: 'Евро сервис',
    amount: 5,
    currency: 'EUR',
    period: 'monthly',
    next_date: '2027-01-15',
    remind_days: 2,
  });
  eq(eurSub.subscription.currency, 'EUR', 'saveSubscription: валюта EUR сохраняется');

  await assert.rejects(
    () =>
      cardsLib.saveSubscription({
        name: 'Неверная валюта',
        amount: 10,
        currency: 'GBP',
        period: 'monthly',
        next_date: '2027-01-15',
      }),
    /Валюта подписки/,
    'saveSubscription: неизвестная валюта отклонена',
  );

  state = await cardsLib.buildState();
  eq(state.subscription_summary.monthly_load_by_currency.RUB, 1490, 'сводка: RUB 1\u00A0490');
  eq(state.subscription_summary.monthly_load_by_currency.USD, 30, 'сводка: USD 30');
  eq(state.subscription_summary.monthly_load_by_currency.EUR, 5, 'сводка: EUR 5');
  eq(state.subscription_summary.monthly_load, 1490, 'legacy monthly_load = только RUB');
  eq(
    formatCurrencyTotals(state.subscription_summary.monthly_load_by_currency),
    '1\u00A0490\u00A0₽ + $30 + €5',
    'сводка: итоги по валютам не смешиваются',
  );

  const longUsd = await cardsLib.saveSubscription({
    name: 'Долгий USD',
    amount: 100,
    currency: 'USD',
    period: 'yearly',
    next_date: '2031-05-01',
  });
  ok(Boolean(longUsd.id), 'долгосрочная USD-подписка создана');
  state = await cardsLib.buildState();
  eq(state.subscription_summary.long_term_total_by_currency.USD, 100, 'сводка: долгосрочные USD 100');
  eq(state.subscription_summary.long_term_total, 0, 'legacy long_term_total = только RUB');
  eq(
    formatCurrencyTotals(state.subscription_summary.long_term_total_by_currency),
    '$100',
    'сводка: долгосрочные по валютам',
  );
  await cardsLib.deleteSubscription({ id: longUsd.id });
  state = await cardsLib.buildState();

  const d90Cur = state.notification_timelines.d90;
  const opencodeEv = d90Cur.find(
    (ev) => ev.kind === 'subscription' && ev.subscription_id === opencodeSub.id,
  );
  ok(Boolean(opencodeEv), 'таймлайн: событие OpenCode Go');
  eq(opencodeEv.currency, 'USD', 'таймлайн: валюта события USD');
  eq(formatCurrencyAmount(opencodeEv.amount, opencodeEv.currency), '$10', 'таймлайн: $10');
  const rubEv = d90Cur.find((ev) => ev.kind === 'subscription' && ev.subscription_id === rub1.id);
  eq(formatCurrencyAmount(rubEv.amount, rubEv.currency), '399\u00A0₽', 'таймлайн: 399\u00A0₽');

  const icsCur = buildIcs(d90Cur, state.today);
  ok(icsCur.includes('$10'), 'ICS: сумма $10');
  ok(icsCur.includes('$20'), 'ICS: сумма $20');
  ok(icsCur.includes('399\u00A0₽'), 'ICS: сумма 399\u00A0₽');

  const backupCur = await cardsLib.buildBackup();
  eq(
    backupCur.subscriptions.find((sub) => sub.name === 'OpenCode Go').currency,
    'USD',
    'бэкап: валюта USD сохранена',
  );
  await cardsLib.deleteSubscription({ id: opencodeSub.id });
  const restoredCur = await cardsLib.restoreBackup({ backup: backupCur });
  eq(restoredCur.restored, true, 'restoreBackup с валютами: restored');
  state = await cardsLib.buildState();
  eq(
    state.subscriptions.find((sub) => sub.name === 'OpenCode Go').currency,
    'USD',
    'restoreBackup: валюта USD восстановлена',
  );

  // Старые подписки без поля currency читаются как RUB.
  kv._reset();
  await kv.set('cardminder:subscriptions', [
    {
      id: 1,
      name: 'Старая подписка',
      amount: 100,
      period: 'monthly',
      period_days: null,
      next_date: '2027-01-10',
      is_trial: false,
      remind_days: 2,
      paused: false,
      owner: '',
    },
  ]);
  state = await cardsLib.buildState();
  eq(state.subscriptions[0].currency, 'RUB', 'старая подписка без currency → RUB');
  eq(state.subscription_summary.monthly_load_by_currency.RUB, 100, 'старая подписка в RUB-итогах');

  /* 7. Привязка подписки к карте (card_id), удаление карты и кассовый разрыв */
  kv._reset();
  const linkedCard = await cardsLib.saveCard({
    name: 'Карта для подписки',
    owner: 'me',
    type: 'floating_grace',
    debt: 50000,
    due_date: '2026-12-24',
  });
  const linkedCardId = String(linkedCard.card.id);
  const linkedSub = await cardsLib.saveSubscription({
    name: 'Привязанная подписка',
    amount: 1000,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2026-12-23',
    card_id: linkedCardId,
  });
  eq(linkedSub.subscription.card_id, linkedCardId, 'saveSubscription: card_id сохраняется строкой');
  state = await cardsLib.buildState();
  let linkedView = state.subscriptions.find((sub) => sub.id === linkedSub.id);
  eq(linkedView.card_id, linkedCardId, 'buildState: card_id подписки сохранён');
  eq(linkedView.card_name, 'Карта для подписки', 'buildState: card_name подписки заполнен');
  const linkedBackup = await cardsLib.buildBackup();
  eq(
    linkedBackup.subscriptions.find((sub) => sub.id === linkedSub.id).card_id,
    linkedCardId,
    'бэкап сохраняет card_id подписки',
  );
  const clearedCard = await cardsLib.saveSubscription({ id: linkedSub.id, card_id: '' });
  eq(clearedCard.subscription.card_id, null, 'saveSubscription: пустой card_id → null');
  await cardsLib.saveSubscription({ id: linkedSub.id, card_id: linkedCardId });
  await cardsLib.deleteCard({ id: linkedCard.card.id });
  state = await cardsLib.buildState();
  linkedView = state.subscriptions.find((sub) => sub.id === linkedSub.id);
  eq(linkedView.card_id, null, 'удаление карты: card_id сброшен в null при отображении');
  eq(linkedView.card_name, null, 'удаление карты: card_name сброшен в null');

  await assert.rejects(
    () =>
      cardsLib.saveSubscription({
        name: 'Плохая привязка',
        amount: 100,
        period: 'monthly',
        next_date: '2027-01-10',
        card_id: { bad: true },
      }),
    /карта оплаты/i,
    'saveSubscription: объект в card_id отклонён',
  );

  // 7b. Кассовый разрыв: неподписанная рублёвая подписка — прямой расход.
  let gap = cardsLib.buildCashGapForecast(
    [],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 1,
        name: 'Подписка RUB',
        amount: 1000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
      },
      {
        id: 2,
        name: 'На паузе',
        amount: 5000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
        paused: true,
      },
      {
        id: 3,
        name: 'USD без курса',
        amount: 10,
        currency: 'USD',
        period: 'monthly',
        next_date: '2026-12-24',
      },
    ],
  );
  eq(gap.need, 1000, 'cash gap: неподписанная RUB-подписка в расходах');
  eq(gap.subscriptions_need, 1000, 'cash gap: subscriptions_need 1000');
  ok(
    gap.items.some(
      (it) =>
        it.subscription_id === 1 &&
        it.date === '2026-12-23' &&
        it.amount === 1000 &&
        it.linked_card === false,
    ),
    'cash gap: item неподписанной подписки на next_date',
  );
  ok(
    !gap.items.some((it) => it.subscription_id === 2),
    'cash gap: подписка на паузе не учитывается',
  );
  ok(
    !gap.items.some((it) => it.subscription_id === 3),
    'cash gap: USD без курса не искажает рублёвый баланс',
  );
  eq(
    gap.unconverted_subscriptions.length,
    1,
    'cash gap: валютная подписка без рублёвого эквивалента в unconverted_subscriptions',
  );
  eq(gap.unconverted_subscriptions[0].subscription_id, 3, 'cash gap: id unconverted подписки');
  eq(gap.unconverted_subscriptions[0].currency, 'USD', 'cash gap: валюта unconverted подписки');

  // 7c. Валютные подписки: рублёвый эквивалент или курс из настроек.
  gap = cardsLib.buildCashGapForecast(
    [],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 4,
        name: 'USD с курсом',
        amount: 10,
        currency: 'USD',
        period: 'monthly',
        next_date: '2026-12-24',
      },
      {
        id: 5,
        name: 'EUR эквивалент',
        amount: 5,
        currency: 'EUR',
        period: 'monthly',
        next_date: '2026-12-25',
        rub_amount: 500,
      },
    ],
    { settings: { usd_rate: 90 } },
  );
  eq(gap.need, 1400, 'cash gap: USD по курсу 90 + EUR rub_amount 500');
  eq(
    gap.items.find((it) => it.subscription_id === 4).amount,
    900,
    'cash gap: USD 10 × 90 = 900\u00A0₽',
  );
  eq(
    gap.items.find((it) => it.subscription_id === 5).amount,
    500,
    'cash gap: EUR rub_amount 500\u00A0₽',
  );

  // 7d. Подписка, привязанная к карте: увеличивает долг к дедлайну карты.
  const gapCard = {
    id: 10,
    name: 'Карта с подпиской',
    owner: 'me',
    owner_label: 'Я',
    type: 'floating_grace',
    active: true,
    debt: 10000,
    amount_due: 10000,
    due_date: '2026-12-26',
    due_date_effective: '2026-12-26',
  };
  gap = cardsLib.buildCashGapForecast(
    [gapCard],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 6,
        name: 'Linked Sub',
        amount: 2000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
        card_id: '10',
      },
    ],
  );
  eq(gap.need, 12000, 'cash gap: привязанная подписка увеличивает платёж по карте');
  eq(gap.subscriptions_need, 2000, 'cash gap: subscriptions_need по привязанной 2000');
  ok(
    gap.items.some(
      (it) =>
        it.subscription_id === 6 &&
        it.date === '2026-12-26' &&
        it.card_id === 10 &&
        it.amount === 2000 &&
        it.linked_card === true,
    ),
    'cash gap: привязанная подписка на дату дедлайна карты',
  );

  // Дедлайн карты вне 7-дневного окна — списание не попадает в недельный разрыв.
  gap = cardsLib.buildCashGapForecast(
    [
      {
        ...gapCard,
        id: 11,
        due_date: '2027-01-20',
        due_date_effective: '2027-01-20',
        debt: 0,
        amount_due: 0,
      },
    ],
    '2026-12-22',
    { amount: 0, rate: 0 },
    7,
    [
      {
        id: 7,
        name: 'Linked Far',
        amount: 2000,
        currency: 'RUB',
        period: 'monthly',
        next_date: '2026-12-23',
        card_id: '11',
      },
    ],
  );
  eq(gap.need, 0, 'cash gap: дедлайн карты вне окна не создаёт расход на неделе');

  // 7e. Валютные подписки: сохранение rub_amount / exchange_rate и прогноз.
  kv._reset();
  const subRubAmount = await cardsLib.saveSubscription({
    name: 'USD с рублёвой суммой',
    amount: 10,
    currency: 'USD',
    rub_amount: 950,
    exchange_rate: 95,
    period: 'monthly',
    next_date: '2026-12-24',
  });
  eq(subRubAmount.subscription.rub_amount, 950, 'saveSubscription: rub_amount сохранён');
  eq(subRubAmount.subscription.exchange_rate, 95, 'saveSubscription: exchange_rate сохранён');
  const subFxRate = await cardsLib.saveSubscription({
    name: 'EUR по курсу',
    amount: 5,
    currency: 'EUR',
    exchange_rate: 100,
    period: 'monthly',
    next_date: '2026-12-25',
  });
  eq(subFxRate.subscription.rub_amount, null, 'saveSubscription: rub_amount пуст');
  eq(subFxRate.subscription.exchange_rate, 100, 'saveSubscription: exchange_rate EUR сохранён');
  state = await cardsLib.buildState();
  gap = cardsLib.buildCashGapForecast(
    [],
    '2026-12-22',
    { amount: 0, rate: 0, has_explicit_balance: false },
    7,
    state.subscriptions,
    { settings: state.settings },
  );
  eq(gap.need, 1450, 'cash gap: rub_amount 950 + EUR 5 × курс 100');
  eq(gap.unconverted_subscriptions.length, 0, 'cash gap: все валютные подписки сконвертированы');

  await assert.rejects(
    () =>
      cardsLib.saveSubscription({
        name: 'Плохая сумма в\u00A0₽',
        amount: 10,
        currency: 'USD',
        rub_amount: -100,
        period: 'monthly',
        next_date: '2026-12-24',
      }),
    /больше 0/,
    'saveSubscription: отрицательный rub_amount отклонён',
  );
  await assert.rejects(
    () =>
      cardsLib.saveSubscription({
        name: 'Плохой курс',
        amount: 10,
        currency: 'USD',
        exchange_rate: 0,
        period: 'monthly',
        next_date: '2026-12-24',
      }),
    /больше 0/,
    'saveSubscription: нулевой exchange_rate отклонён',
  );
  // Очистка полей переводит подписку в unconverted_subscriptions.
  await cardsLib.saveSubscription({
    id: subRubAmount.id,
    rub_amount: '',
    exchange_rate: '',
  });
  state = await cardsLib.buildState();
  gap = cardsLib.buildCashGapForecast(
    [],
    '2026-12-22',
    { amount: 0, rate: 0, has_explicit_balance: false },
    7,
    state.subscriptions,
    { settings: state.settings },
  );
  eq(gap.unconverted_subscriptions.length, 1, 'cash gap: очищенная сумма попала в unconverted');
  eq(
    gap.unconverted_subscriptions[0].subscription_id,
    subRubAmount.id,
    'cash gap: id очищенной валютной подписки в unconverted',
  );

  /* 8. L-1: подписки в серверном дайджесте notify.js */
  kv._reset();
  await cardsLib.saveSubscription({
    name: 'Подписка за 2 дня',
    amount: 300,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2026-12-24',
    owner: 'me',
  });
  await cardsLib.saveSubscription({
    name: 'USD за 1 день',
    amount: 10,
    currency: 'USD',
    exchange_rate: 90,
    period: 'monthly',
    next_date: '2026-12-23',
    owner: 'me',
  });
  await cardsLib.saveSubscription({
    name: 'EUR сегодня',
    amount: 5,
    currency: 'EUR',
    rub_amount: 500,
    period: 'monthly',
    next_date: '2026-12-22',
    owner: 'me',
  });
  await cardsLib.saveSubscription({
    name: 'Пауза не должна прийти',
    amount: 999,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2026-12-24',
    paused: true,
    owner: 'me',
  });
  await cardsLib.saveSubscription({
    name: 'Далёкая не должна прийти',
    amount: 888,
    currency: 'RUB',
    period: 'monthly',
    next_date: '2026-12-30',
    owner: 'me',
  });
  sentMessages.length = 0;
  const digestStats = await notify.runDailyNotifications();
  eq(digestStats.subscription, 3, 'L-1: в дайджест попали 3 активные подписки за 2/1/0 дней');
  const digestText = sentMessages.map((m) => String(m.text || '')).join('\n');
  ok(digestText.includes('Подписка за 2 дня'), 'L-1: подписка за 2 дня в дайджесте');
  ok(digestText.includes('USD за 1 день'), 'L-1: подписка за 1 день в дайджесте');
  ok(digestText.includes('EUR сегодня'), 'L-1: подписка на сегодня в дайджесте');
  ok(digestText.includes('$10') && digestText.includes('900\u00A0₽'), 'L-1: сумма USD и рублёвый эквивалент');
  ok(digestText.includes('€5') && digestText.includes('500\u00A0₽'), 'L-1: сумма EUR и rub_amount');
  ok(digestText.includes('Списание сегодня') && digestText.includes('Списание завтра'), 'L-1: понятные сроки списания');
  ok(!digestText.includes('Пауза не должна прийти'), 'L-1: paused-подписка не попадает в дайджест');
  ok(!digestText.includes('Далёкая не должна прийти'), 'L-1: далёкая подписка не попадает в дайджест');
  const directSubText = notify.buildSubscriptionReminderText({
    name: 'Без курса',
    amount: 7,
    currency: 'USD',
    next_date: '2026-12-24',
    days_left: 1,
  });
  ok(directSubText.includes('Рублёвый эквивалент не указан'), 'L-1: валютная подписка без курса явно помечена');

  /* 9. Сводка «В год / В среднем в месяц / Ближайшее списание», курс ЦБ и сортировка */
  const metricSubs = [
    {
      id: 1,
      name: 'Яндекс Плюс',
      amount: 399,
      currency: 'RUB',
      period: 'monthly',
      next_date: '2027-01-10',
      paused: false,
      is_trial: false,
    },
    {
      id: 2,
      name: 'Годовой тариф',
      amount: 5999,
      currency: 'RUB',
      period: 'yearly',
      next_date: '2027-01-15',
      paused: false,
      is_trial: false,
    },
    {
      id: 3,
      name: 'OpenCode Go',
      amount: 10,
      currency: 'USD',
      period: 'monthly',
      next_date: '2027-01-12',
      paused: false,
      is_trial: false,
    },
    {
      id: 4,
      name: 'USD годовой',
      amount: 20,
      currency: 'USD',
      period: 'yearly',
      next_date: '2027-02-01',
      paused: false,
      is_trial: false,
    },
    {
      id: 5,
      name: 'Каждые 45 дней',
      amount: 900,
      currency: 'RUB',
      period: 'days',
      period_days: 45,
      next_date: '2027-01-20',
      paused: false,
      is_trial: false,
    },
    {
      id: 6,
      name: 'На паузе',
      amount: 100,
      currency: 'RUB',
      period: 'monthly',
      next_date: '2027-01-05',
      paused: true,
      is_trial: false,
    },
    {
      id: 7,
      name: 'Триал',
      amount: 50,
      currency: 'RUB',
      period: 'monthly',
      next_date: '2027-01-08',
      paused: false,
      is_trial: true,
    },
  ];
  eq(subscriptionAnnualNative(metricSubs[0]), 4788, 'годовая сумма: месячная * 12');
  eq(subscriptionAnnualNative(metricSubs[1]), 5999, 'годовая сумма: годовая как есть');
  eq(subscriptionAnnualNative(metricSubs[4]), 7300, 'годовая сумма: каждые 45 дней = 900 * 365/45');
  eq(subscriptionPriceLabel(metricSubs[2]), '$10/мес', 'подпись суммы/период: $10/мес');
  eq(subscriptionPriceLabel(metricSubs[1]), '5\u00A0999\u00A0₽/год', 'подпись суммы/период: 5\u00A0999\u00A0₽/год');
  eq(
    subscriptionPriceLabel(metricSubs[4]),
    '900\u00A0₽/45 дн.',
    'подпись суммы/период: 900\u00A0₽/45 дн.',
  );

  /* 9.1. Эффективная стоимость в месяц из годовой/дневной подписки */
  eq(subscriptionMonthlyNative(metricSubs[1]), 499.92, 'месячный эквивалент: 5\u00A0999\u00A0₽/год → 499,92');
  eq(subscriptionMonthlyNative(metricSubs[3]), 1.67, 'месячный эквивалент: $20/год → $1,67');
  eq(subscriptionMonthlyNative(metricSubs[4]), 600, 'месячный эквивалент: 900\u00A0₽/45 дн. → 600');
  eq(subscriptionMonthlyNative(metricSubs[0]), 399, 'месячный эквивалент: месячная без изменений');
  eq(subscriptionMonthlyNative({ amount: 0, period: 'yearly' }), null, 'месячный эквивалент: сумма 0 → null');
  eq(
    subscriptionMonthlyNative({ amount: 100, period: 'days', period_days: 0 }),
    null,
    'месячный эквивалент: нулевой период дней → null',
  );
  eq(
    subscriptionMonthlyNote(metricSubs[1]),
    '≈ 499,92\u00A0₽/мес при оплате за год',
    'подпись в месяц: годовая RUB',
  );
  eq(
    subscriptionMonthlyNote(metricSubs[3]),
    '≈ $1,67/мес при оплате за год',
    'подпись в месяц: годовая USD в своей валюте',
  );
  eq(
    subscriptionMonthlyNote(metricSubs[4]),
    '≈ 600\u00A0₽/мес (раз в 45 дн.)',
    'подпись в месяц: период в днях',
  );
  eq(subscriptionMonthlyNote(metricSubs[0]), '', 'подпись в месяц: месячная не дублируется');
  eq(
    subscriptionMonthlyNote({ amount: 300, currency: 'RUB', period: 'days', period_days: 30 }),
    '',
    'подпись в месяц: период 30 дней не дублируется',
  );
  eq(formatMonthlyCurrencyTotals({ RUB: 499.92 }), '499,92\u00A0₽/мес', 'итог в месяц: RUB');
  eq(
    formatMonthlyCurrencyTotals({ RUB: 100, USD: 2 }),
    '100\u00A0₽/мес + $2/мес',
    'итог в месяц: несколько валют',
  );
  eq(formatMonthlyCurrencyTotals({}), '0\u00A0₽/мес', 'итог в месяц: пусто → 0\u00A0₽/мес');
  eq(
    formatMonthlyCurrencyTotals({ RUB: 0, USD: 2 }),
    '$2/мес',
    'итог в месяц: нулевая валюта опускается',
  );

  const rated = computeSubscriptionMetrics(metricSubs, { USD: 80, EUR: 90 });
  // RUB: 399*12 + 5999 + 900*365/45 = 18087; USD: (10*12 + 20)*80 = 11200; итого 29287.
  eq(rated.annualRub, 29287, 'сводка с курсом: годовая сумма в\u00A0₽');
  ok(rated.annualText.includes('29\u00A0287\u00A0₽'), 'сводка с курсом: «В год» 29\u00A0287\u00A0₽');
  ok(rated.monthlyText.includes('2\u00A0440,58\u00A0₽'), 'сводка с курсом: «В среднем в месяц» 2\u00A0440,58\u00A0₽');
  eq(rated.nearest && rated.nearest.id, 7, 'ближайшее списание: триал 08.01');
  eq(rated.nearestText, '08.01.2027 · 50\u00A0₽/мес', 'ближайшее списание: дата и сумма');
  eq(rated.hasUnconverted, false, 'сводка с курсом: все валюты сконвертированы');

  const unrated = computeSubscriptionMetrics(metricSubs, {});
  eq(unrated.hasUnconverted, true, 'сводка без курса: есть несконвертированные валюты');
  eq(unrated.annualText, '18\u00A0087\u00A0₽ + $140', 'сводка без курса: «В год» отдельно\u00A0₽ + $');
  eq(unrated.monthlyText, '1\u00A0507,25\u00A0₽ + $11,67', 'сводка без курса: «В среднем в месяц» отдельно');
  eq(unrated.nearestText, '08.01.2027 · 50\u00A0₽/мес', 'ближайшее списание без курса всё равно считается');

  eq(subscriptionMonthlyRub(metricSubs[2], { USD: 80 }), 800, 'валютная подписка: месячный эквивалент в\u00A0₽');
  eq(subscriptionMonthlyRub(metricSubs[2], {}), null, 'валютная подписка без курса: null');
  eq(normalizeSubscriptionSort('amount'), 'amount', 'сортировка: amount');
  eq(normalizeSubscriptionSort('bad'), 'date', 'сортировка: неизвестное → date');
  eq(normalizeSubscriptionSort(null), 'date', 'сортировка: null → date');

  const byDate = sortSubscriptionsForDisplay(metricSubs, 'date', { USD: 80 });
  eq(
    byDate.map((s) => s.id).join(','),
    '7,1,3,2,5,4,6',
    'сортировка по дате: ближайшие сверху, пауза в самом низу',
  );
  const byAmount = sortSubscriptionsForDisplay(metricSubs, 'amount', { USD: 80 });
  eq(
    byAmount.map((s) => s.id).join(','),
    '3,5,2,1,4,7,6',
    'сортировка по сумме: дорогие в\u00A0₽/мес сверху, пауза в самом низу',
  );

  /* 10. Напоминание за 3 дня для годовых и миграция существующих */
  eq(subscriptionRemindDefault('yearly'), 3, 'дефолт напоминания: годовая = 3 дня');
  eq(subscriptionRemindDefault('monthly'), 2, 'дефолт напоминания: месячная = 2 дня');
  eq(subscriptionRemindDefault('days'), 2, 'дефолт напоминания: кастомные дни = 2 дня');

  kv._reset();
  const autoYearly = await cardsLib.saveSubscription({
    name: 'Авто годовая',
    amount: 1200,
    period: 'yearly',
    next_date: '2027-06-01',
  });
  eq(autoYearly.subscription.remind_days, 3, 'новая годовая без remind_days: 3 дня');
  const autoMonthly = await cardsLib.saveSubscription({
    name: 'Авто месячная',
    amount: 300,
    period: 'monthly',
    next_date: '2027-02-01',
  });
  eq(autoMonthly.subscription.remind_days, 2, 'новая месячная без remind_days: 2 дня');

  // Миграция при загрузке/миграции: yearly 2 → 3, кастомные 1/5/7 и месячные не трогаем.
  kv._reset();
  await kv.set('cardminder:subscriptions', [
    {
      id: 1,
      name: 'Год 2 дня',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-10',
      is_trial: false,
      remind_days: 2,
      paused: false,
      owner: '',
    },
    {
      id: 2,
      name: 'Год 1 день',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-11',
      is_trial: false,
      remind_days: 1,
      paused: false,
      owner: '',
    },
    {
      id: 3,
      name: 'Год 5 дней',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-12',
      is_trial: false,
      remind_days: 5,
      paused: false,
      owner: '',
    },
    {
      id: 4,
      name: 'Год 7 дней',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-13',
      is_trial: false,
      remind_days: 7,
      paused: false,
      owner: '',
    },
    {
      id: 5,
      name: 'Месячная 2 дня',
      amount: 400,
      currency: 'RUB',
      period: 'monthly',
      period_days: null,
      next_date: '2027-01-14',
      is_trial: false,
      remind_days: 2,
      paused: false,
      owner: '',
    },
    {
      id: 6,
      name: 'Год без поля',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-15',
      is_trial: false,
      paused: false,
      owner: '',
    },
  ]);
  state = await cardsLib.buildState();
  const reminderById = {};
  for (const sub of state.subscriptions) reminderById[sub.id] = sub.remind_days;
  eq(reminderById[1], 3, 'миграция: годовая с 2 днями → 3');
  eq(reminderById[2], 1, 'миграция: годовая с 1 днём не изменена');
  eq(reminderById[3], 5, 'миграция: годовая с 5 днями не изменена');
  eq(reminderById[4], 7, 'миграция: годовая с 7 днями не изменена');
  eq(reminderById[5], 2, 'миграция: месячная с 2 днями не изменена');
  eq(reminderById[6], 3, 'миграция: годовая без remind_days → 3');
  const storedAfterMigration = await kv.get('cardminder:subscriptions');
  eq(
    storedAfterMigration.find((sub) => sub.id === 1).remind_days,
    3,
    'миграция сохранена в KV',
  );
  ok(
    state.notification_timelines.d90.some(
      (ev) => ev.kind === 'subscription' && ev.subscription_id === 1 && ev.date === '2027-01-07',
    ),
    'миграция: напоминание за 3 дня попало в таймлайн (10.01 − 3 = 07.01)',
  );

  // Импорт старого бэкапа: yearly 2 → 3, custom 5 сохраняется.
  kv._reset();
  const reminderBackup = await cardsLib.buildBackup();
  reminderBackup.subscriptions = [
    {
      id: 1,
      name: 'Импорт год 2',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-10',
      is_trial: false,
      remind_days: 2,
      paused: false,
      owner: '',
    },
    {
      id: 2,
      name: 'Импорт год 5',
      amount: 1200,
      currency: 'RUB',
      period: 'yearly',
      period_days: null,
      next_date: '2027-01-11',
      is_trial: false,
      remind_days: 5,
      paused: false,
      owner: '',
    },
  ];
  await cardsLib.restoreBackup({ backup: reminderBackup });
  state = await cardsLib.buildState();
  eq(
    state.subscriptions.find((sub) => sub.id === 1).remind_days,
    3,
    'импорт бэкапа: yearly 2 → 3',
  );
  eq(
    state.subscriptions.find((sub) => sub.id === 2).remind_days,
    5,
    'импорт бэкапа: yearly 5 сохранены',
  );

  /* 11. Курс ЦБ РФ: парсинг XML/JSON, KV-кэш и офлайн-фолбэк */
  const xmlSample =
    '<?xml version="1.0" encoding="windows-1251"?>' +
    '<ValCurs Date="30.12.2026" name="Foreign Currency Market">' +
    '<Valute ID="R01235"><NumCode>840</NumCode><CharCode>USD</CharCode><Nominal>1</Nominal><Name>Доллар США</Name><Value>78,1234</Value></Valute>' +
    '<Valute ID="R01239"><NumCode>978</NumCode><CharCode>EUR</CharCode><Nominal>1</Nominal><Name>Евро</Name><Value>91,5678</Value></Valute>' +
    '<Valute ID="R01375"><NumCode>392</NumCode><CharCode>JPY</CharCode><Nominal>100</Nominal><Name>Иена</Name><Value>52,5000</Value></Valute>' +
    '</ValCurs>';
  const parsedXml = parseCbrXmlRates(xmlSample);
  eq(parsedXml.date, '2026-12-30', 'ЦБ XML: дата курса');
  eq(parsedXml.rates.USD, 78.1234, 'ЦБ XML: USD');
  eq(parsedXml.rates.EUR, 91.5678, 'ЦБ XML: EUR');
  eq(parsedXml.rates.JPY, 0.525, 'ЦБ XML: номинал 100 → курс за 1');
  eq(parseCbrXmlRates('<html>error</html>'), null, 'ЦБ XML: мусор → null');

  const mirrorSample = JSON.stringify({
    Date: '2026-12-30T11:30:00+03:00',
    Valute: {
      USD: { CharCode: 'USD', Nominal: 1, Value: 78.5 },
      EUR: { CharCode: 'EUR', Nominal: 1, Value: 92.25 },
    },
  });
  const parsedMirror = parseCbrMirrorRates(mirrorSample);
  eq(parsedMirror.date, '2026-12-30', 'зеркало ЦБ JSON: дата');
  eq(parsedMirror.rates.USD, 78.5, 'зеркало ЦБ JSON: USD');
  eq(parsedMirror.rates.EUR, 92.25, 'зеркало ЦБ JSON: EUR');
  eq(parseCbrMirrorRates('not json'), null, 'зеркало ЦБ JSON: мусор → null');

  function makeMemoryStore() {
    const map = new Map();
    return {
      map,
      async get(key) {
        return map.has(key) ? JSON.parse(JSON.stringify(map.get(key))) : null;
      },
      async set(key, value) {
        map.set(key, JSON.parse(JSON.stringify(value)));
        return true;
      },
    };
  }
  const store = makeMemoryStore();
  let fetchCalls = 0;
  const okFetch = async () => {
    fetchCalls++;
    return { ok: true, status: 200, text: async () => xmlSample };
  };
  const firstRates = await fetchCbrRates({
    fetchFn: okFetch,
    kvStore: store,
    nowMs: Date.parse('2026-12-29T10:00:00Z'),
    timeoutMs: 1000,
  });
  eq(firstRates.ok, true, 'ЦБ: первый запрос успешен');
  eq(firstRates.source, 'cbr', 'ЦБ: источник официальный XML');
  eq(firstRates.rates.USD, 78.1234, 'ЦБ: USD в ответе');
  eq(firstRates.cached, false, 'ЦБ: свежий ответ не из кэша');
  eq(fetchCalls, 1, 'ЦБ: один сетевой запрос');
  ok(store.map.has(CBR_CACHE_KEY), 'ЦБ: успешный курс сохранён в KV');

  const fromFreshCache = await fetchCbrRates({
    fetchFn: async () => {
      fetchCalls++;
      throw new Error('network should not be called');
    },
    kvStore: store,
    nowMs: Date.parse('2026-12-29T11:00:00Z'),
    timeoutMs: 1000,
  });
  eq(fromFreshCache.cached, true, 'ЦБ: свежий кэш отдаётся без сети');
  eq(fromFreshCache.rates.USD, 78.1234, 'ЦБ: курс из кэша');
  eq(fetchCalls, 1, 'ЦБ: сеть повторно не вызывалась');

  const staleOffline = await fetchCbrRates({
    fetchFn: async () => {
      fetchCalls++;
      return { ok: false, status: 503 };
    },
    kvStore: store,
    nowMs: Date.parse('2026-12-29T20:00:00Z'),
    timeoutMs: 1000,
    ttlMs: 1000,
  });
  eq(staleOffline.ok, true, 'ЦБ офлайн: последний успешный кэш доступен');
  eq(staleOffline.stale, true, 'ЦБ офлайн: кэш помечен stale');
  eq(staleOffline.rates.EUR, 91.5678, 'ЦБ офлайн: курс EUR из кэша');
  eq(fetchCalls, 3, 'ЦБ офлайн: пробовали XML и зеркало');

  const mirrorStore = makeMemoryStore();
  const mirrorRates = await fetchCbrRates({
    fetchFn: async (url) => {
      if (String(url).includes('cbr.ru')) return { ok: false, status: 503 };
      return { ok: true, status: 200, text: async () => mirrorSample };
    },
    kvStore: mirrorStore,
    nowMs: Date.parse('2026-12-29T10:00:00Z'),
    timeoutMs: 1000,
  });
  eq(mirrorRates.ok, true, 'ЦБ: резервное зеркало JSON работает');
  eq(mirrorRates.source, 'cbr-mirror', 'ЦБ: источник — зеркало');
  eq(mirrorRates.rates.USD, 78.5, 'ЦБ: курс из зеркала');

  const noCacheRates = await fetchCbrRates({
    fetchFn: async () => ({ ok: false, status: 500 }),
    kvStore: makeMemoryStore(),
    nowMs: Date.parse('2026-12-29T10:00:00Z'),
    timeoutMs: 1000,
  });
  eq(noCacheRates.ok, false, 'ЦБ без кэша и сети: ok=false');
  eq(Object.keys(noCacheRates.rates).length, 0, 'ЦБ без кэша и сети: пустые курсы');

  console.log(`ALL SUBSCRIPTION TESTS PASSED (${checks} assertions)`);
} finally {
  restoreNow();
}
