import { assertOwner } from '../lib/access.js';
import { syncBackupWithYandex } from '../lib/yandex-backup.js';

// POST /api/syncYandexBackup — двусторонняя синхронизация облачного профиля
// Telegram с JSON-бэкапом app:/backups/kruglik-tg-sync.json на Яндекс Диске
// (только владелец). Токен остаётся в настройках и в ответ не возвращается.
export default async function (input, ctx) {
  assertOwner(ctx);
  const opts = input && typeof input === 'object' ? input : {};
  const conflictChoice =
    opts.conflictChoice === 'upload' || opts.conflictChoice === 'download'
      ? opts.conflictChoice
      : undefined;
  return syncBackupWithYandex(conflictChoice ? { conflictChoice } : {});
}
