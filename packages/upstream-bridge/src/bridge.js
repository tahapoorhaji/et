/**
 * Zero-touch adapter bridge sitting on top of unmodified vendor/ciphergap/.
 *
 * Exposes typed lifecycle events and safe helpers without patching upstream files:
 *   - onChatOpen(handler)
 *   - onChatClose(handler)
 *   - onMessageRendered(handler)
 *   - onComposerReady(handler)
 *   - onSecretChatStateChange(handler)
 *   - onViewportMessagesChange(handler)
 *   - downloadEitaaBlob(row, maxBytes)
 *   - sendEitaaText(text, options)
 *   - sendEitaaFile(file, options)
 *   - getMessageMetadata(row)
 */
import { EITAA_CHAT_ID_REGEX, EITAA_SELECTORS, CIPHERGAP_MARKERS } from "./selectors.js";

const DEFAULT_MAX_BLOB_BYTES = 101 * 1024 * 1024;

export function parseEitaaChatId(urlOrHash) {
  let hash = "";
  if (typeof urlOrHash === "string") {
    if (urlOrHash.startsWith("#")) hash = urlOrHash;
    else {
      try {
        hash = new URL(urlOrHash).hash;
      } catch {
        hash = "";
      }
    }
  } else if (urlOrHash && typeof urlOrHash.hash === "string") {
    hash = urlOrHash.hash;
  }
  return EITAA_CHAT_ID_REGEX.exec(hash)?.[1] ?? null;
}

export class UpstreamBridge {
  /**
   * @param {{
   *   window?: Window,
   *   document?: Document,
   *   caches?: CacheStorage,
   *   MutationObserver?: typeof MutationObserver,
   *   IntersectionObserver?: typeof IntersectionObserver,
   *   getComputedStyle?: typeof getComputedStyle,
   * }} [env]
   */
  constructor(env = {}) {
    this.win = env.window ?? globalThis.window;
    this.doc = env.document ?? globalThis.document;
    this.caches = env.caches ?? globalThis.caches;
    this.MutationObserverCtor = env.MutationObserver ?? globalThis.MutationObserver;
    this.IntersectionObserverCtor = env.IntersectionObserver ?? globalThis.IntersectionObserver;
    this.getStyle = env.getComputedStyle ?? globalThis.getComputedStyle?.bind(globalThis);

    this._listeners = {
      chatOpen: new Set(),
      chatClose: new Set(),
      messageRendered: new Set(),
      composerReady: new Set(),
      secretChatStateChange: new Set(),
      viewportMessagesChange: new Set(),
    };

    this._started = false;
    this._currentChatId = null;
    this._currentComposer = null;
    this._lastSecretStateKey = "";
    this._visibleMessageIds = new Set();
    this._seenRows = new WeakSet();
    this._viewportTimer = null;
    this._domObserver = null;
    this._io = null;
    this._onHashChange = () => this._reconcile();
  }

  _on(event, handler) {
    if (typeof handler !== "function") {
      throw new TypeError(`Bridge listener for ${event} must be a function.`);
    }
    this._listeners[event].add(handler);
    return () => this._listeners[event].delete(handler);
  }

  _emit(event, payload) {
    for (const fn of this._listeners[event]) {
      try {
        fn(payload);
      } catch {
        // Isolate subscriber errors so Eitaa & CipherGap keep running smoothly.
      }
    }
  }

  onChatOpen(handler) { return this._on("chatOpen", handler); }
  onChatClose(handler) { return this._on("chatClose", handler); }
  onMessageRendered(handler) { return this._on("messageRendered", handler); }
  onComposerReady(handler) { return this._on("composerReady", handler); }
  onSecretChatStateChange(handler) { return this._on("secretChatStateChange", handler); }
  onViewportMessagesChange(handler) { return this._on("viewportMessagesChange", handler); }

  getCurrentChatId() {
    if (!this.win?.location) return null;
    return parseEitaaChatId(this.win.location);
  }

  getComposerInput() {
    if (!this.doc) return null;
    const nodes = [...this.doc.querySelectorAll(EITAA_SELECTORS.chatInput)];
    return nodes.find((el) => el.getAttribute?.("aria-disabled") !== "true") ?? null;
  }

  getNativeToolbarRow() {
    let node = this.getComposerInput();
    while (node && node.id !== "column-center") {
      if (node.querySelector?.(EITAA_SELECTORS.attachIcon)) return node;
      node = node.parentElement;
    }
    return null;
  }

  getSendControl() {
    const input = this.getComposerInput();
    let node = input;
    while (node && node.id !== "column-center") {
      const icon = node.querySelector?.(EITAA_SELECTORS.sendIcon);
      if (icon) return icon.closest?.("button") ?? icon.parentElement ?? null;
      node = node.parentElement;
    }
    return null;
  }

