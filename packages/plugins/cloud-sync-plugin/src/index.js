/**
 * Saved Messages Serverless DB (non-secret preferences only).
 *
 * Envelope format: `ESSDB1|<base64url(deflate-raw(JSON))>`
 * Safety guarantees:
 *   - Explicit allowlist of non-secret preference keys (NEVER syncs chat keys,
 *     passphrases, BYOK API keys, vault state, or `cgfs1:` ratchet states).
 *   - Strict dirty-state debounce (30s–60s, default 45s).
 *   - Content SHA-256 dedup skips redundant writes when state hasn't changed.
 *   - All writes go through RateLimitGuard.
 */
import { sha256Hex } from "../../../core-guard/src/index.js";

export const CLOUD_SYNC_PREFIX = "ESSDB1|";
export const MIN_DEBOUNCE_MS = 30_000;
export const MAX_DEBOUNCE_MS = 60_000;
export const DEFAULT_DEBOUNCE_MS = 45_000;
export const MAX_ENVELOPE_CHARS = 3_800; // Fits safely inside a single Eitaa text message

const ALLOWED_KEYS = new Set([
  "theme",
  "adClean",
  "enabledPlugins",
  "storyChannels",
  "discussionGroups",
  "reactionsMode",
  "edgeEndpoint",
  "flagSecureDefault",
]);

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function deflateBytes(inputBytes) {
  if (typeof CompressionStream === "undefined") {
    throw new Error("CompressionStream('deflate-raw') is required for cloud-sync compression.");
  }
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(inputBytes);
  await writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

async function inflateBytes(compressedBytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream('deflate-raw') is required for cloud-sync decompression.");
  }
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(compressedBytes);
  await writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

export function sanitizePreferences(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("Cloud sync preferences must be a plain object.");
  }
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!ALLOWED_KEYS.has(k)) continue;
    // Extra safety: never allow secret-shaped strings even in allowlisted fields
    const serialized = JSON.stringify(v);
    if (/cgfs1:|ciphergap-key:1:|sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}/.test(serialized)) {
      throw new Error(`Refusing to sync secret-like material in field "${k}".`);
    }
    clean[k] = v;
  }
  return clean;
}

export async function encodeEnvelope(preferences, updatedAt = Date.now()) {
  const clean = sanitizePreferences(preferences);
  const payload = JSON.stringify({ v: 1, updatedAt, data: clean });
  const compressed = await deflateBytes(new TextEncoder().encode(payload));
  const envelope = `${CLOUD_SYNC_PREFIX}${bytesToBase64Url(compressed)}`;
  if (envelope.length > MAX_ENVELOPE_CHARS) {
    throw new Error(`Cloud sync snapshot exceeds ${MAX_ENVELOPE_CHARS} char single-message limit.`);
  }
  return envelope;
}

export async function decodeEnvelope(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed.startsWith(CLOUD_SYNC_PREFIX)) return null;
  const body = trimmed.slice(CLOUD_SYNC_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) throw new Error("Corrupt cloud sync envelope.");
  const decompressed = await inflateBytes(base64UrlToBytes(body));
  const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decompressed));
  if (!parsed || parsed.v !== 1 || !parsed.data || typeof parsed.data !== "object") {
    throw new Error("Unsupported cloud sync envelope version.");
  }
  return {
    v: 1,
    updatedAt: Number(parsed.updatedAt) || 0,
    data: sanitizePreferences(parsed.data),
  };
}

export class CloudSyncService {
  /**
   * @param {{
   *   guard: import('@eitaa-shell/core-guard').RateLimitGuard,
   *   store: import('@eitaa-shell/core-guard').LocalStore,
   *   writePinnedMessage: (envelope: string) => Promise<void>,
   *   readPinnedMessage: () => Promise<string | null>,
   *   debounceMs?: number,
   * }} deps
   */
  constructor(deps) {
    this.guard = deps.guard;
    this.store = deps.store;
    this.writePinnedMessage = deps.writePinnedMessage;
    this.readPinnedMessage = deps.readPinnedMessage;
    this.debounceMs = Math.min(MAX_DEBOUNCE_MS, Math.max(MIN_DEBOUNCE_MS, deps.debounceMs ?? DEFAULT_DEBOUNCE_MS));
    this._timer = null;
    this._pendingPrefs = null;
    this._lastSyncedHash = null;
  }

  async pullOnce() {
    const result = await this.guard.schedule(() => this.readPinnedMessage(), {
      priority: "background",
      label: "cloud-sync:pull",
    });
    if (!result) return null;
    const decoded = await decodeEnvelope(result);
    if (decoded) {
      this._lastSyncedHash = await sha256Hex(JSON.stringify(decoded.data));
      await this.store.set("cloud_sync_meta", { lastSyncedHash: this._lastSyncedHash, updatedAt: decoded.updatedAt });
    }
    return decoded;
  }

  markDirty(preferences) {
    this._pendingPrefs = sanitizePreferences(preferences);
    if (this._timer) return; // Keep existing debounce window; never reset forever or rush writes.
    this._timer = setTimeout(() => {
      this.flush().catch(() => {});
    }, this.debounceMs);
  }

  async flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (!this._pendingPrefs) return { skipped: true, reason: "clean" };
    const snapshot = this._pendingPrefs;
    this._pendingPrefs = null;

    const hash = await sha256Hex(JSON.stringify(snapshot));
    const meta = await this.store.get("cloud_sync_meta");
    if (hash === (this._lastSyncedHash ?? meta?.lastSyncedHash)) {
      return { skipped: true, reason: "unchanged" };
    }

    const envelope = await encodeEnvelope(snapshot);
    await this.guard.schedule(() => this.writePinnedMessage(envelope), {
      priority: "background",
      label: "cloud-sync:push",
    });
    this._lastSyncedHash = hash;
    await this.store.set("cloud_sync_meta", { lastSyncedHash: hash, updatedAt: Date.now() });
    return { skipped: false, hash, length: envelope.length };
  }

  dispose() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}

export function createCloudSyncPlugin(options = {}) {
  let service = null;
  return {
    id: "cloud-sync-plugin",
    title: "Saved Messages Cloud DB",
    titleFa: "ذخیره‌سازی ابری در پیام‌های ذخیره‌شده",
    description: "Stores non-secret theme, plugin, and subscription preferences in one pinned compressed message.",
    defaultEnabled: true,
    async mount(ctx) {
      if (options.writePinnedMessage && options.readPinnedMessage) {
        service = new CloudSyncService({
          guard: ctx.guard,
          store: ctx.store,
          writePinnedMessage: options.writePinnedMessage,
          readPinnedMessage: options.readPinnedMessage,
          debounceMs: options.debounceMs,
        });
      }
      return () => service?.dispose();
    },
    getService: () => service,
  };
}
