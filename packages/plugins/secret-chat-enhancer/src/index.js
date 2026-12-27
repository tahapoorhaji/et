/**
 * Secret Chat Enhancer — thin Telegram-styled layer built directly on top of
 * audited CipherGap core (`CGP|2`, ML-KEM-768 + P-256, `.cgpe`, daily ratchet).
 *
 * Adds:
 *   - Toggleable Android `FLAG_SECURE` window protection whenever a secret chat
 *     or decrypted message is active (mitigates Phase 0 Audit Warning W4).
 *   - Non-destructive trust-state labels in Persian for the Telegram shell header.
 *   - Strict zero-mutation wire compatibility with stock CipherGap users.
 */

export const FLAG_SECURE_PREF_KEY = "secret_chat:flag_secure_enabled";
export {
  STEALTH_MAGIC_START,
  STEALTH_MAGIC_END,
  STEALTH_MODE_PREF_KEY,
  STEALTH_MAX_PAYLOAD_BYTES,
  computeCrc32,
  validateCgpePayload,
  wrapInPngCover,
  wrapInPdfCover,
  unwrapStealthContainer,
} from "./stealth-container.js";

export function describeTrustState(trustState, hasDecryptedMessages = false) {
  switch (trustState) {
    case "verified":
      return { tone: "success", labelFa: "گفتگوی امن تأییدشده (ML-KEM-768 + P-256)" };
    case "changed":
      return { tone: "danger", labelFa: "هشدار: کلید طرف مقابل تغییر کرده است!" };
    case "unverified":
      return { tone: "warning", labelFa: "رمزنگاری فعال — کد تأیید را مقایسه کنید" };
    default:
      return hasDecryptedMessages
        ? { tone: "info", labelFa: "پیام‌های رمزگشایی‌شده در صفحه" }
        : { tone: "neutral", labelFa: "گفتگوی عادی" };
  }
}

export function setNativeFlagSecure(enabled, win = globalThis.window) {
  const value = Boolean(enabled);
  // Safe WebMessageListener bridge exposed by apps/android/MainActivity.java
  const nativeChannel = win?.esNative;
  if (nativeChannel && typeof nativeChannel.postMessage === "function") {
    nativeChannel.postMessage(JSON.stringify({ op: "set_flag_secure", enabled: value }));
    return true;
  }
  return false;
}

export function createSecretChatEnhancerPlugin(options = {}) {
  let flagSecurePref = true;
  let lastApplied = null;

  return {
    id: "secret-chat-enhancer",
    title: "Secret Chat Enhancer (CipherGap Core)",
    titleFa: "ارتقای گفتگوی امن (مبتنی بر هسته CipherGap)",
    description: "Telegram-styled secret chat indicators and Android FLAG_SECURE screenshot protection.",
    defaultEnabled: true,
    async mount(ctx) {
      const saved = await ctx.store.get(FLAG_SECURE_PREF_KEY);
      flagSecurePref = typeof saved === "boolean" ? saved : true;

      const syncFlag = (state) => {
        const shouldProtect = Boolean(flagSecurePref && (state.active || state.hasDecryptedMessages));
        if (shouldProtect !== lastApplied) {
          lastApplied = shouldProtect;
          setNativeFlagSecure(shouldProtect, options.window);
        }
      };

      const unsub = ctx.bridge.onSecretChatStateChange(syncFlag);
      syncFlag(ctx.bridge.getSecretChatState());

      return () => {
        unsub();
        setNativeFlagSecure(false, options.window);
        lastApplied = null;
      };
    },
    async setFlagSecureEnabled(ctx, enabled) {
      flagSecurePref = Boolean(enabled);
      await ctx.store.set(FLAG_SECURE_PREF_KEY, flagSecurePref);
      const st = ctx.bridge.getSecretChatState();
      const shouldProtect = Boolean(flagSecurePref && (st.active || st.hasDecryptedMessages));
      lastApplied = shouldProtect;
      setNativeFlagSecure(shouldProtect, options.window);
    },
  };
}
