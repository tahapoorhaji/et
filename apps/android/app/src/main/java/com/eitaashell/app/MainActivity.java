package com.eitaashell.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.webkit.JavaScriptExecutionWorld;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * تک‌اپلیکیشن واحد دو-WebView:
 *   - `tgView`: فقط محیط واقعی `Ajaxy/telegram-tt` را نمایش می‌دهد.
 *   - `eitaaView`: نشست رسمی `https://web.eitaa.com` را مخفیانه در پس‌زمینه نگه می‌دارد
 *     و فقط بار اول (برای لاگین)، در صورت انقضای نشست، یا با درخواست «اکسپلور/تماس»
 *     به‌صورت موقت روی صفحه می‌آید.
 *
 * رعایت سخت‌گیرانه ممیزی امنیتی فاز ۰:
 *   - W2: بدون `AndroidUpdateInstaller` و بدون `REQUEST_INSTALL_PACKAGES`.
 *   - W3: `SecureStore` با کلید صریح 256 بیتی AES-GCM و AAD.
 *   - W4: پشتیبانی پویا از `FLAG_SECURE` در چت‌های امن.
 *   - W5: تطبیق دقیق پیشوند (`startsWith`) در `keyAllowed()`.
 *   - W11: `safeUri()` برای جلوگیری از کرش روی URLهای null.
 *   - بدون `addJavascriptInterface`؛ فقط `WebViewCompat.addWebMessageListener`.
 */
public class MainActivity extends Activity {
    private static final String EITAA_ORIGIN = "https://web.eitaa.com";
    private static final String LOCAL_ORIGIN = "https://appassets.androidplatform.net";
    private static final String TG_ENTRY_URL = LOCAL_ORIGIN + "/assets/tg/index.html";
    private static final Set<String> EITAA_ORIGINS = Collections.singleton(EITAA_ORIGIN);
    private static final Set<String> LOCAL_ORIGINS = Collections.singleton(LOCAL_ORIGIN);
    private static final int MAX_MSG_LEN = 1_000_000;

    private FrameLayout root;
    private WebView eitaaView;
    private WebView tgView;
    private LinearLayout overlayBar;
    private TextView overlayLabel;

    private JavaScriptReplyProxy tgProxy;
    private JavaScriptReplyProxy eitaaProxy;
    private final Map<String, String> pendingFromTg = new ConcurrentHashMap<>();

    private SecureStore store;
    private JSONObject storeData;
    private WebViewAssetLoader assetLoader;

