// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A removal's product is staged, not registered, until the run's commit point (inner#2048; ingest completion design 4.15
 * staged-landing table, F15; execution design §12.4 "暂存后统一登记").
 *
 * - Before the model call goes out, the product's grant is opened to last until the plan's reporting end
 *   (`planReportingEnd(deadlineAt)`), the same end the ft_ that pulls into it has.
 * - Once the step has returned, its link is handed to an ft_ through `startAigcOutputFetch`, under the grant's ticket,
 *   carrying `stepOutput: { kind: "staged", taskId, stepId }` and the run's queue job as its waiter, created directly
 *   with no read first; a hand-over mark is recorded and the run waits until the step's final check. A create that still
 *   fails voids the grant (`abortIngest`) and fails the step `tool_failed`.
 * - With the mark, a pickup before the final check makes no ingest call; at and after it the ft_ is read once: complete
 *   stages its output through the pull loop's own `recordModelStepOutput`, running comes back after `poll_interval`,
 *   errored or a read that failed voids the grant and fails the step `tool_failed`, 404 creates it again before the
 *   deadline, and past the deadline anything but complete voids the grant and ends the run expired.
 * - A step the pull loop wrote done is reported; the run registers it only past its commit point, through
 *   `registerRemovalOutput`, which applies the staged report against its grant once and reads its cached registration back.
 *
 * The preparation (`advanceAttempts`), the recipes, `runMedia`, the domain's step and storage functions and the ingest
 * reads are mocked; the model step itself (`advanceGenerate`) is the real one, on a step row these mocks keep.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type * as sharedModule from "@breatic/shared";
import type { AcceptedMiniToolExecution } from "@breatic/domain";
import { UploadHttpError, workflowInstanceId } from "@breatic/shared";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";

const h = vi.hoisted(() => ({
  list: vi.fn(), inline: vi.fn(), ensure: vi.fn(), open: vi.fn(), attempts: vi.fn(), run: vi.fn(), end: vi.fn(), record: vi.fn(), apply: vi.fn(),
  aigcFetch: vi.fn(), derivedFetch: vi.fn(), output: vi.fn(), read: vi.fn(), startFetch: vi.fn(), abort: vi.fn(),
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: { ...actual.logger, error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    env: new Proxy({}, { get: (_target, name) => (name === "INGEST_BASE_URL" ? "https://ingest.example" : name === "INGEST_SHARED_SECRET" ? "secret"
      : Reflect.get(actual.env, name)) }) as typeof actual.env,
    getWorkerConfig: (): ReturnType<typeof actual.getWorkerConfig> => ({ ...actual.getWorkerConfig(), poll_interval: 3000 }),
    getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://assets.test.invalid/${key}` }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, openContainerOutputs: h.open, endMiniToolModelStep: h.end, recordMiniToolStepResult: h.record,
    startAigcOutputFetch: h.aigcFetch, startDerivedOutputFetch: h.derivedFetch, recordModelStepOutput: h.output,
    ingestReportService: { ...actual.ingestReportService, applyIngestReport: h.apply },
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, recordInline: h.inline, ensureSteps: h.ensure } };
});
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof sharedModule>(), readWorkflowInstanceAtIngest: h.read, startFetchAtIngest: h.startFetch }));
vi.mock("@worker/handlers/abort-ingest.js", () => ({ abortIngest: h.abort }));
vi.mock("@worker/handlers/media-run.js", async (original) => ({ ...await original<Record<string, unknown>>(), runMedia: h.run }));
vi.mock("@worker/handlers/side-effects.js", () => ({ noteSideEffects: vi.fn() }));
vi.mock("@worker/handlers/mini-tool/container-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceAttempts: h.attempts }));
vi.mock("@worker/handlers/video-presentation-recipes.js", async (original) => ({ ...await original<Record<string, unknown>>(),
  toolInputOf: () => ({ inputs: [] }), modelInputTarget: () => ({}), windowOf: () => ({}), audioRefOf: () => ({}) }));

import { registerRemovalOutput, runMiniToolModelTool } from "@worker/handlers/mini-tool/run-model-tools.js";

type Removal = Extract<AcceptedMiniToolExecution, { tool: "video.remove-bg" }>;

const TASK = "10000000-0000-4000-8000-000000000081";
const STEP = "20000000-0000-4000-8000-000000000081";
const USER = "30000000-0000-4000-8000-000000000081";
const ASSET = "70000000-0000-4000-8000-000000000081";
const MODEL = "bria-video-background-removal";
const LINK = "https://out.example/removed.webm";
const GRANT = { storageKey: "video/out/REMOVE_BG.webm", contentType: "video/webm", coverKey: "video/out/REMOVE_BG.webm.cover.png" };
const STAGED = { kind: "staged", taskId: TASK, stepId: STEP };
const GRACE = planReportingEnd(0);
const EARLY = (): number => Date.now() + 3_600_000 - GRACE;
const FINAL = (): number => Date.now() + 60_000 - GRACE;
const PAST = (): number => Date.now() - 1_000 - GRACE;

/**
 * The accepted removal: one preparation chunk, then its one model call.
 * @returns The plan.
 */
function removal(): Removal {
  return {
    tool: "video.remove-bg", taskId: TASK, projectId: "40000000-0000-4000-8000-000000000081", sourceKey: "video/source.mp4",
    model: MODEL, route: { mode: "upstream", upstream: "wavespeed" }, body: {},
    presentations: { source: {} },
    preparation: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 1, analysisStdoutBytes: 1, stderrTailBytes: 1 },
      chunkRetries: 1, encode: { crf: 18, preset: "fast" }, chunks: [{ start: 0, end: 10 }] },
  } as unknown as Removal;
}

