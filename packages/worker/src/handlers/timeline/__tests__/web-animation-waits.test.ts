// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a web-animation execution waits on its container job (#1532 design 4.3, 4.4, 4.8, 5.5 F4, acceptance item 2).
 *
 * The job is submitted naming its waiter, the execution's own `timeline` job (`{ queue: "timeline", jobId }`, the job
 * id being the execution id), so the Durable Object's completion messages wake it. Between messages the job sleeps
 * until its final check, `final_check_lead_ms` before the container path's deadline (`deadlineAt + 2 × callTimeoutMs +
 * report_grace_ms`: the Durable Object stops the job itself at `deadlineAt` and drains its model calls for at most
 * twice the job's own call limit, and the report grace covers a late alarm), instead of
 * reading the report every five seconds. Woken, it reads the job once and writes steps and phase. Before going back to
 * sleep it reads its row again: a row the user cancelled meanwhile runs `cancelling()` in the same pickup. The server
 * sends the user's cancel once; the task sends one only after a call about a running row still failed and the row was
 * written failed, and none at the deadline. A cancelling row reads its job's report
 * and settles as cancelled once the job ended (a job the Worker never held ends the row as cancelled at once). At or
 * past the container path's deadline a pickup reads once: an ended job settles as before, one still going settles a
 * running row as expired and a cancelling row as cancelled.
 * A read or submit that fails (the transport already sent it three times), or that the Worker answers 503 to, ends the
 * row as failed at once, sending it once and spending no queue attempt; a cancelling row so ended becomes cancelled.
 *
 * No real Redis / DB / ingest Worker: every dependency is a mock.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  keys: new Map<string, string>([["deepseek", "ds-key"]]),
  findById: vi.fn(),
  transition: vi.fn(),
  recordSteps: vi.fn(),
  move: vi.fn(),
  messagesPlan: vi.fn(),
  readWebAnimationJob: vi.fn(),
  submitWebAnimationJob: vi.fn(),
  cancelWebAnimationJob: vi.fn(),
  createUsageRecorder: vi.fn(),
  sumCreditsByOperationKeys: vi.fn(),
  handOffLookups: vi.fn(),
  getStorageAdapter: vi.fn(),
  error: vi.fn(),
}));

/** The web-animation report grace. */
const GRACE = 10_000;
const LEAD = 60_000;

vi.mock("@breatic/core", () => {
  const getTimelineConfig = () => ({
    web_animation: {
      viewports: { "16:9": { width: 1920, height: 1080 }, "9:16": { width: 1080, height: 1920 }, "1:1": { width: 1080, height: 1080 } },
      model: "deepseek/deepseek-v4.1-flash-1017",
      max_tokens: 32_000,
      call_timeout_ms: 300_000,
      max_package_bytes: 5_000_000,
      font_set_version: 3,
    },
  });
  return {
    db: {},
    getMiniToolsConfig: vi.fn(() => ({})),
    getStorageAdapter: h.getStorageAdapter,
    getWorkerConfig: vi.fn(() => ({ lock_duration_ms: 30_000 })),
    getNodeTaskConfig: vi.fn(() => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD })),
    getTimelineConfig,
    // As core: the deadline plus twice the job's own call limit plus the report grace.
    webAnimationEndsAt: (deadlineAt: number, callTimeoutMs: number): number => deadlineAt + 2 * callTimeoutMs + GRACE,
    ObjectMissing: class ObjectMissing extends Error {},
    ObjectTooLarge: class ObjectTooLarge extends Error {},
    env: { INGEST_BASE_URL: "http://ingest.test", INGEST_SHARED_SECRET: "s", INGEST_KEY_SEAL_PUBLIC_KEY: "test-public-key" },
    logger: { info: vi.fn(), warn: vi.fn(), error: h.error, debug: vi.fn() },
  };
});
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time, driven by the config mock above.
  ...(await import("@domain/agent/completion-waits.js")),
  ...(await import("@domain/timeline/timeline-queue.js")),
  containerCostUsd: vi.fn(),
  createUsageRecorder: h.createUsageRecorder,
  creditLotService: {},
  handOffLookups: h.handOffLookups,
  // Our keys, read per upstream; the execution has no key row of the account's own.
  provider: () => ({ llm: { messagesPlan: h.messagesPlan }, deploymentKeys: { keyOf: (upstream: string) => h.keys.get(upstream) } }),
  keysById: vi.fn(),
  // A queued row starts at once: a running slot is free (inner#1968).
  runningSlotService: {
    claimWithinLimit: vi.fn(async (id: string) => ({
      outcome: "started",
      started: { ...(await h.findById(id)), status: "running" },
      publishFailures: [],
    })),
  },
  timelineExecutionRepo: {
    findById: h.findById,
    transition: h.transition,
    recordSteps: h.recordSteps,
    llmKeyIdOf: vi.fn(async () => null),
  },
  sumCreditsByOperationKeys: h.sumCreditsByOperationKeys,
  timelineOperationKey: (executionId: string) => `timeline:${executionId}`,
  toChargeCredits: (credits: number) => credits,
  webAnimationSourceRepo: {},
  // The server sends the user's cancel once (design 4.8); the worker sends one only after a call about a running row
  // still failed and the row was written failed, and none at the deadline.
  cancelWebAnimationJob: h.cancelWebAnimationJob,
}));
vi.mock("@worker/handlers/timeline/timeline-transition.js", () => ({ move: h.move }));
// Sealing to the ingest Worker's public key is the shared module's own concern, tested there.
vi.mock("@breatic/shared/space-content", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sealModelKeys: vi.fn(async () => "sealed-keys"),
}));
vi.mock("@worker/handlers/timeline/web-animation-ingest.js", () => ({
  readWebAnimationJob: h.readWebAnimationJob,
  submitWebAnimationJob: h.submitWebAnimationJob,
}));

import type { Job } from "bullmq";
import { WebAnimationJobError } from "@breatic/shared/web-animation-job";

import { runTimelineExecution } from "@worker/handlers/timeline/web-animation-execution.js";

const NOW = 1_700_000_000_000;
const DEADLINE = NOW + 7_200_000;
/** The container path's deadline: the job's own plus the longest drain of its model calls plus the report grace. */
const ENDS_AT = DEADLINE + 2 * 300_000 + GRACE;
const FINAL_CHECK = ENDS_AT - LEAD;
const EXECUTION_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e0f";
const PLAN = {
  model: "deepseek/deepseek-v4.1-flash-1017",
  candidates: [
    { upstream: "deepseek", kind: "anthropic", baseUrl: "https://api.deepseek.com/anthropic", vendorModel: "deepseek-v4.1-flash", keyEnv: "DEEPSEEK_API_KEY" },
  ],
};

/** A queued execution the user just created. */
const QUEUED = {
  id: EXECUTION_ID,
  projectId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e01",
  spaceId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e02",
  actorUserId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e03",
  kind: "web_animation_create",
  status: "queued",
  phase: null,
  attempt: 0,
  fence: 1,
  deadlineAt: new Date(DEADLINE).toISOString(),
  steps: [] as unknown[],
  input: { prompt: "A red square slides in", engine: "deepseek", aspect: "16:9", durationSeconds: 4, fps: { num: 24, den: 1 } },
};

/**
 * A report of a job that has not ended.
 * @param over - What differs.
 * @returns The report.
 */
function runningReport(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { state: "running", phase: null, steps: [], calls: [], container: null, outputs: [], failureReason: null, ...over };
}

/**
 * The execution's job as the timeline queue hands it over.
 * @returns The job.
 */
function jobOf(): Job & { moveToDelayed: ReturnType<typeof vi.fn> } {
  return {
    id: EXECUTION_ID,
    data: { executionId: EXECUTION_ID },
    moveToDelayed: vi.fn(),
    extendLock: async () => 1,
  } as unknown as Job & { moveToDelayed: ReturnType<typeof vi.fn> };
}

/**
 * The job step the first pickup writes, captured from a first pickup so it holds whatever that pickup submits.
 * @returns The stored step.
 */
async function firstStep(): Promise<Record<string, unknown>> {
  h.findById.mockResolvedValue(QUEUED);
  h.readWebAnimationJob.mockResolvedValueOnce({ kind: "missing" });
  h.submitWebAnimationJob.mockResolvedValueOnce({ kind: "report", report: runningReport() });
  await runTimelineExecution(jobOf(), "lock").catch(() => undefined);
  const [{ steps }] = h.recordSteps.mock.calls[0]! as [{ steps: Array<Record<string, unknown>> }];
  vi.clearAllMocks();
  return steps[0]!;
}

/**
 * The status the repository's transition writes, for the events these cases send.
 * @param status - The row's status before.
 * @param type - The event.
 * @returns The status after.
 */
function statusAfter(status: string, type: string): string {
  if (type === "claim") return "running";
  // A failure on a cancelling row ends it cancelled (the repository's failure CASE).
  if (type === "failure") return status === "cancelling" ? "cancelled" : "failed";
  return status;
}

/**
 * Answer the failure event with `result`, every other event as the default mock does.
 * @param result - What the failure write returns.
 * @returns Nothing.
 */
function failureWrites(result: (row: Record<string, unknown>) => { applied: boolean; row: Record<string, unknown> }): void {
  const fallback = h.move.getMockImplementation()!;
  h.move.mockImplementation(async (row: Record<string, unknown>, event: { type: string; phase?: string }) =>
    event.type === "failure" ? result(row) : fallback(row, event));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  h.move.mockImplementation(async (row: Record<string, unknown>, event: { type: string; phase?: string }) => ({
    applied: true,
    row: { ...row, status: statusAfter(row.status as string, event.type), ...(event.phase !== undefined && { phase: event.phase }) },
  }));
  h.recordSteps.mockResolvedValue(true);
  h.messagesPlan.mockReturnValue(PLAN);
  h.createUsageRecorder.mockReturnValue({
    recordModelCall: vi.fn(),
    recordServiceCall: vi.fn(),
    settle: vi.fn(async () => undefined),
    awaitingLookup: () => [],
    operation: {},
  });
  h.sumCreditsByOperationKeys.mockResolvedValue(new Map());
  h.handOffLookups.mockResolvedValue(undefined);
});

describe("a web-animation execution waiting on its job", () => {
  it("submits the job naming the execution's own timeline job as its waiter", async () => {
    h.findById.mockResolvedValue(QUEUED);
    h.readWebAnimationJob.mockResolvedValueOnce({ kind: "missing" });
    h.submitWebAnimationJob.mockResolvedValueOnce({ kind: "report", report: runningReport() });

    await runTimelineExecution(jobOf(), "lock").catch(() => undefined);

    expect(h.submitWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.submitWebAnimationJob.mock.calls[0]![0]).toMatchObject({ waiter: { queue: "timeline", jobId: EXECUTION_ID } });
  });

  it("sleeps an accepted job until the final check before its deadline and grace", async () => {
    h.findById.mockResolvedValue(QUEUED);
    h.readWebAnimationJob.mockResolvedValueOnce({ kind: "missing" });
    h.submitWebAnimationJob.mockResolvedValueOnce({ kind: "report", report: runningReport() });
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  // A progress message wakes the job: it reads the report once, writes what changed and sleeps again.
  it("reads a running job once when woken, writes its steps and phase, and sleeps until the final check", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    h.transition.mockResolvedValue({ applied: true, row: running });
    h.readWebAnimationJob.mockResolvedValueOnce({ kind: "report", report: runningReport({ phase: "writing", steps: [{ tool: "write" }] }) });
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.recordSteps).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID, steps: [step, { tool: "write" }] }));
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), expect.objectContaining({ type: "progress", phase: "writing" }));
    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  // The user cancelled between this pickup's read and its sleep: the server already sent the cancel, so the pickup
  // reads the job's report and sends nothing.
  it("re-reads its row before sleeping and, finding it cancelling, reads the job's report and sends no cancel", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValueOnce(running).mockResolvedValue({ ...running, status: "cancelling" });
    h.transition.mockResolvedValue({ applied: true, row: running });
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "stopping" }) });
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(h.findById).toHaveBeenCalledTimes(2);
    expect(h.readWebAnimationJob).toHaveBeenCalledTimes(2);
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  // The Durable Object drains on the call limit the job was submitted with, so the task's end follows that one, not the
  // yaml's.
  it("bounds its calls by the stored job's own call limit, not the yaml's", async () => {
    const step = await firstStep();
    const stored = { ...step, request: { ...(step.request as Record<string, unknown>), callTimeoutMs: 120_000 } };
    h.findById.mockResolvedValue({ ...QUEUED, status: "cancelling", steps: [stored] });
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "stopping" }) });

    await runTimelineExecution(jobOf(), "lock").catch(() => undefined);

    expect(h.readWebAnimationJob).toHaveBeenCalledWith(`timeline:${EXECUTION_ID}`, DEADLINE + 2 * 120_000 + GRACE);
  });

  // The Durable Object writes a message when the job ends; nothing is learned by asking sooner.
  it("reads a cancelling execution's report, sends no cancel and sleeps until the final check while the job stops", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValue(cancelling);
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "stopping" }) });
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.readWebAnimationJob).toHaveBeenCalledWith(`timeline:${EXECUTION_ID}`, ENDS_AT);
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  it("settles a cancelling execution as cancelled once its report shows the job ended, sending no cancel", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValue(cancelling);
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "cancelled" }) });
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The Worker holds no job, so it never ran: there is nothing to wait for or to stop.
  it("ends a cancelling execution as cancelled when the Worker holds no job, sending no cancel and submitting nothing", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValue(cancelling);
    h.readWebAnimationJob.mockResolvedValue({ kind: "missing" });
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(h.submitWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // Past the container path's deadline the Durable Object has stopped the job and drained its calls; the task sends no
  // cancel. It reads once, settles the row as expired, and a second pickup finds the row ended and does nothing.
  it("reads a running job still going past its deadline once and settles the row as expired, sending no cancel", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValueOnce(running).mockResolvedValue({ ...running, status: "expired" });
    h.transition.mockResolvedValue({ applied: true, row: running });
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport() });
    vi.spyOn(Date, "now").mockReturnValue(ENDS_AT + 10_000);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();
    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "deadline" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The Durable Object's alarm fires up to a second early, so its expired report can be read before the deadline: the
  // report itself ends the attempt it belongs to, with no clock check (design 4.8 settlement table).
  it("settles a running row as expired on the job's expired report read before the deadline, by its fence", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    h.transition.mockResolvedValue({ applied: true, row: running });
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "expired" }) });
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE - 500);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "deadline", fence: running.fence });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The user asked for the cancel, so a job the Durable Object is still draining at the container path's end settles
  // the row as the cancel it is (acceptance item 2), on what its last report lists.
  it("reads a cancelling execution's job still stopping past its deadline once and settles it as cancelled, sending no cancel", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValueOnce(cancelling).mockResolvedValue({ ...cancelling, status: "cancelled" });
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "stopping" }) });
    vi.spyOn(Date, "now").mockReturnValue(ENDS_AT + 10_000);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();
    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
    expect(h.move).not.toHaveBeenCalledWith(expect.anything(), { type: "deadline" });
    expect(h.createUsageRecorder).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("settles a cancelling execution whose job ended by the deadline as cancelled, sending no cancel", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValue(cancelling);
    h.readWebAnimationJob.mockResolvedValue({ kind: "report", report: runningReport({ state: "cancelled" }) });
    vi.spyOn(Date, "now").mockReturnValue(ENDS_AT + 10_000);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
  });

  // The Worker answered 503 after the transport's three sends: the container could not start, so the run fails.
  it("ends the row as failed at once when the Worker cannot start the job's container, submitting once", async () => {
    h.findById.mockResolvedValue(QUEUED);
    h.readWebAnimationJob.mockResolvedValueOnce({ kind: "missing" });
    h.submitWebAnimationJob.mockRejectedValue(new WebAnimationJobError(503, "submit"));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.submitWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.move).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID, call: "submit" }), "web_animation_container_start_refused");
    // No container started, so there is no job to stop.
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // Only the submit route answers 503 for a container that could not start; on the read it is the platform's answer,
  // and the job may be running, so the failed row's job is asked once to stop.
  it("ends the row as failed at once when the report read is answered 503, reading once and sending one cancel", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    const request = (step as { request: { jobId: string; deadlineAt: number } }).request;
    h.findById.mockResolvedValue(running);
    h.readWebAnimationJob.mockRejectedValue(new WebAnimationJobError(503, "read"));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID, call: "read" }), "web_animation_call_failed");
    expect(h.error).not.toHaveBeenCalledWith(expect.anything(), "web_animation_container_start_refused");
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "failure", fence: running.fence, reason: "internal" });
    expect(h.cancelWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.cancelWebAnimationJob).toHaveBeenCalledWith(request.jobId, { deadlineAt: request.deadlineAt }, ENDS_AT);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // Storage was read through its own client's retries; a read that still fails ends the run, with no queue retry that
  // would read the job and storage again.
  it("ends the row as failed when the done job's Manifest cannot be read, with no queue retry", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    const request = (step as { request: { packageKey: string; manifestKey: string } }).request;
    h.findById.mockResolvedValue(running);
    h.transition.mockResolvedValue({ applied: true, row: running });
    const output = (key: string) => ({ key, bytes: 10, sha256: "a".repeat(64), contentType: "text/plain" });
    h.readWebAnimationJob.mockResolvedValue({
      kind: "report",
      report: runningReport({ state: "done", outputs: [output(request.packageKey), output(request.manifestKey)] }),
    });
    h.getStorageAdapter.mockResolvedValue({ read: vi.fn(async () => Promise.reject(new Error("storage down"))) });
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "failure", fence: running.fence, reason: "internal" });
  });

  it("ends the row as failed at once when the report read fails, reading once", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    h.readWebAnimationJob.mockRejectedValue(new TypeError("fetch failed"));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "failure", fence: running.fence, reason: "internal" });
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID, call: "read" }), "web_animation_call_failed");
    expect(h.cancelWebAnimationJob).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The user cancelled while the read was failing: the failure wrote the row cancelled, and the server sent that cancel.
  it("sends no cancel when the failure write finds the row cancelling and writes it cancelled", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    h.readWebAnimationJob.mockRejectedValue(new TypeError("fetch failed"));
    failureWrites((row) => ({ applied: true, row: { ...row, status: "cancelled" } }));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "running" }), { type: "failure", fence: running.fence, reason: "internal" });
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // Another writer ended the row first; this pickup wrote nothing, so it asks nothing of the job.
  it("sends no cancel when the failure write is not applied", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    h.readWebAnimationJob.mockRejectedValue(new TypeError("fetch failed"));
    failureWrites((row) => ({ applied: false, row: { ...row, status: "failed" } }));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("ends the row as failed at once when the submit fails, submitting once", async () => {
    h.findById.mockResolvedValue(QUEUED);
    h.readWebAnimationJob.mockResolvedValueOnce({ kind: "missing" });
    h.submitWebAnimationJob.mockRejectedValue(new TypeError("fetch failed"));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.submitWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.move).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(h.cancelWebAnimationJob).toHaveBeenCalledOnce();
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("ends a cancelling row at once when its report read fails, reading once and sending no cancel", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValue(cancelling);
    h.readWebAnimationJob.mockRejectedValue(new TypeError("fetch failed"));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.readWebAnimationJob).toHaveBeenCalledOnce();
    expect(h.cancelWebAnimationJob).not.toHaveBeenCalled();
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "failure", fence: cancelling.fence, reason: "internal" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });
});
