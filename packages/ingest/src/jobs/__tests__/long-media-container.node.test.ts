// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Cloudflare `LongMediaContainer`'s own container handling, which the
 * other platforms' attempt work leaves as it is (inner#2181 design 5.2.2 "Cloudflare
 * 一支不变"; attempt serialization test spec ACF-01, ACF-02, ACF-04, layer
 * `CF`): the container stop (`onStop`), a cancel and the deadline
 * (`expireJob`), and a segment start the container refuses.
 *
 * The `Container` base needs a runtime with containers enabled, which neither
 * test pool has (the workerd pool binds `LONG_MEDIA` to the container-less
 * `LongMediaJobTestObject`), so it is replaced by a stand-in that records what
 * the class asks of it. The object's SQLite is `node:sqlite` behind the
 * `ctx.storage.sql` shape the class reads, and the completion announcer is
 * replaced: what it writes is not asserted here. Runs on Node.
 */

import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as announcerModule from "@ingest/jobs/long-media-announcer.js";
import { LongMediaJobStore, type LongMediaSqlValue } from "@ingest/jobs/long-media-store.js";
import { cloudflareLongMediaTransactions } from "@ingest/platform/cloudflare/long-media-transactions.js";
import { plannedJob } from "@ingest/platform/__tests__/contracts/long-media-store-contract.js";

const runtime = vi.hoisted(() => ({
  destroys: 0,
  starts: 0,
  outbound: [] as Record<string, unknown>[],
  fetchStatus: 202,
}));

vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} } }));
vi.mock("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
vi.mock("@cloudflare/containers", () => ({
  Container: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
    async start(): Promise<void> { runtime.starts += 1; }
    async destroy(): Promise<void> { runtime.destroys += 1; }
    async setOutboundByHosts(value: Record<string, unknown>): Promise<void> { runtime.outbound.push(value); }
    async schedule(): Promise<{ id: string }> { return { id: "schedule-1" }; }
    deleteSchedules(): void {}
    async containerFetch(): Promise<Response> { return new Response(null, { status: runtime.fetchStatus }); }
  },
}));
// The announcer writes completion messages through `COMPLETIONS`; nothing here asserts them.
vi.mock("@ingest/jobs/long-media-announcer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof announcerModule>()),
  LongMediaAnnouncer: class {
    poke(): Promise<void> { return Promise.resolve(); }
    retry(): Promise<void> { return Promise.resolve(); }
  },
  announcingStore: <T>(store: T): T => store,
}));

const { LongMediaContainer } = await import("@ingest/jobs/long-media-container.js");

const T0 = 1_800_000_000_000;
const HOUR = 60 * 60_000;

/**
 * Durable Object state over an in-memory SQLite, in the shape the class reads.
 * @returns The state.
 */
