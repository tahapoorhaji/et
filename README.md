# Eitaa Telegram Shell (Built on Zero-Touch CipherGap Core)

A modular, Persian-first (RTL), Telegram-grade enhancement shell & plugin client layered non-destructively on top of **Eitaa Web** (`https://web.eitaa.com`), using an unmodified, upstream-syncable mirror of [`alisharify7/CipherGap`](https://github.com/alisharify7/CipherGap) in `/vendor/ciphergap/`.

> **License Warning (Phase 0 Finding W1):** `alisharify7/CipherGap` is licensed under **AGPL-3.0** (`vendor/ciphergap/LICENSE`), **not MIT**. Only `noble-pq.js` and `qrcode.js` are MIT, and `jsQR.js` is Apache-2.0. Any distributed build must comply with AGPL-3.0.

## Key Documents
- [Security & Malware Audit (`PASS_WITH_WARNINGS`)](docs/SECURITY_AUDIT_CIPHERGAP.md)
- [Upstream Gap & Compatibility Analysis](docs/UPSTREAM_GAP_ANALYSIS.md)
- [Rate-Limit Budget & Passive-First Policy](docs/RATE_LIMIT_BUDGET.md)

## Repository Layout
- `vendor/ciphergap/` — Unmodified LF mirror of `alisharify7/CipherGap` (`main` @ `8ca9b981`, `android` reference @ `feff5b6c`), pinned in `upstream.lock.json`. **Never edit files directly here.**
- `patches/` — Optional numbered `.patch` files (`001-*.patch`); currently **0 patches required**.
- `scripts/security-diff-scan.mjs` & `scripts/sync-upstream.mjs` — Automated security diff scanner & upstream sync CLI.
- `.github/workflows/upstream-sync.yml` — Scheduled every **3 days** (`0 8 */3 * *`), runs security diff audit & opens a human-reviewed PR (never auto-merges).
- `packages/core-guard/` — `RateLimitGuard` (token bucket, jitter, circuit breaker), `LocalStore` (IndexedDB + TTL), `PluginManager`, SHA-256 hashing.
- `packages/upstream-bridge/` — Zero-touch Eitaa/CipherGap DOM event bridge & Blob cache reader.
- `packages/ui-telegram/` — RTL `Vazirmatn` design tokens, glass sheets, swipe-to-reply, ad-clean stylesheet.
- `packages/plugins/` — Isolated plugins: `cloud-sync-plugin`, `reactions-plugin`, `comments-plugin`, `stories-plugin`, `voice-ai-plugin`, `secret-chat-enhancer`.
- `packages/edge-reactions/` — Cloudflare Workers + D1 primary backend + Supabase fallback SQL (zero plaintext).
- `apps/extension/` & `apps/android/` — Chrome/Firefox MV3 extension packager & hardened Android WebView shell (removes `AndroidUpdateInstaller`/`REQUEST_INSTALL_PACKAGES`, adds explicit AES-256 Keystore + `FLAG_SECURE`).

## Commands
```sh
npm test                       # Run full Node unit test suite (no npm install required)
npm run sync:check             # Check upstream CipherGap + run security diff audit
npm run build:extension:chrome # Build dist/eitaa-shell-0.1.0-chrome.zip
npm run build:extension:firefox# Build dist/eitaa-shell-0.1.0-firefox.zip
npm run build:android:assets   # Prepare hardened Android WebView assets
```

## Explicitly Out of Scope
- Ghost Mode / hiding read receipts
- Anti-Delete message logging
- Scheduled Messages / Send-When-Online
- Custom VoIP calling (uses Eitaa native calls)
