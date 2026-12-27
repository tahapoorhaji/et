/**
 * Domain-separated SHA-256 helpers using WebCrypto (zero plaintext leakage).
 */

const textEncoder = new TextEncoder();

export async function sha256Bytes(input) {
  const bytes = input instanceof Uint8Array ? input : textEncoder.encode(String(input ?? ""));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(digest);
}

export async function sha256Hex(input) {
  const bytes = await sha256Bytes(input);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Domain-separated entity hash (e.g., chatHash, userHash) for Edge backends.
 */
export async function hashEntity(domain, value, salt = "") {
  const payload = `${String(domain)}\u0000${String(salt)}\u0000${String(value ?? "")}`;
  return sha256Hex(payload);
}

/**
 * CSPRNG float in [0, 1) without ever touching Math.random().
 */
export function secureRandomUnit() {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}
