#!/usr/bin/env bash
# Сборка единого Android APK Круглик (локальный сейф, без собственного сервера).
# Чистый WebView + Java без Gradle; в APK нет зашитых URL/токена/реальных данных.
# Требования: JDK 17/21, Android SDK cmdline-tools + platforms;android-35 + build-tools;35.0.0.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
if [ -z "${JAVA_HOME:-}" ] && command -v javac >/dev/null 2>&1; then
  JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
fi
export JAVA_HOME

TOOL="$ANDROID_HOME/build-tools/35.0.0"
PLATFORM="$ANDROID_HOME/platforms/android-35/android.jar"

# Опционально версия APK задаётся окружением (CI берёт её из тега релиза).
VERSION_ARGS=()
if [ -n "${APK_VERSION_CODE:-}" ]; then VERSION_ARGS+=(--version-code "$APK_VERSION_CODE"); fi
if [ -n "${APK_VERSION_NAME:-}" ]; then VERSION_ARGS+=(--version-name "$APK_VERSION_NAME"); fi
if [ "${#VERSION_ARGS[@]}" -gt 0 ]; then VERSION_ARGS+=(--replace-version); fi

[ -x "$TOOL/aapt2" ] || { echo "Нет aapt2: $TOOL/aapt2" >&2; exit 1; }
[ -f "$PLATFORM" ] || { echo "Нет android.jar: $PLATFORM" >&2; exit 1; }

BUILD="$ROOT/android/build"
rm -rf "$BUILD"
mkdir -p "$BUILD/assets/www" "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$ROOT/dist"

cp "$ROOT/webapp/index.html" "$ROOT/webapp/app.js" "$ROOT/webapp/qr-decoder.js" "$BUILD/assets/www/"
cp "$ROOT/webapp/style.min.css" "$BUILD/assets/www/style.css"
mkdir -p "$BUILD/assets/www/icons"
cp "$ROOT"/webapp/icons/icon-192.png "$ROOT"/webapp/icons/icon-512.png "$ROOT"/webapp/icons/apple-touch-icon.png "$ROOT"/webapp/icons/icon-maskable-512.png "$BUILD/assets/www/icons/"

echo "== offline backend bundle =="
node "$ROOT/scripts/build-offline-bundle.mjs" --out "$BUILD/assets/www/backend.bundle.js"

# Офлайн-бэкенд остаётся в assets (для офлайн-запуска), но подключается лениво из app.js.
# URL уведомлений также передаётся при сборке через REMINDER_ENDPOINT_URL.
node - "$BUILD/assets/www/index.html" <<'NODE'
const fs = require('fs');
const file = process.argv[2];
let html = fs.readFileSync(file, 'utf8');
const injections = [];
if (!html.includes('CARDMINDER_BACKEND_URL')) {
  injections.push('<script>window.CARDMINDER_BACKEND_URL = "backend.bundle.js";</script>');
}
if (!html.includes('CARDMINDER_QR_DECODER_URL')) {
  injections.push('<script>window.CARDMINDER_QR_DECODER_URL = "qr-decoder.js";</script>');
}
if (!html.includes('CARDMINDER_REMINDER_URL')) {
  const reminderUrl = String(process.env.REMINDER_ENDPOINT_URL || '').trim();
  const safeJson = JSON.stringify(reminderUrl).replace(/</g, '\\u003c');
  injections.push('<script>window.CARDMINDER_REMINDER_URL = ' + safeJson + ';</script>');
}
if (injections.length) {
  const prefix = injections.join('\n    ');
  html = html.replace(
    /(\s*)<script src="app\.js"><\/script>/,
    (m, ws) => `${ws}${prefix}${ws}<script src="app.js"></script>`,
  );
  fs.writeFileSync(file, html);
}
NODE

node "$ROOT/scripts/csp-finalize.mjs" "$BUILD/assets/www/index.html" --connect-url "${REMINDER_ENDPOINT_URL:-}" --no-telegram

