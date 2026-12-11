// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { createAccountConsumerRuntime, initCore, withActorAdmission, getStreamRedis, env, type AccountConsumerRuntime } from "@breatic/core";
import { waitUntilBlockedOn } from "./lock-probe.js";

let sql: ReturnType<typeof postgres>;
const runtimes: AccountConsumerRuntime[] = [];
const errors: unknown[] = [];

/** One process boot with a genuinely independent Redis subscription socket. */
function runtime(): AccountConsumerRuntime {
  const found = createAccountConsumerRuntime({ instanceId: randomUUID(), bootId: randomUUID(), onError: (error) => errors.push(error) });
  runtimes.push(found); return found;
}

/** A gate whose release is owned entirely by the current test. */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Create the actor whose version controls the test's consumers. */
async function account(): Promise<string> {
  const userId = randomUUID();
  await sql`insert into users(id,email) values(${userId},${`${userId}@example.test`})`;
  return userId;
}

/** Commit the same actor-lock ordering a real management freeze uses. */
async function freezeAccount(userId: string): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${userId}`}))`;
    await tx`update users set frozen_at=now(),freeze_reason='consumer test',access_version=1 where id=${userId}`;
  });
}

beforeAll(() => { initCore(process.env); sql = postgres(inject("DATABASE_URL"), { max: 5 }); });
afterAll(async () => {
  for (const found of runtimes) await found.close();
  await sql?.end({ timeout: 1 });
  expect(errors).toEqual([]);
});

describe("account consumer authority across real Redis subscriptions", () => {
  it("waits for both boots' finalizers and leaves a restored identity untouched by old control", async () => {
    const userId = await account(); const one = runtime(); const two = runtime();
    const pendingStop = gate(); const enteredFirstStop = gate(); const enteredSecondStop = gate();
    let firstStops = 0; let secondStops = 0; let restoredStops = 0;
    const activeInStop: { first?: boolean; second?: boolean } = {};
    const first = await one.register({ userId, accessVersion: 0, kind: "ws", stop: () => { firstStops += 1; activeInStop.first = first.isActive(); enteredFirstStop.resolve(); }, onError: (error) => errors.push(error) });
    const second = await two.register({ userId, accessVersion: 0, kind: "agent", stop: async () => { secondStops += 1; activeInStop.second = second.isActive(); enteredSecondStop.resolve(); await pendingStop.promise; }, onError: (error) => errors.push(error) });
    const control = { key: `bo-${randomUUID()}`, userId, cutoffVersion: 1 };
    await freezeAccount(userId);
    try {
      expect(await one.freeze(control)).toEqual({ status: "pending" });
      // Each boot invalidates its consumers only after its own authority read, in no fixed order across boots.
      await Promise.all([enteredFirstStop.promise, enteredSecondStop.promise]);
      expect(activeInStop).toEqual({ first: false, second: false });
      expect(first.isActive()).toBe(false); expect(second.isActive()).toBe(false);
      expect(firstStops).toBe(1); expect(secondStops).toBe(1);
      expect(await one.freeze(control)).toEqual({ status: "pending" });
    } finally { pendingStop.resolve(); }
    await vi.waitFor(async () => expect(await one.freeze(control)).toEqual({ status: "completed" }));
    await sql`update users set frozen_at=null,freeze_reason=null where id=${userId}`;
    const restored = await two.register({ userId, accessVersion: 1, kind: "ws", stop: () => { restoredStops += 1; }, onError: (error) => errors.push(error) });
    expect(await one.freeze(control)).toEqual({ status: "completed" });
    expect(restored.isActive()).toBe(true); expect(restoredStops).toBe(0);
    await restored.release();
  });

  it("registers inside an existing actor transaction before a competing freeze can commit", async () => {
    const userId = await account(); const found = runtime(); const entered = gate(); const release = gate(); let stops = 0;
    const admitted = withActorAdmission(userId, async () => {
      const handle = await found.register({ userId, accessVersion: 0, kind: "text", stop: () => { stops += 1; }, onError: (error) => errors.push(error) });
      entered.resolve(); await release.promise; return handle;
    });
    await entered.promise;
    const freezing = freezeAccount(userId);
    try { await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]); }
    finally { release.resolve(); await freezing; }
    const handle = await admitted;
    await vi.waitFor(async () => expect(await found.freeze({ key: `bo-${randomUUID()}`, userId, cutoffVersion: 1 })).toEqual({ status: "completed" }));
    expect(handle.isActive()).toBe(false); expect(stops).toBe(1);
  });

  it("does not claim completion while an unacknowledged leased old boot still exists", async () => {
    const userId = await account(); const found = runtime(); await freezeAccount(userId);
    const instanceId = randomUUID(); const bootId = randomUUID(); const consumerId = randomUUID();
    const key = `${env.REDIS_KEY_PREFIX}:account-consumer:${userId}:${instanceId}:${bootId}:${consumerId}`;
    const redis = getStreamRedis();
    await redis.set(key, JSON.stringify({ userId, accessVersion: 0, instanceId, bootId, consumerId, kind: "ws", state: "active" }), "PX", 15000);
    const control = { key: `bo-${randomUUID()}`, userId, cutoffVersion: 1 };
    try {
      expect(await found.freeze(control)).toEqual({ status: "pending" });
      await redis.pexpire(key, 1);
      await vi.waitFor(async () => expect(await found.freeze(control)).toEqual({ status: "completed" }));
    } finally { await redis.del(key); }
  });

  it("does not register or stop nonexistent work when authority has already frozen the actor", async () => {
    const userId = await account(); const found = runtime(); await freezeAccount(userId); let stops = 0;
    await expect(found.register({ userId, accessVersion: 0, kind: "ws", stop: () => { stops += 1; }, onError: (error) => errors.push(error) })).rejects.toMatchObject({ code: "account_frozen" });
    expect(stops).toBe(0);
  });
});
