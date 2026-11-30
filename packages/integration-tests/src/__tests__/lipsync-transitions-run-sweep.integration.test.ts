// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Lip-sync and transition runs whose job will not pick them up again (inner#2047 execution design §13.4, §13.5, §10.2;
 * inner#2048 §12.4 运行终态入口; execution design §11.4 运行结束; frames-split §7.19 巡检; restore DD worker rows
 * `abandonUnresolvedModelSteps` and the gap 对口型 walk 的测试 "abandon 覆盖 SAM3 与 gen"):
 *
 * - `recoverPlannedRun` and `planned-run-sweep` end a running lip-sync run before its commit point: every model step still
 *   holding an undecided ticket, each person's SAM3 tracks (2 per person with the anchor inside the range) and each person's
 *   lip-sync generation, is abandoned and written its end before the failed commit, so none is left unresolved;
 * - with the anchor on grid frame 0 the forward tracking clip is the preparation itself: no `prepare:fwd` or `prepare:rev`
 *   job is submitted and each person has one SAM3 track (§10.2);
 * - the sweep ends a running transition run whose job is gone as `internal` (no model step to abandon);
 * - the sweep ends a pending lip-sync or transition run admitted but never queued, past `planned_run_sweep_grace_ms`, through
 *   the running-slot ending: its hold is released.
 *
 * Real PostgreSQL and Redis, the real app for admission and the real worker entries. WaveSpeed is the provider's fake
 * upstream; the ingest `/jobs` boundary and ft_ instances are answered at `fetch` (video-model-tools-fixtures.ts). The people
 * analysis the lip-sync request names is stored as the analysis service stores a completed one, as
 * planned-lipsync-admission.integration.test.ts does.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import { readTaskFailure } from "@breatic/shared";
import { fingerprintMiniToolAnalysisInput, projectMiniToolAnalysisInput } from "@breatic/shared/mini-tools";
import { listUnresolvedMiniToolModelSteps } from "@breatic/domain";
import { runMiniToolExecutionTask } from "@worker/handlers/mini-tool/run-execution-task.js";
import { recoverPlannedRun } from "@worker/handlers/mini-tool/recover-planned-run.js";
import { sweepPlannedRuns } from "@worker/handlers/planned-run-sweep.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { presentedSource } from "@server/__tests__/integration/presentation-fixtures.js";
import type { FakeUpstream } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  acceptedRunning, configureCore, deliverFetches, deployProvider, fetchStub, holdsOf, jobLike, modelSteps, nodeRows, post, queuedJob, resetOutside,
  seedSource, SOURCE, startWaveSpeed, taskStatus, type IngestJobs, type SourceFixture,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({ ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[] }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest }));

/** The default offered lip-sync model and the tracker (§13.3, §13.4), and their WaveSpeed submit paths. */
const SYNC = "sync-lipsync-3";
const SAM3 = "sam3-video-rle";
const SYNC_PATH = "/sync/lipsync-3";
const SAM3_PATH = "/wavespeed-ai/sam3-video-rle";
const MEDIA = { width: SOURCE.width, height: SOURCE.height, duration: SOURCE.duration, mimeType: "video/mp4" };
const ACCEPTED_AT = "2026-11-30T08:00:00.123456Z";
const FACE_BOXES = [{ x: 0.1, y: 0.2, width: 0.2, height: 0.3 }, { x: 0.6, y: 0.2, width: 0.2, height: 0.3 }];

/** What `pg.json` takes. */
type Json = Parameters<ReturnType<typeof core.createPgClient>["json"]>[0];

const realFetch = globalThis.fetch;
let pg: ReturnType<typeof core.createPgClient>;
let app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
let upstream: FakeUpstream;
let jobs: IngestJobs;

beforeAll(async () => {
  configureCore(); core.loadLocales(); core.initLogger("lipsync-transitions-run-sweep");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "lipsync-transitions-run-sweep", max: 6 });
  upstream = await startWaveSpeed();
  app = (await import("@server/app.js")).createApp();
});
beforeEach(async () => {
  configureCore();
  await upstream.close();
  // Every SAM3 and lip-sync call is accepted and then never ends, unless a case answers SAM3 itself.
  upstream = await startWaveSpeed({ [SAM3_PATH]: () => acceptedRunning(), [SYNC_PATH]: () => acceptedRunning() });
  deployProvider(upstream);
  resetOutside(outside);
  jobs = { submitted: [], answer: () => "done" };
  vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await upstream.close(); await pg.end(); core.initCore(process.env); });

/**
 * Pick a run up until a condition on its model steps holds; before each pickup the ft_ messages created so far are delivered.
 * @param taskId - The run.
 * @param until - The condition.
 * @throws {Error} When the condition does not hold within the pickups allowed.
 */