  /**
   * Read CipherGap's public UI state passively (never touches private keys or vault).
   */
  getSecretChatState() {
    if (!this.doc) return { active: false, enabled: false, trustState: "none", hasDecryptedMessages: false };
    const toolbar = this.doc.querySelector(CIPHERGAP_MARKERS.toolbar);
    const status = this.doc.querySelector(CIPHERGAP_MARKERS.statusButton);
    const enabled = toolbar?.getAttribute?.("data-enabled") === "true";
    const trustState = status?.getAttribute?.("data-state") ?? "none";
    const hasDecryptedMessages = Boolean(this.doc.querySelector(CIPHERGAP_MARKERS.decryptedRow));
    const active = Boolean(enabled && (trustState === "verified" || trustState === "unverified" || trustState === "changed") && toolbar && !toolbar.hidden);
    return { active, enabled, trustState, hasDecryptedMessages };
  }

  /**
   * Extract structured metadata from an Eitaa message row passively (0 requests).
   */
  getMessageMetadata(row) {
    if (!row?.dataset) return null;
    const id = row.dataset.mid ?? "";
    const peerId = row.dataset.peerId ?? "";
    const tsRaw = Number(row.dataset.timestamp ?? 0);
    const timestampMs = Number.isFinite(tsRaw) && tsRaw > 0 ? tsRaw * 1000 : 0;
    let isIncoming = true;
    try {
      const style = this.getStyle?.(row);
      if (style) {
        isIncoming = style.justifyContent === "flex-start" || (style.flexDirection === "row" && style.justifyContent !== "flex-end");
      }
    } catch {
      isIncoming = true;
    }
    const decryptedEl = row.querySelector?.(CIPHERGAP_MARKERS.decryptedText);
    const replyEl = row.querySelector?.(EITAA_SELECTORS.replyPreview);
    const replyToId = replyEl?.getAttribute?.("data-reply-to-mid") ?? null;
    const docEl = row.querySelector?.(EITAA_SELECTORS.docIdSelector);
    const docId = docEl?.dataset?.docId ?? null;
    const text = (decryptedEl?.textContent ?? row.textContent ?? "").trim();

    return {
      id,
      peerId,
      timestampMs,
      isIncoming,
      replyToId,
      docId,
      text,
      isCipherGap: Boolean(row.querySelector?.(CIPHERGAP_MARKERS.messageView) || row.dataset.ciphergapProcessed),
      isDecrypted: row.dataset.ciphergapDecrypted === "true",
      element: row,
    };
  }

  /**
   * Read an encrypted `.cgpe` blob from Eitaa's local CacheStorage (`cachedFiles`).
   * Strictly mirrors `vendor/ciphergap/CipherGap/content/eitaa.js:69-80`.
   */
  async downloadEitaaBlob(row, maxBytes = DEFAULT_MAX_BLOB_BYTES) {
    const docId = row?.querySelector?.(EITAA_SELECTORS.docIdSelector)?.dataset?.docId ?? "";
    if (!/^\d+$/.test(docId) || !this.caches) return null;
    const cache = await this.caches.open(EITAA_SELECTORS.cacheName);
    const response = await cache.match(`/document_${docId}`);
    if (!response) return null;
    const blob = await response.blob();
    if (blob.size > maxBytes) {
      throw new Error("Encrypted attachment exceeds safety limit.");
    }
    const magic = new TextDecoder().decode(await blob.slice(0, 4).arrayBuffer());
    if (magic !== EITAA_SELECTORS.cgpeMagic) return null;
    return blob.arrayBuffer();
  }

  _readEditor(el) {
    if (!el) return "";
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") return el.value ?? "";
    return el.innerText ?? el.textContent ?? "";
  }

