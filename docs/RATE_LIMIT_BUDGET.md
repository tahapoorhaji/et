# Rate-Limit Budget & Passive-First Network Policy

Eitaa Web aggressively throttles automated or high-frequency requests (`429`, `FLOOD_WAIT`, temporary session lockouts). Every plugin inside `packages/plugins/` MUST route all non-user-triggered network/RPC operations through `RateLimitGuard` in `packages/core-guard/`.

---

## Hard Prohibitions

1. **Zero Aggressive Polling:** `setInterval` / recursive `setTimeout` polling at `1s`, `5s`, `30s`, or `60s` for Eitaa data is strictly banned. (Note: CipherGap's two existing 1s intervals at `chat_runtime.js:1931` and `group.js:509` perform zero network calls and only update DOM countdown text.)
2. **No Unbounded Fan-Out:** Never call `Promise.all` over multiple channels, threads, or reactions without routing through the serialized queue.
3. **No Plaintext Leakage to Edge Backend:** `edge-reactions` receives only `{ chatHash, messageId, emoji, userHash }` where hashes are domain-separated SHA-256 digests (`reactions:v1:<salt>`).

---

## Global `RateLimitGuard` Parameters

| Control | Default Value | Hard Floor / Cap | Rationale |
| --- | --- | --- | --- |
| Token bucket capacity | `1` token (background queue) | Max `1` burst | Eliminates spiky bursts on tab focus or navigation. |
| Refill / minimum spacing | `5,000 ms` (`0.2 req/s`) | Never `< 5,000 ms` | Caps background activity at `<= 12 req/min` globally. |
| Random jitter | `+250 ms` to `+1,750 ms` | Always enabled | Prevents synchronized client thundering herds. |
| Max concurrent background jobs | `1` | Hard cap `1` | Strict serial execution for Eitaa-bound requests. |
| Circuit-breaker trigger | Any HTTP `429`, `FLOOD_WAIT`, `FLOOD_WAIT_X`, `Too Many Requests`, or throttle error | Trips on **1st** error | Immediately halts background queue before escalating ban. |
| Backoff schedule | `min(maxBackoff, base * 2^failures)` + jitter (`base = 30s`, `max = 15m`) | Honors server `Retry-After` / `FLOOD_WAIT_N` seconds when larger | Avoids retrying during server cooldown. |
| Half-open recovery | Single probe request after cooldown; resets only on success | Resets failures to `0` on `2xx` | Safe gradual recovery. |
| Kill switch | `localStorage` / IndexedDB pause flag + UI badge | Exposed in `RateLimitGuard.getState()` | Lets users see cooldown countdown and pause plugins manually. |

---

## Per-Plugin Request Budget & Cache TTL Matrix

| Plugin | Trigger Allowed | Background Auto-Fetch | Cache Store & Min TTL | Estimated Budget (Active Session) |
| --- | --- | --- | --- | --- |
| `ui-telegram` (skin + ad clean) | DOM / CSS passive | None | N/A | **0 req/hr** |
| `secret-chat-enhancer` | Passive CipherGap DOM + user click | None | `chrome.storage` / Keystore | **0 extra req/hr** |
| `cloud-sync-plugin` | App launch (read once) + dirty write | Strictly debounced **30–60s** (default `45s`), skipped if hash unchanged | IndexedDB `cloud_sync_meta` (`45s` write gate) | **1 read on launch; <= 1 write / 45s when editing settings** |
| `reactions-plugin` (Edge mode) | Viewport intersection settle (`400ms` debounce) or user toggle | Batched single POST/GET per viewport (`<= 100` message IDs/req) | IndexedDB `reactions_cache` (`120s` TTL per chat batch) | **1 edge req per chat scroll settle (0 Eitaa reqs)** |
| `reactions-plugin` (In-band fallback) | Passive DOM read of rendered replies + user emoji click | **0 auto Eitaa reqs** | IndexedDB `sanitization_probe` (1-time test cached forever until reset) | **0 background Eitaa reqs** |
| `comments-plugin` | **Explicit user click on "نظرات / Comments" only** | **Banned (0 auto reqs)** | IndexedDB `comments_cache` (`5 min` TTL per thread) | **0 req/hr idle; 1 req per clicked thread** |
| `stories-plugin` | App launch OR manual pull-to-refresh ONLY | **Banned (0 periodic polling)** | IndexedDB `story_channel_cache` (**hard `15 min` = `900,000 ms` min TTL per channel**) | **<= `N` channels once per 15 min max (serialized @ 1 req / 5s+jitter); 0 while idle** |
| `voice-ai-plugin` (Local STT) | User record / click transcribe | None | Local model cache (OPFS / IndexedDB) | **0 network reqs** |
| `voice-ai-plugin` (BYOK AI) | Explicit user click on Rewrite / Tone / Punctuate | None | In-memory last result (no silent retries) | **0 Eitaa reqs; 1 user-chosen LLM req per click** |

---

## Circuit-Breaker Error Detection Patterns

`RateLimitGuard.isThrottleError(err)` detects:
- HTTP status `429` or `503` (with `Retry-After`)
- Error codes/messages matching `/FLOOD_WAIT(?:_(\d+))?/i` (extracts exact wait seconds!)
- Error messages matching `/too many requests|rate.?limit|throttl/i`
- Custom `{ retryAfterMs }` / `{ retryAfterSeconds }` fields on error objects or headers

When tripped:
1. All queued background tasks pause until `openUntil = now + max(backoffMs, serverWaitMs)`.
2. User-facing toast notifies calmly in Persian (e.g., *"محدودیت موقت ایتا — ارسال‌های پس‌زمینه برای X ثانیه متوقف شد."*).
3. Cached IndexedDB reads continue serving stale data gracefully with a subtle "کش‌شده" indicator.
