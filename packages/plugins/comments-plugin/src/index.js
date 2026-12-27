/**
 * Serverless Channel Comments Plugin.
 *
 * - Detects linked discussion group IDs/usernames from channel bios
 *   (`💬 @group_username`, `نظرات: @group_username`, `comments: @group_username`)
 *   OR user-configured channel -> group mappings.
 * - ZERO automatic background requests. Comments load STRICTLY on user click,
 *   routed through RateLimitGuard with a 5-minute IndexedDB cache TTL.
 */
import { createBottomSheet, createIcon } from "../../../ui-telegram/src/index.js";

export const COMMENTS_CACHE_TTL_MS = 5 * 60 * 1_000;

const BIO_GROUP_PATTERN = /(?:💬|نظرات\s*:?|گفتگو\s*:?|comments?\s*:?)\s*@([A-Za-z0-9_]{4,64})/i;

export function detectLinkedGroup(bioText, channelId = null, manualMap = {}) {
  if (channelId && manualMap && typeof manualMap[channelId] === "string" && manualMap[channelId].trim()) {
    return manualMap[channelId].replace(/^@/, "").trim();
  }
  const match = BIO_GROUP_PATTERN.exec(String(bioText ?? ""));
  return match ? match[1] : null;
}

export class CommentsController {
  /**
   * @param {{
   *   guard: import('@eitaa-shell/core-guard').RateLimitGuard,
   *   store: import('@eitaa-shell/core-guard').LocalStore,
   *   fetchThreadReplies: (groupUsername: string, postId: string) => Promise<Array<{ id: string, author: string, text: string, timestampMs: number }>>,
   * }} deps
   */
  constructor({ guard, store, fetchThreadReplies }) {
    this.guard = guard;
    this.store = store;
    this.fetchThreadReplies = fetchThreadReplies;
  }

  /**
   * Lazy on-demand loader — MUST only be invoked by explicit user click.
   */
  async loadCommentsOnClick(groupUsername, postId) {
    const cleanGroup = String(groupUsername).replace(/^@/, "").trim();
    const cacheKey = `comments:${cleanGroup}:${postId}`;
    return this.guard.getOrFetchCached({
      cacheKey,
      ttlMs: COMMENTS_CACHE_TTL_MS,
      fn: () => this.fetchThreadReplies(cleanGroup, String(postId)),
      priority: "user",
      label: `comments:${cleanGroup}:${postId}`,
      allowStaleOnOpen: true,
    });
  }
}

export function renderCommentsBar(postElement, { countLabel, onClick }, doc = globalThis.document) {
  postElement.querySelector(".es-comments-bar")?.remove();
  const bar = doc.createElement("button");
  bar.type = "button";
  bar.className = "es-comments-bar";
  const left = doc.createElement("span");
  left.style.display = "inline-flex";
  left.style.alignItems = "center";
  left.style.gap = "6px";
  left.append(createIcon("comment", 16));
  const text = doc.createElement("span");
  text.textContent = countLabel ?? "نظرات";
  left.append(text);
  bar.append(left, createIcon("chevronLeft", 16));
  bar.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick?.();
  });
  postElement.append(bar);
  return bar;
}

export function openCommentsSheet({ title, replies, stale = false, doc = globalThis.document }) {
  const list = doc.createElement("div");
  list.style.display = "flex";
  list.style.flexDirection = "column";
  list.style.gap = "10px";

  if (stale) {
    const note = doc.createElement("small");
    note.style.color = "var(--tg-warning)";
    note.textContent = "نسخهٔ کش‌شده نمایش داده می‌شود (محدودیت موقت ایتا).";
    list.append(note);
  }

  if (!replies?.length) {
    const empty = doc.createElement("p");
    empty.style.color = "var(--tg-text-secondary)";
    empty.textContent = "هنوز نظری ثبت نشده است.";
    list.append(empty);
  } else {
    for (const r of replies) {
      const card = doc.createElement("div");
      card.style.padding = "10px 12px";
      card.style.borderRadius = "12px";
      card.style.background = "var(--tg-surface-elevated)";
      const author = doc.createElement("strong");
      author.style.display = "block";
      author.style.fontSize = "13px";
      author.style.color = "var(--tg-accent-strong)";
      author.textContent = r.author || "کاربر";
      const body = doc.createElement("p");
      body.style.margin = "4px 0 0";
      body.style.fontSize = "14px";
      body.textContent = r.text ?? "";
      card.append(author, body);
      list.append(card);
    }
  }
  return createBottomSheet({ title: title ?? "نظرات", content: list, doc });
}

export function createCommentsPlugin(options = {}) {
  let controller = null;
  return {
    id: "comments-plugin",
    title: "Serverless Channel Comments",
    titleFa: "نظرات کانال (بدون سرور)",
    description: "Links channels to discussion groups and lazily loads threaded replies strictly on click.",
    defaultEnabled: true,
    async mount(ctx) {
      if (options.fetchThreadReplies) {
        controller = new CommentsController({
          guard: ctx.guard,
          store: ctx.store,
          fetchThreadReplies: options.fetchThreadReplies,
        });
      }
      return () => { controller = null; };
    },
    getController: () => controller,
  };
}
