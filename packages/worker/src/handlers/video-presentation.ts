// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The staged presentation job (inner#1306; frames-split design §5.1 steps 1, 2 and 2a, §5.4, §7.1, §7.1.1, §7.6).
 *
 * One durable job per presentation jobId, after `advance-plan-job.ts`: each pickup reads the DO once through `prepare`
 * (D from its capability while the job runs, from the answer's deadlineAt once it ended), settles the attempts the DO
 * knows from their `/jobs` reports, and submits only the next allowed stage or attempt; while work is in flight it
 * sleeps to the final check, and a sub-job's completion message promotes it earlier. Sub-jobs run on the frozen standard-4
 * class under §5.4 ids, their output key from the shared key function; each attempt's measured usage is recorded once
 * as a platform expense keyed by its full job id, then marked with `report_chunk Rec`. The DO assembles and publishes
 * the bundle; the worker only forwards the job DO's measured output receipts and syncs the presentation pins from each answer. At D the job fails `expired`.
 * Once the candidate failed, was archived or passed D, a pickup only reads its attempts' job reports and records the usage
 * of each that ended (§7.1.1 Exp); it submits nothing more. A call to ingest that fails after the transport's three sends,
 * or that ingest answers with an error status, ends the job for good (inner#2072 design 4.14); its settle pickup logs it
 * and ends. A step or report the DO declines (`accepted: false`) is read again once, then the pickup sleeps to the final
 * check.
 */

import { DelayedError, UnrecoverableError, type Job, type Queue } from 'bullmq';
import { defaultJobOpts, env, getMiniToolsConfig, getNodeTaskConfig, getRedis, getStorageAdapter, logger, publishVideoPresentationChanged } from '@breatic/core';
import { assetRepo, containerCostUsd, createUsageRecorder, syncPresentationPins, VIDEO_PRESENTATION_QUEUE, type VideoPresentationJob } from '@breatic/domain';
import {
  prepareVideoPresentationAtIngest, readMiniToolPlanJob, readMiniToolPlanJobById, stepVideoPresentationAtIngest, untilDeadline, videoPresentationAtIngest,
  videoPresentationWorkKeyFor, type MiniToolPlanJobReport, type MiniToolPlanJobRequest, type VideoPresentationChunkReport,
  type StudioAssetEntity, type VideoPresentationChunkUnit, type VideoPresentationPrepareAnswer, type VideoPresentationPricing,
} from '@breatic/shared';
import { videoContainerJobId } from '@breatic/shared/mini-tools';
import { advanceMiniToolPlanJob, planCompletion, planReadUntil, planReportingEnd } from '@worker/handlers/mini-tool/advance-plan-job.js';
import { resumeAtFor } from '@worker/handlers/final-check.js';
import { StillRunning } from '@worker/handlers/still-running.js';
import { gridCountOf, presentationRecipeOf, PresentationFactsUnavailable } from '@worker/handlers/frozen-plan-facts.js';
import { chunkInputId } from '@worker/handlers/video-presentation-recipes.js';

/** A call to ingest that failed after the transport's three sends, or was refused: the job ends for good. */
class IngestCallFailed extends Error {
  /**
   * The failed call.
   * @param cause - What the call threw.
   */
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'IngestCallFailed';
  }
}

/**
 * Run one call to ingest, marking how it failed.
 * @param call - The call.
 * @returns Its answer.
 * @throws {StillRunning} When the call is a sub-job still running.
 * @throws {IngestCallFailed} When the call failed.
 */
async function atIngest<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof StillRunning) throw error;
    throw new IngestCallFailed(error);
  }
}

/** What settling a unit found: a report the DO accepted, one it refused, an attempt still running. */
interface Settled { progressed: boolean; refused: boolean; inFlight: boolean }

