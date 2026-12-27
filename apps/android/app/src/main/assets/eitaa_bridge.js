// پل ایزوله داخل WebView مخفی https://web.eitaa.com (دنیای ایزوله eitaashell)
// فقط از طریق WebViewCompat.addWebMessageListener ("eitaaHost") با MainActivity صحبت می‌کند.
(function () {
  "use strict";
  if (window !== window.top || location.origin !== "https://web.eitaa.com") return;
  if (globalThis.__ES_EITAA_BRIDGE_INSTALLED__) return;
  globalThis.__ES_EITAA_BRIDGE_INSTALLED__ = true;

  const host = globalThis.eitaaHost;
  if (!host || typeof host.postMessage !== "function") return;

  const CHAT_ID_RE = /^#(-?\d+|@[A-Za-z0-9_]+)(?:[/?]|$)/;
  let lastAuthState = null;

  function sendToNative(payload) {
    try {
      host.postMessage(JSON.stringify(payload));
    } catch { /* host ممکن است موقتاً بسته باشد */ }
  }

  function detectAuthState() {
    const hasAppShell = Boolean(
      document.querySelector("#column-left, #column-center, .chatlist-container, div[data-mid][data-peer-id]")
    );
    const hasLoginInput = Boolean(
      document.querySelector('input[type="tel"], input[name="phone"], .auth-form, .login-page')
    );
    if (hasAppShell && !hasLoginInput) return true;
    if (hasLoginInput && !hasAppShell) return false;
    return hasAppShell;
  }

  function emitAuthIfChanged() {
    const authenticated = detectAuthState();
    if (authenticated !== lastAuthState) {
      lastAuthState = authenticated;
      sendToNative({ type: "event", event: "auth_state", authenticated });
    }
  }

  function readVisibleChats(limit = 50) {
    const items = [...document.querySelectorAll("a[href^='#'], [data-peer-id]")]
      .filter((el) => el.closest("#column-left, .chatlist-container") || el.hasAttribute("data-peer-id"))
      .slice(0, limit * 2);

    const seen = new Set();
    const chats = [];
    for (const el of items) {
      const href = el.getAttribute("href") || "";
      const hashId = CHAT_ID_RE.exec(href)?.[1];
      const peerId = el.getAttribute("data-peer-id") || hashId;
      if (!peerId || seen.has(peerId)) continue;
      seen.add(peerId);

      const title = (
        el.querySelector(".peer-title, .dialog-title, strong, [dir='auto']")?.textContent
        || el.textContent
        || peerId
      ).trim().slice(0, 80);
      const preview = (
        el.querySelector(".dialog-subtitle, .last-message, small")?.textContent || ""
      ).trim().slice(0, 140);
      const unreadRaw = el.querySelector(".unread, .badge, [data-unread]")?.textContent?.trim() || "0";
      const unreadCount = Number(unreadRaw.replace(/[^\d]/g, "")) || 0;

      chats.push({
        id: String(peerId),
        title,
        type: String(peerId).startsWith("-") ? "group" : "private",
        unreadCount,
        lastMessagePreview: preview,
        lastMessageDate: Math.floor(Date.now() / 1000),
      });
      if (chats.length >= limit) break;
    }
    return { chats };
  }

  function openChatHash(chatId) {
    if (!chatId) return;
    const normalized = String(chatId).startsWith("#") ? String(chatId) : `#${chatId}`;
    if (location.hash !== normalized) {
      location.hash = normalized;
    }
  }

  function readMessages(limit = 40) {
    const rows = [...document.querySelectorAll("div[data-mid][data-peer-id][data-timestamp]")];
    const slice = rows.slice(-limit);
    const messages = slice.map((row) => {
      const mid = row.dataset.mid;
      const peerId = row.dataset.peerId;
      const ts = Number(row.dataset.timestamp || 0);
      const decryptedEl = row.querySelector(".ciphergap-plaintext");
      const isDecrypted = row.dataset.ciphergapDecrypted === "true";
      const text = (decryptedEl?.textContent ?? row.textContent ?? "").trim();
      let isIncoming = true;
      try {
        const st = getComputedStyle(row);
        isIncoming = st.justifyContent === "flex-start" || (st.flexDirection === "row" && st.justifyContent !== "flex-end");
      } catch { /* fallback incoming */ }
      const docEl = row.querySelector("[data-doc-id]");
      const replyEl = row.querySelector("[data-reply-to-mid]");
      return {
        id: mid,
        peerId,
        timestampMs: Number.isFinite(ts) ? ts * 1000 : 0,
        isIncoming,
        text,
        docId: docEl?.dataset?.docId ?? null,
        replyToId: replyEl?.getAttribute("data-reply-to-mid") ?? null,
        isCipherGap: Boolean(row.querySelector("[data-ciphergap-ui='message']") || isDecrypted),
        isDecrypted,
      };
    });
    return { messages };
  }

  async function sendText(chatId, text) {
    openChatHash(chatId);
    await new Promise((r) => setTimeout(r, 120));
    const input = [...document.querySelectorAll('#column-center [contenteditable="true"][enterkeyhint]')]
      .find((e) => e.getAttribute("aria-disabled") !== "true");
    if (!input) throw new Error("کادر نوشتن پیام در نشست ایتا یافت نشد.");
    input.textContent = String(text ?? "");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(text ?? "") }));
    await new Promise((r) => setTimeout(r, 80));
    const sendBtn = document.querySelector('#column-center [data-icon="send"]')?.closest("button");
    if (!sendBtn || sendBtn.disabled) throw new Error("دکمه ارسال ایتا آماده نیست.");
    sendBtn.click();
    return { messageId: Date.now() };
  }

  async function readCachedBlobBase64(docId, maxBytes = 25 * 1024 * 1024) {
    if (!/^\d+$/.test(String(docId ?? "")) || !globalThis.caches) return null;
    const cache = await caches.open("cachedFiles");
    const response = await cache.match(`/document_${docId}`);
    if (!response) return null;
    const blob = await response.blob();
    if (blob.size > maxBytes) throw new Error("حجم فایل بیشتر از سقف مجاز است.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return { size: bytes.length, base64: btoa(binary) };
  }

  async function handleRpc(req) {
    switch (req.op) {
      case "get_auth_state":
        return { authenticated: detectAuthState() };
      case "get_current_user":
        return { id: "self", name: "کاربر ایتا", bio: "" };
      case "fetch_chats":
        return readVisibleChats(req.limit || 50);
      case "fetch_chat_info": {
        openChatHash(req.chatId);
        const bio = document.querySelector('.profile-subtitle, .chat-info .bio, [data-testid="chat-bio"]')?.textContent?.trim() || "";
        return { bio };
      }
      case "fetch_messages":
        openChatHash(req.chatId);
        await new Promise((r) => setTimeout(r, 100));
        return readMessages(req.limit || 40);
      case "send_text":
        return sendText(req.chatId, req.text);
      case "download_blob":
        return readCachedBlobBase64(req.docId, req.maxBytes);
      default:
        return null;
    }
  }

  host.onmessage = async (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (!msg || !msg.id || !msg.op) return;
    try {
      const result = await handleRpc(msg);
      sendToNative({ type: "response", id: msg.id, result: result ?? null });
    } catch (err) {
      sendToNative({ type: "response", id: msg.id, error: err?.message || "Eitaa bridge error" });
    }
  };

  // مشاهده منفعلانه تغییر وضعیت لاگین (بدون polling تهاجمی)
  function startBridge() {
    try {
      const auth = detectAuthState();
      lastAuthState = auth;
      sendToNative({ type: "event", event: "bridge_ready", authenticated: auth });
      sendToNative({ type: "event", event: "auth_state", authenticated: auth });
      const observer = new MutationObserver(() => {
        try { emitAuthIfChanged(); } catch { /* نادیده‌گرفتن خطای observer */ }
      });
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
    } catch (err) {
      sendToNative({
        type: "event",
        event: "bridge_error",
        message: String(err?.message || err || "bridge init failed").slice(0, 200),
      });
    }
  }

  if (document.body) {
    startBridge();
  } else {
    document.addEventListener("DOMContentLoaded", startBridge, { once: true });
  }
})();
