// Unit-тесты тарифов кредитных карт, разовых комиссий, процентов без грейса
// и неустойки 20% годовых (353-ФЗ). Запуск: node scripts/test-tariffs.mjs

import { register } from 'node:module';
import assert from 'node:assert/strict';

register('./mock-loader.mjs', import.meta.url);

const { kv } = await import('./mock-sdk.mjs');
const tariffs = await import('../tgcloud/lib/tariffs.js');
const picker = await import('../tgcloud/lib/picker.js');
const cardsLib = await import('../tgcloud/lib/cards.js');
const ledger = await import('../tgcloud/lib/ledger.js');
const notify = await import('../tgcloud/lib/notify.js');
const { CARD_TEMPLATES } = await import('../webapp/src/constants.js');

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.equal(
    actual,
    expected,
    `${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
  checks++;
}
function near(actual, expected, msg) {
  ok(Math.abs(Number(actual) - Number(expected)) < 0.01, `${msg}: expected ~${expected}, got ${actual}`);
  checks++;
}
function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

const REAL_NOW = Date.now;
const NOW = Date.parse('2026-12-25T10:00:00Z');
Date.now = () => NOW;

async function resetEmptyCards() {
  kv._reset();
  await kv.set('cardminder:cards', []);
}

const {
  CARD_TARIFFS,
  detectBankKey,
  getCardTariff,
  resolveCardTariff,
  calculateCashCommission,
  DEFAULT_INTEREST_RATE,
  DEFAULT_CASH_INTEREST_RATE,
  DEFAULT_CASH_FEE_PERCENT,
  DEFAULT_CASH_FEE_FIXED,
} = tariffs;
const { calculateMissedGracePenalty, normalizeInterestRate } = picker;

try {
  /* 1. Справочник тарифов и определение банка */
  eq(CARD_TARIFFS.alfa.purchaseRate, 58.99, 'Альфа: ставка покупок');
  eq(CARD_TARIFFS.alfa.cashRate, 69.99, 'Альфа: ставка наличных/переводов');
  eq(CARD_TARIFFS.alfa.feePercent, 5.9, 'Альфа: процент комиссии');
  eq(CARD_TARIFFS.alfa.feeFixed, 590, 'Альфа: фикс комиссии');
  eq(CARD_TARIFFS.alfa.freeLimit, 0, 'Альфа: бесплатный лимит 0');
  eq(CARD_TARIFFS.sber.purchaseRate, 49.8, 'Сбер: ставка покупок');
  eq(CARD_TARIFFS.sber.cashRate, 49.8, 'Сбер: ставка наличных');
  eq(CARD_TARIFFS.vtb.purchaseRate, 49.9, 'ВТБ: ставка покупок');
  eq(CARD_TARIFFS.vtb.cashRate, 59.9, 'ВТБ: ставка наличных');
  eq(CARD_TARIFFS.tbank.purchaseRate, 49.9, 'Т-Банк: ставка покупок');
  eq(CARD_TARIFFS.tbank.cashRate, 59.9, 'Т-Банк: ставка наличных');
  eq(CARD_TARIFFS.tbank.feePercent, 4.9, 'Т-Банк: процент комиссии');
  eq(CARD_TARIFFS.tbank.feeFixed, 490, 'Т-Банк: фикс комиссии');
  eq(CARD_TARIFFS.other.purchaseRate, 49.9, 'Остальные: ставка покупок');
  eq(CARD_TARIFFS.other.cashRate, 59.9, 'Остальные: ставка наличных');
  eq(CARD_TARIFFS.other.feePercent, 5.9, 'Остальные: процент комиссии');
  eq(CARD_TARIFFS.other.feeFixed, 590, 'Остальные: фикс комиссии');
  eq(DEFAULT_INTEREST_RATE, 49.9, 'DEFAULT_INTEREST_RATE = 49.9');
  eq(DEFAULT_CASH_INTEREST_RATE, 59.9, 'DEFAULT_CASH_INTEREST_RATE = 59.9');
  eq(DEFAULT_CASH_FEE_PERCENT, 5.9, 'DEFAULT_CASH_FEE_PERCENT = 5.9');
  eq(DEFAULT_CASH_FEE_FIXED, 590, 'DEFAULT_CASH_FEE_FIXED = 590');
  eq(normalizeInterestRate(undefined), 49.9, 'normalizeInterestRate: дефолт 49.9');

  eq(detectBankKey('Альфа-Банк *1234'), 'alfa', 'банк: Альфа');
  eq(detectBankKey('Alfa Card'), 'alfa', 'банк: Alfa');
  eq(detectBankKey('СберКарта 120 дней'), 'sber', 'банк: Сбер');
  eq(detectBankKey('Сбербанк'), 'sber', 'банк: Сбербанк');
  eq(detectBankKey('ВТБ *3754'), 'vtb', 'банк: ВТБ');
  eq(detectBankKey('Т-Банк Платинум'), 'tbank', 'банк: Т-Банк');
  eq(detectBankKey('Тинькофф Кредитка'), 'tbank', 'банк: Тинькофф');
  eq(detectBankKey('Газпромбанк'), 'other', 'банк: остальные');
  eq(getCardTariff('Сбербанк').feeFixed, 590, 'getCardTariff: Сбер');

  /* 2. resolveCardTariff: миграция легаси-ставок и сохранение кастома */
  const alfaDefault = resolveCardTariff({ name: 'Альфа-Банк *0001' });
  near(alfaDefault.purchaseRate, 58.99, 'Альфа без ставки → 58.99');
  near(alfaDefault.cashRate, 69.99, 'Альфа без ставки наличных → 69.99');
  near(alfaDefault.cashFeePercent, 5.9, 'Альфа комиссия %');
  near(alfaDefault.cashFeeFixed, 590, 'Альфа комиссия фикс');
  const legacyMigrated = resolveCardTariff({
    name: 'Альфа-Банк *0002',
    interest_rate_purchase: 29.9,
  });
  near(legacyMigrated.purchaseRate, 58.99, 'старая ставка 29.9 → ставка банка');
  const legacy294 = resolveCardTariff({
    name: 'СберКарта',
    interest_rate_purchase: 29.4,
  });
  near(legacy294.purchaseRate, 49.8, 'старая ставка 29.4 → ставка Сбера');
  const customRate = resolveCardTariff({
    name: 'СберКарта',
    interest_rate_purchase: 35,
    interest_rate_cash: 45,
    cash_fee_percent: 2,
    cash_fee_fixed: 100,
  });
  near(customRate.purchaseRate, 35, 'пользовательская ставка покупок сохраняется');
  near(customRate.cashRate, 45, 'пользовательская ставка наличных сохраняется');
  near(customRate.cashFeePercent, 2, 'пользовательская комиссия % сохраняется');
  near(customRate.cashFeeFixed, 100, 'пользовательская комиссия фикс сохраняется');
  const explicitLegacy = resolveCardTariff({
    name: 'Альфа-Банк',
    interest_rate_purchase: 29.9,
    interest_rate_purchase_custom: true,
  });
  near(explicitLegacy.purchaseRate, 29.9, 'явно заданная ставка 29.9 сохраняется');

  /* 3. Шаблоны банков содержат тарифы */
  const tpl = (key) => CARD_TEMPLATES.find((t) => t.key === key).card;
  near(tpl('alfa100').interest_rate_purchase, 58.99, 'шаблон Альфа: покупки');
  near(tpl('alfa100').interest_rate_cash, 69.99, 'шаблон Альфа: наличные');
  eq(tpl('alfa100').cash_allowance.monthly_limit, 0, 'шаблон Альфа: лимит 0');
  near(tpl('sber120').interest_rate_purchase, 49.8, 'шаблон Сбер: покупки');
  near(tpl('sber120').interest_rate_cash, 49.8, 'шаблон Сбер: наличные');
  eq(tpl('sber120').cash_allowance.monthly_limit, 50000, 'шаблон Сбер: лимит 50 000');
  near(tpl('vtb110').interest_rate_cash, 59.9, 'шаблон ВТБ: наличные 59.9');
  near(tpl('tbank10').cash_fee_percent, 4.9, 'шаблон Т-Банк: комиссия 4.9%');
  near(tpl('tbank10').cash_fee_fixed, 490, 'шаблон Т-Банк: комиссия 490 ₽');

  /* 4. Расчёт разовой комиссии (чистая функция) */
  const alfaCard = { name: 'Альфа-Банк', cash_allowance: { monthly_limit: 0 } };
  const alfaCalc = calculateCashCommission(alfaCard, 10000, 'atm');
  near(alfaCalc.commission, 1180, 'Альфа 10 000 наличными: 5.9% + 590 = 1180');
  near(alfaCalc.total_amount, 11180, 'Альфа 10 000: итого в долг 11 180');
  eq(calculateCashCommission(alfaCard, 10000, 'purchase').commission, 0, 'покупка без комиссии');
  const alfaWithin = calculateCashCommission(
    { name: 'Альфа-Банк', cash_allowance: { monthly_limit: 50000 } },
    30000,
    'atm',
    { freeRemaining: 50000 },
  );
  eq(alfaWithin.commission, 0, 'в пределах бесплатного лимита комиссия 0');
  const alfaOver = calculateCashCommission(
    { name: 'Альфа-Банк', cash_allowance: { monthly_limit: 50000 } },
    60000,
    'atm',
    { freeRemaining: 50000 },
  );
  near(alfaOver.commission, 1180, 'сверх лимита 10 000: 590 + 590 = 1180');
  near(alfaOver.over_limit, 10000, 'сумма сверх лимита 10 000');
  const tbankCalc = calculateCashCommission({ name: 'Т-Банк' }, 10000, 'transfer');
  near(tbankCalc.commission, 980, 'Т-Банк 10 000: 4.9% + 490 = 980');
  const sberCalc = calculateCashCommission(
    { name: 'Сбербанк', cash_allowance: { monthly_limit: 50000 } },
    60000,
    'transfer',
    { freeRemaining: 50000 },
  );
  near(sberCalc.commission, 1180, 'Сбер 60 000 при лимите 50 000: 1180');
  const vtbCalc = calculateCashCommission(
    { name: 'ВТБ', cash_allowance: { monthly_limit: 50000 } },
    60000,
    'atm',
    { freeRemaining: 50000 },
  );
  near(vtbCalc.commission, 1180, 'ВТБ 60 000 при лимите 50 000: 1180');

  /* 5. saveCard: автоставки по банку из названия */
  await resetEmptyCards();
  const savedAlfa = await cardsLib.saveCard({
    name: 'Альфа-Банк *9001',
    owner: 'me',
    type: 'floating_grace',
    grace_days: 100,
    debt: 0,
  });
  near(savedAlfa.card.interest_rate_purchase, 58.99, 'saveCard Альфа: ставка покупок');
  near(savedAlfa.card.interest_rate_cash, 69.99, 'saveCard Альфа: ставка наличных');
  near(savedAlfa.card.cash_fee_percent, 5.9, 'saveCard Альфа: комиссия %');
  near(savedAlfa.card.cash_fee_fixed, 590, 'saveCard Альфа: комиссия фикс');
  eq(savedAlfa.card.cash_allowance.monthly_limit, 0, 'saveCard Альфа: бесплатный лимит 0');
  const savedSber = await cardsLib.saveCard({
    name: 'СберКарта *9002',
    owner: 'me',
    type: 'floating_grace',
    grace_days: 100,
    debt: 0,
  });
  near(savedSber.card.interest_rate_purchase, 49.8, 'saveCard Сбер: ставка покупок');
  near(savedSber.card.interest_rate_cash, 49.8, 'saveCard Сбер: ставка наличных');
  eq(savedSber.card.cash_allowance.monthly_limit, 50000, 'saveCard Сбер: бесплатный лимит 50k');
  const savedVtb = await cardsLib.saveCard({
    name: 'ВТБ *9003',
    owner: 'me',
    type: 'floating_grace',
    grace_days: 110,
    debt: 0,
  });
  near(savedVtb.card.interest_rate_purchase, 49.9, 'saveCard ВТБ: ставка покупок');
  near(savedVtb.card.interest_rate_cash, 59.9, 'saveCard ВТБ: ставка наличных');
  const savedTbank = await cardsLib.saveCard({
    name: 'Т-Банк Платинум',
    owner: 'me',
    type: 'fixed_cycle',
    statement_day: 10,
    due_day: 3,
    debt: 0,
  });
  near(savedTbank.card.interest_rate_purchase, 49.9, 'saveCard Т-Банк: ставка покупок');
  near(savedTbank.card.interest_rate_cash, 59.9, 'saveCard Т-Банк: ставка наличных');
  near(savedTbank.card.cash_fee_percent, 4.9, 'saveCard Т-Банк: комиссия 4.9%');
  near(savedTbank.card.cash_fee_fixed, 490, 'saveCard Т-Банк: комиссия 490');
  eq(savedTbank.card.cash_allowance.monthly_limit, 50000, 'saveCard Т-Банк: лимит 50k');
  const savedCustom = await cardsLib.saveCard({
    name: 'Газпромбанк',
    owner: 'me',
    type: 'floating_grace',
    grace_days: 100,
    debt: 0,
    interest_rate_purchase: '35.5',
    interest_rate_cash: '44.5',
    cash_fee_percent: '2.5',
    cash_fee_fixed: '250',
    cash_allowance: { monthly_limit: 10000, reset_type: 'calendar', allowed_channels: 'both' },
  });
  near(savedCustom.card.interest_rate_purchase, 35.5, 'saveCard: кастомная ставка покупок');
  near(savedCustom.card.interest_rate_cash, 44.5, 'saveCard: кастомная ставка наличных');
  near(savedCustom.card.cash_fee_percent, 2.5, 'saveCard: кастомная комиссия %');
  near(savedCustom.card.cash_fee_fixed, 250, 'saveCard: кастомная комиссия фикс');
  eq(savedCustom.card.cash_allowance.monthly_limit, 10000, 'saveCard: кастомный лимит');

  /* 6. addSpending: комиссия, бесплатный лимит, ручная правка и откат */
  await resetEmptyCards();
  let card = (
    await cardsLib.saveCard({
      name: 'Альфа-Банк *9100',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 0,
    })
  ).card;
  let res = await cardsLib.addSpending({
    id: card.id,
    amount: 10000,
    category: 'Прочее',
    operation_type: 'atm',
    spend_date: '2026-12-25',
  });
  eq(res.commission_amount, 1180, 'addSpending Альфа atm: комиссия 1180');
  eq(res.total_amount, 11180, 'addSpending Альфа atm: итого 11180');
  eq(res.card.debt, 11180, 'addSpending Альфа atm: долг 11180');
  eq(res.card.cash_debt, 11180, 'addSpending Альфа atm: cash_debt 11180');
  eq(res.transaction.amount, 10000, 'addSpending: сумма операции 10000');
  eq(res.transaction.commission_amount, 1180, 'addSpending: комиссия в операции');
  eq(res.transaction.operation_type, 'atm', 'addSpending: operation_type atm');
  await ledger.deleteTransaction({ id: res.transaction.id, month: res.month });
  let state = await cardsLib.buildState();
  eq(state.cards.find((c) => c.id === card.id).debt, 0, 'удаление комиссионной операции: долг 0');
  eq(state.cards.find((c) => c.id === card.id).cash_debt, 0, 'удаление: cash_debt 0');

  const purchaseRes = await cardsLib.addSpending({
    id: card.id,
    amount: 10000,
    category: 'Продукты',
    operation_type: 'purchase',
    spend_date: '2026-12-25',
  });
  eq(purchaseRes.commission_amount, 0, 'покупка: комиссии нет');
  eq(purchaseRes.card.debt, 10000, 'покупка: долг 10000');
  eq(purchaseRes.card.cash_debt, 0, 'покупка: cash_debt 0');
  const cashRes = await cardsLib.addSpending({
    id: card.id,
    amount: 5000,
    category: 'Прочее',
    operation_type: 'atm',
    spend_date: '2026-12-25',
  });
  eq(cashRes.commission_amount, 885, 'снятие 5000: комиссия 5.9% + 590 = 885');
  eq(cashRes.card.debt, 15885, 'снятие 5000: долг 15885');
  eq(cashRes.card.cash_debt, 5885, 'снятие 5000: cash_debt 5885 (сумма + комиссия)');
  const zeroCommission = await cardsLib.addSpending({
    id: card.id,
    amount: 1000,
    category: 'Прочее',
    operation_type: 'atm',
    spend_date: '2026-12-25',
    commission_amount: 0,
  });
  eq(zeroCommission.commission_amount, 0, 'ручное обнуление комиссии');
  eq(zeroCommission.card.debt, 16885, 'ручное обнуление: долг вырос на 1000');
  const manualCommission = await cardsLib.addSpending({
    id: card.id,
    amount: 1000,
    category: 'Прочее',
    operation_type: 'atm',
    spend_date: '2026-12-25',
    commission_amount: '123.45',
  });
  eq(manualCommission.commission_amount, 123.45, 'ручная комиссия 123.45');
  eq(manualCommission.card.debt, 18008.45, 'ручная комиссия: долг 18008.45');
  eq(manualCommission.card.cash_debt, 8008.45, 'ручная комиссия: cash_debt 8008.45');

  // Бесплатный лимит Сбера: первые 30 000 без комиссии, затем 10 000 сверх лимита.
  await resetEmptyCards();
  card = (
    await cardsLib.saveCard({
      name: 'СберКарта *9200',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 0,
    })
  ).card;
  const sberFree = await cardsLib.addSpending({
    id: card.id,
    amount: 30000,
    category: 'Прочее',
    operation_type: 'atm',
    spend_date: '2026-12-25',
  });
  eq(sberFree.commission_amount, 0, 'Сбер 30 000 в пределах лимита: комиссия 0');
  eq(sberFree.card.debt, 30000, 'Сбер 30 000: долг 30000');
  const sberOver = await cardsLib.addSpending({
    id: card.id,
    amount: 25000,
    category: 'Прочее',
    operation_type: 'atm',
    spend_date: '2026-12-25',
  });
  eq(sberOver.commission_amount, 885, 'Сбер 25 000 после 30 000: 5000 сверх лимита + 590');
  eq(sberOver.card.debt, 55885, 'Сбер: долг 55885');
  eq(sberOver.card.cash_debt, 55885, 'Сбер: cash_debt 55885');
  eq(sberOver.card.cash_allowance_used, 55000, 'Сбер: использовано 55000');
  eq(sberOver.card.cash_allowance_exceeded, true, 'Сбер: лимит превышен');

  await resetEmptyCards();
  card = (
    await cardsLib.saveCard({
      name: 'Т-Банк *9300',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 0,
    })
  ).card;
  const tbankSpend = await cardsLib.addSpending({
    id: card.id,
    amount: 60000,
    category: 'Прочее',
    operation_type: 'transfer',
    spend_date: '2026-12-25',
  });
  eq(tbankSpend.commission_amount, 980, 'Т-Банк 60 000 (сверх лимита 10 000): комиссия 980');
  eq(tbankSpend.card.debt, 60980, 'Т-Банк: долг 60980');

  /* 7. ledger: расход/перевод с кредитки облагаются комиссией и откатываются */
  await resetEmptyCards();
  const acc = await ledger.saveAccount({ name: 'Дебетовая', type: 'debit', balance: 10000 });
  card = (
    await cardsLib.saveCard({
      name: 'Альфа-Банк *9400',
      owner: 'me',
      type: 'floating_grace',
      grace_days: 100,
      debt: 0,
    })
  ).card;
  const txAtm = await ledger.saveTransaction({
    type: 'expense',
    amount: 10000,
    category: 'Прочее',
    date: '2026-12-25',
    card_id: card.id,
    operation_type: 'atm',
  });
  eq(txAtm.transaction.commission_amount, 1180, 'ledger atm: комиссия 1180');
  eq(txAtm.card.debt, 11180, 'ledger atm: долг 11180');
  eq(txAtm.card.cash_debt, 11180, 'ledger atm: cash_debt 11180');
  eq(
    txAtm.transaction.card_effect.total_amount,
    11180,
    'ledger atm: card_effect.total_amount 11180',
  );
  const txTransfer = await ledger.saveTransaction({
    type: 'transfer',
    amount: 5000,
    date: '2026-12-25',
    from_card_id: card.id,
    to_account_id: acc.account.id,
  });
  eq(txTransfer.transaction.commission_amount, 885, 'ledger перевод с карты: комиссия 885');
  eq(txTransfer.card.debt, 17065, 'ledger перевод: долг 17065');
  eq(txTransfer.card.cash_debt, 17065, 'ledger перевод: cash_debt 17065');
  eq(
    txTransfer.transaction.from_card_effect.commission,
    885,
    'ledger перевод: комиссия в from_card_effect',
  );
  const txEdited = await ledger.saveTransaction({
    id: txAtm.transaction.id,
    month: txAtm.month,
    type: 'expense',
    amount: 10000,
    category: 'Прочее',
    date: '2026-12-25',
    card_id: card.id,
    operation_type: 'purchase',
  });
  eq(txEdited.transaction.commission_amount, 0, 'ledger правка atm→purchase: комиссия 0');
  eq(txEdited.card.debt, 15885, 'ledger правка: долг 15885 (10000 + 5885)');
  eq(txEdited.card.cash_debt, 5885, 'ledger правка: cash_debt 5885');
  await ledger.deleteTransaction({ id: txTransfer.transaction.id, month: txTransfer.month });
  state = await cardsLib.buildState();
  eq(state.cards.find((c) => c.id === card.id).debt, 10000, 'ledger удаление перевода: долг 10000');
  eq(state.cards.find((c) => c.id === card.id).cash_debt, 0, 'ledger удаление перевода: cash_debt 0');

  /* 8. Проценты без грейса: покупки и наличные по разным ставкам */
  const mixedCard = {
    name: 'Альфа-Банк',
    type: 'floating_grace',
    grace_type: 'unfair',
    interest_rate_purchase: 49.9,
    interest_rate_cash: 59.9,
    debt: 100000,
    cash_debt: 40000,
    last_spend_date: '2026-12-01',
    due_date: '2027-01-05',
  };
  const mixedExpected = round2(
    (60000 * (49.9 / 100 / 365) + 40000 * (59.9 / 100 / 365)) * 35,
  );
  eq(
    calculateMissedGracePenalty(mixedCard, null, '2026-12-25'),
    mixedExpected,
    'проценты без грейса: 60 000 покупок + 40 000 наличных за 35 дн.',
  );
  const purchasesOnly = {
    ...mixedCard,
    name: 'Другой банк',
    interest_rate_purchase: 49.9,
    cash_debt: 0,
  };
  eq(
    calculateMissedGracePenalty(purchasesOnly, null, '2026-12-25'),
    round2(100000 * (49.9 / 100 / 365) * 35),
    'проценты без грейса: только покупки по ставке покупок',
  );
  const fairMixed = { ...mixedCard, grace_type: 'fair' };
  eq(
    calculateMissedGracePenalty(fairMixed, null, '2026-12-25'),
    round2((60000 * (49.9 / 100 / 365) + 40000 * (59.9 / 100 / 365)) * 30),
    'честный грейс: 30 дней со смешанной ставкой',
  );
  const enrichedPure = cardsLib.enrichCard(
    {
      id: 1,
      owner: 'me',
      name: 'Альфа-Банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 100000,
      cash_debt: 0,
      last_spend_date: '2026-12-01',
      due_date: '2027-01-15',
    },
    '2026-12-25',
  );
  const enrichedMixed = cardsLib.enrichCard(
    {
      id: 2,
      owner: 'me',
      name: 'Альфа-Банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 100000,
      cash_debt: 50000,
      last_spend_date: '2026-12-01',
      due_date: '2027-01-15',
    },
    '2026-12-25',
  );
  ok(enrichedMixed.grace_penalty > enrichedPure.grace_penalty, 'смешанный долг: проценты выше');
  eq(
    round2(enrichedMixed.grace_penalty - enrichedPure.grace_penalty),
    round2(50000 * ((69.99 - 58.99) / 100 / 365) * 45),
    'разница процентов равна 50 000 · (69.99−58.99)% · 45 дн.',
  );

  /* 9. Неустойка 20% годовых, БКИ и просрочка */
  const noMinCard = cardsLib.enrichCard(
    {
      id: 3,
      owner: 'me',
      name: 'Другой банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 100000,
      due_date: '2027-01-05',
    },
    '2026-12-25',
  );
  eq(noMinCard.min_payment_amount, null, 'без мин. платежа сумма null');
  eq(noMinCard.penalty_base, 100000, 'база неустойки = весь долг');
  eq(noMinCard.daily_penalty, round2(100000 * 0.2 / 365), 'дневная неустойка 20% годовых');
  eq(noMinCard.daily_penalty, 54.79, 'дневная неустойка по долгу 100 000 = 54.79 ₽');
  eq(noMinCard.is_overdue, false, 'не просрочено');
  eq(noMinCard.overdue_penalty, 0, 'накопленная неустойка 0');
  ok(
    noMinCard.penalty_warning.includes('⚠️ Просрочка мин. платежа: неустойка 20% годовых') &&
      noMinCard.penalty_warning.includes('передача в БКИ') &&
      noMinCard.penalty_warning.includes('₽/день'),
    'предупреждение БКИ и 20% годовых',
  );
  const minCard = cardsLib.enrichCard(
    {
      id: 4,
      owner: 'me',
      name: 'Другой банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 100000,
      min_payment_percent: 5,
      min_payment_day: 10,
      min_payment_min: 0,
      due_date: '2027-01-05',
    },
    '2026-12-25',
  );
  eq(minCard.min_payment_amount, 5000, 'мин. платёж 5% от 100 000 = 5000');
  eq(minCard.penalty_base, 5000, 'база неустойки = минимальный платёж');
  eq(minCard.daily_penalty, 2.74, 'дневная неустойка с мин. платежа 5000 = 2.74 ₽');
  const overdueCard = cardsLib.enrichCard(
    {
      id: 5,
      owner: 'me',
      name: 'Другой банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 100000,
      due_date: '2026-12-15',
    },
    '2026-12-25',
  );
  eq(overdueCard.is_overdue, true, 'просроченная карта: is_overdue');
  eq(overdueCard.overdue_days, 10, 'просрочка 10 дней');
  eq(overdueCard.daily_penalty, 54.79, 'дневная неустойка 54.79');
  eq(
    overdueCard.overdue_penalty,
    round2((100000 * 0.2 / 365) * 10),
    'накопленная неустойка за 10 дней',
  );
  eq(overdueCard.overdue_penalty, 547.95, 'накопленная неустойка = 547.95 ₽');
  const overdueMinCard = cardsLib.enrichCard(
    {
      id: 6,
      owner: 'me',
      name: 'Другой банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 100000,
      min_payment_percent: 5,
      min_payment_day: 10,
      min_payment_min: 0,
      due_date: '2026-12-15',
    },
    '2026-12-25',
  );
  eq(overdueMinCard.overdue_penalty, 27.4, 'неустойка за 10 дней с мин. платежа 5000 = 27.40');

  /* 10. Уведомление: новая формулировка процентов без грейса */
  const notifyText = notify.buildPaymentReminderText({
    ...enrichedPure,
    days_left: 2,
    due_date_effective: '2026-12-27',
  });
  ok(
    notifyText.includes('Проценты без грейса (при мин. платеже): ~'),
    'уведомление использует новую формулировку процентов без грейса',
  );

  /* 11. Совместимость ярлыка в шаблоне и старого enrich */
  const legacyEnrich = cardsLib.enrichCard(
    {
      id: 7,
      owner: 'me',
      name: 'Альфа-Банк',
      type: 'floating_grace',
      grace_days: 100,
      debt: 50000,
      due_date: '2027-01-15',
      interest_rate_purchase: 29.9,
    },
    '2026-12-25',
  );
  eq(legacyEnrich.interest_rate_purchase, 58.99, 'enrich: легаси 29.9 → 58.99 для Альфы');
  eq(legacyEnrich.interest_rate_cash, 69.99, 'enrich: ставка наличных Альфы');
  eq(
    legacyEnrich.cash_fee_percent,
    5.9,
    'enrich: комиссия Альфы %',
  );

  console.log(`ALL TARIFF TESTS PASSED (${checks} assertions)`);
} finally {
  Date.now = REAL_NOW;
}