/** Everything one pickup acts with. */
interface Pickup {
  identity: { storageKey: string; sourceFingerprint: string; jobId: string };
  capability: { storageKey: string; sourceFingerprint: string; jobId: string; deadlineAt: number; token: string };
  answer: VideoPresentationPrepareAnswer;
  frozen: NonNullable<VideoPresentationPrepareAnswer['frozen']>;
}
type Unit = VideoPresentationPrepareAnswer['units'][string];
/** A stage of a presentation route. */
type Stage = NonNullable<VideoPresentationPrepareAnswer['plan']>['stages'][number];
/** The unit key suffix of each single unit. */
const SINGLE: Record<string, VideoPresentationChunkUnit> = {
  count: { kind: 'presentation-count' }, stitch: { kind: 'presentation-stitch' }, 'edit-stitch': { kind: 'presentation-edit-stitch' },
};

/**
 * The unit a DO unit key names.
 * @param jobId - The presentation job.
 * @param key - The unit key.
 * @returns The unit, or null for a key of another shape.
 * @throws {never} Never.
 */
function unitOf(jobId: string, key: string): VideoPresentationChunkUnit | null {
  const suffix = key.startsWith(`video-presentation:${jobId}:`) ? key.slice(`video-presentation:${jobId}:`.length) : null;
  if (suffix === null) return null;
  const single = SINGLE[suffix];
  if (single !== undefined) return single;
  const chunk = suffix.match(/^(chunk|edit):(\d+)$/);
  if (chunk === null) return null;
  return { kind: chunk[1] === 'edit' ? 'presentation-edit' : 'presentation-chunk', chunk: Number(chunk[2]) };
}

/**
 * The DO unit key of a unit (§5.4 job id without the attempt).
 * @param jobId - The presentation job.
 * @param unit - The unit.
 * @returns The key.
 * @throws {never} Never.
 */
function unitKey(jobId: string, unit: VideoPresentationChunkUnit): string {
  switch (unit.kind) {
    case 'presentation-count': return `video-presentation:${jobId}:count`;
    case 'presentation-chunk': return `video-presentation:${jobId}:chunk:${unit.chunk}`;
    case 'presentation-stitch': return `video-presentation:${jobId}:stitch`;
    case 'presentation-edit': return `video-presentation:${jobId}:edit:${unit.chunk}`;
    case 'presentation-edit-stitch': return `video-presentation:${jobId}:edit-stitch`;
  }
}

/**
 * The units a stage runs (§7.1.1, the DO's stage units): the count, the edit chunks, the edit stitch, the playback chunks
 * or the stitch; none for plan and publish.
 * @param stage - The stage.
 * @param work - The answer's work.
 * @returns The units.
 * @throws {never} Never.
 */
function stageUnits(stage: Stage, work: VideoPresentationPrepareAnswer['work']): VideoPresentationChunkUnit[] {
  switch (stage) {
    case 'count': return [{ kind: 'presentation-count' }];
    case 'edit': return work.kind === 'edit' ? work.editChunks.map((_window, chunk) => ({ kind: 'presentation-edit' as const, chunk })) : [];
    case 'edit_stitch': return [{ kind: 'presentation-edit-stitch' }];
    case 'encode': return work.kind === 'none' ? [] : work.chunks.map((_window, chunk) => ({ kind: 'presentation-chunk' as const, chunk }));
    case 'stitch': return [{ kind: 'presentation-stitch' }];
    default: return [];
  }
}

/**
 * The §5.4 job id of one attempt.
 * @param jobId - The presentation job.
 * @param unit - The unit.
 * @param attempt - The attempt number.
 * @returns The container job id.
 * @throws {RangeError} When the identity is malformed.
 */
function attemptJobId(jobId: string, unit: VideoPresentationChunkUnit, attempt: number): string {
  return videoContainerJobId({ ...unit, jobId, attempt });
}

/**
 * The kind of chunk a stitch unit joins: the playback chunks for the stitch, the edit chunks for the edit stitch.
 * @param unit - The unit.
 * @returns The chunk kind, or null for a unit that joins none.
 * @throws {never} Never.
 */
function joined(unit: VideoPresentationChunkUnit): VideoPresentationChunkUnit['kind'] | null {
  return unit.kind === 'presentation-stitch' ? 'presentation-chunk' : unit.kind === 'presentation-edit-stitch' ? 'presentation-edit' : null;
}

