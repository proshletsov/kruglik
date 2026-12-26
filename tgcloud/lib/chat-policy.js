// Политика приватности команд Telegram-бота: финансовые данные и бэкап
// владельца отправляются только в личный чат с ботом.

export const OWNER_PRIVATE_COMMANDS = ['debt', 'status', 'export', 'test'];
export const PRIVATE_ONLY_REPLY =
  'Эта команда доступна только в личных сообщениях с ботом.';

export function isPrivateChat(chat) {
  return Boolean(chat && typeof chat === 'object' && chat.type === 'private');
}

export function isOwnerPrivateCommand(command) {
  const cmd = String(command || '').trim().toLowerCase();
  return OWNER_PRIVATE_COMMANDS.includes(cmd);
}
