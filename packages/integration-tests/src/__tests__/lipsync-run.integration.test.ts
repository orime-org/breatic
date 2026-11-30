// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lip-sync run from a real admission to its end (inner#2047, execution design §13.4, §13.6, §13.8 worker row; §10.2;
 * §12.4; frames-split §7.19). It rewrites the deleted `lipsync-steps-chain` and `lipsync-track-step` suites on main's
 * fixtures (restore DD integration-tests rows): model results come back only through ft_ completion messages, job ids are
 * `keyedStep` ids, no `sync_mode` is sent, failures are task-row codes naming the person, and nothing is retried.
 *
 * - Tracking (§10.2): the forward and reverse tracking clips are shared by every person (`prepare:fwd`, `prepare:rev`,
 *   one job each whatever the number of people); with the anchor on frame 0 the forward clip is the preparation clip, so no
 *   `prepare:fwd` job and no reverse clip exist. Each person tracks each clip with one SAM3 call on that clip's frame 0: the
 *   text prompt `person`, one box prompt with `object_id` 1, `apply_mask` false. Each RLE is pulled by an ft_ into its
 *   derived key on its step's id and pinned on the execution.
 * - Per person: one `rle_join`, one `lipsync_faces`, one `lipsync_clip`, one `lipsync_stem`, then one generation on the
 *   selected lip-sync model whose body is exactly the person video and the stem (no `sync_mode`), its result pulled by an
 *   ft_ into a derived key, never registered.
 * - One `stitch` over the composite chunks whose audio is the mix of every person's stem, registered at the commit point.
 * - Failures (§13.6, with the mapping decided after the first wave): a person with no face (`no_face` from
 *   `lipsync_faces`, `empty_foreground` from the join) is `lipsync_no_face`; the lip-sync model refusing a person's input is
 *   `lipsync_rejected`; both name the person by the frozen `detectionNumber` (its place in the people analysis, 1-based).
 *   Only `tracking_output_mismatch` and the tracker's refusal map to `tool_failed`; `internal` and `no_audio_track` keep
 *   their own codes. The first failure opens no later work.
 * - Keys (§13.4 two-model payer key row): SAM3 and the lip-sync model each go out on their own key; with the payer's key on
 *   the lip-sync model and the deployment's on SAM3, every lip-sync call carries the payer's key and every SAM3 call the
 *   deployment's, the payer's model cost is recorded at 0 credits under the payer's key row, and the run is charged exactly
 *   what our keys and the containers spent (property over which models the payer keys).
 *
 * A completed people analysis is seeded in SQL as the analysis service stores one (as planned-lipsync-admission does); the
 * people run itself is covered by people-analysis-run.integration.test.ts. Fixtures and external boundaries:
 * `video-model-tools-fixtures.ts`; the lip-sync model's WaveSpeed result is the fixture's default link.
 */

import { randomBytes, randomUUID } from "node:crypto";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import * as core from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import { ceilToCreditCent, readTaskFailure, untilDeadline } from "@breatic/shared";
import { fingerprintMiniToolAnalysisInput, projectMiniToolAnalysisInput } from "@breatic/shared/mini-tools";
import { miniToolExecutionService, runMiniToolSettlement, taskRepo } from "@breatic/domain";
import { runMiniToolExecutionTask } from "@worker/handlers/mini-tool/run-execution-task.js";
import { lookupMiniToolConsumption } from "@worker/handlers/mini-tool/lookup-consumption.js";
import type { FakeUpstream, Reply } from "../../../provider/src/media/__tests__/fake-upstream.js";
import {
  DEPLOYMENT_KEY, PAYER_KEY, REFUSED, SOURCE, configureCore, deployProvider, fetchStub, fetchesOf, givePayerKey, jobLike, modelSteps, nodeRows,
  pinnedKeys, post, queuedJob, recipeOf, resetOutside, seedSource, startWaveSpeed, submitsTo, untilEnded,
  type IngestJob, type IngestJobs, type SourceFixture,
} from "./video-model-tools-fixtures.js";

