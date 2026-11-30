// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The people analysis runner on the frame grid (inner#2047 execution design §13.4 人物识别 and 人物识别谁付钱 rows, §9.1;
 * frames-split §5.5, §7.16, §7.17 人物检测锚帧 row; restore DD worker rows `runMiniToolContainerAnalysis` people branch,
 * `peopleRecipe`, and the test rows for run-container-analysis people cases and frame-grid-charge-to A03). It restores the
 * people cases of the old run-container-analysis.test.ts onto main's `advanceAnalysisJob` (completion waiter, unchanged
 * deadline, the payer admission froze).
 *
 * `runMiniToolContainerAnalysis` sends a people analysis to its own branch between tracked_mask and scene_cuts: one job reads
 * the anchor's grid frame of the original under the binding's id (`peopleRecipeOf`), the runner reads the display candidates
 * it wrote through the real domain reader, then opens the thumbnails in jobs of at most `MINI_TOOL_JOB_MAX_OUTPUTS` each, every
 * thumbnail a `frame` recipe of the stored anchor recipe's grid frame and PNG target with the candidate's display `crop`; the
 * real domain assembler builds the result. An empty list is a success with no thumbnail job.
 *
 * Who pays: people identification is platform-funded (`PLATFORM_FUNDED`, §13.4), and admission freezes the payer; every job
 * of the analysis, the anchor's and each thumbnail chunk's, is opened with the frozen payer, never one the runner derives.
 *
 * IO is mocked (the step store, grants, the job boundary and the JSON read); the domain reader and assembler stay real.
 */
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as domainModule from "@breatic/domain";
import type * as coreModule from "@breatic/core";
import type { OpenMiniToolPlanJobInput, miniToolAnalysisService } from "@breatic/domain";
import {
  DeadlinePassed, DEFAULT_TIMEOUT_MS, miniToolPlanJobRequestSchema, type MiniToolPlanDetectorProfile, type MiniToolPlanJobRequest, type MiniToolPlanRecipe,
  type StudioAssetEntity, type VideoPresentationVersion,
} from "@breatic/shared";
import { miniToolAnalysisRecordSchema } from "@breatic/shared/mini-tools";
import type { RegisteredMiniToolPlanJob } from "@worker/handlers/mini-tool/registered-plan-job.js";
import { ContainerJobFailed } from "@worker/handlers/container/run-container-job.js";
import * as recipes from "@worker/handlers/video-presentation-recipes.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { frozenVersion } from "./frozen-presentation.js";
import { runMiniToolContainerAnalysis } from "../run-container-analysis.js";
import { planCompletion } from "../advance-plan-job.js";