/**
 * The complete standard-4 request of one attempt: the frozen class and D, the attempt's own output key, and its recipe
 * on the candidate's grid (§7.17): its source inputs, and for a stitch each done chunk bound under its chunk id. A grid
 * count names its recipe as the request's count and declares no output.
 * @param pickup - The pickup.
 * @param unit - The unit.
 * @param jobId - The attempt's job id.
 * @returns The request, or null while a stitch's chunks are not all done.
 * @throws {PresentationFactsUnavailable} When the answer does not carry the plan's facts for the recipe.
 */
function requestFor(pickup: Pickup, unit: VideoPresentationChunkUnit, jobId: string): MiniToolPlanJobRequest | null {
  const { answer, identity, capability, frozen } = pickup;
  const chunkKind = joined(unit);
  const chunks = chunkKind === null ? [] : stageUnits(chunkKind === 'presentation-edit' ? 'edit' : 'encode', answer.work).map((chunk) => doneOutput(pickup, chunk));
  if (chunkKind !== null && (chunks.length === 0 || chunks.some((key) => key === null))) return null;
  const { recipe, inputs, contentType } = presentationRecipeOf(answer, unit, identity.storageKey);
  const request = {
    schemaVersion: 2 as const, jobId, containerClass: frozen.pricing.standard4.containerClass, deadlineAt: capability.deadlineAt, limits: getMiniToolsConfig().plan_limits,
    ...planCompletion(VIDEO_PRESENTATION_QUEUE, identity.jobId),
    inputs: [...inputs, ...chunks.map((key, chunk) => ({ inputId: chunkInputId(chunk), storageKey: key! }))],
  };
  // A grid count declares no output and writes no object; its job report carries the count (§7.17 grid_count).
  if (recipe.kind === 'grid_count') return { ...request, outputs: [], count: recipe };
  if (contentType === null) throw new PresentationFactsUnavailable(`${unit.kind}:content_type`);
  return { ...request, outputs: [{ outputIndex: 0, storageKey: videoPresentationWorkKeyFor(identity.storageKey, jobId), contentType, recipe }] };
}

/**
 * The output key of a unit's done attempt.
 * @param pickup - The pickup.
 * @param unit - The unit.
 * @returns The key, or null while the unit is not done.
 * @throws {never} Never.
 */
function doneOutput(pickup: Pickup, unit: VideoPresentationChunkUnit): string | null {
  const done = pickup.answer.units[unitKey(pickup.identity.jobId, unit)]?.attempts.find((attempt) => attempt.state === 'done');
  return done === undefined ? null : videoPresentationWorkKeyFor(pickup.identity.storageKey, done.jobId);
}

/**
 * Record one measured container usage as a platform expense (multiplier 0) under its operation key.
 * @param frozen - The job's frozen attribution.
 * @param operationKey - The full job id, or `video-presentation:<jobId>` for the basic execution.
 * @param usage - The measured usage.
 * @param usage.wallMs - Wall time in milliseconds.
 * @param usage.cpuUsec - CPU time in microseconds.
 * @param pricing - The frozen price of the class it ran on.
 * @returns Nothing once settled.
 * @throws {Error} When persistence fails.
 */
async function recordUsage(frozen: Pickup['frozen'], operationKey: string, usage: { wallMs: number; cpuUsec: number | null }, pricing: VideoPresentationPricing): Promise<void> {
  const recorder = createUsageRecorder({ operationKey, feature: 'mini_tool', actorUserId: frozen.actorUserId, projectId: frozen.projectId,
    multiplier: 0, onMissingCost: () => { throw new Error('Presentation expense requires actual measured usage'); } });
  recorder.recordServiceCall({ source: 'container', service: 'video-presentation', provider: env.CLOUD_PROVIDER, requests: 1,
    costUsd: containerCostUsd(usage, pricing.size, pricing.prices), costSource: 'computed' });
  await recorder.settle();
}

/**
 * Send one unit report.
 * @param pickup - The pickup.
 * @param unit - The unit.
 * @param report - The report.
 * @returns Whether the DO accepted it.
 * @throws {IngestCallFailed} When the call failed.
 */
function reportUnit(pickup: Pickup, unit: VideoPresentationChunkUnit, report: VideoPresentationChunkReport): Promise<boolean> {
  return atIngest(() => stepVideoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { action: 'report_chunk', ...pickup.capability, unit, report }));
}

