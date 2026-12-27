package com.eitaashell.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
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
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Date;
import java.util.Deque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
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
 *
 * سپر عیب‌یابی (فقط برای جلوگیری از صفحه سیاه کور):
 *   - `WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)` فقط در نسخه Debug.
 *   - MIME-type صریح برای `.js`/`.mjs`/`.wasm`/`.css`/`.webmanifest`/فونت‌ها روی `WebViewAssetLoader`.
 *   - صفحه Loading فارسی با Watchdog ۸ ثانیه‌ای و نمایش پیام خطای واقعی به‌جای `finish()` بی‌صدا.
 *   - Debug HUD شناور فارسی فقط وقتی `BuildConfig.DEBUG` درست است.
 */
public class MainActivity extends Activity {
    private static final String EITAA_ORIGIN = "https://web.eitaa.com";
    private static final String LOCAL_ORIGIN = "https://appassets.androidplatform.net";
    private static final String TG_ENTRY_URL = LOCAL_ORIGIN + "/assets/tg/index.html";
    private static final Set<String> EITAA_ORIGINS = Collections.singleton(EITAA_ORIGIN);
    private static final Set<String> LOCAL_ORIGINS = Collections.singleton(LOCAL_ORIGIN);
    private static final int MAX_MSG_LEN = 1_000_000;
    private static final int MAX_LOG_LINES = 220;
    private static final long BOOT_WATCHDOG_MS = 8_000L;
    private static final int BG_SLATE = Color.parseColor("#17212b");
    private static final int BG_CARD = Color.parseColor("#242f3d");
    private static final int ACCENT_BLUE = Color.parseColor("#2b5278");
    private static final int DANGER_RED = Color.parseColor("#c0392b");

    private static final Map<String, String> EXPLICIT_MIME_TYPES = buildMimeMap();

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Deque<String> debugLogs = new ArrayDeque<>();
    private final SimpleDateFormat timeFmt = new SimpleDateFormat("HH:mm:ss.SSS", Locale.US);

    private FrameLayout root;
    private WebView eitaaView;
    private WebView tgView;
    private LinearLayout overlayBar;
    private TextView overlayLabel;

    // لایه Boot / Loading فارسی (همیشه در لحظه شروع دیده می‌شود تا صفحه سیاه نداشته باشیم)
    private LinearLayout loadingOverlay;
    private ProgressBar loadingProgress;
    private TextView loadingTitle;
    private TextView loadingStatus;
    private LinearLayout loadingActions;

    // پنل Debug HUD فارسی (فقط در BuildConfig.DEBUG)
    private Button debugFab;
    private LinearLayout debugPanel;
    private TextView debugSummaryText;
    private TextView debugLogText;
    private ScrollView debugLogScroll;

    private JavaScriptReplyProxy tgProxy;
    private JavaScriptReplyProxy eitaaProxy;
    private final Map<String, String> pendingFromTg = new ConcurrentHashMap<>();

    private SecureStore store;
    private JSONObject storeData;
    private WebViewAssetLoader assetLoader;

    private boolean eitaaAuthenticated = false;
    private boolean manualOverlayOpen = false;
    private boolean manualShowTelegram = false;
    private boolean flagSecureEnabled = false;

    private boolean tgPageStarted = false;
    private boolean tgPageFinished = false;
    private boolean tgReady = false;
    private boolean tgFatalError = false;
    private String tgLastError = null;
    private String tgUrl = TG_ENTRY_URL;

    private boolean eitaaPageStarted = false;
    private boolean eitaaPageFinished = false;
    private boolean eitaaBridgeReady = false;
    private boolean eitaaFatalError = false;
    private String eitaaLastError = null;
    private String eitaaUrl = EITAA_ORIGIN + "/";

    private boolean watchdogFired = false;
    private boolean debugPanelOpen = false;
    private int consoleErrorCount = 0;

    private final Runnable bootWatchdog = new Runnable() {
        @Override
        public void run() {
            if (isFinishing() || isDestroyed()) return;
            watchdogFired = true;
            if (!tgReady) {
                logEvent("WARN", "WATCHDOG", "tgView ظرف ۸ ثانیه اعلام آماده بودن (tg_ready) نکرد.");
            }
            if (!eitaaPageFinished) {
                logEvent("WARN", "WATCHDOG", "eitaaView ظرف ۸ ثانیه کامل بارگذاری نشد.");
            }
            if (!eitaaPageFinished || eitaaFatalError || !tgReady || tgFatalError) {
                updateLoadingOverlay();
                if (BuildConfig.DEBUG) {
                    setDebugPanelOpen(true);
                }
            }
        }
    };

    private static Map<String, String> buildMimeMap() {
        Map<String, String> m = new HashMap<>();
        m.put("html", "text/html");
        m.put("htm", "text/html");
        m.put("js", "application/javascript");
        m.put("mjs", "application/javascript");
        m.put("cjs", "application/javascript");
        m.put("css", "text/css");
        m.put("wasm", "application/wasm");
        m.put("json", "application/json");
        m.put("webmanifest", "application/manifest+json");
        m.put("svg", "image/svg+xml");
        m.put("png", "image/png");
        m.put("jpg", "image/jpeg");
        m.put("jpeg", "image/jpeg");
        m.put("webp", "image/webp");
        m.put("avif", "image/avif");
        m.put("gif", "image/gif");
        m.put("ico", "image/x-icon");
        m.put("woff", "font/woff");
        m.put("woff2", "font/woff2");
        m.put("ttf", "font/ttf");
        m.put("otf", "font/otf");
        m.put("mp3", "audio/mpeg");
        m.put("ogg", "audio/ogg");
        m.put("mp4", "video/mp4");
        m.put("webm", "video/webm");
        m.put("txt", "text/plain");
        m.put("xml", "application/xml");
        m.put("tgs", "application/gzip");
        return Collections.unmodifiableMap(m);
    }

