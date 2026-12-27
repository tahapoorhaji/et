/**
 * کلاینت ارتباطی با نشست پنهان `https://web.eitaa.com` (دو حالت پشتیبانی‌شده):
 *   1. اندروید تک‌اپلیکیشن (دو-WebView): از طریق `globalThis.tgBridge` (`WebViewCompat.addWebMessageListener`)
 *   2. افزونه مرورگر MV3: از طریق `chrome.runtime.sendMessage`
 *   3. حالت تست/تزریقی: یک `adapter` مستقیم قابل تزریق
 */

const DEFAULT_TIMEOUT_MS = 25_000;

export class EitaaHostClient {
  /**
   * @param {{
   *   adapter?: { request: (op: string, payload?: object) => Promise<any>, onEvent?: (cb: (event: any) => void) => () => void },
   *   timeoutMs?: number,
   * }} [options]
   */
  constructor(options = {}) {
    this.adapter = options.adapter ?? null;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this._pending = new Map();
    this._eventListeners = new Set();
    this._serial = 0;
    this._boundBridge = false;
  }

  _bindNativeBridge() {
    if (this._boundBridge) return;
    const bridge = globalThis.tgBridge;
    if (!bridge || typeof bridge.postMessage !== "function") return;
    this._boundBridge = true;
    bridge.onmessage = (event) => {
      let msg;
      try {
        msg = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "response" && msg.id && this._pending.has(msg.id)) {
        const entry = this._pending.get(msg.id);
        this._pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(String(msg.error)));
        else entry.resolve(msg.result);
        return;
      }
      if (msg.type === "event") {
        for (const fn of this._eventListeners) {
          try { fn(msg); } catch { /* ایزوله‌سازی خطای شنونده */ }
        }
      }
    };
  }

  onEvent(handler) {
    this._bindNativeBridge();
    this._eventListeners.add(handler);
    let adapterUnsub = null;
    if (this.adapter?.onEvent) {
      adapterUnsub = this.adapter.onEvent(handler);
    }
    return () => {
      this._eventListeners.delete(handler);
      adapterUnsub?.();
    };
  }

  async request(op, payload = {}) {
    if (this.adapter) {
      return this.adapter.request(op, payload);
    }

    const bridge = globalThis.tgBridge;
    if (bridge && typeof bridge.postMessage === "function") {
      this._bindNativeBridge();
      const id = `tg_${++this._serial}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this._pending.delete(id);
          reject(new Error(`پاسخ پل ایتا برای "${op}" دریافت نشد (timeout).`));
        }, this.timeoutMs);
        this._pending.set(id, { resolve, reject, timer });
        bridge.postMessage(JSON.stringify({ id, op, ...payload }));
      });
    }

    if (globalThis.chrome?.runtime?.sendMessage) {
      const res = await globalThis.chrome.runtime.sendMessage({
        eitaaTransport: true,
        op,
        ...payload,
      });
      if (res && res.ok === false) throw new Error(res.error ?? `Eitaa host error on ${op}`);
      return res?.result ?? res;
    }

    throw new Error("نشست ایتا متصل نیست (tgBridge یا افزونه مرورگر در دسترس نیست).");
  }

  dispose() {
    for (const entry of this._pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("EitaaHostClient disposed."));
    }
    this._pending.clear();
    this._eventListeners.clear();
  }
}
