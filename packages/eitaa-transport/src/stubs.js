/**
 * استاب‌های تمیز برای قابلیت‌های نامرتبط تلگرام در `telegram-tt`
 * تا هیچ درخواست شبکه‌ای به سرورهای تلگرام، TON یا سرویس‌های پرداخت ارسال نشود
 * و نیازی به حذف فایل‌های داخل `vendor/telegram-tt/` نباشد.
 */

export const DISABLED_TELEGRAM_METHODS = Object.freeze({
  // Wallet / TON / Stars / Payments / Fragment
  fetchWalletState: async () => undefined,
  fetchWalletTransactions: async () => [],
  fetchStarsStatus: async () => undefined,
  fetchStarGifts: async () => undefined,
  fetchFragment: async () => undefined,
  fetchPaymentForm: async () => undefined,
  sendPaymentForm: async () => undefined,
  initTonConnect: async () => undefined,
  connectTonWallet: async () => undefined,
  // Bots / Business / Boosts / Statistics
  fetchBotCommands: async () => [],
  fetchBotMenuButton: async () => undefined,
  fetchStats: async () => undefined,
  fetchBroadcastStats: async () => undefined,
  // Auth Telegram-only paths (لاگین فقط در WebView/تب رسمی web.eitaa.com انجام می‌شود)
  provideAuthPhoneNumber: async () => undefined,
  provideAuthCode: async () => undefined,
  provideAuthPassword: async () => undefined,
  provideAuthRegistration: async () => undefined,
  restartAuthWithQr: async () => undefined,
  restartAuthWithPasskey: async () => undefined,
  cancelWebTokenAuthorization: async () => undefined,
  // Push / MTProto sync helpers
  registerDevice: async () => true,
  unregisterDevice: async () => true,
  setForceHttpTransport: async () => undefined,
  setAllowHttpTransport: async () => undefined,
  setShouldDebugExportedSenders: async () => undefined,
  requestChannelDifference: async () => undefined,
  repairFileReference: async () => undefined,
  fetchSimBindState: async () => undefined,
});

export function isDisabledMethod(name) {
  return Object.prototype.hasOwnProperty.call(DISABLED_TELEGRAM_METHODS, name);
}
