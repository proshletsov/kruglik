// Модульные проверки логики НС, dirty-состояния формы, парсера/форматтеров
// числовых полей, сумм, масок карт и импорта старого снимка.
// Запуск: node --test scripts/test-savings.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./mock-loader.mjs', import.meta.url);

const format = await import('../webapp/src/format.js');
const savings = await import('../tgcloud/lib/savings.js');
const { kv } = await import('./mock-sdk.mjs');
const cardsLib = await import('../tgcloud/lib/cards.js');

function debtData(options) {
  const opts = options || {};
  const accounts = opts.primaryName
    ? [
        {
          id: 1,
          type: 'savings',
          name: opts.primaryName,
          balance: opts.primaryBalance,
          is_primary_savings: true,
        },
      ]
    : [];
  return {
    accounts,
    primary_savings_account_id: opts.primaryName ? 1 : null,
    savings: {
      rate: opts.rate != null ? opts.rate : 13.5,
      amount: opts.totalDebt,
      savings_override: opts.manual,
      balance_source: 'manual',
    },
    settings: {
      rate: opts.rate != null ? opts.rate : 13.5,
      savings_override: opts.manual,
    },
    totals: { total: opts.totalDebt },
  };
}

test('NS-01: основной НС важнее ручного поля', () => {
  const data = debtData({
    primaryName: 'Накопительный',
    primaryBalance: 600000,
    manual: 770958.38,
    totalDebt: 770958.38,
  });
  const info = savings.resolveSavingsBalance(data);
  assert.equal(info.source, 'primary_account');
  assert.equal(info.amount, 600000);
  assert.equal(info.status, 'Источник: основной НС («Накопительный»)');
});

test('NS-02: нулевой баланс основного НС — валидная ветка основного НС', () => {
  const data = debtData({
    primaryName: 'Резерв',
    primaryBalance: 0,
    manual: 500000,
    totalDebt: 770958.38,
  });
  const info = savings.resolveSavingsBalance(data);
  assert.equal(info.source, 'primary_account');
  assert.equal(info.amount, 0);
  assert.equal(info.status, 'Источник: основной НС («Резерв»)');
});

test('NS-03: ручная сумма НС при отсутствии основного НС', () => {
  const data = debtData({
    primaryName: null,
    manual: 770958.38,
    totalDebt: 770958.38,
  });
  const info = savings.resolveSavingsBalance(data);
  assert.equal(info.source, 'manual');
  assert.equal(info.amount, 770958.38);
  assert.equal(info.status, 'Источник: ручная сумма НС');
});

test('NS-04: пустое ручное поле → расчёт по сумме долга', () => {
  const data = debtData({
    primaryName: null,
    manual: '',
    totalDebt: 770958.38,
  });
  const info = savings.resolveSavingsBalance(data);
  assert.equal(info.source, 'fallback');
  assert.equal(info.amount, 770958.38);
  assert.equal(info.status, 'Баланс НС не указан — расчёт по сумме долга');
});

test('NS-05: невалидная ручная сумма отклоняется → fallback на долг', () => {
  for (const bad of ['abc', '-100']) {
    const data = debtData({
      primaryName: null,
      manual: bad,
      totalDebt: 770958.38,
    });
    const info = savings.resolveSavingsBalance(data);
    assert.equal(info.source, 'fallback', `manual=${bad}`);
    assert.equal(info.amount, 770958.38, `manual=${bad}`);
    assert.equal(
      info.status,
      'Баланс НС не указан — расчёт по сумме долга',
      `manual=${bad}`,
    );
  }
});

test('NS-06: dirty-подсказка при изменении ставки и сброс после сохранения', () => {
  const saved = debtData({
    primaryName: null,
    manual: 770958.38,
    totalDebt: 770958.38,
    rate: 13.5,
  });
  const source = savings.resolveSavingsBalance(saved);
  const savedCalc = savings.calculateSavingsProjection(source.amount, saved.savings.rate, {
    today: '2026-12-31',
  });
  assert.equal(savedCalc.rate, 13.5);
  assert.equal(savedCalc.monthly, 8839.62);

  const draft = { rate: '14', override: '770 958,38' };
  assert.equal(savings.isSavingsSettingsDirty(saved, draft), true);
  assert.equal(savings.getSavingsDirtyHint(saved, draft), savings.SAVINGS_DIRTY_HINT);
  assert.equal(
    savings.getSavingsDirtyHint(saved, draft),
    'Есть несохранённые изменения до нажатия «Сохранить ставку»',
  );
  // Несохранённый черновик не меняет сохранённый расчёт (ставка 13.5).
  assert.equal(saved.savings.rate, 13.5);
  assert.equal(saved.settings.rate, 13.5);

  const afterSave = {
    ...saved,
    savings: { ...saved.savings, rate: 14 },
    settings: { ...saved.settings, rate: 14 },
  };
  assert.equal(savings.isSavingsSettingsDirty(afterSave, { rate: '14', override: '770 958,38' }), false);
  assert.equal(savings.getSavingsDirtyHint(afterSave, { rate: '14', override: '770 958,38' }), '');
});

