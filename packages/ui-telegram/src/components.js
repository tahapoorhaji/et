/**
 * Reusable Telegram-grade RTL UI primitives (zero innerHTML, accessible).
 */
import { createIcon } from "./icons.js";

export function applyTheme(theme = "dark", doc = globalThis.document) {
  if (!doc?.documentElement) return;
  const resolved = theme === "light" ? "light" : "dark";
  doc.documentElement.dataset.esShell = "true";
  doc.documentElement.dataset.esTheme = resolved;
}

export function setAdCleanMode(enabled, doc = globalThis.document) {
  if (!doc?.documentElement) return;
  doc.documentElement.dataset.esAdClean = enabled ? "true" : "false";
}

export function showToast(message, tone = "info", durationMs = 3500, doc = globalThis.document) {
  if (!doc?.body) return null;
  doc.querySelector(".es-toast")?.remove();
  const el = doc.createElement("div");
  el.className = "es-toast";
  el.dataset.tone = tone;
  el.setAttribute("role", tone === "error" ? "alert" : "status");
  el.textContent = String(message);
  doc.body.append(el);
  setTimeout(() => el.remove(), durationMs);
  return el;
}

export function createBottomSheet({ title, content, onClose, doc = globalThis.document }) {
  const backdrop = doc.createElement("div");
  backdrop.className = "es-sheet-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");

  const sheet = doc.createElement("div");
  sheet.className = "es-sheet";

  const handle = doc.createElement("div");
  handle.className = "es-sheet__handle";

  const header = doc.createElement("header");
  header.className = "es-sheet__header";
  const heading = doc.createElement("h2");
  heading.className = "es-sheet__title";
  heading.textContent = title;
  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "es-icon-btn";
  closeBtn.setAttribute("aria-label", "بستن");
  closeBtn.append(createIcon("close", 18));

  const body = doc.createElement("div");
  body.className = "es-sheet__body";
  if (content) body.append(content);

  const close = () => {
    backdrop.remove();
    doc.removeEventListener("keydown", onKey);
    onClose?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };

  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  doc.addEventListener("keydown", onKey);

  header.append(heading, closeBtn);
  sheet.append(handle, header, body);
  backdrop.append(sheet);
  doc.body.append(backdrop);
  closeBtn.focus();

  return { backdrop, sheet, body, close };
}

export function createContextMenu({ items, x, y, doc = globalThis.document }) {
  doc.querySelector(".es-context-menu")?.remove();
  const menu = doc.createElement("div");
  menu.className = "es-context-menu";
  menu.setAttribute("role", "menu");
  menu.style.left = `${Math.max(8, Math.min(x, (doc.defaultView?.innerWidth ?? 800) - 210))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, (doc.defaultView?.innerHeight ?? 600) - items.length * 42 - 20))}px`;

  const close = () => {
    menu.remove();
    doc.removeEventListener("click", onOutside, true);
  };
  const onOutside = (e) => { if (!menu.contains(e.target)) close(); };

  for (const item of items) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "es-context-menu__item";
    btn.setAttribute("role", "menuitem");
    if (item.icon) btn.append(createIcon(item.icon, 16));
    const label = doc.createElement("span");
    label.textContent = item.label;
    btn.append(label);
    btn.addEventListener("click", () => {
      close();
      item.onSelect?.();
    });
    menu.append(btn);
  }

  doc.body.append(menu);
  setTimeout(() => doc.addEventListener("click", onOutside, true), 0);
  return { menu, close };
}

/**
 * Smooth RTL Telegram swipe-to-reply gesture handler on a message row.
 */
export function attachSwipeReply(element, onReply, thresholdPx = 56) {
  let startX = null;
  let currentDelta = 0;

  const onDown = (e) => {
    startX = e.clientX ?? e.touches?.[0]?.clientX ?? null;
    currentDelta = 0;
  };
  const onMove = (e) => {
    if (startX === null) return;
    const x = e.clientX ?? e.touches?.[0]?.clientX ?? startX;
    // Allow left-ward drag in RTL messages (negative delta, clamped to -84px)
    currentDelta = Math.max(-84, Math.min(0, x - startX));
    element.style.transition = "none";
    element.style.transform = `translateX(${currentDelta}px)`;
  };
  const onUp = () => {
    if (startX === null) return;
    const triggered = Math.abs(currentDelta) >= thresholdPx;
    element.style.transition = "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)";
    element.style.transform = "";
    startX = null;
    currentDelta = 0;
    if (triggered) onReply?.();
  };

  element.addEventListener("pointerdown", onDown, { passive: true });
  element.addEventListener("pointermove", onMove, { passive: true });
  element.addEventListener("pointerup", onUp, { passive: true });
  element.addEventListener("pointercancel", onUp, { passive: true });

  return () => {
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("pointermove", onMove);
    element.removeEventListener("pointerup", onUp);
    element.removeEventListener("pointercancel", onUp);
  };
}

export function mountRateLimitBadge(guard, doc = globalThis.document) {
  const badge = doc.createElement("div");
  badge.className = "es-guard-badge";
  badge.hidden = true;
  doc.body.append(badge);

  const render = (state) => {
    if (state.paused) {
      badge.hidden = false;
      badge.textContent = "محدودکنندهٔ درخواست متوقف شده است";
    } else if (state.circuitState === "open" && state.cooldownRemainingMs > 0) {
      badge.hidden = false;
      badge.textContent = `محدودیت موقت ایتا — ${Math.ceil(state.cooldownRemainingMs / 1000)} ثانیه تا ادامه`;
    } else {
      badge.hidden = true;
    }
  };
  render(guard.getState());
  const unsub = guard.onStateChange(render);
  return () => {
    unsub();
    badge.remove();
  };
}
