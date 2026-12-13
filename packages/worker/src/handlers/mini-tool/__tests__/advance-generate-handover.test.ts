// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A model step's returned link handed to an ft_ instance (inner#2048; ingest completion design 4.15 "任务被取起" and
 * "崩溃、重投递、重复消息" rows, state table F15; execution design §11.2 output row). The derived landing is the one with
 * no `land`: the erase result, each VACE window, each SAM3 RLE, pulled into `modelStepObjectKey(itemIndex, stepId)`.
 *
 * - Right after the step is written `returned`, the ft_ is created directly, never read first
 *   (`startDerivedOutputFetch`, carrying `stepOutput: { kind: "derived", taskId, stepId }`, the run's queue job as its
 *   waiter and the plan's reporting end as its deadline); once it exists a hand-over mark (`outputHandover`) is recorded
 *   on the step and the step waits until its final check, `resumeAtFor(planReportingEnd(deadlineAt), now)`. A create that
 *   still fails after the transport's three sends fails the step `tool_failed` with its object retired. Past the ft_
 *   deadline no ft_ is created and the step ends expired.
 * - A pickup that finds the mark before the final check reads only the step row: no ingest call of any kind, and a step
 *   with the mark and no result is a wait. The pull loop writes the result on the step (route-completion).
 * - At and after the final check the instance is read once: 404 creates it again before the deadline; running comes back
 *   after `poll_interval`; complete writes the result from its output through the pull loop's own `recordModelStepOutput`;
 *   errored, or a read that failed, fails the step `tool_failed` with its object retired; past the deadline anything but
 *   complete ends the step expired, writing no result.
 * - The upstream is never called again for a returned step.
 *
 * `runMedia`, the domain's step and storage functions and the ingest instance reads are mocked. A marked row is made by
 * running the unmarked pickup first and keeping what it recorded, so these cases do not depend on the mark's shape.
 */
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type * as sharedModule from "@breatic/shared";
import { readTaskFailure, UploadHttpError, workflowInstanceId } from "@breatic/shared";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { advanceGenerate, type GenerateStep, type ModelStepRun } from "@worker/handlers/mini-tool/model-steps.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";

const h = vi.hoisted(() => ({
  list: vi.fn(), ensure: vi.fn(), end: vi.fn(), delivered: vi.fn(), record: vi.fn(), refused: vi.fn(), run: vi.fn(), keys: vi.fn(), owner: vi.fn(),
  inline: vi.fn(), derivedFetch: vi.fn(), aigcFetch: vi.fn(), output: vi.fn(), read: vi.fn(), startFetch: vi.fn(),
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: { ...actual.logger, error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    // Read lazily: core's env is only there once the setup file has run initCore.
    env: new Proxy({}, { get: (_target, name) => (name === "INGEST_BASE_URL" ? "https://ingest.example" : name === "INGEST_SHARED_SECRET" ? "secret"
      : Reflect.get(actual.env, name)) }) as typeof actual.env,
    getWorkerConfig: (): ReturnType<typeof actual.getWorkerConfig> => ({ ...actual.getWorkerConfig(), poll_interval: 3000, job_attempts: 3, job_backoff_delay_ms: 2000 }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, endMiniToolModelStep: h.end, appendMiniToolStepDeliveredCosts: h.delivered, recordMiniToolStepResult: h.record,
    recordStepSendNotAccepted: h.refused, keysById: h.keys, keyOwnerOf: h.owner,
    startDerivedOutputFetch: h.derivedFetch, startAigcOutputFetch: h.aigcFetch, recordModelStepOutput: h.output,
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, ensureSteps: h.ensure, recordInline: h.inline } };
});
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof sharedModule>(), readWorkflowInstanceAtIngest: h.read, startFetchAtIngest: h.startFetch }));
vi.mock("@worker/handlers/media-run.js", async (original) => ({ ...await original<Record<string, unknown>>(), runMedia: h.run }));