const outside = vi.hoisted(() => ({ ingest: vi.fn(), snapshots: new Map<string, unknown>(), accepted: [] as string[] }));
vi.mock("@breatic/shared", async (original) => ({ ...await original<typeof SharedModule>(), videoPresentationAtIngest: outside.ingest }));
// The cost lookups wait a millisecond rather than half a minute, so a case drives the whole wait.
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof core>();
  return { ...actual, getNodeTaskConfig: () => ({ ...actual.getNodeTaskConfig(), cost_wait_delay_ms: 1 }) };
});

/** The default offered lip-sync model (§13.3 admission row) and its WaveSpeed submit path (`config/provider/media/video.yaml`). */
const SYNC = "sync-lipsync-3";
const SYNC_PATH = "/sync/lipsync-3";
const SAM3 = "sam3-video-rle";
const SAM3_PATH = "/wavespeed-ai/sam3-video-rle";
/** Face boxes of the seeded people analysis, in display shares; the person at index i has detection number i + 1. */
const FACE_BOXES = [{ x: 0.1, y: 0.2, width: 0.2, height: 0.3 }, { x: 0.6, y: 0.2, width: 0.2, height: 0.3 }, { x: 0.4, y: 0.5, width: 0.15, height: 0.2 }];
const ACCEPTED_AT = "2026-11-30T08:00:00.123456Z";
/** The anchor in the middle of the used frames (2 s of the 200 fps source, frames [0, 400)), so both clips exist. */
const MIDDLE_ANCHOR = 200;

const realFetch = globalThis.fetch;
let pg: ReturnType<typeof core.createPgClient>;
let app: { request: (path: string, init: RequestInit) => Response | Promise<Response> };
let upstream: FakeUpstream;
let jobs: IngestJobs;

beforeAll(async () => {
  configureCore(); core.loadLocales(); core.initLogger("lipsync-run");
  pg = core.createPgClient(inject("DATABASE_URL"), { name: "lipsync-run", max: 6 });
  upstream = await startWaveSpeed();
  app = (await import("@server/app.js")).createApp();
});
beforeEach(async () => {
  configureCore();
  await restartWaveSpeed();
  resetOutside(outside);
  jobs = { submitted: [], answer: () => "done" };
  vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
});
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await upstream.close(); await pg.end(); core.initCore(process.env); });

/**
 * Restart the WaveSpeed fake, with a submit script when given, and point the provider and the fetch stub at it.
 * @param script - A submit answer by submit path and 1-based count.
 * @param deploymentHasKey - Whether the deployment has its own WaveSpeed key.
 */
async function restartWaveSpeed(script: Partial<Record<string, (n: number, body: unknown) => Reply | undefined>> = {}, deploymentHasKey = true): Promise<void> {
  await upstream.close();
  upstream = await startWaveSpeed(script);
  deployProvider(upstream, deploymentHasKey);
  if (jobs !== undefined) vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
}

/** A lip-sync request body as the panel sends it (first-wave admission test's shape). */
interface LipSyncBody {
  tool: "video.lip-sync"; project_id: string; space_id: string; run_id: string;
  draft: {
    version: 1; draftId: string; revision: string;
    source: { nodeId: string; canonicalURL: string; mediaInfo: { width: number; height: number; duration: number; mimeType: string } };
    inputs: { inputId: string; url: string; mediaInfo: { duration: number; mimeType: string } }[];
    params: { anchor: { frameIndex: number }; dialogues: { dialogueId: string; personId: string; analysisRunId: string; audioInputId: string; startTime: number }[];
      syncMode: "cut_off"; modelId: string };
  };
  analysis_refs: { version: 1; draftId: string; analysisRunId: string; inputFingerprint: string; toolId: "video.lip-sync"; kind: "people" }[];
  presentation_ref: unknown;
  outputs: { outputIndex: number; nodeId: string; recipe: { kind: "lip-sync" } }[];
}

