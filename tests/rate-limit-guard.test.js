import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalStore,
  RateLimitGuard,
  RateLimitError,
  parseThrottleSignal,
  isThrottleError,
  assertNotAggressivePolling,
  MIN_STORY_TTL_MS,
} from "../packages/core-guard/src/index.js";

test("assertNotAggressivePolling rejects 1s/5s/30s/60s polling intervals", () => {
  assert.throws(() => assertNotAggressivePolling(1000, "test"));
  assert.throws(() => assertNotAggressivePolling(5000, "test"));
  assert.throws(() => assertNotAggressivePolling(30000, "test"));
  assert.throws(() => assertNotAggressivePolling(60000, "test"));
  assert.doesNotThrow(() => assertNotAggressivePolling(MIN_STORY_TTL_MS, "stories"));
});

test("parseThrottleSignal detects HTTP 429, FLOOD_WAIT_X, and Retry-After", () => {
  assert.deepEqual(parseThrottleSignal({ status: 429 }), { throttled: true, retryAfterMs: 0 });
  assert.equal(isThrottleError(new Error("FLOOD_WAIT_42")), true);
  assert.equal(parseThrottleSignal(new Error("FLOOD_WAIT_42")).retryAfterMs, 42_000);
  const withHeader = parseThrottleSignal({
    status: 429,
    headers: { get: (k) => (k === "retry-after" ? "15" : null) },
  });
  assert.equal(withHeader.throttled, true);
  assert.equal(withHeader.retryAfterMs, 15_000);
  assert.equal(isThrottleError(new Error("network offline")), false);
});

test("RateLimitGuard serializes background tasks with >=5s + jitter spacing", async () => {
  let clock = 1_000_000;
  const sleeps = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const guard = new RateLimitGuard({
    now: () => clock,
    rng: () => 0.5, // midpoint jitter = 1000ms
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
  });

  const makeTask = (id) =>
    guard.schedule(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return id;
    });

  const results = await Promise.all([makeTask(1), makeTask(2), makeTask(3)]);
  assert.deepEqual(results, [1, 2, 3]);
  assert.equal(maxInFlight, 1);
  assert.equal(sleeps.length, 2);
  for (const ms of sleeps) {
    assert.ok(ms >= 5250 && ms <= 6750, `Expected 5250..6750ms spacing, got ${ms}`);
  }
});

test("Circuit breaker trips on FLOOD_WAIT, applies exponential backoff, serves stale cache, and recovers", async () => {
  let clock = 100_000;
  const store = new LocalStore({ forceMemory: true, now: () => clock });
  const guard = new RateLimitGuard({
    store,
    now: () => clock,
    rng: () => 0,
    minJitterMs: 0,
    maxJitterMs: 0,
    backoffBaseMs: 30_000,
    backoffMaxMs: 300_000,
    sleep: async (ms) => { clock += ms; },
  });

  // Seed cache entry that expires after 10s
  await store.set("feed:1", { items: ["cached"] }, 10_000);
  clock += 15_000; // expired

  // Trigger throttle error -> trips circuit breaker, returns stale cache gracefully
  const first = await guard.getOrFetchCached({
    cacheKey: "feed:1",
    ttlMs: 10_000,
    fn: async () => { throw new Error("FLOOD_WAIT_20"); },
  });
  assert.equal(first.stale, true);
  assert.deepEqual(first.value, { items: ["cached"] });
  assert.equal(guard.getState().circuitState, "open");
  assert.ok(guard.getState().cooldownRemainingMs >= 30_000);

  // While open, direct schedule rejects immediately with CIRCUIT_OPEN
  await assert.rejects(
    () => guard.schedule(async () => "nope"),
    (err) => err instanceof RateLimitError && err.code === "CIRCUIT_OPEN"
  );

  // Advance clock past cooldown -> half-open probe succeeds and closes circuit
  clock += 35_000;
  const recovered = await guard.getOrFetchCached({
    cacheKey: "feed:1",
    ttlMs: 10_000,
    fn: async () => ({ items: ["fresh"] }),
  });
  assert.equal(recovered.stale, false);
  assert.equal(recovered.fromCache, false);
  assert.deepEqual(recovered.value, { items: ["fresh"] });
  assert.equal(guard.getState().circuitState, "closed");
  assert.equal(guard.getState().consecutiveThrottles, 0);
});

test("Pause/resume kill switch blocks only background tasks", async () => {
  const guard = new RateLimitGuard({ sleep: async () => {} });
  guard.pause();
  await assert.rejects(
    () => guard.schedule(async () => 1, { priority: "background" }),
    (err) => err.code === "GUARD_PAUSED"
  );
  const userVal = await guard.schedule(async () => 42, { priority: "user" });
  assert.equal(userVal, 42);
  guard.resume();
  assert.equal(await guard.schedule(async () => 7, { priority: "background" }), 7);
});
