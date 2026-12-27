import test from "node:test";
import assert from "node:assert/strict";
import { LocalStore, sha256Hex } from "../packages/core-guard/src/index.js";
import {
  REACTION_MARKER,
  encodeInBandReaction,
  parseInBandReaction,
  aggregateInBandReactions,
  runSanitizationSelfTest,
  EdgeReactionsClient,
} from "../packages/plugins/reactions-plugin/src/index.js";
import worker from "../packages/edge-reactions/src/worker.js";

test("in-band reaction marker round-trips and rejects unsupported emojis", () => {
  const encoded = encodeInBandReaction("🔥");
  assert.ok(encoded.endsWith(REACTION_MARKER));
  assert.equal(parseInBandReaction(encoded), "🔥");
  assert.equal(parseInBandReaction("🔥"), null); // normal emoji reply without marker is NOT collapsed
  assert.throws(() => encodeInBandReaction("INVALID"));
});

test("aggregateInBandReactions collapses tagged replies, deduplicates per sender, and keeps normal replies intact", () => {
  const messages = [
    { id: "100", text: "سلام به همه", peerId: "1", isIncoming: true },
    { id: "101", replyToId: "100", text: encodeInBandReaction("❤️"), peerId: "2", isIncoming: true },
    { id: "102", replyToId: "100", text: encodeInBandReaction("❤️"), peerId: "2", isIncoming: true }, // duplicate sender
    { id: "103", replyToId: "100", text: encodeInBandReaction("❤️"), peerId: "self", isIncoming: false },
    { id: "104", replyToId: "100", text: encodeInBandReaction("👍"), peerId: "3", isIncoming: true },
    { id: "105", replyToId: "100", text: "👍", peerId: "4", isIncoming: true }, // untagged normal reply
  ];
  const { reactions, collapsedReplyIds } = aggregateInBandReactions(messages);
  assert.equal(collapsedReplyIds.size, 4);
  assert.equal(collapsedReplyIds.has("105"), false);
  const heart = reactions["100"].find((r) => r.emoji === "❤️");
  assert.equal(heart.count, 2);
  assert.equal(heart.mine, true);
  assert.equal(reactions["100"].find((r) => r.emoji === "👍").count, 1);
});

test("runSanitizationSelfTest runs once, caches preserved/stripped verdict", async () => {
  const store = new LocalStore({ forceMemory: true });
  let sendCount = 0;
  const r1 = await runSanitizationSelfTest({
    store,
    sendProbe: async (payload) => { sendCount += 1; return payload; },
    readProbe: async (echo) => echo,
  });
  assert.equal(r1.preservesMarker, true);
  assert.equal(r1.fromCache, false);

  const r2 = await runSanitizationSelfTest({
    store,
    sendProbe: async () => { sendCount += 1; return "👍"; },
    readProbe: async (echo) => echo,
  });
  assert.equal(r2.preservesMarker, true);
  assert.equal(r2.fromCache, true);
  assert.equal(sendCount, 1);

  // Forced re-test simulating server stripping invisible chars
  const r3 = await runSanitizationSelfTest({
    store,
    force: true,
    sendProbe: async () => "👍",
    readProbe: async () => "👍",
  });
  assert.equal(r3.preservesMarker, false);
});

test("EdgeReactionsClient sends zero plaintext hashes only and worker handles batch + toggle", async () => {
  const rows = [];
  const mockDB = {
    prepare(sql) {
      let bound = [];
      return {
        bind(...args) { bound = args; return this; },
        async run() {
          if (sql.startsWith("DELETE")) {
            const idx = rows.findIndex(
              (r) => r.chat_hash === bound[0] && r.message_id === bound[1] && r.emoji === bound[2] && r.user_hash === bound[3]
            );
            if (idx >= 0) { rows.splice(idx, 1); return { meta: { changes: 1 } }; }
            return { meta: { changes: 0 } };
          }
          if (sql.startsWith("INSERT")) {
            rows.push({ chat_hash: bound[0], message_id: bound[1], emoji: bound[2], user_hash: bound[3], created_at: bound[4] });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          const [userHash, chatHash, ...ids] = bound;
          const map = new Map();
          for (const r of rows) {
            if (r.chat_hash !== chatHash || !ids.includes(r.message_id)) continue;
            const k = `${r.message_id}:${r.emoji}`;
            const cur = map.get(k) ?? { message_id: r.message_id, emoji: r.emoji, cnt: 0, mine: 0 };
            cur.cnt += 1;
            if (r.user_hash === userHash) cur.mine = 1;
            map.set(k, cur);
          }
          return { results: [...map.values()] };
        },
      };
    },
  };

  let capturedBody = "";
  const client = new EdgeReactionsClient({
    provider: "cloudflare",
    endpoint: "https://reactions.example.ir",
    salt: "test-salt",
    fetchImpl: async (url, init) => {
      capturedBody = init?.body ?? "";
      return worker.fetch(new Request(url, { ...init, headers: { Origin: "https://web.eitaa.com", ...(init?.headers ?? {}) } }), { DB: mockDB });
    },
  });

  const t1 = await client.toggle("@secret_chat_name", "501", "🔥", "user_ali");
  assert.equal(t1.active, true);
  assert.equal(capturedBody.includes("secret_chat_name"), false);
  assert.equal(capturedBody.includes("user_ali"), false);

  const batch = await client.fetchBatch("@secret_chat_name", ["501", "502"], "user_ali");
  assert.deepEqual(batch["501"], [{ emoji: "🔥", count: 1, mine: true }]);

  const t2 = await client.toggle("@secret_chat_name", "501", "🔥", "user_ali");
  assert.equal(t2.active, false);

  // Worker rejects raw plaintext chatHash
  const badRes = await worker.fetch(
    new Request("https://reactions.example.ir/v1/reactions/toggle", {
      method: "POST",
      body: JSON.stringify({ chatHash: "plaintext-chat", messageId: "1", emoji: "🔥", userHash: await sha256Hex("u") }),
    }),
    { DB: mockDB }
  );
  assert.equal(badRes.status, 400);

  // Worker rejects batch > 90 IDs (D1 bind param safety)
  const overRes = await worker.fetch(
    new Request("https://reactions.example.ir/v1/reactions/batch", {
      method: "POST",
      body: JSON.stringify({
        chatHash: await sha256Hex("c"),
        userHash: await sha256Hex("u"),
        messageIds: Array.from({ length: 91 }, (_, i) => String(i + 1)),
      }),
    }),
    { DB: mockDB }
  );
  assert.equal(overRes.status, 400);
});