const TASK = "50000000-0000-4000-8000-000000000072";
const STEP = "60000000-0000-4000-8000-000000000072";
const PROJECT = "10000000-0000-4000-8000-000000000072";
const LINK = "https://out.example/erased.mp4";
const OBJECT = `generate:0:${STEP}`;
const KNOWN = { state: "known" as const, usd: 0.3, source: "billing" as const };
const RUN: ModelStepRun = { taskId: TASK, projectId: PROJECT, sourceKey: "video/source.mp4", log: "erase", tool: "video.erase", keyId: null,
  container: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 }, chunkRetries: 1 } };
const PLANNED: GenerateStep = {
  model: "bria-video-eraser-mask", itemIndex: 0, stepKey: "generate:0", contentType: "video/mp4", rejection: { path: "code", equals: 1401 },
  route: { mode: "upstream", upstream: "wavespeed" },
  input: () => Promise.resolve({ prompt: "", params: { video: "https://cdn.example/v.mp4", mask_video: "https://cdn.example/m.mp4", copy_audio: false } }),
};
const GRACE = planReportingEnd(0);

/**
 * A task deadline whose reporting window ends `ms` from now.
 * @param ms - The time left to the plan's reporting end; negative when it has passed.
 * @returns The deadline.
 */
function deadlineEndingIn(ms: number): number {
  return Date.now() + ms - GRACE;
}

/** Far ahead: a pickup now is before the step's final check. */
const EARLY = (): number => deadlineEndingIn(3_600_000);
/** Inside the last `final_check_lead_ms` before the reporting end: a pickup now is at its final check. */
const FINAL = (): number => deadlineEndingIn(60_000);
/** The reporting end, the ft_ deadline, has passed. */
const PAST = (): number => deadlineEndingIn(-1_000);

/**
 * The step row as `listSteps` reads it.
 * @param output - Its output.
 * @param status - Its status.
 * @returns The row.
 */
function row(output: Record<string, unknown>, status = "submitted"): Record<string, unknown> {
  return { id: STEP, taskId: TASK, position: 0, kind: "generate", endpoint: PLANNED.model, itemIndex: 0, status, predictionId: null, output };
}

/** The step returned with its link, not yet handed over. */
const RETURNED = { providerReturn: { link: LINK }, miniToolConsumption: {} };

/**
 * A step state recorded done with its derived object.
 * @returns The state.
 */
function doneState(): Record<string, unknown> {
  return { schemaVersion: 1, scope: { taskId: TASK, stepId: STEP, kind: "generate", endpoint: PLANNED.model, itemIndex: 0 },
    deadlineAt: null, requestBody: null, requestFingerprint: null, chargeTo: null, creditMultiplier: null, attempts: [],
    result: { outcome: "done", result: { stepKey: PLANNED.stepKey, object: OBJECT, providerURL: LINK }, error: null }, error: null, conflicts: [] };
}

/**
 * The ft_ instance's last message, as its output reads at the status route.
 * @param status - How the pull ended.
 * @returns The body.
 */
function finished(status: "done" | "refused" = "done"): Record<string, unknown> {
  return { kind: "fetch_finished", waiter: { queue: "tasks", jobId: TASK }, objectId: OBJECT, source: "ft_x", status,
    ...(status === "done" ? { report: { storageKey: OBJECT, sha256: "a".repeat(64), sizeBytes: 2048, contentType: "video/mp4" } } : { reason: "source_unreachable" }),
    stepOutput: { kind: "derived", taskId: TASK, stepId: STEP } };
}

/**
 * Advance the step, answering what it threw.
 * @param deadlineAt - The task deadline.
 * @param open - Whether new work may start.
 * @returns What it returned, or what it threw.
 */
async function pickUp(deadlineAt: number, open = true): Promise<unknown> {
  return advanceGenerate(RUN, PLANNED, "u", deadlineAt, open).catch((error: unknown) => error);
}