const h = vi.hoisted(() => ({ config: vi.fn(), list: vi.fn(), ensure: vi.fn(), inline: vi.fn(), grants: vi.fn(),
  advance: vi.fn(), read: vi.fn(), finish: vi.fn(), charge: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@breatic/core", async (original) => ({ ...await original<typeof coreModule>(), getMiniToolsConfig: h.config,
  logger: h.logger as unknown as typeof coreModule.logger }));
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, openContainerOutputs: h.grants, settleMiniToolCharge: h.charge,
    miniToolAnalysisService: { ...actual.miniToolAnalysisService, finishMiniToolAnalysis: h.finish },
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, ensureSteps: h.ensure, recordInline: h.inline } };
});
vi.mock("@worker/handlers/mini-tool/registered-plan-job.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceRegisteredMiniToolPlanJob: h.advance }));
vi.mock("@worker/handlers/mini-tool/read-analysis-json.js", () => ({ readMiniToolAnalysisJson: h.read }));

/** The people recipe builder §13.4 restores (restore DD row `peopleRecipeOf`); read through the namespace so collection works before it exists. */
type PeopleRecipeOf = (version: VideoPresentationVersion, input: recipes.ToolInput, frameIndex: number, profile: MiniToolPlanDetectorProfile) => MiniToolPlanRecipe;
const peopleRecipeOf: PeopleRecipeOf = (...args) => {
  const build = (recipes as unknown as { peopleRecipeOf?: PeopleRecipeOf }).peopleRecipeOf;
  if (build === undefined) throw new Error("video-presentation-recipes.ts has no peopleRecipeOf");
  return build(...args);
};

const TASK = "10000000-0000-4000-8000-000000000001";
const SOURCE = "20000000-0000-4000-8000-000000000001";
const PROJECT = "30000000-0000-4000-8000-000000000001";
const SPACE = "40000000-0000-4000-8000-000000000001";
const HOST = "50000000-0000-4000-8000-000000000001";
const USER = "60000000-0000-4000-8000-000000000001";
const SOURCE_KEY = "original/sql-owned-source.mp4";
const DEADLINE = 1792927200000;
/**
 * A read of a registered result is bounded by the reporting window or the transport's own bound, whichever ends later.
 * @param now - The clock when the read starts.
 * @returns The read's absolute bound.
 */
const readUntil = (now: number = Date.now()): number => Math.max(DEADLINE + 2 * 5000, now + DEFAULT_TIMEOUT_MS);
const LIMITS = { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
// The frozen version: 320x180, 25 fps, 96 grid frames, read from its original; a case may freeze another display.
let version = frozenVersion();
// The anchor is grid frame 48; the crops lie inside the 320x180 display.
const ANCHOR = { frameIndex: 48 };
/** One display candidate as the container writes it. */
interface Candidate { detectionIndex: number; faceBox: { x: number; y: number; width: number; height: number }; pixelCrop: { x: number; y: number; width: number; height: number } }
/** Display people as the container writes them: no anchor echo (§93 D5-8). */
interface Display { schemaVersion: 1; kind: "people"; coordinateSpace: "display"; width: number; height: number; candidates: Candidate[] }
const people: Display = { schemaVersion: 1, kind: "people", coordinateSpace: "display", width: 320, height: 180, candidates: [
  { detectionIndex: 0, faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }, pixelCrop: { x: 40, y: 20, width: 80, height: 60 } },
  { detectionIndex: 2, faceBox: { x: 0.5, y: 0.2, width: 0.1, height: 0.25 }, pixelCrop: { x: 200, y: 40, width: 40, height: 50 } },
  { detectionIndex: 5, faceBox: { x: 0.7, y: 0.5, width: 0.2, height: 0.3 }, pixelCrop: { x: 240, y: 100, width: 80, height: 60 } },
] };
/** Nine candidates with indices 0, 2, …, 16: one chunk of eight thumbnails and one of one. */
const nine = (): Display => ({ ...people, candidates: Array.from({ length: 9 }, (_, index) => ({ ...people.candidates[0]!, detectionIndex: index * 2 })) });
type Execution = miniToolAnalysisService.MiniToolAnalysisExecution;
type Step = Awaited<ReturnType<typeof domainModule.upstreamStepRepo.listSteps>>[number];
type StepPlan = Parameters<typeof domainModule.upstreamStepRepo.ensureSteps>[1];
type GrantInput = Parameters<typeof domainModule.openContainerOutputs>[0];
/** The public people result, stated independently of the shared type that does not exist yet. */
interface PeopleResult { kind: "people"; anchor: { frameIndex: number }; people: { personId: string; faceBox: Candidate["faceBox"]; artifactRefs: Record<string, unknown>[] }[] }
let steps: Step[];
let payload: unknown;
let grantSequence: number;

/**
 * A valid SQL-owned people analysis with the payer admission froze.
 * @param chargeTo - The frozen payer; platform, as §13.4 freezes people identification.
 * @returns The accepted execution.
 */
function execution(chargeTo: "platform" | "user" = "platform"): Execution {
  const profile = { id: "original-people-profile", version: "original-version", weightsHash: null, params: { threshold: 27 } };
  const input = { schemaVersion: 1, kind: "people", sourceURL: "https://assets.test.invalid/original.mp4", profile, anchor: ANCHOR };
  const record = miniToolAnalysisRecordSchema.parse({ schemaVersion: 1, draftId: "70000000-0000-4000-8000-000000000001",
    revision: "80000000-0000-4000-8000-000000000001", analysisRunId: TASK, acceptedAt: "2026-10-25T01:02:03.123456Z", kind: "people",
    inputFingerprint: "a".repeat(64), analysisInput: input, binding: { assetId: SOURCE, contentHash: version.sourceFingerprint,
      canonicalURL: input.sourceURL, kind: "video", mediaInfo: { width: 400, height: 200, duration: 36, mimeType: "video/mp4" } },
    status: "running", result: null, error: null, usage: [], artifactUnavailable: false });
  return { record, context: { taskId: TASK, userId: USER, projectId: PROJECT, spaceId: SPACE, hostNodeId: HOST },
    params: { sourceKey: SOURCE_KEY, credits: 0, requestFingerprint: "c".repeat(64), analysis: {
      schemaVersion: 1, analysisRunId: TASK, projectId: PROJECT, spaceId: SPACE, hostNodeId: HOST, draftId: record.draftId,
      revision: record.revision, kind: "people", binding: record.binding, analysisInput: record.analysisInput, inputFingerprint: record.inputFingerprint,
      source: { nodeId: HOST, canonicalURL: record.binding.canonicalURL, mediaInfo: record.binding.mediaInfo },
      presentationRef: { source: { toolInputId: version.toolInputId, planSha256: version.planSha256 } }, presentations: { source: version },
      versionIds: { source: version.versionId }, chargeTo,
    } } } as unknown as Execution;
}

/** The canonical row of a written output. @returns The registered fixture row. */
function asset(outputIndex: number, image: boolean, width: number | null = null, height: number | null = null): StudioAssetEntity {
  return { id: `${image ? "a" : "9"}0000000-0000-4000-8000-${String(outputIndex + 1).padStart(12, "0")}`, studioId: "b0000000-0000-4000-8000-000000000001",
    contentHash: String(outputIndex + 1).padStart(64, "0"), storageKey: `canonical-winner/${image ? "image" : "json"}-${outputIndex}`,
    fileUrl: `https://assets.test.invalid/canonical-winner/${image ? "image" : "json"}-${outputIndex}`, sizeBytes: 100 + outputIndex,
    mimeType: image ? "image/png" : "text/plain", kind: image ? "image" : "document", source: "upload", producedByUserId: USER,
    generationTaskId: null, width, height, durationSeconds: null, createdAt: new Date("2026-10-24T00:00:00Z"), deletedAt: null };
}

/**
 * The job as the boundary returns it: every declared output written and registered.
 * @param request - The job's request.
 * @returns The registered job.
 */
function registered(request: MiniToolPlanJobRequest): RegisteredMiniToolPlanJob {
  const assets = request.outputs.map((output) => {
    const crop = output.recipe.kind === "frame" ? (output.recipe as { crop?: { rect: { width: number; height: number } } }).crop : undefined;
    return { outputIndex: output.outputIndex, asset: asset(output.outputIndex, crop !== undefined, crop?.rect.width ?? null, crop?.rect.height ?? null) };
  });
  return { request, assets: assets.slice().reverse(), report: { schemaVersion: 2, state: "done", usage: { wallMs: 1250, cpuUsec: 123456 },
    outputs: request.outputs.map((output, index) => ({ outputIndex: output.outputIndex, storageKey: output.storageKey, sha256: assets[index]!.asset.contentHash,
      sizeBytes: assets[index]!.asset.sizeBytes, contentType: output.contentType, width: assets[index]!.asset.width, height: assets[index]!.asset.height,
      durationSeconds: null, cover: null, upright: null })).reverse() } };
}

/**
 * The exact public result: one person per candidate in the supplied order, `person:<run>:<detectionIndex>`, its thumbnail
 * the canonical row.
 * @param original - The accepted analysis.
 * @param observations - The display candidates.
 * @returns The result.
 */
function expectedPeople(original: Execution, observations: Display = people): PeopleResult {
  const { status: _status, result: _result, error: _error, usage: _usage, artifactUnavailable: _unavailable, ...identity } = original.record;
  return { ...identity, kind: "people", anchor: ANCHOR, people: observations.candidates.map((candidate) => {
    const row = asset(candidate.detectionIndex, true, candidate.pixelCrop.width, candidate.pixelCrop.height);
    return { personId: `person:${original.record.analysisRunId}:${candidate.detectionIndex}`, faceBox: candidate.faceBox, artifactRefs: [{ role: "thumbnail", assetId: row.id,
      canonicalURL: row.fileUrl, contentHash: row.contentHash, kind: "image", mimeType: row.mimeType, size: row.sizeBytes, frameMetadata: null }] };
  }) } as unknown as PeopleResult;
}

/**
 * The anchor job's request: the anchor's grid frame of the original, bound under the binding's id, with the completion waiter.
 * @param original - The accepted analysis.
 * @returns The stored first plan.
 */
function initialRequest(original: Execution = execution()): MiniToolPlanJobRequest {
  const input = original.record.analysisInput as unknown as { anchor: { frameIndex: number }; profile: MiniToolPlanDetectorProfile };
  return { schemaVersion: 2, jobId: `task:${original.context.taskId}/chunk:0`, containerClass: "MiniToolContainerStd1", deadlineAt: DEADLINE,
    ...planCompletion("tasks", original.context.taskId), limits: structuredClone(LIMITS), inputs: [{ inputId: SOURCE, storageKey: SOURCE_KEY }],
    outputs: [{ outputIndex: 0, storageKey: "persisted/people.txt", contentType: "text/plain",
      recipe: peopleRecipeOf(version, recipes.originalInputOf(version, SOURCE_KEY, SOURCE), input.anchor.frameIndex, input.profile) }] };
}

/**
 * A thumbnail chunk's request: each crop the anchor's grid frame of the original and its PNG target, cropped in the display
 * geometry the detector measured.
 * @param candidates - The chunk's candidates.
 * @param position - The chunk's step position.
 * @returns The stored thumbnail plan.
 */
function thumbnailRequest(candidates: Candidate[] = people.candidates, position = 1): MiniToolPlanJobRequest {
  const { grid, source } = recipes.originalInputOf(version, SOURCE_KEY, SOURCE);
  const { width, height } = version.display;
  return { ...initialRequest(), jobId: `task:${TASK}/chunk:${position}`, outputs: candidates.map((candidate) => ({
    outputIndex: candidate.detectionIndex, storageKey: `persisted/thumbnail-${candidate.detectionIndex}.png`, contentType: "image/png",
    recipe: { kind: "frame", inputId: SOURCE, grid, source, frameIndex: ANCHOR.frameIndex, target: recipes.frameTarget(version),
      crop: { sourceWidth: width, sourceHeight: height, rect: candidate.pixelCrop } } as unknown as MiniToolPlanRecipe,
  })) };
}

/**
 * Restore one original task step with its plan and optional cached JSON.
 * @param request - Its stored request.
 * @param position - Its position.
 * @param json - Cached values.
 * @returns The step.
 */
function storedStep(request: MiniToolPlanJobRequest, position: number, json: Record<string, unknown> = {}): Step {
  const ended = registered(request);
  const step: Step = { id: `c0000000-0000-4000-8000-${String(position + 1).padStart(12, "0")}`, kind: "container_job", endpoint: request.containerClass,
    position, itemIndex: position, status: "done", predictionId: null, inlineCostUsd: 0, output: { miniToolPlanJob: structuredClone(request),
      miniToolConsumption: { marker: "original-policy-and-usage" }, sibling: "original-sibling",
      ...Object.fromEntries(ended.assets.map((entry) => [`miniToolAsset:${entry.outputIndex}`, entry.asset.id])), ...structuredClone(json) } } as Step;
  steps.push(step); return step;
}

/**
 * Today's configuration on a replay: the class and limits come from the stored request, so reading them throws.
 * @param message - The thrown message.
 * @returns The configuration double.
 */
function replayConfig(message: string): Record<string, unknown> {
  return { get plan_limits(): never { throw new Error(message); }, get analyses(): never { throw new Error(message); } };
}

/** Reset the step store, grants and job boundary to their fresh fixture behaviour. */
function resetIo(): void {
  steps = []; grantSequence = 0;
  h.config.mockReturnValue({ plan_limits: LIMITS, analyses: {
    people: { container_class: "MiniToolContainerStd1" }, scene_cuts: { container_class: "MiniToolContainerStd1" },
  } });
  h.list.mockImplementation(async () => steps);
  h.ensure.mockImplementation(async (_taskId: string, plan: StepPlan) => {
    for (const [position, planned] of plan.entries()) {
      if (!steps.some((step) => step.position === position)) steps.push({ ...planned, position,
        id: `c0000000-0000-4000-8000-${String(position + 1).padStart(12, "0")}`, status: "pending", predictionId: null, output: {}, inlineCostUsd: 0 } as Step);
    }
    return steps;
  });
  h.inline.mockImplementation(async (stepId: string, values: Record<string, unknown>) => {
    const step = steps.find((item) => item.id === stepId);
    if (step === undefined) throw new Error("Fixture lost its persisted step");
    step.output = { ...step.output, ...structuredClone(values) };
  });
  h.grants.mockImplementation(async (input: GrantInput) => {
    const sequence = grantSequence++;
    return input.outputs.map((output, index) => ({ storageKey: `derived/grant-${sequence}/${index}.${output.modality === "text" ? "txt" : "png"}`,
      contentType: output.modality === "text" ? "text/plain" : "image/png" }));
  });
  h.advance.mockImplementation(async (input: OpenMiniToolPlanJobInput) => {
    const step = steps.find((item) => item.id === input.stepId);
    if (step === undefined) throw new Error("Fixture advance lost its original step");
    const request = step.output.miniToolPlanJob === undefined ? input.request : miniToolPlanJobRequestSchema.parse(step.output.miniToolPlanJob);
    if (step.endpoint !== request.containerClass) throw new Error("Fixture preserves the original plan owner class fence");
    const ended = registered(request);
    step.output = { ...step.output, miniToolPlanJob: structuredClone(request),
      ...Object.fromEntries(ended.assets.map((entry) => [`miniToolAsset:${entry.outputIndex}`, entry.asset.id])) };
    return ended;
  });
  h.read.mockImplementation(async () => ({ asset: asset(0, false), json: structuredClone(payload) }));
}

beforeEach(() => {
  vi.resetAllMocks(); payload = structuredClone(people);
  version = frozenVersion();
  vi.spyOn(Date, "now").mockReturnValue(DEADLINE - 60000);
  resetIo();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("a people analysis runs its own branch: anchor detection, then thumbnail chunks (§13.4; §9.1; §7.17 人物检测锚帧 row)", () => {
  it("AR02 detects on the anchor's grid frame of the original, then crops exact display thumbnails, both jobs platform-funded", async () => {
    const original = execution();
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    expect(h.advance).toHaveBeenCalledTimes(2);
    const first: OpenMiniToolPlanJobInput = h.advance.mock.calls[0]![0];
    const second: OpenMiniToolPlanJobInput = h.advance.mock.calls[1]![0];
    expect(first).toEqual({ taskId: TASK, stepId: steps[0]!.id, chunkIndex: 0, chargeTo: "platform", request: {
      ...initialRequest(original), outputs: [{ ...initialRequest(original).outputs[0]!, storageKey: "derived/grant-0/0.txt" }] } });
    expect(second).toEqual({ taskId: TASK, stepId: steps[1]!.id, chunkIndex: 1, chargeTo: "platform", request: { ...thumbnailRequest(),
      outputs: thumbnailRequest().outputs.map((output, index) => ({ ...output, storageKey: `derived/grant-1/${index}.png` })) } });
    expect(h.read).toHaveBeenCalledExactlyOnceWith(asset(0, false).id, readUntil());
    expect(h.inline).toHaveBeenCalledWith(steps[0]!.id, { "miniToolAnalysisJson:0": people }, 0);
    // The candidates are cached before any thumbnail grant opens.
    const cacheCall = h.inline.mock.calls.findIndex((call) => Object.hasOwn(call[1] as object, "miniToolAnalysisJson:0"));
    expect(h.inline.mock.invocationCallOrder[cacheCall]).toBeLessThan(h.grants.mock.invocationCallOrder[1]!);
    expect(h.finish).not.toHaveBeenCalled(); expect(h.charge).not.toHaveBeenCalled();
  });

  it("AR02 the anchor job is the people recipe alone, and each thumbnail a frame recipe carrying a crop", async () => {
    await runMiniToolContainerAnalysis(execution(), DEADLINE);
    const [first, second] = h.advance.mock.calls.map((call) => (call[0] as OpenMiniToolPlanJobInput).request.outputs.map((output) => output.recipe.kind));
    expect(first).toEqual(["people"]);
    expect(second).toEqual(["frame", "frame", "frame"]);
    expect(h.advance.mock.calls[1]![0].request.outputs.every((output: { recipe: { crop?: unknown } }) => output.recipe.crop !== undefined)).toBe(true);
  });

  it("preserves the supplied candidate order 5/0/2 in plans and public identities", async () => {
    const original = execution(); const observations = { ...people, candidates: [people.candidates[2]!, people.candidates[0]!, people.candidates[1]!] };
    payload = observations;
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    expect(h.advance.mock.calls[1]?.[0].request.outputs.map((output: { outputIndex: number }) => output.outputIndex)).toEqual([5, 0, 2]);
  });

  it("chunks nine people into eight plus one thumbnail jobs, every step prefix complete", async () => {
    const original = execution(); const observations = nine(); payload = observations;
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    const advances: OpenMiniToolPlanJobInput[] = h.advance.mock.calls.map((call) => call[0]);
    expect(advances.map((input) => ({ chunk: input.chunkIndex, outputs: input.request.outputs.map((output) => output.outputIndex) })))
      .toEqual([{ chunk: 0, outputs: [0] }, { chunk: 1, outputs: [0, 2, 4, 6, 8, 10, 12, 14] }, { chunk: 2, outputs: [16] }]);
    expect(steps.map((step) => step.position)).toEqual([0, 1, 2]);
    expect(h.ensure.mock.calls.at(-1)?.[1]).toHaveLength(3);
  });

  it("an empty detection is a success with no thumbnail step, job or grant (§13.4: 空列表算成功)", async () => {
    const original = execution(); const observations = { ...people, candidates: [] }; payload = observations;
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    expect(h.advance).toHaveBeenCalledTimes(1); expect(h.grants).toHaveBeenCalledTimes(1); expect(steps).toHaveLength(1);
  });

  it("retains a one-pixel crop with its nonzero detector index", async () => {
    const original = execution(); const observations = { ...people, candidates: [{ detectionIndex: 5,
      faceBox: { x: 0.1, y: 0.1, width: 0.01, height: 0.01 }, pixelCrop: { x: 40, y: 20, width: 1, height: 1 } }] }; payload = observations;
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    expect(h.advance.mock.calls[1]?.[0].request.outputs[0]).toMatchObject({ outputIndex: 5, recipe: { crop: { rect: { x: 40, y: 20, width: 1, height: 1 } } } });
  });

  // §7.17 「方向与几何」: a portrait display comes from the frozen version; the crop and the PNG target both use it while the
  // binding keeps the encoded 400x200.
  it("AR03 uses the frozen portrait display geometry while the binding keeps its encoded size", async () => {
    version = frozenVersion({ width: 180, height: 320 });
    const original = execution(); const observations = { ...people, width: 180, height: 320, candidates: [{ detectionIndex: 2,
      faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }, pixelCrop: { x: 20, y: 40, width: 40, height: 120 } }] }; payload = observations;
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    expect(h.advance.mock.calls[1]?.[0].request.outputs[0]).toMatchObject({ recipe: { target: { width: 180, height: 320 },
      crop: { sourceWidth: 180, sourceHeight: 320, rect: observations.candidates[0]!.pixelCrop } } });
    expect(original.record.binding.mediaInfo).toMatchObject({ width: 400, height: 200 });
  });

  it("a new accepted run names its people and its job by the new run's identity", async () => {
    const original = execution(); const next = "10000000-0000-4000-8000-000000000002";
    original.record.analysisRunId = next; original.params.analysis.analysisRunId = next; original.context.taskId = next;
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    expect(h.advance.mock.calls[0]?.[0].request.jobId).toBe(`task:${next}/chunk:0`);
  });
});

describe("stored requests and cached candidates are replayed, never rebuilt from today's configuration", () => {
  it("derives new nine-person thumbnail chunks from the stored first job's class and limits", async () => {
    const original = execution(); const observations = nine();
    const request = initialRequest(original); const step = storedStep(request, 0, { "miniToolAnalysisJson:0": observations });
    step.itemIndex = 7;
    const firstDescriptor = { kind: step.kind, endpoint: step.endpoint, itemIndex: step.itemIndex };
    h.config.mockReturnValue(replayConfig("Original request owns the remaining run class and limits"));
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    const calls: OpenMiniToolPlanJobInput[] = h.advance.mock.calls.map((call) => call[0]);
    expect(calls.map((call) => ({ chunk: call.chunkIndex, class: call.request.containerClass, limits: call.request.limits, deadline: call.request.deadlineAt })))
      .toEqual([0, 1, 2].map((chunk) => ({ chunk, class: request.containerClass, limits: LIMITS, deadline: DEADLINE })));
    expect(h.ensure.mock.calls.at(-1)?.[1]).toEqual([firstDescriptor,
      expect.objectContaining({ kind: "container_job", endpoint: request.containerClass }), expect.objectContaining({ kind: "container_job", endpoint: request.containerClass })]);
    expect(h.grants).toHaveBeenCalledTimes(2); expect(h.read).not.toHaveBeenCalled();
  });

  it("does not open thumbnail work when caching the downloaded candidates fails, and reads them again on the next pickup", async () => {
    const original = execution(); const error = new Error("JSON cache write unavailable"); h.inline.mockRejectedValueOnce(error);
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toBe(error);
    expect(h.advance).toHaveBeenCalledTimes(1); expect(h.grants).toHaveBeenCalledTimes(1);
    expect(steps[0]!.output).not.toHaveProperty("miniToolAnalysisJson:0");
    const request = structuredClone(steps[0]!.output.miniToolPlanJob);
    h.grants.mockClear(); h.read.mockClear();
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    expect(h.read).toHaveBeenCalledExactlyOnceWith(asset(0, false).id, readUntil());
    expect(h.grants).toHaveBeenCalledTimes(1); expect(steps[0]!.output.miniToolPlanJob).toEqual(request);
  });

  it("reuses the cached candidates and every thumbnail plan with identical public identities", async () => {
    const original = execution();
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    const requests = steps.map((step) => structuredClone(step.output.miniToolPlanJob));
    h.grants.mockClear(); h.read.mockClear();
    h.config.mockReturnValue(replayConfig("Replay must not read new deployment policy"));
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    expect(h.grants).not.toHaveBeenCalled(); expect(h.read).not.toHaveBeenCalled();
    expect(steps.map((step) => step.output.miniToolPlanJob)).toEqual(requests);
  });

  it.each([null, false, 0, "", { ...people, coordinateSpace: "raw" }, { ...people, anchor: ANCHOR }])("validates a present cached value rather than refetching it: %j", async (json) => {
    const original = execution(); storedStep(initialRequest(original), 0, { "miniToolAnalysisJson:0": json });
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toThrow();
    expect(h.read).not.toHaveBeenCalled(); expect(h.grants).not.toHaveBeenCalled();
  });
});

describe("the unchanged deadline (inner#2072; frames-split §7.19)", () => {
  it("completes cached people after the report window without new grants or reads", async () => {
    const original = execution(); storedStep(initialRequest(original), 0, { "miniToolAnalysisJson:0": people });
    storedStep(thumbnailRequest(), 1);
    vi.mocked(Date.now).mockReturnValue(DEADLINE + 10001);
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    expect(h.grants).not.toHaveBeenCalled(); expect(h.read).not.toHaveBeenCalled();
  });

  it.each([DEADLINE + 1, DEADLINE + 2 * 5000 + 1])("reads a stored anchor report's candidates after D and completes (pickup at %s)", async (now) => {
    const original = execution(); storedStep(initialRequest(original), 0); storedStep(thumbnailRequest(), 1);
    vi.mocked(Date.now).mockReturnValue(now);
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original));
    expect(h.advance).toHaveBeenCalledTimes(2); expect(h.grants).not.toHaveBeenCalled(); expect(h.ensure).not.toHaveBeenCalled();
    expect(h.read).toHaveBeenCalledExactlyOnceWith(asset(0, false).id, readUntil(now));
  });

  it("does not open a missing ninth-person chunk after D", async () => {
    const original = execution(); const observations = nine();
    const initial = storedStep(initialRequest(original), 0, { "miniToolAnalysisJson:0": observations });
    const first = storedStep(thumbnailRequest(observations.candidates.slice(0, 8)), 1);
    const before = structuredClone([initial.output, first.output]);
    vi.mocked(Date.now).mockReturnValue(DEADLINE + 1);
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toBeInstanceOf(DeadlinePassed);
    expect(h.grants).not.toHaveBeenCalled();
    expect([initial.output, first.output]).toEqual(before);
  });

  it("a running thumbnail after D keeps StillRunning for the outer lane", async () => {
    const original = execution(); storedStep(initialRequest(original), 0, { "miniToolAnalysisJson:0": people });
    const thumbnail = storedStep(thumbnailRequest(), 1); const normal = h.advance.getMockImplementation()!;
    const waiting = new StillRunning(DEADLINE + 5000);
    h.advance.mockImplementation(async (input: OpenMiniToolPlanJobInput) => { if (input.stepId === thumbnail.id) throw waiting; return normal(input); });
    vi.mocked(Date.now).mockReturnValue(DEADLINE + 1);
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toBe(waiting);
    expect(h.grants).not.toHaveBeenCalled(); expect(h.finish).not.toHaveBeenCalled();
  });
});

