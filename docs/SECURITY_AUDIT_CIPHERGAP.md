# Security & Malware Audit Report: `alisharify7/CipherGap`

- **Audit Date:** 2026-12-27
- **Repository:** `https://github.com/alisharify7/CipherGap`
- **Inspected Commits / Branches:**
  - `main` @ `8ca9b981cf82a5fcdf3fce6ef74c27a1f30d3101` (tag `v1.9.0` @ `6985319`)
  - `android` @ `feff5b6c83e08b032dd202e6b9eb0e7269d7b195` (Android `0.2.0`, `CipherGap/` core byte-for-byte identical to `main`)
  - `firefox` @ `72a0f528873a644f8c10d2cb345b0974831cdc89` (diff vs `main`: only `CipherGap/manifest.json` + removed `.github/workflows/sync-android.yml`)
- **Audit Mode:** Static line-by-line review of all production code, manifests, build scripts, workflows, native Android Java classes, and vendored third-party library integrity hashes.
- **Stop-Gate Verdict:** **`PASS_WITH_WARNINGS`**

> **No critical malware, trojan, obfuscated payload, key exfiltration, or backdoor was found.**
> One **important licensing correction** (`AGPL-3.0`, not `MIT`) and several **medium/low hardening warnings** (most notably disabling the upstream GitHub Releases auto-updater in our derivative Android build and adding `FLAG_SECURE` + explicit 256-bit Keystore size) are documented below.

---

## Critical Legal / License Finding (Correction to Brief)

- **File:** `LICENSE` (lines 1–661)
- **Finding:** `alisharify7/CipherGap` is licensed under **GNU Affero General Public License v3.0 (AGPL-3.0)**, **not MIT**.
  - Only the vendored libraries inside `CipherGap/share/vendor/` are permissive:
    - `noble-pq.js` (`@noble/post-quantum@0.7.1`, `@noble/curves@2.4.0`, `@noble/hashes@2.4.0`): **MIT**
    - `qrcode.js` (`qrcode-generator@2.0.4`): **MIT**
    - `jsQR.js` (`jsQR@1.4.0`): **Apache-2.0**
- **Impact:** Any distributed extension or APK bundling `vendor/ciphergap/` must comply with AGPL-3.0 copyleft (providing Corresponding Source and appropriate legal notices under Sections 4–6 and Section 13), unless a separate commercial license is obtained from the copyright holder (`Ali Sharify`).

---

## Directory-by-Directory Audit Coverage

