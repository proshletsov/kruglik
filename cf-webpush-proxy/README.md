# Cloudflare Worker: CORS-прокси Web Push

Лёгкий публичный прокси для standalone-PWA Круглика (GitHub Pages), чтобы браузер мог отправлять подписку и расписание в защищённый endpoint `tgcloud`, который принимает только `Authorization: TMA <base64(initData)>`.

> **Статус живой проверки 2026-12-30:** `OPTIONS` с разрешённым Origin → `204`, чужой Origin → `403`; `POST {}` через развёрнутый Worker `https://kruglik-push.simpsonne1.workers.dev` → `401 UNAUTHORIZED` от tgcloud. Шлюз отклонил HMAC-only `initData` без Ed25519-поля `signature`, поэтому в текущем виде прокси не проходит авторизацию tgcloud. Нужен собственный публичный Web Push endpoint (KV + Cron) либо иной способ авторизации.

Worker:

- принимает только `OPTIONS` и `POST` с `Origin: https://proshletsov.github.io` (остальным — `403`);
- ограничивает тело запроса 64 КБ;
- сам генерирует свежий `initData` (`auth_date` = текущее время) через `HMAC-SHA256` с секретом `BOT_TOKEN`;
- пересылает тело как `application/json` в `TGCLOUD_WEBPUSH_URL`;
- возвращает ответ tgcloud с CORS-заголовками для GitHub Pages.

Секреты в коде и `wrangler.toml` не хранятся.

## Деплой (один раз)

```bash
cd cf-webpush-proxy
npx wrangler login   # если ещё не авторизованы в Cloudflare
npx wrangler deploy

# После деплоя задайте секреты (значения вводятся интерактивно и не попадают в репозиторий):
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TGCLOUD_WEBPUSH_URL
```

- `BOT_TOKEN` — токен бота из BotFather (тот же бот, к которому привязан проект tgcloud).
- `TGCLOUD_WEBPUSH_URL` — полный URL задеплоенного endpoint `/api/webpush`.

`npx wrangler deploy` выведет публичный адрес вида `https://kruglik-webpush-proxy.<subdomain>.workers.dev`. Укажите его в переменной GitHub Actions:

```bash
gh variable set WEBPUSH_ENDPOINT_URL --body "https://kruglik-webpush-proxy.<subdomain>.workers.dev"
```

После этого перезапустите workflow `Deploy Круглик PWA to GitHub Pages` (push в `main` или `workflow_dispatch`), чтобы новая сборка PWA получила новый URL endpoint и origin в CSP `connect-src`.

## Проверка после деплоя

```bash
# OPTIONS с разрешённым Origin → 204 и CORS-заголовки
curl -i -X OPTIONS "https://kruglik-webpush-proxy.<subdomain>.workers.dev" \
  -H "Origin: https://proshletsov.github.io" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Content-Type"

# Чужой Origin → 403
curl -i -X OPTIONS "https://kruglik-webpush-proxy.<subdomain>.workers.dev" \
  -H "Origin: https://evil.example"

# POST с пустым JSON → должен вернуть ошибку endpoint tgcloud (400), а не 401 платформы
curl -i -X POST "https://kruglik-webpush-proxy.<subdomain>.workers.dev" \
  -H "Origin: https://proshletsov.github.io" \
  -H "Content-Type: application/json" \
  --data '{}'
```

Локальная проверка без деплоя: `npx wrangler dev` (секреты можно передать через `.dev.vars`, но не коммитить его).