describe("registered content and failures", () => {
  it.each([
    { ...people, coordinateSpace: "raw" }, { ...people, anchor: ANCHOR },
    { ...people, candidates: [people.candidates[0], people.candidates[0]] },
    { ...people, candidates: [{ ...people.candidates[0], pixelCrop: { x: 319, y: 0, width: 2, height: 1 } }] },
    // Measured at another size than the people recipe's 320x180 target (§93 D5-8).
    { ...people, width: 640, height: 360 },
  ])("allocates no thumbnail for invalid display content %j", async (json) => {
    payload = json;
    await expect(runMiniToolContainerAnalysis(execution(), DEADLINE)).rejects.toThrow();
    expect(h.advance).toHaveBeenCalledTimes(1); expect(h.grants).toHaveBeenCalledTimes(1);
  });

  it.each(["wrong source", "wrong rectangle", "wrong measured width", "wrong hash", "missing row"])("refuses %s from a registered thumbnail wrapper", async (fault) => {
    const normal = h.advance.getMockImplementation()!;
    h.advance.mockImplementation(async (input: OpenMiniToolPlanJobInput) => {
      const ended: RegisteredMiniToolPlanJob = await normal(input);
      if (input.chunkIndex === 1) {
        const output = ended.request.outputs[1]!;
        if (fault === "wrong source") ended.request.inputs[0]!.storageKey = "another/source.mp4";
        if (fault === "wrong rectangle") (output.recipe as unknown as { crop: { rect: unknown } }).crop.rect = people.candidates[0]!.pixelCrop;
        if (fault === "wrong measured width") ended.report.outputs[0]!.width = 1;
        if (fault === "wrong hash") ended.assets[0]!.asset.contentHash = "d".repeat(64);
        if (fault === "missing row") ended.assets.pop();
      }
      return ended;
    });
    await expect(runMiniToolContainerAnalysis(execution(), DEADLINE)).rejects.toThrow();
    expect(h.advance).toHaveBeenCalledTimes(2);
  });

  it("keeps separate people when equal thumbnail bytes deduplicate to one canonical row", async () => {
    const original = execution(); const normal = h.advance.getMockImplementation()!;
    const expected = expectedPeople(original);
    h.advance.mockImplementation(async (input: OpenMiniToolPlanJobInput) => {
      const ended: RegisteredMiniToolPlanJob = await normal(input);
      if (input.chunkIndex === 1) {
        const first = ended.assets.find((entry) => entry.outputIndex === 0)!.asset;
        ended.assets.find((entry) => entry.outputIndex === 5)!.asset = structuredClone(first);
        const measured = ended.report.outputs.find((output) => output.outputIndex === 5)!;
        measured.sha256 = first.contentHash; measured.sizeBytes = first.sizeBytes;
      }
      return ended;
    });
    expected.people[2]!.artifactRefs = structuredClone(expected.people[0]!.artifactRefs);
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expected);
  });

  it("resumes the last of nine people without reopening the first eight thumbnail grants", async () => {
    const original = execution(); const observations = nine();
    payload = observations; const normal = h.advance.getMockImplementation()!; const waiting = new StillRunning(DEADLINE - 1000);
    h.advance.mockImplementation(async (input: OpenMiniToolPlanJobInput) => { if (input.chunkIndex === 2) { await normal(input); throw waiting; } return normal(input); });
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toBe(waiting);
    const originals = steps.map((step) => structuredClone(step.output.miniToolPlanJob));
    h.advance.mockClear(); h.advance.mockImplementation(normal); h.grants.mockClear(); h.read.mockClear();
    expect(await runMiniToolContainerAnalysis(original, DEADLINE)).toEqual(expectedPeople(original, observations));
    expect(h.grants).not.toHaveBeenCalled(); expect(h.read).not.toHaveBeenCalled();
    expect(steps.map((step) => step.output.miniToolPlanJob)).toEqual(originals);
  });

  it("a failed ninth-person job fails the analysis without a replacement chunk", async () => {
    const original = execution(); payload = nine(); const normal = h.advance.getMockImplementation()!;
    h.advance.mockImplementation(async (input: OpenMiniToolPlanJobInput) => {
      const ended: RegisteredMiniToolPlanJob = await normal(input);
      return input.chunkIndex === 2 ? { ...ended, report: { ...ended.report, state: "failed", reason: "tool_failed" } } : ended;
    });
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toBeInstanceOf(ContainerJobFailed);
    expect(h.advance).toHaveBeenCalledTimes(3); expect(h.grants).toHaveBeenCalledTimes(3);
  });

  it("an anchor job ingest ended at its deadline ends the analysis expired", async () => {
    const original = execution(); const request = initialRequest(original); storedStep(request, 0);
    const ended = registered(request);
    h.advance.mockResolvedValue({ ...ended, report: { ...ended.report, state: "failed", reason: "expired", outputs: [] }, assets: [] });
    await expect(runMiniToolContainerAnalysis(original, DEADLINE)).rejects.toBeInstanceOf(DeadlinePassed);
  });

  it("a candidates read that still fails after the transport's sends fails the analysis as internal (inner#2072 4.14)", async () => {
    h.read.mockRejectedValue(new TypeError("people JSON connection dropped"));
    const outcome = runMiniToolContainerAnalysis(execution(), DEADLINE);
    await expect(outcome).rejects.toBeInstanceOf(ContainerJobFailed);
    await expect(outcome).rejects.toMatchObject({ reason: "internal" });
    expect(h.grants).toHaveBeenCalledTimes(1);
  });

  it.each(["running", "repository", "grant", "registration"])("keeps the original %s failure without finalization", async (stage) => {
    const error = stage === "running" ? new StillRunning(DEADLINE - 1000) : new Error(`${stage} unavailable`);
    if (stage === "repository") h.ensure.mockRejectedValue(error);
    else if (stage === "grant") h.grants.mockRejectedValue(error);
    else h.advance.mockRejectedValue(error);
    await expect(runMiniToolContainerAnalysis(execution(), DEADLINE)).rejects.toBe(error);
    expect(h.finish).not.toHaveBeenCalled(); expect(h.charge).not.toHaveBeenCalled();
  });
});