/** Every ingest call the step could make. */
function ingestCalls(): number {
  return h.derivedFetch.mock.calls.length + h.aigcFetch.mock.calls.length + h.read.mock.calls.length + h.startFetch.mock.calls.length;
}

/**
 * The output a pickup recorded the hand-over under: what an unmarked pickup wrote with `recordInline`.
 * @returns The step's output with the mark.
 * @throws {Error} When no mark was recorded.
 */
async function markedOutput(): Promise<Record<string, unknown>> {
  h.list.mockResolvedValue([row(RETURNED)]);
  await pickUp(EARLY());
  const mark = h.inline.mock.calls.map((call) => call[1] as Record<string, unknown>).find((written) => "outputHandover" in written);
  expect(mark, "the pickup recorded outputHandover on the step").toBeDefined();
  vi.clearAllMocks();
  return { ...RETURNED, ...mark };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.list.mockResolvedValue([row(RETURNED)]);
  h.end.mockResolvedValue(undefined);
  h.record.mockResolvedValue(undefined);
  h.inline.mockResolvedValue(undefined);
  h.derivedFetch.mockResolvedValue(undefined);
  h.output.mockResolvedValue({ outcome: "done" });
});

describe("a returned step with no hand-over mark creates its ft_ directly", () => {
  it("HO01 creates the derived ft_ without reading it first, carrying the step, the run's job and the reporting end", async () => {
    const deadlineAt = EARLY();
    await pickUp(deadlineAt);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.derivedFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      storageKey: OBJECT, contentType: "video/mp4", projectId: PROJECT, userId: "u", deadlineAt: planReportingEnd(deadlineAt),
      waiter: { queue: "tasks", jobId: TASK }, stepOutput: { kind: "derived", taskId: TASK, stepId: STEP },
    }), LINK);
  });

  it("HO02 records the hand-over mark once the ft_ exists, then waits until the step's final check", async () => {
    const order: string[] = [];
    h.derivedFetch.mockImplementation(async () => { order.push("create"); });
    h.inline.mockImplementation(async (_step: string, written: Record<string, unknown>) => { if ("outputHandover" in written) order.push("mark"); });
    const deadlineAt = EARLY();
    const thrown = await pickUp(deadlineAt);
    expect(order).toEqual(["create", "mark"]);
    expect(h.inline).toHaveBeenCalledWith(STEP, expect.objectContaining({ outputHandover: expect.anything() }), 0);
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBe(resumeAtFor(planReportingEnd(deadlineAt), Date.now()));
    expect(h.record).not.toHaveBeenCalled();
    expect(h.run).not.toHaveBeenCalled();
  });

  it("HO03 a fresh answer ends the step returned and hands its link over in the same pickup", async () => {
    h.list.mockResolvedValue([row({ providerTicket: { version: 1 } })]);
    h.run.mockResolvedValue({ outputs: [{ kind: "url", url: LINK }], costs: [KNOWN], servedBy: "wavespeed", passedOverCosts: [] });
    const order: string[] = [];
    h.end.mockImplementation(async () => { order.push("end"); });
    h.derivedFetch.mockImplementation(async () => { order.push("create"); });
    expect(await pickUp(EARLY())).toBeInstanceOf(StillRunning);
    expect(order).toEqual(["end", "create"]);
    expect(h.end).toHaveBeenCalledWith({ taskId: TASK, stepId: STEP, end: { kind: "returned", link: LINK }, costs: [KNOWN], servedBy: "wavespeed" });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("HO04 with open false a returned step is still handed over", async () => {
    expect(await pickUp(EARLY(), false)).toBeInstanceOf(StillRunning);
    expect(h.derivedFetch).toHaveBeenCalledTimes(1);
    expect(h.run).not.toHaveBeenCalled();
  });

  it("HO05 a create that still fails after the transport's sends fails the step tool_failed with its object retired, and records no mark", async () => {
    h.derivedFetch.mockRejectedValue(new UploadHttpError(503, null));
    expect(await pickUp(EARLY())).toEqual({ failed: "failed", message: "tool_failed" });
    expect(h.derivedFetch).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ taskId: TASK, stepId: STEP, outcome: "failed",
      error: { code: "failed", message: "tool_failed" }, presentation: { retire: [OBJECT] } }), expect.anything());
    expect(h.inline.mock.calls.some((call) => "outputHandover" in (call[1] as object))).toBe(false);
  });

  it("HO06 at the final check an unmarked step still creates directly, never reading first", async () => {
    expect(await pickUp(FINAL())).toBeInstanceOf(StillRunning);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.derivedFetch).toHaveBeenCalledTimes(1);
  });

  it("HO07 past the ft_ deadline an unmarked step creates nothing and ends expired", async () => {
    expect(await pickUp(PAST())).toEqual({ failed: "timeout", message: "expired", expired: true });
    expect(ingestCalls()).toBe(0);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("HO08 a crash between the create and the mark is a pickup with no mark: it creates again (the same id) and records the mark", async () => {
    // The job is picked up again with the deadline its data holds, not a fresh one.
    const deadlineAt = EARLY();
    await pickUp(deadlineAt);
    await pickUp(deadlineAt);
    expect(h.derivedFetch).toHaveBeenCalledTimes(2);
    expect(h.derivedFetch.mock.calls[1]![0]).toEqual(h.derivedFetch.mock.calls[0]![0]);
  });
});