    private static String guessMimeType(String path) {
        if (path == null) return null;
        String clean = path;
        int q = clean.indexOf('?');
        if (q >= 0) clean = clean.substring(0, q);
        int h = clean.indexOf('#');
        if (h >= 0) clean = clean.substring(0, h);
        int dot = clean.lastIndexOf('.');
        if (dot < 0 || dot == clean.length() - 1) return null;
        String ext = clean.substring(dot + 1).toLowerCase(Locale.US);
        return EXPLICIT_MIME_TYPES.get(ext);
    }

    private static final String ERROR_CAPTURE_SCRIPT =
        "(function(){"
        + "if(window.__ES_ERR_HOOK__)return;window.__ES_ERR_HOOK__=true;"
        + "function report(kind,msg){try{"
        + "var text=String(msg||'').slice(0,800);"
        + "if(window.esDiag&&typeof window.esDiag.postMessage==='function'){"
        + "window.esDiag.postMessage(JSON.stringify({type:'diag',kind:kind,msg:text}));"
        + "}else if(window.console&&console.error){console.error('[ES:'+kind+'] '+text);}"
        + "}catch(_){}}"
        + "window.addEventListener('error',function(e){"
        + "var src=(e&&e.filename)?(' @ '+String(e.filename).split('?')[0]+':'+(e.lineno||0)):'';"
        + "report('js_error',((e&&e.message)||'error')+src);"
        + "});"
        + "window.addEventListener('unhandledrejection',function(e){"
        + "var r=e&&e.reason;var txt=(r&&(r.message||r.name))?String(r.message||r.name):String(r);"
        + "report('unhandled_rejection',txt);"
        + "});"
        + "})();";

    private static final String TG_READY_PROBE_SCRIPT =
        "(function(){"
        + "if(window.__ES_TG_PROBE__)return;window.__ES_TG_PROBE__=true;"
        + "function send(obj){try{"
        + "if(window.esDiag&&typeof window.esDiag.postMessage==='function'){"
        + "window.esDiag.postMessage(JSON.stringify(obj));"
        + "}}catch(_){}}"
        + "var sent=false;var ticks=0;"
        + "function check(){"
        + "if(sent)return;ticks++;"
        + "var root=document.getElementById('root')||document.body;"
        + "var text=(root&&root.innerText)?root.innerText.trim():'';"
        + "var hasApp=Boolean(document.querySelector('#Main,#MiddleColumn,#LeftColumn,#auth-phone-number-form,#auth-qr-form,.Transition,.Auth'));"
        + "var compat=window.isCompatTestPassed;"
        + "if(compat===false||(compat!==true&&text.toLowerCase().indexOf('unsupported browser')>=0)){"
        + "sent=true;send({type:'diag',kind:'compat_fail',msg:'compat='+compat+'; '+text.slice(0,220)});return;"
        + "}"
        + "if(hasApp||text.length>20){"
        + "sent=true;send({type:'diag',kind:'tg_ready',msg:'compat='+compat+' hasApp='+hasApp+' textLen='+text.length});return;"
        + "}"
        + "if(ticks===12){send({type:'diag',kind:'tg_waiting',msg:'compat='+compat+' rootChildren='+(root?root.children.length:0)+' title='+document.title});}"
        + "if(ticks<30){setTimeout(check,400);}"
        + "}"
        + "if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',check,{once:true});}"
        + "else{check();}"
        + "})();";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        logEvent("INFO", "INIT", "شروع MainActivity (debug=" + BuildConfig.DEBUG + ")");

        try {
            store = new SecureStore(this);
            storeData = store.read();
            logEvent("INFO", "STORE", "SecureStore با موفقیت بارگذاری شد.");
        } catch (Exception e) {
            showFatalStartupScreen("خطا در راه‌اندازی حافظه امن (SecureStore)", e.getClass().getSimpleName() + ": " + safeMsg(e));
            return;
        }

        boolean hasMsgListener = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        boolean hasWorldInject = WebViewFeature.isFeatureSupported(WebViewFeature.JS_INJECTION_IN_FRAME_AND_WORLD);
        logEvent("INFO", "CAPS", "WEB_MESSAGE_LISTENER=" + hasMsgListener + " JS_INJECTION_IN_FRAME_AND_WORLD=" + hasWorldInject);
        if (!hasMsgListener || !hasWorldInject) {
            showFatalStartupScreen(
                "نسخه WebView گوشی قدیمی است",
                "قابلیت‌های موردنیاز پشتیبانی نمی‌شوند:\nWEB_MESSAGE_LISTENER=" + hasMsgListener
                    + "\nJS_INJECTION_IN_FRAME_AND_WORLD=" + hasWorldInject
                    + "\nلطفاً Android System WebView را از فروشگاه به‌روزرسانی کنید."
            );
            return;
        }

