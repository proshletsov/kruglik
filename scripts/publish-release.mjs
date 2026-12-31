// Публикация анонса релиза Круглик в Telegram-канал/группу «Круглик».
// Использует существующую MTProto-сессию userbot из notes/.tg-test-session/.env.
//
// Запуск:
//   node scripts/publish-release.mjs --version=2.6.2 \
//     --text-file=notes/release-preview/post-v2.6.2.txt \
//     --media=notes/release-preview/collage.png \
//     [--dry-run | --publish] [--target=@kruglik_app]
//
// По умолчанию режим --dry-run: проверяет медиа, лимит подписи 1024 символа,
// подключение сессии и доступ к целевому чату, но ничего не отправляет.
// Отправка выполняется только с явным флагом --publish.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TELEGRAM_CAPTION_LIMIT = 1024;
const DEFAULT_TARGET = '@kruglik_app';
const SESSION_DIR = path.join(ROOT, 'notes', '.tg-test-session');
const SESSION_ENV = path.join(SESSION_DIR, '.env');
const SESSION_PYTHON = path.join(SESSION_DIR, '.venv', 'bin', 'python');

function argValue(name) {
  const args = process.argv.slice(2);
  const pref = `--${name}=`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith(pref)) return arg.slice(pref.length);
    if (arg === `--${name}` && i + 1 < args.length && !args[i + 1].startsWith('--')) {
      return args[i + 1];
    }
  }
  return '';
}
function hasFlag(name) {
  return process.argv.slice(2).includes(`--${name}`);
}
function fail(message) {
  console.error('Ошибка публикации: ' + message);
  process.exit(1);
}

