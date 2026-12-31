// Проверка хелперов форматирования/экранирования (src/format.js):
// — дедупликация с ядром tgcloud/lib (единый источник истины);
// — авто-экранирование h() и проход raw() (XSS-защита).
// Запуск: node scripts/test-format.mjs

import assert from 'node:assert/strict';

import {
  esc,
  round2,
  fmtMoney,
  parseDecimal,
  mskDateString,
  formatDateRu,
  formatMonthRu,
  formatDateTimeMsk,
  addDaysClient,
  daysBetweenClient,
  parseNumberField,
  formatNumberInput,
  formatCardSuffix,
  formatCardName,
  h,
  raw,
} from '../webapp/src/format.js';

import {
  nbspText,
  nowrapHtml,
  moneyHtml,
  currencyHtml,
  percentText,
  percentHtml,
  moneyText,
  dateHtml,
  wrapNumericUnits,
  currencyTotalsHtml,
} from '../webapp/src/format-ui.js';

import {
  escapeHtml,
  round2 as coreRound2,
  formatMoney as coreFormatMoney,
} from '../tgcloud/lib/format.js';
import {
  mskDateString as coreMskDateString,
  formatDateRu as coreFormatDateRu,
} from '../tgcloud/lib/dates.js';
import {
  resolveSavingsBalance,
  isSavingsSettingsDirty,
  calculateSavingsIncome,
  calculateSavingsProjection,
} from '../tgcloud/lib/savings.js';

let n = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  n++;
}
function eq(a, b, msg) {
  assert.equal(a, b, msg);
  n++;
}

// Дедупликация с ядром: алиасы должны совпадать по поведению.
eq(esc('<b>&"\''), escapeHtml('<b>&"\''), 'esc должен совпадать с escapeHtml');
eq(round2(2.675), coreRound2(2.675), 'round2 совпадает с ядром');
eq(fmtMoney(1234.5), coreFormatMoney(1234.5), 'fmtMoney совпадает с formatMoney ядра');
const TS = Date.parse('2026-03-05T00:00:00Z');
eq(
  mskDateString(TS),
  coreMskDateString(TS),
  'mskDateString совпадает с ядром',
);
eq(formatDateRu('2026-03-05'), coreFormatDateRu('2026-03-05'), 'formatDateRu совпадает с ядром');

// Экранирование.
eq(esc('<a b="c">&\'d'), '&lt;a b=&quot;c&quot;&gt;&amp;&#39;d', 'esc экранирует <>"&\'');

// h() авто-экранирует вставки.
eq(h`<b>${'<script>'}</b>`, '<b>&lt;script&gt;</b>', 'h экранирует вставку');
eq(h`${1}${2}`, '12', 'h приводит числа к строке');
eq(h`a${null}b${undefined}c`, 'abc', 'h: null/undefined → пусто');

// raw() пропускается без повторного экранирования.
eq(h`<div>${raw('<b>x</b>')}</div>`, '<div><b>x</b></div>', 'raw не экранируется повторно');
eq(
  h`<i>${raw('<u>y</u>')}${'<z>'}</i>`,
  '<i><u>y</u>&lt;z&gt;</i>',
  'raw + обычная вставка вместе',
);