| Directory / File | Branch | Status | Summary of Findings |
| --- | --- | --- | --- |
| `.github/workflows/sync-android.yml` | `main` | Clean (Info) | Runs `node --test`, Python package tests, `./android/gradlew assembleDebug lintDebug`, syncs `CipherGap/` to `android` branch. Uses `actions/checkout@v6` tag (recommend SHA pinning in our own workflows). |
| `.github/workflows/sync-firefox.yml` | `main`, `android` | Clean (Info) | Runs Node tests, Chrome/Firefox builds, `web-ext@10.7.0 lint --warnings-as-errors`, syncs to `firefox` branch. |
| `CipherGap/manifest.json` | `main`, `android`, `firefox` | Clean | MV3. Minimal permissions: `storage`, `alarms`, `activeTab` (`+ clipboardWrite` on Firefox). Host permissions strictly scoped to the 5 messenger origins (`web.bale.ai`, `web.eitaa.com`, `web.telegram.org/a/*`, `web.rubika.ir`, `web.splus.ir`). No `cookies`, `tabs`, `webRequest`, `scripting`, `externally_connectable`, or `<all_urls>`. |
| `CipherGap/background.js` | `main`, `android` | Warning (W7) | Handles `open_ciphergap` popup fallback and in-memory/session app-lock vault key via `chrome.storage.session` + 1-min auto-lock alarm. Checks `sender.id !== chrome.runtime.id` (line 68). See W7 for content-script exposure blast radius. |
| `CipherGap/content/main_world_bridge.js` | `main`, `android` | Clean | Hooks `HTMLInputElement.prototype.click`, `URL.createObjectURL`, `HTMLAnchorElement.prototype.click`, and (on `web.eitaa.com` only) `HTMLIFrameElement.prototype.src`. Only transfers requested `.cgpe` ciphertext blobs to isolated world via `window.postMessage(..., location.origin, [bytes])`. `pageFetch` (line 11, 68) is strictly same-origin `/^\/d\/\d+$/` or `blob:<origin>/` with hard `maxBytes` (101 MB) and abort timer. |
| `CipherGap/content/eitaa.js` | `main`, `android` | Clean | Pure semantic selectors (`#column-center`, `div[data-mid][data-peer-id][data-timestamp]`, `[data-doc-id]`, `[data-icon="attach"|"send"|"document"]`). Reads `caches.open("cachedFiles").match("/document_" + id)` only for numeric IDs and `"CGPE"` magic bytes (lines 69–80). |
| `CipherGap/content/chat_runtime.js` | `main`, `android` | Info (W10) | 2,447 lines reviewed. Uses `textContent`/`replaceChildren`/DOM creation exclusively (zero `innerHTML`). Enforces chat-ID binding before async send/decrypt/upload. Contains two local-only 1s `setInterval` timers (lines 925, 1931) for countdown/expiry UI (0 network calls). |
| `CipherGap/content/key_exchange.js` | `main`, `android` | Warning (W12) | Ephemeral private keys stay in JS memory (never persisted). Uses `sessionStorage` only for public outgoing nonce (`ciphergap_outgoing_${storageKey}`, line 559). Enforces 15-min expiry and handled-nonce dedup. `onMessage` (line 954) omits redundant `sender.id` check. |
| `CipherGap/content/group.js` | `main`, `android` | Clean (Info) | Hybrid group invite/join/approve/rekey flow. Member removal issues fresh key to remaining members and retains up to 8 previous keys (subject to retention ratchet). Stores `memberSecret`/`privateJwk` in vault-wrapped storage (`__members`, `__groupsecret`). 1s local UI timer (line 509). |
| `CipherGap/content/storage.js`, `observer.js`, `messenger.js`, `content.js`, `utils.js`, `decrypt.js` | `main`, `android` | Clean | Minimal wrappers. `decrypt.js` is 0 bytes. `observer.js` avoids page-wide observer if adapter provides `observe_messages`. |
| `CipherGap/content/{bale,rubika,splus,telegram}.js` | `main`, `android` | Clean | Out of scope for Eitaa-only shell; scanned cleanly with zero network/DOM-XSS hits. |
| `CipherGap/share/{config,encoding,namespace,messenger_adapter}.js` | `main`, `android` | Warning (W6) | Central config & constants. Static PBKDF2 salt for typed passphrases (`config.js:24`). Cross-realm safe `ArrayBuffer` brand check (`encoding.js:60`). |
| `CipherGap/share/{crypto,keyring,post_quantum,dh_crypto,file_crypto,group_protocol,key_transfer,vault}.js` | `main`, `android` | Warning (W6) | Solid WebCrypto + `@noble/post-quantum` architecture. See Crypto Integrity section below. |
| `CipherGap/share/{chat_ui,exchange_ui,file_viewer,stickers,i18n,translations}.js` | `main`, `android` | Clean | Zero `innerHTML`. `file_viewer.js:183` explicitly blocks SVG/HTML active document previews (passive media MIME allowlist only). `stickers.js` stores `CGS1` header *inside* authenticated `.cgpe` payload. |
| `CipherGap/share/protocol.js` | `main`, `android` | Warning (W8) | Appends Persian installation notice + GitHub URLs to outgoing `CGP|2` packets (lines 5–6). ReDoS check on `CIPHERGAP_NOTICE_PATTERN` (lines 8–10): linear, bounded literals, no nested quantifiers. |
| `CipherGap/share/vendor/*` | `main`, `android` | Clean (W9) | `noble-pq.js` verified byte-for-byte in Git against README SHA-256 (see hashes below). `jsQR.js` and `qrcode.js` loaded only in trusted popup. Zero URLs/exfil calls. |
| `CipherGap/popup/{popup.html,popup.js,transfer.js,style.css}` | `main`, `android` | Clean | Theme preference stored in `localStorage` (`ciphergap_ui_theme` only). Zero keys in `localStorage`. Static author/support `<a href>` links (`popup.html:294,300,307`). Offline QR canvas rendering + `jsQR` decode. |
| `CipherGap/assets/*` | `main`, `android` | Clean | PNG icons, SVG logo, local `Inter` + `Vazirmatn` WOFF2 fonts with OFL license files. Zero remote font requests. |
| `tools/build_extension.py`, `tools/build_android_assets.py` | `main`, `android` | Clean | Deterministic ZIP packaging and asset bundling from `CipherGap/` source of truth. |
| `android/app/src/main/AndroidManifest.xml` | `android` | Warning (W2) | `allowBackup="false"`, `fullBackupContent="false"`, `dataExtractionRules` excludes all domains, `usesCleartextTraffic="false"`, non-exported `UpdateInstallReceiver`. Requests `REQUEST_INSTALL_PACKAGES` (line 4) solely for the self-updater. |
| `android/app/src/main/java/com/ciphergap/mobile/MainActivity.java` | `android` | Warnings (W2, W4, W5, W11) | Origin-scoped `WebViewCompat.addWebMessageListener` in isolated world `"ciphergap"` (no `addJavascriptInterface`!). `setAllowFileAccess(false)`, `setAllowContentAccess(false)`, `MIXED_CONTENT_NEVER_ALLOW`, `setAcceptThirdPartyCookies(false)`, `onReceivedSslError` cancels (line 223), camera strictly limited to `security` WebView QR scanner (line 240), `setWebContentsDebuggingEnabled(BuildConfig.DEBUG)` (line 75). |
| `android/app/src/main/java/com/ciphergap/mobile/SecureStore.java` | `android` | Warning (W3) | `AndroidKeyStore` AES/GCM/NoPadding (128-bit tag, 12-byte IV) stored in `MODE_PRIVATE` prefs. Omits `.setKeySize(256)` (line 25). |
| `android/app/src/main/java/com/ciphergap/mobile/{AndroidRelease,AndroidUpdateInstaller,UpdateInstallReceiver}.java` | `android` | Warning (W2) | Legitimate open-source self-updater. Strictly verifies `https`, allowed GitHub hosts, max 50 MB, exact SHA-256 digest from GitHub Releases API, exact package name, monotonically increasing `versionCode`, pinned release certificate fingerprint (`62eec94b...`), `USER_ACTION_REQUIRED`, explicit broadcast intent. Still phones GitHub API on startup (`MainActivity.java:90`) — disable in our derivative app. |
| `android/app/src/main/assets/*` | `android` | Clean | `host.js` bridges `cgNative` (`WebMessageListener`) to `chrome.storage`/`runtime`/`tabs` API. Syncs only `ciphergap_ui_theme` to `localStorage`. Static messenger icons (no remote hotlinks). |
| `android/gradle/wrapper/*` & `build.gradle` | `android` | Clean (W9) | Gradle `8.13` with `validateDistributionUrl=true` and `distributionSha256Sum=20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78`. AGP `8.13.2`, `androidx.webkit:webkit:1.17.1`. |