test('NS-07: изменение суммы и возврат к сохранённой сбрасывает dirty', () => {
  const saved = debtData({
    primaryName: null,
    manual: 770958.38,
    totalDebt: 770958.38,
  });
  assert.equal(
    savings.isSavingsSettingsDirty(saved, { rate: '13.5', override: '744 062,70' }),
    true,
  );
  assert.equal(
    savings.getSavingsDirtyHint(saved, { rate: '13.5', override: '744 062,70' }),
    savings.SAVINGS_DIRTY_HINT,
  );
  assert.equal(
    savings.isSavingsSettingsDirty(saved, { rate: '13.5', override: '770 958,38' }),
    false,
  );
  assert.equal(
    savings.getSavingsDirtyHint(saved, { rate: '13.5', override: '770958.38' }),
    '',
  );
});

test('Числовые поля: парсинг и форматирование на blur', () => {
  const cases = [
    ['770958.38', 770958.38, '770\u00A0958,38'],
    ['103367,33', 103367.33, '103\u00A0367,33'],
    ['770 958,38', 770958.38, '770\u00A0958,38'],
    ['770\u00A0958.38', 770958.38, '770\u00A0958,38'],
    ['1 000 000', 1000000, '1\u00A0000\u00A0000'],
    ['26 895,68 ₽', 26895.68, '26\u00A0895,68'],
  ];
  for (const [raw, num, formatted] of cases) {
    assert.equal(format.parseNumberField(raw), num, `parse ${raw}`);
    assert.equal(format.formatNumberInput(raw), formatted, `blur ${raw}`);
  }
  for (const empty of ['', ' ']) {
    assert.equal(format.parseNumberField(empty), null, `parse empty ${JSON.stringify(empty)}`);
    assert.equal(format.formatNumberInput(empty), '', `blur empty ${JSON.stringify(empty)}`);
  }
  for (const bad of ['12,34,56', 'abc']) {
    assert.equal(format.parseNumberField(bad), null, `parse bad ${bad}`);
    assert.ok(!String(format.formatNumberInput(bad)).includes('NaN'), `no NaN ${bad}`);
    assert.equal(format.formatNumberInput(bad), bad, `invalid not overwritten ${bad}`);
  }
});

test('Форматтеры сумм и масок карт', () => {
  assert.equal(format.fmtMoney(8839.62), '8\u00A0839,62\u00A0₽');
  assert.equal(format.fmtMoney(770958.38), '770\u00A0958,38\u00A0₽');
  for (const value of [8839.62, 770958.38]) {
    const out = format.fmtMoney(value);
    assert.ok(!out.includes(' '), `no ASCII space in ${out}`);
    assert.ok(!/[\u202F\u2009]/.test(out), `no narrow spaces in ${out}`);
  }

  assert.equal(format.formatCardSuffix('..0775'), '*0775');
  assert.equal(format.formatCardSuffix('*3754'), '*3754');
  assert.equal(format.formatCardSuffix('••3013'), '*3013');
  assert.equal(format.formatCardSuffix('0775'), '*0775');
  assert.equal(format.formatCardSuffix(''), '');
  assert.equal(format.formatCardSuffix(null), '');
  assert.equal(format.formatCardName('Альфа-Банк ..0775'), 'Альфа-Банк *0775');
  assert.equal(format.formatCardName(''), '');
  assert.equal(format.formatCardName(null), '');
});

test('Общая функция дохода НС: календарный и среднемесячный расчёт', () => {
  const calendar = savings.calculateSavingsIncome(770958.38, 13.5, { days: 31 });
  assert.equal(calendar.value, 8839.62);
  assert.equal(calendar.periodLabel, 'за 31 дн.');

  const average = savings.calculateSavingsIncome(770958.38, 13.5, { average: true });
  assert.equal(average.value, 8673.28);
  assert.equal(average.periodLabel, 'в среднем за мес.');
  assert.equal(
    '≈' + format.fmtMoney(Math.round(average.value)) + '/мес',
    '≈8\u00A0673\u00A0₽/мес',
  );

  const projection = savings.calculateSavingsProjection(770958.38, 13.5, {
    today: '2026-12-31',
  });
  assert.equal(projection.monthly, 8839.62);
  assert.equal(projection.monthly_period_label, 'за 31 дн.');
  assert.equal(projection.average_monthly, 8673.28);
  assert.equal(projection.average_monthly_period_label, 'в среднем за мес.');
});

test('Импорт старого снимка: строка в savings_override и суффикс «..0775»', async () => {
  kv._reset();
  const oldSnapshot = {
    exported_at: '2026-12-20T10:00:00.000Z',
    settings: { rate: 13.5, savings_override: '770958.38' },
    cards: [
      {
        id: 1,
        owner: 'me',
        name: 'Альфа-Банк ..0775',
        type: 'floating_grace',
        debt: 770958.38,
        due_date: '2027-01-20',
        grace_days: 100,
      },
    ],
    accounts: [],
    subscriptions: [],
    transactions: [],
    history: [],
    savings_history: [],
  };
  const restored = await cardsLib.restoreBackup({ backup: JSON.stringify(oldSnapshot) });
  assert.equal(restored.restored, true);
  const state = await cardsLib.buildState();
  assert.equal(state.cards[0].name, 'Альфа-Банк ..0775');
  assert.equal(format.formatCardName(state.cards[0].name), 'Альфа-Банк *0775');
  assert.equal(state.savings.balance_source, 'manual');
  assert.equal(state.savings.amount, 770958.38);
  assert.equal(state.savings.balance_status, 'Источник: ручная сумма НС');
  const info = savings.resolveSavingsBalance(state);
  assert.equal(info.source, 'manual');
  assert.equal(info.amount, 770958.38);
  assert.equal(info.status, 'Источник: ручная сумма НС');
});
