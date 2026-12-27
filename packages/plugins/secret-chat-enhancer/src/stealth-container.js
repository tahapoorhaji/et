/**
 * حالت مخفی اختیاری (Stealth Container — opt-in) برای فایل‌های رمزنگاری‌شده `.cgpe`.
 *
 * اصل سازگاری:
 *   - پیش‌فرض همیشه `.cgpe` استاندارد است (۱۰۰٪ سازگار با کاربران عادی CipherGap).
 *   - این لایه هیچ تغییری در رمزنگاری `vendor/ciphergap/` (ML-KEM-768 + P-256 / AES-256-GCM)
 *     ایجاد نمی‌کند؛ فقط بایت‌های خالص `.cgpe` را داخل یک ظرف ظاهراً عادی PNG (بعد از `IEND`)
 *     یا PDF (بعد از `%%EOF`) قرار می‌دهد.
 *   - حتماً باید به شکل Document / File (بدون فشرده‌سازی مجدد توسط ایتا) ارسال شود.
 *
 * هشدار امنیتی: این قابلیت فقط دیده‌شدن سطحی را کاهش می‌دهد و جایگزین رمزنگاری نیست؛
 * تحلیل عمیق فایل می‌تواند داده پس از `IEND` / `%%EOF` یا حجم غیرعادی را تشخیص دهد.
 *
 * ساختار تریلر باینری:
 *   [cover PNG/PDF bytes][STLH1 (5B)][len u32 LE (4B)][crc32 u32 LE (4B)][cgpe bytes][1HLTS (5B)]
 */

export const STEALTH_MAGIC_START = new Uint8Array([0x53, 0x54, 0x4c, 0x48, 0x31]); // "STLH1"
export const STEALTH_MAGIC_END = new Uint8Array([0x31, 0x48, 0x4c, 0x54, 0x53]);   // "1HLTS"
export const STEALTH_TRAILER_OVERHEAD = 5 + 4 + 4 + 5; // 18 bytes
export const STEALTH_MAX_PAYLOAD_BYTES = 101 * 1024 * 1024;
export const STEALTH_MODE_PREF_KEY = "secret_chat:stealth_mode";

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CGPE_MAGIC = new Uint8Array([0x43, 0x47, 0x50, 0x45]); // "CGPE"
const PDF_HEADER = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"

// یک تصویر PNG واقعی و معتبر 1x1 شفاف (67 بایت استاندارد با CRC32 معتبر)
const DEFAULT_COVER_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54,
  0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

// تولید یک سند PDF 1.4 تک‌صفحه‌ای کاملاً معتبر با محاسبه دقیق آفست‌های byte برای xref و startxref
const DEFAULT_COVER_PDF_TEXT = (() => {
  const header = "%PDF-1.4\n";
  const obj1 = "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n";
  const obj2 = "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n";
  const obj3 = "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] >> endobj\n";
  const o1 = header.length;
  const o2 = o1 + obj1.length;
  const o3 = o2 + obj2.length;
  const xrefOffset = o3 + obj3.length;
  const pad = (n) => String(n).padStart(10, "0");
  return (
    header +
    obj1 +
    obj2 +
    obj3 +
    "xref\n" +
    "0 4\n" +
    "0000000000 65535 f \n" +
    `${pad(o1)} 00000 n \n` +
    `${pad(o2)} 00000 n \n` +
    `${pad(o3)} 00000 n \n` +
    "trailer << /Size 4 /Root 1 0 R >>\n" +
    "startxref\n" +
    `${xrefOffset}\n` +
    "%%EOF\n"
  );
})();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function bytesEqual(a, b, aOffset = 0) {
  if (a.length - aOffset < b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (a[aOffset + i] !== b[i]) return false;
  }
  return true;
}

function asUint8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError("Expected Uint8Array or ArrayBuffer.");
}

export function validateCgpePayload(bytes) {
  const data = asUint8(bytes);
  if (data.length < 4 || !bytesEqual(data, CGPE_MAGIC, 0)) {
    throw new Error("ورودی حالت مخفی باید یک فایل رمزنگاری‌شده معتبر CGPE باشد.");
  }
  if (data.length > STEALTH_MAX_PAYLOAD_BYTES) {
    throw new Error("حجم فایل رمزنگاری‌شده از سقف مجاز ۱۰۱ مگابایت بیشتر است.");
  }
  return data;
}