// Числа/даты.
eq(fmtMoney(-1234.5), '−1\u00A0234,50\u00A0₽', 'fmtMoney форматирует отрицательные с NBSP');
eq(fmtMoney(770958.38), '770\u00A0958,38\u00A0₽', 'fmtMoney: NBSP в разрядах и перед ₽');
ok(!/[ \u202F\u2009]/.test(fmtMoney(1234567.89)), 'fmtMoney не содержит обычных пробелов');
eq(parseDecimal('1 234,5'), 1234.5, 'parseDecimal: пробелы и запятая');
eq(parseDecimal('770958.38'), 770958.38, 'parseDecimal: точка');
eq(parseDecimal('770 958,38'), 770958.38, 'parseDecimal: пробел и запятая');
eq(parseDecimal('1,234.56'), 1234.56, 'parseDecimal: запятая-разряд и точка-дробь');
eq(parseDecimal('1.234,56'), 1234.56, 'parseDecimal: точка-разряд и запятая-дробь');
eq(parseDecimal('1 234 567'), 1234567, 'parseDecimal: пробелы-разряды');
ok(Number.isNaN(parseDecimal('')), 'parseDecimal пусто → NaN');
ok(Number.isNaN(parseDecimal('12,34,56')), 'parseDecimal: битые разряды → NaN');
eq(parseNumberField('770958.38'), 770958.38, 'parseNumberField: точка');
eq(parseNumberField('26 895,68 ₽'), 26895.68, 'parseNumberField: пробелы, запятая и ₽');
eq(parseNumberField(''), null, 'parseNumberField: пусто → null');
eq(parseNumberField(' '), null, 'parseNumberField: пробел → null');
eq(parseNumberField('abc'), null, 'parseNumberField: abc → null');
eq(parseNumberField('-100'), -100, 'parseNumberField: отрицательное число');
eq(formatNumberInput('770958.38'), '770\u00A0958,38', 'formatNumberInput: точка и дробь');
eq(formatNumberInput('770958,38'), '770\u00A0958,38', 'formatNumberInput: запятая и дробь');
eq(formatNumberInput('1 234,50'), '1\u00A0234,50', 'formatNumberInput: сохраняет дробную часть');
eq(formatNumberInput('1 000 000'), '1\u00A0000\u00A0000', 'formatNumberInput: целое без ,00');
eq(formatNumberInput('26 895,68 ₽'), '26\u00A0895,68', 'formatNumberInput: убирает ₽');
eq(formatNumberInput(''), '', 'formatNumberInput: пусто → пусто');
eq(formatNumberInput('abc'), 'abc', 'formatNumberInput: нечисловое → как есть');
eq(formatCardSuffix('..0775'), '*0775', 'formatCardSuffix: ..XXXX');
eq(formatCardSuffix('*3754'), '*3754', 'formatCardSuffix: *XXXX');
eq(formatCardSuffix('••3013'), '*3013', 'formatCardSuffix: ••XXXX');
eq(formatCardSuffix('0775'), '*0775', 'formatCardSuffix: голые 4 цифры');
eq(formatCardSuffix(''), '', 'formatCardSuffix: пусто → пусто');
eq(formatCardSuffix(null), '', 'formatCardSuffix: null → пусто');
eq(formatCardName('Альфа-Банк ..0775'), 'Альфа-Банк *0775', 'formatCardName: ..XXXX → *XXXX');
eq(formatCardName('ВТБ *3754'), 'ВТБ *3754', 'formatCardName: *XXXX без изменений');
eq(formatCardName('Сбер ...1234'), 'Сбер *1234', 'formatCardName: многоточие → *XXXX');
eq(formatCardName('0775'), '*0775', 'formatCardName: голый суффикс → *XXXX');
eq(formatCardName(null), '', 'formatCardName: null → пусто');
eq(formatMonthRu('2026-03'), 'Март 2026', 'formatMonthRu');
eq(addDaysClient('2026-02-28', 1), '2026-03-01', 'addDaysClient');
eq(daysBetweenClient('2026-01-01', '2026-01-05'), 4, 'daysBetweenClient');
eq(formatDateTimeMsk('2026-03-05T08:00:00Z'), '05.03.2026 11:00', 'formatDateTimeMsk (МСК)');

// UI-форматирование (format-ui.js): nowrap-обёртки и неразрывные пробелы.
const NBSP = '\u00A0';
eq(nbspText('1 000 ₽'), '1\u00A0000\u00A0₽', 'nbspText заменяет пробелы на NBSP');
eq(
  nowrapHtml('5 дн.'),
  '<span class="nowrap">5\u00A0дн.</span>',
  'nowrapHtml оборачивает в .nowrap',
);
eq(
  moneyHtml(1234.5),
  '<span class="nowrap">1\u00A0234,50\u00A0₽</span>',
  'moneyHtml форматирует сумму в nowrap',
);
eq(
  currencyHtml(10, 'USD'),
  '<span class="nowrap">$10</span>',
  'currencyHtml форматирует валюту',
);
eq(percentText(12.345), '12,35%', 'percentText округляет и использует запятую');
eq(percentText('12,5'), '12,5%', 'percentText принимает запятую');
eq(percentText('n/a'), 'n/a%', 'percentText: нечисловое значение с %');
eq(percentHtml(10), '<span class="nowrap">10%</span>', 'percentHtml оборачивает процент');
eq(moneyText(1234.5), '1\u00A0234,50\u00A0₽', 'moneyText возвращает текст с NBSP');
eq(dateHtml(''), '', 'dateHtml: пустая дата → пусто');
eq(
  dateHtml('05.03.2026'),
  '<span class="nowrap">05.03.2026</span>',
  'dateHtml оборачивает дату',
);
eq(
  wrapNumericUnits('Сумма 1 000 ₽ и 5%'),
  'Сумма <span class="nowrap">1\u00A0000\u00A0₽</span> и <span class="nowrap">5%</span>',
  'wrapNumericUnits экранирует и оборачивает суммы/проценты',
);
eq(
  wrapNumericUnits('<b>10 дн.</b>'),
  '&lt;b&gt;<span class="nowrap">10\u00A0дн.</span>&lt;/b&gt;',
  'wrapNumericUnits экранирует HTML',
);
eq(
  currencyTotalsHtml({ RUB: 1000, USD: 20 }),
  '<span class="nowrap">1\u00A0000\u00A0₽</span> + <span class="nowrap">$20</span>',
  'currencyTotalsHtml форматирует итоги по валютам',
);
ok(NBSP.length === 1, 'NBSP — один символ');

