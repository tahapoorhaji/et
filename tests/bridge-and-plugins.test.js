import test from "node:test";
import assert from "node:assert/strict";
import { LocalStore, RateLimitGuard, PluginManager } from "../packages/core-guard/src/index.js";
import { UpstreamBridge, parseEitaaChatId } from "../packages/upstream-bridge/src/index.js";
import {
  encodeEnvelope,
  decodeEnvelope,
  sanitizePreferences,
  CloudSyncService,
} from "../packages/plugins/cloud-sync-plugin/src/index.js";
import { detectLinkedGroup, CommentsController } from "../packages/plugins/comments-plugin/src/index.js";
import {
  STORY_CACHE_TTL_MS,
  validateStoryMedia,
  buildStoryCaption,
  parseStoryCaption,
  getExpiredStories,
  StoriesService,
} from "../packages/plugins/stories-plugin/src/index.js";
import { DualTranscriptState, LocalOfflineStt, ByokAiEnhancer } from "../packages/plugins/voice-ai-plugin/src/index.js";
import { createSecretChatEnhancerPlugin, describeTrustState } from "../packages/plugins/secret-chat-enhancer/src/index.js";

test("parseEitaaChatId handles numeric IDs, negative channels, and @usernames", () => {
  assert.equal(parseEitaaChatId("https://web.eitaa.com/#123456"), "123456");
  assert.equal(parseEitaaChatId("https://web.eitaa.com/#-100123456?msg=9"), "-100123456");
  assert.equal(parseEitaaChatId("https://web.eitaa.com/#@my_channel/42"), "@my_channel");
  assert.equal(parseEitaaChatId("https://web.eitaa.com/#settings"), null);
});

test("UpstreamBridge emits lifecycle events and reads only valid CGPE blobs from CacheStorage", async () => {
  const listeners = {};
  const fakeRow = {
    dataset: { mid: "77", peerId: "12", timestamp: "1700000000" },
    textContent: "hello",
    querySelector(sel) {
      if (sel === "[data-doc-id]") return { dataset: { docId: "9988" } };
      return null;
    },
  };
  const fakeInput = {
    tagName: "DIV",
    isConnected: true,
    getAttribute: () => null,
    parentElement: { id: "column-center", querySelector: () => ({}) },
  };
  const fakeWin = {
    location: { hash: "#@eitaa_test" },
    addEventListener: (k, fn) => { listeners[k] = fn; },
    removeEventListener: (k) => { delete listeners[k]; },
  };
  const fakeDoc = {
    body: {},
    querySelector: () => null,
    querySelectorAll(sel) {
      if (sel.includes("contenteditable")) return [fakeInput];
      if (sel.includes("data-mid")) return [fakeRow];
      return [];
    },
  };
  const cgpeBytes = new Uint8Array([0x43, 0x47, 0x50, 0x45, 0x02, 0x00, 0x00]);
  const fakeCaches = {
    open: async () => ({
      match: async (url) =>
        url === "/document_9988"
          ? { blob: async () => new Blob([cgpeBytes]) }
          : null,
    }),
  };

  const bridge = new UpstreamBridge({
    window: fakeWin,
    document: fakeDoc,
    caches: fakeCaches,
    getComputedStyle: () => ({ justifyContent: "flex-start", flexDirection: "row" }),
  });

  const events = [];
  bridge.onChatOpen((e) => events.push(["open", e.chatId]));
  bridge.onChatClose((e) => events.push(["close", e.chatId]));
  bridge.onComposerReady((e) => events.push(["composer", e.chatId]));
  bridge.onMessageRendered((m) => events.push(["msg", m.id, m.docId]));

  bridge.start();
  assert.deepEqual(events[0], ["open", "@eitaa_test"]);
  assert.equal(events.some((e) => e[0] === "composer"), true);
  assert.deepEqual(events.find((e) => e[0] === "msg"), ["msg", "77", "9988"]);

  const buf = await bridge.downloadEitaaBlob(fakeRow);
  assert.equal(buf.byteLength, cgpeBytes.byteLength);

  fakeWin.location.hash = "#42";
  listeners.hashchange();
  assert.equal(events.some((e) => e[0] === "close" && e[1] === "@eitaa_test"), true);
  assert.equal(events.some((e) => e[0] === "open" && e[1] === "42"), true);
  bridge.stop();
});

test("CloudSyncService compresses preferences, strips disallowed fields, rejects secrets, and skips unchanged hashes", async () => {
  const clean = sanitizePreferences({ theme: "dark", adClean: true, apiKey: "should-drop" });
  assert.equal("apiKey" in clean, false);
  assert.throws(() => sanitizePreferences({ edgeEndpoint: "cgfs1:100:AAAA" }));

  const env = await encodeEnvelope({ theme: "dark", storyChannels: ["news_ir"] }, 1700000000000);
  assert.equal(env.startsWith("ESSDB1|"), true);
  const decoded = await decodeEnvelope(env);
  assert.deepEqual(decoded.data, { theme: "dark", storyChannels: ["news_ir"] });

  const store = new LocalStore({ forceMemory: true });
  const guard = new RateLimitGuard({ store, sleep: async () => {} });
  let writes = 0;
  let lastWritten = null;
  const sync = new CloudSyncService({
    guard,
    store,
    debounceMs: 30_000,
    writePinnedMessage: async (e) => { writes += 1; lastWritten = e; },
    readPinnedMessage: async () => lastWritten,
  });

  sync.markDirty({ theme: "dark", adClean: true });
  const r1 = await sync.flush();
  assert.equal(r1.skipped, false);
  assert.equal(writes, 1);

  sync.markDirty({ theme: "dark", adClean: true });
  const r2 = await sync.flush();
  assert.equal(r2.skipped, true);
  assert.equal(r2.reason, "unchanged");
  assert.equal(writes, 1);
  sync.dispose();
});

