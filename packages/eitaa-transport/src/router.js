/**
 * مسیریاب اصلی فاز ۱ برای `Eitaa Transport Bridge`:
 * جایگزین تمام متدهای `callApi` و `callApiLocal` در `Ajaxy/telegram-tt`
 * همراه با عبور اجباری درخواست‌های پس‌زمینه از `RateLimitGuard`.
 */
import { RateLimitGuard } from "../../core-guard/src/rate-limit-guard.js";
import { LocalStore } from "../../core-guard/src/local-store.js";
import {
  mapEitaaChatToApiChat,
  mapEitaaMessageToApiMessage,
  mapEitaaUserToApiUser,
  makeApiUpdate,
} from "./mappers.js";
import { DISABLED_TELEGRAM_METHODS, isDisabledMethod } from "./stubs.js";
import { EitaaHostClient } from "./host-client.js";

const CHATS_CACHE_TTL_MS = 30_000;

export class EitaaTransportRouter {
  /**
   * @param {{
   *   hostClient?: EitaaHostClient,
   *   guard?: RateLimitGuard,
   *   store?: LocalStore,
   *   onUpdate?: (update: any) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.store = options.store ?? new LocalStore();
    this.guard = options.guard ?? new RateLimitGuard({ store: this.store });
    this.host = options.hostClient ?? new EitaaHostClient();
    this.onUpdate = options.onUpdate ?? null;
    this._unsubEvents = null;
    this._authorized = false;
    this._localDb = {
      chats: {},
      users: {},
      documents: {},
      stickerSets: {},
      photos: {},
      webDocuments: {},
      commonBoxState: {},
      channelPtsById: {},
    };
  }

  emitUpdate(update) {
    if (typeof this.onUpdate === "function") {
      this.onUpdate(update);
    }
  }

  async init(onUpdate) {
    this.onUpdate = onUpdate;
    this._unsubEvents?.();
    this._unsubEvents = this.host.onEvent((event) => this._handleHostEvent(event));

    this.emitUpdate(makeApiUpdate("updateApiReady"));
    this.emitUpdate(makeApiUpdate("updateConnectionState", { connectionState: "connectionStateConnecting" }));

    try {
      const state = await this.host.request("get_auth_state");
      this._applyAuthState(Boolean(state?.authenticated));
    } catch {
      // اگر نشست هنوز آماده نبود، وضعیت را در حالت انتظار لاگین نگه می‌داریم.
      this._applyAuthState(false);
    }
    return true;
  }

  _applyAuthState(authenticated) {
    this._authorized = authenticated;
    if (authenticated) {
      this.emitUpdate(makeApiUpdate("updateConnectionState", { connectionState: "connectionStateReady" }));
      this.emitUpdate(makeApiUpdate("updateAuthorizationState", {
        authorizationState: "authorizationStateReady",
      }));
    } else {
      this.emitUpdate(makeApiUpdate("updateAuthorizationState", {
        authorizationState: "authorizationStateWaitPhoneNumber",
      }));
    }
  }

  _handleHostEvent(event) {
    if (event.event === "auth_state") {
      this._applyAuthState(Boolean(event.authenticated));
      return;
    }
    if (event.event === "new_message" && event.message) {
      const chatId = String(event.chatId ?? event.message.chatId ?? "0");
      const msg = mapEitaaMessageToApiMessage(event.message, chatId);
      this.emitUpdate(makeApiUpdate("updateNewMessage", {
        id: msg.id,
        chatId,
        message: msg,
        shouldForceReply: false,
      }));
      return;
    }
    if (event.event === "chats_updated" && Array.isArray(event.chats)) {
      const chats = event.chats.map(mapEitaaChatToApiChat);
      for (const c of chats) this._localDb.chats[c.id] = c;
      this.emitUpdate(makeApiUpdate("updateChats", { chats }));
    }
  }

  async call(methodName, ...args) {
    if (isDisabledMethod(methodName)) {
      return DISABLED_TELEGRAM_METHODS[methodName](...args);
    }

    switch (methodName) {
      case "fetchCurrentUser": {
        const res = await this.guard.schedule(() => this.host.request("get_current_user"), {
          priority: "background",
          label: "eitaa:currentUser",
        });
        const user = mapEitaaUserToApiUser({ ...(res ?? { id: "self", name: "کاربر ایتا" }), isSelf: true });
        this._localDb.users[user.id] = user;
        this.emitUpdate(makeApiUpdate("updateCurrentUser", { currentUser: user }));
        return { user, userFullInfo: { bio: res?.bio ?? "" } };
      }

      case "fetchChats": {
        const { value } = await this.guard.getOrFetchCached({
          cacheKey: "eitaa:chats",
          ttlMs: CHATS_CACHE_TTL_MS,
          priority: "background",
          label: "eitaa:fetchChats",
          allowStaleOnOpen: true,
          fn: () => this.host.request("fetch_chats", { limit: args[0]?.limit ?? 50 }),
        });
        const rawChats = Array.isArray(value?.chats) ? value.chats : [];
        const chats = rawChats.map(mapEitaaChatToApiChat);
        const users = rawChats
          .filter((c) => c.type !== "channel" && !String(c.id).startsWith("-"))
          .map(mapEitaaUserToApiUser);
        for (const c of chats) this._localDb.chats[c.id] = c;
        for (const u of users) this._localDb.users[u.id] = u;
        return {
          chatIds: chats.map((c) => c.id),
          chats,
          users,
          totalChatCount: chats.length,
          lastMessageByChatId: Object.fromEntries(
            rawChats.map((c) => [String(c.id), mapEitaaMessageToApiMessage({
              id: c.lastMessageId ?? 0,
              chatId: c.id,
              text: c.lastMessagePreview ?? "",
              date: c.lastMessageDate ?? 0,
              isIncoming: true,
            })])
          ),
        };
      }

      case "fetchFullChat": {
        const chatId = String(args[0]?.id ?? args[0] ?? "");
        const res = await this.guard.schedule(() => this.host.request("fetch_chat_info", { chatId }), {
          priority: "user",
          label: `eitaa:fullChat:${chatId}`,
        });
        return {
          fullInfo: {
            about: res?.bio ?? "",
            membersCount: Number(res?.membersCount ?? 0) || undefined,
            linkedChatId: res?.linkedChatId ?? undefined,
          },
          users: [],
          chats: [],
        };
      }

      case "fetchMessages": {
        const params = args[0] ?? {};
        const chatId = String(params.chat?.id ?? params.chatId ?? "");
        const res = await this.guard.schedule(
          () => this.host.request("fetch_messages", { chatId, limit: params.limit ?? 40, offsetId: params.offsetId }),
          { priority: "user", label: `eitaa:messages:${chatId}` }
        );
        const messages = (res?.messages ?? []).map((m) => mapEitaaMessageToApiMessage(m, chatId));
        return {
          messages,
          users: [],
          chats: [],
          repliesThreadInfos: [],
          count: messages.length,
        };
      }

      case "sendMessage": {
        const params = args[0] ?? {};
        const chatId = String(params.chat?.id ?? params.chatId ?? "");
        const text = String(params.text ?? "");
        const attachment = params.attachment ?? null;
        const stealthMode = params.stealthMode ?? null;

        const res = await this.guard.schedule(
          () => this.host.request(attachment ? "send_file" : "send_text", {
            chatId,
            text,
            replyToMsgId: params.replyInfo?.replyToMsgId ?? null,
            attachment,
            stealthMode,
          }),
          { priority: "user", label: `eitaa:send:${chatId}` }
        );
        const sent = mapEitaaMessageToApiMessage(
          { id: res?.messageId ?? Date.now(), chatId, text, isIncoming: false, date: Math.floor(Date.now() / 1000) },
          chatId
        );
        this.emitUpdate(makeApiUpdate("updateMessageSendSucceeded", {
          chatId,
          localId: sent.id,
          message: sent,
        }));
        return sent;
      }

      case "downloadMedia": {
        const params = args[0] ?? {};
        return this.guard.schedule(
          () => this.host.request("download_blob", { docId: params.docId ?? params.url, maxBytes: params.maxBytes }),
          { priority: "user", label: "eitaa:downloadMedia" }
        );
      }

      case "markMessageListRead": {
        // در فاز ۱ فقط وضعیت لوکال را تایید می‌کنیم؛ هیچ درخواست اضافی برای جلوگیری از throttle ارسال نمی‌شود.
        return true;
      }

      case "requestEitaaOverlay": {
        const mode = args[0]?.mode ?? "explore"; // login | explore | call
        return this.host.request("show_eitaa_overlay", { mode, target: args[0]?.target ?? null });
      }

      case "hideEitaaOverlay": {
        return this.host.request("hide_eitaa_overlay");
      }

      case "destroy":
      case "disconnect": {
        this._unsubEvents?.();
        this._unsubEvents = null;
        return true;
      }

      case "setLanguageCode":
      case "setOpenedChannelIds":
      case "abortChatRequests":
      case "abortRequestGroup": {
        return undefined;
      }

      default:
        // هر متد ناشناخته/فازهای بعدی به شکل امن undefined برمی‌گردد تا UI کرش نکند.
        return undefined;
    }
  }

  getLocalDb() {
    return this._localDb;
  }

  updateLocalDb(name, prop, value) {
    if (this._localDb[name]) this._localDb[name][prop] = value;
  }

  updateFullLocalDb(initial) {
    if (initial && typeof initial === "object") Object.assign(this._localDb, initial);
  }

  dispose() {
    this._unsubEvents?.();
    this._unsubEvents = null;
    this.host.dispose();
  }
}