function buildStealthContainer(coverBytes, cgpeBytes) {
  const payload = validateCgpePayload(cgpeBytes);
  const crc = computeCrc32(payload);
  const out = new Uint8Array(coverBytes.length + STEALTH_TRAILER_OVERHEAD + payload.length);
  let offset = 0;

  out.set(coverBytes, offset);
  offset += coverBytes.length;

  out.set(STEALTH_MAGIC_START, offset);
  offset += STEALTH_MAGIC_START.length;

  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(offset, payload.length, true);
  offset += 4;
  view.setUint32(offset, crc, true);
  offset += 4;

  out.set(payload, offset);
  offset += payload.length;

  out.set(STEALTH_MAGIC_END, offset);
  return out;
}

/**
 * بسته‌بندی فایل `.cgpe` پس از چانک `IEND` یک تصویر PNG معتبر.
 */
export function wrapInPngCover(cgpeBytes, coverPngBytes = null) {
  const cover = coverPngBytes ? asUint8(coverPngBytes) : DEFAULT_COVER_PNG;
  if (cover.length < PNG_SIGNATURE.length || !bytesEqual(cover, PNG_SIGNATURE, 0)) {
    throw new Error("فایل کاور PNG معتبر نیست.");
  }
  return {
    container: buildStealthContainer(cover, cgpeBytes),
    mimeType: "image/png",
    extension: ".png",
  };
}

/**
 * بسته‌بندی فایل `.cgpe` پس از `%%EOF` یک سند PDF معتبر.
 */
export function wrapInPdfCover(cgpeBytes, coverPdfBytes = null) {
  const cover = coverPdfBytes
    ? asUint8(coverPdfBytes)
    : new TextEncoder().encode(DEFAULT_COVER_PDF_TEXT);
  if (cover.length < PDF_HEADER.length || !bytesEqual(cover, PDF_HEADER, 0)) {
    throw new Error("فایل کاور PDF معتبر نیست.");
  }
  return {
    container: buildStealthContainer(cover, cgpeBytes),
    mimeType: "application/pdf",
    extension: ".pdf",
  };
}

/**
 * استخراج بایت‌های خالص `.cgpe` از ظرف PNG/PDF مخفی.
 * اگر فایل یک PNG یا PDF عادی (بدون بسته `STLH1`) باشد، `null` برمی‌گرداند.
 * اگر بسته وجود داشته باشد اما CRC یا طول آن دستکاری/خراب شده باشد، خطا پرتاب می‌کند.
 */
export function unwrapStealthContainer(inputBytes) {
  const bytes = asUint8(inputBytes);
  if (bytes.length < STEALTH_TRAILER_OVERHEAD + CGPE_MAGIC.length) return null;

  // بررسی سریع ۵ بایت پایانی (بدون اسکن کل فایل)
  if (!bytesEqual(bytes, STEALTH_MAGIC_END, bytes.length - STEALTH_MAGIC_END.length)) {
    return null;
  }

  // پیدا کردن هدر STLH1 از انتهای فایل: طول دقیق در payloadLength ذخیره شده است.
  const endMarkerPos = bytes.length - STEALTH_MAGIC_END.length;
  const maxPayloadEnd = endMarkerPos;
  // چون طول در ابتدای هدر STLH1 است، آخرین رخداد STLH1 را در پنجره منطقی بررسی می‌کنیم
  for (let i = maxPayloadEnd - 1; i >= STEALTH_MAGIC_START.length; i--) {
    const startIdx = i - STEALTH_MAGIC_START.length;
    if (!bytesEqual(bytes, STEALTH_MAGIC_START, startIdx)) continue;
    if (startIdx + 13 > endMarkerPos) continue;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const payloadLen = view.getUint32(startIdx + 5, true);
    const expectedCrc = view.getUint32(startIdx + 9, true);
    const payloadStart = startIdx + 13;
    if (payloadStart + payloadLen !== endMarkerPos) continue;
    if (payloadLen > STEALTH_MAX_PAYLOAD_BYTES || payloadLen < CGPE_MAGIC.length) {
      throw new Error("طول بسته مخفی نامعتبر است.");
    }
    const payload = bytes.slice(payloadStart, payloadStart + payloadLen);
    if (!bytesEqual(payload, CGPE_MAGIC, 0)) {
      throw new Error("محتوای استخراج‌شده فایل معتبر CGPE نیست.");
    }
    const actualCrc = computeCrc32(payload);
    if (actualCrc !== expectedCrc) {
      throw new Error("فایل مخفی آسیب دیده یا توسط پیام‌رسان فشرده شده است (خطای CRC32).");
    }
    const coverFormat = bytesEqual(bytes, PNG_SIGNATURE, 0)
      ? "png"
      : bytesEqual(bytes, PDF_HEADER, 0)
        ? "pdf"
        : "unknown";
    return { coverFormat, cgpeBytes: payload };
  }

  throw new Error("فوتر حالت مخفی یافت شد اما ساختار STLH1 نامعتبر است.");
}
