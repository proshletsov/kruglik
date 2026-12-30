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
eq(fmtMoney(-1234.5), '−1 234,50 ₽', 'fmtMoney форматирует отрицательные');
eq(parseDecimal('1 234,5'), 1234.5, 'parseDecimal: пробелы и запятая');
ok(Number.isNaN(parseDecimal('')), 'parseDecimal пусто → NaN');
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

console.log(`ALL FORMAT TESTS PASSED (${n} assertions)`);
