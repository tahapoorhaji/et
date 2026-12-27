#!/usr/bin/env node
/**
 * آماده‌سازی دارایی‌های اندروید برای تک‌اپلیکیشن واحد دو-WebView:
 *   1. `page.js` و `content.js`: از روی `vendor/ciphergap/CipherGap/` دست‌نخورده + استایل RTL
 *   2. `eitaa_bridge.js`: پل ایزوله داخل WebView مخفی `https://web.eitaa.com`
 *   3. `tg/`: خروجی بیلد‌شده واقعی `Ajaxy/telegram-tt` (از `dist/tg-shell/` در GitHub Actions)
 *      + کپی فونت محلی `Vazirmatn` برای تایپوگرافی فارسی آفلاین.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const VENDOR_CG = path.join(ROOT, "vendor", "ciphergap", "CipherGap");
const BRIDGE_SRC = path.join(ROOT, "apps", "android", "app", "src", "main", "assets", "eitaa_bridge.js");

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

const outputDir = path.resolve(getArg("--output", path.join(ROOT, "dist", "android-assets")));
const tgDistDir = path.resolve(getArg("--tg-dist", path.join(ROOT, "dist", "tg-shell")));

fs.rmSync(outputDir, { recursive: true, force: true });
fs.mkdirSync(outputDir, { recursive: true });

// ۱) کپی هسته دست‌نخورده CipherGap
fs.cpSync(VENDOR_CG, path.join(outputDir, "extension"), { recursive: true });

// ۲) تولید page.js و content.js برای WebView مخفی web.eitaa.com
const manifest = JSON.parse(fs.readFileSync(path.join(VENDOR_CG, "manifest.json"), "utf8"));
const mainFiles = [];
const isolatedFiles = [];
const cssFiles = [];
for (const group of manifest.content_scripts) {
  (group.world === "MAIN" ? mainFiles : isolatedFiles).push(...(group.js ?? []));
  cssFiles.push(...(group.css ?? []));
}

const joinFiles = (files, sep = "\n;\n") =>
  files.map((rel) => fs.readFileSync(path.join(VENDOR_CG, rel), "utf8")).join(sep);

const shellTokens = fs.readFileSync(path.join(ROOT, "packages/ui-telegram/src/tokens.css"), "utf8");
const shellCss = fs.readFileSync(path.join(ROOT, "packages/ui-telegram/src/telegram-shell.css"), "utf8");
const hostShimPath = path.join(ROOT, "vendor/ciphergap/android-shell/android/app/src/main/assets/host.js");
const hostShim = fs.existsSync(hostShimPath) ? fs.readFileSync(hostShimPath, "utf8") : "";
const guard = `window === window.top && location.origin === "https://web.eitaa.com"`;

fs.writeFileSync(path.join(outputDir, "page.js"), `if (${guard}) {\n${joinFiles(mainFiles)}\n}\n`, "utf8");
const combinedCss = `${joinFiles(cssFiles, "\n")}\n${shellTokens}\n${shellCss}`;
fs.writeFileSync(
  path.join(outputDir, "content.js"),
  [
    `if (${guard}) {`,
    `  globalThis.CIPHERGAP_MANIFEST = ${JSON.stringify(manifest)};`,
    `  (function(){ const s = document.createElement("style"); s.id = "es-combined-style"; s.textContent = ${JSON.stringify(combinedCss)}; (document.head || document.documentElement).append(s); })();`,
    `  try {`,
    hostShim,
    `  } catch (err) { console.error("[ES:hostShim]", err && err.message || err); }`,
    `  try {`,
    joinFiles(isolatedFiles),
    `  } catch (err) { console.error("[ES:ciphergap]", err && err.message || err); }`,
    `}`,
  ].join("\n"),
  "utf8"
);

// ۳) کپی پل ارتباطی eitaa_bridge.js
fs.copyFileSync(BRIDGE_SRC, path.join(outputDir, "eitaa_bridge.js"));

// ۴) کپی خروجی بیلد‌شده واقعی telegram-tt داخل assets/tg/ + فونت محلی Vazirmatn
const tgOutDir = path.join(outputDir, "tg");
fs.mkdirSync(tgOutDir, { recursive: true });
if (fs.existsSync(path.join(tgDistDir, "index.html"))) {
  fs.cpSync(tgDistDir, tgOutDir, { recursive: true });
} else {
  // صفحه راهنمای موقت اگر بدون بیلد telegram-tt اجرا شود (فقط در تست محلی)
  fs.writeFileSync(
    path.join(tgOutDir, "index.html"),
    `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><title>Eitaa Shell</title><body style="background:#0e1621;color:#fff;font-family:sans-serif;padding:24px"><h2>پوسته واقعی telegram-tt هنوز بیلد نشده است.</h2><p>لطفاً APK را از طریق GitHub Actions (<code>build-android-apk.yml</code>) بسازید.</p></body></html>`,
    "utf8"
  );
}

const fontsSrc = path.join(VENDOR_CG, "assets", "fonts");
if (fs.existsSync(fontsSrc)) {
  fs.cpSync(fontsSrc, path.join(tgOutDir, "fonts"), { recursive: true });
}

console.log(`Prepared dual-WebView Android assets at ${outputDir} (tgDist=${fs.existsSync(path.join(tgDistDir, "index.html")) ? "REAL" : "PLACEHOLDER"})`);
