# Upstream Gap & Compatibility Analysis (`CipherGap` v1.9.0 / Android 0.2.0 → Telegram-Grade Eitaa Shell)

- **Upstream Foundation:** `alisharify7/CipherGap` (`main` @ `8ca9b981`, `android` @ `feff5b6c`)
- **License Note:** Upstream is **AGPL-3.0** (`LICENSE`), NOT MIT. See `docs/SECURITY_AUDIT_CIPHERGAP.md` §Critical Legal Finding.
- **Compatibility Guarantee:** 100% wire compatibility with stock CipherGap users (`CGP|2`, `cg-hybrid-start:` / `cg-hybrid-ack:`, `.cgpe` v2, `CGS1` stickers, `cg-group-hybrid-*`, `.ciphergap` encrypted backups, `ciphergap-key:1:` offline QR codes).

---

## Matrix 1: Reused 100% As-Is from `vendor/ciphergap/` (Zero Edits)

| Capability | Upstream File(s) | Exact Contract / Selector Reused |
| --- | --- | --- |
| Eitaa Web chat detection (numeric IDs & `@username` hashes) | `CipherGap/content/eitaa.js:22` | `/^#(-?\d+|@[A-Za-z0-9_]+)(?:[/?]|$)/.exec(url.hash)?.[1]` |
| Stable non-CSS Eitaa DOM selectors | `CipherGap/content/eitaa.js:23-26,31-33,67-68` | `#column-center`, `[contenteditable="true"][enterkeyhint]`, `div[data-mid][data-peer-id][data-timestamp]`, `[data-doc-id]`, `[data-icon="attach"\|"send"\|"document"]` |
| Service Worker / encrypted-cache Blob bridge | `CipherGap/content/main_world_bridge.js:47-127`, `eitaa.js:69-85` | `caches.open("cachedFiles").match("/document_<id>")` + armed `HTMLIFrameElement.prototype.src` `/^\/d\/\d+$/` bounded `pageFetch` + `window.postMessage` transfer |
| ML-KEM-768 + P-256 hybrid exchange | `CipherGap/share/vendor/noble-pq.js`, `post_quantum.js`, `dh_crypto.js`, `content/key_exchange.js` | `cg-hybrid-start:`, `cg-hybrid-ack:`, 18-digit 60-bit SAS, 32-hex fingerprint, 15-min expiry, TOFU tracking |
| `CGP|2` messaging & daily forward-secrecy ratchet | `CipherGap/share/config.js`, `crypto.js`, `keyring.js`, `protocol.js` | `CGP\|2\|AESGCMHKDF\|<ts>\|<b64>`, UTC day ratchet `cgfs1:<epoch>:<chain>`, AAD header binding, self-destruct timers & burn-after-reading |
| Secure group E2EE with member removal & rotation | `CipherGap/share/group_protocol.js`, `content/group.js` | `cg-group-hybrid-{invite,join,key,rekey}`, up to 8 retained prior keys with retention-window ratcheting |
| `.cgpe` v2 encrypted files & inline `CGS1` stickers | `CipherGap/share/file_crypto.js`, `stickers.js`, `file_viewer.js` | Max 100 MB `.cgpe` container, 5 MB stickers, passive media allowlist (blocks SVG/HTML XSS) |
| Offline QR & `.ciphergap` encrypted backups | `CipherGap/share/key_transfer.js`, `popup/transfer.js`, `vendor/jsQR.js`, `vendor/qrcode.js` | `ciphergap-backup` v1 (PBKDF2-SHA256 250k + AES-256-GCM), `ciphergap-key:1:` QR transfer |
| In-memory / session MV3 App Lock Vault | `CipherGap/share/vault.js`, `background.js` | `AES-256-GCM` per-key wrapping in `chrome.storage.local`, session key in `chrome.storage.session`, 1-min auto-lock alarm |
| Persian/English translation & local fonts | `CipherGap/share/i18n.js`, `translations.js`, `assets/fonts/vazirmatn-*.woff2` | Local `Vazirmatn` + `Inter` OFL fonts, RTL attribute scoping |

---

## Matrix 2: Wrapped / Enhanced Non-Destructively (Via `packages/upstream-bridge` + Shell Layers)