async function pickUpUntil(taskId: string, until: (steps: Awaited<ReturnType<typeof modelSteps>>) => boolean): Promise<void> {
  for (let pickup = 0; pickup < 40; pickup += 1) {
    await deliverFetches();
    try {
      const { name, data } = await queuedJob(taskId);
      await runMiniToolExecutionTask(jobLike(name, data));
    } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    if (until(await modelSteps(pg, taskId))) return;
  }
  throw new Error(`The model steps of ${taskId} never reached the expected state`);
}

/**
 * Remove a task's queued job, as a job lost without a queue event leaves it.
 * @param taskId - Its id, which is its job id.
 */
async function loseJob(taskId: string): Promise<void> {
  const job = await core.createQueue("tasks").getJob(taskId);
  await job?.remove();
}

/**
 * Age a run past the sweep's grace window, as a run admitted and never queued before a crash.
 * @param taskId - The run.
 */
async function pastGrace(taskId: string): Promise<void> {
  const grace = core.getWorkerConfig().planned_run_sweep_grace_ms;
  await pg`UPDATE tasks SET created_at = now() - make_interval(secs => ${(grace + 1000) / 1000}) WHERE id=${taskId}`;
}

/**
 * Register one more file in the fixture's Studio.
 * @param fx - The fixture.
 * @param kind - Video (with its selected version at ingest) or audio.
 * @param durationSeconds - Its registered length.
 * @returns Its id, key and public URL.
 */
async function register(fx: SourceFixture, kind: "video" | "audio", durationSeconds: number): Promise<{ id: string; key: string; url: string; ref?: unknown }> {
  const storage = await core.getStorageAdapter();
  const id = randomUUID(); const hash = randomBytes(32).toString("hex");
  const key = kind === "video" ? `video/lipsync-transitions-sweep/${id}.mp4` : `audio/lipsync-transitions-sweep/${id}.mp3`;
  const url = storage.publicUrl(key);
  if (kind === "video") {
    await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,width,height,duration_seconds)
      VALUES (${id},${fx.studioId},${hash},${key},${url},4096,'video/mp4','video','upload',${fx.userId},${SOURCE.width},${SOURCE.height},${durationSeconds})`;
    const presented = await presentedSource(hash, key, (k) => storage.publicUrl(k));
    outside.snapshots.set(key, presented.snapshot);
    return { id, key, url, ref: presented.presentationRef.source };
  }
  await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,duration_seconds)
    VALUES (${id},${fx.studioId},${hash},${key},${url},2048,'audio/mpeg','audio','upload',${fx.userId},${durationSeconds})`;
  return { id, key, url };
}

/**
 * A lip-sync request over the fixture's source: a completed people analysis of two people at this anchor, stored as the
 * analysis service stores one, and one 4 s dialogue row per person from 0 s.
 * @param fx - The fixture.
 * @param anchorFrame - The people analysis's anchor, a grid frame of the 200 fps source.
 * @returns The request body.
 */
async function lipSyncBody(fx: SourceFixture, anchorFrame: number): Promise<Record<string, unknown> & { run_id: string }> {
  const hostNodeId = randomUUID(); const draftId = randomUUID(); const spaceId = randomUUID();
  const source = { nodeId: hostNodeId, canonicalURL: fx.sourceURL, mediaInfo: MEDIA };
  const binding = { assetId: fx.sourceId, contentHash: fx.sourceHash, canonicalURL: fx.sourceURL, kind: "video", mediaInfo: MEDIA };
  // The completed people analysis (planned-lipsync-admission.integration.test.ts seedPeople).
  const analysisRunId = randomUUID(); const revision = randomUUID();
  const profile = (Reflect.get(core.getMiniToolsConfig().analyses, "people") as { profile: unknown } | undefined)?.profile;
  const analysisInput = projectMiniToolAnalysisInput({ kind: "people" as never, source, params: { anchor: { frameIndex: anchorFrame } }, profile: profile as never });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const people = FACE_BOXES.map((faceBox, index) => ({ personId: `person:${analysisRunId}:${index}`, faceBox, artifactRefs: [] }));
  const identity = { schemaVersion: 1, draftId, revision, kind: "people", analysisRunId, acceptedAt: ACCEPTED_AT, binding, analysisInput, inputFingerprint };
  const record = { ...identity, status: "completed", result: { ...identity, anchor: { frameIndex: anchorFrame }, people }, error: null, usage: [], artifactUnavailable: false };
  const analysis = { schemaVersion: 1, analysisRunId, projectId: fx.projectId, spaceId, hostNodeId, draftId, revision, kind: "people", source, binding, analysisInput,
    inputFingerprint, presentationRef: fx.presented.presentationRef, presentations: { source: fx.presented.bundle }, versionIds: { source: fx.presented.versionId }, chargeTo: "platform" };
  const params = { analysis, requestFingerprint: randomBytes(32).toString("hex"), sourceKey: fx.sourceKey, credits: 0 };
  await pg`INSERT INTO tasks (id,user_id,project_id,space_id,task_type,mode,source,status,params,result,created_at)
    VALUES (${analysisRunId},${fx.userId},${fx.projectId},${spaceId},'mini_tool_analysis','append','mini_tool','completed',
      ${pg.json(params as unknown as Json)},${pg.json({ analysis: record } as unknown as Json)},${ACCEPTED_AT}::text::timestamptz)`;
  const audios = [await register(fx, "audio", 4), await register(fx, "audio", 4)];
  const inputs = audios.map((audio) => ({ inputId: randomUUID(), url: audio.url, mediaInfo: { duration: 4, mimeType: "audio/mpeg" } }));
  return {
    tool: "video.lip-sync", project_id: fx.projectId, space_id: spaceId, run_id: randomUUID(),
    draft: { version: 1, draftId, revision: randomUUID(), source, inputs, params: { anchor: { frameIndex: anchorFrame }, syncMode: "cut_off", modelId: SYNC,
      dialogues: people.map((person, index) => ({ dialogueId: randomUUID(), personId: person.personId, analysisRunId, audioInputId: inputs[index]!.inputId, startTime: 0 })) } },
    analysis_refs: [{ version: 1, draftId, analysisRunId, inputFingerprint, toolId: "video.lip-sync", kind: "people" }],
    presentation_ref: fx.presented.presentationRef, outputs: [{ outputIndex: 0, nodeId: randomUUID(), recipe: { kind: "lip-sync" } }],
  };
}

