import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

test("Android MainActivity keeps security hardening and adds Debug HUD + MIME overrides", () => {
  const java = fs.readFileSync(
    path.join(ROOT, "apps/android/app/src/main/java/com/eitaashell/app/MainActivity.java"),
    "utf8"
  );
  const gradle = fs.readFileSync(path.join(ROOT, "apps/android/app/build.gradle"), "utf8");
  const manifest = fs.readFileSync(path.join(ROOT, "apps/android/app/src/main/AndroidManifest.xml"), "utf8");

  // سخت‌گیری امنیتی (روی کد واقعی، بدون کامنت‌ها)
  const javaCode = java.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const manifestXml = manifest.replace(/<!--[\s\S]*?-->/g, "");
  assert.doesNotMatch(javaCode, /addJavascriptInterface/);
  assert.doesNotMatch(javaCode, /\.proceed\s*\(/);
  assert.doesNotMatch(manifestXml, /REQUEST_INSTALL_PACKAGES/);
  assert.match(java, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(java, /setAllowFileAccess\(false\)/);
  assert.match(java, /setAllowContentAccess\(false\)/);

  // اصلاحات صفحه سیاه و Debug HUD فقط در نسخه Debug
  assert.match(gradle, /buildConfig\s+true/);
  assert.match(java, /setWebContentsDebuggingEnabled\(BuildConfig\.DEBUG\)/);
  assert.match(java, /setDatabaseEnabled\(true\)/);
  assert.match(java, /"wasm",\s*"application\/wasm"/);
  assert.match(java, /"mjs",\s*"application\/javascript"/);
  assert.match(java, /"webmanifest",\s*"application\/manifest\+json"/);
  assert.match(java, /BOOT_WATCHDOG_MS\s*=\s*8_000L/);
  assert.match(java, /onReceivedError/);
  assert.match(java, /onReceivedHttpError/);
  assert.match(java, /onRenderProcessGone/);
  assert.match(java, /onConsoleMessage/);
  assert.match(java, /showFatalStartupScreen/);
});

test("build-android-apk workflow uses non-zero dummy TELEGRAM_API_ID and logs dist/tg-shell summary", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/build-android-apk.yml"), "utf8");
  const idMatch = wf.match(/TELEGRAM_API_ID:\s*'(\d+)'/);
  assert.ok(idMatch, "TELEGRAM_API_ID must be set");
  assert.notEqual(Number(idMatch[1]), 0, "TELEGRAM_API_ID should be non-zero to avoid falsy checks");
  assert.match(wf, /dist\/tg-shell\/index\.html/);
});

test("eitaa_bridge.js emits bridge_ready event and guards startup with try/catch", () => {
  const bridge = fs.readFileSync(
    path.join(ROOT, "apps/android/app/src/main/assets/eitaa_bridge.js"),
    "utf8"
  );
  assert.match(bridge, /event:\s*"bridge_ready"/);
  assert.match(bridge, /event:\s*"bridge_error"/);
  assert.match(bridge, /function startBridge\(\)/);
});
