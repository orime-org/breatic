// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the worker service's pull loop does with one completion message
 * (inner#2072 design 4.2, F4, F5).
 *
 * A wake message names the job waiting on it (`{queue, jobId}`): the job is
 * promoted out of the delayed set, and a job that is not delayed yet has the
 * message retried. An upload-finished, fetch-finished or media-info message is
 * registered directly through the domain's `settleMeasuredUpload`. A message
 * that cannot be processed because the database or Redis failed is not
 * acknowledged; one that names no recognisable waiter is acknowledged and
 * logged.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const h = vi.hoisted(() => ({
  settleMeasuredUpload: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

/** The pull-loop figures `config/worker.yaml` gives (design 4.4). */
const PULL = {
  wait_ms: 20_000,
  batch_size: 10,
  visibility_timeout_ms: 60_000,
  wake_retry_delay_ms: 1_000,
  error_backoff_ms: 5_000,
};

vi.mock("@breatic/core", () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({ poll_interval: 3_000, completion_pull: PULL }),
}));
vi.mock("@breatic/domain", async () => ({
  // The real mapping, so a message reaches registration as production reads it.
  measuredFromMessage: (await import("@domain/asset/measured-message.js")).measuredFromMessage,
  uploadFinishService: { settleMeasuredUpload: h.settleMeasuredUpload },
  settleMeasuredUpload: h.settleMeasuredUpload,
  INGEST_SIDE_EFFECT_EVENTS: {},
  urlIngestFailureLevel: () => "info",
  // A mini_tool message to the tasks queue also wakes its run's settlement; these runs have none.
  wakeMiniToolSettlement: async () => null,
  VIDEO_PRESENTATION_QUEUE: "video-presentation",
}));

const { routeCompletion } = await import("@worker/completions/route-completion.js");

const KEY = "image/2026-11-19/1_00000000-0000-4000-8000-000000000001.png";
const TASK = "11111111-1111-4111-8111-111111111111";

/**
 * The id a Workflows instance gets from its key (design 4.8).
 * @param prefix - The instance kind.
 * @param key - The storage key.
 * @returns The instance id.
 */
function instanceId(prefix: string, key: string): string {
  return `${prefix}_${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 40)}`;
}

const REPORT = {
  storageKey: KEY,
  sha256: "a".repeat(64),
  sizeBytes: 1_000,
  contentType: "image/png",
  width: 10,
  height: 20,
};

/** REPORT as the message schema reads it, which is what registration is handed: what it lacks reads as none. */
const PARSED_REPORT = { ...REPORT, durationSeconds: null, cover: null, upright: null };

const MINI_TOOL = {
  kind: "mini_tool",
  waiter: { queue: "tasks", jobId: "job-1" },
  objectId: TASK,
  source: "do-mini-tool-1",
  status: "done",
};

const WEB_ANIMATION = {
  kind: "web_animation",
  waiter: { queue: "timeline", jobId: "exec-1" },
  objectId: "exec-1",
  source: "do-web-animation-1",
  status: "progress",
};

const UPLOAD_FINISHED = {
  kind: "upload_finished",
  objectId: KEY,
  source: instanceId("up", KEY),
  status: "done",
  report: REPORT,
};

const MEDIA = { width: 640, height: 480, durationSeconds: null };

/** A queued job as BullMQ hands it back. */
interface FakeJob {
  getState: Mock;
  promote: Mock;
}

/**
 * A queued job in one state.
 * @param state - What `getState()` answers.
 * @returns The job.
 */
function job(state: string): FakeJob {
  return {
    getState: vi.fn(async () => state),
    promote: vi.fn(async () => undefined),
  };
}

/**
 * The queues the router finds jobs in.
 * @param found - The job every lookup answers, or undefined for none.
 * @returns The lookup.
 */
function queues(found: FakeJob | undefined): { getJob: Mock; enqueueSettlement: Mock } {
  return { getJob: vi.fn(async () => found), enqueueSettlement: vi.fn() };
}

beforeEach(() => {
  h.settleMeasuredUpload.mockReset().mockResolvedValue({ outcome: { status: "registered" } });
  h.info.mockReset();
  h.warn.mockReset();
  h.error.mockReset();
});

describe("a wake message", () => {
  it("promotes a delayed job named by its waiter and acknowledges", async () => {
    const waiting = job("delayed");
    const q = queues(waiting);

    const decision = await routeCompletion(MINI_TOOL, q);

    expect(q.getJob).toHaveBeenCalledWith("tasks", "job-1");
    expect(waiting.promote).toHaveBeenCalledOnce();
    expect(decision).toEqual({ ack: true });
  });

  it("looks a web-animation job up on the timeline queue", async () => {
    const waiting = job("delayed");
    const q = queues(waiting);

    await routeCompletion(WEB_ANIMATION, q);

    expect(q.getJob).toHaveBeenCalledWith("timeline", "exec-1");
    expect(waiting.promote).toHaveBeenCalledOnce();
  });

  it("acknowledges a message whose job is gone", async () => {
    expect(await routeCompletion(MINI_TOOL, queues(undefined))).toEqual({ ack: true });
  });

  it.each(["waiting", "active"])("retries a message whose job is %s, after the wake retry delay", async (state) => {
    const running = job(state);

    const decision = await routeCompletion(MINI_TOOL, queues(running));

    expect(running.promote).not.toHaveBeenCalled();
    expect(decision).toEqual({ ack: false, delayMs: PULL.wake_retry_delay_ms });
  });

  it.each(["completed", "failed"])("acknowledges a message whose job is %s without promoting it", async (state) => {
    const ended = job(state);

    const decision = await routeCompletion(MINI_TOOL, queues(ended));

    expect(ended.promote).not.toHaveBeenCalled();
    expect(decision).toEqual({ ack: true });
  });

  it("retries a message whose promote threw", async () => {
    const racing = job("delayed");
    racing.promote.mockRejectedValue(new Error("Job is not in the delayed state"));

    const decision = await routeCompletion(MINI_TOOL, queues(racing));

    expect(decision).toEqual({ ack: false, delayMs: PULL.wake_retry_delay_ms });
  });

  it("does not acknowledge when Redis cannot be read, and logs it", async () => {
    const q = { getJob: vi.fn(async () => { throw new Error("ECONNREFUSED"); }), enqueueSettlement: vi.fn() };

    const decision = await routeCompletion(MINI_TOOL, q);

    expect(decision).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
    expect(h.error).toHaveBeenCalledOnce();
  });
});

describe("a direct-registration message", () => {
  it("registers an upload-finished report through settleMeasuredUpload without waking a job", async () => {
    const q = queues(job("delayed"));

    const decision = await routeCompletion(UPLOAD_FINISHED, q);

    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({ storageKey: KEY, status: "done", report: PARSED_REPORT });
    expect(q.getJob).not.toHaveBeenCalled();
    expect(decision).toEqual({ ack: true });
  });

  it("registers a fetch-finished report the same way", async () => {
    const fetched = { ...UPLOAD_FINISHED, kind: "fetch_finished", source: instanceId("ft", KEY) };

    const decision = await routeCompletion(fetched, queues(undefined));

    // A pulled link is marked as one, so registration holds it to a type a node can hold.
    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status: "done",
      report: PARSED_REPORT,
      fromLink: true,
    });
    expect(decision).toEqual({ ack: true });
  });

  it("registers a media-info message's report together with its numbers", async () => {
    const media = { ...UPLOAD_FINISHED, kind: "upload_media", media: MEDIA };

    const decision = await routeCompletion(media, queues(undefined));

    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status: "done",
      report: PARSED_REPORT,
      media: MEDIA,
    });
    expect(decision).toEqual({ ack: true });
  });

  it.each(["refused", "failed"] as const)("voids the grant for a %s upload under its reason", async (status) => {
    const { report: _report, ...rest } = UPLOAD_FINISHED;
    const decision = await routeCompletion({ ...rest, status, reason: "unsupported_type" }, queues(undefined));

    expect(h.settleMeasuredUpload).toHaveBeenCalledExactlyOnceWith({
      storageKey: KEY,
      status,
      reason: "unsupported_type",
    });
    expect(decision).toEqual({ ack: true });
  });

  it("does not acknowledge when registration fails, and logs it", async () => {
    h.settleMeasuredUpload.mockRejectedValue(new Error("db down"));

    const decision = await routeCompletion(UPLOAD_FINISHED, queues(undefined));

    expect(decision).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
    expect(h.error).toHaveBeenCalledOnce();
  });
});