describe("a marked step before its final check reads only its row", () => {
  it("HO11 makes no ingest call and waits until the final check", async () => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    const deadlineAt = EARLY();
    const thrown = await pickUp(deadlineAt);
    expect(ingestCalls()).toBe(0);
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBe(resumeAtFor(planReportingEnd(deadlineAt), Date.now()));
    expect(h.run).not.toHaveBeenCalled(); expect(h.keys).not.toHaveBeenCalled(); expect(h.record).not.toHaveBeenCalled();
  });

  it("HO12 a step the pull loop already wrote done gives its object, with no ingest call", async () => {
    h.list.mockResolvedValue([row({ ...await markedOutput(), miniToolStep: doneState() }, "done")]);
    expect(await pickUp(FINAL())).toEqual({ key: OBJECT });
    expect(ingestCalls()).toBe(0);
  });
});

describe("a marked step at or after its final check reads its ft_ once", () => {
  it("HO21 reads the ft_ named by the derived key", async () => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    h.read.mockResolvedValue({ found: true, status: "running" });
    await pickUp(FINAL());
    expect(h.read).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.any(String), await workflowInstanceId("ft", OBJECT));
  });

  it("HO22 404 before the deadline creates the ft_ again under the same id and waits", async () => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    h.read.mockResolvedValue({ found: false });
    expect(await pickUp(FINAL())).toBeInstanceOf(StillRunning);
    expect(h.derivedFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: OBJECT }), LINK);
  });

  it("HO23 running comes back after poll_interval", async () => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    h.read.mockResolvedValue({ found: true, status: "running" });
    const before = Date.now();
    const thrown = await pickUp(FINAL());
    expect(thrown).toBeInstanceOf(StillRunning);
    expect((thrown as StillRunning).resumeAt).toBeGreaterThanOrEqual(before + 3000);
    expect((thrown as StillRunning).resumeAt).toBeLessThanOrEqual(Date.now() + 3000);
    expect(h.derivedFetch).not.toHaveBeenCalled(); expect(h.record).not.toHaveBeenCalled();
  });

  it("HO24 complete writes the result from its output through the pull loop's own function, then gives the object", async () => {
    const marked = await markedOutput();
    h.list.mockResolvedValue([row(marked)]);
    h.read.mockResolvedValue({ found: true, status: "complete", output: finished() });
    h.output.mockImplementation(async () => {
      h.list.mockResolvedValue([row({ ...marked, miniToolStep: doneState() }, "done")]);
      return { outcome: "done" };
    });
    expect(await pickUp(FINAL())).toEqual({ key: OBJECT });
    expect(h.output).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "fetch_finished", status: "done", objectId: OBJECT,
      stepOutput: { kind: "derived", taskId: TASK, stepId: STEP } }));
  });

  it.each([
    ["errored", (): void => { h.read.mockResolvedValue({ found: true, status: "errored" }); }],
    ["a read that failed after the transport's sends", (): void => { h.read.mockRejectedValue(new UploadHttpError(503, null)); }],
  ])("HO25 %s fails the step tool_failed with its object retired", async (_label, answer) => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    answer();
    expect(await pickUp(FINAL())).toEqual({ failed: "failed", message: "tool_failed" });
    expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed", error: { code: "failed", message: "tool_failed" },
      presentation: { retire: [OBJECT] } }), expect.anything());
    expect(h.derivedFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["still running", { found: true, status: "running" }],
    ["missing", { found: false }],
  ])("HO26 past the deadline an ft_ %s ends the step expired, writing no result and creating nothing", async (_label, reading) => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    h.read.mockResolvedValue(reading);
    expect(await pickUp(PAST())).toEqual({ failed: "timeout", message: "expired", expired: true });
    expect(h.record).not.toHaveBeenCalled(); expect(h.output).not.toHaveBeenCalled(); expect(h.derivedFetch).not.toHaveBeenCalled();
  });

  it("HO27 past the deadline a complete ft_ is still written", async () => {
    const marked = await markedOutput();
    h.list.mockResolvedValue([row(marked)]);
    h.read.mockResolvedValue({ found: true, status: "complete", output: finished() });
    h.output.mockImplementation(async () => {
      h.list.mockResolvedValue([row({ ...marked, miniToolStep: doneState() }, "done")]);
      return { outcome: "done" };
    });
    expect(await pickUp(PAST())).toEqual({ key: OBJECT });
    expect(h.output).toHaveBeenCalledTimes(1);
  });

  it("HO28 never calls the upstream or reads the payer's key for a returned step", async () => {
    h.list.mockResolvedValue([row(await markedOutput())]);
    h.read.mockResolvedValue({ found: true, status: "running" });
    await pickUp(FINAL());
    expect(h.run).not.toHaveBeenCalled(); expect(h.keys).not.toHaveBeenCalled();
  });
});