/**
 * Advance the candidate to a stage.
 * @param pickup - The pickup.
 * @param stage - The stage.
 * @returns Whether the DO accepted it.
 * @throws {IngestCallFailed} When the call failed.
 */
function advanceStage(pickup: Pickup, stage: Stage): Promise<boolean> {
  return atIngest(() => stepVideoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { action: 'advance_stage', ...pickup.capability, stage }));
}

/**
 * What a unit's Done report carries (§7.1.1): a stitch the carrier it wrote (alpha-packed with the geometry the container
 * reported, else native; the DO writes the manifest, §91 D3-3), an edit stitch the edit file, the count its measurement,
 * and a chunk nothing.
 * @param unit - The unit.
 * @param request - The attempt's request, whose edit stitch recipe names the edit tier.
 * @param report - The done job report.
 * @returns The receipts or the count.
 * @throws {PresentationFactsUnavailable} When the count's measurement is not in the report.
 */
function doneFacts(unit: VideoPresentationChunkUnit, request: MiniToolPlanJobRequest, report: Extract<MiniToolPlanJobReport, { state: 'done' }>): Pick<Extract<VideoPresentationChunkReport, { kind: 'Done' }>, 'receipts' | 'count'> {
  if (unit.kind === 'presentation-count') return { count: gridCountOf(report) };
  const output = report.outputs[0];
  if (output === undefined || (unit.kind !== 'presentation-stitch' && unit.kind !== 'presentation-edit-stitch')) return {};
  const measured = { storageKey: output.storageKey, sha256: output.sha256, sizeBytes: output.sizeBytes, contentType: output.contentType };
  if (unit.kind === 'presentation-edit-stitch') {
    const recipe = request.outputs[0]!.recipe;
    if (recipe.kind !== 'stitch' || !('edit' in recipe)) throw new Error('An edit stitch request carries its edit stitch recipe');
    return { receipts: [{ role: 'edit', ...measured, tier: recipe.edit.profile }] };
  }
  return { receipts: [{ role: 'carrier', ...measured, ...(output.packing === undefined ? { packing: 'native' as const } : { packing: 'alpha-packed' as const, geometry: output.packing }) }] };
}

/**
 * Settle one unit: report the latest attempt's result and record every measured attempt usage not yet recorded.
 * @param pickup - The pickup.
 * @param unit - The unit.
 * @param state - The DO's unit state.
 * @returns Whether the DO accepted or refused a report, and whether an attempt is still running.
 * @throws {IngestCallFailed} When a call to ingest failed.
 * @throws {Error} When usage persistence fails.
 */
async function settleUnit(pickup: Pickup, unit: VideoPresentationChunkUnit, state: Unit): Promise<Settled> {
  const settled: Settled = { progressed: false, refused: false, inFlight: false };
  /**
   * Note what the DO answered a report.
   * @param accepted - Whether it took it.
   * @throws {never} Never.
   */
  const answered = (accepted: boolean): void => { if (accepted) settled.progressed = true; else settled.refused = true; };
  for (const attempt of state.attempts) {
    const latestPending = attempt.state === 'pending' && attempt.attempt === state.attempt && state.state === 'open';
    if (!latestPending && attempt.usageRecorded) continue;
    const request = requestFor(pickup, unit, attempt.jobId);
    if (request === null) { settled.inFlight = true; continue; }
    let report: MiniToolPlanJobReport | null;
    if (latestPending) {
      try { report = await atIngest(() => advanceMiniToolPlanJob(request)); } catch (error) {
        if (!(error instanceof StillRunning)) throw error;
        settled.inFlight = true;
        continue;
      }
      answered(report.state === 'done'
        ? await reportUnit(pickup, unit, { kind: 'Done', attempt: attempt.attempt, usage: report.usage.wallMs, ...doneFacts(unit, request, report) })
        : await reportUnit(pickup, unit, { kind: 'Fail', attempt: attempt.attempt, code: report.reason, usage: report.usage?.wallMs ?? null }));
    } else {
      report = await atIngest(() => readMiniToolPlanJob(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, request, untilDeadline(planReadUntil(pickup.capability.deadlineAt))));
    }
    const usage = report !== null && (report.state === 'done' || report.state === 'failed') ? report.usage : undefined;
    // An unfinished attempt holds the job (§7.1.1 `Rec`). An ended one with no usage had a container that never
    // started or vanished unmeasured; there is nothing to record and nothing to wait for.
    if (usage === undefined) { settled.inFlight = true; continue; }
    if (usage === null) continue;
    await recordUsage(pickup.frozen, attempt.jobId, usage, pickup.frozen.pricing.standard4);
    answered(await reportUnit(pickup, unit, { kind: 'Rec', attempt: attempt.attempt }));
  }
  return settled;
}

