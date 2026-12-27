package com.cardminder.app;

import android.app.KeyguardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class WebBridge {
    private static final String VAULT_KEY_ALIAS = "cardminder_vault_wrap";
    private static final String PREF_WRAPPED_KEY = "vault_wrapped_key";
    private static final Set<String> ALLOWED_EXTERNAL_HOSTS = new HashSet<>(Arrays.asList(
            "oauth.yandex.ru",
            "pay.cloudtips.ru",
            "proshletsov.github.io"));
    static final String RELEASE_DOWNLOAD_PREFIX =
            "https://github.com/proshletsov/kruglik/releases/download/";
    static final String APK_ASSET_NAME = "Kruglik.apk";
    static final String SHA256_ASSET_NAME = "Kruglik.apk.sha256";

    private final MainActivity activity;
    private final ApkUpdater apkUpdater;

    static boolean isAllowedReleaseUrl(String url, String assetName) {
        if (url == null || assetName == null) return false;
        String raw = url.trim();
        if (!raw.equals(url) || raw.length() > 512) return false;
        if (!raw.startsWith(RELEASE_DOWNLOAD_PREFIX)) return false;
        if (!raw.endsWith("/" + assetName)) return false;
        if (raw.contains("?") || raw.contains("#") || raw.contains("..") || raw.contains("\\")) {
            return false;
        }
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c <= 0x20 || c == 0x7f) return false;
        }
        Uri uri = Uri.parse(raw);
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        if (!"github.com".equalsIgnoreCase(uri.getHost())) return false;
        if (uri.getUserInfo() != null) return false;
        int port = uri.getPort();
        if (port != -1 && port != 443) return false;
        String path = uri.getPath();
        if (path == null) return false;
        String prefixPath = "/proshletsov/kruglik/releases/download/";
        if (!path.startsWith(prefixPath)) return false;
        String rest = path.substring(prefixPath.length());
        int slash = rest.indexOf('/');
        if (slash <= 0 || slash != rest.length() - assetName.length() - 1) return false;
        String tag = rest.substring(0, slash);
        String fileName = rest.substring(slash + 1);
        return assetName.equals(fileName) && tag.matches("[A-Za-z0-9._-]+");
    }

    private boolean isTrustedPage() {
        try {
            return activity.isTrustedWebViewUrl();
        } catch (Exception err) {
            return false;
        }
    }

    public WebBridge(MainActivity activity) {
        this.activity = activity;
        this.apkUpdater = new ApkUpdater(activity);
    }

    /** Двухшаговое обновление APK: запускается только по действию пользователя. */
    @JavascriptInterface
    public void installApkUpdate(String apkUrl, String sha256Url) {
        if (!isTrustedPage()) return;
        if (!isAllowedReleaseUrl(apkUrl, APK_ASSET_NAME)
                || !isAllowedReleaseUrl(sha256Url, SHA256_ASSET_NAME)) {
            ApkUpdater.sendProgress(activity, "error", 0, "Недопустимая ссылка на обновление");
            return;
        }
        apkUpdater.install(apkUrl, sha256Url);
    }

    @JavascriptInterface
    public void setSystemBars(String colorHex, boolean light) {
        if (!isTrustedPage()) return;
        activity.applySystemBars(colorHex, light);
    }

    /**
     * Открывает OAuth-страницу во внешнем браузере (для доната/ссылок).
     * Вход через Яндекс в APK идёт через встроенный YandexOAuthActivity
     * (см. startYandexOAuthFlow в MainActivity) — здесь остаётся только
     * разрешённый allowlist для внешних ссылок.
     */
    @JavascriptInterface
    public void openExternalUrl(String url) {
        try {
            if (!isTrustedPage()) return;
            if (url == null || url.trim().isEmpty() || url.length() > 4096) return;
            Uri uri = Uri.parse(url.trim());
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || host == null) {
                return;
            }
            if (uri.getUserInfo() != null) return;
            int port = uri.getPort();
            if (port != -1 && port != 443) return;
            if (!ALLOWED_EXTERNAL_HOSTS.contains(host.toLowerCase())) return;
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Exception err) {
            toast("Не удалось открыть браузер");
        }
    }

    /** Встроенный OAuth-вход Яндекс Диска: только authorize-URL Яндекса. */
    @JavascriptInterface
    public void startYandexOAuth(String url) {
        if (!isTrustedPage()) return;
        if (!YandexOAuthActivity.isAllowedAuthorizeUrl(url)) {
            toast("Некорректная ссылка Яндекс OAuth");
            return;
        }
        activity.startYandexOAuthFlow(url);
    }

    @JavascriptInterface
    public String kvLoad() {
        if (!isTrustedPage()) return "{}";
        return LocalStore.load(activity);
    }

    @JavascriptInterface
    public boolean kvSave(String json) {
        if (!isTrustedPage()) return false;
        return LocalStore.save(activity, json);
    }

    @JavascriptInterface
    public void scheduleLocalNotifications(String json) {
        if (!isTrustedPage()) return;
        LocalNotificationScheduler.replaceSchedule(activity, json);
    }

    @JavascriptInterface
    public void notifyNow(String text) {
        if (!isTrustedPage()) return;
        LocalNotificationScheduler.showNow(activity, text);
    }

    @JavascriptInterface
    public boolean vaultKeySave(String rawKeyBase64) {
        if (!isTrustedPage()) return false;
        try {
            byte[] raw = Base64.decode(rawKeyBase64, Base64.DEFAULT);
            if (raw == null || raw.length != 32) return false;
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(VAULT_KEY_ALIAS)) {
                KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                        VAULT_KEY_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .setUserAuthenticationRequired(false)
                        .build();
                kg.init(spec);
                kg.generateKey();
            }
            SecretKey key = (SecretKey) ks.getKey(VAULT_KEY_ALIAS, null);
            if (key == null) return false;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(raw);
            byte[] combined = new byte[1 + iv.length + ct.length];
            combined[0] = (byte) iv.length;
            System.arraycopy(iv, 0, combined, 1, iv.length);
            System.arraycopy(ct, 0, combined, 1 + iv.length, ct.length);
            String encoded = Base64.encodeToString(combined, Base64.NO_WRAP);
            activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putString(PREF_WRAPPED_KEY, encoded)
                    .apply();
            return true;
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public String vaultKeyLoad() {
        if (!isTrustedPage()) return "";
        try {
            if (activity.isDeviceSecure() && !activity.consumeVaultKeyAccess()) {
                return "";
            }
            String encoded = activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .getString(PREF_WRAPPED_KEY, "");
            if (encoded == null || encoded.isEmpty()) return "";
            byte[] combined = Base64.decode(encoded, Base64.DEFAULT);
            if (combined.length < 2) return "";
            int ivLen = combined[0] & 0xff;
            if (ivLen < 12 || ivLen > 16 || combined.length <= 1 + ivLen) return "";
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(VAULT_KEY_ALIAS)) return "";
            SecretKey key = (SecretKey) ks.getKey(VAULT_KEY_ALIAS, null);
            if (key == null) return "";
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, combined, 1, ivLen));
            byte[] raw = cipher.doFinal(combined, 1 + ivLen, combined.length - 1 - ivLen);
            if (raw.length != 32) return "";
            return Base64.encodeToString(raw, Base64.NO_WRAP);
        } catch (Exception err) {
            return "";
        }
    }

    @JavascriptInterface
    public boolean vaultKeyAuthRequired() {
        if (!isTrustedPage()) return false;
        try {
            KeyguardManager km = (KeyguardManager) activity.getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isDeviceSecure();
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public void vaultKeyRequestAuth(String requestId) {
        if (!isTrustedPage()) return;
        activity.startVaultKeyAuth(requestId == null ? "" : requestId);
    }

    @JavascriptInterface
    public boolean vaultKeyAvailable() {
        if (!isTrustedPage()) return false;
        try {
            String encoded = activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .getString(PREF_WRAPPED_KEY, "");
            return encoded != null && !encoded.isEmpty();
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean vaultKeyClear() {
        if (!isTrustedPage()) return false;
        try {
            activity.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .remove(PREF_WRAPPED_KEY)
                    .apply();
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(VAULT_KEY_ALIAS)) ks.deleteEntry(VAULT_KEY_ALIAS);
            return true;
        } catch (Exception err) {
            return false;
        }
    }

    @JavascriptInterface
    public String saveFile(String filename, String mime, String content) {
        if (!isTrustedPage()) return "Не удалось сохранить файл";
        try {
            String safe = filename == null || filename.trim().isEmpty()
                    ? "cardminder.txt"
                    : filename.replaceAll("[^A-Za-z0-9._-]", "_");
            String type = mime == null || mime.trim().isEmpty()
                    ? "application/octet-stream"
                    : mime.trim();

            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safe);
            values.put(MediaStore.Downloads.MIME_TYPE, type);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Круглик");

            Uri uri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                return "Не удалось создать файл в Загрузках";
            }
            try (OutputStream os = activity.getContentResolver().openOutputStream(uri)) {
                if (os == null) {
                    return "Не удалось открыть файл для записи";
                }
                os.write((content == null ? "" : content).getBytes(StandardCharsets.UTF_8));
                os.flush();
            }

            final String message = "Сохранено в Загрузки/Круглик/" + safe;
            toast(message);
            if (type.equals("text/calendar")) {
                new Handler(Looper.getMainLooper()).post(() -> {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(uri, "text/calendar");
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(Intent.createChooser(intent, "Открыть .ics в календаре"));
                    } catch (Exception err) {
                        toast("Файл сохранён, откройте его в календаре из Загрузок");
                    }
                });
            }
            return message;
        } catch (Exception err) {
            return "Ошибка сохранения: " + err.getMessage();
        }
    }

    private void toast(final String message) {
        new Handler(Looper.getMainLooper()).post(
                () -> Toast.makeText(activity, message, Toast.LENGTH_LONG).show());
    }
}