---

## 1. Exfiltration & Network Audit

Every network-capable call and external URL across production code:

### JavaScript / Extension (`main`, `firefox`, `android` shared assets)
| File:Line | Mechanism | Destination / Scope | Verifies Safe? |
| --- | --- | --- | --- |
| `CipherGap/content/main_world_bridge.js:11,68,122` | `window.fetch` | Armed same-origin Eitaa `/d/<digits>` download URLs and `blob:<origin>/` URLs only, bounded to `<= 101 MB`. | **YES** — transfers only ciphertext `.cgpe` bytes back to isolated world. |
| `CipherGap/content/eitaa.js:72` | Cache API (`caches.open("cachedFiles")`) | Local same-origin Cache Storage `/document_<digits>`. | **YES** — zero network requests. |
| `CipherGap/share/protocol.js:5-6` | Static string notice | `https://github.com/alisharify7/CipherGap`, `https://alisharify7.github.io/CipherGap/` | **YES** — text only (no fetch). |
| `CipherGap/popup/popup.html:294,300,307` | Static `<a href>` | GitHub, Pages, `ali-sharify.ir`, `coffeete.ir/alisharify7` | **YES** — user-clicked links only. |
| `android/app/src/main/assets/shell.js:14` | Static links | GitHub `android` tree, Releases, Pages | **YES** — user-clicked links only. |