/**
 * Settle an ended candidate's attempts read-only (§7.1.1 Exp, §7.6): each attempt not yet recorded is read from its job
 * report alone, never submitted; one that ended with measured usage is recorded once and sent with the job id, as past D
 * there is no capability. A job the class does not hold never ran and has nothing to record.
 * @param identity - The presentation job.
 * @param frozen - Its frozen attribution and prices.
 * @param units - The DO's units.
 * @returns Whether an attempt is still running and the job must come back for it.
 * @throws {IngestCallFailed} When a call to ingest failed.
 * @throws {Error} When usage persistence fails.
 */
async function settleEnded(identity: Pickup['identity'], frozen: Pickup['frozen'], units: VideoPresentationPrepareAnswer['units']): Promise<boolean> {
  let again = false;
  for (const [key, state] of Object.entries(units)) {
    const unit = unitOf(identity.jobId, key);
    if (unit === null) continue;
    for (const attempt of state.attempts) {
      if (attempt.usageRecorded) continue;
      const report = await atIngest(() => readMiniToolPlanJobById(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, frozen.pricing.standard4.containerClass, attempt.jobId));
      if (report === null) continue;
      if (report.state === 'starting' || report.state === 'running') { again = true; continue; }
      const usage = report.usage;
      if (usage === null) continue;
      await recordUsage(frozen, attempt.jobId, usage, frozen.pricing.standard4);
      await atIngest(() => stepVideoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
        action: 'record_chunk_usage', ...identity, unit, attempt: attempt.attempt, usage: usage.wallMs,
      }));
    }
  }
  return again;
}

/**
 * Open a unit's first attempt (Sub) and submit it.
 * @param pickup - The pickup.
 * @param unit - The unit.
 * @returns Whether the DO opened it.
 * @throws {IngestCallFailed} When a call to ingest failed.
 */
