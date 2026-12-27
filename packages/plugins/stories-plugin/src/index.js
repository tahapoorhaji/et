/**
 * Ultra-Low-Request Federated Stories Plugin.
 *
 * - Users publish compressed, size-capped media (<= 2 MB) to a personal Story Channel.
 * - Local 24h cleanup helper identifies expired stories for removal.
 * - Story Ring bar sits above chat list and refreshes ONLY on app launch or
 *   manual pull-to-refresh, with a HARD 15-minute (900,000 ms) IndexedDB cache
 *   cooldown per channel enforced by RateLimitGuard (`hardMinTtlMs`).
 */
import { MIN_STORY_TTL_MS } from "../../../core-guard/src/index.js";

export const STORY_CACHE_TTL_MS = MIN_STORY_TTL_MS; // 15 minutes hard floor
export const STORY_LIFETIME_MS = 24 * 60 * 60 * 1_000;
export const STORY_MAX_BYTES = 2 * 1024 * 1024;
export const STORY_ENVELOPE_PREFIX = "ESSTORY1|";
export const STORY_ALLOWED_TYPES = Object.freeze(["image/jpeg", "image/webp", "image/png", "video/mp4", "video/webm"]);

export function validateStoryMedia(file) {
  if (!file || typeof file.size !== "number" || file.size <= 0) {
    throw new Error("Story media file is empty or invalid.");
  }
  if (file.size > STORY_MAX_BYTES) {
    throw new Error("Story media exceeds the 2 MB size cap.");
  }
  if (!STORY_ALLOWED_TYPES.includes(file.type)) {
    throw new Error(`Unsupported story media type: ${file.type || "unknown"}.`);
  }
  return true;
}

export function buildStoryCaption({ id, createdAt = Date.now(), caption = "" }) {
  const meta = {
    id: String(id),
    createdAt,
    expiresAt: createdAt + STORY_LIFETIME_MS,
    caption: String(caption ?? "").slice(0, 200),
  };
  return `${STORY_ENVELOPE_PREFIX}${JSON.stringify(meta)}`;
}

export function parseStoryCaption(text) {
  const raw = String(text ?? "").trim();
  if (!raw.startsWith(STORY_ENVELOPE_PREFIX)) return null;
  try {
    const parsed = JSON.parse(raw.slice(STORY_ENVELOPE_PREFIX.length));
    if (!parsed?.id || !Number.isFinite(parsed.expiresAt)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getExpiredStories(stories, nowMs = Date.now()) {
  return (stories ?? []).filter((s) => Number(s.expiresAt) <= nowMs);
}

export class StoriesService {
  /**
   * @param {{
   *   guard: import('@eitaa-shell/core-guard').RateLimitGuard,
   *   store: import('@eitaa-shell/core-guard').LocalStore,
   *   fetchChannelStories: (channelUsername: string) => Promise<Array<{ id: string, mediaUrl?: string, createdAt: number, expiresAt: number, caption?: string }>>,
   *   now?: () => number,
   * }} deps
   */
  constructor({ guard, store, fetchChannelStories, now = () => Date.now() }) {
    this.guard = guard;
    this.store = store;
    this.fetchChannelStories = fetchChannelStories;
    this.now = now;
  }

  /**
   * Checks subscribed channels serially via RateLimitGuard.
   * Even `manual: true` respects the hard 15-minute per-channel IndexedDB cooldown.
   */
  async refreshChannels(channelUsernames, { manual = false } = {}) {
    const unique = [...new Set((channelUsernames ?? []).map((c) => String(c).replace(/^@/, "").trim()).filter(Boolean))];
    const results = [];
    const now = this.now();

    for (const channel of unique) {
      const cacheKey = `story_channel:${channel}`;
      const res = await this.guard.getOrFetchCached({
        cacheKey,
        ttlMs: STORY_CACHE_TTL_MS,
        hardMinTtlMs: STORY_CACHE_TTL_MS, // Enforced hard 15-min floor even on manual pull-to-refresh
        force: manual,
        priority: "background",
        label: `stories:${channel}`,
        allowStaleOnOpen: true,
        fn: async () => {
          const items = await this.fetchChannelStories(channel);
          return (items ?? []).filter((item) => Number(item.expiresAt) > this.now());
        },
      });
      const active = (res.value ?? []).filter((item) => Number(item.expiresAt) > now);
      results.push({
        channel,
        stories: active,
        fromCache: res.fromCache,
        stale: res.stale,
        cachedAt: res.cachedAt,
      });
    }
    return results;
  }

  async markSeen(channel, storyId) {
    const key = "stories:seen_ids";
    const seen = (await this.store.get(key)) ?? {};
    seen[`${channel}:${storyId}`] = this.now();
    await this.store.set(key, seen, STORY_LIFETIME_MS * 2);
  }

  async getSeenMap() {
    return (await this.store.get("stories:seen_ids")) ?? {};
  }
}

export function renderStoryRingBar(container, entries, seenMap = {}, { onOpen, onRefresh } = {}, doc = globalThis.document) {
  container.querySelector(".es-story-ring-bar")?.remove();
  const bar = doc.createElement("div");
  bar.className = "es-story-ring-bar";
  bar.setAttribute("role", "list");
  bar.setAttribute("aria-label", "استوری‌ها");

  if (onRefresh) {
    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "es-story-avatar";
    const ring = doc.createElement("span");
    ring.className = "es-story-avatar__ring";
    ring.style.background = "var(--tg-surface-elevated)";
    const inner = doc.createElement("span");
    inner.className = "es-story-avatar__inner";
    inner.textContent = "↻";
    const label = doc.createElement("span");
    label.textContent = "بروزرسانی";
    ring.append(inner);
    refreshBtn.append(ring, label);
    refreshBtn.addEventListener("click", onRefresh);
    bar.append(refreshBtn);
  }

  for (const entry of entries ?? []) {
    if (!entry.stories?.length) continue;
    const allSeen = entry.stories.every((s) => Boolean(seenMap[`${entry.channel}:${s.id}`]));
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "es-story-avatar";
    btn.dataset.seen = String(allSeen);
    const ring = doc.createElement("span");
    ring.className = "es-story-avatar__ring";
    const inner = doc.createElement("span");
    inner.className = "es-story-avatar__inner";
    inner.textContent = entry.channel.slice(0, 1).toUpperCase();
    const label = doc.createElement("span");
    label.textContent = `@${entry.channel}`;
    ring.append(inner);
    btn.append(ring, label);
    btn.addEventListener("click", () => onOpen?.(entry));
    bar.append(btn);
  }

  container.prepend(bar);
  return bar;
}

export function createStoriesPlugin(options = {}) {
  let service = null;
  return {
    id: "stories-plugin",
    title: "Ultra-Low-Request Stories",
    titleFa: "استوری‌های کم‌مصرف (بدون سرور)",
    description: "Personal Story Channel rings checked only on launch/manual refresh with 15-min hard cache TTL.",
    defaultEnabled: true,
    async mount(ctx) {
      if (options.fetchChannelStories) {
        service = new StoriesService({
          guard: ctx.guard,
          store: ctx.store,
          fetchChannelStories: options.fetchChannelStories,
        });
      }
      return () => { service = null; };
    },
    getService: () => service,
  };
}
