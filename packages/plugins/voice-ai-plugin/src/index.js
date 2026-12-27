/**
 * Dual Voice-to-Text + BYOK AI Studio Plugin.
 *
 * 1. Dual STT:
 *    - Preserves Eitaa's native server AI transcription (`nativeText`).
 *    - Integrates a 100% local offline STT engine adapter (`whisper.cpp` /
 *      Whisper WASM / `sherpa-onnx` Persian-capable quantized model) with live
 *      dictation callback and zero network calls.
 *    - Dual-View toggle compares Local Offline vs. Eitaa Native AI output.
 * 2. BYOK Draft Enhancer (Zero Backend Cost):
 *    - User enters their own API key (`gemini`, `openai-compatible`, or local `ollama`).
 *    - API keys remain ONLY in local storage/memory — NEVER synced via cloud-sync-plugin.
 */

export const AI_PRESETS = Object.freeze({
  rewrite: "بازنویسی روان و واضح به فارسی معیار بدون تغییر معنی:",
  punctuate: "فقط علائم نگارشی و نیم‌فاصله‌های استاندارد فارسی را اصلاح کن بدون تغییر کلمات:",
  formal: "این پیام را به لحن محترمانه و رسمی فارسی بازنویسی کن:",
  casual: "این پیام را به لحن صمیمی و محاوره‌ای تمیز فارسی بازنویسی کن:",
  emojify: "با حفظ کامل متن فارسی، ۲ تا ۳ ایموجی مرتبط و ملایم اضافه کن:",
  summarize: "خلاصهٔ کوتاه و دقیق این متن را به فارسی بنویس:",
});

/**
 * Dual-view state container comparing Local Offline STT vs Eitaa Native AI STT.
 */
export class DualTranscriptState {
  constructor({ nativeText = "", localText = "", activeView = "local" } = {}) {
    this.nativeText = nativeText;
    this.localText = localText;
    this.activeView = activeView === "native" || activeView === "dual" ? activeView : "local";
  }

  setNative(text) { this.nativeText = String(text ?? ""); }
  setLocal(text) { this.localText = String(text ?? ""); }
  setView(view) {
    if (!["local", "native", "dual"].includes(view)) {
      throw new Error(`Invalid transcript view: ${view}`);
    }
    this.activeView = view;
  }

  snapshot() {
    return {
      activeView: this.activeView,
      localText: this.localText,
      nativeText: this.nativeText,
      displayed:
        this.activeView === "native"
          ? this.nativeText
          : this.activeView === "local"
            ? this.localText
            : `محلی (آفلاین): ${this.localText}\nهوش مصنوعی ایتا: ${this.nativeText}`,
    };
  }
}

/**
 * Pluggable offline Persian STT adapter interface (`whisper.cpp` / Whisper WASM / `sherpa-onnx`).
 * Ships zero remote model fetches — user supplies local model buffer / worker runner.
 */
export class LocalOfflineStt {
  /**
   * @param {{
   *   backend: 'whisper-wasm' | 'sherpa-onnx' | 'whisper-cpp',
   *   runTranscribe: (pcm16OrBlob: ArrayBuffer | Blob, opts: { language: string, onPartial?: (text: string) => void }) => Promise<string>,
   * }} config
   */
  constructor(config) {
    this.backend = config.backend ?? "whisper-wasm";
    this.runTranscribe = config.runTranscribe;
    if (typeof this.runTranscribe !== "function") {
      throw new TypeError("LocalOfflineStt requires a runTranscribe function.");
    }
  }

  async transcribe(audioInput, { language = "fa", onPartial } = {}) {
    return this.runTranscribe(audioInput, { language, onPartial });
  }
}

/**
 * Zero-backend BYOK draft enhancer supporting Gemini, OpenAI-compatible, and local Ollama.
 */
export class ByokAiEnhancer {
  /**
   * @param {{
   *   provider: 'gemini' | 'openai-compatible' | 'ollama',
   *   apiKey?: string,
   *   endpoint?: string,
   *   model?: string,
   *   fetchImpl?: typeof fetch,
   * }} config
   */
  constructor(config) {
    this.provider = config.provider;
    this.apiKey = config.apiKey ?? "";
    this.endpoint = String(config.endpoint ?? "").replace(/\/+$/, "");
    this.model = config.model ?? this._defaultModel();
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch?.bind(globalThis);

    if (this.provider !== "ollama" && !this.apiKey) {
      throw new Error(`API key is required for provider: ${this.provider}`);
    }
    if (this.endpoint && !this.endpoint.startsWith("https://") && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\b/.test(this.endpoint)) {
      throw new Error("BYOK endpoint must use HTTPS (or localhost for local Ollama).");
    }
  }

  _defaultModel() {
    if (this.provider === "gemini") return "gemini-2.5-flash";
    if (this.provider === "ollama") return "qwen2.5:3b";
    return "gpt-4o-mini";
  }

  async enhance(draftText, preset = "rewrite") {
    const text = String(draftText ?? "").trim();
    if (!text) throw new Error("Draft text is empty.");
    const instruction = AI_PRESETS[preset] ?? AI_PRESETS.rewrite;
    const prompt = `${instruction}\n\n${text}`;

    if (this.provider === "gemini") {
      const base = this.endpoint || "https://generativelanguage.googleapis.com";
      const url = `${base}/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      });
      if (!res.ok) throw Object.assign(new Error(`Gemini HTTP ${res.status}`), { status: res.status });
      const data = await res.json();
      const out = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!out) throw new Error("Empty response from Gemini API.");
      return out.trim();
    }

    if (this.provider === "ollama") {
      const base = this.endpoint || "http://127.0.0.1:11434";
      const res = await this.fetchImpl(`${base}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, prompt, stream: false }),
      });
      if (!res.ok) throw Object.assign(new Error(`Ollama HTTP ${res.status}`), { status: res.status });
      const data = await res.json();
      return String(data?.response ?? "").trim();
    }

    // openai-compatible
    const base = this.endpoint || "https://api.openai.com";
    const res = await this.fetchImpl(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: "You are a concise Persian writing assistant. Output only the revised text." },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!res.ok) throw Object.assign(new Error(`OpenAI-compatible HTTP ${res.status}`), { status: res.status });
    const data = await res.json();
    const out = data?.choices?.[0]?.message?.content;
    if (!out) throw new Error("Empty response from AI endpoint.");
    return out.trim();
  }
}

export function createVoiceAiPlugin(options = {}) {
  return {
    id: "voice-ai-plugin",
    title: "Dual Voice-to-Text & BYOK AI Studio",
    titleFa: "تبدیل صوت دوگانه + استودیو هوش مصنوعی شخصی",
    description: "Pairs Eitaa native AI STT with local offline Persian STT and zero-backend BYOK draft rewriting.",
    defaultEnabled: true,
    async mount() {
      return () => {};
    },
    getStt: () => options.localStt ?? null,
    getEnhancer: () => options.enhancer ?? null,
  };
}