// inner#2072 design 4.7: a model run's outputs are stored by ft_ (a link) and up_ (inline bytes) instances that name the
// generation's queue job as their waiter. The pull loop registers the message as every storage message is registered
// and then promotes that job, which finds its grant registered and goes on to bill and deliver.
describe("a storage message of a model run's output", () => {
  const TASK_WAITER = { queue: "tasks", jobId: "job-1" };

  it.each([
    ["fetch_finished", "ft"],
    ["upload_finished", "up"],
  ] as const)("registers a %s message, then promotes the generation job its waiter names", async (kind, prefix) => {
    const order: string[] = [];
    h.settleMeasuredUpload.mockImplementation(async () => {
      order.push("register");
      return { outcome: { status: "registered" } };
    });
    const waiting = job("delayed");
    waiting.promote.mockImplementation(async () => void order.push("promote"));
    const q = queues(waiting);

    const decision = await routeCompletion({ ...UPLOAD_FINISHED, kind, source: instanceId(prefix, KEY), waiter: TASK_WAITER }, q);

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(q.getJob).toHaveBeenCalledWith("tasks", "job-1");
    expect(order).toEqual(["register", "promote"]);
    expect(decision).toEqual({ ack: true });
  });

  it("promotes the generation job for a refused output too, so it settles the failure", async () => {
    const { report: _report, ...rest } = UPLOAD_FINISHED;
    const waiting = job("delayed");

    await routeCompletion({ ...rest, kind: "fetch_finished", status: "refused", reason: "unsupported_type", waiter: TASK_WAITER }, queues(waiting));

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(waiting.promote).toHaveBeenCalledOnce();
  });

  it("wakes nobody and leaves the message unacknowledged when registration fails", async () => {
    h.settleMeasuredUpload.mockRejectedValue(new Error("db down"));
    const waiting = job("delayed");

    const decision = await routeCompletion({ ...UPLOAD_FINISHED, kind: "fetch_finished", source: instanceId("ft", KEY), waiter: TASK_WAITER }, queues(waiting));

    expect(decision).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
    expect(waiting.promote).not.toHaveBeenCalled();
  });
});

describe("a message the router cannot read", () => {
  it("acknowledges a body that is no completion message and logs it once", async () => {
    const decision = await routeCompletion({ hello: "world" }, queues(job("delayed")));

    expect(decision).toEqual({ ack: true });
    expect(h.warn.mock.calls.length + h.error.mock.calls.length).toBe(1);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
  });

  it("acknowledges a wake message that names no waiter", async () => {
    const { waiter: _waiter, ...noWaiter } = MINI_TOOL;
    const q = queues(job("delayed"));

    const decision = await routeCompletion(noWaiter, q);

    expect(decision).toEqual({ ack: true });
    expect(q.getJob).not.toHaveBeenCalled();
  });
});
