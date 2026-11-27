// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048 execution design §12.4 中间对象 key row: each of an analysis's three terminal writes (`recordLockedAnalysis`
 * and `failLockedAnalysis` through `finishMiniToolAnalysis`, and the analysis branch of `endMiniToolOutsideRun`, reached
 * here through `runningSlotService.failTask` as the sweep's pending branch reaches it) does in its own transaction what
 * `endRun` does for a run:
 *
 * - the object of a SAM3 step that has `returned` but has no `done` result (`stepObjectKey(stepKey, stepId)`, a key that
 *   ends with `:<stepId>`) is registered as a `derived` reclaim row;
 * - the work object of a container step (`prepare:fwd`, `prepare:rev` and their chunks) that has a job request and no
 *   result, whose key `workObjectKeyOf` recognises, is registered too, by the same condition as `runningChunkKeys`;
 * - every container output grant the analysis issued that nothing consumed is voided as `cancelled`.
 *
 * scene_cuts opens grants too (`run-container-analysis.ts:61`), so the fixture is a scene_cuts analysis; the rule holds
 * for every analysis kind; tracked_mask is covered as well. The records the sweep and admission write for a tracked_mask
 * with only a code (§12.3) read back as `internal` and `analysis_start_failed`, and the worker's `message` is kept.
 *
 * Real PostgreSQL; no queue, upstream or container runs.
 */
import crypto from "node:crypto";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createPgClient, getMiniToolsConfig, getNodeTaskConfig, getStorageAdapter, initCore, loadLocales } from "@breatic/core";
import { miniToolPlanJobRequestSchema, videoPresentationWorkKeyFor } from "@breatic/shared";
import { fingerprintMiniToolAnalysisInput, miniToolAnalysisRecordSchema, miniToolAnalysisResultSchema, projectMiniToolAnalysisInput, type MiniToolAnalysisResult } from "@breatic/shared/mini-tools";
import {
  endMiniToolModelStep, markStepSending, miniToolAnalysisService, openContainerOutputs, openMiniToolPlanJob, recordMiniToolStepResult, runningSlotService,
} from "@domain/index.js";
import { seedStudioFixture } from "../../../../server/src/__tests__/integration/studio-credit-fixtures.js";
import { presentedSource } from "../../../../server/src/__tests__/integration/presentation-fixtures.js";

const DEADLINE = 4070908800000;
let pg: ReturnType<typeof createPgClient>;
let publicUrl: (key: string) => string;

interface Fixture { taskId: string; userId: string; projectId: string; sourceKey: string; result: MiniToolAnalysisResult | null }
/** The kinds whose terminal writes are covered: scene_cuts opens grants, tracked_mask runs SAM3 and the prepare jobs. */
type Kind = "scene_cuts" | "tracked_mask";

beforeAll(async () => {
  initCore({ ...process.env, PAYMENT_ENABLED: "false", CREDIT_MULTIPLIER: "1", UPLOAD_BASE_URL: "https://assets.example.test" }); loadLocales();
  pg = createPgClient(inject("DATABASE_URL"), { name: "analysis-terminal-reclaim", max: 4 });
  const storage = await getStorageAdapter();
  publicUrl = storage.publicUrl.bind(storage);
});
afterAll(async () => { await pg.end(); initCore(process.env); });

/**
 * A frozen analysis with its live analysis pin, as admission writes them.
 * @param status - The task status.
 * @param kind - The analysis kind; a tracked_mask freezes the anchor, range, region and prompt of execution design §10.2.
 * @returns The fixture.
 * @throws {Error} On a fixture SQL failure.
 */
