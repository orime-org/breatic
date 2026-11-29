// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An export's pickup (#1490 design §6): render the source package to video on the render container class.
 *
 * The render job is fixed once, in the row's steps, from the frozen frame and length, the source version's package and
 * font set and the video key acceptance minted. It is submitted naming this export's own queue job as its waiter, and
 * waits as a create does (inner#2072 design 4.8): the pickup sleeps until its final check, and the render's completion
 * messages (each phase, each whole percent, its end) wake it sooner to read the report once and show the phase and
 * percent. An export calls no model, so its end is its deadline plus `report_grace_ms`, with no drain. An ended report
 * settles by its own state whenever it is read; a render still going at the end expires a running row and cancels a
 * cancelling one. The task sends a cancel only after a read or submit about a running row still failed and the row was
 * written failed (a submit answered 503 started no container); the user's cancel is the server's.
 *
 * A done report carries the video and its cover as the ingest Worker measured them; registration files them as one
 * studio asset, and the row succeeds with it. Only the container's use is recorded: an export calls no model. The job
 * lock is re-checked before the usage, the charge and the terminal transition, as for a creation job.
 */

import { coverKeyFor, getMiniToolsConfig, getTimelineConfig, getWorkerConfig, NotFoundError, projectAssetReferenceService } from "@breatic/core";
import {
  cancelWebAnimationJob,
  containerCostUsd,
  createUsageRecorder,
  ingestReportService,
  timelineOperationKey,
  webAnimationGrantRepo,
  webAnimationSourceRepo,
  timelineExecutionRepo,
  type TimelineExecutionEvent,
} from "@breatic/domain";
import type { TimelineExecution } from "@breatic/shared";
import type { WebAnimationExecutionInput } from "@breatic/shared/space-content";
import {
  WEB_ANIMATION_RENDER_CONTAINER_CLASS,
  webAnimationRenderJobRequestSchema,
  type WebAnimationRenderJobReport,
  type WebAnimationRenderJobRequest,
} from "@breatic/shared/web-animation-job";
import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { move } from "@worker/handlers/timeline/timeline-transition.js";
import { renderJobs, type IngestAnswer } from "@worker/handlers/timeline/web-animation-ingest.js";
import { callJobRoute, chargeExecution, ended, owns, storedStep, timelineWaiter, type Ended, type Held } from "@worker/handlers/timeline/web-animation-pickup.js";

/** The service an export's container use is recorded and charged under. */
const RENDER_SERVICE = "cloudflare-container:web_animation_render";

/** The render job as the row keeps it: everything but the waiter and the message retention, which each submit adds. */
const storedRequestSchema = webAnimationRenderJobRequestSchema.omit({ waiter: true, retentionMs: true });

/** The render job as the row keeps it. */
type StoredRequest = Omit<WebAnimationRenderJobRequest, "waiter" | "retentionMs">;

/** The step that fixes an export's render job, written before its first submission. */
interface RenderStep {
  kind: "render_job";
  request: StoredRequest;
}

/** One pickup of an export. */
interface RenderPickup extends Held {
  step: RenderStep;
  /** When the job's last report is due: its deadline plus `report_grace_ms`. */
  endsAt: number;
}

/** A render report that ended; only these settle. */
type EndedRender = Ended<WebAnimationRenderJobReport>;

/** What the Worker answered about the render job. */
type RenderAnswer = IngestAnswer<WebAnimationRenderJobReport>;

/** An ended report that carries nothing, for a job the Worker cannot run. */
const DISABLED: EndedRender = { state: "failed", phase: null, progress: null, container: null, video: null, failureReason: "feature_disabled" };

/**
 * The render job an export runs, fixed from its frozen input and its source version.
 * @param row - The export.
 * @param input - Its frozen input.
 * @returns The step.
 * @throws {Error} When the source version is gone.
 */
async function newStep(row: TimelineExecution, input: Extract<WebAnimationExecutionInput, { kind: "web_animation_export" }>): Promise<RenderStep> {
  const source = await webAnimationSourceRepo.findById(input.sourceVersionId);
  if (source === undefined) throw new Error(`Source version ${input.sourceVersionId} is gone`);
  return {
    kind: "render_job",
    request: storedRequestSchema.parse({
      containerClass: WEB_ANIMATION_RENDER_CONTAINER_CLASS,
      jobId: timelineOperationKey(row.id),
      deadlineAt: Date.parse(row.deadlineAt),
      packageKey: source.packageKey,
      fontSetVersion: source.fontSetVersion,
      width: input.width,
      height: input.height,
      fps: input.fps,
      durationFrames: input.durationFrames,
      quality: getTimelineConfig().web_animation.render_quality,
      videoKey: input.videoKey,
      coverKey: coverKeyFor(input.videoKey),
    }),
  };
}

/**
 * Record the container's use, the only thing an export spends.
 * @param pickup - The pickup.
 * @param report - The terminal report, or the last one of a render still going at the export's end.
 * @returns Nothing once the row is written.
 * @throws {Error} When the write fails.
 */
async function recordUsage(pickup: RenderPickup, report: WebAnimationRenderJobReport): Promise<void> {
  if (report.container === null) return;
  const { row } = pickup;
  const recorder = createUsageRecorder({
    operationKey: timelineOperationKey(row.id),
    feature: "timeline_web_animation",
    actorUserId: row.actorUserId,
    projectId: row.projectId,
    onMissingCost: () => {},
  });
  recorder.recordServiceCall({
    source: "container",
    service: RENDER_SERVICE,
    provider: "cloudflare",
    requests: 1,
    costUsd: containerCostUsd(report.container, getTimelineConfig().web_animation.render_container, getMiniToolsConfig().prices),
    costSource: "computed",
  });
  await recorder.settle();
}

/**
 * Settle a report and end the row: the usage, the charge and the transition, each behind the job lock.
 * @param pickup - The pickup.
 * @param report - The terminal report, or the last one of a render still going at the export's end.
 * @param event - How the row ends.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function settle(pickup: RenderPickup, report: WebAnimationRenderJobReport, event: TimelineExecutionEvent): Promise<void> {
  if (!(await owns(pickup))) return;
  await recordUsage(pickup, report);
  if (!(await owns(pickup))) return;
  await chargeExecution(pickup.row, { model: RENDER_SERVICE, provider: "cloudflare" });
  if (!(await owns(pickup))) return;
  await move(pickup.row, event);
}

/**
 * File a done render's video and cover as one studio asset, through the grant acceptance opened.
 * @param pickup - The pickup.
 * @param report - The done report.
 * @returns The success with the asset, or the failure when it was not filed.
 * @throws {Error} When registration fails for a reason a retry may clear.
 */
async function register(pickup: RenderPickup, report: EndedRender): Promise<TimelineExecutionEvent> {
  const { row, step } = pickup;
  const failed: TimelineExecutionEvent = { type: "failure", fence: row.fence, reason: "save_failed" };
  const video = report.video;
  if (video === null || video.storageKey !== step.request.videoKey) return failed;
  try {
    const outcome = await ingestReportService.applyIngestReport({
      storageKey: video.storageKey,
      outcome: "completed",
      sha256: video.sha256,
      sizeBytes: video.sizeBytes,
      contentType: video.contentType,
      width: video.width,
      height: video.height,
      durationSeconds: video.durationSeconds,
      cover: video.cover === null ? null : { ...video.cover },
    });
    if (outcome.status !== "registered" && outcome.status !== "already_registered") return failed;
    await relateToHolders(row.id, outcome.assetId);
    return { type: "success", fence: row.fence, resultAssetId: outcome.assetId };
  } catch (err) {
    if (err instanceof NotFoundError) return failed;
    throw err;
  }
}

/**
 * Relate an export's video to every Project holding the export: its own and each copy made while it rendered
 * (inner#2171 design §5.3). A holder Project deleted since has nowhere to show it and is passed over.
 * @param executionId - The export.
 * @param assetId - Its registered video.
 * @throws {Error} When a relation cannot be written; the finish runs again.
 */
async function relateToHolders(executionId: string, assetId: string): Promise<void> {
  for (const projectId of await webAnimationGrantRepo.projectsHolding(executionId)) {
    try {
      await projectAssetReferenceService.recordProjectAssetReferences({ projectId, assetIds: [assetId] });
    } catch (err) {
      if (!(err instanceof projectAssetReferenceService.ProjectMediaScopeUnavailableError)) throw err;
    }
  }
}

/**
 * Settle an ended report found by a pickup of a running export, by the render's own end whenever it is read.
 * @param pickup - The pickup.
 * @param report - The terminal report.
 * @returns Nothing.
 * @throws {Error} When a write fails.
 */
async function finish(pickup: RenderPickup, report: EndedRender): Promise<void> {
  const fence = pickup.row.fence;
  if (report.state === "expired") return settle(pickup, report, { type: "deadline", fence });
  if (report.state === "done") return settle(pickup, report, await register(pickup, report));
  const reason = report.state === "failed" ? (report.failureReason ?? "render_failed") : "container_cancelled";
  return settle(pickup, report, { type: "failure", fence, reason });
}

/**
 * Send one read or submit, ending the row on a call that still fails; the one cancel goes to the render class.
 * @param pickup - The pickup.
 * @param call - Which call.
 * @param send - Sends it.
 * @returns The answer, or null once the row is ended.
 * @throws {Error} When the row's write fails.
 */
function callIngest(pickup: RenderPickup, call: "read" | "submit", send: () => Promise<RenderAnswer>): Promise<RenderAnswer | null> {
  const { jobId, deadlineAt } = pickup.step.request;
  return callJobRoute(pickup, call, send, () => cancelWebAnimationJob(jobId, { deadlineAt }, pickup.endsAt, WEB_ANIMATION_RENDER_CONTAINER_CLASS));
}

/**
 * Read a cancelling export's render and end the row as cancelled once the render ended, or at the export's end. The
 * server sent the cancel once; this pickup only reads, and a render the Worker never held ends the row at once.
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {StillRunning} While the render is still going; its end writes a message.
 * @throws {Error} When a write fails.
 */
async function cancelling(pickup: RenderPickup): Promise<void> {
  const answer = await callIngest(pickup, "read", () => renderJobs.read(pickup.step.request.jobId, pickup.endsAt));
  if (answer === null) return;
  if (answer.kind === "disabled") return settle(pickup, DISABLED, { type: "failure", fence: pickup.row.fence, reason: "feature_disabled" });
  if (answer.kind === "missing") {
    if (await owns(pickup)) await move(pickup.row, { type: "cancelAck" });
    return;
  }
  if (ended(answer.report) || Date.now() >= pickup.endsAt) return settle(pickup, answer.report, { type: "cancelAck" });
  throw new StillRunning(resumeAtFor(pickup.endsAt, Date.now()));
}

/**
 * Show a running render's phase and whole percent on the row, when either changed.
 * @param pickup - The pickup.
 * @param report - The running report.
 * @returns Nothing.
 * @throws {Error} When the write fails.
 */
async function noteProgress(pickup: RenderPickup, report: WebAnimationRenderJobReport): Promise<void> {
  const { row } = pickup;
  if (report.phase === null) return;
  // The percent shows only while it renders; saving has none. The container sends each whole percent over 100, and
  // rounding gives that whole percent back (0.29 * 100 is 28.999999999999996).
  const progress = report.phase === "rendering" && report.progress !== null ? Math.round(report.progress * 100) : null;
  if (report.phase !== row.phase || progress !== row.progress) await move(row, { type: "progress", fence: row.fence, phase: report.phase, progress });
}

/**
 * Read the render job, submitting it when the Worker holds none, and settle it once it ends; a call that fails ends
 * the row.
 * @param pickup - The pickup.
 * @returns Nothing.
 * @throws {StillRunning} While the job runs.
 * @throws {Error} When a write fails.
 */
async function running(pickup: RenderPickup): Promise<void> {
  const { step: { request }, endsAt, row } = pickup;
  let answer = await callIngest(pickup, "read", () => renderJobs.read(request.jobId, endsAt));
  if (answer === null) return;
  if (answer.kind === "missing") {
    // The Worker holds no job, so it never ran; past the deadline it is not started.
    if (Date.now() >= request.deadlineAt) {
      if (await owns(pickup)) await move(row, { type: "deadline" });
      return;
    }
    const sent: WebAnimationRenderJobRequest = { ...request, waiter: timelineWaiter(pickup), retentionMs: getWorkerConfig().completion_retention_ms };
    answer = await callIngest(pickup, "submit", () => renderJobs.submit(sent, endsAt));
    if (answer === null) return;
  }
  if (answer.kind === "disabled") return settle(pickup, DISABLED, { type: "failure", fence: row.fence, reason: "feature_disabled" });
  const report = answer.kind === "report" ? answer.report : null;
  if (report !== null && ended(report)) return finish(pickup, report);
  if (Date.now() >= endsAt) {
    if (report !== null) return settle(pickup, report, { type: "deadline" });
    if (await owns(pickup)) await move(row, { type: "deadline" });
    return;
  }
  if (report !== null) await noteProgress(pickup, report);
  // The user may have cancelled since this pickup read the row; a cancelling row then reads its render's ending now.
  const current = await timelineExecutionRepo.findById(row.id);
  if (current?.status === "cancelling") return cancelling({ ...pickup, row: current });
  throw new StillRunning(resumeAtFor(endsAt, Date.now()));
}

/**
 * One pickup of an export this pickup already took.
 * @param held - The pickup's hold.
 * @param input - The export's frozen input.
 * @returns Nothing.
 * @throws {StillRunning} While the render job runs.
 * @throws {Error} When a write fails; the job's retry picks it up again.
 */
export async function runExport(held: Held, input: Extract<WebAnimationExecutionInput, { kind: "web_animation_export" }>): Promise<void> {
  const { row } = held;
  let step = storedStep(row.steps, "render_job", storedRequestSchema);
  if (step === undefined) {
    step = await newStep(row, input);
    if (!(await timelineExecutionRepo.recordSteps({ id: row.id, fence: row.fence, steps: [step, ...row.steps] }))) return;
  }
  const pickup: RenderPickup = { ...held, step, endsAt: step.request.deadlineAt + getTimelineConfig().web_animation.report_grace_ms };
  if (row.status === "cancelling") return cancelling(pickup);
  return running(pickup);
}
