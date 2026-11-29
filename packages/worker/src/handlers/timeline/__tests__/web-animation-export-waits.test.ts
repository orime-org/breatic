// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a web-animation export waits on its render job (inner#2072 design 4.8, the web-animation settle table and the three-job table,
 * acceptance item 2): the same wait and settlement as a create or a modification (`web-animation-waits.test.ts`), on
 * the render container class.
 *
 * The render job is submitted naming the export's own `timeline` job as its waiter (`{ queue: "timeline", jobId }`,
 * the job id being the execution id), so the render Durable Object's completion messages wake it. Between messages
 * the job sleeps until its final check before the export's end, which is `deadlineAt + report_grace_ms`: an export
 * calls no model, so there is no drain to wait for. It never reads every `poll_interval_ms`. Woken, it reads the
 * report once and writes the phase and whole percent as a `progress` event; before sleeping again it reads its row,
 * and a row the user cancelled meanwhile reads its report in the same pickup. An ended report settles by its own state
 * at any time; a job still going at the export's end ends a running row as expired and a cancelling row as cancelled.
 * The server sends the user's cancel once; the task sends one only after a read or submit about a running row still
 * failed (the transport already sent it three times) and the row was written failed, except a submit answered 503,
 * whose container never started. A cancelling row never sends one.
 *
 * The ingest Worker is stood in for at the HTTP transport (`httpRequest`), so the worker's and domain's own callers of
 * the job routes run as they are; every other dependency is a mock.
 */

import { vi, describe, it, expect, beforeEach } from "vitest";
import type * as sharedModule from "@breatic/shared";

const h = vi.hoisted(() => ({
  findById: vi.fn(),
  transition: vi.fn(),
  recordSteps: vi.fn(),
  move: vi.fn(),
  httpRequest: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(),
  createUsageRecorder: vi.fn(),
  sumCreditsByOperationKeys: vi.fn(),
  applyIngestReport: vi.fn(),
  findSource: vi.fn(),
  error: vi.fn(),
}));

/** `web_animation.report_grace_ms`. */
const GRACE = 10_000;
/** `web_animation.call_timeout_ms`, which an export never waits on. */
const CALL_TIMEOUT = 300_000;
/** `final_check_lead_ms`. */
const LEAD = 60_000;
/** The worker's `poll_interval`, which only the short rechecks after the final check use. */
const POLL = 3_000;

vi.mock("@breatic/core", () => ({
  db: {},
  coverKeyFor: (videoKey: string): string => videoKey.replace(/\.mp4$/, "_cover.png"),
  getMiniToolsConfig: vi.fn(() => ({ prices: {} })),
  getStorageAdapter: vi.fn(),
  getWorkerConfig: vi.fn(() => ({ lock_duration_ms: 30_000, poll_interval: POLL, completion_retention_ms: 86_400_000 })),
  getNodeTaskConfig: vi.fn(() => ({ default_budget_ms: 7_200_000, final_check_lead_ms: LEAD })),
  // No `poll_interval_ms` and no `source_refresh_interval_ms`: the export waits on neither (inner#2072 design 4.8).
  getTimelineConfig: () => ({
    web_animation: {
      call_timeout_ms: CALL_TIMEOUT,
      report_grace_ms: GRACE,
      render_quality: "standard",
      render_container: {},
    },
  }),
  // As core: a creation job's end, which an export's is not.
  webAnimationEndsAt: (deadlineAt: number, callTimeoutMs: number): number => deadlineAt + 2 * callTimeoutMs + GRACE,
  // The running-slot grace as designed (inner#2072 design 4.8 "运行名额"): a creation job's drain plus the report grace.
  timelineReportGraceMs: (): number => 2 * CALL_TIMEOUT + GRACE,
  ObjectMissing: class ObjectMissing extends Error {},
  ObjectTooLarge: class ObjectTooLarge extends Error {},
  NotFoundError: class NotFoundError extends Error {},
  env: { INGEST_BASE_URL: "http://ingest.test", INGEST_SHARED_SECRET: "s", INGEST_KEY_SEAL_PUBLIC_KEY: "test-public-key" },
  logger: { info: vi.fn(), warn: vi.fn(), error: h.error, debug: vi.fn() },
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof sharedModule>()),
  httpRequest: h.httpRequest,
}));
vi.mock("@breatic/domain", async () => ({
  // The real wake-up time and the real ingest job calls, driven by the mocks above.
  ...(await import("@domain/agent/completion-waits.js")),
  ...(await import("@domain/timeline/timeline-queue.js")),
  ...(await import("@domain/timeline/web-animation-ask.js")),
  ...(await import("@domain/timeline/web-animation-cancel.js")),
  containerCostUsd: vi.fn(() => 0.01),
  createUsageRecorder: h.createUsageRecorder,
  creditLotService: {},
  handOffLookups: vi.fn(async () => undefined),
  ingestReportService: { applyIngestReport: h.applyIngestReport },
  keysById: vi.fn(),
  provider: vi.fn(),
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
  webAnimationSourceRepo: { findById: h.findSource },
}));
vi.mock("@worker/handlers/timeline/timeline-transition.js", () => ({ move: h.move }));