- **`XMLHttpRequest`:** 0 hits
- **`WebSocket` / `EventSource`:** 0 hits
- **`navigator.sendBeacon`:** 0 hits
- **`RTCPeerConnection`:** 0 hits
- **Analytics / Telemetry SDKs:** 0 hits (word `analytics` appears only in privacy-statement copy)
- **Cookies (`document.cookie` / `chrome.cookies`):** 0 hits
- **Zero keys, plaintext messages, cookies, or session tokens leave the device.**

### Android Java (`android` branch)
| File:Line | Mechanism | Destination | Data Sent | Verifies Safe? |
| --- | --- | --- | --- | --- |
| `AndroidUpdateInstaller.java:30,37-38,98` | `HttpsURLConnection` | `https://api.github.com/repos/alisharify7/CipherGap/releases` | `Accept`, `User-Agent: CipherGap-Android/0.2.0` (invoked automatically at `MainActivity.java:90`) | **WARNING (W2)** — No secrets sent, but leaks app-launch timing/IP to GitHub. Disable/remove in our APK. |
| `AndroidUpdateInstaller.java:64-78` | `HttpsURLConnection` | `github.com`, `release-assets.githubusercontent.com`, `objects.githubusercontent.com` | User-initiated APK download only; SHA-256 + cert pinned | **WARNING (W2)** — Strip/replace for our own signing key & package ID. |

---

## 2. Trojan / Backdoor / Obfuscation / Integrity Scan

- **`eval` / `new Function` / string `setTimeout`/`setInterval` / `document.write` / dynamic `<script>`:** **0 hits**
- **`innerHTML` / `outerHTML` / `insertAdjacentHTML` / `srcdoc`:** **0 hits**
- **Hex/Unicode/Base64/fromCharCode obfuscation (`_0x...`):** **0 production hits**
- **`Math.random`:** **0 hits** (all randomness uses `crypto.getRandomValues` / `crypto.randomUUID`)
- **Android `addJavascriptInterface`:** **0 hits** (uses `WebViewCompat.addWebMessageListener` in isolated world `"ciphergap"`)
- **Android `onReceivedSslError` bypass (`proceed()`):** **0 hits** (`h.cancel()` at `MainActivity.java:223`)

### Verified Binary / Vendored File Integrity (SHA-256)
| File | Git Blob / LF-Normalized SHA-256 | Expected / Reference | Match |
| --- | --- | --- | --- |
| `CipherGap/share/vendor/noble-pq.js` | `9a3529970092c60b8f10518c973a3e36c0f0eb302a0f410319de27c7337c8afd` | `9a3529970092c60b8f10518c973a3e36c0f0eb302a0f410319de27c7337c8afd` (`README.md:16`) | **EXACT MATCH** *(Note: Windows CRLF checkout changes raw disk hash to `e05c4a8e...`; enforce `eol=lf` in `.gitattributes`!)* |
| `android/ciphergap-release-cert.pem` (DER) | `62eec94b261348313fd379124c7e118ac126878eff5062cfae00ba0edeae9718` | `62eec94b261348313fd379124c7e118ac126878eff5062cfae00ba0edeae9718` (`AndroidUpdateInstaller.java:26`) | **EXACT MATCH** |
| `CipherGap/share/vendor/jsQR.js` (Git LF blob) | `bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859` | Recorded baseline (`jsQR@1.4.0`, Apache-2.0; CRLF disk hash `aec81b45...`) | Baseline |
| `CipherGap/share/vendor/qrcode.js` (Git LF blob) | `79ec86f82856005b1c887905cfccfcfbec3821ca61c7fd5a952faa5f778f791c` | Recorded baseline (`qrcode-generator@2.0.4`, MIT; CRLF disk hash `55427af1...`) | Baseline |
| `android/gradle/wrapper/gradle-wrapper.jar` | `81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f` | Recorded baseline (verify against Gradle 8.13 upstream checksum before CI APK signing) | Baseline |

