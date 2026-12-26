package com.cardminder.app;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Фоновый загрузчик и установщик обновлений APK из GitHub Releases.
 * Проверяет SHA-256, лимиты размера/таймауты, разрешение на установку
 * неизвестных источников и передаёт файл системному установщику через
 * собственный read-only UpdateFileProvider.
 */
final class ApkUpdater {
    static final String UPDATES_DIR = UpdateFileProvider.UPDATES_DIR;
    static final String APK_NAME = UpdateFileProvider.APK_NAME;
    static final String SHA256_NAME = "Kruglik.apk.sha256";

    static final long MAX_SHA_BYTES = 1024L;
    static final long MAX_APK_BYTES = 50L * 1024L * 1024L;
    static final int SHA_TIMEOUT_MS = 10_000;
    static final int APK_TIMEOUT_MS = 60_000;
    private static final int MAX_REDIRECTS = 5;
    private static final Pattern SHA256_PATTERN =
            Pattern.compile("^([0-9a-fA-F]{64})(?:\\s|$)");

    private final MainActivity activity;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean running = new AtomicBoolean(false);

    ApkUpdater(MainActivity activity) {
        this.activity = activity;
    }

    void install(final String apkUrl, final String sha256Url) {
        if (!WebBridge.isAllowedReleaseUrl(apkUrl, APK_NAME)
                || !WebBridge.isAllowedReleaseUrl(sha256Url, SHA256_NAME)) {
            sendProgress(activity, "error", 0, "Недопустимая ссылка на обновление");
            return;
        }
        if (!running.compareAndSet(false, true)) return;
        executor.execute(() -> {
            try {
                sendProgress(activity, "downloading", 0, "Скачивание: 0%...");
                String expectedSha256 = fetchExpectedSha256(sha256Url);
                File apkFile = downloadApk(apkUrl, expectedSha256);
                if (apkFile == null) return;
                if (!hasInstallPermission()) {
                    sendProgress(
                            activity,
                            "permission",
                            100,
                            "Разрешите установку из этого источника в настройках и нажмите «Установить обновление» ещё раз");
                    openInstallPermissionSettings();
                    return;
                }
                sendProgress(activity, "installing", 100, "Открытие установщика...");
                openInstaller(apkFile);
            } catch (Exception err) {
                sendProgress(
                        activity,
                        "error",
                        0,
                        "Не удалось скачать обновление: " + safeMessage(err));
            } finally {
                running.set(false);
            }
        });
    }

    private boolean hasInstallPermission() {
        if (Build.VERSION.SDK_INT < 26) return true;
        try {
            PackageManager pm = activity.getPackageManager();
            return pm != null && pm.canRequestPackageInstalls();
        } catch (Exception err) {
            return false;
        }
    }