/**
 * A transition request: the fixture's source frames [0, 800) on its own grid, a 0.5 s fade, then a second registered video's
 * frames [0, 800); `presentation_ref` keyed by each input's id (§13.5 受理 row).
 * @param fx - The fixture.
 * @returns The request body.
 */
async function transitionsBody(fx: SourceFixture): Promise<Record<string, unknown> & { run_id: string }> {
  const picked = await register(fx, "video", SOURCE.duration);
  const host = randomUUID(); const current = randomUUID(); const next = randomUUID();
  return {
    tool: "video.transitions", project_id: fx.projectId, space_id: randomUUID(), run_id: randomUUID(),
    draft: { version: 1, draftId: randomUUID(), revision: randomUUID(), source: { nodeId: host, canonicalURL: fx.sourceURL, mediaInfo: MEDIA },
      inputs: [{ inputId: current, url: fx.sourceURL, mediaInfo: MEDIA, sourceNodeId: host }, { inputId: next, url: picked.url, mediaInfo: MEDIA, sourceNodeId: randomUUID() }],
      params: { clips: [
        { clipId: randomUUID(), inputId: current, in: 0, out: 800, transition: { kind: "fade", duration: 0.5 } },
        { clipId: randomUUID(), inputId: next, in: 0, out: 800, transition: { kind: "cut", duration: 0 } },
      ] } },
    analysis_refs: [], presentation_ref: { [current]: fx.presented.presentationRef.source, [next]: picked.ref },
    outputs: [{ outputIndex: 0, nodeId: randomUUID(), recipe: { kind: "transitions" } }],
  };
}

/**
 * Admit a request through the real app.
 * @param fx - Who.
 * @param body - The request.
 * @returns The run id.
 */
async function admit(fx: SourceFixture, body: Record<string, unknown> & { run_id: string }): Promise<string> {
  const response = await post(app, fx, "/mini-tools", body);
  expect(response.status, await response.clone().text()).toBe(201);
  return body.run_id;
}

/**
 * The run's model steps of one model.
 * @param steps - The steps.
 * @param model - The catalog model, the step's endpoint.
 * @returns Them.
 */
const of = (steps: Awaited<ReturnType<typeof modelSteps>>, model: string): Awaited<ReturnType<typeof modelSteps>> => steps.filter((step) => step.endpoint === model);