---

## 3. Cryptographic & Keystore Integrity Check

| Component | Implementation | Assessment |
| --- | --- | --- |
| Hybrid KEM (`post_quantum.js`, `vendor/noble-pq.js`) | `ml_kem768_p256`: 32-byte CSPRNG seed expanded with `shake256`, combined with `sha3_256(ss_0 \|\| ss_1 \|\| ct_1 \|\| pk_1 \|\| "MLKEM768-P256")`. Key schedule uses HKDF-SHA256 with transcript hash `info`, HMAC-SHA256 confirmation tag, 60-bit 18-digit SAS, 128-bit fingerprint. Zeroizes intermediate secret buffers. | **STRONG** (standard upstream note: `@noble/post-quantum` documents JS timing/audit limitations). |
| Legacy ECDH (`dh_crypto.js`) | P-256 ECDH -> `SHA-256(sharedBits)`, 20-bit 6-digit SAS. Retained solely for opt-in compatibility with pre-1.9.0 clients. | **ACCEPTABLE (Legacy)** — default is hybrid. |
| `CGP|2` Messages (`crypto.js`, `keyring.js`) | HKDF-SHA256 daily UTC ratchet (`cg2/root`, `cg2/next`, `cg2/msg`, `cg2/file`). AES-256-GCM, 12-byte CSPRNG IV, AAD = `CGP\|2\|AESGCMHKDF\|<unix_ts>\|msg`. | **STRONG** |
| `.cgpe` v2 Attachments (`file_crypto.js`) | AES-256-GCM, 12-byte CSPRNG IV, AAD covers magic, version, 4-byte epoch, filename, MIME, IV. Sanitizes path separators & bidi controls (`file_crypto.js:324`). | **STRONG** |
| Group E2EE (`group_protocol.js`, `group.js`) | Hybrid wrapping keys via `ml_kem768_p256` + HKDF-SHA256 (`ciphergap/group/hybrid/v2`) + AES-256-GCM with AAD. Member removal rotates key to remaining members. | **STRONG** |
| Passphrase Stretching (`config.js:23-24`, `keyring.js:36-44`) | PBKDF2-SHA256, 600,000 iterations, **static salt `"ciphergap/v2/passphrase"`**. (32-byte KEM keys bypass PBKDF2.) | **WARNING (W6)** — identical typed passphrases across two chats produce identical root keys. Prefer key exchange or random keys. |
| App Lock Vault (`vault.js:12-13`, `background.js`) | AES-256-GCM per-key wrapping with AAD `ciphergap-vault:1:<name>`, PBKDF2-SHA256 600,000 iterations, exponential lockout. `MIN_PASSPHRASE = 6`. | **WARNING (W6, W7)** — enforce 12+ char passphrases in our shell UI. |
| Encrypted Backups (`key_transfer.js:4,61-88`) | PBKDF2-SHA256, **250,000 iterations**, 16-byte random salt, min 10-char password, AES-256-GCM with AAD `ciphergap-backup:1`. | **WARNING (W6)** — functional & safe; OWASP 2023+ recommends 600,000 iterations for SHA-256. |
| Legacy `CGP|1` (`crypto.js:15-28,206`) | Unsalted `SHA-256(password)` AES-256-GCM key without AAD. Read-only fallback unless ratcheted forward. | **WARNING (W6)** — disable legacy writes (already off; write codec is `cgp_v2`). |
| Android Keystore (`SecureStore.java:20-47`) | `AndroidKeyStore` `AES/GCM/NoPadding`, 128-bit GCM tag, 12-byte IV, `MODE_PRIVATE` prefs, backups disabled. **Omits `.setKeySize(256)`**. No AAD binding. | **WARNING (W3)** — our Android shell wrapper/keystore config should explicitly set `.setKeySize(256)` and `FLAG_SECURE`. |
| RNG | `crypto.getRandomValues` / `crypto.randomUUID` everywhere; zero `Math.random`. | **STRONG** |
| DOM XSS Surface | Zero `innerHTML`/`outerHTML`/`insertAdjacentHTML`. Active media (`image/svg+xml`, `text/html`) rejected in `file_viewer.js:183`. | **STRONG** |