    private void openInstallPermissionSettings() {
        activity.runOnUiThread(() -> {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                activity.startActivity(intent);
            } catch (Exception err) {
                sendProgress(
                        activity,
                        "error",
                        0,
                        "Не удалось открыть настройки установки: " + safeMessage(err));
            }
        });
    }

    private void openInstaller(File apkFile) {
        final Uri uri = new Uri.Builder()
                .scheme("content")
                .authority(UpdateFileProvider.AUTHORITY)
                .appendPath(UPDATES_DIR)
                .appendPath(APK_NAME)
                .build();
        activity.runOnUiThread(() -> {
            try {
                if (!apkFile.isFile()) {
                    throw new IOException("APK не найден");
                }
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(intent);
            } catch (Exception err) {
                sendProgress(
                        activity,
                        "error",
                        0,
                        "Не удалось открыть установщик: " + safeMessage(err));
            }
        });
    }

    private static HttpURLConnection openConnection(String urlString, int timeoutMs)
            throws IOException {
        String currentUrl = urlString;
        for (int redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            URL url = new URL(currentUrl);
            if (!"https".equalsIgnoreCase(url.getProtocol()) || url.getUserInfo() != null) {
                throw new IOException("Недопустимый URL");
            }
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("User-Agent", "Kruglik-Android-Updater");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Редирект без адреса");
                }
                URL next = new URL(url, location.trim());
                if (!"https".equalsIgnoreCase(next.getProtocol())
                        || next.getUserInfo() != null) {
                    throw new IOException("Недопустимый редирект");
                }
                currentUrl = next.toString();
                continue;
            }
            if (code != HttpURLConnection.HTTP_OK) {
                conn.disconnect();
                throw new IOException("HTTP " + code);
            }
            return conn;
        }
        throw new IOException("Слишком много редиректов");
    }

    private static String fetchExpectedSha256(String sha256Url) throws Exception {
        HttpURLConnection conn = openConnection(sha256Url, SHA_TIMEOUT_MS);
        try {
            long declared = conn.getContentLengthLong();
            if (declared > MAX_SHA_BYTES) {
                throw new IOException("Файл SHA-256 слишком большой");
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] buffer = new byte[256];
                int read;
                long total = 0;
                while ((read = in.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_SHA_BYTES) {
                        throw new IOException("Файл SHA-256 слишком большой");
                    }
                    out.write(buffer, 0, read);
                }
            }
            String text = new String(out.toByteArray(), StandardCharsets.US_ASCII).trim();
            Matcher matcher = SHA256_PATTERN.matcher(text);
            if (!matcher.find()) {
                throw new IOException("Некорректный формат SHA-256");
            }
            return matcher.group(1).toLowerCase(Locale.ROOT);
        } finally {
            conn.disconnect();
        }
    }

    private File downloadApk(String apkUrl, String expectedSha256) throws Exception {
        File dir = new File(activity.getCacheDir(), UPDATES_DIR);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Не удалось создать каталог обновлений");
        }
        File finalFile = new File(dir, APK_NAME);
        File tempFile = new File(dir, APK_NAME + ".part");
        if (tempFile.exists()) tempFile.delete();
        if (finalFile.exists()) finalFile.delete();

        HttpURLConnection conn = openConnection(apkUrl, APK_TIMEOUT_MS);
        boolean completed = false;
        try {
            long declared = conn.getContentLengthLong();
            if (declared > MAX_APK_BYTES) {
                throw new IOException("APK превышает лимит 50 МБ");
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            int lastPercent = -1;
            try (InputStream in = conn.getInputStream();
                    FileOutputStream out = new FileOutputStream(tempFile)) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_APK_BYTES) {
                        throw new IOException("APK превышает лимит 50 МБ");
                    }
                    out.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    if (declared > 0) {
                        int percent = (int) Math.min(100L, (total * 100L) / declared);
                        if (percent != lastPercent) {
                            lastPercent = percent;
                            sendProgress(
                                    activity,
                                    "downloading",
                                    percent,
                                    "Скачивание: " + percent + "%...");
                        }
                    }
                }
                out.flush();
            }
            if (total <= 0) throw new IOException("Пустой APK");
            sendProgress(activity, "downloading", 100, "Скачивание: 100%...");
            sendProgress(activity, "verifying", 100, "Проверка подписи SHA-256...");
            String actualSha256 = toHex(digest.digest());
            boolean same = MessageDigest.isEqual(
                    actualSha256.getBytes(StandardCharsets.US_ASCII),
                    expectedSha256.getBytes(StandardCharsets.US_ASCII));
            if (!same) {
                tempFile.delete();
                sendProgress(
                        activity,
                        "error",
                        0,
                        "Ошибка целостности: SHA-256 скачанного APK не совпадает с .sha256");
                return null;
            }
            if (finalFile.exists() && !finalFile.delete()) {
                throw new IOException("Не удалось заменить старый APK");
            }
            if (!tempFile.renameTo(finalFile)) {
                throw new IOException("Не удалось сохранить APK");
            }
            completed = true;
            return finalFile;
        } finally {
            conn.disconnect();
            if (!completed && tempFile.exists()) tempFile.delete();
        }
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static String safeMessage(Throwable err) {
        String message = err == null ? "" : err.getMessage();
        if (message == null || message.trim().isEmpty()) {
            message = err == null ? "ошибка" : err.getClass().getSimpleName();
        }
        message = message.replaceAll("[\\r\\n]+", " ").trim();
        return message.length() > 160 ? message.substring(0, 160) : message;
    }

    static void sendProgress(MainActivity activity, String stage, int percent, String message) {
        if (activity == null) return;
        try {
            JSONObject payload = new JSONObject();
            payload.put("stage", stage == null ? "error" : stage);
            payload.put("percent", Math.max(0, Math.min(100, percent)));
            payload.put("message", message == null ? "" : message);
            activity.emitApkUpdateProgress(payload.toString());
        } catch (Exception err) {
            // WebView уже закрыт или недоступен
        }
    }
}