async function dispatch(pickup: Pickup, unit: VideoPresentationChunkUnit): Promise<boolean> {
  if (!await reportUnit(pickup, unit, { kind: 'Sub' })) return false;
  const request = requestFor(pickup, unit, attemptJobId(pickup.identity.jobId, unit, 1));
  if (request === null) return true;
  try { await atIngest(() => advanceMiniToolPlanJob(request)); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
  return true;
}

/** What the next step left: sub-jobs to wait for, nothing more for the worker, or a step the DO refused. */
type Step = 'wait' | 'end' | 'refused';

/**
 * Take the next allowed step of the route (§7.1.1): from plan, advance to the route's first working stage and dispatch its
 * units; in a working stage, dispatch any unit not yet opened, and once every unit is done advance to the next stage and
 * dispatch its units, or to publish.
 * @param pickup - The pickup.
 * @returns What the step left.
 * @throws {IngestCallFailed} When a call to ingest failed.
 */
async function nextStep(pickup: Pickup): Promise<Step> {
  const { answer, identity } = pickup;
  const plan = answer.plan;
  const stage = answer.preparation?.stage ?? null;
  if (plan === null || stage === null || answer.work.kind === 'none') return 'end';
  /**
   * Dispatch units, each opened by the DO.
   * @param units - The units.
   * @returns Whether the DO opened every one.
   * @throws {IngestCallFailed} When a call to ingest failed.
   */
  const dispatchAll = async (units: VideoPresentationChunkUnit[]): Promise<Step> => {
    let opened = true;
    for (const unit of units) if (!await dispatch(pickup, unit)) opened = false;
    return opened ? 'wait' : 'refused';
  };
  /**
   * Advance to the stage after the current one and dispatch its units.
   * @returns What the step left.
   * @throws {IngestCallFailed} When a call to ingest failed.
   */
  const advance = async (): Promise<Step> => {
    const next = plan.stages[plan.stages.indexOf(stage) + 1];
    if (next === undefined) return 'end';
    if (!await advanceStage(pickup, next)) {
      if (next !== 'publish') return 'refused';
      logger.warn({ ctx: { ...identity, stage } }, 'video_presentation_publish_refused');
      return 'end';
    }
    // Publish accepted: the DO publishes the bundle and the job is over.
    if (next === 'publish') return 'end';
    return dispatchAll(stageUnits(next, answer.work));
  };
  if (stage === 'plan') return advance();
  const units = stageUnits(stage, answer.work);
  if (units.length === 0) return 'end';
  const missing = units.filter((unit) => answer.units[unitKey(identity.jobId, unit)] === undefined);
  if (missing.length > 0) return dispatchAll(missing);
  // Every unit exists and none has a sub-job in flight (the pickup slept for those): a unit still open here holds a
  // report ingest refused, and only a stage whose units are all done moves on.
  if (units.some((unit) => answer.units[unitKey(identity.jobId, unit)]!.state === 'open')) return 'refused';
  if (units.some((unit) => answer.units[unitKey(identity.jobId, unit)]!.state !== 'done')) return 'end';
  return advance();
}

/**
 * The job's source row while it is still the live video the job was queued for.
 * @param data - The queued job identity.
 * @returns The row, or null when it is gone, deleted or its bytes changed.
 * @throws {Error} When the database read fails.
 */
async function liveSource(data: VideoPresentationJob): Promise<StudioAssetEntity | null> {
  const row = await assetRepo.findById(data.assetId);
  return row === null || row.deletedAt !== null || row.kind !== 'video' || row.contentHash !== data.sourceFingerprint ? null : row;
}

/**
 * Tell every live Project referencing the video's stored bytes that what users see of its presentation changed, so
 * the surfaces showing it read it again (frames-split §7.20). The change is already committed at ingest, so a message that
 * cannot be sent is logged and the job goes on: a retry would settle it a second time.
 * @param row - The live source row.
 * @param data - The job identity, for the log.
 * @returns Whether every Project was told.
 * @throws {never} Every failure is logged.
 */
async function announceChanged(row: StudioAssetEntity, data: VideoPresentationJob): Promise<boolean> {
  let projectIds: string[];
  let url: string;
  try {
    projectIds = await assetRepo.listProjectsReferencingStorageKey(row.storageKey);
    url = (await getStorageAdapter()).publicUrl(row.storageKey);
  } catch (err) {
    logger.error({ err, ctx: data }, 'video_presentation_changed_recipients_failed');
    return false;
  }
  let told = true;
  for (const projectId of projectIds) {
    try {
      await publishVideoPresentationChanged(projectId, row.id, url);
    } catch (err) {
      logger.error({ err, ctx: { ...data, projectId } }, 'video_presentation_changed_publish_failed');
      told = false;
    }
  }
  return told;
}

/**
 * The Redis key holding what users of a stored video's presentation were last told it shows.
 * @param storageKey - The video's storage key.
 * @returns The key, with this deployment's prefix.
 * @throws {never} Never.
 */
function announcedKey(storageKey: string): string {
  return `${env.REDIS_KEY_PREFIX}:video-presentation:announced:${storageKey}`;
}

/**
 * Tell the Projects showing the video when what users see differs from what they were last told (frames-split §7.20).
 * The selected version, the current job and its failure are written by this worker, by ingest itself (the expiry on read,
 * while the job is still current) and by the server (a Retry or a read that admits a new job); each is seen by a later pickup
 * of a current job, so comparing what the answer shows catches all three.
 * The view is recorded only once every Project was told, so a failed message is sent again by the next pickup.
 * @param row - The live source row.
 * @param data - The job identity, for the log.
 * @param answer - This pickup's prepare answer.
 * @returns Nothing.
 * @throws {never} Every failure is logged.
 */
async function announceIfChanged(row: StudioAssetEntity, data: VideoPresentationJob, answer: VideoPresentationPrepareAnswer): Promise<void> {
  const view = JSON.stringify([answer.presentation?.versionId ?? null, answer.preparation?.jobId ?? null, answer.preparation?.failure ?? null]);
  const key = announcedKey(row.storageKey);
  try {
    if (await getRedis().get(key) === view) return;
  } catch (err) {
    logger.error({ err, ctx: data }, 'video_presentation_changed_state_failed');
  }
  if (!await announceChanged(row, data)) return;
  try {
    await getRedis().set(key, view, 'PX', getNodeTaskConfig().default_budget_ms);
  } catch (err) {
    logger.error({ err, ctx: data }, 'video_presentation_changed_state_failed');
  }
}

/**
 * One pickup of a staged presentation job: it goes on while the DO accepts its reports and steps, and sleeps to the final
 * check while sub-jobs run. A pickup that goes back to wait tells the Projects showing the video when what users see
 * changed since they were last told; a pickup that ends the job leaves the telling to its caller.
 * @param data - The queued job identity; the deadline comes from the DO.
 * @returns The live source row once the job is over, or null when its source is gone.
 * @throws {StillRunning} While work is in flight or usage is unmeasured.
 * @throws {IngestCallFailed} When a call to ingest failed.
 * @throws {Error} When usage persistence fails.
 */
export async function advanceVideoPresentation(data: VideoPresentationJob): Promise<StudioAssetEntity | null> {
  const row = await liveSource(data);
  if (row === null) return null;
  const identity = { storageKey: row.storageKey, sourceFingerprint: row.contentHash, jobId: data.jobId };
  // A step the DO refused is read again once; refused again, the job is stuck.
  let reread = false;
  // What the last round read and settled: an answer that has not changed since is not settled again.
  let previous: { view: string; settled: Settled } | null = null;
  for (;;) {
    const answer = await atIngest(() => prepareVideoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { action: 'prepare', ...identity }));
    // Candidate and selected pins follow what the DO answered, before anything this pickup sends (§7.15 single writer).
    await syncPresentationPins(data.jobId, answer);
    if (answer.frozen === null) return row;
    const frozen = answer.frozen;
    const deadlineAt = answer.capability?.deadlineAt ?? answer.deadlineAt;
    /**
     * The wait to the final check before the job's reporting window ends; a sub-job's completion message promotes it.
     * @param at - The job's deadline.
     * @returns It.
     * @throws {never} Never.
     */
    const resume = async (at: number): Promise<StillRunning> => {
      await announceIfChanged(row, data, answer);
      return new StillRunning(resumeAtFor(planReportingEnd(at), Date.now()));
    };
    /**
     * Settle an ended candidate's attempts, and wait for one still running until its reporting window ends.
     * @returns The row once nothing is left to wait for.
     * @throws {StillRunning} While an attempt runs inside its window.
     */
    const settleEndedJob = async (): Promise<StudioAssetEntity> => {
      if (!await settleEnded(identity, frozen, answer.units)) return row;
      if (deadlineAt === undefined || Date.now() >= planReportingEnd(deadlineAt)) {
        logger.error({ ctx: { ...data, deadlineAt } }, 'video_presentation_attempt_unsettled');
        return row;
      }
      throw await resume(deadlineAt);
    };
    if (answer.capability === null) return settleEndedJob();
    const capability = { ...identity, deadlineAt: answer.capability.deadlineAt, token: answer.capability.token };
    const pickup: Pickup = { identity, capability, answer, frozen };
    const fact = answer.usageFact;
    if (fact !== undefined && fact.jobId === data.jobId) {
      await recordUsage(frozen, `video-presentation:${data.jobId}`, fact.usage, fact.pricing);
      await atIngest(() => videoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { action: 'ack_usage', ...identity, deadlineAt: capability.deadlineAt }));
    }
    const current = answer.preparation?.jobId === data.jobId;
    let ended = !current || answer.preparation?.failure !== null;
    if (!ended && Date.now() >= capability.deadlineAt) {
      await atIngest(() => videoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { action: 'fail', ...identity, deadlineAt: capability.deadlineAt, code: 'expired' }));
      ended = true;
    }
    if (ended) return settleEndedJob();
    const view = JSON.stringify([answer.preparation, answer.units]);
    let settled: Settled = { progressed: false, refused: false, inFlight: false };
    if (previous !== null && previous.view === view) {
      // The DO took the last round's reports without changing what it holds: they settled nothing new.
      settled = { ...previous.settled, progressed: false, refused: false };
    } else {
      for (const [key, state] of Object.entries(answer.units)) {
        const unit = unitOf(data.jobId, key);
        if (unit === null) continue;
        const one = await settleUnit(pickup, unit, state);
        settled.progressed ||= one.progressed; settled.refused ||= one.refused; settled.inFlight ||= one.inFlight;
      }
    }
    previous = { view, settled };
    // A report the DO took changed what it holds: read it again and go on in this pickup.
    if (settled.progressed) continue;
    if (settled.refused && !reread) { reread = true; continue; }
    if (settled.inFlight) throw await resume(capability.deadlineAt);
    const step = await nextStep(pickup);
    if (step === 'end') return row;
    if (step === 'wait') throw await resume(capability.deadlineAt);
    if (!reread) { reread = true; continue; }
    logger.error({ ctx: { ...data, stage: answer.preparation?.stage ?? null } }, 'video_presentation_stalled');
    throw await resume(capability.deadlineAt);
  }
}