if (hasFlag('help') || hasFlag('h')) {
  console.log(
    'Использование: node scripts/publish-release.mjs [--version=X] [--text-file=PATH] ' +
      '[--media=PATH] [--dry-run | --publish] [--target=@kruglik_app]\n' +
      'Без --publish работает в безопасном режиме --dry-run.',
  );
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = String(argValue('version') || pkg.version || '').trim();
if (!version) fail('не удалось определить версию (укажите --version)');

const textFile = path.resolve(
  ROOT,
  argValue('text-file') || path.join('notes', 'release-preview', `post-v${version}.txt`),
);
const media = path.resolve(
  ROOT,
  argValue('media') || path.join('notes', 'release-preview', 'collage.png'),
);
const target = String(argValue('target') || process.env.TG_PUBLISH_TARGET || DEFAULT_TARGET).trim();
const publish = hasFlag('publish');
const dryRunFlag = hasFlag('dry-run');
if (publish && dryRunFlag) fail('нельзя одновременно указывать --dry-run и --publish');

if (!fs.existsSync(textFile)) fail('файл текста не найден: ' + path.relative(ROOT, textFile));
if (!fs.existsSync(media)) fail('файл коллажа не найден: ' + path.relative(ROOT, media));

const caption = fs.readFileSync(textFile, 'utf8').replace(/\r\n/g, '\n').trim();
if (!caption) fail('файл текста пуст');
const captionLength = caption.length;
if (captionLength > TELEGRAM_CAPTION_LIMIT) {
  fail(
    `текст анонса ${captionLength} символов — превышает лимит подписи к медиа ${TELEGRAM_CAPTION_LIMIT}. ` +
      'Сократите текст или разбейте публикацию.',
  );
}

const mediaStat = fs.statSync(media);
if (!mediaStat.isFile() || mediaStat.size === 0) fail('файл коллажа пуст или не является файлом');
if (!/\.(png|jpe?g|webp)$/i.test(media)) {
  fail('поддерживаются только PNG/JPEG/WebP: ' + path.basename(media));
}
if (!fs.existsSync(SESSION_ENV)) {
  fail('не найдена сессия userbot: notes/.tg-test-session/.env');
}
if (!fs.existsSync(SESSION_PYTHON)) {
  fail('не найден Python-окружение notes/.tg-test-session/.venv');
}

const pythonCode = String.raw`
import asyncio
import json
import os
import re
import sys

from telethon import TelegramClient
from telethon.sessions import StringSession
from telethon.tl.types import MessageEntityUrl


def load_env(path):
    env = {}
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env[key.strip()] = value.strip().strip('"').strip("'")
    return env


async def main():
    req = json.load(sys.stdin)
    env_path = req["env_file"]
    env = load_env(env_path)
    missing = [k for k in ("TG_API_ID", "TG_API_HASH", "TG_SESSION") if not env.get(k)]
    if missing:
        raise RuntimeError("В .env отсутствуют поля: " + ", ".join(missing))

    client = TelegramClient(
        StringSession(env["TG_SESSION"]),
        int(env["TG_API_ID"]),
        env["TG_API_HASH"],
    )
    await client.connect()
    try:
        if not await client.is_user_authorized():
            raise RuntimeError("Сессия userbot не авторизована")
        me = await client.get_me()
        expected = str(env.get("TG_USERNAME") or "").strip().lstrip("@")
        if expected and me.username and me.username != expected:
            raise RuntimeError(
                "Сессия принадлежит @" + str(me.username) + ", ожидался @" + expected
            )

        try:
            entity = await client.get_entity(req["target"])
        except Exception as exc:
            raise RuntimeError("Не удалось найти целевой чат " + req["target"] + ": " + str(exc))

        title = getattr(entity, "title", None) or getattr(entity, "first_name", None)
        username = getattr(entity, "username", None)
        if getattr(entity, "broadcast", False):
            entity_type = "channel"
        elif getattr(entity, "megagroup", False):
            entity_type = "supergroup"
        else:
            entity_type = type(entity).__name__

        base = {
            "ok": True,
            "user": me.username,
            "target": {
                "id": entity.id,
                "title": title,
                "username": username,
                "type": entity_type,
            },
            "caption_chars": req["caption_chars"],
            "media_bytes": req["media_bytes"],
            "version": req["version"],
        }

        if not req["publish"]:
            base["mode"] = "dry-run"
            print(json.dumps(base, ensure_ascii=False))
            return

        caption = req["caption"]
        entities = []
        for match in re.finditer(r"https?://[^\s]+", caption):
            url = match.group(0).rstrip(".,;:!?)]}")
            if not url:
                continue
            offset = len(caption[: match.start()].encode("utf-16-le")) // 2
            length = len(url.encode("utf-16-le")) // 2
            entities.append(MessageEntityUrl(offset=offset, length=length))
        message = await client.send_file(
            entity,
            req["media"],
            caption=caption,
            parse_mode=None,
            formatting_entities=entities or None,
        )
        link = None
        if username:
            link = "https://t.me/" + username + "/" + str(message.id)
        else:
            link = "https://t.me/c/" + str(entity.id) + "/" + str(message.id)
        base.update(
            {
                "mode": "publish",
                "message_id": message.id,
                "link": link,
            }
        )
        print(json.dumps(base, ensure_ascii=False))
    finally:
        await client.disconnect()


asyncio.run(main())
`;

const payload = JSON.stringify({
  env_file: SESSION_ENV,
  target: target,
  media: media,
  caption: caption,
  caption_chars: captionLength,
  media_bytes: mediaStat.size,
  version: version,
  publish: publish,
});

console.log(
  `Режим: ${publish ? 'PUBLISH' : 'DRY-RUN'} | версия ${version} | текст ${captionLength}/${TELEGRAM_CAPTION_LIMIT} симв. | ` +
    `медиа ${path.relative(ROOT, media)} (${mediaStat.size} байт) | цель ${target}`,
);

const res = spawnSync(SESSION_PYTHON, ['-c', pythonCode], {
  cwd: ROOT,
  input: payload,
  encoding: 'utf8',
  env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  maxBuffer: 1024 * 1024,
});
if (res.error) fail(res.error.message);
if (res.status !== 0) {
  const details = (res.stderr || res.stdout || '').trim();
  fail(details || 'Python-публикатор завершился с кодом ' + res.status);
}

const lines = String(res.stdout || '')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);
let result = null;
for (let i = lines.length - 1; i >= 0; i--) {
  if (!lines[i].startsWith('{')) continue;
  try {
    result = JSON.parse(lines[i]);
    break;
  } catch (err) {
    /* ищем следующую JSON-строку */
  }
}
if (!result || !result.ok) fail('не удалось разобрать ответ публикатора: ' + lines.join(' | '));

const targetInfo = result.target || {};
const targetLabel =
  (targetInfo.title || targetInfo.username || target) +
  (targetInfo.username ? ' (@' + targetInfo.username + ')' : '') +
  ' [' +
  targetInfo.type +
  ', id ' +
  targetInfo.id +
  ']';

if (!publish) {
  console.log(
    `DRY-RUN OK: сессия @${result.user} подключена, цель ${targetLabel}, ` +
      `подпись ${result.caption_chars} симв., медиа ${result.media_bytes} байт — отправка не выполнялась.`,
  );
} else {
  console.log(
    `PUBLISH OK: сообщение ${result.message_id} отправлено в ${targetLabel} от @${result.user}` +
      (result.link ? ` · ${result.link}` : ''),
  );
}
