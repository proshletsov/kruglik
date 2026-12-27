package com.cardminder.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Встроенный OAuth-вход Яндекс Диска для Android APK.
 * Открывает только authorize-URL Яндекса, перехватывает возврат на
 * redirect_uri Круглика и передаёт токен/ошибку обратно в MainActivity.
 * Без JS-моста и без загрузки сторонних страниц.
 */
public class YandexOAuthActivity extends Activity {
    static final String EXTRA_URL = "com.cardminder.app.extra.OAUTH_URL";
    static final String EXTRA_TOKEN = "com.cardminder.app.extra.OAUTH_TOKEN";
    static final String EXTRA_ERROR = "com.cardminder.app.extra.OAUTH_ERROR";
    static final String EXTRA_STATE = "com.cardminder.app.extra.OAUTH_STATE";

    private static final String AUTHORIZE_HOST = "oauth.yandex.ru";
    private static final String AUTHORIZE_PATH = "/authorize";
    private static final String REDIRECT_URI = "https://proshletsov.github.io/kruglik/";
    private static final String REDIRECT_HOST = "proshletsov.github.io";
    private static final String REDIRECT_PATH = "/kruglik/";
    private static final int MAX_URL = 4096;
    private static final int MAX_TOKEN = 2048;
    private static final int MAX_ERROR = 300;
    private static final int MAX_STATE = 128;

    private WebView webView;