/** The generate step's row, kept by the mocks as the real repository would. */
let output: Record<string, unknown> = {};
let status = "pending";

/**
 * A step state recorded done with the product's key.
 * @returns The state.
 */
function doneState(): Record<string, unknown> {
  return { schemaVersion: 1, scope: { taskId: TASK, stepId: STEP, kind: "generate", endpoint: MODEL, itemIndex: 0 },
    deadlineAt: null, requestBody: null, requestFingerprint: null, chargeTo: null, creditMultiplier: null, attempts: [],
    result: { outcome: "done", result: { stepKey: "generate:0", object: GRANT.storageKey, providerURL: LINK }, error: null }, error: null, conflicts: [] };
}

/** The ft_'s last message once complete. */
const FINISHED = { kind: "fetch_finished", waiter: { queue: "tasks", jobId: TASK }, objectId: GRANT.storageKey, source: "ft_x", status: "done",
  report: { storageKey: GRANT.storageKey, sha256: "a".repeat(64), sizeBytes: 1_588_436, contentType: "video/webm" }, stepOutput: STAGED };

/** Every ingest call the walk could make. */
function ingestCalls(): number {
  return h.aigcFetch.mock.calls.length + h.derivedFetch.mock.calls.length + h.read.mock.calls.length + h.startFetch.mock.calls.length;
}

/**
 * Put the step where a removal leaves it once its call returned and was handed over: a first pickup ran it, and what it
 * recorded is kept; the mocks' calls are then cleared.
 * @returns Nothing.
 */
async function handedOver(): Promise<void> {
  await runMiniToolModelTool(removal(), USER, EARLY(), null);
  expect(output.outputHandover, "the pickup recorded outputHandover on the step").toBeDefined();
  vi.clearAllMocks();
  reset();
}

/** The mocks' default answers. */
function reset(): void {
  h.list.mockImplementation(async () => [{ id: STEP, taskId: TASK, position: 1, kind: "generate", endpoint: MODEL, itemIndex: 0, status, predictionId: null, output }]);
  h.inline.mockImplementation(async (_step: string, written: Record<string, unknown>) => { output = { ...output, ...written }; });
  h.open.mockResolvedValue([GRANT]);
  h.attempts.mockResolvedValue({ key: "work/prepared.mp4" });
  h.run.mockResolvedValue({ outputs: [{ kind: "url", url: LINK }], costs: [], servedBy: "wavespeed", passedOverCosts: [] });
  h.end.mockImplementation(async () => { output = { ...output, providerReturn: { link: LINK }, miniToolConsumption: {} }; });
  h.record.mockResolvedValue(undefined);
  h.aigcFetch.mockResolvedValue(undefined);
  h.abort.mockResolvedValue(undefined);
  h.output.mockImplementation(async () => { output = { ...output, miniToolStep: doneState() }; status = "done"; return { outcome: "done" }; });
}

beforeEach(() => {
  vi.resetAllMocks();
  output = {};
  status = "pending";
  reset();
});

