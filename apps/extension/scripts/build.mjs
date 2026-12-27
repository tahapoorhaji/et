#!/usr/bin/env node
/**
 * Build Chrome or Firefox MV3 extension package by layering:
 *   1. Unmodified `vendor/ciphergap/CipherGap/` (zero edits to upstream!)
 *   2. Our `packages/ui-telegram/` RTL Telegram CSS & `shell/` modules
 *   3. Target-specific MV3 manifest (Chrome service_worker / Firefox scripts)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const VENDOR_CG = path.join(ROOT, "vendor", "ciphergap", "CipherGap");
const DIST_ROOT = path.join(ROOT, "dist");

function parseTarget(argv) {
  const idx = argv.indexOf("--target");
  const target = idx >= 0 ? argv[idx + 1] : "chrome";
  if (target !== "chrome" && target !== "firefox") {
    throw new Error(`Invalid target "${target}". Use chrome or firefox.`);
  }
  return target;
}

function copyTree(src, dest) {
  fs.cpSync(src, dest, { recursive: true });
}

function buildManifest(target) {
  const base = JSON.parse(fs.readFileSync(path.join(VENDOR_CG, "manifest.json"), "utf8"));
  delete base.browser_specific_settings;
  base.name = "Eitaa Shell (CipherGap Core)";
  base.version = "0.1.0";
  base.description = "Persian-first Telegram-grade RTL shell & plugins over Eitaa Web, powered by unmodified CipherGap v1.9.0 core.";
  base.permissions = base.permissions.filter((p) => p !== "clipboardWrite");
  base.host_permissions = ["https://web.eitaa.com/*"];
  base.background = target === "firefox" ? { scripts: ["background.js"] } : { service_worker: "background.js" };

  if (target === "firefox") {
    base.permissions.push("clipboardWrite");
    base.browser_specific_settings = {
      gecko: {
        id: "{d8b14d20-4169-4e92-a281-8c34c910a801}",
        strict_min_version: "140.0",
        data_collection_permissions: { required: ["none"] },
      },
      gecko_android: { strict_min_version: "142.0" },
    };
  }

  // Keep CipherGap's MAIN world and isolated world scripts intact; restrict match to web.eitaa.com
  // and append our UI CSS cleanly (note: ES module plugins are loaded via shell/ entry).
  base.content_scripts = base.content_scripts.map((entry) => {
    const updated = { ...entry, matches: ["https://web.eitaa.com/*"] };
    if (entry.css) {
      updated.css = [...entry.css, "shell/tokens.css", "shell/telegram-shell.css"];
    }
    if (entry.world !== "MAIN" && Array.isArray(entry.js)) {
      updated.js = [...entry.js, "shell/loader.js"];
    }
    return updated;
  });

  // Expose our ES module shell packages cleanly as web-accessible local resources (zero remote code).
  base.web_accessible_resources = [
    {
      resources: ["shell/*", "shell/packages/*"],
      matches: ["https://web.eitaa.com/*"],
    },
  ];
  return base;
}

function main() {
  const target = parseTarget(process.argv.slice(2));
  const outDir = path.join(DIST_ROOT, `eitaa-shell-${target}`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 1. Copy unmodified CipherGap extension core
  copyTree(VENDOR_CG, outDir);

  // 2. Copy our Telegram UI CSS & runtime modules into shell/
  const shellDir = path.join(outDir, "shell");
  fs.mkdirSync(shellDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, "packages/ui-telegram/src/tokens.css"), path.join(shellDir, "tokens.css"));
  fs.copyFileSync(path.join(ROOT, "packages/ui-telegram/src/telegram-shell.css"), path.join(shellDir, "telegram-shell.css"));
  fs.copyFileSync(path.join(ROOT, "apps/extension/src/shell-entry.js"), path.join(shellDir, "shell-entry.js"));
  fs.copyFileSync(path.join(ROOT, "apps/extension/src/loader.js"), path.join(shellDir, "loader.js"));
  copyTree(path.join(ROOT, "packages"), path.join(shellDir, "packages"));

  // 3. Emit target MV3 manifest
  const manifest = buildManifest(target);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // 4. Create deterministic ZIP archive via Python zipfile
  const zipPath = path.join(DIST_ROOT, `eitaa-shell-${manifest.version}-${target}.zip`);
  execFileSync("python", [
    "-c",
    `
import pathlib, zipfile
src = pathlib.Path(r"${outDir}")
out = pathlib.Path(r"${zipPath}")
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for f in sorted(src.rglob("*")):
        if f.is_file():
            info = zipfile.ZipInfo(f.relative_to(src).as_posix(), (2026, 12, 27, 0, 0, 0))
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, f.read_bytes())
`,
  ], { stdio: "inherit" });

  console.log(`Built ${target} extension: ${zipPath}`);
}

main();