function objectState(): { state: unknown; storage: DurableObjectStorage } {
  const db = new DatabaseSync(":memory:");
  const held = new Map<string, unknown>();
  const storage = {
    sql: {
      exec: (query: string, ...params: LongMediaSqlValue[]) => {
        // A schema entry may hold several statements, which only `exec` runs; nothing reads rows from it.
        if (/^\s*CREATE\b/i.test(query)) {
          db.exec(query);
          return { toArray: () => [], one: () => undefined };
        }
        const rows = db.prepare(query).all(...params);
        return { toArray: () => rows, one: () => rows[0] };
      },
    },
    transaction: async <T>(fn: () => Promise<T>): Promise<T> => {
      db.exec("BEGIN");
      try {
        const result = await fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    get: async (key: string): Promise<unknown> => held.get(key),
    put: async (key: string, value: unknown): Promise<void> => void held.set(key, value),
    delete: async (key: string): Promise<boolean> => held.delete(key),
    setAlarm: async (): Promise<void> => undefined,
  } as unknown as DurableObjectStorage;
  return { state: { id: { toString: (): string => "long-media-object-1" }, container: { running: true }, storage }, storage };
}

/**
 * A container object holding job j1 running with its segments planned, and a store over the same storage.
 * @param segments - How many segments the plan cuts.
 * @returns The object, the job's store and its id.
 */
async function runningJob(segments = 2): Promise<{ object: InstanceType<typeof LongMediaContainer>; store: LongMediaJobStore; storage: DurableObjectStorage; jobId: string }> {
  const { state, storage } = objectState();
  const head = vi.fn(async () => null);
  const object = new LongMediaContainer(state as never, { BUCKET: { head } } as never);
  const jobId = "op-1:source-0";
  const store = new LongMediaJobStore(cloudflareLongMediaTransactions(storage), jobId);
  await plannedJob(store, jobId, segments, segments);
  return { object, store, storage, jobId };
}

/**
 * Whether the job's row says a container is running (the snapshot leaves the flag out).
 * @param storage - The object's storage.
 * @param jobId - The job.
 * @returns The flag.
 */
function activeContainer(storage: DurableObjectStorage, jobId: string): boolean {
  return storage.sql.exec<{ active_container: number }>("SELECT active_container FROM long_media_jobs WHERE job_id = ?", jobId).one().active_container === 1;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  runtime.destroys = 0;
  runtime.starts = 0;
  runtime.outbound.length = 0;
  runtime.fetchStatus = 202;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ACF-01: the container stops while the job runs with segments encoding", () => {
  it("ACF-01: onStop closes the routes, makes the interrupted segments retryable, gives the latest attempt stop then gone, and the job reads stopped", async () => {
    const { object, store, storage, jobId } = await runningJob();
    await object.startMediaSegments();
    await store.transition({ type: "containerStarted" }, Date.now());
    expect(activeContainer(storage, jobId)).toBe(true);
    expect((await store.readSegments()).filter((segment) => segment.status === "encoding")).toHaveLength(2);
    const attempt = (await store.latestAttempt())!;
    expect(attempt.phase).toBe("running");
    runtime.outbound.length = 0;

    await object.onStop({ exitCode: 137, reason: "exit" });

    expect(runtime.outbound).toEqual([{}]);
    expect((await store.readSegments()).filter((segment) => segment.status === "encoding")).toEqual([]);
    // stop (running -> stopping, its destroy owed) then gone (stopping -> stopped), the destroy acknowledged.
    expect(await store.latestAttempt()).toMatchObject({ attemptId: attempt.attemptId, phase: "stopped" });
    expect((await store.pendingAttemptEffects()).filter((record) => record.attemptId === attempt.attemptId && record.effect === "destroy")).toEqual([]);
    expect((await store.report())?.phase).toBe("running");
    expect(activeContainer(storage, jobId)).toBe(false);
  });

  it("ACF-01: a job already stopping (terminal intent set) is released without recovering its segments", async () => {
    const { object, store } = await runningJob();
    await object.startMediaSegments();
    await store.transition({ type: "containerStarted" }, Date.now());
    await store.transition({ type: "cancel" }, Date.now());
    const recover = vi.spyOn(LongMediaJobStore.prototype, "prepareSegmentWriteRecovery");

    await object.onStop({ exitCode: 0, reason: "exit" });

    expect(recover).not.toHaveBeenCalled();
    expect((await store.report())?.phase).toBe("cancelled");
  });
});

describe("ACF-02: a cancel and the deadline stop the container only when one is running", () => {
  it.each(["cancel", "expireJob"] as const)("ACF-02: %s with a container running destroys it once", async (how) => {
    const { object, store, storage, jobId } = await runningJob();
    await store.transition({ type: "containerStarted" }, Date.now());
    expect(activeContainer(storage, jobId)).toBe(true);
    if (how === "cancel") await object.cancel(jobId, T0 + HOUR);
    else {
      vi.setSystemTime(T0 + 2 * HOUR);
      await object.expireJob();
    }
    expect(runtime.destroys).toBe(1);
    expect((await store.report())?.phase).toBe("stopping");
  });

  it.each([
    ["cancel", "cancelled"],
    ["expireJob", "expired"],
  ] as const)("ACF-02: %s with no container running applies stopped at once and destroys nothing", async (how, phase) => {
    const { object, store, storage, jobId } = await runningJob();
    expect(activeContainer(storage, jobId)).toBe(false);
    if (how === "cancel") await object.cancel(jobId, T0 + HOUR);
    else {
      vi.setSystemTime(T0 + 2 * HOUR);
      await object.expireJob();
    }
    expect(runtime.destroys).toBe(0);
    expect((await store.report())?.phase).toBe(phase);
  });
});

describe("ACF-04: a segment start the container refuses", () => {
  it("ACF-04: a non-202 answer fails the session attempt, makes the job fatal, destroys once and notes ingest_long_media_segment_container_start_failed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { object, store, jobId } = await runningJob();
    const attempt = (await store.latestAttempt())!;
    runtime.fetchStatus = 503;

    await expect(object.startMediaSegments()).rejects.toThrow("503");

    expect(runtime.destroys).toBe(1);
    // failure on a running attempt: running -> stopping, its destroy owed.
    expect(await store.latestAttempt()).toMatchObject({ attemptId: attempt.attemptId, phase: "stopping" });
    expect(await store.report()).toMatchObject({ phase: "stopping", terminalIntent: "failed" });
    expect(logged).toHaveBeenCalledWith("ingest_long_media_segment_container_start_failed", expect.objectContaining({ jobId }));
  });
});