describe("ending a lip-sync run closes every undecided ticket of both models (§11.4 运行结束, §12.4 运行终态入口, §13.4)", () => {
  it("LSW01 recoverPlannedRun abandons each person's two undecided SAM3 tracks and writes their ends before the failed commit", async () => {
    const fx = await seedSource(pg, outside, { credits: 1_000_000 });
    const runId = await admit(fx, await lipSyncBody(fx, 500));
    await pickUpUntil(runId, (steps) => of(steps, SAM3).filter((step) => step.ticket && step.outcome === null).length === 4);
    expect(await listUnresolvedMiniToolModelSteps(runId)).toHaveLength(4);
    expect(await recoverPlannedRun(runId)).toBe(true);
    expect(await taskStatus(pg, runId)).toBe("failed");
    expect(of(await modelSteps(pg, runId), SAM3).map((step) => ({ outcome: step.outcome, sending: step.sending })))
      .toEqual(Array.from({ length: 4 }, () => ({ outcome: "failed", sending: false })));
    expect(await listUnresolvedMiniToolModelSteps(runId)).toEqual([]);
  });

  it("LSW02 the sweep ends a run whose people's lip-sync generations hold undecided tickets after SAM3 answered: every model step resolved", async () => {
    await upstream.close();
    // SAM3 answers at once with its default RLE link; only the lip-sync calls stay undecided.
    upstream = await startWaveSpeed({ [SYNC_PATH]: () => acceptedRunning() });
    deployProvider(upstream);
    vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
    const fx = await seedSource(pg, outside, { credits: 1_000_000 });
    const runId = await admit(fx, await lipSyncBody(fx, 500));
    await pickUpUntil(runId, (steps) => of(steps, SYNC).filter((step) => step.ticket && step.outcome === null).length === 2);
    await loseJob(runId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, runId)).toBe("failed");
    const steps = await modelSteps(pg, runId);
    expect(of(steps, SYNC).map((step) => step.outcome)).toEqual(["failed", "failed"]);
    expect(of(steps, SAM3)).toHaveLength(4);
    expect(of(steps, SAM3).every((step) => step.outcome !== null && step.outcome !== "failed")).toBe(true);
    expect(await listUnresolvedMiniToolModelSteps(runId)).toEqual([]);
    const [row] = await nodeRows(pg, runId);
    expect(row?.status).toBe("failed");
    expect(readTaskFailure(row!.error_message).reason).toBe("internal");
  });

  it("LSW03 with the anchor on frame 0 no tracking-clip job is submitted and each person has one SAM3 track; recovery closes both", async () => {
    const fx = await seedSource(pg, outside, { credits: 1_000_000 });
    const runId = await admit(fx, await lipSyncBody(fx, 0));
    await pickUpUntil(runId, (steps) => of(steps, SAM3).filter((step) => step.ticket && step.outcome === null).length === 2);
    const submitted = jobs.submitted.filter((job) => job.jobId.startsWith(runId)).map((job) => job.jobId);
    expect(submitted.filter((jobId) => jobId.includes(":prepare:fwd:") || jobId.includes(":prepare:rev:"))).toEqual([]);
    expect(of(await modelSteps(pg, runId), SAM3)).toHaveLength(2);
    expect(await recoverPlannedRun(runId)).toBe(true);
    expect(await listUnresolvedMiniToolModelSteps(runId)).toEqual([]);
  });
});

describe("the sweep ends transition runs (§13.5; frames-split §7.19 巡检)", () => {
  it("TSW01 a running transition run whose job is gone fails internal; it has no model step", async () => {
    jobs.answer = () => "running";
    const fx = await seedSource(pg, outside, { credits: 1_000_000 });
    const runId = await admit(fx, await transitionsBody(fx));
    const { name, data } = await queuedJob(runId);
    try { await runMiniToolExecutionTask(jobLike(name, data)); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
    expect(await taskStatus(pg, runId)).toBe("running");
    expect(jobs.submitted.some((job) => job.jobId.startsWith(runId))).toBe(true);
    await loseJob(runId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, runId)).toBe("failed");
    expect(await modelSteps(pg, runId)).toEqual([]);
    const [row] = await nodeRows(pg, runId);
    expect(readTaskFailure(row!.error_message).reason).toBe("internal");
  });
});

describe("the sweep ends a pending lip-sync or transition run admitted but never queued (frames-split §7.19 巡检)", () => {
  it.each(["video.lip-sync", "video.transitions"] as const)("PSW01 a pending %s run past the grace window is failed and its hold released", async (tool) => {
    const fx = await seedSource(pg, outside, { credits: 1_000_000 });
    const runId = await admit(fx, tool === "video.lip-sync" ? await lipSyncBody(fx, 500) : await transitionsBody(fx));
    expect((await holdsOf(pg, runId)).map((hold) => hold.status)).toEqual(["held"]);
    // The admission committed and the process died before its job was queued.
    await loseJob(runId);
    await pastGrace(runId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, runId)).toBe("failed");
    expect((await holdsOf(pg, runId)).map((hold) => hold.status)).toEqual(["released"]);
  });

  it("PSW02 a pending lip-sync run inside the grace window is left to its job", async () => {
    const fx = await seedSource(pg, outside, { credits: 1_000_000 });
    const runId = await admit(fx, await lipSyncBody(fx, 500));
    await loseJob(runId);
    await sweepPlannedRuns(core.createQueue("tasks"));
    expect(await taskStatus(pg, runId)).toBe("pending");
  });
});