import type { Job } from "bullmq";

import { runTimelineExecution } from "@worker/handlers/timeline/web-animation-execution.js";

const NOW = 1_700_000_000_000;
const DEADLINE = NOW + 7_200_000;
/** The export's end: its deadline plus the report grace, with no model-call drain. */
const ENDS_AT = DEADLINE + GRACE;
const FINAL_CHECK = ENDS_AT - LEAD;
const EXECUTION_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e1f";
const JOB_ID = `timeline:${EXECUTION_ID}`;
const SOURCE_VERSION_ID = "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e1a";
const VIDEO_KEY = "generated/2026/11/26/export.mp4";
const RENDER_CLASS = "WebAnimationRenderContainer";
const JOB_URL = `http://ingest.test/jobs/${RENDER_CLASS}/${encodeURIComponent(JOB_ID)}`;

/** A queued export the user just asked for. */
const QUEUED = {
  id: EXECUTION_ID,
  projectId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e11",
  spaceId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e12",
  actorUserId: "0198f0c2-1a2b-7c3d-8e4f-5a6b7c8d9e13",
  kind: "web_animation_export",
  status: "queued",
  phase: null,
  progress: null,
  attempt: 0,
  fence: 1,
  deadlineAt: new Date(DEADLINE).toISOString(),
  steps: [] as unknown[],
  input: { sourceVersionId: SOURCE_VERSION_ID, width: 1080, height: 1920, fps: { num: 24, den: 1 }, durationFrames: 144, videoKey: VIDEO_KEY },
};

/**
 * A render report.
 * @param over - What differs from a render that has not started rendering.
 * @returns The report.
 */
function renderReport(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { state: "running", phase: null, progress: null, container: null, video: null, failureReason: null, ...over };
}

/** What the stand-in ingest Worker answers each route with; a thrown error is the transport giving up. */
const ingest: {
  read: () => Response;
  submit: () => Response;
  cancel: () => Response;
} = { read: () => answer(404), submit: () => answer(200, renderReport()), cancel: () => answer(200, renderReport({ state: "cancelled" })) };

/**
 * One answer of the ingest Worker.
 * @param status - Its status.
 * @param body - Its JSON body, if any.
 * @returns The response.
 */