describe("pickups and the pull loop's write in any order (state table F15 invariants)", () => {
  it("HO31 the upstream is called once; a returned step without a result is handed over and marked; no pickup before the final check calls ingest once marked; a written result is given back", async () => {
    const event = fc.constantFrom("early" as const, "final" as const, "message" as const);
    await fc.assert(fc.asyncProperty(fc.array(event, { minLength: 1, maxLength: 8 }), async (events) => {
      vi.clearAllMocks();
      let output: Record<string, unknown> = { providerTicket: { version: 1 } };
      let status = "submitted";
      h.list.mockImplementation(async () => [row(output, status)]);
      h.run.mockResolvedValue({ outputs: [{ kind: "url", url: LINK }], costs: [KNOWN], servedBy: "wavespeed", passedOverCosts: [] });
      h.end.mockImplementation(async () => { output = { ...output, providerReturn: { link: LINK }, miniToolConsumption: {} }; });
      h.inline.mockImplementation(async (_step: string, written: Record<string, unknown>) => { output = { ...output, ...written }; });
      h.derivedFetch.mockResolvedValue(undefined);
      h.read.mockResolvedValue({ found: true, status: "running" });
      for (const next of events) {
        if (next === "message") {
          // The pull loop writes the first result only, and only for a step that returned.
          if (output.providerReturn !== undefined && output.miniToolStep === undefined) { output = { ...output, miniToolStep: doneState() }; status = "done"; }
          continue;
        }
        const markedBefore = output.outputHandover !== undefined;
        const doneBefore = output.miniToolStep !== undefined;
        const calls = ingestCalls();
        const answer = await pickUp(next === "early" ? EARLY() : FINAL());
        if (doneBefore) expect(answer).toEqual({ key: OBJECT });
        else expect(answer).toBeInstanceOf(StillRunning);
        if (!doneBefore) expect(output.outputHandover, "a returned step with no result is marked").toBeDefined();
        if (next === "early" && markedBefore) expect(ingestCalls()).toBe(calls);
      }
      expect(h.run.mock.calls.length).toBeLessThanOrEqual(1);
      expect(h.record).not.toHaveBeenCalled();
    }), { numRuns: 60 });
  });
});

