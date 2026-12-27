/**
 * Parallel Reactions Plugin:
 *   1. Primary Mode (Edge): Cloudflare Workers + D1 (recommended with custom domain
 *      for Iran) with Supabase PostgREST fallback. Sends ZERO plaintext — only
 *      domain-separated SHA-256 hashes `{ chatHash, messageId, emoji, userHash }`.
 *      Batch-fetches visible viewport counts in 1 request.
 *   2. Serverless In-Band Fallback Mode: sends a clean emoji reply carrying a
 *      tiny invisible marker tag (verified via a one-time Saved Messages
 *      sanitization self-test). Our UI collapses tagged replies into Telegram
 *      reaction pills; official Eitaa users just see a normal clean emoji reply.
 */
import { hashEntity } from "../../../core-guard/src/index.js";

// Invisible marker tag: U+2063 (INVISIBLE SEPARATOR) + U+200C (ZWNJ) + U+2063
export const REACTION_MARKER = "\u2063\u200C\u2063";
export const REACTION_CACHE_TTL_MS = 120_000;
export const SANITIZATION_PROBE_KEY = "reactions:sanitization_probe_v1";
export const ALLOWED_EMOJIS = Object.freeze(["❤️", "👍", "😂", "🔥", "🎉", "👏", "😮", "😢", "🙏", "✨"]);

export function encodeInBandReaction(emoji) {
  const clean = String(emoji ?? "").trim();
  if (!ALLOWED_EMOJIS.includes(clean)) {
    throw new Error(`Unsupported reaction emoji: ${clean}`);
  }
  return `${clean}${REACTION_MARKER}`;
}

export function parseInBandReaction(text) {
  const raw = String(text ?? "");
  if (!raw.endsWith(REACTION_MARKER)) return null;
  const emoji = raw.slice(0, raw.length - REACTION_MARKER.length).trim();
  if (!ALLOWED_EMOJIS.includes(emoji)) return null;
  return emoji;
}

/**
 * Collapse tagged emoji reply messages into Telegram-style reaction pills
 * grouped under each target message ID. Pure passive DOM aggregation (0 requests).
 *
 * @param {Array<{ id: string, replyToId?: string | null, text: string, peerId?: string, isIncoming?: boolean }>} messages
 */
export function aggregateInBandReactions(messages) {
  /** @type {Map<string, Map<string, { emoji: string, count: number, mine: boolean, replyIds: string[], senders: Set<string> }>>} */
  const byTarget = new Map();
  const collapsedReplyIds = new Set();

  for (const msg of messages) {
    if (!msg?.replyToId) continue;
    const emoji = parseInBandReaction(msg.text);
    if (!emoji) continue;

    collapsedReplyIds.add(String(msg.id));
    const targetId = String(msg.replyToId);
    if (!byTarget.has(targetId)) byTarget.set(targetId, new Map());
    const emojiMap = byTarget.get(targetId);

    const senderKey = msg.isIncoming ? `peer:${msg.peerId ?? msg.id}` : "self";
    if (!emojiMap.has(emoji)) {
      emojiMap.set(emoji, { emoji, count: 0, mine: false, replyIds: [], senders: new Set() });
    }
    const pill = emojiMap.get(emoji);
    if (!pill.senders.has(senderKey)) {
      pill.senders.add(senderKey);
      pill.count += 1;
    }
    if (!msg.isIncoming) pill.mine = true;
    pill.replyIds.push(String(msg.id));
  }

  const reactions = {};
  for (const [targetId, emojiMap] of byTarget.entries()) {
    reactions[targetId] = [...emojiMap.values()].map(({ emoji, count, mine, replyIds }) => ({
      emoji,
      count,
      mine,
      replyIds,
    }));
  }

  return { reactions, collapsedReplyIds };
}

/**
 * One-time Saved Messages sanitization self-test.
 * Checks if Eitaa preserves `REACTION_MARKER` through message send/round-trip.
 */