// frames-split §5.5 「配置」行, restore DD frame-grid-charge-to A03 row, §13.4 人物识别谁付钱 row: the payer of every job of
// the analysis is the one admission froze; people identification is frozen platform-funded.
describe("every people job is opened with the frozen payer (§67.2 A03 for people)", () => {
  it("A03 a people analysis frozen as platform-funded opens its anchor and every thumbnail job with chargeTo platform", async () => {
    payload = nine();
    await runMiniToolContainerAnalysis(execution("platform"), DEADLINE);
    expect(h.advance.mock.calls.map((call) => (call[0] as OpenMiniToolPlanJobInput).chargeTo)).toEqual(["platform", "platform", "platform"]);
  });

  it("A03 the payer is the frozen one, never derived from the kind: a people analysis frozen as user-paid stays user", async () => {
    await runMiniToolContainerAnalysis(execution("user"), DEADLINE);
    expect(h.advance.mock.calls.map((call) => (call[0] as OpenMiniToolPlanJobInput).chargeTo)).toEqual(["user", "user"]);
  });

  it("A03 property: for any candidate count and frozen payer, one anchor job plus ⌈n/8⌉ thumbnail jobs open, each with the frozen payer", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 20 }), fc.constantFrom("platform" as const, "user" as const), async (count, payer) => {
      vi.mocked(h.advance).mockClear(); vi.mocked(h.grants).mockClear(); vi.mocked(h.ensure).mockClear();
      resetIo();
      payload = { ...people, candidates: Array.from({ length: count }, (_, index) => ({ ...people.candidates[0]!, detectionIndex: index })) };
      const result = await runMiniToolContainerAnalysis(execution(payer), DEADLINE) as unknown as PeopleResult;
      const calls: OpenMiniToolPlanJobInput[] = h.advance.mock.calls.map((call) => call[0]);
      // Credits invariant: no job of the analysis is opened on any payer but the frozen one.
      expect(new Set(calls.map((call) => call.chargeTo))).toEqual(new Set([payer]));
      expect(calls).toHaveLength(1 + Math.ceil(count / 8));
      // Every candidate is cropped exactly once, and each becomes one person.
      expect(calls.slice(1).flatMap((call) => call.request.outputs.map((output) => output.outputIndex)).sort((a, b) => a - b)).toEqual([...Array(count).keys()]);
      expect(result.people).toHaveLength(count);
      expect(h.grants).toHaveBeenCalledTimes(1 + Math.ceil(count / 8));
    }), { numRuns: 30 });
  });
});
