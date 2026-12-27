/**
 * Mirror of audited semantic selectors from vendor/ciphergap/CipherGap/content/eitaa.js
 * plus non-destructive CipherGap runtime markers and Eitaa Web ad-element selectors.
 * Kept strictly synchronized by scripts/sync-upstream.mjs bridgeContract checks.
 */

export const EITAA_CHAT_ID_REGEX = /^#(-?\d+|@[A-Za-z0-9_]+)(?:[/?]|$)/;

export const EITAA_SELECTORS = Object.freeze({
  columnCenter: "#column-center",
  chatList: "#column-left, .chatlist-container, [data-testid='chat-list']",
  chatInput: '#column-center [contenteditable="true"][enterkeyhint]',
  messageRow: "div[data-mid][data-peer-id][data-timestamp]",
  lifecycle: '[data-icon="attach"], [data-icon="send"], input[type="file"]',
  attachIcon: '[data-icon="attach"]',
  sendIcon: '[data-icon="send"]',
  documentIcon: '[data-icon="document"]',
  docIdAttr: "data-doc-id",
  docIdSelector: "[data-doc-id]",
  replyPreview: '[data-reply-to-mid], .reply, .reply-wrapper',
  channelBio: '.profile-subtitle, .chat-info .bio, [data-testid="chat-bio"]',
  cacheName: "cachedFiles",
  cgpeMagic: "CGPE",
});

export const CIPHERGAP_MARKERS = Object.freeze({
  ui: "[data-ciphergap-ui]",
  toolbar: "#ciphergap-toolbar",
  statusButton: "#ciphergap-security-status",
  decryptedRow: '[data-ciphergap-decrypted="true"]',
  decryptedText: ".ciphergap-plaintext",
  messageView: '[data-ciphergap-ui="message"]',
  notice: "[data-ciphergap-message-notice]",
});

export const EITAA_AD_SELECTORS = Object.freeze([
  ".ads-active",
  ".ads-dialog-box",
  ".ads-container",
  ".sponsored-message",
  ".chatlist-ad",
  "[data-ad]",
  "[data-sponsored='true']",
]);