test("CommentsController detects linked groups and caches lazy click-only loads", async () => {
  assert.equal(detectLinkedGroup("اخبار فناوری 💬 @tech_discuss_ir"), "tech_discuss_ir");
  assert.equal(detectLinkedGroup("نظرات: @persian_chat"), "persian_chat");
  assert.equal(detectLinkedGroup("بدون لینک", "-1001", { "-1001": "@manual_grp" }), "manual_grp");

  const store = new LocalStore({ forceMemory: true });
  const guard = new RateLimitGuard({ store, sleep: async () => {} });
  let calls = 0;
  const ctrl = new CommentsController({
    guard,
    store,
    fetchThreadReplies: async () => { calls += 1; return [{ id: "1", author: "Ali", text: "عالی", timestampMs: 1 }]; },
  });
  const first = await ctrl.loadCommentsOnClick("tech_discuss_ir", "55");
  const second = await ctrl.loadCommentsOnClick("tech_discuss_ir", "55");
  assert.equal(calls, 1);
  assert.equal(first.fromCache, false);
  assert.equal(second.fromCache, true);
});

test("StoriesService enforces 2MB media limit, 24h expiry cleanup, and hard 15-min cooldown even on manual refresh", async () => {
  assert.doesNotThrow(() => validateStoryMedia({ size: 500_000, type: "image/webp" }));
  assert.throws(() => validateStoryMedia({ size: 3 * 1024 * 1024, type: "image/webp" }));
  assert.throws(() => validateStoryMedia({ size: 1000, type: "image/svg+xml" }));

  const caption = buildStoryCaption({ id: "s1", createdAt: 1000, caption: "سلام" });
  const parsed = parseStoryCaption(caption);
  assert.equal(parsed.id, "s1");
  assert.equal(getExpiredStories([parsed, { id: "s2", expiresAt: 999999999 }], 90_000_000).length, 1);

  let clock = 1_000_000;
  const store = new LocalStore({ forceMemory: true, now: () => clock });
  const guard = new RateLimitGuard({ store, now: () => clock, sleep: async (ms) => { clock += ms; } });
  let fetches = 0;
  const svc = new StoriesService({
    guard,
    store,
    now: () => clock,
    fetchChannelStories: async () => {
      fetches += 1;
      return [{ id: "1", createdAt: clock, expiresAt: clock + 86_400_000 }];
    },
  });

  const a = await svc.refreshChannels(["@chan_a"], { manual: false });
  assert.equal(a[0].fromCache, false);
  assert.equal(fetches, 1);

  // Manual refresh 5 minutes later MUST STILL hit cache due to hard 15-min floor
  clock += 5 * 60 * 1000;
  const b = await svc.refreshChannels(["@chan_a"], { manual: true });
  assert.equal(b[0].fromCache, true);
  assert.equal(fetches, 1);

  // After 15 minutes + 1ms, refresh proceeds
  clock += STORY_CACHE_TTL_MS;
  const c = await svc.refreshChannels(["@chan_a"], { manual: true });
  assert.equal(c[0].fromCache, false);
  assert.equal(fetches, 2);
});

test("Voice-AI Dual View + Local STT + BYOK Enhancer work cleanly", async () => {
  const dual = new DualTranscriptState({ nativeText: "متن ایتا", localText: "متن آفلاین", activeView: "dual" });
  assert.ok(dual.snapshot().displayed.includes("محلی (آفلاین): متن آفلاین"));
  assert.ok(dual.snapshot().displayed.includes("هوش مصنوعی ایتا: متن ایتا"));

  const stt = new LocalOfflineStt({ backend: "sherpa-onnx", runTranscribe: async () => "سلام دنیا" });
  assert.equal(await stt.transcribe(new ArrayBuffer(8)), "سلام دنیا");

  const ai = new ByokAiEnhancer({
    provider: "ollama",
    fetchImpl: async () => ({ ok: true, json: async () => ({ response: "سلام، دنیا!" }) }),
  });
  assert.equal(await ai.enhance("سلام دنیا", "punctuate"), "سلام، دنیا!");
  assert.throws(() => new ByokAiEnhancer({ provider: "gemini", apiKey: "k", endpoint: "http://insecure.example.com" }));
});

test("secret-chat-enhancer toggles Android FLAG_SECURE via esNative on secret chat state changes", async () => {
  const calls = [];
  const fakeWin = { esNative: { postMessage: (raw) => calls.push(JSON.parse(raw)) } };
  let state = { active: false, enabled: true, trustState: "none", hasDecryptedMessages: false };
  const bridgeListeners = new Set();
  const fakeBridge = {
    getSecretChatState: () => state,
    onSecretChatStateChange: (fn) => { bridgeListeners.add(fn); return () => bridgeListeners.delete(fn); },
  };
  const store = new LocalStore({ forceMemory: true });
  const guard = new RateLimitGuard({ store });
  const manager = new PluginManager({ store, guard, bridge: fakeBridge });
  manager.register(createSecretChatEnhancerPlugin({ window: fakeWin }));
  await manager.mountAll();

  assert.equal(describeTrustState("verified").tone, "success");
  assert.deepEqual(calls.at(-1), { op: "set_flag_secure", enabled: false });

  state = { active: true, enabled: true, trustState: "verified", hasDecryptedMessages: true };
  for (const fn of bridgeListeners) fn(state);
  assert.deepEqual(calls.at(-1), { op: "set_flag_secure", enabled: true });

  await manager.unmountAll();
  assert.deepEqual(calls.at(-1), { op: "set_flag_secure", enabled: false });
});
