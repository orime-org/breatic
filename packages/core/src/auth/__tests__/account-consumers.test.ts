// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { EventEmitter } from "node:events";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountAccessConfigSchema } from "../../config/account-access.js";

const mocks = vi.hoisted(() => {
  const state: { status: string; accessVersion: number | null } = { status: "active", accessVersion: 0 };
  return { access: vi.fn(), admit: vi.fn(), set: vi.fn(), state, wall: 0, mono: 0, setFailure: false };
});
const values = new Map<string, string>();
const subscribers = new Set<Subscriber>();
const runtimes: AccountConsumerRuntime[] = [];
const releases: Array<() => void> = [];

/** A dedicated pub/sub socket, with a real asynchronous delivery boundary. */
class Subscriber extends EventEmitter {
  channel = "";
  async subscribe(channel: string): Promise<number> { this.channel = channel; subscribers.add(this); return 1; }
  async unsubscribe(): Promise<number> { subscribers.delete(this); return 0; }
  async quit(): Promise<string> { subscribers.delete(this); return "OK"; }
}

const zsets = new Map<string, Map<string, number>>();

/**
 * A transaction over the stub: commands run in order and each answers [error, value], as ioredis's exec does.
 * @returns The command chain.
 */
function multi(): Record<string, unknown> {
  const steps: Array<() => Promise<unknown>> = [];
  const zset = (key: string): Map<string, number> => { if (!zsets.has(key)) zsets.set(key, new Map()); return zsets.get(key)!; };
  const bound = (raw: string | number): number => raw === "-inf" ? -Infinity : raw === "+inf" ? Infinity : Number(String(raw).replace("(", ""));
  const chain: Record<string, unknown> = {
    set: (...args: unknown[]) => { steps.push(() => mocks.set(...args)); return chain; },
    del: (key: string) => { steps.push(() => redis.del(key)); return chain; },
    zadd: (key: string, score: number, member: string) => { steps.push(async () => zset(key).set(member, score)); return chain; },
    zrem: (key: string, member: string) => { steps.push(async () => zset(key).delete(member)); return chain; },
    zremrangebyscore: (key: string, min: string | number, max: string | number) => {
      steps.push(async () => { for (const [m, v] of zset(key)) if (v >= bound(min) && v <= bound(max)) zset(key).delete(m); }); return chain;
    },
    pexpire: () => { steps.push(async () => 1); return chain; },
    zcount: (key: string, min: string, max: string) => {
      const open = min.startsWith("(");
      steps.push(async () => [...zset(key).values()].filter((v) => (open ? v > bound(min) : v >= bound(min)) && v <= bound(max)).length); return chain;
    },
    exec: async () => {
      const out: Array<[unknown, unknown]> = [];
      for (const step of steps) { try { out.push([null, await step()]); } catch (error) { out.push([error, null]); } }
      return out;
    },
  };
  return chain;
}

const redis = {
  multi: vi.fn(multi),
  // The Redis server clock; under fake timers it follows the system time the test sets.
  time: vi.fn(async () => { const ms = Date.now(); return [String(Math.floor(ms / 1000)), String((ms % 1000) * 1000)]; }),
  set: mocks.set,
  get: vi.fn(async (key: string) => values.get(key) ?? null),
  mget: vi.fn(async (...keys: string[]) => keys.map((key) => values.get(key) ?? null)),
  del: vi.fn(async (...keys: string[]) => { let count = 0; for (const key of keys) if (values.delete(key)) count += 1; return count; }),
  scan: vi.fn(async (_cursor: string, _match: string, pattern: string) => ["0", [...values.keys()].filter((key) => key.startsWith(pattern.replace(/\*$/, "")))]),
  publish: vi.fn(async (channel: string, message: string) => {
    for (const sub of subscribers) if (sub.channel === channel) queueMicrotask(() => sub.emit("message", channel, message));
    return subscribers.size;
  }),
};
vi.mock("@core/config/runtime.js", async (original) => ({ ...(await original<Record<string, unknown>>()), env: { REDIS_KEY_PREFIX: "consumer-test", REDIS_STREAM_URL: "redis://unused/2" } }));
vi.mock("@core/config/account-access.js", async (original) => ({ ...(await original<Record<string, unknown>>()), getAccountAccessConfig: () => ({ lease_ms: 15000, renew_ms: 5000, scan_batch: 100 }) }));
vi.mock("@core/infra/redis.js", () => ({ getStreamRedis: () => redis, createRedisClient: () => new Subscriber() }));
vi.mock("@core/auth/account-access.repo.js", () => ({ readAccountAccess: mocks.access }));
vi.mock("@core/auth/account-access.js", async (original) => ({ ...(await original<Record<string, unknown>>()), withActorAdmission: mocks.admit }));
import { closeAccountConsumers, countAccountConsumers, registerAccountConsumer, startAccountConsumers, createAccountConsumerRuntime, type AccountConsumerRuntime } from "../account-consumers.js";