---

## 4. Consolidated Warnings & Required Mitigations in Our Shell

| ID | Severity | Location | Finding & Mitigation |
| --- | --- | --- | --- |
| **W1** | **HIGH (Legal)** | `LICENSE:1-661` | CipherGap is **AGPL-3.0**, not MIT. Track compliance before public release. |
| **W2** | **MEDIUM** | `AndroidUpdateInstaller.java`, `MainActivity.java:90`, `AndroidManifest.xml:4` | Auto-calls GitHub Releases API on launch & requests `REQUEST_INSTALL_PACKAGES`. **Mitigation:** Do not ship CipherGap's auto-updater in our APK; build our own Android shell without `REQUEST_INSTALL_PACKAGES` and with explicit opt-in updates. |
| **W3** | **MEDIUM** | `SecureStore.java:25` | `KeyGenParameterSpec.Builder` omits `.setKeySize(256)`. **Mitigation:** Explicitly call `.setKeySize(256)` in our shell's `SecureStore` / plugin keystore. |
| **W4** | **MEDIUM** | `MainActivity.java` | No `FLAG_SECURE` window flag when viewing decrypted secret chats. **Mitigation:** Our Android shell adds toggleable `FLAG_SECURE` via `WindowManager.LayoutParams.FLAG_SECURE` whenever a secret chat view is active. |
| **W5** | **LOW-MED** | `MainActivity.java:328` | `keyAllowed()` uses `key.contains(origin.getHost() + "_")` instead of strict prefix match. **Mitigation:** Our shell uses strict origin-prefix validation. |
| **W6** | **LOW-MED** | `config.js:24`, `vault.js:13`, `key_transfer.js:4`, `crypto.js:16` | Static salt for typed passphrases, 6-char vault minimum, 250k backup PBKDF2, legacy `CGP\|1` decrypt fallback. **Mitigation:** Keep wire compatibility; nudge users in our UI toward hybrid KEM exchange and 12+ char passphrases. |
| **W7** | **LOW-MED** | `background.js:16-53` | Unlocked vault key is served via `runtime.onMessage` to extension content scripts. **Mitigation:** Acceptable for MV3 in-page auto-decrypt; keep auto-lock enabled and avoid exposing vault keys to any plugin or page world. |
| **W8** | **LOW** | `protocol.js:5-6` | Appends GitHub URLs / Persian notice to outgoing `CGP\|2` packets. **Mitigation:** Preserve for compatibility with stock CipherGap users; document metadata visibility to users. |
| **W9** | **INFO** | `vendor/*`, `gradle-wrapper.jar` | Record baselines; enforce LF checkout in `.gitattributes`; verify `gradle-wrapper.jar` prior to release APK builds. |
| **W10** | **INFO** | `chat_runtime.js:1931`, `group.js:509` | Two 1s local UI timers (zero network calls). |
| **W11** | **LOW** | `MainActivity.java:352` | Guard `entry.getKey().getUrl()` against `null` before `Uri.parse`. |
| **W12** | **LOW** | `key_exchange.js:954` | Add `sender.id` defense-in-depth note (safe today because `externally_connectable` is absent). |

---

## Final Phase 0 Verdict

**`PASS_WITH_WARNINGS`** — Safe to proceed to Phase 1, Phase 2, and Phase 3 using `alisharify7/CipherGap` as a **read-only, zero-touch vendored foundation** in `/vendor/ciphergap/`, strictly enforcing mitigations **W1–W5** in our own shell, bridge, and Android build pipeline.
