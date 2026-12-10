// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Run-once's record, apart from HTTP (inner#2291 design 4.7): core splits the
 * claim, the lease and the stored answer out of the Hono middleware into
 * functions that know no transport, so collab can run an annotation request
 * once per caller and request id the way the server runs a press once per
 * `Idempotency-Key`. The server middleware keeps using them; its cases are in
 * `run-once.integration.test.ts`.
 *
 * Against a real Redis, as the middleware's cases are: the claim, the renewal
 * and the finish are Lua scripts. The lease is 300 ms so a case can outlive it.
 */

import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import crypto from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  createRunRecords,
  env,
  getRedis,
  initCore,
  initLogger,
  type RunContext,
  type RunOnceEvent,
  type RunRecords,
} from "@breatic/core";
import { IDEMPOTENCY_RETENTION_SECONDS } from "@breatic/shared";

const LEASE_MS = 300;

/**
 * Sleep for real time.
 * @param ms - How long.
 * @returns A promise that resolves after `ms`.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

let events: RunOnceEvent[] = [];
let records: RunRecords;

/**
 * One annotation request's record context.
 * @param userId - The caller.
 * @param key - The request id.
 * @returns The context.
 */
function annotation(userId = "user-a", key: string = crypto.randomUUID()): RunContext {
  return { userId, scope: "annotation", key };
}

/**
 * The Redis keys holding a request's record.
 * @param ctx - The request.
 * @returns The keys, whatever service segment the record is kept under.
 */
async function keysOf(ctx: RunContext): Promise<string[]> {
  return getRedis().keys(`${env.REDIS_KEY_PREFIX}:*:${ctx.userId}:${ctx.scope}:${ctx.key}`);
}

beforeAll(() => {
  initCore(process.env);
  initLogger("run-once-records-test", {
    logsRoot: resolve(tmpdir(), "breatic-test-logs"),
    debug: false,
    console: "none",
  });
  records = createRunRecords({
    redis: getRedis,
    keyPrefix: () => env.REDIS_KEY_PREFIX,
    leaseMs: () => LEASE_MS,
    report: (event) => {
      events.push(event);
    },
  });
});

afterEach(() => {
  events = [];
  vi.restoreAllMocks();
});

describe("run-once records without a transport", () => {
  it("claims a fresh request for this run", async () => {
    const claim = await records.claim(annotation(), "fp-a");
    expect(claim.state).toBe("claimed");
    expect(claim.state === "claimed" && typeof claim.owner === "string" && claim.owner.length > 0).toBe(true);
  });

  it("answers running to the same request while the first still runs", async () => {
    const ctx = annotation();
    await records.claim(ctx, "fp-a");
    expect(await records.claim(ctx, "fp-a")).toEqual({ state: "running" });
  });

  it("answers mismatch to the same request id with other content, running or done", async () => {
    const ctx = annotation();
    const claim = await records.claim(ctx, "fp-a");
    expect(await records.claim(ctx, "fp-b")).toEqual({ state: "mismatch" });
    if (claim.state !== "claimed") throw new Error("not claimed");
    await records.finish(ctx, claim.owner, "fp-a", { ok: true });
    expect(await records.claim(ctx, "fp-b")).toEqual({ state: "mismatch" });
  });

  it("hands back the stored answer once finished, without claiming again", async () => {
    const ctx = annotation();
    const claim = await records.claim(ctx, "fp-a");
    if (claim.state !== "claimed") throw new Error("not claimed");
    const answer = { id: ctx.key, ok: false, error: { code: "FORBIDDEN", message: "locked" } };
    await records.finish(ctx, claim.owner, "fp-a", answer);
    expect(await records.claim(ctx, "fp-a")).toEqual({ state: "done", answer });
    expect(await records.claim(ctx, "fp-a")).toEqual({ state: "done", answer });
  });

  it("keeps the finished answer for the scope's retention", async () => {
    const ctx = annotation();
    const claim = await records.claim(ctx, "fp-a");
    if (claim.state !== "claimed") throw new Error("not claimed");
    await records.finish(ctx, claim.owner, "fp-a", { ok: true });
    const keys = await keysOf(ctx);
    expect(keys).toHaveLength(1);
    const ttl = await getRedis().ttl(keys[0]!);
    expect(ttl).toBeGreaterThan(IDEMPOTENCY_RETENTION_SECONDS.annotation - 5);
    expect(ttl).toBeLessThanOrEqual(IDEMPOTENCY_RETENTION_SECONDS.annotation);
  });

  it("keys per caller", async () => {
    const key = crypto.randomUUID();
    await records.claim(annotation("user-a", key), "fp-a");
    expect((await records.claim(annotation("user-b", key), "fp-a")).state).toBe("claimed");
  });

  it("keeps the claim while its lease is renewed, and frees it once nobody renews", async () => {
    const ctx = annotation();
    const claim = await records.claim(ctx, "fp-a");
    if (claim.state !== "claimed") throw new Error("not claimed");
    const lease = records.keepLease(ctx, claim.owner);
    await sleep(LEASE_MS * 3);
    expect(await records.claim(ctx, "fp-a")).toEqual({ state: "running" });
    await lease.stop();
    await sleep(LEASE_MS + 100);
    expect((await records.claim(ctx, "fp-a")).state).toBe("claimed");
  });

  it("leaves a record another run took over alone, and reports it", async () => {
    const ctx = annotation();
    const first = await records.claim(ctx, "fp-a");
    if (first.state !== "claimed") throw new Error("not claimed");
    await sleep(LEASE_MS + 100);
    const second = await records.claim(ctx, "fp-a");
    if (second.state !== "claimed") throw new Error("not taken over");
    await records.finish(ctx, first.owner, "fp-a", { ok: true, run: 1 });
    expect(await records.claim(ctx, "fp-a")).toEqual({ state: "running" });
    expect(events).toContainEqual({ kind: "lease_lost", ...ctx });
  });
});