/**
 * Seed a source, two 2 s audio inputs and a completed people analysis of three people at the anchor, and build the request
 * whose dialogue rows give these people (by index) one audio each, all starting at 0 s.
 * @param speakers - The people who speak, by their index in the analysis.
 * @param anchorFrame - The people analysis's anchor grid frame.
 * @returns The fixture and the request.
 */
async function seedLipSync(speakers: number[], anchorFrame: number): Promise<{ fx: SourceFixture; body: LipSyncBody }> {
  const fx = await seedSource(pg, outside);
  const storage = await core.getStorageAdapter();
  const inputs: LipSyncBody["draft"]["inputs"] = [];
  for (let at = 0; at < speakers.length; at += 1) {
    const assetId = randomUUID(); const key = `audio/lipsync-run/${assetId}.mp3`;
    await pg`INSERT INTO studio_assets (id,studio_id,content_hash,storage_key,file_url,size_bytes,mime_type,kind,source,produced_by_user_id,duration_seconds)
      VALUES (${assetId},${fx.studioId},${randomBytes(32).toString("hex")},${key},${storage.publicUrl(key)},2048,'audio/mpeg','audio','upload',${fx.userId},2)`;
    inputs.push({ inputId: randomUUID(), url: storage.publicUrl(key), mediaInfo: { duration: 2, mimeType: "audio/mpeg" } });
  }
  const media = { width: SOURCE.width, height: SOURCE.height, duration: SOURCE.duration, mimeType: "video/mp4" };
  const body: LipSyncBody = {
    tool: "video.lip-sync", project_id: fx.projectId, space_id: randomUUID(), run_id: randomUUID(),
    draft: { version: 1, draftId: randomUUID(), revision: randomUUID(), source: { nodeId: randomUUID(), canonicalURL: fx.sourceURL, mediaInfo: media },
      inputs, params: { anchor: { frameIndex: anchorFrame }, dialogues: [], syncMode: "cut_off", modelId: SYNC } },
    analysis_refs: [], presentation_ref: fx.presented.presentationRef, outputs: [{ outputIndex: 0, nodeId: randomUUID(), recipe: { kind: "lip-sync" } }],
  };
  // A completed people analysis of the selected version, stored as the analysis service stores one.
  const { draft } = body;
  const analysisRunId = randomUUID(); const revision = randomUUID();
  const binding = { assetId: fx.sourceId, contentHash: fx.sourceHash, canonicalURL: fx.sourceURL, kind: "video", mediaInfo: media };
  const profile = (Reflect.get(core.getMiniToolsConfig().analyses, "people") as { profile: unknown } | undefined)?.profile;
  const analysisInput = projectMiniToolAnalysisInput({ kind: "people" as never, source: draft.source, params: { anchor: draft.params.anchor }, profile });
  const inputFingerprint = await fingerprintMiniToolAnalysisInput(analysisInput);
  const people = FACE_BOXES.map((faceBox, index) => ({ personId: `person:${analysisRunId}:${index}`, faceBox, artifactRefs: [] }));
  const identity = { schemaVersion: 1, draftId: draft.draftId, revision, kind: "people", analysisRunId, acceptedAt: ACCEPTED_AT, binding, analysisInput, inputFingerprint };
  const record = { ...identity, status: "completed", result: { ...identity, anchor: draft.params.anchor, people }, error: null, usage: [], artifactUnavailable: false };
  const analysis = { schemaVersion: 1, analysisRunId, projectId: fx.projectId, spaceId: body.space_id, hostNodeId: draft.source.nodeId, draftId: draft.draftId, revision,
    kind: "people", source: draft.source, binding, analysisInput, inputFingerprint, presentationRef: fx.presented.presentationRef,
    presentations: { source: fx.presented.bundle }, versionIds: { source: fx.presented.versionId }, chargeTo: "platform" };
  const params = { analysis, requestFingerprint: randomBytes(32).toString("hex"), sourceKey: fx.sourceKey, credits: 0 };
  await pg`INSERT INTO tasks (id,user_id,project_id,space_id,task_type,mode,source,status,params,result,created_at)
    VALUES (${analysisRunId},${fx.userId},${fx.projectId},${body.space_id},'mini_tool_analysis','append','mini_tool','completed',
      ${pg.json(asJson(params))},${pg.json(asJson({ analysis: record }))},${ACCEPTED_AT}::text::timestamptz)`;
  body.analysis_refs = [{ version: 1, draftId: draft.draftId, analysisRunId, inputFingerprint, toolId: "video.lip-sync", kind: "people" }];
  draft.params.dialogues = speakers.map((person, at) => ({ dialogueId: randomUUID(), personId: people[person]!.personId, analysisRunId,
    audioInputId: inputs[at]!.inputId, startTime: 0 }));
  return { fx, body };
}