describe("a removal's returned link is handed to an ft_ that stages it", () => {
  it("RB01 opens the product's grant before the send, until the plan's reporting end, even when a read's transport bound would end later", async () => {
    // The reporting end is a minute away, inside the transport's own bound: the grant still ends with the reporting window.
    const deadlineAt = FINAL();
    await runMiniToolModelTool(removal(), USER, deadlineAt, null);
    expect(h.open).toHaveBeenCalledTimes(1);
    expect((h.open.mock.calls[0]![0] as { deadlineAt: number }).deadlineAt).toBe(planReportingEnd(deadlineAt));
    expect(h.run).toHaveBeenCalledTimes(1);
  });

  it("RB02 hands the link over through startAigcOutputFetch under the grant, staged on the step, waking the run's job; never the derived pull", async () => {
    const deadlineAt = EARLY();
    await runMiniToolModelTool(removal(), USER, deadlineAt, null);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.derivedFetch).not.toHaveBeenCalled();
    expect(h.aigcFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: GRANT.storageKey, contentType: "video/webm",
      waiter: { queue: "tasks", jobId: TASK }, deadlineAt: planReportingEnd(deadlineAt), stepOutput: STAGED }), LINK);
  });

  it("RB03 records the hand-over mark and waits until the step's final check, reporting nothing and registering nothing", async () => {
    const deadlineAt = EARLY();
    const pickup = await runMiniToolModelTool(removal(), USER, deadlineAt, null);
    expect(output.outputHandover).toBeDefined();
    expect(pickup.waiting).toBe(true);
    expect(pickup.results.size).toBe(0);
    expect((pickup as { resumeAt?: number }).resumeAt).toBe(resumeAtFor(planReportingEnd(deadlineAt), Date.now()));
    expect(h.record).not.toHaveBeenCalled();
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("RB04 a create that still fails voids the grant and fails the run tool_failed", async () => {
    h.aigcFetch.mockRejectedValue(new UploadHttpError(503, "unavailable"));
    const pickup = await runMiniToolModelTool(removal(), USER, EARLY(), null);
    expect(h.aigcFetch).toHaveBeenCalledTimes(1);
    expect(h.abort).toHaveBeenCalledExactlyOnceWith(GRANT.storageKey, expect.any(String));
    expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed", error: { code: "failed", message: "tool_failed" } }), expect.anything());
    expect(pickup.results.get(0)).toMatchObject({ status: "failed", error: { message: "tool_failed" } });
    expect(output.outputHandover).toBeUndefined();
  });
});

describe("a removal whose model call still runs at the upstream", () => {
  it("RB05 carries the upstream's own wait out of the walk: the pickup comes back when runMedia asked, not at the final check", async () => {
    output = { providerTicket: { version: 1 }, removeBgOutput: GRANT };
    const askAgainAt = Date.now() + 3000;
    h.run.mockRejectedValue(new StillRunning(askAgainAt));
    const pickup = await runMiniToolModelTool(removal(), USER, EARLY(), null);
    expect(pickup.waiting).toBe(true);
    expect((pickup as { resumeAt?: number }).resumeAt).toBe(askAgainAt);
    expect(ingestCalls()).toBe(0);
  });
});

