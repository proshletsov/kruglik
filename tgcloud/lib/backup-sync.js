// Каноническое представление и стабильный отпечаток JSON-бэкапа Круглик.
// Используется и в tgcloud (Telegram Mini App), и в локальном бэкенде PWA/Android,
// чтобы одинаково определять изменения данных без учёта exported_at и
// локальных/служебных настроек.

function stableValue(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value === undefined ? null : value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => stableValue(item === undefined ? null : item)).join(',') + ']';
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return (
    '{' +
    keys
      .map((key) => JSON.stringify(key) + ':' + stableValue(value[key]))
      .join(',') +
    '}'
  );
}

export function stableBackupJson(backup) {
  return stableValue(backup === undefined ? null : backup);
}

function hex32(value) {
  return ('00000000' + (value >>> 0).toString(16)).slice(-8);
}

function fingerprintText(text) {
  let h1 = 5381;
  let h2 = 7919;
  let h3 = 104729;
  let h4 = 1299709;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = (Math.imul(h1, 33) ^ code) >>> 0;
    h2 = (Math.imul(h2, 65599) ^ code) >>> 0;
    h3 = Math.imul(h3 ^ code, 16777619) >>> 0;
    h4 = (Math.imul(h4 + code, 65537) ^ (i + 1)) >>> 0;
  }
  return hex32(h1) + hex32(h2) + hex32(h3) + hex32(h4) + '-' + text.length;
}

export function backupContentHash(backup) {
  const copy =
    backup && typeof backup === 'object' && !Array.isArray(backup)
      ? { ...backup }
      : {};
  delete copy.exported_at;
  if (copy.settings && typeof copy.settings === 'object' && !Array.isArray(copy.settings)) {
    // restoreBackup сохраняет только эти пользовательские настройки; остальные
    // (время уведомлений, флаги каналов, токены, метаданные) — локальные/служебные.
    const rawSettings = copy.settings;
    const rate = Number(rawSettings.rate);
    const overrideRaw = rawSettings.savings_override;
    const override =
      overrideRaw === null || overrideRaw === undefined || overrideRaw === ''
        ? null
        : Number(overrideRaw);
    copy.settings = {
      rate: Number.isFinite(rate) ? rate : 16.5,
      savings_override: Number.isFinite(override) ? override : null,
      tg_auto_backup: rawSettings.tg_auto_backup === false ? false : true,
    };
  }
  return fingerprintText(stableBackupJson(copy));
}

export function backupSummary(backup) {
  const data =
    backup && typeof backup === 'object' && !Array.isArray(backup) ? backup : {};
  return {
    cards: Array.isArray(data.cards) ? data.cards.length : 0,
    subscriptions: Array.isArray(data.subscriptions) ? data.subscriptions.length : 0,
    accounts: Array.isArray(data.accounts) ? data.accounts.length : 0,
    transactions: Array.isArray(data.transactions) ? data.transactions.length : 0,
    exported_at: typeof data.exported_at === 'string' ? data.exported_at : null,
  };
}

export function isBackupPayload(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Array.isArray(value.cards),
  );
}