/**
 * A plain object as the JSON a jsonb column takes.
 * @param value - The object.
 * @returns It, typed for `pg.json`.
 */
function asJson(value: object): Parameters<typeof pg.json>[0] {
  return JSON.parse(JSON.stringify(value)) as Parameters<typeof pg.json>[0];
}

/**
 * Admit through the real app.
 * @param fx - Who.
 * @param body - The request.
 * @returns The run id.
 */
async function admit(fx: SourceFixture, body: LipSyncBody): Promise<string> {
  const response = await post(app, fx, "/mini-tools", body);
  expect(response.status, await response.clone().text()).toBe(201);
  return body.run_id;
}

/**
 * One pickup of the run, as the worker's dispatch hands it.
 * @param runId - The run.
 * @returns The pickup's marker.
 */
async function pickUpRun(runId: string): Promise<Record<string, unknown>> {
  const { name, data } = await queuedJob(runId);
  return runMiniToolExecutionTask(jobLike(name, data));
}

/**
 * The container jobs of a run with this recipe kind.
 * @param runId - The run.
 * @param kind - The recipe kind of the job's first output.
 * @returns The jobs.
 */
function jobsOf(runId: string, kind: string): IngestJob[] {
  return jobs.submitted.filter((job) => job.jobId.startsWith(`${runId}:`) && recipeOf(job) === kind);
}

/**
 * The cause and person a failed run's output node row stores.
 * @param runId - The run.
 * @returns The cause read back.
 */
async function rowFailure(runId: string): Promise<{ reason: string | null; person?: unknown }> {
  const rows = await nodeRows(pg, runId);
  expect(rows.map((row) => row.status)).toEqual(["failed"]);
  return readTaskFailure(rows[0]!.error_message) as { reason: string | null; person?: unknown };
}