    static boolean isAllowedAuthorizeUrl(String raw) {
        if (raw == null) return false;
        String url = raw.trim();
        if (!url.equals(raw) || url.isEmpty() || url.length() > MAX_URL) return false;
        for (int i = 0; i < url.length(); i++) {
            char c = url.charAt(i);
            if (c <= 0x20 || c == 0x7f) return false;
        }
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception err) {
            return false;
        }
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        if (!AUTHORIZE_HOST.equalsIgnoreCase(uri.getHost())) return false;
        if (uri.getUserInfo() != null) return false;
        int port = uri.getPort();
        if (port != -1 && port != 443) return false;
        if (!AUTHORIZE_PATH.equals(uri.getPath())) return false;
        try {
            if (!"token".equals(uri.getQueryParameter("response_type"))) return false;
            if (!REDIRECT_URI.equals(uri.getQueryParameter("redirect_uri"))) return false;
            String clientId = uri.getQueryParameter("client_id");
            if (clientId == null || !clientId.matches("[A-Za-z0-9._-]{1,128}")) return false;
            String state = uri.getQueryParameter("state");
            if (state != null && state.length() > MAX_STATE) return false;
        } catch (Exception err) {
            return false;
        }
        return true;
    }

    private static boolean isAllowedAuthHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase();
        if (!h.matches("[a-z0-9.-]+") || h.startsWith(".") || h.endsWith(".") || h.contains("..")) {
            return false;
        }
        if (h.equals("yandex.ru") || h.equals("yandex.net") || h.equals("yandex.com") || h.equals("ya.ru")) {
            return true;
        }
        return h.endsWith(".yandex.ru")
                || h.endsWith(".yandex.net")
                || h.endsWith(".yandex.com")
                || h.endsWith(".ya.ru");
    }

    private static boolean isAllowedNavigation(Uri uri) {
        if (uri == null) return false;
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        if (uri.getUserInfo() != null) return false;
        int port = uri.getPort();
        if (port != -1 && port != 443) return false;
        return isAllowedAuthHost(uri.getHost());
    }

    private static boolean isRedirectUri(Uri uri) {
        if (uri == null) return false;
        if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
        if (!REDIRECT_HOST.equalsIgnoreCase(uri.getHost())) return false;
        if (uri.getUserInfo() != null) return false;
        int port = uri.getPort();
        if (port != -1 && port != 443) return false;
        return REDIRECT_PATH.equals(uri.getPath());
    }

    private static String cleanToken(String value) {
        if (value == null) return "";
        String out = value.trim();
        if (out.length() > MAX_TOKEN) return "";
        for (int i = 0; i < out.length(); i++) {
            char c = out.charAt(i);
            if (c <= 0x20 || c == 0x7f) return "";
        }
        return out;
    }

    private static String cleanText(String value, int maxLength) {
        if (value == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < value.length() && sb.length() < maxLength; i++) {
            char c = value.charAt(i);
            if (c >= 0x20 && c != 0x7f) sb.append(c);
        }
        return sb.toString().trim();
    }

    private void finishWithRedirect(Uri uri) {
        String rawFragment = null;
        try {
            rawFragment = uri.getEncodedFragment();
        } catch (Exception err) {
            rawFragment = null;
        }
        String token = "";
        String error = "";
        String state = "";
        if (rawFragment != null && !rawFragment.isEmpty()) {
            try {
                Uri parsed = Uri.parse("https://oauth.local/?" + rawFragment);
                token = cleanToken(parsed.getQueryParameter("access_token"));
                String errorRaw = parsed.getQueryParameter("error_description");
                if (errorRaw == null || errorRaw.isEmpty()) {
                    errorRaw = parsed.getQueryParameter("error");
                }
                error = cleanText(errorRaw, MAX_ERROR);
                state = cleanText(parsed.getQueryParameter("state"), MAX_STATE);
            } catch (Exception err) {
                token = "";
                error = "Не удалось разобрать ответ Яндекс OAuth";
            }
        }
        if (token.isEmpty() && error.isEmpty()) {
            error = "Яндекс OAuth не вернул токен";
        }
        Intent data = new Intent();
        data.putExtra(EXTRA_TOKEN, token);
        data.putExtra(EXTRA_ERROR, error);
        data.putExtra(EXTRA_STATE, state);
        setResult(RESULT_OK, data);
        finish();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String url = getIntent() == null ? null : getIntent().getStringExtra(EXTRA_URL);
        if (!isAllowedAuthorizeUrl(url)) {
            Intent data = new Intent();
            data.putExtra(EXTRA_TOKEN, "");
            data.putExtra(EXTRA_ERROR, "Некорректная ссылка Яндекс OAuth");
            data.putExtra(EXTRA_STATE, "");
            setResult(RESULT_CANCELED, data);
            finish();
            return;
        }
        try {
            getWindow().setStatusBarColor(Color.parseColor("#0d1322"));
            getWindow().setNavigationBarColor(Color.parseColor("#0d1322"));
        } catch (Exception err) {
            // цвет не критичен
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0d1322"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        WebView.setWebContentsDebuggingEnabled(false);

        try {
            CookieManager cookies = CookieManager.getInstance();
            cookies.setAcceptCookie(true);
            cookies.setAcceptThirdPartyCookies(webView, true);
        } catch (Exception err) {
            // без cookie вход не сработает, но не падаем
        }

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                try {
                    Uri uri = url == null ? null : Uri.parse(url);
                    if (isRedirectUri(uri)) {
                        if (view != null) view.stopLoading();
                        finishWithRedirect(uri);
                    }
                } catch (Exception err) {
                    // ignore
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                try {
                    Uri uri = request.getUrl();
                    if (uri == null) return true;
                    if (isRedirectUri(uri)) {
                        finishWithRedirect(uri);
                        return true;
                    }
                    return !isAllowedNavigation(uri);
                } catch (Exception err) {
                    return true;
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                try {
                    Uri uri = url == null ? null : Uri.parse(url);
                    if (uri == null) return true;
                    if (isRedirectUri(uri)) {
                        finishWithRedirect(uri);
                        return true;
                    }
                    return !isAllowedNavigation(uri);
                } catch (Exception err) {
                    return true;
                }
            }
        });

        setContentView(webView);
        webView.loadUrl(url);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        setResult(RESULT_CANCELED);
        finish();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.setVisibility(View.GONE);
                webView.destroy();
            } catch (Exception err) {
                // ignore
            }
            webView = null;
        }
        super.onDestroy();
    }
}
