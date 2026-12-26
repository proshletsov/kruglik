// Двусторонний мост PWA/Android ↔ Telegram Mini App через JSON-бэкап
// app:/backups/kruglik-tg-sync.json на Яндекс Диске. Файл создаётся только
// Telegram-стороной (серверной автовыгрузкой/синхронизацией); локальный клиент
// подхватывает его, если он уже существует, и не создаёт открытый JSON сам.

import { buildBackup, restoreBackup } from '../tgcloud/lib/cards.js';
import {
  backupContentHash,
  backupSummary,
  isBackupPayload,
} from '../tgcloud/lib/backup-sync.js';
import { kv, getSyncToken } from './local-sdk.js';
import {
  SyncError,
  SYNC_BACKUPS_DIR,
  getResourceMeta,
  downloadResource,
  uploadResource,
  ensureFolder,
} from './yandex-sync.js';

export const TELEGRAM_BRIDGE_PATH = SYNC_BACKUPS_DIR + '/kruglik-tg-sync.json';
const META_KEY = 'cardminder:tg_bridge_sync_v1';
const MAX_BRIDGE_BYTES = 4 * 1024 * 1024;

async function readBridgeMeta() {
  const raw = await kv.get(META_KEY);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

async function writeBridgeMeta(meta) {
  await kv.set(META_KEY, meta && typeof meta === 'object' ? meta : {});
}

async function applyRemoteBackup(remoteBackup) {
  try {
    await restoreBackup({ backup: remoteBackup });
  } catch (err) {
    throw new SyncError(
      'Не удалось применить бэкап Telegram с Яндекс Диска' +
        (err && err.message ? ': ' + err.message : ''),
      'INVALID_BACKUP',
    );
  }
}

function parseRemoteBackup(text) {
  const raw = String(text == null ? '' : text);
  if (raw.length > MAX_BRIDGE_BYTES) {
    throw new SyncError('Файл синхронизации Telegram слишком большой', 'TOO_LARGE');
  }
  let backup = null;
  try {
    backup = JSON.parse(raw);
  } catch (err) {
    backup = null;
  }
  if (!isBackupPayload(backup)) {
    throw new SyncError(
      'Файл синхронизации Telegram на Яндекс Диске повреждён',
      'INVALID_BACKUP',
    );
  }
  return backup;
}

export async function syncTelegramBridge(input) {
  const inp = input && typeof input === 'object' ? input : {};
  const token = await getSyncToken();
  const fetchFn = inp.fetch;
  const remoteMeta = await getResourceMeta(token, TELEGRAM_BRIDGE_PATH, fetchFn);
  const meta = await readBridgeMeta();
  if (!remoteMeta) {
    if (Object.keys(meta).length) await kv.delete(META_KEY);
    return { ok: true, skipped: true, status: 'unavailable' };
  }

  const localBackup = await buildBackup();
  const localHash = backupContentHash(localBackup);
  const localSummary = backupSummary(localBackup);
  const localJson = JSON.stringify(localBackup, null, 2);
  const last = meta && typeof meta === 'object' ? meta : {};
  const remoteChanged = !last.remote_md5 || last.remote_md5 !== remoteMeta.md5;
  const localChanged = !last.local_hash || last.local_hash !== localHash;
  const nowIso = new Date().toISOString();

  if (!remoteChanged && !localChanged) {
    return {
      ok: true,
      status: 'up_to_date',
      last_synced_at: last.last_synced_at || nowIso,
      ...localSummary,
    };
  }

  const uploadLocal = async (resolvedStatus) => {
    await ensureFolder(token, SYNC_BACKUPS_DIR, fetchFn);
    await uploadResource(token, TELEGRAM_BRIDGE_PATH, localJson, fetchFn);
    const savedMeta = {
      path: TELEGRAM_BRIDGE_PATH,
      remote_md5: null,
      local_hash: localHash,
      pending_hash: localHash,
      last_synced_at: nowIso,
    };
    await writeBridgeMeta(savedMeta);
    return {
      ok: true,
      status: resolvedStatus || 'uploaded',
      uploaded: true,
      last_synced_at: nowIso,
      ...localSummary,
    };
  };

  if (localChanged && !remoteChanged) {
    return await uploadLocal();
  }

  const remoteText = await downloadResource(token, TELEGRAM_BRIDGE_PATH, fetchFn);
  const remoteBackup = parseRemoteBackup(remoteText);
  const remoteHash = backupContentHash(remoteBackup);
  const remoteSummary = backupSummary(remoteBackup);

  if (remoteHash === localHash) {
    const savedMeta = {
      path: TELEGRAM_BRIDGE_PATH,
      remote_md5: remoteMeta.md5,
      local_hash: localHash,
      pending_hash: null,
      last_synced_at: nowIso,
    };
    await writeBridgeMeta(savedMeta);
    return {
      ok: true,
      status: 'up_to_date',
      last_synced_at: nowIso,
      ...localSummary,
    };
  }

  const applyRemote = async (resolvedStatus) => {
    await applyRemoteBackup(remoteBackup);
    const savedMeta = {
      path: TELEGRAM_BRIDGE_PATH,
      remote_md5: remoteMeta.md5,
      local_hash: remoteHash,
      pending_hash: null,
      last_synced_at: nowIso,
    };
    await writeBridgeMeta(savedMeta);
    return {
      ok: true,
      status: resolvedStatus,
      downloaded: true,
      last_synced_at: nowIso,
      ...remoteSummary,
    };
  };

  if (remoteChanged && !localChanged) {
    return await applyRemote('downloaded');
  }
  if (
    remoteChanged &&
    localChanged &&
    last &&
    last.pending_hash &&
    last.pending_hash === remoteHash
  ) {
    return await uploadLocal();
  }

  const conflictChoice =
    inp.conflictChoice === 'upload' || inp.conflictChoice === 'download'
      ? inp.conflictChoice
      : '';
  if (conflictChoice === 'download') return await applyRemote('conflict_resolved_download');
  if (conflictChoice === 'upload') return await uploadLocal('conflict_resolved_upload');

  return {
    ok: true,
    status: 'conflict',
    kind: 'telegram_bridge',
    at: nowIso,
    path: TELEGRAM_BRIDGE_PATH,
    remote_md5: remoteMeta.md5,
    local_hash: localHash,
    last_synced_at: last.last_synced_at || null,
    local: {
      cards: localSummary.cards,
      transactions: localSummary.transactions,
      updated_at: last.last_synced_at || null,
      last_synced_at: last.last_synced_at || null,
    },
    remote: {
      cards: remoteSummary.cards,
      transactions: remoteSummary.transactions,
      updated_at: remoteSummary.exported_at || null,
      md5: remoteMeta.md5 || null,
      modified: remoteMeta.modified || null,
      size: remoteMeta.size != null ? remoteMeta.size : null,
    },
  };
}
