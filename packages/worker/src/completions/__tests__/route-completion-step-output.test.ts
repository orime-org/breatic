// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A fetch_finished message for a planned tool's model step (inner#2048; ingest completion design 4.2 direct-registration
 * row, 4.15 pull-loop row, F15). Its `stepOutput` says which run and step the pulled link landed on: it is never
 * registered as an upload (`settleMeasuredUpload` would look for a grant a derived key never had, and retry until the
 * message expired), but written by the domain's `recordModelStepOutput` under the task row lock, then the run waiting on it
 * (`{queue: "tasks", jobId: taskId}`) is woken as every wake message's waiter is. A write that did not happen because the
 * run ended or the step already has a result is acknowledged; a message whose object is not its step's is acknowledged and
 * logged as an error; a refused or failed pull is logged as an error; a database failure is retried after
 * `error_backoff_ms` and wakes nobody.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const h = vi.hoisted(() => ({
  settleMeasuredUpload: vi.fn(),
  recordModelStepOutput: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

const PULL = { wait_ms: 20_000, batch_size: 10, visibility_timeout_ms: 60_000, wake_retry_delay_ms: 1_000, error_backoff_ms: 5_000 };

vi.mock("@breatic/core", () => ({
  logger: { info: h.info, warn: h.warn, error: h.error, debug: vi.fn() },
  env: { INGEST_BASE_URL: "https://ingest.example", INGEST_SHARED_SECRET: "secret" },
  getWorkerConfig: () => ({ poll_interval: 3_000, completion_pull: PULL }),
}));
vi.mock("@breatic/domain", async () => ({
  measuredFromMessage: (await import("@domain/asset/measured-message.js")).measuredFromMessage,
  uploadFinishService: { settleMeasuredUpload: h.settleMeasuredUpload },
  settleMeasuredUpload: h.settleMeasuredUpload,
  recordModelStepOutput: h.recordModelStepOutput,
  INGEST_SIDE_EFFECT_EVENTS: {},
  urlIngestFailureLevel: () => "info",
  wakeMiniToolSettlement: async () => null,
  VIDEO_PRESENTATION_QUEUE: "video-presentation",
}));

const { routeCompletion } = await import("@worker/completions/route-completion.js");

const TASK = "50000000-0000-4000-8000-000000000071";
const STEP = "60000000-0000-4000-8000-000000000071";
const DERIVED_KEY = `generate:0:${STEP}`;
const GRANT_KEY = "video/2026-11-29/1_REMOVE-BG.webm";
const WAITER = { queue: "tasks", jobId: TASK };

/**
 * A fetch_finished message for the step.
 * @param kind - How the step's output lands.
 * @param status - How the pull ended.
 * @returns The body as the Worker writes it.
 */
function message(kind: "derived" | "staged", status: "done" | "refused" | "failed" = "done"): Record<string, unknown> {
  const objectId = kind === "derived" ? DERIVED_KEY : GRANT_KEY;
  const contentType = kind === "derived" ? "video/mp4" : "video/webm";
  return {
    kind: "fetch_finished", waiter: WAITER, objectId, source: "ft_0123456789abcdef0123456789abcdef01234567", status,
    ...(status === "done"
      ? { report: { storageKey: objectId, sha256: "a".repeat(64), sizeBytes: 2048, contentType, width: 960, height: 540, durationSeconds: 5 } }
      : { reason: status === "refused" ? "source_unreachable" : "fetch_failed" }),
    stepOutput: { kind, taskId: TASK, stepId: STEP },
  };
}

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
 * The queues the router finds jobs in.
 * @param found - The job every lookup answers.
 * @returns The lookup.
 */
function queues(found: FakeJob | undefined): { getJob: Mock; enqueueSettlement: Mock } {
  return { getJob: vi.fn(async () => found), enqueueSettlement: vi.fn() };
}

/**
 * The messages logged at error level.
 * @returns Their message strings.
 */
function errorsLogged(): string[] {
  return h.error.mock.calls.map((call) => String(call.at(-1)));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.settleMeasuredUpload.mockResolvedValue({ outcome: { status: "registered" } });
  h.recordModelStepOutput.mockResolvedValue({ outcome: "done" });
});

describe("a fetch_finished message carrying stepOutput", () => {
  it.each(["derived", "staged"] as const)("RC01 writes a %s output through recordModelStepOutput, never registers it, then promotes the run", async (kind) => {
    const asleep = job("delayed");
    const q = queues(asleep);

    const decision = await routeCompletion(message(kind), q);

    expect(h.recordModelStepOutput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: "fetch_finished", status: "done", objectId: kind === "derived" ? DERIVED_KEY : GRANT_KEY, stepOutput: { kind, taskId: TASK, stepId: STEP },
    }));
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(q.getJob).toHaveBeenCalledWith("tasks", TASK);
    expect(asleep.promote).toHaveBeenCalledOnce();
    expect(decision).toEqual({ ack: true });
  });

  it.each([
    ["derived", "refused", "mini_tool_model_output_fetch_failed"],
    ["derived", "failed", "mini_tool_model_output_fetch_failed"],
    ["staged", "refused", "mini_tool_remove_bg_output_fetch_failed"],
    ["staged", "failed", "mini_tool_remove_bg_output_fetch_failed"],
  ] as const)("RC02 writes a %s %s pull through the same function, logs it as %s and wakes the run", async (kind, status, logged) => {
    h.recordModelStepOutput.mockResolvedValue({ outcome: "failed" });
    const asleep = job("delayed");

    const decision = await routeCompletion(message(kind, status), queues(asleep));

    expect(h.recordModelStepOutput).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status, stepOutput: { kind, taskId: TASK, stepId: STEP } }));
    expect(errorsLogged()).toContain(logged);
    expect(asleep.promote).toHaveBeenCalledOnce();
    expect(decision).toEqual({ ack: true });
  });

  it("RC03 acknowledges a message whose run already ended: nothing was written", async () => {
    h.recordModelStepOutput.mockResolvedValue({ outcome: "run_ended" });

    expect(await routeCompletion(message("derived"), queues(job("completed")))).toEqual({ ack: true });
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
  });

  it("RC04 acknowledges a message whose object is not its step's, logging it as an error", async () => {
    h.recordModelStepOutput.mockResolvedValue({ outcome: "not_its_step" });

    expect(await routeCompletion(message("derived"), queues(job("delayed")))).toEqual({ ack: true });
    expect(h.error).toHaveBeenCalled();
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
  });

  it("RC05 a repeated message finds the step's result already written and still wakes the run", async () => {
    h.recordModelStepOutput.mockResolvedValue({ outcome: "has_result" });
    const asleep = job("delayed");

    expect(await routeCompletion(message("derived"), queues(asleep))).toEqual({ ack: true });
    expect(h.recordModelStepOutput).toHaveBeenCalledOnce();
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    expect(asleep.promote).toHaveBeenCalledOnce();
  });

  it("RC06 retries a message whose write failed on the database after error_backoff_ms, waking nobody", async () => {
    h.recordModelStepOutput.mockRejectedValue(new Error("connection terminated"));
    const q = queues(job("delayed"));

    expect(await routeCompletion(message("staged"), q)).toEqual({ ack: false, delayMs: PULL.error_backoff_ms });
    expect(q.getJob).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalled();
  });

  it("RC07 a message that arrives before the run is asleep is written, retried after wake_retry_delay_ms, and promotes the run once asleep", async () => {
    const running = job("active");
    expect(await routeCompletion(message("derived"), queues(running))).toEqual({ ack: false, delayMs: PULL.wake_retry_delay_ms });
    expect(h.recordModelStepOutput).toHaveBeenCalledTimes(1);

    // The retry writes nothing new: the step has its result from the first delivery.
    h.recordModelStepOutput.mockResolvedValue({ outcome: "has_result" });
    const asleep = job("delayed");
    expect(await routeCompletion(message("derived"), queues(asleep))).toEqual({ ack: true });
    expect(asleep.promote).toHaveBeenCalledOnce();
  });

  it("RC08 still registers a fetch_finished message with no stepOutput as an upload, never as a step output", async () => {
    const { stepOutput: _dropped, waiter: _waiter, ...plain } = message("derived");

    await routeCompletion({ ...plain, objectId: "image/2026-11-29/1_paste.png", report: { ...(plain.report as object), storageKey: "image/2026-11-29/1_paste.png" } }, queues(undefined));

    expect(h.settleMeasuredUpload).toHaveBeenCalledOnce();
    expect(h.recordModelStepOutput).not.toHaveBeenCalled();
  });
});