    private boolean eitaaAuthenticated = false;
    private boolean manualOverlayOpen = false;
    private boolean flagSecureEnabled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            store = new SecureStore(this);
            storeData = store.read();
        } catch (Exception e) {
            finish();
            return;
        }

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD)) {
            finish();
            return;
        }

        assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        WebView.setWebContentsDebuggingEnabled(false);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0e1621"));

        eitaaView = createEitaaBackgroundWebView();
        tgView = createTelegramUiWebView();
        overlayBar = createOverlayBackBar();

        // لایه زیرین: ایتا همیشه با ابعاد کامل زنده می‌ماند (فقط INVISIBLE تا JS/DOM Observer متوقف نشود)
        root.addView(eitaaView, new FrameLayout.LayoutParams(-1, -1));
        root.addView(tgView, new FrameLayout.LayoutParams(-1, -1));
        root.addView(overlayBar, new FrameLayout.LayoutParams(-1, dp(52), Gravity.TOP));
        setContentView(root);

        applyVisibilityState();
        eitaaView.loadUrl(EITAA_ORIGIN + "/");
        tgView.loadUrl(TG_ENTRY_URL);
    }

    private LinearLayout createOverlayBackBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        bar.setBackgroundColor(Color.parseColor("#17212b"));
        bar.setPadding(dp(12), dp(6), dp(12), dp(6));

        overlayLabel = new TextView(this);
        overlayLabel.setText(R.string.overlay_login);
        overlayLabel.setTextColor(Color.WHITE);
        overlayLabel.setTextSize(14);
        bar.addView(overlayLabel, new LinearLayout.LayoutParams(0, -2, 1f));

        Button backBtn = new Button(this);
        backBtn.setText(R.string.back_to_telegram);
        backBtn.setAllCaps(false);
        backBtn.setTextColor(Color.WHITE);
        backBtn.setBackgroundColor(Color.parseColor("#2b5278"));
        backBtn.setOnClickListener(v -> {
            manualOverlayOpen = false;
            applyVisibilityState();
        });
        bar.addView(backBtn, new LinearLayout.LayoutParams(-2, dp(38)));
        return bar;
    }

    private void applyVisibilityState() {
        boolean showEitaa = !eitaaAuthenticated || manualOverlayOpen;
        if (showEitaa) {
            eitaaView.setVisibility(View.VISIBLE);
            eitaaView.bringToFront();
            tgView.setVisibility(View.INVISIBLE);
            overlayBar.setVisibility(manualOverlayOpen ? View.VISIBLE : View.GONE);
            overlayBar.bringToFront();
        } else {
            eitaaView.setVisibility(View.INVISIBLE);
            tgView.setVisibility(View.VISIBLE);
            tgView.bringToFront();
            overlayBar.setVisibility(View.GONE);
        }
    }

    @android.annotation.SuppressLint("SetJavaScriptEnabled")
    private void applyBaseSecuritySettings(WebView view) {
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
    }

    private WebView createEitaaBackgroundWebView() {
        WebView view = new WebView(this);
        applyBaseSecuritySettings(view);
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (!req.isForMainFrame()) return false;
                Uri uri = req.getUrl();
                if (isAllowedEitaaUrl(uri)) return false;
                if ("https".equals(uri.getScheme())) openExternal(uri);
                return true;
            }

            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler h, android.net.http.SslError e) {
                h.cancel();
            }
        });

        JavaScriptExecutionWorld world = WebViewCompat.getExecutionWorld(view, "eitaashell");

        // ۱) کانال RPC نشست مخفی ایتا
        WebViewCompat.addWebMessageListener(view, "eitaaHost", EITAA_ORIGINS, world,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !EITAA_ORIGIN.equals(origin.toString()) || !isAllowedEitaaUrl(safeUri(v.getUrl()))) {
                    return;
                }
                eitaaProxy = reply;
                handleEitaaMessage(msg);
            }
        );

        // ۲) کانال ذخیره‌سازی امن CipherGap (با SecureStore AES-256-GCM و strict prefix)
        WebViewCompat.addWebMessageListener(view, "cgNative", EITAA_ORIGINS, world,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !EITAA_ORIGIN.equals(origin.toString()) || !isAllowedEitaaUrl(safeUri(v.getUrl()))) {
                    return;
                }
                handleCipherGapStorage(msg, reply, origin.getHost());
            }
        );

        // ۳) کانال FLAG_SECURE
        WebViewCompat.addWebMessageListener(view, "esNative", EITAA_ORIGINS, world,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !EITAA_ORIGIN.equals(origin.toString())) return;
                handleFlagSecureMessage(msg);
            }
        );

        try {
            WebViewCompat.addJavaScriptOnEvent(view, readAsset("page.js"),
                WebViewCompat.INJECTION_EVENT_DOCUMENT_START, EITAA_ORIGINS,
                WebViewCompat.getExecutionWorld(view, JavaScriptExecutionWorld.PAGE_WORLD_NAME));
            WebViewCompat.addJavaScriptOnEvent(view, readAsset("content.js"),
                WebViewCompat.INJECTION_EVENT_DOCUMENT_END, EITAA_ORIGINS, world);
            WebViewCompat.addJavaScriptOnEvent(view, readAsset("eitaa_bridge.js"),
                WebViewCompat.INJECTION_EVENT_DOCUMENT_END, EITAA_ORIGINS, world);
        } catch (IOException e) {
            throw new IllegalStateException("Bundled Eitaa/CipherGap assets unavailable", e);
        }
        return view;
    }

    private WebView createTelegramUiWebView() {
        WebView view = new WebView(this);
        applyBaseSecuritySettings(view);
        view.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                return assetLoader.shouldInterceptRequest(req.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (!req.isForMainFrame()) return false;
                Uri uri = req.getUrl();
                if (uri.toString().startsWith(LOCAL_ORIGIN + "/assets/")) return false;
                if ("https".equals(uri.getScheme())) openExternal(uri);
                return true;
            }

            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler h, android.net.http.SslError e) {
                h.cancel();
            }
        });

        WebViewCompat.addWebMessageListener(view, "tgBridge", LOCAL_ORIGINS,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !LOCAL_ORIGIN.equals(origin.toString())) return;
                tgProxy = reply;
                handleTelegramMessage(msg);
            }
        );

        WebViewCompat.addWebMessageListener(view, "esNative", LOCAL_ORIGINS,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !LOCAL_ORIGIN.equals(origin.toString())) return;
                handleFlagSecureMessage(msg);
            }
        );

        return view;
    }

    private void handleTelegramMessage(WebMessageCompat msg) {
        String raw = msg.getData();
        if (raw == null || raw.length() > MAX_MSG_LEN) return;
        try {
            JSONObject obj = new JSONObject(raw);
            String id = obj.optString("id");
            String op = obj.optString("op");

            if ("show_eitaa_overlay".equals(op)) {
                String mode = obj.optString("mode", "explore");
                runOnUiThread(() -> {
                    manualOverlayOpen = true;
                    overlayLabel.setText("call".equals(mode) ? R.string.overlay_call : R.string.overlay_explore);
                    applyVisibilityState();
                });
                replyToTg(id, new JSONObject().put("ok", true), null);
                return;
            }
            if ("hide_eitaa_overlay".equals(op)) {
                runOnUiThread(() -> {
                    manualOverlayOpen = false;
                    applyVisibilityState();
                });
                replyToTg(id, new JSONObject().put("ok", true), null);
                return;
            }

            if (eitaaProxy == null) {
                if ("get_auth_state".equals(op)) {
                    replyToTg(id, new JSONObject().put("authenticated", eitaaAuthenticated), null);
                } else {
                    replyToTg(id, null, "Eitaa background session is still loading.");
                }
                return;
            }
            if (!id.isEmpty()) pendingFromTg.put(id, op);
            eitaaProxy.postMessage(obj.toString());
        } catch (Exception e) {
            // نادیده‌گرفتن پیام نامعتبر
        }
    }

    private void handleEitaaMessage(WebMessageCompat msg) {
        String raw = msg.getData();
        if (raw == null || raw.length() > MAX_MSG_LEN) return;
        try {
            JSONObject obj = new JSONObject(raw);
            String type = obj.optString("type");
            if ("event".equals(type)) {
                if ("auth_state".equals(obj.optString("event"))) {
                    boolean nextAuth = obj.optBoolean("authenticated", false);
                    runOnUiThread(() -> {
                        eitaaAuthenticated = nextAuth;
                        if (!nextAuth) manualOverlayOpen = false;
                        applyVisibilityState();
                    });
                }
                if (tgProxy != null) tgProxy.postMessage(obj.toString());
                return;
            }
            if ("response".equals(type)) {
                String id = obj.optString("id");
                pendingFromTg.remove(id);
                if (tgProxy != null) tgProxy.postMessage(obj.toString());
            }
        } catch (Exception ignored) { /* نادیده‌گرفتن پیام نامعتبر */ }
    }

    private synchronized void handleCipherGapStorage(WebMessageCompat msg, JavaScriptReplyProxy reply, String originHost) {
        String id = "";
        try {
            String raw = msg.getData();
            if (raw == null || raw.length() > MAX_MSG_LEN) return;
            JSONObject req = new JSONObject(raw);
            id = req.optString("id");
            String op = req.optString("op");
            Object result = JSONObject.NULL;

            if ("ready".equals(op)) {
                result = new JSONObject().put("compatible", true);
            } else if ("get".equals(op)) {
                JSONObject out = new JSONObject();
                Object keysObj = req.opt("keys");
                if (keysObj instanceof JSONArray) {
                    JSONArray arr = (JSONArray) keysObj;
                    for (int i = 0; i < arr.length(); i++) {
                        String k = arr.getString(i);
                        if (keyAllowed(k, false, originHost) && storeData.has(k)) out.put(k, storeData.get(k));
                    }
                } else if (keysObj instanceof String) {
                    String k = (String) keysObj;
                    if (keyAllowed(k, false, originHost) && storeData.has(k)) out.put(k, storeData.get(k));
                } else if (keysObj == null || keysObj == JSONObject.NULL) {
                    Iterator<String> it = storeData.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if (keyAllowed(k, false, originHost)) out.put(k, storeData.get(k));
                    }
                }
                result = out;
            } else if ("set".equals(op)) {
                JSONObject vals = req.getJSONObject("values");
                Iterator<String> it = vals.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    if (!keyAllowed(k, false, originHost)) throw new SecurityException("Storage scope denied");
                    storeData.put(k, vals.get(k));
                }
                if (storeData.toString().length() > 2_000_000) throw new IllegalArgumentException("Limit exceeded");
                store.write(storeData);
                result = new JSONObject();
            } else if ("remove".equals(op)) {
                Object keysObj = req.opt("keys");
                if (keysObj instanceof JSONArray) {
                    JSONArray arr = (JSONArray) keysObj;
                    for (int i = 0; i < arr.length(); i++) {
                        String k = arr.getString(i);
                        if (!keyAllowed(k, false, originHost)) throw new SecurityException("Storage scope denied");
                        storeData.remove(k);
                    }
                } else if (keysObj instanceof String) {
                    String k = (String) keysObj;
                    if (!keyAllowed(k, false, originHost)) throw new SecurityException("Storage scope denied");
                    storeData.remove(k);
                }
                store.write(storeData);
                result = new JSONObject();
            }
            JSONObject resp = new JSONObject().put("type", "response").put("id", id).put("result", result);
            reply.postMessage(resp.toString());
        } catch (Exception e) {
            try {
                reply.postMessage(new JSONObject().put("type", "response").put("id", id).put("error", "Storage error").toString());
            } catch (Exception ignored) { }
        }
    }

    private void handleFlagSecureMessage(WebMessageCompat msg) {
        String raw = msg.getData();
        if (raw == null || raw.length() > 4096) return;
        try {
            JSONObject obj = new JSONObject(raw);
            if ("set_flag_secure".equals(obj.optString("op"))) {
                boolean enabled = obj.optBoolean("enabled", true);
                runOnUiThread(() -> {
                    flagSecureEnabled = enabled;
                    if (enabled) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                });
            }
        } catch (Exception ignored) { }
    }

    private void replyToTg(String id, Object result, String error) {
        if (tgProxy == null) return;
        try {
            JSONObject resp = new JSONObject().put("type", "response").put("id", id);
            if (error != null) resp.put("error", error);
            else resp.put("result", result == null ? JSONObject.NULL : result);
            tgProxy.postMessage(resp.toString());
        } catch (Exception ignored) { }
    }

    /** تطبیق دقیق پیشوند (W5) */
    static boolean keyAllowed(String key, boolean isLocalUi, String originHost) {
        if (isLocalUi) return true;
        if (key == null || key.isEmpty() || key.length() >= 256 || key.contains("/")) return false;
        if (key.startsWith("ciphergap_ui_")
                || key.equals("ciphergap_enabled")
                || key.equals("cg_handled_nonces")
                || key.equals("ciphergap_forward_secrecy")
                || key.equals("ciphergap_retention_days")
                || key.equals("ciphergap_burned_messages")) {
            return true;
        }
        if (originHost == null || originHost.isEmpty()) return false;
        String prefix = originHost + "_";
        return key.startsWith(prefix)
            || key.startsWith("exchange_status_" + prefix)
            || key.startsWith("key_trust_" + prefix)
            || key.startsWith("peer_fp_" + prefix);
    }

    private static Uri safeUri(String url) {
        if (url == null || url.isEmpty()) return null;
        return Uri.parse(url);
    }

    private static boolean isAllowedEitaaUrl(Uri uri) {
        if (uri == null) return false;
        return "https".equals(uri.getScheme())
            && "web.eitaa.com".equals(uri.getHost())
            && uri.getUserInfo() == null
            && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private void openExternal(Uri uri) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
        catch (Exception ignored) { }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private String readAsset(String name) throws IOException {
        try (InputStream in = getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    @Override
    public void onBackPressed() {
        if (manualOverlayOpen) {
            manualOverlayOpen = false;
            applyVisibilityState();
            return;
        }
        if (eitaaAuthenticated && tgView != null && tgView.canGoBack()) {
            tgView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (eitaaView != null) eitaaView.destroy();
        if (tgView != null) tgView.destroy();
        super.onDestroy();
    }
}