const userId = "00000000-0000-4000-8000-000000002264";
const control = { key: "bo-00000000-0000-4000-8000-000000002264", userId, cutoffVersion: 1 };

/** An instance controller with independently movable local clocks. */
function runtime(instanceId = "one"): AccountConsumerRuntime {
  const found = createAccountConsumerRuntime({ instanceId, bootId: `boot-${instanceId}`, clocks: { wall: () => mocks.wall, monotonic: () => mocks.mono } });
  runtimes.push(found); return found;
}

/** Drain protocol promises without introducing a timer-based wait. */
async function flush(): Promise<void> { for (let i = 0; i < 16; i += 1) await Promise.resolve(); }

/** A test-owned completion that teardown can always release. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  releases.push(resolve); return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); values.clear(); zsets.clear(); subscribers.clear();
  mocks.wall = 0; mocks.mono = 0; mocks.setFailure = false;
  mocks.state = { status: "active", accessVersion: 0 };
  mocks.access.mockImplementation(async () => ({ ...mocks.state }));
  mocks.admit.mockImplementation(async (id: string, callback: (tx: unknown, identity: { userId: string; accessVersion: number }) => Promise<unknown>, version?: number) => {
    const access = await mocks.access(id);
    if (access.status !== "active" || (version !== undefined && version !== access.accessVersion)) throw Object.assign(new Error("Admission refused"), { code: access.status === "frozen" ? "account_frozen" : "session_ended" });
    return callback({}, { userId: id, accessVersion: access.accessVersion });
  });
  mocks.set.mockImplementation(async (key: string, value: string) => {
    if (mocks.setFailure) throw new Error("Registry unavailable");
    values.set(key, value); return "OK";
  });
});
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  mocks.setFailure = false;
  for (const found of runtimes.splice(0)) await found.close();
  vi.useRealTimers();
});

describe("account consumer leases", () => {
  it("refuses a new default consumer while shutdown still waits for an old stop", async () => {
    await startAccountConsumers(vi.fn());
    const entered = gate(); const ending = gate();
    await registerAccountConsumer({ userId, accessVersion: 0, kind: "agent", stop: async () => { entered.resolve(); await ending.promise; }, onError: vi.fn() });
    const closing = closeAccountConsumers();
    await entered.promise;
    try {
      await expect(registerAccountConsumer({ userId, accessVersion: 0, kind: "http", stop: vi.fn(), onError: vi.fn() })).rejects.toThrow("stopped");
    } finally {
      ending.resolve(); await closing; await closeAccountConsumers();
    }
  });

  it("accepts the existing collab hostname process instance identifier", async () => {
    const owner = runtime("host.local-42");
    const consumer = await owner.register({ userId, accessVersion: 0, kind: "ws", stop: vi.fn(), onError: vi.fn() });
    expect(consumer.isActive()).toBe(true);
    await consumer.release();
  });

  it("subscribes before exposing one complete leased identity and releases it without stopping work", async () => {
    const stop = vi.fn(); const onError = vi.fn();
    const handle = await runtime().register({ userId, accessVersion: 0, kind: "text", stop, onError });
    expect(handle.isActive()).toBe(true);
    expect(subscribers.size).toBe(1);
    const rows = [...values.values()].map((value) => JSON.parse(value));
    expect(rows).toEqual([expect.objectContaining({ userId, accessVersion: 0, kind: "text", instanceId: "one", bootId: "boot-one" })]);
    expect(mocks.set.mock.calls[0]?.slice(-2)).toEqual(["PX", 15000]);
    await handle.release(); await handle.release();
    expect(handle.isActive()).toBe(false);
    expect(values.size).toBe(0);
    expect(stop.mock.calls).toEqual([]);
  });

  it.each(["frozen", "gone"])("refuses initial %s admission without calling stop or writing a registry lease", async (status) => {
    mocks.state = { status, accessVersion: status === "gone" ? null : 1 };
    const stop = vi.fn();
    await expect(runtime().register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() })).rejects.toMatchObject({ code: status === "frozen" ? "account_frozen" : "session_ended" });
    expect(stop.mock.calls).toEqual([]); expect(values.size).toBe(0);
  });

  it.each(["wall", "mono"] as const)("blocks synchronously at the exact %s deadline and never revives", async (clock) => {
    const stop = vi.fn();
    const handle = await runtime().register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() });
    mocks[clock] = 14999; expect(handle.isActive()).toBe(true);
    mocks[clock] = 15000; expect(handle.isActive()).toBe(false);
    mocks[clock] = 0; expect(handle.isActive()).toBe(false);
    await flush(); expect(stop.mock.calls).toEqual([["interrupted"]]);
  });

  it("does not enable a lease whose initial SET reply arrived after its request-based deadline", async () => {
    const delayed = gate(); const stop = vi.fn();
    mocks.set.mockImplementationOnce(async (key: string, value: string) => { values.set(key, value); await delayed.promise; return "OK"; });
    const registering = runtime().register({ userId, accessVersion: 0, kind: "http", stop, onError: vi.fn() }).then((value) => ({ value }), (error: unknown) => ({ error }));
    await flush(); expect(mocks.set.mock.calls).toHaveLength(1);
    mocks.mono = 15001; delayed.resolve();
    const { error } = await registering as { error: Error };
    expect(error).toBeInstanceOf(Error); expect(error).not.toHaveProperty("code");
    expect(stop.mock.calls).toEqual([]); expect(values.size).toBe(0);
  });

  it("stops and reports a renewal dependency error without authorizing more output", async () => {
    const stop = vi.fn(); const onError = vi.fn();
    const handle = await runtime().register({ userId, accessVersion: 0, kind: "agent", stop, onError });
    mocks.setFailure = true; mocks.wall = 5000; mocks.mono = 5000;
    await vi.advanceTimersByTimeAsync(5000); await flush();
    expect(handle.isActive()).toBe(false); expect(stop.mock.calls).toEqual([["interrupted"]]);
    expect(onError.mock.calls.flat().map((error: Error) => error.message)).toContain("Registry unavailable");
  });

  it("holds freeze pending until the exact old consumer's asynchronous stop finishes", async () => {
    const stopped = gate(); const stop = vi.fn(async () => stopped.promise);
    const found = runtime();
    const handle = await found.register({ userId, accessVersion: 0, kind: "agent", stop, onError: vi.fn() });
    mocks.state = { status: "frozen", accessVersion: 1 };
    expect(await found.freeze(control)).toEqual({ status: "pending" });
    // A pending answer does not wait for this boot's own control; let it read authority and stop.
    await flush();
    expect(handle.isActive()).toBe(false); expect(stop.mock.calls).toEqual([["access_ended"]]);
    stopped.resolve(); await flush();
    expect(await found.freeze(control)).toEqual({ status: "completed" });
    expect(stop.mock.calls).toEqual([["access_ended"]]);
    const proofs = [...values.values()].map((value) => JSON.parse(value)).filter((row) => row.key === control.key);
    expect(proofs).toEqual(expect.arrayContaining([expect.objectContaining({ ...control, instanceId: "one", bootId: "boot-one" })]));
  });

  it("collects exact boot acknowledgements across two instances while retaining restored consumers", async () => {
    const one = runtime("one"); const two = runtime("two"); const first = vi.fn(); const second = vi.fn();
    await one.register({ userId, accessVersion: 0, kind: "ws", stop: first, onError: vi.fn() });
    await two.register({ userId, accessVersion: 0, kind: "agent", stop: second, onError: vi.fn() });
    mocks.state = { status: "frozen", accessVersion: 1 };
    await one.freeze(control); await flush();
    expect(await one.freeze(control)).toEqual({ status: "completed" });
    expect(first.mock.calls).toEqual([["access_ended"]]); expect(second.mock.calls).toEqual([["access_ended"]]);
    mocks.state = { status: "active", accessVersion: 1 };
    const freshStop = vi.fn();
    const restored = await two.register({ userId, accessVersion: 1, kind: "ws", stop: freshStop, onError: vi.fn() });
    expect(await one.freeze(control)).toEqual({ status: "completed" });
    expect(restored.isActive()).toBe(true); expect(freshStop.mock.calls).toEqual([]);
  });

  it("detects a missed freeze on authority renewal after restoration changed the version", async () => {
    const stop = vi.fn();
    const handle = await runtime().register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() });
    mocks.state = { status: "active", accessVersion: 1 }; mocks.wall = 5000; mocks.mono = 5000;
    await vi.advanceTimersByTimeAsync(5000); await flush();
    expect(handle.isActive()).toBe(false); expect(stop.mock.calls).toEqual([["access_ended"]]);
  });

  it.each(["close", "end", "error"])("stops for an interruption when the control subscription reports %s", async (event) => {
    const stop = vi.fn();
    const handle = await runtime().register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() });
    for (const sub of subscribers) sub.emit(event, new Error("Connection lost"));
    expect(handle.isActive()).toBe(false);
    await flush(); expect(stop.mock.calls).toEqual([["interrupted"]]);
  });

  it("stops for an interruption when the service shuts down", async () => {
    const found = runtime(); const stop = vi.fn();
    await found.register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() });
    await found.close();
    expect(stop.mock.calls).toEqual([["interrupted"]]);
  });

  it("keeps the first cause when a freeze arrives while an interrupted consumer is still stopping", async () => {
    const stopped = gate(); const stop = vi.fn(async () => stopped.promise);
    const found = runtime();
    const handle = await found.register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() });
    mocks.mono = 15000; expect(handle.isActive()).toBe(false);
    mocks.state = { status: "frozen", accessVersion: 1 };
    expect(await found.freeze(control)).toEqual({ status: "pending" });
    stopped.resolve(); await flush();
    expect(await found.freeze(control)).toEqual({ status: "completed" });
    expect(stop.mock.calls).toEqual([["interrupted"]]);
  });

  it("never revives a generated expired lease even if either local clock moves backwards", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 1000000 }), fc.integer({ min: 0, max: 1000000 }), fc.boolean(), async (origin, extra, wallFirst) => {
      mocks.wall = origin; mocks.mono = origin;
      const found = runtime(); const stop = vi.fn();
      const handle = await found.register({ userId, accessVersion: 0, kind: "ws", stop, onError: vi.fn() });
      expect(handle.isActive()).toBe(true);
      if (wallFirst) mocks.wall = origin + 15000 + extra;
      else mocks.mono = origin + 15000 + extra;
      expect(handle.isActive()).toBe(false);
      mocks.wall = 0; mocks.mono = 0;
      expect(handle.isActive()).toBe(false);
      await flush(); expect(stop.mock.calls).toEqual([["interrupted"]]);
      await found.close();
    }), { seed: 22642, numRuns: 100 });
  });
});

describe("counting live consumers by kind (inner#2522)", () => {
  const otherUser = "00000000-0000-4000-8000-000000002522";

  it("counts every user's live consumers of each asked kind across instances, and nothing else", async () => {
    mocks.wall = Date.now();
    const one = runtime("one"); const two = runtime("two");
    const handles = [
      await one.register({ userId, accessVersion: 0, kind: "agent", stop: vi.fn(), onError: vi.fn() }),
      await two.register({ userId: otherUser, accessVersion: 0, kind: "agent", stop: vi.fn(), onError: vi.fn() }),
      await one.register({ userId: otherUser, accessVersion: 0, kind: "agent-admission", stop: vi.fn(), onError: vi.fn() }),
      await two.register({ userId, accessVersion: 0, kind: "text", stop: vi.fn(), onError: vi.fn() }),
      await one.register({ userId, accessVersion: 0, kind: "ws", stop: vi.fn(), onError: vi.fn() }),
      await two.register({ userId, accessVersion: 0, kind: "http", stop: vi.fn(), onError: vi.fn() }),
    ];
    // A freeze acknowledgement lives beside the consumer records and is not one.
    values.set("consumer-test:account-freeze-ack:bo-x:one:boot-one", JSON.stringify({ kind: "agent" }));

    expect(await countAccountConsumers(["agent", "agent-admission", "text", "mcp"])).toEqual({ agent: 2, "agent-admission": 1, text: 1, mcp: 0 });

    for (const handle of handles) await handle.release();
    expect(await countAccountConsumers(["agent", "agent-admission", "text"])).toEqual({ agent: 0, "agent-admission": 0, text: 0 });
  });

  it("stops counting a consumer whose lease ran out, as when its instance died", async () => {
    mocks.wall = Date.now();
    await runtime("one").register({ userId, accessVersion: 0, kind: "agent", stop: vi.fn(), onError: vi.fn() });
    expect(await countAccountConsumers(["agent"])).toEqual({ agent: 1 });
    vi.setSystemTime(mocks.wall + 15000);
    expect(await countAccountConsumers(["agent"])).toEqual({ agent: 0 });
  });

  it("keeps no live set for a kind the drain does not count, so its registry writes stay one SET and one DEL", async () => {
    const handle = await runtime("one").register({ userId, accessVersion: 0, kind: "http", stop: vi.fn(), onError: vi.fn() });
    await handle.release();
    expect([...zsets.keys()]).toEqual([]);
    expect(redis.multi).not.toHaveBeenCalled();
  });

  it("scores and counts on the Redis clock, whatever the instance's own wall clock says", async () => {
    mocks.wall = Date.now() + 60_000;
    await runtime("one").register({ userId, accessVersion: 0, kind: "agent", stop: vi.fn(), onError: vi.fn() });
    expect(await countAccountConsumers(["agent"])).toEqual({ agent: 1 });
    vi.setSystemTime(Date.now() + 15_000);
    expect(await countAccountConsumers(["agent"])).toEqual({ agent: 0 });
  });

  it("reads every kind in one transaction, so a hand-over between kinds is never seen as zero", async () => {
    const reads = vi.spyOn(redis, "multi");
    await countAccountConsumers(["agent", "agent-admission", "text"]);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("answers zero for every asked kind when no consumer is registered", async () => {
    expect(await countAccountConsumers(["agent", "text"])).toEqual({ agent: 0, text: 0 });
  });
});

describe("account access runtime configuration", () => {
  it("keeps defaults explicit and renewal inside the lease", () => {
    expect(accountAccessConfigSchema.parse({})).toEqual({ lease_ms: 15000, renew_ms: 5000, scan_batch: 100 });
    for (const value of [{ lease_ms: 0 }, { renew_ms: 0 }, { renew_ms: 15000 }, { scan_batch: 0 }, { other: true }]) expect(accountAccessConfigSchema.safeParse(value).success).toBe(false);
  });
});