  _writeEditor(el, text) {
    if (!el) return;
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const proto = el.tagName === "TEXTAREA" ? this.win.HTMLTextAreaElement.prototype : this.win.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
    } else {
      el.textContent = text;
    }
    const InputEventCtor = this.win?.InputEvent ?? globalThis.InputEvent ?? Event;
    el.dispatchEvent(new InputEventCtor("input", {
      bubbles: true,
      inputType: text ? "insertText" : "deleteContentBackward",
      data: text || null,
    }));
  }

  /**
   * Send text safely through Eitaa Web's composer, verifying chat ID never drifted
   * and preserving any unsent user draft.
   */
  async sendEitaaText(text, options = {}) {
    const expectedChatId = options.expectedChatId ?? this.getCurrentChatId();
    const preserveDraft = options.preserveDraft !== false;
    const wait = options.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

    if (!expectedChatId || expectedChatId !== this.getCurrentChatId()) {
      throw new Error("Active chat changed before sending.");
    }
    const input = this.getComposerInput();
    if (!input) {
      throw new Error("Eitaa chat composer is unavailable.");
    }
    const draft = this._readEditor(input);
    this._writeEditor(input, text);

    let sendBtn = null;
    for (let i = 0; i < 60; i++) {
      if (this.getCurrentChatId() !== expectedChatId || !input.isConnected) {
        throw new Error("Active chat changed while preparing send.");
      }
      const candidate = this.getSendControl();
      if (candidate && !candidate.disabled) {
        sendBtn = candidate;
        break;
      }
      await wait(25);
    }
    if (!sendBtn) {
      if (preserveDraft && input.isConnected) this._writeEditor(input, draft);
      throw new Error("Eitaa send button is unavailable.");
    }
    sendBtn.click();

    // Restore user's original draft if requested
    if (preserveDraft) {
      for (let i = 0; i < 60; i++) {
        await wait(25);
        if (this.getCurrentChatId() !== expectedChatId || !input.isConnected) break;
        const current = this._readEditor(input).trim();
        if (!current) {
          if (draft) this._writeEditor(input, draft);
          break;
        }
      }
    }
    return true;
  }

  /**
   * Attach a File through Eitaa Web's document picker menu without bypassing
   * CipherGap's capture-phase encryption interceptor.
   */
  async sendEitaaFile(file, options = {}) {
    const expectedChatId = options.expectedChatId ?? this.getCurrentChatId();
    const wait = options.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    if (!expectedChatId || expectedChatId !== this.getCurrentChatId()) {
      throw new Error("Active chat changed before attaching file.");
    }
    const row = this.getNativeToolbarRow();
    const attachTrigger = row?.querySelector?.(EITAA_SELECTORS.attachIcon)?.parentElement;
    if (!attachTrigger) throw new Error("Attachment menu is unavailable.");
    attachTrigger.click();

    for (let attempt = 0; attempt < 30; attempt++) {
      const docIcon = attachTrigger.querySelector?.(EITAA_SELECTORS.documentIcon);
      if (docIcon) {
        docIcon.parentElement.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        await wait(50);
        const fileInput = this.doc?.querySelector?.('input[type="file"]');
        if (!fileInput || typeof DataTransfer === "undefined") {
          throw new Error("File input unavailable in this environment.");
        }
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
      await wait(50);
    }
    throw new Error("Document attachment option did not render.");
  }

  _scheduleViewportEmit() {
    clearTimeout(this._viewportTimer);
    this._viewportTimer = setTimeout(() => {
      if (!this._currentChatId) return;
      this._emit("viewportMessagesChange", {
        chatId: this._currentChatId,
        messageIds: [...this._visibleMessageIds].slice(0, 100),
      });
    }, 400);
  }

  _observeMessageRow(row) {
    if (!row || this._seenRows.has(row)) return;
    this._seenRows.add(row);
    const meta = this.getMessageMetadata(row);
    if (meta?.id) {
      this._emit("messageRendered", meta);
      if (this._io) this._io.observe(row);
      else {
        this._visibleMessageIds.add(meta.id);
        this._scheduleViewportEmit();
      }
    }
  }

  _reconcile() {
    const nextChatId = this.getCurrentChatId();
    if (nextChatId !== this._currentChatId) {
      if (this._currentChatId) {
        this._emit("chatClose", { chatId: this._currentChatId });
      }
      this._currentChatId = nextChatId;
      this._visibleMessageIds.clear();
      this._currentComposer = null;
      if (nextChatId) {
        this._emit("chatOpen", { chatId: nextChatId });
      }
    }

    const composer = this.getComposerInput();
    if (composer && composer !== this._currentComposer) {
      this._currentComposer = composer;
      this._emit("composerReady", { chatId: this._currentChatId, input: composer, toolbarRow: this.getNativeToolbarRow() });
    }

    const secretState = this.getSecretChatState();
    const secretKey = JSON.stringify(secretState);
    if (secretKey !== this._lastSecretStateKey) {
      this._lastSecretStateKey = secretKey;
      this._emit("secretChatStateChange", { chatId: this._currentChatId, ...secretState });
    }

    if (this.doc) {
      for (const row of this.doc.querySelectorAll(EITAA_SELECTORS.messageRow)) {
        this._observeMessageRow(row);
      }
    }
  }

  start() {
    if (this._started || !this.doc || !this.win) return;
    this._started = true;
    this.win.addEventListener("hashchange", this._onHashChange);
    this.win.addEventListener("popstate", this._onHashChange);

    if (this.IntersectionObserverCtor) {
      this._io = new this.IntersectionObserverCtor((entries) => {
        let changed = false;
        for (const entry of entries) {
          const mid = entry.target?.dataset?.mid;
          if (!mid) continue;
          if (entry.isIntersecting) {
            if (!this._visibleMessageIds.has(mid)) {
              this._visibleMessageIds.add(mid);
              changed = true;
            }
          } else if (this._visibleMessageIds.delete(mid)) {
            changed = true;
          }
        }
        if (changed) this._scheduleViewportEmit();
      }, { threshold: 0.1 });
    }

    if (this.MutationObserverCtor && this.doc.body) {
      this._domObserver = new this.MutationObserverCtor(() => {
        this._reconcile();
      });
      this._domObserver.observe(this.doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-state", "data-enabled", "data-ciphergap-decrypted"],
      });
    }

    this._reconcile();
  }

  stop() {
    if (!this._started) return;
    this._started = false;
    clearTimeout(this._viewportTimer);
    this.win?.removeEventListener?.("hashchange", this._onHashChange);
    this.win?.removeEventListener?.("popstate", this._onHashChange);
    this._domObserver?.disconnect();
    this._domObserver = null;
    this._io?.disconnect();
    this._io = null;
  }
}