function answer(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The calls the stand-in ingest Worker received, by route. */
function sent(route: "read" | "submit" | "cancel"): { url: string; body: unknown }[] {
  return h.httpRequest.mock.calls
    .map(([url, init]: [string, RequestInit]) => ({ url, init }))
    .filter(({ url, init }) => {
      if (route === "cancel") return url.endsWith("/cancel");
      if (route === "submit") return url === "http://ingest.test/jobs" && init.method === "POST";
      return url === JOB_URL && init.method === "GET";
    })
    .map(({ url, init }) => ({ url, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined }));
}

/**
 * The export's job as the timeline queue hands it over.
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
 * The render step the first pickup writes, captured from a first pickup.
 * @returns The stored step.
 */
async function firstStep(): Promise<Record<string, unknown>> {
  h.findById.mockResolvedValue(QUEUED);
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
  // The repository writes a cancelling row cancelled on a success, a failure or a deadline.
  if (type === "failure" || type === "deadline" || type === "success") return status === "cancelling" ? "cancelled" : type === "deadline" ? "expired" : type === "success" ? "succeeded" : "failed";
  if (type === "cancelAck") return "cancelled";
  return status;
}

/**
 * Answer the failure event with `result`, every other event as the default mock does.
 * @param result - What the failure write returns.
 * @returns Nothing.
 */
function failureWrites(result: (row: Record<string, unknown>) => { applied: boolean; row: Record<string, unknown> }): void {
  const fallback = h.move.getMockImplementation()!;
  h.move.mockImplementation(async (row: Record<string, unknown>, event: { type: string }) =>
    event.type === "failure" ? result(row) : fallback(row, event));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  ingest.read = () => answer(404);
  ingest.submit = () => answer(200, renderReport());
  ingest.cancel = () => answer(200, renderReport({ state: "cancelled" }));
  h.httpRequest.mockImplementation(async (url: string, init: RequestInit) => {
    if (url.endsWith("/cancel")) return ingest.cancel();
    if (url === "http://ingest.test/jobs" && init.method === "POST") return ingest.submit();
    if (url === JOB_URL && init.method === "GET") return ingest.read();
    throw new Error(`unexpected call ${init.method ?? "GET"} ${url}`);
  });
  h.move.mockImplementation(async (row: Record<string, unknown>, event: { type: string; phase?: string; progress?: number | null }) => ({
    applied: true,
    row: {
      ...row,
      status: statusAfter(row.status as string, event.type),
      ...(event.phase !== undefined && { phase: event.phase }),
      ...(event.progress !== undefined && { progress: event.progress }),
    },
  }));
  h.transition.mockImplementation(async ({ id }: { id: string }) => ({ applied: true, row: { ...(await h.findById(id)) } }));
  h.recordSteps.mockResolvedValue(true);
  h.findSource.mockResolvedValue({ id: SOURCE_VERSION_ID, packageKey: `web-animation/p/${SOURCE_VERSION_ID}/index.html`, fontSetVersion: 3 });
  h.createUsageRecorder.mockReturnValue({ recordServiceCall: vi.fn(), settle: vi.fn(async () => undefined) });
  h.sumCreditsByOperationKeys.mockResolvedValue(new Map());
});