/**
 * Run one pickup without opening a billed user task; StillRunning moves the job back to the delayed queue; a pickup
 * that ends the job tells the Projects showing the video.
 * @param job - The queued presentation job.
 * @param token - The worker lock token.
 * @returns Nothing once the job is over.
 * @throws {DelayedError} When the job was moved back to wait.
 * @throws {UnrecoverableError} When a call to ingest failed: the preparation ends for good.
 * @throws {Error} When infrastructure or usage persistence needs a queue retry.
 */
export async function runVideoPresentation(job: Job<VideoPresentationJob>, token?: string): Promise<void> {
  let row: StudioAssetEntity | null;
  try {
    row = await advanceVideoPresentation(job.data);
  } catch (err) {
    if (err instanceof StillRunning && token !== undefined) {
      await job.moveToDelayed(err.resumeAt, token);
      throw new DelayedError();
    }
    logger.error({ err, ctx: job.data }, 'video_presentation_attempt_failed');
    if (!(err instanceof IngestCallFailed)) throw err;
    // The settle pickup is the last one; the preparation itself ends for good, and its failed event abandons it.
    if (job.id === `${job.data.jobId}-settle`) return;
    throw new UnrecoverableError(err.message);
  }
  if (row !== null) await announceChanged(row, job.data);
}