| Upstream Area | Limitation in Stock CipherGap | Non-Destructive Enhancement Strategy |
| --- | --- | --- |
| Visual UI & Floating Toolbar (`chat_runtime.js:101-183`, `popup/style.css`, `share/chat_ui.css`) | Basic indigo/slate toolbar pill & browser popup; no cohesive Telegram shell, bottom sheets, or motion system. | Apply `packages/ui-telegram` CSS layer (`[data-ciphergap-ui]` overrides + Eitaa Web shell skin) and mount Telegram-styled Secret Chat header/drawer via `packages/upstream-bridge` events without editing `vendor/ciphergap/`. |
| Stealth / Notice Customization (`protocol.js:5-6`) | Always appends Persian install notice + GitHub URLs to outgoing `CGP\|2` packets. | **Preserve wire notice on send** so stock CipherGap recipients parse it identically; optionally collapse/compact the notice visually in our shell UI (`data-ciphergap-message-notice`) and warn users about metadata fingerprint. (Never strip on wire unless user explicitly opts into Shell-Only Mode — out of scope for default compat.) |
| Android WebView Security (`android/MainActivity.java`, `SecureStore.java`, `AndroidUpdateInstaller.java`) | Missing `FLAG_SECURE`; `SecureStore` omits `.setKeySize(256)`; auto-checks GitHub Releases API on launch (`REQUEST_INSTALL_PACKAGES`); `keyAllowed()` uses substring match. | Build our own `apps/android/` shell wrapping `vendor/ciphergap/CipherGap/` directly (no `AndroidUpdateInstaller`, no `REQUEST_INSTALL_PACKAGES`), with explicit `.setKeySize(256)`, strict `startsWith` key scoping, null-safe `Uri.parse`, and toggleable `FLAG_SECURE` controlled by `secret-chat-enhancer`. |
| Eitaa Runtime Event Exposure (`chat_runtime.js` is IIFE/global-script, no public plugin hook API) | CipherGap does not emit typed plugin events (`onChatOpen`, `onMessageRendered`, `onComposerReady`). | `packages/upstream-bridge` observes Eitaa's exact `eitaa.js` semantic selectors (`#column-center`, `div[data-mid][data-peer-id][data-timestamp]`, `hashchange`/`popstate`) + CipherGap DOM markers (`[data-ciphergap-ui]`, `data-ciphergap-decrypted`) and wraps `chat_send_message` / `caches.open("cachedFiles")` cleanly—requiring **zero patches** to `vendor/ciphergap/`. |
| Key-Exchange Countdown Timers (`chat_runtime.js:1931`, `group.js:509`) | Two 1s local UI timers run even when tab is hidden. | Documented as local-only (0 network calls); our new plugins strictly obey `RateLimitGuard` (zero polling). |

---

## Matrix 3: Missing from CipherGap — Built as Our Isolated Plugin Modules

| Module | Package | Responsibility | Rate-Limit Strategy |
| --- | --- | --- | --- |
| Anti-Rate-Limit Guard & Core | `packages/core-guard/` | `RateLimitGuard` (token bucket, random jitter, circuit breaker, 15-min TTL cache), IndexedDB store, Plugin Manager | Enforced gateway for all non-user-triggered requests |
| Telegram RTL UI & Ad-Clean Shell | `packages/ui-telegram/` | `Vazirmatn` typography, Telegram dark/light tokens, spring transitions, reply swipes, bottom sheets, context menus, optional ad-element hiding (`.ads-active`, `.ads-dialog-box`, `[data-ad]`) | 0 requests (pure CSS + local DOM) |
| Saved Messages Cloud DB | `packages/plugins/cloud-sync-plugin/` | Stores compressed JSON settings/theme/story subscriptions in a single pinned message in `Saved Messages` (deflatestream/gzip + base64url envelope) | Strict 30–60s dirty debounce; manual/launch read only |
| Parallel Reactions | `packages/plugins/reactions-plugin/` | Primary: **Cloudflare Workers + D1** (`packages/edge-reactions/`) with Supabase fallback (zero plaintext, `{ chatHash, messageId, emoji, userHash }`, 1 viewport batch fetch). Fallback: clean emoji reply with invisible marker tag verified by 1-time `Saved Messages` sanitization self-test | Batch viewport reads (cached); fallback writes are user-initiated only |
| Serverless Channel Comments | `packages/plugins/comments-plugin/` | Detects linked discussion group from channel bio (`💬 @group_username`) or manual mapping; renders Telegram "نظرات / Comments" bar; lazy threaded sheet | **0 auto requests**; loads only on explicit user click |
| Ultra-Low-Request Stories | `packages/plugins/stories-plugin/` | Publishes compressed size-capped media to personal Story Channel (+ 24h local cleanup helper); renders circular Story Ring above chat list | App launch / manual pull-to-refresh only; **15-min hard IndexedDB TTL per channel**, max concurrency = 1 |
| Dual Voice-to-Text + BYOK AI Studio | `packages/plugins/voice-ai-plugin/` | Keeps Eitaa native AI transcription + adds local offline STT adapter (`whisper.cpp` / Whisper WASM / `sherpa-onnx` Persian quantized) with Dual-View toggle + BYOK draft enhancer (Gemini API / OpenAI-compatible / local Ollama) | Local STT = 0 network; BYOK = user-clicked only |
| Secret Chat Enhancer | `packages/plugins/secret-chat-enhancer/` | Connects Telegram-styled Secret Chat header/badges/status drawer to CipherGap's audited state + Android `FLAG_SECURE` bridge toggle | 0 extra Eitaa requests |

---

## Explicitly Out of Scope (Confirmed Excluded)
- Ghost Mode / hiding read receipts
- Anti-Delete message logging
- Scheduled Messages / Send-When-Online
- Custom VoIP / Voice-Video Calling (retains Eitaa's native calls)
