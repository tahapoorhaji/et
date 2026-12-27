/**
 * Runtime entry point layered cleanly on top of unmodified vendor/ciphergap/.
 * Works identically inside MV3 Extension (Chrome/Firefox) and Android WebView APK.
 */
import { LocalStore, RateLimitGuard, PluginManager } from "./packages/core-guard/src/index.js";
import { UpstreamBridge } from "./packages/upstream-bridge/src/index.js";
import { applyTheme, setAdCleanMode, mountRateLimitBadge } from "./packages/ui-telegram/src/index.js";
import { createCloudSyncPlugin } from "./packages/plugins/cloud-sync-plugin/src/index.js";
import { createReactionsPlugin } from "./packages/plugins/reactions-plugin/src/index.js";
import { createCommentsPlugin } from "./packages/plugins/comments-plugin/src/index.js";
import { createStoriesPlugin } from "./packages/plugins/stories-plugin/src/index.js";
import { createVoiceAiPlugin } from "./packages/plugins/voice-ai-plugin/src/index.js";
import { createSecretChatEnhancerPlugin } from "./packages/plugins/secret-chat-enhancer/src/index.js";

export async function bootEitaaShell(options = {}) {
  const store = options.store ?? new LocalStore();
  const guard = options.guard ?? new RateLimitGuard({ store });
  const bridge = options.bridge ?? new UpstreamBridge();
  const manager = new PluginManager({ store, guard, bridge });

  const savedTheme = (await store.get("ui:theme")) ?? "dark";
  const savedAdClean = Boolean((await store.get("ui:ad_clean")) ?? true);
  applyTheme(savedTheme);
  setAdCleanMode(savedAdClean);

  const removeBadge = typeof globalThis.document !== "undefined" ? mountRateLimitBadge(guard) : () => {};

  const plugins = [
    createCloudSyncPlugin(options.cloudSync),
    createReactionsPlugin(options.reactions),
    createCommentsPlugin(options.comments),
    createStoriesPlugin(options.stories),
    createVoiceAiPlugin(options.voiceAi),
    createSecretChatEnhancerPlugin(options.secretChat),
  ];
  for (const plugin of plugins) manager.register(plugin);

  bridge.start();
  await manager.mountAll();

  const shellApi = Object.freeze({
    store,
    guard,
    bridge,
    manager,
    setTheme: async (theme) => {
      applyTheme(theme);
      await store.set("ui:theme", theme);
    },
    setAdClean: async (enabled) => {
      setAdCleanMode(enabled);
      await store.set("ui:ad_clean", Boolean(enabled));
    },
    dispose: async () => {
      removeBadge();
      await manager.unmountAll();
      bridge.stop();
    },
  });

  if (typeof globalThis.window !== "undefined") {
    globalThis.window.EitaaShell = shellApi;
  }
  return shellApi;
}

if (typeof globalThis.location !== "undefined" && globalThis.location.hostname === "web.eitaa.com") {
  bootEitaaShell().catch((err) => console.error("[EitaaShell] Boot error:", err));
}
