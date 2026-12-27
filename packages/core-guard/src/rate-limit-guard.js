/**
 * Anti-Rate-Limit & Passive-First Guard for all Eitaa-facing plugins.
 *
 * Enforces:
 *   - Global token bucket (capacity 1, min spacing 5,000 ms + random jitter)
 *   - Serial background execution (max concurrency 1)
 *   - Circuit breaker tripping on 429 / FLOOD_WAIT / throttle errors
 *   - Exponential backoff (30s -> 60s -> 120s ... capped at 15 min) honoring Retry-After
 *   - Hard IndexedDB TTL caching (e.g., 15-min minimum for Story Channels)
 *   - Zero aggressive polling enforcement
 */
import { secureRandomUnit } from "./hash.js";

export const DEFAULT_MIN_INTERVAL_MS = 5_000;
export const DEFAULT_MIN_JITTER_MS = 250;
export const DEFAULT_MAX_JITTER_MS = 1_750;
export const DEFAULT_BACKOFF_BASE_MS = 30_000;
export const DEFAULT_BACKOFF_MAX_MS = 15 * 60 * 1_000;
export const MIN_STORY_TTL_MS = 15 * 60 * 1_000;
export const MIN_BACKGROUND_POLL_MS = 15 * 60 * 1_000;

export class RateLimitError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: string, retryAfterMs?: number, staleAvailable?: boolean }} [meta]
   */
  constructor(message, meta = {}) {
    super(message);
    this.name = "RateLimitError";
    this.code = meta.code ?? "RATE_LIMITED";
    this.retryAfterMs = meta.retryAfterMs ?? 0;
    this.staleAvailable = Boolean(meta.staleAvailable);
  }
}

/**
 * Inspect an error or HTTP response object for throttle / FLOOD_WAIT signals.
 * Returns `{ throttled: boolean, retryAfterMs: number }`.
 */
export function parseThrottleSignal(err) {
  if (!err) return { throttled: false, retryAfterMs: 0 };

  const status = Number(err.status ?? err.response?.status ?? 0);
  const code = String(err.code ?? err.errorCode ?? "");
  const message = String(err.message ?? err.error ?? err ?? "");
  const combined = `${code} ${message}`;

  let retryAfterMs = 0;
  if (Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0) {
    retryAfterMs = err.retryAfterMs;
  } else if (Number.isFinite(err.retryAfterSeconds) && err.retryAfterSeconds > 0) {
    retryAfterMs = err.retryAfterSeconds * 1000;
  } else {
    const header = err.headers?.get?.("retry-after") ?? err.retryAfter;
    if (header !== undefined && header !== null && header !== "") {
      const secs = Number(header);
      if (Number.isFinite(secs) && secs >= 0) {
        retryAfterMs = secs * 1000;
      } else {
        const parsedDate = Date.parse(String(header));
        if (Number.isFinite(parsedDate)) {
          retryAfterMs = Math.max(0, parsedDate - Date.now());
        }
      }
    }
  }

  const floodMatch = /FLOOD_WAIT[_\s:]*(\d+)/i.exec(combined);
  if (floodMatch) {
    retryAfterMs = Math.max(retryAfterMs, Number(floodMatch[1]) * 1000);
    return { throttled: true, retryAfterMs };
  }

  if (
    status === 429 ||
    status === 503 ||
    /\b(FLOOD_WAIT|TOO_MANY_REQUESTS|RATE_LIMIT|SLOWMODE_WAIT)\b/i.test(combined) ||
    /too many requests|rate[\s_-]?limit|throttl/i.test(combined)
  ) {
    return { throttled: true, retryAfterMs };
  }

  return { throttled: false, retryAfterMs: 0 };
}

export function isThrottleError(err) {
  return parseThrottleSignal(err).throttled;
}

/**
 * Guard helper banning 1s/5s/30s/60s polling loops across plugins.
 */
export function assertNotAggressivePolling(intervalMs, label = "plugin") {
  if (!Number.isFinite(intervalMs) || intervalMs < MIN_BACKGROUND_POLL_MS) {
    throw new Error(
      `[RateLimitGuard] Aggressive polling rejected for ${label}: ${intervalMs}ms < ${MIN_BACKGROUND_POLL_MS}ms minimum.`
    );
  }
}

