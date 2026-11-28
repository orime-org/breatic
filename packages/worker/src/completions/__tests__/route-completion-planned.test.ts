// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the pull loop does with a planned job's `mini_tool` message (inner#2072 design 4.2 wake row, 4.14 "提前结算", F14).
 *
 * The message wakes its waiter as every wake message does. Besides, a planned run's or analysis's message wakes the run's
 * settlement through the domain's one idempotent wake, whatever state the waiter is in, and a wake that moved the
 * settlement earlier enqueues it at once under its new version; a video preparation's message wakes its settle pickup
 * (`<jobId>-settle`). The message is acknowledged only when the waiter and the wake are both handled; either one that must
 * be tried again retries the whole message.
 */

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const h = vi.hoisted(() => ({ wake: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

const PULL = { wait_ms: 20_000, batch_size: 10, visibility_timeout_ms: 60_000, wake_retry_delay_ms: 1_000, error_backoff_ms: 5_000 };

vi.mock("@breatic/core", () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({ completion_pull: PULL }),
}));
vi.mock("@breatic/domain", () => ({
  measuredFromMessage: vi.fn(),
  wakeMiniToolSettlement: h.wake,
  VIDEO_PRESENTATION_QUEUE: "video-presentation",
}));

const { routeCompletion } = await import("@worker/completions/route-completion.js");

const RUN = "11111111-1111-4111-8111-111111111111";
const CHUNK_JOB = `${RUN}:composite:1:a1`;
const DUE = { taskId: RUN, settlementVersion: 4 };
const PLANNED = { kind: "mini_tool", waiter: { queue: "tasks", jobId: RUN }, objectId: CHUNK_JOB, source: "do-mini-tool-1", status: "done" };
const PREPARATION = "prep-job-1";
const PRESENTATION = { ...PLANNED, waiter: { queue: "video-presentation", jobId: PREPARATION }, objectId: `${PREPARATION}:unit:3` };

/** A queued job as BullMQ hands it back. */
interface FakeJob { getState: Mock; promote: Mock }

/**
 * A queued job in one state.
 * @param state - What `getState()` answers.
 * @returns The job.
 */
function job(state: string): FakeJob {
  return { getState: vi.fn(async () => state), promote: vi.fn(async () => undefined) };
}

/**
 * The router's queues: jobs by `queue/jobId`, and the settlement enqueue.
 * @param found - The jobs present.
 * @returns The lookup.
 */
function queues(found: Record<string, FakeJob | undefined>): { getJob: Mock; enqueueSettlement: Mock } {
  return {
    getJob: vi.fn(async (queue: string, jobId: string) => found[`${queue}/${jobId}`]),
    enqueueSettlement: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  h.wake.mockReset().mockResolvedValue(null);
  h.info.mockReset(); h.warn.mockReset(); h.error.mockReset();
});

describe("a planned run's message wakes its settlement", () => {
  it.each([
    ["gone", undefined], ["completed", job("completed")], ["failed", job("failed")], ["delayed", job("delayed")],
  ] as const)("calls the settlement wake with the waiter's task and the message's job when the waiter is %s", async (_state, waiter) => {
    const q = queues({ [`tasks/${RUN}`]: waiter });
    const decision = await routeCompletion(PLANNED, q);
    expect(h.wake).toHaveBeenCalledExactlyOnceWith({ taskId: RUN, jobId: CHUNK_JOB });
    expect(decision).toEqual({ ack: true });
  });

  it("enqueues the settlement at once under the new version the wake returns", async () => {
    h.wake.mockResolvedValue(DUE);
    const q = queues({ [`tasks/${RUN}`]: undefined });
    expect(await routeCompletion(PLANNED, q)).toEqual({ ack: true });
    expect(q.enqueueSettlement).toHaveBeenCalledExactlyOnceWith(DUE);
  });

  it("enqueues nothing when the wake changed nothing", async () => {
    const q = queues({ [`tasks/${RUN}`]: job("completed") });
    await routeCompletion(PLANNED, q);
    expect(q.enqueueSettlement).not.toHaveBeenCalled();
  });

  it("retries the whole message while the waiter is active, and a retry the wake answers with nothing enqueues no second read", async () => {
    const q = queues({ [`tasks/${RUN}`]: job("active") });
    h.wake.mockResolvedValueOnce(DUE).mockResolvedValue(null);
    expect(await routeCompletion(PLANNED, q)).toEqual({ ack: false, delayMs: PULL.wake_retry_delay_ms });
    expect(await routeCompletion(PLANNED, q)).toEqual({ ack: false, delayMs: PULL.wake_retry_delay_ms });
    expect(h.wake).toHaveBeenCalledTimes(2);
    expect(q.enqueueSettlement).toHaveBeenCalledTimes(1);
  });

  it("does not acknowledge when the wake fails, and logs it", async () => {
    h.wake.mockRejectedValue(new Error("db down"));
    const waiter = job("delayed");
    const decision = await routeCompletion(PLANNED, queues({ [`tasks/${RUN}`]: waiter }));
    expect(decision).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
    expect(h.error).toHaveBeenCalled();
  });

  it("does not acknowledge when the settlement enqueue fails", async () => {
    h.wake.mockResolvedValue(DUE);
    const q = queues({ [`tasks/${RUN}`]: undefined });
    q.enqueueSettlement.mockRejectedValue(new Error("redis down"));
    expect(await routeCompletion(PLANNED, q)).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
  });
});

describe("a video preparation's message", () => {
  it("promotes the sleeping preparation job on the video-presentation queue", async () => {
    const preparation = job("delayed");
    const q = queues({ [`video-presentation/${PREPARATION}`]: preparation });
    expect(await routeCompletion(PRESENTATION, q)).toEqual({ ack: true });
    expect(preparation.promote).toHaveBeenCalledOnce();
    expect(h.wake).not.toHaveBeenCalled();
  });

  it("promotes a sleeping settle pickup when the preparation has ended", async () => {
    const settle = job("delayed");
    const q = queues({ [`video-presentation/${PREPARATION}`]: job("failed"), [`video-presentation/${PREPARATION}-settle`]: settle });
    expect(await routeCompletion(PRESENTATION, q)).toEqual({ ack: true });
    expect(q.getJob).toHaveBeenCalledWith("video-presentation", `${PREPARATION}-settle`);
    expect(settle.promote).toHaveBeenCalledOnce();
  });

  it.each(["waiting", "active"])("retries the message while the settle pickup is %s", async (state) => {
    const settle = job(state);
    const q = queues({ [`video-presentation/${PREPARATION}`]: undefined, [`video-presentation/${PREPARATION}-settle`]: settle });
    expect(await routeCompletion(PRESENTATION, q)).toEqual({ ack: false, delayMs: PULL.wake_retry_delay_ms });
    expect(settle.promote).not.toHaveBeenCalled();
  });

  it.each([["gone", undefined], ["completed", job("completed")]] as const)("acknowledges when the settle pickup is %s", async (_state, settle) => {
    const q = queues({ [`video-presentation/${PREPARATION}`]: job("completed"), [`video-presentation/${PREPARATION}-settle`]: settle });
    expect(await routeCompletion(PRESENTATION, q)).toEqual({ ack: true });
  });
});