describe("the shared tracking clips and each person's SAM3 calls (§10.2, §13.4 tracking row)", () => {
  it("LT01 with the anchor inside the used frames, prepare:fwd and prepare:rev run once each for two people, and each person tracks both clips", async () => {
    const { fx, body } = await seedLipSync([0, 2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const ids = jobs.submitted.map((job) => job.jobId).filter((id) => id.startsWith(`${runId}:`));
    // keyedStep ids: `${taskId}:<step>:a<n>`, one first attempt per shared clip.
    expect(ids.filter((id) => /:prepare:fwd:a1$/.test(id))).toHaveLength(1);
    expect(ids.filter((id) => /:prepare:rev:a1$/.test(id))).toHaveLength(1);
    expect(submitsTo(upstream, "sam3")).toHaveLength(4);
  });

  it("LT02 with the anchor on frame 0 the forward clip is the preparation clip: no prepare:fwd or prepare:rev job, one SAM3 call per person", async () => {
    const { fx, body } = await seedLipSync([0, 2], 0);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const ids = jobs.submitted.map((job) => job.jobId).filter((id) => id.startsWith(`${runId}:`));
    expect(ids.filter((id) => id.includes(":prepare:fwd:") || id.includes(":prepare:rev:"))).toEqual([]);
    expect(submitsTo(upstream, "sam3")).toHaveLength(2);
  });

  it("LT03 each SAM3 call is the clip, the prompt person and one box on frame 0 with object_id 1, the mask not applied", async () => {
    const { fx, body } = await seedLipSync([0, 2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const submits = submitsTo(upstream, "sam3");
    expect(submits.length).toBeGreaterThan(0);
    for (const { body: sent } of submits) {
      expect(Object.keys(sent).sort()).toEqual(["apply_mask", "box_prompts", "prompt", "video"]);
      expect(sent).toMatchObject({ prompt: "person", apply_mask: false, video: expect.stringMatching(/^https?:\/\/.*\.mp4$/) });
      const prompts = sent.box_prompts as Record<string, unknown>[];
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toMatchObject({ frame_index: 0, object_id: 1 });
      expect(Object.keys(prompts[0]!).sort()).toEqual(["frame_index", "object_id", "x_max", "x_min", "y_max", "y_min"]);
    }
    // The two people's boxes differ: each call carries its own person's face box.
    const boxes = new Set(submits.map(({ body: sent }) => JSON.stringify((sent.box_prompts as Record<string, unknown>[])[0])));
    expect(boxes.size).toBeGreaterThan(1);
  });

  it("LT04 each RLE is pulled by an ft_ into the derived key on its step's id and pinned on the execution until the run ends", async () => {
    const { fx, body } = await seedLipSync([0], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    // The join keeps running, so both RLE objects are observed pinned while the run runs.
    let joining = true;
    jobs.answer = (job) => (recipeOf(job) === "rle_join" && joining ? "running" : "done");
    await untilEnded(pg, runId, () => pickUpRun(runId), 12).catch(() => undefined);
    const tracks = (await modelSteps(pg, runId)).filter((step) => step.endpoint === SAM3);
    expect(tracks.map((step) => step.outcome)).toEqual(["done", "done"]);
    const pulls = fetchesOf(jobs, runId, "derived").filter((request) => tracks.some((step) => request.body.stepOutput?.stepId === step.id));
    expect(pulls.map((request) => request.contentType)).toEqual(["text/plain", "text/plain"]);
    expect(pulls.every((request) => tracks.some((step) => request.storageKey.endsWith(`:${step.id}`)))).toBe(true);
    expect(pulls.map((request) => request.body.waiter)).toEqual([{ queue: "tasks", jobId: runId }, { queue: "tasks", jobId: runId }]);
    const pinned = await pinnedKeys(pg, "execution", runId);
    expect(pulls.every((request) => pinned.includes(request.storageKey))).toBe(true);
    joining = false;
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    expect(await pinnedKeys(pg, "execution", runId)).toEqual([]);
  });
});

describe("each person's chain, the generation and the stitch (§13.4 face, generate, composite and stitch rows)", () => {
  it("LC01 runs one rle_join, lipsync_faces, lipsync_clip and lipsync_stem per person, and per stage no more first attempts than people", async () => {
    const { fx, body } = await seedLipSync([0, 2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    for (const kind of ["rle_join", "lipsync_faces", "lipsync_clip", "lipsync_stem"]) {
      expect(jobsOf(runId, kind).map((job) => job.jobId).filter((id) => id.endsWith(":a1")), kind).toHaveLength(2);
    }
    // Every job id is a keyedStep id.
    for (const job of jobs.submitted.filter((candidate) => candidate.jobId.startsWith(`${runId}:`))) expect(job.jobId).toMatch(new RegExp(`^${runId}:.+:a\\d+$`));
    // track_join and faces write JSON as text (§13.4 JSON job output row).
    for (const kind of ["rle_join", "lipsync_faces"]) {
      for (const job of jobsOf(runId, kind)) expect(job.outputs.map((output) => output.contentType), kind).toEqual(["text/plain"]);
    }
  });

  it("LC02 sends each person's generation to the selected model with exactly the person video and the stem, and no sync_mode", async () => {
    const { fx, body } = await seedLipSync([0, 2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const submits = upstream.seen.filter((seen) => seen.method === "POST" && seen.path === SYNC_PATH).map((seen) => seen.body as Record<string, unknown>);
    expect(submits).toHaveLength(2);
    for (const sent of submits) {
      expect(Object.keys(sent).sort()).toEqual(["audio", "video"]);
      expect(sent.video).toMatch(/^https?:\/\/.*\.mp4$/);
      expect(sent.audio).toMatch(/^https?:\/\/.*\.[a-z0-9]+$/);
    }
    const generations = (await modelSteps(pg, runId)).filter((step) => step.endpoint === SYNC);
    expect(generations.map((step) => step.outcome)).toEqual(["done", "done"]);
  });

  it("LC03 pulls each generation's result by an ft_ into a derived key on its step's id, never registering it", async () => {
    const { fx, body } = await seedLipSync([0, 2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const generations = (await modelSteps(pg, runId)).filter((step) => step.endpoint === SYNC);
    const pulls = fetchesOf(jobs, runId).filter((request) => generations.some((step) => request.body.stepOutput?.stepId === step.id));
    expect(pulls).toHaveLength(2);
    for (const request of pulls) {
      expect(request.body.stepOutput?.kind).toBe("derived");
      expect(generations.some((step) => request.storageKey.endsWith(`:${step.id}`))).toBe(true);
      expect(request.contentType).toBe("video/mp4");
    }
    const keys = pulls.map((request) => request.storageKey);
    const [registered] = await pg<{ n: number }[]>`SELECT count(*)::int AS n FROM studio_assets WHERE storage_key=ANY(${keys})`;
    expect(registered!.n).toBe(0);
  });

  it("LC04 stitches the composite chunks once with the mix of every person's stem and registers the run's one output at the commit point", async () => {
    const { fx, body } = await seedLipSync([0, 2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    const stitches = jobsOf(runId, "stitch");
    expect(stitches).toHaveLength(1);
    const audio = (stitches[0]!.outputs[0]!.recipe as { audio?: { kind: string; inputs: string[] } }).audio;
    expect(audio?.kind).toBe("mix");
    expect(audio?.inputs).toHaveLength(2);
    // Each mixed input is one person's stem job output.
    const stems = jobsOf(runId, "lipsync_stem").map((job) => job.outputs[0]!.storageKey);
    const bound = (stitches[0]!.inputs ?? []).filter((input) => audio?.inputs.includes(input.inputId)).map((input) => input.storageKey ?? input.url ?? "");
    expect(bound).toHaveLength(2);
    expect(bound.every((key) => stems.some((stem) => key.includes(stem)))).toBe(true);
    expect(jobsOf(runId, "lipsync_composite").length).toBeGreaterThan(0);
    const { record } = await miniToolExecutionService.readMiniToolExecution(runId);
    expect(record.outputs.map((output) => output.result?.status)).toEqual(["registered"]);
  });
});

describe("a failed lip-sync run says one cause naming the person (§13.6)", () => {
  it.each([
    { label: "a lipsync_faces job reporting no_face", kind: "lipsync_faces", reason: "no_face" },
    { label: "a join reporting empty_foreground", kind: "rle_join", reason: "empty_foreground" },
  ])("LF01 $label for the one speaker fails the run lipsync_no_face naming its detection number, and asks the lip-sync model nothing", async ({ kind, reason }) => {
    // The speaker is the analysis's third person: detection number 3, never its position in the run.
    const { fx, body } = await seedLipSync([2], MIDDLE_ANCHOR);
    jobs.answer = (job) => (recipeOf(job) === kind ? { failed: reason } : "done");
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect(await rowFailure(runId)).toMatchObject({ reason: "lipsync_no_face", person: 3 });
    expect(upstream.seen.filter((seen) => seen.method === "POST" && seen.path === SYNC_PATH)).toEqual([]);
  });

  it("LF02 two speakers with no face: the row names the smaller detection number", async () => {
    const { fx, body } = await seedLipSync([2, 1], MIDDLE_ANCHOR);
    jobs.answer = (job) => (recipeOf(job) === "lipsync_faces" ? { failed: "no_face" } : "done");
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect(await rowFailure(runId)).toMatchObject({ reason: "lipsync_no_face", person: 2 });
  });

  it("LF03 the lip-sync model refusing the speaker's input fails the run lipsync_rejected naming that person, and opens no composite", async () => {
    await restartWaveSpeed({ [SYNC_PATH]: () => REFUSED });
    const { fx, body } = await seedLipSync([2], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect(await rowFailure(runId)).toMatchObject({ reason: "lipsync_rejected", person: 3 });
    expect(jobsOf(runId, "lipsync_composite")).toEqual([]);
    const { record } = await miniToolExecutionService.readMiniToolExecution(runId);
    expect(record.error).toMatchObject({ code: "mini_tool_failed", message: expect.stringContaining("lipsync_rejected") });
  });

  it("LF04 SAM3 refusing a track is not the person's refusal: the run fails tool_failed and the lip-sync model is not asked", async () => {
    await restartWaveSpeed({ [SAM3_PATH]: () => REFUSED });
    const { fx, body } = await seedLipSync([0], MIDDLE_ANCHOR);
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe("tool_failed");
    expect(upstream.seen.filter((seen) => seen.method === "POST" && seen.path === SYNC_PATH)).toEqual([]);
  });

  it.each([
    { kind: "rle_join", reason: "tracking_output_mismatch", code: "tool_failed" },
    { kind: "lipsync_clip", reason: "internal", code: "internal" },
    { kind: "lipsync_stem", reason: "no_audio_track", code: "no_audio_track" },
    { kind: "lipsync_composite", reason: "tool_failed", code: "tool_failed" },
  ])("LF05 a $kind job reporting $reason fails the run as $code", async ({ kind, reason, code }) => {
    const { fx, body } = await seedLipSync([0], MIDDLE_ANCHOR);
    jobs.answer = (job) => (recipeOf(job) === kind ? { failed: reason } : "done");
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("failed");
    expect((await rowFailure(runId)).reason).toBe(code);
    // The first failure opens no later work: no stitch.
    expect(jobsOf(runId, "stitch")).toEqual([]);
  });
});

/**
 * Drive a run's settlement as the settlement worker does, with its own consumption lookup, until nothing waits.
 * @param taskId - The run.
 * @throws {Error} When a round fails or the settlement never ends.
 */
async function settle(taskId: string): Promise<void> {
  for (let round = 0; round < 400; round += 1) {
    const wake = await taskRepo.waitingMiniToolSettlement(taskId);
    if (wake === null) return;
    const result = await runMiniToolSettlement({ taskId, settlementVersion: wake.settlementVersion }, (input) => lookupMiniToolConsumption(input, untilDeadline(Date.now() + 10_000)));
    if ("failure" in result && result.failure !== undefined) throw result.failure;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`The settlement of ${taskId} did not end`);
}

/** One usage row of a run's consumption. */
interface UsageRow { source: string; credits: number; key_id: string | null }

/**
 * The usage rows the run's consumptions recorded, with the model each model row belongs to.
 * @param taskId - The run.
 * @returns Them.
 */
async function usageOf(taskId: string): Promise<(UsageRow & { endpoint: string })[]> {
  return [...await pg<(UsageRow & { endpoint: string })[]>`SELECT u.source, u.credits::float8 AS credits, u.key_id, s.endpoint FROM agent_usage_records u
    JOIN task_upstream_steps s ON u.operation_key = s.output#>>'{miniToolConsumption,consumptionKey}'
    WHERE s.task_id=${taskId} ORDER BY u.source, u.created_at`];
}

/**
 * What the run was charged.
 * @param taskId - The run.
 * @returns Its billed credits.
 */
async function billed(taskId: string): Promise<number> {
  const [row] = await pg<{ billed: number | null }[]>`SELECT billed_credits::float8 AS billed FROM tasks WHERE id=${taskId}`;
  return row!.billed ?? 0;
}

describe("the two models each go out on their own key (§13.4 two-model payer key row, §13.8 worker row)", () => {
  /**
   * Run one speaker's lip-sync with the payer's WaveSpeed key pointed at these models, quote, admit, run and settle it.
   * @param payerModels - The models the payer keys.
   * @returns The run, the payer's key row and the quote.
   */
  async function runWithPayer(payerModels: readonly string[]): Promise<{ runId: string; keyId: string | null; quote: { credits: number; ownKey: boolean } }> {
    const { fx, body } = await seedLipSync([0], MIDDLE_ANCHOR);
    const keyId = payerModels.length === 0 ? null : await givePayerKey(fx.userId, payerModels);
    const quoted = await post(app, fx, "/mini-tools/quote", body);
    expect(quoted.status, await quoted.clone().text()).toBe(200);
    const quote = ((await quoted.json()) as { data: { credits: number; ownKey: boolean } }).data;
    const runId = await admit(fx, body);
    expect(await untilEnded(pg, runId, () => pickUpRun(runId))).toBe("completed");
    await settle(runId);
    return { runId, keyId, quote };
  }

  it("LK01 the payer's key on the lip-sync model and ours on SAM3: each call carries its own model's key, and only what we paid is charged", async () => {
    const { runId, keyId, quote } = await runWithPayer([SYNC]);
    expect(quote.ownKey).toBe(true);
    const lipSync = upstream.seen.filter((seen) => seen.method === "POST" && seen.path === SYNC_PATH).map((seen) => seen.authorization);
    expect(lipSync).toEqual([`Bearer ${PAYER_KEY}`]);
    const sam3 = submitsTo(upstream, "sam3").map((submit) => submit.authorization);
    expect(sam3.length).toBeGreaterThan(0);
    expect(sam3.every((authorization) => authorization === `Bearer ${DEPLOYMENT_KEY}`)).toBe(true);
    const usage = await usageOf(runId);
    expect(usage.filter((row) => row.endpoint === SYNC).map((row) => ({ credits: row.credits, key_id: row.key_id }))).toEqual([{ credits: 0, key_id: keyId }]);
    const ours = usage.filter((row) => row.endpoint !== SYNC);
    const tracker = ours.filter((row) => row.endpoint === SAM3);
    expect(tracker.length).toBeGreaterThan(0);
    expect(tracker.every((row) => row.key_id === null && row.credits > 0)).toBe(true);
    expect(await billed(runId)).toBe(ceilToCreditCent(ours.reduce((sum, row) => sum + row.credits, 0)));
    const [task] = await pg<{ text: string }[]>`SELECT row_to_json(t)::text AS text FROM tasks t WHERE id=${runId}`;
    expect(task!.text).not.toContain(PAYER_KEY);
  });

  it("LK02 whichever models the payer keys, each call carries the key of its own model and the charge is exactly our part (property)", async () => {
    await fc.assert(fc.asyncProperty(fc.subarray([SYNC, SAM3]), async (subset) => {
      const payerModels: readonly string[] = subset;
      await upstream.close();
      upstream = await startWaveSpeed();
      deployProvider(upstream);
      jobs = { submitted: [], answer: () => "done" };
      vi.stubGlobal("fetch", vi.fn(fetchStub(jobs, upstream, realFetch)));
      const { runId, keyId } = await runWithPayer(payerModels);
      for (const [model, path] of [[SYNC, SYNC_PATH], [SAM3, SAM3_PATH]] as const) {
        const expected = payerModels.includes(model) ? `Bearer ${PAYER_KEY}` : `Bearer ${DEPLOYMENT_KEY}`;
        const sent = upstream.seen.filter((seen) => seen.method === "POST" && seen.path === path).map((seen) => seen.authorization);
        expect(sent.length, model).toBeGreaterThan(0);
        expect(sent.every((authorization) => authorization === expected), model).toBe(true);
      }
      const usage = await usageOf(runId);
      // Invariant: a model row the payer's key paid holds 0 credits under that key row; every other row is ours.
      for (const row of usage.filter((candidate) => payerModels.includes(candidate.endpoint))) expect(row).toMatchObject({ credits: 0, key_id: keyId });
      const ours = usage.filter((row) => !payerModels.includes(row.endpoint));
      expect(ours.every((row) => row.key_id === null)).toBe(true);
      expect(await billed(runId)).toBe(ceilToCreditCent(ours.reduce((sum, row) => sum + row.credits, 0)));
    }), { numRuns: 4 });
  });
});
