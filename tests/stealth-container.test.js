import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCrc32,
  wrapInPngCover,
  wrapInPdfCover,
  unwrapStealthContainer,
} from "../packages/plugins/secret-chat-enhancer/src/index.js";

function makeFakeCgpe(label = "hello-ciphergap") {
  const magic = new TextEncoder().encode("CGPE\x02");
  const body = new TextEncoder().encode(label);
  const out = new Uint8Array(magic.length + body.length);
  out.set(magic, 0);
  out.set(body, magic.length);
  return out;
}

test("Stealth PNG container preserves valid PNG header + IEND CRC32 and round-trips .cgpe bytes", () => {
  const cgpe = makeFakeCgpe("secret-photo-payload");
  const wrapped = wrapInPngCover(cgpe);
  assert.equal(wrapped.mimeType, "image/png");
  assert.equal(wrapped.extension, ".png");

  // تأیید صحت CRC32 چانک‌های تصویر پایه PNG (IHDR, IDAT, IEND)
  const view = new DataView(wrapped.container.buffer);
  let pos = 8; // پس از امضای PNG
  let sawIend = false;
  while (pos < wrapped.container.length && !sawIend) {
    const len = view.getUint32(pos, false);
    const type = new TextDecoder().decode(wrapped.container.subarray(pos + 4, pos + 8));
    const chunkData = wrapped.container.subarray(pos + 4, pos + 8 + len);
    const expectedCrc = view.getUint32(pos + 8 + len, false);
    assert.equal(computeCrc32(chunkData), expectedCrc, `CRC mismatch in PNG chunk ${type}`);
    if (type === "IEND") sawIend = true;
    pos += 12 + len;
  }
  assert.equal(sawIend, true);

  const extracted = unwrapStealthContainer(wrapped.container);
  assert.equal(extracted.coverFormat, "png");
  assert.deepEqual(extracted.cgpeBytes, cgpe);
});

test("Stealth PDF container produces valid PDF-1.4 cover with accurate startxref and round-trips .cgpe", () => {
  const cgpe = makeFakeCgpe("secret-doc-payload");
  const wrapped = wrapInPdfCover(cgpe);
  assert.equal(wrapped.mimeType, "application/pdf");
  assert.equal(wrapped.extension, ".pdf");

  const headerText = new TextDecoder().decode(wrapped.container.subarray(0, 512));
  const xrefPos = headerText.indexOf("xref\n");
  const startxrefMatch = /startxref\n(\d+)\n%%EOF/.exec(headerText);
  assert.ok(xrefPos > 0);
  assert.ok(startxrefMatch);
  assert.equal(Number(startxrefMatch[1]), xrefPos, "PDF startxref offset must match actual xref byte position");

  const extracted = unwrapStealthContainer(wrapped.container);
  assert.equal(extracted.coverFormat, "pdf");
  assert.deepEqual(extracted.cgpeBytes, cgpe);
});

test("unwrapStealthContainer ignores normal PNG/PDF and detects corrupted/tampered stealth payloads", () => {
  const normalPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(unwrapStealthContainer(normalPng), null);

  const cgpe = makeFakeCgpe("tamper-check");
  const wrapped = wrapInPngCover(cgpe);
  const tampered = new Uint8Array(wrapped.container);
  tampered[tampered.length - 8] ^= 0xff; // خراب کردن یک بایت از payload
  assert.throws(() => unwrapStealthContainer(tampered), /CRC32/);

  assert.throws(() => wrapInPngCover(new Uint8Array([1, 2, 3, 4])), /CGPE/);
});