export class RateLimitGuard {
  /**
   * @param {{
   *   store?: import('./local-store.js').LocalStore | null,
   *   minIntervalMs?: number,
   *   minJitterMs?: number,
   *   maxJitterMs?: number,
   *   backoffBaseMs?: number,
   *   backoffMaxMs?: number,
   *   now?: () => number,
   *   sleep?: (ms: number) => Promise<void>,
   *   rng?: () => number,
   * }} [options]
   */
  constructor(options = {}) {
    this.store = options.store ?? null;
    this.minIntervalMs = Math.max(DEFAULT_MIN_INTERVAL_MS, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    this.minJitterMs = Math.max(0, options.minJitterMs ?? DEFAULT_MIN_JITTER_MS);
    this.maxJitterMs = Math.max(this.minJitterMs, options.maxJitterMs ?? DEFAULT_MAX_JITTER_MS);
    this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.backoffMaxMs = options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.rng = options.rng ?? secureRandomUnit;

    this._lastExecutedAt = 0;
    this._queue = [];
    this._running = false;
    this._paused = false;

    // Circuit breaker state
    this._circuitState = "closed"; // closed | open | half-open
    this._consecutiveThrottles = 0;
    this._openUntil = 0;
    this._listeners = new Set();

    // Telemetry counters (local-only, never sent anywhere)
    this.stats = {
      executed: 0,
      cacheHits: 0,
      staleServed: 0,
      throttled: 0,
      rejected: 0,
    };
  }

  onStateChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit() {
    const snapshot = this.getState();
    for (const listener of this._listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber error so queue remains healthy
      }
    }
  }

  getState() {
    const now = this.now();
    const cooldownRemainingMs = this._circuitState === "open" ? Math.max(0, this._openUntil - now) : 0;
    return {
      circuitState: this._circuitState,
      consecutiveThrottles: this._consecutiveThrottles,
      openUntil: this._openUntil,
      cooldownRemainingMs,
      paused: this._paused,
      queueLength: this._queue.length,
      minIntervalMs: this.minIntervalMs,
      stats: { ...this.stats },
    };
  }

  pause() {
    this._paused = true;
    this._emit();
  }

  resume() {
    this._paused = false;
    this._emit();
    this._drain();
  }

  _computeJitterMs() {
    if (this.maxJitterMs <= this.minJitterMs) return this.minJitterMs;
    return Math.floor(this.minJitterMs + this.rng() * (this.maxJitterMs - this.minJitterMs));
  }

  _computeBackoffMs(serverRetryAfterMs = 0) {
    const exp = this.backoffBaseMs * 2 ** Math.min(Math.max(0, this._consecutiveThrottles - 1), 8);
    const capped = Math.min(this.backoffMaxMs, exp);
    const jitter = this._computeJitterMs();
    return Math.max(capped + jitter, serverRetryAfterMs);
  }

  _tripCircuit(serverRetryAfterMs = 0) {
    this._consecutiveThrottles += 1;
    this.stats.throttled += 1;
    const waitMs = this._computeBackoffMs(serverRetryAfterMs);
    this._circuitState = "open";
    this._openUntil = this.now() + waitMs;
    this._emit();
    return waitMs;
  }

  _recordSuccess() {
    const wasDegraded = this._circuitState !== "closed" || this._consecutiveThrottles > 0;
    this._circuitState = "closed";
    this._consecutiveThrottles = 0;
    this._openUntil = 0;
    if (wasDegraded) this._emit();
  }

  _checkCircuitBeforeRun() {
    if (this._circuitState === "open") {
      const remaining = this._openUntil - this.now();
      if (remaining > 0) {
        return { allowed: false, remainingMs: remaining };
      }
      this._circuitState = "half-open";
      this._emit();
    }
    return { allowed: true, remainingMs: 0 };
  }

  /**
   * Schedule a single operation through the global token bucket + circuit breaker.
   * @template T
   * @param {() => Promise<T>} fn
   * @param {{ priority?: 'background' | 'user', label?: string }} [options]
   * @returns {Promise<T>}
   */
  schedule(fn, options = {}) {
    const priority = options.priority ?? "background";
    const label = options.label ?? "anonymous";

    if (this._paused && priority === "background") {
      this.stats.rejected += 1;
      return Promise.reject(new RateLimitError(`Guard paused — blocked background task: ${label}`, { code: "GUARD_PAUSED" }));
    }

    const circuit = this._checkCircuitBeforeRun();
    if (!circuit.allowed) {
      this.stats.rejected += 1;
      return Promise.reject(
        new RateLimitError(`Circuit breaker open for ${Math.ceil(circuit.remainingMs / 1000)}s`, {
          code: "CIRCUIT_OPEN",
          retryAfterMs: circuit.remainingMs,
        })
      );
    }

    return new Promise((resolve, reject) => {
      const task = { fn, priority, label, resolve, reject };
      if (priority === "user") {
        // User-initiated requests go ahead of queued background tasks, still serialized.
        const firstBg = this._queue.findIndex((item) => item.priority === "background");
        if (firstBg === -1) this._queue.push(task);
        else this._queue.splice(firstBg, 0, task);
      } else {
        this._queue.push(task);
      }
      this._emit();
      this._drain();
    });
  }