async function seed(status: "pending" | "running" = "running", kind: Kind = "scene_cuts"): Promise<Fixture> {
  const { userId, studioId, projectId } = await seedStudioFixture(pg, "analysis-reclaim");
  await pg`INSERT INTO project_members (project_id,user_id,role) VALUES (${projectId},${userId},'owner')`;
  const taskId = crypto.randomUUID(); const spaceId = crypto.randomUUID(); const hostNodeId = crypto.randomUUID();
  const assetId = crypto.randomUUID(); const hash = crypto.randomBytes(32).toString("hex");
  const sourceKey = `video/analysis-reclaim/${assetId}.mp4`; const sourceURL = publicUrl(sourceKey);
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
    VALUES (${assetId},${studioId},${hash},${sourceKey},${sourceURL},4096,'video/mp4','video','upload',${userId},960,540,5.055)`;
  const binding = { assetId, contentHash: hash, canonicalURL: sourceURL, kind: "video", mediaInfo: { width: 960, height: 540, duration: 5.055, mimeType: "video/mp4" } };
  const range = { start: 0, end: 20 };
  const params = kind === "scene_cuts" ? { range }
    : { range, anchor: { frameIndex: 0 }, region: { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }, points: [] }, trackingPrompt: "the red kite" };
  const analysisInput = projectMiniToolAnalysisInput({ kind, source: { canonicalURL: sourceURL }, profile: getMiniToolsConfig().analyses[kind].profile, params } as Parameters<typeof projectMiniToolAnalysisInput>[0]);
  const draftId = crypto.randomUUID(); const revision = crypto.randomUUID(); const acceptedAt = "2026-11-27T01:02:03.123456Z";
  const identity = { schemaVersion: 1, draftId, revision, analysisRunId: taskId, acceptedAt, kind, binding, analysisInput, inputFingerprint: await fingerprintMiniToolAnalysisInput(analysisInput) };
  const result = kind === "scene_cuts" ? miniToolAnalysisResultSchema.parse({ ...identity, fps: { numerator: 200, denominator: 1 }, frameCount: 20, cuts: [{ frameIndex: 5, detectionScore: 80 }] }) : null;
  const initial = miniToolAnalysisRecordSchema.parse({ ...identity, status, result: null, error: null, usage: [], artifactUnavailable: false });
  const presented = await presentedSource(hash, sourceKey, publicUrl);
  const frozen = { schemaVersion: 1, analysisRunId: taskId, projectId, spaceId, hostNodeId, draftId, revision, kind,
    source: { nodeId: hostNodeId, canonicalURL: sourceURL, mediaInfo: binding.mediaInfo }, binding, analysisInput, inputFingerprint: identity.inputFingerprint,
    presentationRef: presented.presentationRef, presentations: { source: presented.bundle }, versionIds: { source: presented.versionId }, chargeTo: "user" };
  const taskParams = { analysis: frozen, requestFingerprint: "e".repeat(64), sourceKey, credits: 5 };
  await pg`INSERT INTO tasks (id,user_id,project_id,space_id,task_type,mode,source,status,params,result,created_at)
    VALUES (${taskId},${userId},${projectId},${spaceId},'mini_tool_analysis','append','mini_tool',${status},${pg.json(z.json().parse(taskParams))},${pg.json(z.json().parse({ analysis: initial }))},${acceptedAt}::text::timestamptz)`;
  await pg`INSERT INTO node_tasks (id,project_id,space_id,node_id,kind,action,status,started_by_user_id,budget_ms,label,task_id)
    VALUES (${crypto.randomUUID()},${projectId},${spaceId},${hostNodeId},'generation','mini_tool','running',${userId},${getNodeTaskConfig().default_budget_ms},${kind === "scene_cuts" ? "video.split" : "video.erase"},${taskId})`;
  await pg`INSERT INTO presentation_pins (holder_kind,holder_id,tool_input_id) VALUES ('analysis',${taskId},${presented.presentationRef.source.toolInputId})`;
  await pg`INSERT INTO credit_holds (studio_id,actor_user_id,reference_id,amount,status,expires_at) VALUES (${studioId},${userId},${taskId},5,'held','2099-01-01T00:00:00Z')`;
  return { taskId, userId, projectId, sourceKey, result };
}

/**
 * A SAM3 step that has returned its link and has no done result yet (§11.2 output row: between the two transactions).
 * @param f - The analysis.
 * @param position - The step's position.
 * @returns Its step id.
 * @throws {Error} When the send or the end cannot be saved.
 */
async function returnedSam3(f: Fixture, position: number): Promise<string> {
  const stepId = crypto.randomUUID();
  await pg`INSERT INTO task_upstream_steps (id,task_id,position,kind,endpoint,item_index,status,output)
    VALUES (${stepId},${f.taskId},${position},'generate','sam3-video-rle',${position},'pending',${pg.json({})})`;
  await markStepSending(f.taskId, stepId, DEADLINE, "wavespeed");
  await endMiniToolModelStep({ taskId: f.taskId, stepId, end: { kind: "returned", link: `https://provider.example.test/sam3/${stepId}.json` },
    costs: [{ state: "known", usd: 0.03, source: "billing" }], servedBy: "wavespeed" });
  return stepId;
}