echo "== aapt2 compile/link =="
"$TOOL/aapt2" compile --dir "$ROOT/android/res" -o "$BUILD/res.zip"
"$TOOL/aapt2" link \
  -o "$BUILD/base.apk" \
  -I "$PLATFORM" \
  --manifest "$ROOT/android/AndroidManifest.xml" \
  -R "$BUILD/res.zip" \
  -A "$BUILD/assets" \
  --java "$BUILD/gen" \
  --min-sdk-version 29 \
  --target-sdk-version 34 \
  --auto-add-overlay \
  ${VERSION_ARGS[@]+"${VERSION_ARGS[@]}"}

echo "== javac =="
find "$ROOT/android/java" "$BUILD/gen" -name '*.java' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 1.8 -target 1.8 \
  -classpath "$PLATFORM" \
  -d "$BUILD/classes" \
  @"$BUILD/sources.txt"

echo "== d8 =="
find "$BUILD/classes" -name '*.class' > "$BUILD/classes.txt"
"$TOOL/d8" --release --lib "$PLATFORM" --min-api 29 --output "$BUILD/dex" $(cat "$BUILD/classes.txt")

cp "$BUILD/base.apk" "$BUILD/unaligned.apk"
(cd "$BUILD/dex" && zip -q -j "$BUILD/unaligned.apk" classes.dex)
"$TOOL/zipalign" -f -p 4 "$BUILD/unaligned.apk" "$BUILD/aligned.apk"

echo "== signing =="
KS_DIR="${CARDMINDER_KEY_DIR:-/root/.config/cardminder}"
KEYSTORE="$KS_DIR/android.keystore"
PASSFILE="$KS_DIR/android-keystore.pass"
mkdir -p "$KS_DIR"
chmod 700 "$KS_DIR"
if [ ! -f "$KEYSTORE" ]; then
  if [ "${ALLOW_GENERATE_APK_KEY:-0}" != "1" ]; then
    echo "Ошибка: keystore не найден: $KEYSTORE" >&2
    echo "Небезопасная автогенерация ключа отключена. Укажите существующий CARDMINDER_KEY_DIR или явно задайте ALLOW_GENERATE_APK_KEY=1 для локальной временной подписи." >&2
    exit 1
  fi
  echo "ВНИМАНИЕ: ALLOW_GENERATE_APK_KEY=1 — генерируется новый временный ключ подписи" >&2
  umask 077
  PASS="$(openssl rand -hex 16)"
  printf '%s' "$PASS" > "$PASSFILE"
  chmod 600 "$PASSFILE"
  keytool -genkeypair \
    -keystore "$KEYSTORE" \
    -storepass "$PASS" \
    -keypass "$PASS" \
    -alias cardminder \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=Круглик, O=Personal, C=RU" >/dev/null 2>&1
  chmod 600 "$KEYSTORE"
fi
if [ ! -f "$PASSFILE" ]; then
  echo "Ошибка: нет файла пароля keystore: $PASSFILE" >&2
  exit 1
fi
PASS="$(cat "$PASSFILE")"

"$TOOL/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias cardminder \
  --ks-pass "pass:$PASS" \
  --key-pass "pass:$PASS" \
  --out "$ROOT/dist/Kruglik.apk" \
  "$BUILD/aligned.apk"
VERIFY_OUT="$("$TOOL/apksigner" verify --verbose "$ROOT/dist/Kruglik.apk" 2>&1)"
printf '%s\n' "$VERIFY_OUT"
if ! printf '%s\n' "$VERIFY_OUT" | grep -qE 'Verified using v3 scheme.*: true'; then
  echo "Ошибка: APK не подтверждён подписью APK Signature Scheme v3" >&2
  exit 1
fi
echo "APK version: ${APK_VERSION_NAME:-из AndroidManifest.xml} (versionCode ${APK_VERSION_CODE:-из AndroidManifest.xml})"
ls -lh "$ROOT/dist/Kruglik.apk"