describe("a handed-over removal waits on its ft_", () => {
  it("RB11 before the final check it makes no ingest call and sleeps until the final check", async () => {
    await handedOver();
    const deadlineAt = EARLY();
    const pickup = await runMiniToolModelTool(removal(), USER, deadlineAt, null);
    expect(ingestCalls()).toBe(0);
    expect(pickup.waiting).toBe(true);
    expect((pickup as { resumeAt?: number }).resumeAt).toBe(resumeAtFor(planReportingEnd(deadlineAt), Date.now()));
    expect(h.run).not.toHaveBeenCalled();
  });

  it("RB12 at the final check a complete ft_ is staged through the pull loop's own function, and the run is reported", async () => {
    await handedOver();
    h.read.mockResolvedValue({ found: true, status: "complete", output: FINISHED });
    const pickup = await runMiniToolModelTool(removal(), USER, FINAL(), null);
    expect(h.read).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.any(String), await workflowInstanceId("ft", GRANT.storageKey));
    expect(h.output).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: "done", objectId: GRANT.storageKey, stepOutput: STAGED }));
    expect(pickup.results.get(0)).toEqual({ status: "reported" });
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("RB13 a running ft_ at the final check comes back after poll_interval", async () => {
    await handedOver();
    h.read.mockResolvedValue({ found: true, status: "running" });
    const before = Date.now();
    const pickup = await runMiniToolModelTool(removal(), USER, FINAL(), null);
    expect(pickup.waiting).toBe(true);
    const resumeAt = (pickup as { resumeAt?: number }).resumeAt ?? Number.NaN;
    expect(resumeAt).toBeGreaterThanOrEqual(before + 3000);
    expect(resumeAt).toBeLessThanOrEqual(Date.now() + 3000);
    expect(h.abort).not.toHaveBeenCalled();
  });

  it.each([
    ["errored", (): void => { h.read.mockResolvedValue({ found: true, status: "errored" }); }],
    ["a read that failed after the transport's sends", (): void => { h.read.mockRejectedValue(new UploadHttpError(503, "unavailable")); }],
  ])("RB14 %s voids the grant and fails the run tool_failed", async (_label, answer) => {
    await handedOver();
    answer();
    const pickup = await runMiniToolModelTool(removal(), USER, FINAL(), null);
    expect(h.abort).toHaveBeenCalledExactlyOnceWith(GRANT.storageKey, expect.any(String));
    expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outcome: "failed", error: { code: "failed", message: "tool_failed" } }), expect.anything());
    expect(pickup.results.get(0)).toMatchObject({ status: "failed", error: { message: "tool_failed" } });
  });

  it("RB15 an ft_ missing before the deadline is created again under the same grant", async () => {
    await handedOver();
    h.read.mockResolvedValue({ found: false });
    const pickup = await runMiniToolModelTool(removal(), USER, FINAL(), null);
    expect(h.aigcFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: GRANT.storageKey, stepOutput: STAGED }), LINK);
    expect(pickup.waiting).toBe(true);
  });

  it.each([
    ["still running", { found: true, status: "running" }],
    ["missing", { found: false }],
  ])("RB16 past the deadline an ft_ %s voids the grant and ends the run expired, writing no step result", async (_label, reading) => {
    await handedOver();
    h.read.mockResolvedValue(reading);
    const pickup = await runMiniToolModelTool(removal(), USER, PAST(), null);
    expect(h.abort).toHaveBeenCalledExactlyOnceWith(GRANT.storageKey, expect.any(String));
    expect(h.aigcFetch).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
    expect(pickup.results.get(0)).toMatchObject({ status: "failed" });
    expect(pickup.waiting).toBe(false);
  });

  it("RB17 a step the pull loop already staged is reported with no ingest call", async () => {
    await handedOver();
    output = { ...output, miniToolStep: doneState(), removeBgReport: FINISHED.report };
    status = "done";
    const pickup = await runMiniToolModelTool(removal(), USER, FINAL(), null);
    expect(pickup.results.get(0)).toEqual({ status: "reported" });
    expect(ingestCalls()).toBe(0);
  });
});

describe("the staged product is registered only past the commit point", () => {
  it("RB21 registerRemovalOutput applies the staged report against its grant with the presentation deadline, then caches the registration", async () => {
    output = { removeBgOutput: GRANT, removeBgReport: FINISHED.report, miniToolStep: doneState() };
    h.apply.mockResolvedValue({ status: "registered", assetId: ASSET });
    const presentationDeadline = Date.now() + 7_200_000;
    expect(await registerRemovalOutput(removal(), presentationDeadline)).toBe(ASSET);
    expect(h.apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ storageKey: GRANT.storageKey, sha256: "a".repeat(64), sizeBytes: 1_588_436,
      contentType: "video/webm", outcome: "completed" }), { presentation: { deadlineAt: presentationDeadline } });
    expect(h.inline).toHaveBeenCalledWith(STEP, { "miniToolAsset:0": ASSET }, 0);
  });

  it("RB22 registering again reads the cached registration back and applies nothing", async () => {
    output = { removeBgOutput: GRANT, removeBgReport: FINISHED.report, miniToolStep: doneState(), "miniToolAsset:0": ASSET };
    expect(await registerRemovalOutput(removal(), Date.now() + 7_200_000)).toBe(ASSET);
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("RB23 a removal with no staged report registers nothing and throws", async () => {
    output = { removeBgOutput: GRANT };
    await expect(registerRemovalOutput(removal(), Date.now() + 7_200_000)).rejects.toThrow();
    expect(h.apply).not.toHaveBeenCalled();
  });
});
