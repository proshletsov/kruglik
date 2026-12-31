// Точка входа офлайн-бэкенда, который собирается esbuild в backend.bundle.js
// и выполняется прямо в WebView (локальный режим Android-приложения).

import { OWNER_ID } from '../tgcloud/lib/config.js';
import { buildState } from '../tgcloud/lib/cards.js';
import { EndpointError, vault, sync, stateCache } from './local-sdk.js';
import { exportBackupFile, exportIcsFile } from './exports.js';
import { syncTelegramBridge, TELEGRAM_BRIDGE_PATH } from './telegram-bridge.js';

import getState from '../tgcloud/endpoints/getState.js';
import saveCard from '../tgcloud/endpoints/saveCard.js';
import saveSubscription from '../tgcloud/endpoints/saveSubscription.js';
import deleteSubscription from '../tgcloud/endpoints/deleteSubscription.js';
import advanceSubscription from '../tgcloud/endpoints/advanceSubscription.js';
import payCard from '../tgcloud/endpoints/payCard.js';
import addSpending from '../tgcloud/endpoints/addSpending.js';
import quickEdit from '../tgcloud/endpoints/quickEdit.js';
import reconcileSplit from '../tgcloud/endpoints/reconcileSplit.js';
import deleteCard from '../tgcloud/endpoints/deleteCard.js';
import saveSettings from '../tgcloud/endpoints/saveSettings.js';
import saveOwners from '../tgcloud/endpoints/saveOwners.js';
import exportData from '../tgcloud/endpoints/exportData.js';
import importData from '../tgcloud/endpoints/importData.js';
import testNotify from '../tgcloud/endpoints/testNotify.js';
import undoPayment from '../tgcloud/endpoints/undoPayment.js';
import exportIcs from '../tgcloud/endpoints/exportIcs.js';
import saveAccount from '../tgcloud/endpoints/saveAccount.js';
import deleteAccount from '../tgcloud/endpoints/deleteAccount.js';
import saveTransaction from '../tgcloud/endpoints/saveTransaction.js';
import deleteTransaction from '../tgcloud/endpoints/deleteTransaction.js';
import getTransactionsMonth from '../tgcloud/endpoints/getTransactionsMonth.js';
import fetchReceiptDetails from '../tgcloud/endpoints/fetchReceiptDetails.js';
import updateTransactionReceipt from '../tgcloud/endpoints/updateTransactionReceipt.js';
import getCbrRates from '../tgcloud/endpoints/getCbrRates.js';

const handlers = {
  getState,
  saveCard,
  saveSubscription,
  deleteSubscription,
  advanceSubscription,
  payCard,
  addSpending,
  quickEdit,
  reconcileSplit,
  deleteCard,
  saveSettings,
  saveOwners,
  exportData,
  importData,
  testNotify,
  undoPayment,
  exportIcs,
  saveAccount,
  deleteAccount,
  saveTransaction,
  deleteTransaction,
  getTransactionsMonth,
  fetchReceiptDetails,
  updateTransactionReceipt,
  getCbrRates,
};

const ctx = { initData: { user: { id: OWNER_ID } } };

async function invoke(name, input) {
  if (name === 'exportBackupFile') return exportBackupFile(input || {});
  if (name === 'exportIcsFile') return exportIcsFile(input || {});
  const handler = handlers[name];
  if (typeof handler !== 'function') {
    throw new EndpointError(`Неизвестный метод ${name}`, { code: 'NOT_FOUND' });
  }
  return handler(input && typeof input === 'object' ? input : {}, ctx);
}

/**
 * Расписание локальных уведомлений на горизонт 30/90/180 дней.
 * Текст всегда нейтральный (без названий банков/карт и сумм), чтобы данные
 * не попадали на экран блокировки Android.
 */
async function buildNotificationSchedule(horizonDays = 90) {
  const horizon = [30, 90, 180].includes(Number(horizonDays)) ? Number(horizonDays) : 90;
  const state = await buildState();
  const events =
    (state.notification_timelines && state.notification_timelines[`d${horizon}`]) ||
    state.notification_timeline ||
    [];
  const byDate = new Map();
  for (const ev of events) {
    if (!ev || !ev.date) continue;
    if (!byDate.has(ev.date)) byDate.set(ev.date, String(ev.time_msk || '10:00'));
  }
  const items = [];
  const now = Date.now();
  for (const [dateStr, timeStr] of byDate.entries()) {
    const time = /^\d{2}:\d{2}$/.test(String(timeStr)) ? String(timeStr) : '10:00';
    const at = Date.parse(`${dateStr}T${time}:00+03:00`);
    if (!Number.isFinite(at) || at <= now + 2000) continue;
    const id = Number(dateStr.replace(/-/g, ''));
    items.push({
      id: Number.isSafeInteger(id) && id > 0 ? id : Math.abs(at | 0),
      at,
      title: 'Круглик',
      body: 'Круглик: проверьте график платежей',
    });
  }
  items.sort((a, b) => a.at - b.at);
  return items;
}

const telegramBridge = {
  path: TELEGRAM_BRIDGE_PATH,
  now: syncTelegramBridge,
};

const backend = {
  version: '2.6.2',
  invoke,
  buildNotificationSchedule,
  vault,
  sync,
  telegramBridge,
  stateCache,
};

if (typeof window !== 'undefined') window.CardMinderBackend = backend;
if (typeof globalThis !== 'undefined') globalThis.CardMinderBackend = backend;