describe("a web-animation export waiting on its render job", () => {
  it("submits the render job naming the export's own timeline job as its waiter", async () => {
    h.findById.mockResolvedValue(QUEUED);

    await runTimelineExecution(jobOf(), "lock").catch(() => undefined);

    expect(sent("submit")).toHaveLength(1);
    expect(sent("submit")[0]!.body).toMatchObject({ containerClass: RENDER_CLASS, jobId: JOB_ID, waiter: { queue: "timeline", jobId: EXECUTION_ID } });
  });

  it("sleeps an accepted render until the final check before its deadline plus the report grace, with no drain", async () => {
    h.findById.mockResolvedValue(QUEUED);
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  // A progress message wakes the job: it reads the report once, writes the phase and whole percent, and sleeps again.
  it("reads a running render once when woken, writes its phase and whole percent, and sleeps until the final check", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    ingest.read = () => answer(200, renderReport({ phase: "rendering", progress: 0.4 }));
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(sent("read")).toHaveLength(1);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), expect.objectContaining({ type: "progress", phase: "rendering", progress: 40 }));
    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  // The user cancelled between this pickup's read and its sleep: the server already sent the cancel.
  it("re-reads its row before sleeping and, finding it cancelling, reads the render's report and sends no cancel", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValueOnce(running).mockResolvedValue({ ...running, status: "cancelling" });
    h.transition.mockResolvedValue({ applied: true, row: running });
    ingest.read = () => answer(200, renderReport({ phase: "rendering", progress: 0.4 }));
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(h.findById).toHaveBeenCalledTimes(2);
    expect(sent("read")).toHaveLength(2);
    expect(sent("cancel")).toHaveLength(0);
    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  // The render Durable Object writes a message when the job ends; nothing is learned by asking sooner.
  it("reads a cancelling export's report, sends no cancel and sleeps until the final check while the render runs", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "cancelling", steps: [step] });
    ingest.read = () => answer(200, renderReport({ phase: "rendering", progress: 0.4 }));
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(sent("read")).toHaveLength(1);
    expect(sent("cancel")).toHaveLength(0);
    expect(job.moveToDelayed).toHaveBeenCalledWith(FINAL_CHECK, "lock");
  });

  it("settles a cancelling export as cancelled once its report shows the render ended, sending no cancel", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "cancelling", steps: [step] });
    ingest.read = () => answer(200, renderReport({ state: "cancelled" }));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("cancel")).toHaveLength(0);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The Worker holds no render job, so it never ran: there is nothing to wait for or to stop.
  it("ends a cancelling export as cancelled when the Worker holds no render job, sending no cancel and submitting nothing", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "cancelling", steps: [step] });
    ingest.read = () => answer(404);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("cancel")).toHaveLength(0);
    expect(sent("submit")).toHaveLength(0);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("settles a cancelling export whose render is still going at its end as cancelled, sending no cancel", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "cancelling", steps: [step] });
    ingest.read = () => answer(200, renderReport({ phase: "rendering", progress: 0.4 }));
    vi.spyOn(Date, "now").mockReturnValue(ENDS_AT);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("read")).toHaveLength(1);
    expect(sent("cancel")).toHaveLength(0);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), { type: "cancelAck" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // At its deadline the render Durable Object stops the job itself; the task sends no cancel and reads once.
  it("reads a running render still going at its end once and settles the export as expired, sending no cancel", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => answer(200, renderReport({ phase: "rendering", progress: 0.4 }));
    vi.spyOn(Date, "now").mockReturnValue(ENDS_AT);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("read")).toHaveLength(1);
    expect(sent("cancel")).toHaveLength(0);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "deadline" });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The render Durable Object's alarm fires up to a second early, so its expired report can be read before the
  // deadline: the report ends the attempt it belongs to, with no clock check (design 4.8 settlement table).
  it("settles a running export as expired on the render's expired report read before the deadline, by its fence", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    ingest.read = () => answer(200, renderReport({ state: "expired" }));
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE - 500);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), { type: "deadline", fence: running.fence });
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The end is the deadline plus the report grace, not a creation job's drain: a millisecond before it the job sleeps.
  it("keeps waiting on a render still going a millisecond before its deadline plus the report grace", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => answer(200, renderReport({ phase: "rendering", progress: 0.4 }));
    vi.spyOn(Date, "now").mockReturnValue(ENDS_AT - 1);
    const job = jobOf();

    await runTimelineExecution(job, "lock").catch(() => undefined);

    expect(h.move).not.toHaveBeenCalledWith(expect.anything(), { type: "deadline" });
    expect(job.moveToDelayed).toHaveBeenCalledWith(ENDS_AT, "lock");
  });

  // The conclusion follows how the render itself ended, whenever it is read (settle table, first row).
  it("settles a render that failed by its report even when the report is read past the export's end", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => answer(200, renderReport({ state: "failed", container: { wallMs: 1_000, cpuUsec: null }, failureReason: "render_failed" }));
    // Past any end the export could be given, a creation job's drain included.
    vi.spyOn(Date, "now").mockReturnValue(DEADLINE + 2 * CALL_TIMEOUT + GRACE + 10_000);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), expect.objectContaining({ type: "failure", reason: "render_failed" }));
    expect(h.move).not.toHaveBeenCalledWith(expect.anything(), { type: "deadline" });
  });

  it("ends the export as failed at once when the report read fails, reading once and sending one cancel to the render class", async () => {
    const step = await firstStep();
    const running = { ...QUEUED, status: "running", steps: [step] };
    h.findById.mockResolvedValue(running);
    ingest.read = () => {
      throw new TypeError("fetch failed");
    };
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("read")).toHaveLength(1);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID }), expect.any(String));
    expect(sent("cancel")).toEqual([{ url: `${JOB_URL}/cancel`, body: { deadlineAt: DEADLINE } }]);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // A 503 on a read came from the platform, not from a container that could not start; the render may be going.
  it("ends the export as failed at once when the report read is answered 503, sending one cancel", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => answer(503);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("read")).toHaveLength(1);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ id: EXECUTION_ID }), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(sent("cancel")).toHaveLength(1);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The submit route answers 503 when the render container could not start: there is no render to stop.
  it("ends the export as failed at once when the render container cannot start, submitting once and sending no cancel", async () => {
    h.findById.mockResolvedValue(QUEUED);
    ingest.submit = () => answer(503);
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("submit")).toHaveLength(1);
    expect(h.move).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ executionId: EXECUTION_ID }), expect.any(String));
    expect(sent("cancel")).toHaveLength(0);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("ends the export as failed at once when the submit fails, submitting once and sending one cancel", async () => {
    h.findById.mockResolvedValue(QUEUED);
    ingest.submit = () => {
      throw new TypeError("fetch failed");
    };
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("submit")).toHaveLength(1);
    expect(h.move).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(sent("cancel")).toHaveLength(1);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The cancel the task sends rests on the transport's three sends too; a failure is logged and the row stays failed.
  it("keeps the export failed when the one cancel it sends fails, sending it once", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => {
      throw new TypeError("fetch failed");
    };
    ingest.cancel = () => {
      throw new TypeError("fetch failed");
    };
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("cancel")).toHaveLength(1);
    expect(h.move).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("ends a cancelling export at once when its report read fails, reading once and sending no cancel", async () => {
    const step = await firstStep();
    const cancelling = { ...QUEUED, status: "cancelling", steps: [step] };
    h.findById.mockResolvedValue(cancelling);
    ingest.read = () => {
      throw new TypeError("fetch failed");
    };
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("read")).toHaveLength(1);
    expect(sent("cancel")).toHaveLength(0);
    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelling" }), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // The user cancelled while the read was failing: the failure wrote the row cancelled, and the server sent that cancel.
  it("sends no cancel when the failure write finds the export cancelling and writes it cancelled", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => {
      throw new TypeError("fetch failed");
    };
    failureWrites((row) => ({ applied: true, row: { ...row, status: "cancelled" } }));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(h.move).toHaveBeenCalledWith(expect.objectContaining({ status: "running" }), expect.objectContaining({ type: "failure", reason: "internal" }));
    expect(sent("cancel")).toHaveLength(0);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });

  // Another writer ended the row first; this pickup wrote nothing, so it asks nothing of the render.
  it("sends no cancel when the failure write is not applied", async () => {
    const step = await firstStep();
    h.findById.mockResolvedValue({ ...QUEUED, status: "running", steps: [step] });
    ingest.read = () => {
      throw new TypeError("fetch failed");
    };
    failureWrites((row) => ({ applied: false, row: { ...row, status: "failed" } }));
    const job = jobOf();

    await expect(runTimelineExecution(job, "lock")).resolves.toBeUndefined();

    expect(sent("cancel")).toHaveLength(0);
    expect(job.moveToDelayed).not.toHaveBeenCalled();
  });
});