/**
 * A container job of the analysis whose request is stored and which has no result: its single output is its work object.
 * @param f - The analysis.
 * @param position - The step's position.
 * @param step - The step name in its job id (`prepare:fwd`, `prepare:rev`, a chunk of either).
 * @returns The step and its work key.
 * @throws {Error} When the job cannot be opened.
 */
async function runningJob(f: Fixture, position: number, step: string): Promise<{ stepId: string; workKey: string }> {
  const stepId = crypto.randomUUID(); const inputId = crypto.randomUUID();
  const jobId = `${f.taskId}:${step}:a1`;
  const workKey = videoPresentationWorkKeyFor(f.sourceKey, jobId);
  await pg`INSERT INTO task_upstream_steps (id,task_id,position,kind,endpoint,item_index,status,output)
    VALUES (${stepId},${f.taskId},${position},'container_job','MiniToolContainerStd4',${position},'pending',${pg.json({})})`;
  const request = miniToolPlanJobRequestSchema.parse({ schemaVersion: 2, jobId, containerClass: "MiniToolContainerStd4", deadlineAt: DEADLINE,
    limits: { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 }, inputs: [{ inputId, storageKey: f.sourceKey }],
    outputs: [{ outputIndex: 0, storageKey: workKey, contentType: "video/mp4", recipe: { kind: "segment", inputId,
      grid: { fps: { numerator: 200, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 1011, realFrameCount: 1011 },
      source: { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 1.25, allKeyframes: false } }, frames: { start: 0, end: 20 },
      target: { width: 960, height: 540, displayRect: null, colorMatrix: "bt601", toneMap: "none", alpha: "none", crf: 18, preset: "medium", format: "mp4-h264" }, audio: false } }] });
  await openMiniToolPlanJob({ taskId: f.taskId, stepId, chunkIndex: position, chargeTo: "user", request });
  return { stepId, workKey };
}

/**
 * Open one container output grant for the analysis, as `run-container-analysis.ts:61` does for a thumbnail or the join.
 * @param f - The analysis.
 * @returns The granted key.
 * @throws {Error} When the grant cannot be issued.
 */
async function openGrant(f: Fixture): Promise<string> {
  const [opened] = await openContainerOutputs({ projectId: f.projectId, actingUserId: f.userId, taskId: f.taskId, deadlineAt: Date.now() + 3_600_000,
    outputs: [{ modality: "text", namePrefix: "RLE" }] });
  return opened!.storageKey;
}

/**
 * The derived reclaim rows of these keys.
 * @param keys - The keys.
 * @returns The keys queued, sorted.
 * @throws {Error} On a fixture SQL failure.
 */
async function queued(keys: readonly string[]): Promise<string[]> {
  return (await pg<{ storage_key: string }[]>`SELECT storage_key FROM storage_reclaim_queue WHERE kind='derived' AND storage_key IN ${pg(keys)} ORDER BY storage_key`).map((row) => row.storage_key);
}

/**
 * The derived reclaim row of a model step's object, whatever its step key: `stepObjectKey(stepKey, stepId)` ends with the step id.
 * @param stepId - The model step.
 * @returns The keys queued for it.
 * @throws {Error} On a fixture SQL failure.
 */
async function queuedStepObjects(stepId: string): Promise<string[]> {
  return (await pg<{ storage_key: string }[]>`SELECT storage_key FROM storage_reclaim_queue WHERE kind='derived' AND storage_key LIKE ${`%:${stepId}`}`).map((row) => row.storage_key);
}

/**
 * A grant's terminal state.
 * @param key - Its storage key.
 * @returns Whether it is voided and why.
 * @throws {Error} On a fixture SQL failure.
 */
async function grant(key: string): Promise<{ voided: boolean; consumed: boolean; failure_reason: string | null }> {
  const [row] = await pg<{ voided: boolean; consumed: boolean; failure_reason: string | null }[]>`
    SELECT voided_at IS NOT NULL AS voided, consumed_at IS NOT NULL AS consumed, failure_reason FROM upload_grants WHERE storage_key=${key}`;
  if (!row) throw new Error("Fixture grant disappeared");
  return row;
}

/** The three terminal writes, each driven through its real entry. */
const TERMINALS = {
  failed: (f: Fixture): Promise<unknown> => miniToolAnalysisService.finishMiniToolAnalysis(f.taskId, { kind: "error", error: { code: "analysis_failed", message: "tool_failed" } }),
  completed: (f: Fixture): Promise<unknown> => miniToolAnalysisService.finishMiniToolAnalysis(f.taskId, { kind: "result", result: f.result! }),
  outside: (f: Fixture): Promise<unknown> => runningSlotService.failTask(f.taskId, "internal"),
} as const;

