# Cloudflare Worker: автономный Web Push backend

Worker полностью заменяет tgcloud-endpoint для standalone-PWA Круглик: хранит подписки и обезличенные напоминания в собственном Cloudflare KV (`WEBPUSH_KV`) и рассылает Web Push по Cron Trigger `*/15 * * * *` через VAPID ES256. Внешних обращений к tgcloud и Telegram-авторизации нет.

- `POST` только с `Origin: https://proshletsov.github.io` (остальным — `403`), `OPTIONS` → `204`.
- Лимит тела запроса — 64 КБ.
- Zero-Knowledge: в KV лежат только `webpush:<sha256(deviceToken)>` (подписка + нейтральные `{ id, at, text }`) и индекс `webpush_index`; имена карт/банков/суммы не передаются и не хранятся.
- Валидация: `deviceToken` (32 байта base64url), allowlist push-хостов (`fcm.googleapis.com`, `android.googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`), до 100 напоминаний на устройство (`id` — `[A-Za-z0-9._:-]{1,64}`), `replace-all` при повторной подписке, `test: true`, `unsubscribe: true`; `fetch` с `redirect: 'error'`.
- Защита от флуда/переполнения: `caches.default` rate-limit по `CF-Connecting-IP` (5 тестовых push за 10 минут, 20 новых подписок в час), при заполненном индексе (10 000 устройств) новая подписка получает `429 INDEX_FULL` без записи в KV.
- Cron: курсор `webpush_cursor` ротирует очередь по кругу (до 200 устройств за тик), отправляет наступившие напоминания, удаляет отправленные/пустые записи, чистит `404`/`410` и битые записи из индекса; временные ошибки оставляют due-напоминание до следующего тика.

## Секреты и привязки Worker

Секреты задаются в Cloudflare Workers → `kruglik-push` → Settings → Variables and Secrets:

- `VAPID_PUBLIC_KEY` — публичный VAPID P-256 ключ (base64url).
- `VAPID_PRIVATE_JWK` — приватный VAPID JWK (JSON-строка, только как Secret).
- `VAPID_SUBJECT` — `https://t.me/kruglikapp`.

Переменные `BOT_TOKEN` и `TGCLOUD_WEBPUSH_URL` больше не нужны — их можно удалить.

Нужны также:

- KV namespace с именем переменной **`WEBPUSH_KV`** (Dashboard → Storage & Databases → KV → Create namespace, затем Workers → Settings → Bindings → KV namespace → Variable name `WEBPUSH_KV`).
- Cron Trigger **`*/15 * * * *`** (Dashboard → Worker → Settings → Triggers → Cron Triggers).

## Обновление через Cloudflare Dashboard (без CLI)

1. Создайте KV namespace (например, `kruglik-webpush`).
2. В Worker `kruglik-push`: Settings → Bindings → Add → KV namespace, Variable name `WEBPUSH_KV`, выберите namespace.
3. Settings → Variables and Secrets: добавьте секреты `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_JWK`, `VAPID_SUBJECT`; удалите `BOT_TOKEN` и `TGCLOUD_WEBPUSH_URL`.
4. Settings → Triggers → Cron Triggers: добавьте `*/15 * * * *`.
5. Вставьте актуальный `worker.js` в редактор Worker и нажмите **Deploy**.
6. URL Worker и GitHub Actions variable `WEBPUSH_ENDPOINT_URL` (`https://kruglik-push.simpsonne1.workers.dev`) остаются прежними.

## Деплой через Wrangler

```bash
cd cf-webpush-proxy

# 1. Создать KV namespace и вставить его id в wrangler.toml вместо REPLACE_WITH_WEBPUSH_KV_NAMESPACE_ID:
npx wrangler kv namespace create WEBPUSH_KV

# 2. Задеплоить Worker, привязку KV и Cron Trigger:
npx wrangler deploy

# 3. Задать секреты (значения вводятся интерактивно):
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_JWK
npx wrangler secret put VAPID_SUBJECT
```

## Проверка после деплоя

```bash
# OPTIONS разрешённого Origin → 204 + CORS
curl -i -X OPTIONS "https://kruglik-push.simpsonne1.workers.dev" \
  -H "Origin: https://proshletsov.github.io" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Content-Type"

# Чужой Origin → 403
curl -i -X OPTIONS "https://kruglik-push.simpsonne1.workers.dev" \
  -H "Origin: https://evil.example"

# Пустой JSON → 400 ENDPOINT_ERROR/UNAUTHORIZED (валидация Worker, без записи в KV)
curl -i -X POST "https://kruglik-push.simpsonne1.workers.dev" \
  -H "Origin: https://proshletsov.github.io" \
  -H "Content-Type: application/json" \
  --data '{}'
```

Локальная проверка без деплоя: `npx wrangler dev` (секреты можно передать через `.dev.vars`, но не коммитить его).