// Три состояния источника баланса НС.
const primarySource = resolveSavingsBalance({
  accounts: [{ id: 1, type: 'savings', name: 'Копилка', balance: 120000, is_primary_savings: true }],
  primary_savings_account_id: 1,
  savings: { rate: 16.5, amount: 50000, savings_override: 50000 },
  settings: { rate: 16.5, savings_override: 50000 },
  totals: { total: 100000 },
});
eq(primarySource.source, 'primary_account', 'источник 1: основной НС');
eq(primarySource.amount, 120000, 'источник 1: берём баланс основного НС');
eq(primarySource.status, 'Источник: основной НС («Копилка»)', 'источник 1: текст статуса');

const manualSource = resolveSavingsBalance({
  accounts: [],
  savings: { rate: 16.5, amount: 770958.38, savings_override: 770958.38 },
  settings: { rate: 16.5, savings_override: 770958.38 },
  totals: { total: 100000 },
});
eq(manualSource.source, 'manual', 'источник 2: ручная сумма');
eq(manualSource.amount, 770958.38, 'источник 2: берём ручную сумму');
eq(manualSource.status, 'Источник: ручная сумма НС', 'источник 2: текст статуса');

const fallbackSource = resolveSavingsBalance({
  accounts: [],
  savings: { rate: 16.5, amount: 100000, savings_override: null },
  settings: { rate: 16.5, savings_override: null },
  totals: { total: 100000 },
});
eq(fallbackSource.source, 'fallback', 'источник 3: расчёт по долгу');
eq(fallbackSource.amount, 100000, 'источник 3: сумма долга');
eq(
  fallbackSource.status,
  'Баланс НС не указан — расчёт по сумме долга',
  'источник 3: текст статуса',
);
eq(
  resolveSavingsBalance(
    { accounts: [], totals: { total: 100000 }, settings: { savings_override: 770958.38 } },
    { overrideProvided: true, overrideAmount: '770 958,38' },
  ).source,
  'manual',
  'живое превью: заполненное поле — ручная сумма',
);

// Dirty-состояние ставки и ручной суммы.
const dirtyBase = {
  accounts: [],
  savings: { rate: 16.5, amount: 100000, savings_override: 50000 },
  settings: { rate: 16.5, savings_override: 50000 },
  totals: { total: 100000 },
};
eq(isSavingsSettingsDirty(dirtyBase, { rate: '16.5', override: '50 000' }), false, 'dirty: без изменений');
eq(isSavingsSettingsDirty(dirtyBase, { rate: '18', override: '50 000' }), true, 'dirty: ставка изменена');
eq(isSavingsSettingsDirty(dirtyBase, { rate: '16.5', override: '60 000' }), true, 'dirty: сумма изменена');

// Единая функция дохода НС: значение + подпись периода.
const incDec = calculateSavingsIncome(100000, 20, { days: 31 });
eq(incDec.periodLabel, 'за 31 дн.', 'доход НС: подпись календарного месяца');
eq(incDec.value, 1698.63, 'доход НС: 100000 × 20% × 31 / 365');
const incAvg = calculateSavingsIncome(100000, 20, { average: true });
eq(incAvg.periodLabel, 'в среднем за мес.', 'доход НС: подпись среднемесячного');
eq(incAvg.value, 1666.67, 'доход НС: 100000 × 20% / 12');
const proj = calculateSavingsProjection(100000, 20, { today: '2026-12-22' });
eq(proj.monthly, 1698.63, 'проекция НС: календарный месяц');
eq(proj.monthly_period_label, 'за 31 дн.', 'проекция НС: подпись периода');
eq(proj.daily, 54.79, 'проекция НС: доход в день');

console.log(`ALL FORMAT TESTS PASSED (${n} assertions)`);
