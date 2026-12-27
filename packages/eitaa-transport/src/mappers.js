/**
 * مبدل‌های داده ایتا به ساختارهای نرمال‌شده `Ajaxy/telegram-tt` (`src/api/types/`).
 * تمام عملیات بدون نیاز به GramJS یا اتصال به سرورهای تلگرام انجام می‌شود.
 */

export function mapEitaaUserToApiUser(raw = {}) {
  const id = String(raw.id ?? raw.peerId ?? "0");
  const fullName = String(raw.name ?? raw.title ?? "").trim();
  const parts = fullName.split(/\s+/).filter(Boolean);
  return {
    id,
    isSelf: Boolean(raw.isSelf),
    isVerified: Boolean(raw.isVerified),
    type: raw.isBot ? "userTypeBot" : "userTypeRegular",
    firstName: raw.firstName ?? parts[0] ?? id,
    lastName: raw.lastName ?? (parts.length > 1 ? parts.slice(1).join(" ") : undefined),
    usernames: raw.username
      ? [{ username: String(raw.username).replace(/^@/, ""), isActive: true, isEditable: false }]
      : undefined,
    hasVideoAvatar: false,
    accessHash: "0",
  };
}

export function mapEitaaChatToApiChat(raw = {}) {
  const id = String(raw.id ?? "0");
  const type = raw.type === "channel"
    ? "chatTypeChannel"
    : raw.type === "group" || raw.type === "supergroup" || id.startsWith("-")
      ? "chatTypeSuperGroup"
      : "chatTypePrivate";
  return {
    id,
    type,
    title: String(raw.title ?? raw.name ?? id),
    unreadCount: Number(raw.unreadCount ?? 0) || 0,
    unreadMentionsCount: 0,
    unreadReactionsCount: 0,
    isMin: false,
    isRestricted: false,
    isNotJoined: false,
    isMuted: Boolean(raw.isMuted),
    accessHash: "0",
    lastReadInboxMessageId: Number(raw.lastReadInboxMessageId ?? 0) || undefined,
    lastReadOutboxMessageId: Number(raw.lastReadOutboxMessageId ?? 0) || undefined,
    isSecretChat: Boolean(raw.isSecretChat),
    // متادیتای اختیاری برای نمایش نشانگر امن CipherGap در UI
    eitaaMeta: {
      username: raw.username ?? null,
      lastMessagePreview: raw.lastMessagePreview ?? "",
      lastMessageDate: Number(raw.lastMessageDate ?? 0) || 0,
    },
  };
}

export function mapEitaaMessageToApiMessage(raw = {}, fallbackChatId = "0") {
  const id = Number(raw.id ?? raw.mid ?? 0);
  const chatId = String(raw.chatId ?? raw.peerId ?? fallbackChatId);
  const dateSeconds = raw.timestampMs
    ? Math.floor(Number(raw.timestampMs) / 1000)
    : Number(raw.date ?? Math.floor(Date.now() / 1000));
  const text = String(raw.text ?? "");

  const message = {
    id,
    chatId,
    senderId: raw.senderId ? String(raw.senderId) : (raw.isIncoming ? chatId : "self"),
    isOutgoing: raw.isOutgoing !== undefined ? Boolean(raw.isOutgoing) : !raw.isIncoming,
    date: Number.isFinite(dateSeconds) ? dateSeconds : 0,
    content: {
      text: {
        text,
        entities: Array.isArray(raw.entities) ? raw.entities : [],
      },
    },
  };

  if (raw.replyToId) {
    message.replyInfo = {
      type: "message",
      replyToMsgId: Number(raw.replyToId) || 0,
    };
  }

  if (raw.docId || raw.fileName) {
    message.content.document = {
      id: String(raw.docId ?? `doc_${id}`),
      fileName: String(raw.fileName ?? "attachment"),
      size: Number(raw.fileSize ?? 0) || 0,
      mimeType: String(raw.mimeType ?? "application/octet-stream"),
      mediaType: "document",
    };
  }

  if (raw.isCipherGap || raw.isDecrypted || raw.trustState) {
    message.eitaaSecurity = {
      isCipherGap: Boolean(raw.isCipherGap),
      isDecrypted: Boolean(raw.isDecrypted),
      trustState: raw.trustState ?? "none",
      stealthMode: raw.stealthMode ?? null,
    };
  }

  return message;
}

export function makeApiUpdate(type, payload = {}) {
  return {
    "@type": type,
    ...payload,
  };
}
