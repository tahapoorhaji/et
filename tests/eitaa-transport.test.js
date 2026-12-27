import test from "node:test";
import assert from "node:assert/strict";
import * as gramjsReplacement from "../packages/eitaa-transport/src/index.js";
import {
  EitaaHostClient,
  EitaaTransportRouter,
  mapEitaaChatToApiChat,
  mapEitaaMessageToApiMessage,
  mapEitaaUserToApiUser,
} from "../packages/eitaa-transport/src/index.js";
import { LocalStore, RateLimitGuard } from "../packages/core-guard/src/index.js";

test("eitaa-transport exports all 13 required telegram-tt src/api/gramjs/index.ts symbols", () => {
  const required = [
    "initApi",
    "prepareApiWorker",
    "closeApi",
    "reconnectApi",
    "callApi",
    "cancelApiProgress",
    "cancelApiProgressMaster",
    "callApiLocal",
    "handleMethodCallback",
    "handleMethodResponse",
    "updateFullLocalDb",
    "updateLocalDb",
    "setShouldEnableDebugLog",
  ];
  for (const fn of required) {
    assert.equal(typeof gramjsReplacement[fn], "function", `Missing export: ${fn}`);
  }
});

test("mappers normalize Eitaa chats, users, and CipherGap-decrypted messages into telegram-tt shapes", () => {
  const user = mapEitaaUserToApiUser({ id: "42", name: "علی رضایی", username: "@ali_r" });
  assert.equal(user.firstName, "علی");
  assert.equal(user.lastName, "رضایی");
  assert.equal(user.usernames[0].username, "ali_r");

  const chat = mapEitaaChatToApiChat({ id: "-10055", title: "کانال خبری", type: "channel", unreadCount: 3 });
  assert.equal(chat.type, "chatTypeChannel");
  assert.equal(chat.unreadCount, 3);

  const msg = mapEitaaMessageToApiMessage({
    id: 901,
    peerId: "42",
    timestampMs: 1700000000000,
    isIncoming: true,
    text: "پیام رمزگشایی‌شده",
    replyToId: "900",
    docId: "7788",
    fileName: "secret.cgpe",
    isCipherGap: true,
    isDecrypted: true,
    trustState: "verified",
  });
  assert.equal(msg.content.text.text, "پیام رمزگشایی‌شده");
  assert.equal(msg.replyInfo.replyToMsgId, 900);
  assert.equal(msg.content.document.id, "7788");
  assert.equal(msg.eitaaSecurity.trustState, "verified");
});

test("EitaaTransportRouter handles auth lifecycle, fetchChats, sendMessage, stubs, and overlay commands", async () => {
  const updates = [];
  const sentOps = [];
  const eventHandlers = new Set();

  const adapter = {
    async request(op, payload) {
      sentOps.push([op, payload]);
      if (op === "get_auth_state") return { authenticated: false };
      if (op === "fetch_chats") {
        return {
          chats: [{ id: "10", title: "دوست", type: "private", unreadCount: 1, lastMessagePreview: "سلام" }],
        };
      }
      if (op === "fetch_messages") {
        return { messages: [{ id: 1, peerId: "10", text: "درود", isIncoming: true, date: 1700000000 }] };
      }
      if (op === "send_text") return { messageId: 99 };
      if (op === "show_eitaa_overlay") return { ok: true };
      return null;
    },
    onEvent(cb) {
      eventHandlers.add(cb);
      return () => eventHandlers.delete(cb);
    },
  };

  const store = new LocalStore({ forceMemory: true });
  const guard = new RateLimitGuard({ store, sleep: async () => {} });
  const hostClient = new EitaaHostClient({ adapter });
  const router = new EitaaTransportRouter({ hostClient, guard, store });

  await router.init((u) => updates.push(u));
  assert.equal(updates.some((u) => u["@type"] === "updateApiReady"), true);
  assert.equal(updates.some((u) => u.authorizationState === "authorizationStateWaitPhoneNumber"), true);

  // شبیه‌سازی لاگین شدن کاربر در WebView مخفی ایتا
  for (const cb of eventHandlers) cb({ type: "event", event: "auth_state", authenticated: true });
  assert.equal(updates.some((u) => u.authorizationState === "authorizationStateReady"), true);

  // Stubهای کیف‌پول و پرداخت هیچ درخواستی به نشست ایتا نمی‌فرستند
  const opsBeforeStub = sentOps.length;
  assert.equal(await router.call("fetchWalletState"), undefined);
  assert.deepEqual(await router.call("fetchWalletTransactions"), []);
  assert.equal(sentOps.length, opsBeforeStub);

  // لیست چت + ارسال پیام + باز کردن اکسپلور
  const chatsRes = await router.call("fetchChats", { limit: 20 });
  assert.equal(chatsRes.chatIds[0], "10");
  const msgsRes = await router.call("fetchMessages", { chat: { id: "10" }, limit: 10 });
  assert.equal(msgsRes.messages[0].content.text.text, "درود");
  const sent = await router.call("sendMessage", { chat: { id: "10" }, text: "سلام!" });
  assert.equal(sent.id, 99);
  assert.equal(updates.some((u) => u["@type"] === "updateMessageSendSucceeded"), true);

  await router.call("requestEitaaOverlay", { mode: "explore" });
  assert.equal(sentOps.at(-1)[0], "show_eitaa_overlay");
  assert.equal(sentOps.at(-1)[1].mode, "explore");

  router.dispose();
});