export async function runSanitizationSelfTest({ store, sendProbe, readProbe, force = false }) {
  if (!force) {
    const cached = await store.get(SANITIZATION_PROBE_KEY);
    if (cached && typeof cached.preservesMarker === "boolean") {
      return { ...cached, fromCache: true };
    }
  }
  const probePayload = encodeInBandReaction("👍");
  const probeId = await sendProbe(probePayload);
  const echoed = await readProbe(probeId);
  const preservesMarker = parseInBandReaction(echoed) === "👍";
  const record = {
    preservesMarker,
    markerCodepoints: [...REACTION_MARKER].map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase()}`),
    testedAt: Date.now(),
  };
  await store.set(SANITIZATION_PROBE_KEY, record, null); // Cached persistently until manual reset
  return { ...record, fromCache: false };
}

/**
 * Provider-agnostic Edge adapter supporting Cloudflare Workers + D1 (primary)
 * and Supabase PostgREST (fallback). Sends zero plaintext.
 */
export class EdgeReactionsClient {
  /**
   * @param {{
   *   provider: 'cloudflare' | 'supabase',
   *   endpoint: string,
   *   anonKey?: string,
   *   salt?: string,
   *   fetchImpl?: typeof fetch,
   * }} config
   */
  constructor(config) {
    this.provider = config.provider ?? "cloudflare";
    this.endpoint = String(config.endpoint ?? "").replace(/\/+$/, "");
    this.anonKey = config.anonKey ?? "";
    this.salt = config.salt ?? "eitaa-shell-v1";
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    if (!this.endpoint.startsWith("https://")) {
      throw new Error("Edge reactions endpoint must use HTTPS.");
    }
  }

  async hashIds(chatId, userId) {
    const [chatHash, userHash] = await Promise.all([
      hashEntity("reactions:chat:v1", chatId, this.salt),
      hashEntity("reactions:user:v1", userId, this.salt),
    ]);
    return { chatHash, userHash };
  }

  async fetchBatch(chatId, messageIds, userId = "anon") {
    const ids = [...new Set(messageIds.map(String))].slice(0, 90);
    if (ids.length === 0) return {};
    const { chatHash, userHash } = await this.hashIds(chatId, userId);

    if (this.provider === "supabase") {
      const qs = new URLSearchParams({
        chat_hash: `eq.${chatHash}`,
        message_id: `in.(${ids.map((id) => `"${id.replace(/"/g, "")}"`).join(",")})`,
        select: "message_id,emoji,user_hash",
      });
      const res = await this.fetchImpl(`${this.endpoint}/rest/v1/reactions?${qs}`, {
        headers: {
          apikey: this.anonKey,
          Authorization: `Bearer ${this.anonKey}`,
        },
      });
      if (!res.ok) throw Object.assign(new Error(`Supabase HTTP ${res.status}`), { status: res.status, headers: res.headers });
      const rows = await res.json();
      const grouped = {};
      for (const row of rows) {
        grouped[row.message_id] ??= {};
        const entry = (grouped[row.message_id][row.emoji] ??= { emoji: row.emoji, count: 0, mine: false });
        entry.count += 1;
        if (row.user_hash === userHash) entry.mine = true;
      }
      const out = {};
      for (const [mid, map] of Object.entries(grouped)) out[mid] = Object.values(map);
      return out;
    }

    // Cloudflare Workers + D1 primary mode: 1 POST batch request
    const res = await this.fetchImpl(`${this.endpoint}/v1/reactions/batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatHash, messageIds: ids, userHash }),
    });
    if (!res.ok) throw Object.assign(new Error(`Edge HTTP ${res.status}`), { status: res.status, headers: res.headers });
    const data = await res.json();
    return data.counts ?? {};
  }

  async toggle(chatId, messageId, emoji, userId) {
    if (!ALLOWED_EMOJIS.includes(emoji)) throw new Error(`Unsupported emoji: ${emoji}`);
    const { chatHash, userHash } = await this.hashIds(chatId, userId);

    if (this.provider === "supabase") {
      const res = await this.fetchImpl(`${this.endpoint}/rest/v1/rpc/toggle_reaction`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: this.anonKey,
          Authorization: `Bearer ${this.anonKey}`,
        },
        body: JSON.stringify({ p_chat_hash: chatHash, p_message_id: String(messageId), p_emoji: emoji, p_user_hash: userHash }),
      });
      if (!res.ok) throw Object.assign(new Error(`Supabase HTTP ${res.status}`), { status: res.status, headers: res.headers });
      return res.json();
    }

    const res = await this.fetchImpl(`${this.endpoint}/v1/reactions/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chatHash, messageId: String(messageId), emoji, userHash }),
    });
    if (!res.ok) throw Object.assign(new Error(`Edge HTTP ${res.status}`), { status: res.status, headers: res.headers });
    return res.json();
  }
}

export function renderReactionPills(targetRow, pills, onToggle, doc = globalThis.document) {
  targetRow.querySelector(".es-reactions")?.remove();
  if (!pills?.length) return null;
  const bar = doc.createElement("div");
  bar.className = "es-reactions";
  for (const pill of pills) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "es-reaction-pill";
    btn.dataset.mine = String(Boolean(pill.mine));
    const em = doc.createElement("span");
    em.textContent = pill.emoji;
    const cnt = doc.createElement("span");
    cnt.textContent = String(pill.count);
    btn.append(em, cnt);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onToggle?.(pill.emoji);
    });
    bar.append(btn);
  }
  targetRow.append(bar);
  return bar;
}

export function createReactionsPlugin(options = {}) {
  let edgeClient = options.edgeClient ?? null;
  return {
    id: "reactions-plugin",
    title: "Parallel Reactions",
    titleFa: "واکنش‌های پیام (لبه + حالت بدون سرور)",
    description: "Zero-plaintext Cloudflare Workers/D1 reactions with invisible-marker emoji-reply fallback.",
    defaultEnabled: true,
    async mount(ctx) {
      const unsubViewport = ctx.bridge.onViewportMessagesChange(async ({ chatId, messageIds }) => {
        if (!edgeClient || !messageIds.length) return;
        try {
          await ctx.guard.getOrFetchCached({
            cacheKey: `reactions:${chatId}:${messageIds.slice().sort().join(",")}`,
            ttlMs: REACTION_CACHE_TTL_MS,
            fn: () => edgeClient.fetchBatch(chatId, messageIds, options.userId ?? "anon"),
            priority: "background",
            label: "reactions:batch",
          });
        } catch {
          // Gracefully degrade to passive in-band fallback when Edge is offline/throttled.
        }
      });
      return () => unsubViewport();
    },
    setEdgeClient(client) {
      edgeClient = client;
    },
  };
}