  async _drain() {
    if (this._running) return;
    this._running = true;
    try {
      while (this._queue.length > 0) {
        const next = this._queue[0];
        if (this._paused && next.priority === "background") {
          this._queue.shift();
          this.stats.rejected += 1;
          next.reject(new RateLimitError(`Guard paused — cancelled: ${next.label}`, { code: "GUARD_PAUSED" }));
          continue;
        }

        const circuit = this._checkCircuitBeforeRun();
        if (!circuit.allowed) {
          this._queue.shift();
          this.stats.rejected += 1;
          next.reject(
            new RateLimitError(`Circuit breaker open for ${Math.ceil(circuit.remainingMs / 1000)}s`, {
              code: "CIRCUIT_OPEN",
              retryAfterMs: circuit.remainingMs,
            })
          );
          continue;
        }

        // Token-bucket spacing + random jitter (only enforced on background tasks or post-last-run)
        const now = this.now();
        if (this._lastExecutedAt > 0) {
          const requiredGap = next.priority === "background"
            ? this.minIntervalMs + this._computeJitterMs()
            : Math.min(250, this.minIntervalMs);
          const elapsed = now - this._lastExecutedAt;
          if (elapsed < requiredGap) {
            await this.sleep(requiredGap - elapsed);
          }
        }

        this._queue.shift();
        this._lastExecutedAt = this.now();
        this.stats.executed += 1;

        try {
          const result = await next.fn();
          this._recordSuccess();
          next.resolve(result);
        } catch (err) {
          const signal = parseThrottleSignal(err);
          if (signal.throttled) {
            const waitMs = this._tripCircuit(signal.retryAfterMs);
            next.reject(
              new RateLimitError(
                `Throttle detected (${err?.message ?? "rate limited"}). Backing off for ${Math.ceil(waitMs / 1000)}s.`,
                { code: "THROTTLED", retryAfterMs: waitMs }
              )
            );
          } else {
            next.reject(err);
          }
        }
        this._emit();
      }
    } finally {
      this._running = false;
    }
  }

  /**
   * Cache-first helper backed by LocalStore. Never hits the network when cache is fresh,
   * and gracefully serves stale cached data if circuit breaker is open or guard is paused.
   *
   * @template T
   * @param {{
   *   cacheKey: string,
   *   ttlMs: number,
   *   fn: () => Promise<T>,
   *   force?: boolean,
   *   priority?: 'background' | 'user',
   *   label?: string,
   *   allowStaleOnOpen?: boolean,
   *   hardMinTtlMs?: number,
   * }} options
   * @returns {Promise<{ value: T, fromCache: boolean, stale: boolean, cachedAt: number }>}
   */
  async getOrFetchCached(options) {
    const {
      cacheKey,
      ttlMs,
      fn,
      force = false,
      priority = "background",
      label = cacheKey,
      allowStaleOnOpen = true,
      hardMinTtlMs = 0,
    } = options;

    const effectiveTtlMs = Math.max(hardMinTtlMs, ttlMs);
    const entry = this.store ? await this.store.getEntry(cacheKey) : null;

    // Hard TTL enforcement: even manual force refreshes respect hardMinTtlMs if entry is younger.
    if (entry && (!entry.expired && (!force || (hardMinTtlMs > 0 && this.now() - entry.cachedAt < hardMinTtlMs)))) {
      this.stats.cacheHits += 1;
      return { value: entry.value, fromCache: true, stale: false, cachedAt: entry.cachedAt };
    }

    try {
      const value = await this.schedule(fn, { priority, label });
      if (this.store) {
        await this.store.set(cacheKey, value, effectiveTtlMs);
      }
      return { value, fromCache: false, stale: false, cachedAt: this.now() };
    } catch (err) {
      if (allowStaleOnOpen && entry && err instanceof RateLimitError) {
        this.stats.staleServed += 1;
        return { value: entry.value, fromCache: true, stale: true, cachedAt: entry.cachedAt };
      }
      throw err;
    }
  }
}