describe("an analysis's terminal write reclaims its in-flight objects and voids its unconsumed grants (§12.4)", () => {
  it.each(Object.keys(TERMINALS) as (keyof typeof TERMINALS)[])("registers the returned SAM3 object and the running prepare's work object, and voids the grant, when it ends %s", async (terminal) => {
    const f = await seed();
    const sam3 = await returnedSam3(f, 0);
    const forward = await runningJob(f, 1, "prepare:fwd");
    const chunk = await runningJob(f, 2, "prepare:rev:chunk:1");
    const granted = await openGrant(f);
    await TERMINALS[terminal](f);
    expect(await queuedStepObjects(sam3)).toHaveLength(1);
    expect(await queued([forward.workKey, chunk.workKey])).toEqual([forward.workKey, chunk.workKey].sort());
    expect(await grant(granted)).toEqual({ voided: true, consumed: false, failure_reason: "cancelled" });
  });

  it.each(["failed", "outside"] as const)("does the same for a tracked_mask analysis that ends %s with SAM3 and prepare work in flight", async (terminal) => {
    const f = await seed("running", "tracked_mask");
    const sam3 = await returnedSam3(f, 0);
    const reverse = await runningJob(f, 1, "prepare:rev");
    await TERMINALS[terminal](f);
    expect(await queuedStepObjects(sam3)).toHaveLength(1);
    expect(await queued([reverse.workKey])).toEqual([reverse.workKey]);
  });

  it("leaves a container job that already has its result out of the reclaim", async () => {
    const f = await seed();
    const finished = await runningJob(f, 0, "prepare:fwd");
    await recordMiniToolStepResult({ taskId: f.taskId, stepId: finished.stepId,
      identity: { kind: "container", containerClass: "MiniToolContainerStd4", jobId: `${f.taskId}:prepare:fwd:a1`, chunkIndex: 0 },
      outcome: "done", result: { state: "done" } }, { kind: "container_job", parse: () => ({ state: "done" }) });
    const running = await runningJob(f, 1, "prepare:rev");
    await TERMINALS.failed(f);
    expect(await queued([finished.workKey, running.workKey])).toEqual([running.workKey]);
  });

  it("reclaims nothing and voids nothing a second time when the terminal write is repeated", async () => {
    const f = await seed();
    const sam3 = await returnedSam3(f, 0);
    const granted = await openGrant(f);
    await TERMINALS.failed(f);
    expect(await queuedStepObjects(sam3)).toHaveLength(1);
    await TERMINALS.failed(f);
    expect(await queuedStepObjects(sam3)).toHaveLength(1);
    expect(await grant(granted)).toEqual({ voided: true, consumed: false, failure_reason: "cancelled" });
  });
});

describe("the records a sweep or a failed admission leave with only a code (§12.3)", () => {
  it("reads a pending analysis the sweep ended through failTask as internal", async () => {
    const f = await seed("pending", "tracked_mask");
    await runningSlotService.failTask(f.taskId, "internal");
    const task = await pg<{ status: string; error_message: string | null }[]>`SELECT status,error_message FROM tasks WHERE id=${f.taskId}`;
    expect([...task]).toEqual([{ status: "failed", error_message: "internal" }]);
    const record = (await miniToolAnalysisService.get(f.taskId, f.userId));
    expect(record).toMatchObject({ status: "failed", error: { code: "internal" } });
  });

  it("reads an analysis whose queueing failed at admission as analysis_start_failed", async () => {
    const f = await seed("pending", "tracked_mask");
    await miniToolAnalysisService.failMiniToolAnalysisAdmission(f.taskId, { code: "analysis_start_failed" });
    expect(await miniToolAnalysisService.get(f.taskId, f.userId)).toMatchObject({ status: "failed", error: { code: "analysis_start_failed" } });
  });

  it("keeps the message the worker wrote beside the code of a failed analysis", async () => {
    const f = await seed("running", "tracked_mask");
    await TERMINALS.failed(f);
    expect(await miniToolAnalysisService.get(f.taskId, f.userId)).toMatchObject({ status: "failed", error: { code: "analysis_failed", message: "tool_failed" } });
  });
});