/**
 * Settle a presentation job BullMQ gave up on (§7.1 failure sources): only the worker's job advances its candidate, so the
 * DO fails it `presentation_failed`, and one more pickup under the settle id releases its candidate pin, records measured
 * usage and settles attempts in flight; a failure with a retry still to come is not one. Driven by the queue's
 * `QueueEvents` failed event, which every live instance receives, so a crashed worker's job is settled too.
 * @param queue - The `video-presentation` queue, to read the job back and add the settle pickup.
 * @param jobId - The failed BullMQ job id: the presentation job id, or its settle id.
 * @returns Nothing.
 * @throws {Error} When Redis, the database or ingest fails.
 */
export async function settleExhaustedVideoPresentation(queue: Pick<Queue, 'getJob' | 'add'>, jobId: string): Promise<void> {
  const job = await queue.getJob(jobId);
  if (job === undefined || job.finishedOn === undefined) return;
  const data = job.data as VideoPresentationJob;
  const row = await liveSource(data);
  if (row === null) return;
  try {
    await videoPresentationAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { action: 'abandon', storageKey: row.storageKey, sourceFingerprint: row.contentHash, jobId: data.jobId });
  } catch (err) {
    // The transport already sent it three times; the DO ends the job at its deadline.
    logger.error({ err, ctx: data }, 'video_presentation_abandon_failed');
  }
  await announceChanged(row, data);
  // One settle id per presentation job: a settle pickup that gives up adds the same id, which BullMQ keeps only once.
  await queue.add('prepare', data, { ...defaultJobOpts(), jobId: `${data.jobId}-settle` });
}
