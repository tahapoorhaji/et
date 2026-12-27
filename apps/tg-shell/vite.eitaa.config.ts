/**
 * پیکربندی Vite خارجی و Zero-Touch برای بیلد `Ajaxy/telegram-tt` با پل ایتا.
 * هیچ فایلی داخل `vendor/telegram-tt/` ویرایش نمی‌شود؛ این فایل فقط روی سرور
 * GitHub Actions (یا محیط دلخواه شما) اجرا می‌شود.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type Plugin } from "vite";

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

      // فقط وقتی فایل واردشده مربوط به api/gramjs یا connector است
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
  const baseModule = await import(path.join(TG_ROOT, "vite.config.ts"));
  const baseConfigFn = baseModule.default;
  const baseConfig = typeof baseConfigFn === "function" ? await baseConfigFn(env) : baseConfigFn;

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