// inner#2047 §13.6: a person's lip-sync model step whose finished result never landed names the person and the next step.
describe("a lip-sync person's result that does not land", () => {
  const lipSync = (): ReturnType<typeof advanceGenerate> => advanceGenerate({ ...RUN, tool: "video.lip-sync", log: "lip_sync" },
    { ...PLANNED, failure: { step: "generate", person: 2 } }, "u", FINAL(), true);
  const tracked = (): ReturnType<typeof advanceGenerate> => advanceGenerate({ ...RUN, tool: "video.lip-sync", log: "lip_sync" },
    { ...PLANNED, failure: { step: "track", person: 2 } }, "u", FINAL(), true);
  const failedState = (message: string): Record<string, unknown> => ({ ...doneState(), result: { outcome: "failed",
    result: { stepKey: PLANNED.stepKey, object: OBJECT, providerURL: LINK }, error: { code: "failed", message } } });
  const named = { reason: "lipsync_model_failed", person: 2 };

  it.each<[string, () => void | Promise<void>]>([
    ["its pull could not be created", (): void => { h.derivedFetch.mockRejectedValue(new UploadHttpError(503, null)); }],
    ["its pull errored", async (): Promise<void> => { h.list.mockResolvedValue([row(await markedOutput())]); h.read.mockResolvedValue({ found: true, status: "errored" }); }],
    ["its pull could not be read", async (): Promise<void> => { h.list.mockResolvedValue([row(await markedOutput())]); h.read.mockRejectedValue(new UploadHttpError(503, null)); }],
    ["the pull loop wrote it failed", (): void => { h.list.mockResolvedValue([row({ ...RETURNED, miniToolStep: failedState("tool_failed") }, "failed")]); }],
  ])("HO41 %s: the step fails as lipsync_model_failed naming the person", async (_name, set) => {
    await set();
    const ended = await lipSync() as { failed: string; message: string };
    expect(ended.failed).toBe("failed");
    expect(readTaskFailure(ended.message)).toEqual(named);
  });

  it("HO42 this worker stores a pull that did not land as the pull loop does, and a pickup that reads it back gives the same failure", async () => {
    h.derivedFetch.mockRejectedValue(new UploadHttpError(503, null));
    await lipSync();
    const written = h.record.mock.calls[0]![0] as { error: { message: string } };
    // The pull loop may write the same step first: a different value would be a conflict.
    expect(written.error).toEqual({ code: "failed", message: "tool_failed" });
    h.list.mockResolvedValue([row({ ...RETURNED, miniToolStep: failedState(written.error.message) }, "failed")]);
    expect(readTaskFailure((await lipSync() as { message: string }).message)).toEqual(named);
  });

  it("HO43 a tracking result that does not land, and another tool's, stay tool_failed", async () => {
    h.list.mockResolvedValue([row({ ...RETURNED, miniToolStep: failedState("tool_failed") }, "failed")]);
    expect(await tracked()).toEqual({ failed: "failed", message: "tool_failed" });
    expect(await pickUp(FINAL())).toEqual({ failed: "failed", message: "tool_failed" });
  });

  it("HO44 a result refused for its size keeps that cause", async () => {
    h.list.mockResolvedValue([row({ ...RETURNED, miniToolStep: failedState("over_cap") }, "failed")]);
    expect(await pickUp(FINAL())).toEqual({ failed: "failed", message: "over_cap" });
  });
});