        final WebViewAssetLoader.AssetsPathHandler baseHandler = new WebViewAssetLoader.AssetsPathHandler(this);
        assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", path -> {
                WebResourceResponse resp = baseHandler.handle(path);
                String mime = guessMimeType(path);
                if (resp != null && mime != null) {
                    resp.setMimeType(mime);
                }
                if (resp == null) {
                    logEvent("ERROR", "ASSET_404", "فایل یافت نشد: /assets/" + path);
                }
                return resp;
            })
            .build();

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        root = new FrameLayout(this);
        root.setBackgroundColor(BG_SLATE);
        root.setFitsSystemWindows(true);

        try {
            eitaaView = createEitaaBackgroundWebView();
            tgView = createTelegramUiWebView();
        } catch (Exception e) {
            showFatalStartupScreen("خطا در ساخت WebView", e.getClass().getSimpleName() + ": " + safeMsg(e));
            return;
        }

        overlayBar = createOverlayBackBar();
        loadingOverlay = createLoadingOverlay();

        // لایه زیرین: ایتا همیشه با ابعاد کامل زنده می‌ماند (فقط INVISIBLE تا JS/DOM Observer متوقف نشود)
        root.addView(eitaaView, new FrameLayout.LayoutParams(-1, -1));
        root.addView(tgView, new FrameLayout.LayoutParams(-1, -1));
        root.addView(overlayBar, new FrameLayout.LayoutParams(-1, dp(52), Gravity.TOP));
        root.addView(loadingOverlay, new FrameLayout.LayoutParams(-1, -1));

        if (BuildConfig.DEBUG) {
            createDebugHudViews();
            root.addView(debugPanel, new FrameLayout.LayoutParams(-1, -1));
            FrameLayout.LayoutParams fabLp = new FrameLayout.LayoutParams(-2, dp(36), Gravity.TOP | Gravity.START);
            fabLp.setMargins(dp(10), dp(10), dp(10), dp(10));
            root.addView(debugFab, fabLp);
        }

        setContentView(root);
        applyVisibilityState();
        updateLoadingOverlay();

        startLoadBoth();
    }

    private void startLoadBoth() {
        watchdogFired = false;
        tgPageStarted = false;
        tgPageFinished = false;
        tgReady = false;
        tgFatalError = false;
        tgLastError = null;
        eitaaPageStarted = false;
        eitaaPageFinished = false;
        eitaaBridgeReady = false;
        eitaaFatalError = false;
        eitaaLastError = null;

        mainHandler.removeCallbacks(bootWatchdog);
        mainHandler.postDelayed(bootWatchdog, BOOT_WATCHDOG_MS);

        logEvent("INFO", "LOAD", "loadUrl eitaaView -> " + EITAA_ORIGIN + "/");
        eitaaView.loadUrl(EITAA_ORIGIN + "/");
        logEvent("INFO", "LOAD", "loadUrl tgView -> " + TG_ENTRY_URL);
        tgView.loadUrl(TG_ENTRY_URL);
        updateLoadingOverlay();
    }

    private void showFatalStartupScreen(String title, String details) {
        logEvent("FATAL", "STARTUP", title + " | " + details);
        LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setGravity(Gravity.CENTER);
        screen.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        screen.setBackgroundColor(BG_SLATE);
        screen.setPadding(dp(24), dp(24), dp(24), dp(24));

        TextView heading = new TextView(this);
        heading.setText(title);
        heading.setTextColor(Color.WHITE);
        heading.setTextSize(18);
        heading.setTypeface(null, Typeface.BOLD);
        heading.setGravity(Gravity.CENTER);
        screen.addView(heading);

        TextView body = new TextView(this);
        body.setText(details);
        body.setTextColor(Color.parseColor("#d0dce8"));
        body.setTextSize(13);
        body.setPadding(0, dp(12), 0, dp(20));
        screen.addView(body);

        Button closeBtn = makeActionButton("بستن برنامه", DANGER_RED, v -> finish());
        screen.addView(closeBtn, new LinearLayout.LayoutParams(-2, dp(44)));
        setContentView(screen);
    }

    private LinearLayout createOverlayBackBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        bar.setBackgroundColor(BG_CARD);
        bar.setPadding(dp(12), dp(6), dp(12), dp(6));

        overlayLabel = new TextView(this);
        overlayLabel.setText(R.string.overlay_login);
        overlayLabel.setTextColor(Color.WHITE);
        overlayLabel.setTextSize(14);
        bar.addView(overlayLabel, new LinearLayout.LayoutParams(0, -2, 1f));

        Button backBtn = makeActionButton(getString(R.string.back_to_telegram), ACCENT_BLUE, v -> {
            manualOverlayOpen = false;
            manualShowTelegram = true;
            applyVisibilityState();
        });
        bar.addView(backBtn, new LinearLayout.LayoutParams(-2, dp(38)));
        return bar;
    }

    private LinearLayout createLoadingOverlay() {
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setGravity(Gravity.CENTER);
        wrap.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        wrap.setBackgroundColor(BG_SLATE);
        wrap.setPadding(dp(24), dp(24), dp(24), dp(24));

        loadingProgress = new ProgressBar(this);
        wrap.addView(loadingProgress, new LinearLayout.LayoutParams(dp(44), dp(44)));

        loadingTitle = new TextView(this);
        loadingTitle.setText(R.string.loading_title);
        loadingTitle.setTextColor(Color.WHITE);
        loadingTitle.setTextSize(17);
        loadingTitle.setTypeface(null, Typeface.BOLD);
        loadingTitle.setGravity(Gravity.CENTER);
        loadingTitle.setPadding(0, dp(16), 0, dp(8));
        wrap.addView(loadingTitle);

        loadingStatus = new TextView(this);
        loadingStatus.setText(R.string.loading_sub_default);
        loadingStatus.setTextColor(Color.parseColor("#b9c8d8"));
        loadingStatus.setTextSize(13);
        loadingStatus.setGravity(Gravity.CENTER);
        loadingStatus.setPadding(0, 0, 0, dp(18));
        wrap.addView(loadingStatus);

        loadingActions = new LinearLayout(this);
        loadingActions.setOrientation(LinearLayout.VERTICAL);
        loadingActions.setGravity(Gravity.CENTER_HORIZONTAL);
        loadingActions.setVisibility(View.GONE);

        LinearLayout row1 = new LinearLayout(this);
        row1.setOrientation(LinearLayout.HORIZONTAL);
        row1.setGravity(Gravity.CENTER);
        row1.addView(makeActionButton(getString(R.string.show_eitaa), ACCENT_BLUE, v -> {
            manualShowTelegram = false;
            manualOverlayOpen = true;
            loadingOverlay.setVisibility(View.GONE);
            applyVisibilityState();
        }), rowBtnLp());
        row1.addView(makeActionButton(getString(R.string.show_telegram), ACCENT_BLUE, v -> {
            manualShowTelegram = true;
            manualOverlayOpen = false;
            loadingOverlay.setVisibility(View.GONE);
            applyVisibilityState();
        }), rowBtnLp());
        loadingActions.addView(row1);

        LinearLayout row2 = new LinearLayout(this);
        row2.setOrientation(LinearLayout.HORIZONTAL);
        row2.setGravity(Gravity.CENTER);
        row2.addView(makeActionButton(getString(R.string.reload_all), Color.parseColor("#355c47"), v -> startLoadBoth()), rowBtnLp());
        if (BuildConfig.DEBUG) {
            row2.addView(makeActionButton(getString(R.string.debug_log_btn), DANGER_RED, v -> setDebugPanelOpen(true)), rowBtnLp());
        }
        loadingActions.addView(row2);

        wrap.addView(loadingActions, new LinearLayout.LayoutParams(-1, -2));
        return wrap;
    }

    private LinearLayout.LayoutParams rowBtnLp() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, dp(42));
        lp.setMargins(dp(6), dp(6), dp(6), dp(6));
        return lp;
    }

    private void createDebugHudViews() {
        debugFab = new Button(this);
        debugFab.setText(R.string.debug_log_btn);
        debugFab.setAllCaps(false);
        debugFab.setTextColor(Color.WHITE);
        debugFab.setTextSize(12);
        debugFab.setPadding(dp(12), dp(2), dp(12), dp(2));
        GradientDrawable fabBg = new GradientDrawable();
        fabBg.setColor(Color.parseColor("#CC1f2c3a"));
        fabBg.setStroke(dp(1), Color.parseColor("#5f82a3"));
        fabBg.setCornerRadius(dp(18));
        debugFab.setBackground(fabBg);
        debugFab.setOnClickListener(v -> setDebugPanelOpen(!debugPanelOpen));

        debugPanel = new LinearLayout(this);
        debugPanel.setOrientation(LinearLayout.VERTICAL);
        debugPanel.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        debugPanel.setBackgroundColor(Color.parseColor("#EE0f1821"));
        debugPanel.setPadding(dp(12), dp(12), dp(12), dp(12));
        debugPanel.setVisibility(View.GONE);

        TextView header = new TextView(this);
        header.setText("گزارش عیب‌یابی Eitaa Shell (Debug)");
        header.setTextColor(Color.WHITE);
        header.setTextSize(15);
        header.setTypeface(null, Typeface.BOLD);
        debugPanel.addView(header);

        debugSummaryText = new TextView(this);
        debugSummaryText.setTextColor(Color.parseColor("#a7d1ff"));
        debugSummaryText.setTextSize(12);
        debugSummaryText.setPadding(0, dp(6), 0, dp(8));
        debugPanel.addView(debugSummaryText);

        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        btnRow.setGravity(Gravity.CENTER);
        btnRow.addView(makeCompactButton(getString(R.string.copy_logs), ACCENT_BLUE, v -> copyLogsToClipboard()), rowBtnLp());
        btnRow.addView(makeCompactButton(getString(R.string.reload_all), Color.parseColor("#355c47"), v -> {
            setDebugPanelOpen(false);
            startLoadBoth();
        }), rowBtnLp());
        btnRow.addView(makeCompactButton(getString(R.string.close_panel), Color.parseColor("#4a5568"), v -> setDebugPanelOpen(false)), rowBtnLp());
        debugPanel.addView(btnRow);

        LinearLayout switchRow = new LinearLayout(this);
        switchRow.setOrientation(LinearLayout.HORIZONTAL);
        switchRow.setGravity(Gravity.CENTER);
        switchRow.addView(makeCompactButton(getString(R.string.show_eitaa), Color.parseColor("#3b4d63"), v -> {
            manualShowTelegram = false;
            manualOverlayOpen = true;
            loadingOverlay.setVisibility(View.GONE);
            setDebugPanelOpen(false);
            applyVisibilityState();
        }), rowBtnLp());
        switchRow.addView(makeCompactButton(getString(R.string.show_telegram), Color.parseColor("#3b4d63"), v -> {
            manualShowTelegram = true;
            manualOverlayOpen = false;
            loadingOverlay.setVisibility(View.GONE);
            setDebugPanelOpen(false);
            applyVisibilityState();
        }), rowBtnLp());
        debugPanel.addView(switchRow);

        debugLogScroll = new ScrollView(this);
        debugLogScroll.setBackgroundColor(Color.parseColor("#FF0a1118"));
        debugLogScroll.setPadding(dp(8), dp(8), dp(8), dp(8));
        debugLogText = new TextView(this);
        debugLogText.setTextColor(Color.parseColor("#d8e6f3"));
        debugLogText.setTextSize(11);
        debugLogText.setTypeface(Typeface.MONOSPACE);
        debugLogText.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        debugLogText.setTextIsSelectable(true);
        debugLogScroll.addView(debugLogText, new ScrollView.LayoutParams(-1, -2));
        debugPanel.addView(debugLogScroll, new LinearLayout.LayoutParams(-1, 0, 1f));
    }

    private Button makeActionButton(String label, int color, View.OnClickListener listener) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(13);
        b.setPadding(dp(14), dp(6), dp(14), dp(6));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(8));
        b.setBackground(bg);
        b.setOnClickListener(listener);
        return b;
    }

    private Button makeCompactButton(String label, int color, View.OnClickListener listener) {
        Button b = makeActionButton(label, color, listener);
        b.setTextSize(12);
        b.setPadding(dp(10), dp(4), dp(10), dp(4));
        return b;
    }

    private void setDebugPanelOpen(boolean open) {
        if (!BuildConfig.DEBUG || debugPanel == null) return;
        debugPanelOpen = open;
        debugPanel.setVisibility(open ? View.VISIBLE : View.GONE);
        if (open) {
            debugPanel.bringToFront();
            refreshDebugViews();
        }
        if (debugFab != null) debugFab.bringToFront();
    }

    private void copyLogsToClipboard() {
        String dump = buildFullDiagnosticText();
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("Eitaa Shell Logs", dump));
                Toast.makeText(this, "لاگ در حافظه کلیپ‌بورد کپی شد", Toast.LENGTH_SHORT).show();
            }
        } catch (Exception e) {
            Toast.makeText(this, "خطا در کپی لاگ", Toast.LENGTH_SHORT).show();
        }
    }

    private String buildSummaryLine() {
        return "auth=" + eitaaAuthenticated
            + " | bridge=" + eitaaBridgeReady
            + " | eitaaLoaded=" + eitaaPageFinished
            + " | tgLoaded=" + tgPageFinished
            + " | tgReady=" + tgReady
            + " | consoleErr=" + consoleErrorCount
            + " | overlay=" + manualOverlayOpen
            + " | showTg=" + manualShowTelegram
            + (eitaaLastError != null ? "\neitaaErr: " + eitaaLastError : "")
            + (tgLastError != null ? "\ntgErr: " + tgLastError : "");
    }

    private String buildFullDiagnosticText() {
        StringBuilder sb = new StringBuilder();
        sb.append("=== Eitaa Shell Debug Report ===\n");
        sb.append(buildSummaryLine()).append("\n");
        sb.append("eitaaUrl: ").append(sanitizeUrlForLog(eitaaUrl)).append("\n");
        sb.append("tgUrl: ").append(sanitizeUrlForLog(tgUrl)).append("\n");
        sb.append("--- Logs ---\n");
        synchronized (debugLogs) {
            for (String line : debugLogs) {
                sb.append(line).append("\n");
            }
        }
        return sb.toString();
    }

    private void logEvent(String level, String tag, String message) {
        String ts = timeFmt.format(new Date());
        String clean = (message == null ? "" : message).replace('\n', ' ').trim();
        if (clean.length() > 500) clean = clean.substring(0, 500) + "...";
        String line = ts + " [" + level + "][" + tag + "] " + clean;
        synchronized (debugLogs) {
            if (debugLogs.size() >= MAX_LOG_LINES) debugLogs.pollFirst();
            debugLogs.addLast(line);
        }
        if (BuildConfig.DEBUG) {
            mainHandler.post(this::refreshDebugViews);
        }
    }

    private void refreshDebugViews() {
        if (!BuildConfig.DEBUG || debugFab == null) return;
        debugFab.setText(consoleErrorCount > 0 || tgFatalError || eitaaFatalError
            ? getString(R.string.debug_log_btn) + " (" + consoleErrorCount + "!)"
            : getString(R.string.debug_log_btn));
        if (!debugPanelOpen || debugLogText == null) return;
        debugSummaryText.setText(buildSummaryLine());
        StringBuilder sb = new StringBuilder();
        synchronized (debugLogs) {
            for (String line : debugLogs) {
                sb.append(line).append("\n");
            }
        }
        debugLogText.setText(sb.toString());
        if (debugLogScroll != null) {
            debugLogScroll.post(() -> debugLogScroll.fullScroll(View.FOCUS_DOWN));
        }
    }

    private void updateLoadingOverlay() {
        if (loadingOverlay == null) return;
        boolean showingEitaa = !eitaaAuthenticated || manualOverlayOpen;
        boolean wantTgVisible = manualShowTelegram || (eitaaAuthenticated && !manualOverlayOpen);

        boolean activeFailed = (wantTgVisible && tgFatalError) || (!wantTgVisible && eitaaFatalError);
        boolean activeReady = (wantTgVisible && tgReady) || (!wantTgVisible && showingEitaa && eitaaPageFinished && !eitaaFatalError);

        if (activeReady && !activeFailed) {
            loadingOverlay.setVisibility(View.GONE);
            return;
        }

        loadingOverlay.setVisibility(View.VISIBLE);
        loadingOverlay.bringToFront();

        String status =
            "تلگرام: " + (tgFatalError ? "خطا (" + shortText(tgLastError) + ")"
                : tgReady ? "آماده"
                : tgPageFinished ? "بارگذاری شده (در حال راه‌اندازی رابط...)"
                : tgPageStarted ? "در حال بارگذاری فایل‌ها..."
                : "در انتظار...")
            + "\nایتا: " + (eitaaFatalError ? "خطا (" + shortText(eitaaLastError) + ")"
                : eitaaPageFinished ? (eitaaAuthenticated ? "متصل (وارد شده)" : "آماده لاگین")
                : eitaaPageStarted ? "در حال اتصال به web.eitaa.com..."
                : "در انتظار...");
        loadingStatus.setText(status);

        boolean showControls = activeFailed || watchdogFired;
        loadingProgress.setVisibility(activeFailed ? View.GONE : View.VISIBLE);
        loadingActions.setVisibility(showControls ? View.VISIBLE : View.GONE);
        if (activeFailed) {
            loadingTitle.setText("بارگذاری با خطا مواجه شد");
        } else if (watchdogFired) {
            loadingTitle.setText("بارگذاری طولانی‌تر از حد معمول شد");
        } else {
            loadingTitle.setText(R.string.loading_title);
        }

        if (BuildConfig.DEBUG && debugFab != null) {
            debugFab.bringToFront();
            if (debugPanelOpen && debugPanel != null) debugPanel.bringToFront();
        }
    }

    private void applyVisibilityState() {
        boolean showEitaa = !manualShowTelegram && (!eitaaAuthenticated || manualOverlayOpen);
        if (showEitaa) {
            eitaaView.setVisibility(View.VISIBLE);
            eitaaView.bringToFront();
            tgView.setVisibility(View.INVISIBLE);
            overlayBar.setVisibility(manualOverlayOpen ? View.VISIBLE : View.GONE);
            if (manualOverlayOpen) overlayBar.bringToFront();
        } else {
            eitaaView.setVisibility(View.INVISIBLE);
            tgView.setVisibility(View.VISIBLE);
            tgView.bringToFront();
            overlayBar.setVisibility(View.GONE);
        }
        if (loadingOverlay != null && loadingOverlay.getVisibility() == View.VISIBLE) {
            loadingOverlay.bringToFront();
        }
        if (BuildConfig.DEBUG) {
            if (debugPanelOpen && debugPanel != null) debugPanel.bringToFront();
            if (debugFab != null) debugFab.bringToFront();
        }
    }

    @android.annotation.SuppressLint("SetJavaScriptEnabled")
    private void applyBaseSecuritySettings(WebView view) {
        view.setBackgroundColor(BG_SLATE);
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
    }

    private WebChromeClient makeDiagnosticChromeClient(String label) {
        return new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm == null) return false;
                ConsoleMessage.MessageLevel lvl = cm.messageLevel();
                String levelStr = lvl == null ? "LOG" : lvl.name();
                if (lvl == ConsoleMessage.MessageLevel.ERROR) {
                    consoleErrorCount++;
                }
                String src = cm.sourceId() == null ? "" : sanitizeUrlForLog(cm.sourceId()) + ":" + cm.lineNumber();
                logEvent(levelStr, label + ":CONSOLE", cm.message() + (src.isEmpty() ? "" : " @ " + src));
                return false;
            }
        };
    }

    private WebView createEitaaBackgroundWebView() {
        WebView view = new WebView(this);
        applyBaseSecuritySettings(view);
        view.setWebChromeClient(makeDiagnosticChromeClient("EITAA"));
        view.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                eitaaUrl = url == null ? "" : url;
                eitaaPageStarted = true;
                eitaaPageFinished = false;
                eitaaFatalError = false;
                eitaaLastError = null;
                logEvent("INFO", "EITAA", "onPageStarted " + sanitizeUrlForLog(url));
                runOnUiThread(MainActivity.this::updateLoadingOverlay);
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                eitaaUrl = url == null ? "" : url;
                eitaaPageFinished = true;
                logEvent("INFO", "EITAA", "onPageFinished " + sanitizeUrlForLog(url));
                runOnUiThread(MainActivity.this::updateLoadingOverlay);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                String code = err != null ? (err.getErrorCode() + " " + err.getDescription()) : "unknown";
                String u = req != null ? sanitizeUrlForLog(req.getUrl().toString()) : "";
                boolean main = req != null && req.isForMainFrame();
                logEvent(main ? "ERROR" : "WARN", "EITAA:NET", (main ? "MAIN " : "SUB ") + code + " -> " + u);
                if (main) {
                    eitaaFatalError = true;
                    eitaaLastError = code;
                    runOnUiThread(() -> {
                        updateLoadingOverlay();
                        if (BuildConfig.DEBUG) setDebugPanelOpen(true);
                    });
                }
            }

            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse resp) {
                int status = resp != null ? resp.getStatusCode() : 0;
                String u = req != null ? sanitizeUrlForLog(req.getUrl().toString()) : "";
                boolean main = req != null && req.isForMainFrame();
                logEvent(main ? "ERROR" : "WARN", "EITAA:HTTP", (main ? "MAIN " : "SUB ") + status + " -> " + u);
                if (main && status >= 400) {
                    eitaaFatalError = true;
                    eitaaLastError = "HTTP " + status;
                    runOnUiThread(MainActivity.this::updateLoadingOverlay);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = detail != null && detail.didCrash();
                eitaaFatalError = true;
                eitaaLastError = crashed ? "Render crashed" : "Render killed";
                logEvent("FATAL", "EITAA:PROC", "onRenderProcessGone didCrash=" + crashed);
                runOnUiThread(() -> {
                    updateLoadingOverlay();
                    if (BuildConfig.DEBUG) setDebugPanelOpen(true);
                });
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                if (!req.isForMainFrame()) return false;
                Uri uri = req.getUrl();
                if (isAllowedEitaaUrl(uri)) return false;
                if ("https".equals(uri.getScheme())) openExternal(uri);
                return true;
            }

            @Override
            public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
                logEvent("ERROR", "EITAA:SSL", "SSL error code=" + (e != null ? e.getPrimaryError() : -1));
                eitaaFatalError = true;
                eitaaLastError = "خطای SSL";
                h.cancel();
                runOnUiThread(MainActivity.this::updateLoadingOverlay);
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

        // ۴) کانال گزارش خطاهای JS در دنیای ایزوله
        WebViewCompat.addWebMessageListener(view, "esDiag", EITAA_ORIGINS, world,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !EITAA_ORIGIN.equals(origin.toString())) return;
                handleDiagMessage("EITAA", msg);
            }
        );

        try {
            WebViewCompat.addJavaScriptOnEvent(view, ERROR_CAPTURE_SCRIPT,
                WebViewCompat.INJECTION_EVENT_DOCUMENT_START, EITAA_ORIGINS, world);
            WebViewCompat.addJavaScriptOnEvent(view, readAsset("page.js"),
                WebViewCompat.INJECTION_EVENT_DOCUMENT_START, EITAA_ORIGINS,
                WebViewCompat.getExecutionWorld(view, JavaScriptExecutionWorld.PAGE_WORLD_NAME));
            WebViewCompat.addJavaScriptOnEvent(view, readAsset("content.js"),
                WebViewCompat.INJECTION_EVENT_DOCUMENT_END, EITAA_ORIGINS, world);
            WebViewCompat.addJavaScriptOnEvent(view, readAsset("eitaa_bridge.js"),
                WebViewCompat.INJECTION_EVENT_DOCUMENT_END, EITAA_ORIGINS, world);
        } catch (IOException e) {
            throw new IllegalStateException("Bundled Eitaa/CipherGap assets unavailable", e);
        } catch (Exception e) {
            logEvent("ERROR", "EITAA:INJECT", e.getClass().getSimpleName() + ": " + safeMsg(e));
            throw e;
        }
        return view;
    }

    private WebView createTelegramUiWebView() {
        WebView view = new WebView(this);
        applyBaseSecuritySettings(view);
        view.setWebChromeClient(makeDiagnosticChromeClient("TG"));
        view.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                return assetLoader.shouldInterceptRequest(req.getUrl());
            }

            @Override
            public void onPageStarted(WebView v, String url, Bitmap favicon) {
                tgUrl = url == null ? "" : url;
                tgPageStarted = true;
                tgPageFinished = false;
                tgReady = false;
                tgFatalError = false;
                tgLastError = null;
                logEvent("INFO", "TG", "onPageStarted " + sanitizeUrlForLog(url));
                runOnUiThread(MainActivity.this::updateLoadingOverlay);
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                tgUrl = url == null ? "" : url;
                tgPageFinished = true;
                logEvent("INFO", "TG", "onPageFinished " + sanitizeUrlForLog(url));
                runOnUiThread(MainActivity.this::updateLoadingOverlay);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                String code = err != null ? (err.getErrorCode() + " " + err.getDescription()) : "unknown";
                String u = req != null ? sanitizeUrlForLog(req.getUrl().toString()) : "";
                boolean main = req != null && req.isForMainFrame();
                logEvent(main ? "ERROR" : "WARN", "TG:NET", (main ? "MAIN " : "SUB ") + code + " -> " + u);
                if (main) {
                    tgFatalError = true;
                    tgLastError = code;
                    runOnUiThread(() -> {
                        updateLoadingOverlay();
                        if (BuildConfig.DEBUG) setDebugPanelOpen(true);
                    });
                }
            }

            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest req, WebResourceResponse resp) {
                int status = resp != null ? resp.getStatusCode() : 0;
                String u = req != null ? sanitizeUrlForLog(req.getUrl().toString()) : "";
                boolean main = req != null && req.isForMainFrame();
                logEvent(main ? "ERROR" : "WARN", "TG:HTTP", (main ? "MAIN " : "SUB ") + status + " -> " + u);
                if (main && status >= 400) {
                    tgFatalError = true;
                    tgLastError = "HTTP " + status;
                    runOnUiThread(MainActivity.this::updateLoadingOverlay);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                boolean crashed = detail != null && detail.didCrash();
                tgFatalError = true;
                tgLastError = crashed ? "Render crashed" : "Render killed";
                logEvent("FATAL", "TG:PROC", "onRenderProcessGone didCrash=" + crashed);
                runOnUiThread(() -> {
                    updateLoadingOverlay();
                    if (BuildConfig.DEBUG) setDebugPanelOpen(true);
                });
                return true;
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
            public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
                logEvent("ERROR", "TG:SSL", "SSL error code=" + (e != null ? e.getPrimaryError() : -1));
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

        WebViewCompat.addWebMessageListener(view, "esDiag", LOCAL_ORIGINS,
            (v, msg, origin, mainFrame, reply) -> {
                if (!mainFrame || !LOCAL_ORIGIN.equals(origin.toString())) return;
                handleDiagMessage("TG", msg);
            }
        );

        JavaScriptExecutionWorld pageWorld = WebViewCompat.getExecutionWorld(view, JavaScriptExecutionWorld.PAGE_WORLD_NAME);
        WebViewCompat.addJavaScriptOnEvent(view, ERROR_CAPTURE_SCRIPT,
            WebViewCompat.INJECTION_EVENT_DOCUMENT_START, LOCAL_ORIGINS, pageWorld);
        WebViewCompat.addJavaScriptOnEvent(view, TG_READY_PROBE_SCRIPT,
            WebViewCompat.INJECTION_EVENT_DOCUMENT_END, LOCAL_ORIGINS, pageWorld);

        return view;
    }

    private void handleDiagMessage(String source, WebMessageCompat msg) {
        String raw = msg.getData();
        if (raw == null || raw.length() > 4096) return;
        try {
            JSONObject obj = new JSONObject(raw);
            String kind = obj.optString("kind");
            String text = obj.optString("msg");
            if ("tg_ready".equals(kind) && "TG".equals(source)) {
                tgReady = true;
                logEvent("INFO", "TG:READY", text);
                runOnUiThread(this::updateLoadingOverlay);
                return;
            }
            if ("compat_fail".equals(kind) && "TG".equals(source)) {
                tgFatalError = true;
                tgLastError = "WebView ناسازگار با compatTest تلگرام";
                logEvent("ERROR", "TG:COMPAT", text);
                runOnUiThread(() -> {
                    updateLoadingOverlay();
                    if (BuildConfig.DEBUG) setDebugPanelOpen(true);
                });
                return;
            }
            if ("js_error".equals(kind) || "unhandled_rejection".equals(kind)) {
                consoleErrorCount++;
                logEvent("ERROR", source + ":" + kind, text);
                return;
            }
            logEvent("INFO", source + ":" + kind, text);
        } catch (Exception ignored) { }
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
                    manualShowTelegram = false;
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
            logEvent("ERROR", "TG:MSG", safeMsg(e));
        }
    }

    private void handleEitaaMessage(WebMessageCompat msg) {
        String raw = msg.getData();
        if (raw == null || raw.length() > MAX_MSG_LEN) return;
        try {
            JSONObject obj = new JSONObject(raw);
            String type = obj.optString("type");
            if ("event".equals(type)) {
                String ev = obj.optString("event");
                if ("bridge_ready".equals(ev)) {
                    eitaaBridgeReady = true;
                    boolean nextAuth = obj.optBoolean("authenticated", false);
                    logEvent("INFO", "EITAA:BRIDGE", "bridge_ready auth=" + nextAuth);
                    runOnUiThread(() -> {
                        eitaaAuthenticated = nextAuth;
                        if (nextAuth) manualShowTelegram = false;
                        applyVisibilityState();
                        updateLoadingOverlay();
                    });
                } else if ("auth_state".equals(ev)) {
                    boolean nextAuth = obj.optBoolean("authenticated", false);
                    logEvent("INFO", "EITAA:AUTH", "auth_state=" + nextAuth);
                    runOnUiThread(() -> {
                        eitaaAuthenticated = nextAuth;
                        if (!nextAuth) {
                            manualOverlayOpen = false;
                            manualShowTelegram = false;
                        }
                        applyVisibilityState();
                        updateLoadingOverlay();
                    });
                } else if ("bridge_error".equals(ev)) {
                    logEvent("ERROR", "EITAA:BRIDGE", obj.optString("message"));
                }
                if (tgProxy != null) tgProxy.postMessage(obj.toString());
                return;
            }
            if ("response".equals(type)) {
                String id = obj.optString("id");
                pendingFromTg.remove(id);
                if (tgProxy != null) tgProxy.postMessage(obj.toString());
            }
        } catch (Exception e) {
            logEvent("ERROR", "EITAA:MSG", safeMsg(e));
        }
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

    private static String sanitizeUrlForLog(String url) {
        if (url == null || url.isEmpty()) return "";
        int q = url.indexOf('?');
        if (q >= 0) url = url.substring(0, q);
        int h = url.indexOf('#');
        if (h >= 0) url = url.substring(0, h);
        return url;
    }

    private static String safeMsg(Throwable t) {
        if (t == null) return "unknown";
        String m = t.getMessage();
        return (m == null || m.isEmpty()) ? t.getClass().getSimpleName() : m;
    }

    private static String shortText(String s) {
        if (s == null || s.isEmpty()) return "نامشخص";
        return s.length() > 48 ? s.substring(0, 48) + "..." : s;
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
        if (BuildConfig.DEBUG && debugPanelOpen) {
            setDebugPanelOpen(false);
            return;
        }
        if (manualOverlayOpen) {
            manualOverlayOpen = false;
            applyVisibilityState();
            return;
        }
        if ((manualShowTelegram || eitaaAuthenticated) && tgView != null && tgView.canGoBack()) {
            tgView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacks(bootWatchdog);
        if (eitaaView != null) eitaaView.destroy();
        if (tgView != null) tgView.destroy();
        super.onDestroy();
    }
}
