# Third-Party Notices & License Compliance

This repository combines multiple open-source components under explicit directory isolation (`vendor/`) so upstream security updates remain cleanly syncable.

> **Combined Distribution License:** **`AGPL-3.0-only`**  
> Under Section 13 of both **GNU GPL v3.0** and **GNU AGPL v3.0**, combining `GPL-3.0-or-later` (`Ajaxy/telegram-tt`) and `AGPL-3.0` (`alisharify7/CipherGap`) into a single distributed client (browser extension or Android APK) is permitted when the **entire combined work is distributed under `AGPL-3.0`**, with all original copyright notices and Corresponding Source provided.

---

## Components

| Component | Source / Pinned Revision | License | Modification Status |
| --- | --- | --- | --- |
| **CipherGap** | `https://github.com/alisharify7/CipherGap` (`main` @ `8ca9b981cf82a5fcdf3fce6ef74c27a1f30d3101`, `android` @ `feff5b6c83e08b032dd202e6b9eb0e7269d7b195`) | **AGPL-3.0** | Unmodified mirror in `vendor/ciphergap/` (full text in `vendor/ciphergap/LICENSE`) |
| **Telegram Web A (`telegram-tt`)** | `https://github.com/Ajaxy/telegram-tt` (`master` @ `205684bc643666f9b8897a705d88a4b00aa69532`, v13.0.8) | **GPL-3.0-or-later** | Unmodified checkout during CI build (never mutated directly) |
| **`@noble/post-quantum` 0.7.1, `@noble/curves` 2.4.0, `@noble/hashes` 2.4.0** (`noble-pq.js`) | Bundled inside `vendor/ciphergap/CipherGap/share/vendor/` | **MIT** | Unmodified (SHA-256 verified) |
| **`qrcode-generator` 2.0.4** (`qrcode.js`) | Bundled inside `vendor/ciphergap/CipherGap/share/vendor/` | **MIT** | Unmodified |
| **`jsQR` 1.4.0** (`jsQR.js`) | Bundled inside `vendor/ciphergap/CipherGap/share/vendor/` | **Apache-2.0** | Unmodified |
| **Vazirmatn & Inter Fonts** | Bundled locally inside `vendor/ciphergap/CipherGap/assets/fonts/` | **SIL OFL 1.1** | Unmodified |

## Independent Service Isolation

- `packages/edge-reactions/` is a standalone Cloudflare Workers + D1 (and optional Supabase) HTTP service that imports **no code** from `vendor/ciphergap/` or `vendor/telegram-tt/`.
