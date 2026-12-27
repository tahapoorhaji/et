/**
 * پیکربندی Vite خارجی و Zero-Touch برای بیلد `Ajaxy/telegram-tt` با پل ایتا.
 * این فایل توسط GitHub Actions به‌صورت موقت به `vendor/telegram-tt/.vite.eitaa.config.ts`
 * کپی و اجرا می‌شود تا Vite بتواند `./vite.config.ts` و تمام پلاگین‌های آن را به‌صورت ایستا باندل کند،
 * بدون اینکه هیچ فایل اصلی داخل `vendor/telegram-tt/` تغییر کند.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import baseConfigExport from "./vite.config.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.EITAA_SHELL_ROOT
  ? path.resolve(process.env.EITAA_SHELL_ROOT)
  : path.resolve(THIS_DIR, "../..");
const TG_ROOT = path.join(REPO_ROOT, "vendor", "telegram-tt");
const TRANSPORT_ENTRY = path.join(REPO_ROOT, "packages", "eitaa-transport", "src", "index.js");
const GRAMJS_DIR = path.join(TG_ROOT, "src", "api", "gramjs").replace(/\\/g, "/");

/**
 * جایگزینی دقیق فقط entry اجرایی `src/api/gramjs` با `packages/eitaa-transport/`.
 * فایل‌های دیگر مثل `localDb.ts` و `import type`ها دست‌نخورده می‌مانند.
 */
function eitaaTransportAliasPlugin(): Plugin {
  return {
    name: "eitaa-shell:transport-alias",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith("\0")) return null;
      if (source === TRANSPORT_ENTRY) return null;
      // جلوگیری از حلقه روی مسیرهایی که داخل خود packages/ هستند
      if (importer.replace(/\\/g, "/").startsWith(path.join(REPO_ROOT, "packages").replace(/\\/g, "/"))) {
        return null;
      }

      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const id = resolved?.id?.replace(/\\/g, "/");
      if (
        id === GRAMJS_DIR
        || id === `${GRAMJS_DIR}/index.ts`
        || id === `${GRAMJS_DIR}/index.js`
        || id === `${GRAMJS_DIR}/worker/connector.ts`
        || id === `${GRAMJS_DIR}/worker/connector.js`
      ) {
        return TRANSPORT_ENTRY;
      }
      return null;
    },
  };
}

export default defineConfig(async (env) => {
  const baseConfig = typeof baseConfigExport === "function" ? await baseConfigExport(env) : baseConfigExport;

  return mergeConfig(baseConfig, {
    root: TG_ROOT,
    base: "./",
    plugins: [eitaaTransportAliasPlugin()],
    build: {
      outDir: path.join(REPO_ROOT, "dist", "tg-shell"),
      emptyOutDir: true,
    },
    define: {
      __EITAA_SHELL__: JSON.stringify(true),
      __EITAA_SHELL_MODE__: JSON.stringify("android-dual-webview"),
    },
  });
});
