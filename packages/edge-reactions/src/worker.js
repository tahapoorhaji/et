/**
 * Cloudflare Worker + D1 Zero-Plaintext Reactions Backend (Primary for Iran custom domain).
 *
 * Accepts ONLY SHA-256 hashes `{ chatHash, messageId, emoji, userHash }`.
 * Routes:
 *   GET  /health
 *   POST /v1/reactions/batch   -> { chatHash, messageIds[], userHash }
 *   POST /v1/reactions/toggle  -> { chatHash, messageId, emoji, userHash }
 */

const HASH_RE = /^[a-f0-9]{64}$/;
const MSG_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_EMOJIS = new Set(["❤️", "👍", "😂", "🔥", "🎉", "👏", "😮", "😢", "🙏", "✨"]);

function corsHeaders(origin) {
  const allowed = origin === "https://web.eitaa.com" || origin?.startsWith("chrome-extension://") || origin?.startsWith("moz-extension://") || origin === "https://appassets.androidplatform.net";
  return {
    "Access-Control-Allow-Origin": allowed ? origin : "https://web.eitaa.com",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin),
    },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") ?? "";
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, mode: "zero-plaintext-d1" }, 200, origin);
    }

    if (request.method === "POST" && url.pathname === "/v1/reactions/batch") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, origin); }
      const { chatHash, messageIds, userHash } = body ?? {};
      if (!HASH_RE.test(chatHash) || !HASH_RE.test(userHash) || !Array.isArray(messageIds) || messageIds.length === 0 || messageIds.length > 90) {
        return json({ error: "Invalid batch request (max 90 messageIds)" }, 400, origin);
      }
      const cleanIds = messageIds.map(String).filter((id) => MSG_ID_RE.test(id));
      if (!cleanIds.length) return json({ counts: {} }, 200, origin);

      const placeholders = cleanIds.map(() => "?").join(",");
      const stmt = env.DB.prepare(
        `SELECT message_id, emoji, COUNT(*) AS cnt, MAX(CASE WHEN user_hash = ? THEN 1 ELSE 0 END) AS mine
           FROM reactions
          WHERE chat_hash = ? AND message_id IN (${placeholders})
          GROUP BY message_id, emoji`
      ).bind(userHash, chatHash, ...cleanIds);
      const { results } = await stmt.all();

      const counts = {};
      for (const row of results ?? []) {
        counts[row.message_id] ??= [];
        counts[row.message_id].push({ emoji: row.emoji, count: Number(row.cnt), mine: Boolean(row.mine) });
      }
      return json({ counts }, 200, origin);
    }

    if (request.method === "POST" && url.pathname === "/v1/reactions/toggle") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400, origin); }
      const { chatHash, messageId, emoji, userHash } = body ?? {};
      if (!HASH_RE.test(chatHash) || !HASH_RE.test(userHash) || !MSG_ID_RE.test(String(messageId)) || !ALLOWED_EMOJIS.has(emoji)) {
        return json({ error: "Invalid reaction payload" }, 400, origin);
      }
      const mid = String(messageId);
      const deleted = await env.DB.prepare(
        `DELETE FROM reactions WHERE chat_hash = ? AND message_id = ? AND emoji = ? AND user_hash = ?`
      ).bind(chatHash, mid, emoji, userHash).run();

      if ((deleted?.meta?.changes ?? 0) > 0) {
        return json({ active: false }, 200, origin);
      }
      await env.DB.prepare(
        `INSERT OR IGNORE INTO reactions (chat_hash, message_id, emoji, user_hash, created_at) VALUES (?, ?, ?, ?, ?)`
      ).bind(chatHash, mid, emoji, userHash, Date.now()).run();
      return json({ active: true }, 200, origin);
    }

    return json({ error: "Not found" }, 404, origin);
  },
};
