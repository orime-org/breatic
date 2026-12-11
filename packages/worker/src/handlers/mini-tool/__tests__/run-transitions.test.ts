// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The transitions run on the frame grid (inner#2047 execution design §13.5 运行器, 分块与作业, 输出档与放置, 入点与出点 rows,
 * §13.6 转场 row; frames-split §5.4 派发 and 作业身份 rows, §7.17 `chunk_encode`, `transition_window` and `stitch` rows,
 * §7.19). It restores the old `run-transitions.test.ts` (TW01–TW03, TB01, TS01, TF01, TF02, TC01) onto main's two-pass walk
 * and staged stitch.
 *
 * A planned `video.transitions` pickup enters through `runMiniToolExecutionTask` and is dispatched by `runMiniToolVideoTool`.
 * It rebuilds the frame-grid timeline from the frozen draft, whose clip in and out are frames of each clip's own grid and whose
 * transition duration is seconds, and the frozen output profile, then runs the frozen layout as it is in one stage: one
 * `chunk_encode` on the frozen `container` class per `layout.encode` window, on the clip it lies in, and one
 * `transition_window` on the frozen `windowContainer` class (`MiniToolContainerGl`, with its own limits) per `layout.window`
 * window. Every job of that stage already opened is read before any is opened, and once a chunk failed for good no job opens.
 * Then one `stitch` on the standard-4 class is staged (never registered while the run runs) over every chunk in output order
 * with both clips' audio and the crossfade window (none for a Cut); the commit point registers it.
 *
 * An encode chunk's target is its own clip's display size, which the container fits into the output profile
 * (`transitionFitRect`), never the output size; an encode chunk and a window chunk decode their clip by its own plan's matrix.
 *
 * The job boundaries (`openMiniToolPlanJob` + `advanceMiniToolPlanJob` for the chunks' work objects,
 * `advanceStagedMiniToolPlanJob` for the stitch), registration, grants, steps, the SQL lifecycle and the completion owner are
 * mocked as in run-video-tool.test.ts. The frozen layout, stage counts and output profile are written out here as admission
 * freezes them, so the run reads them as they are.
 */
import { createHash } from "node:crypto";
import type { Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolExecutionCompletion, MiniToolExecutionJob, OpenMiniToolPlanJobInput } from "@breatic/domain";
import { miniToolPlanJobRequestSchema, type MiniToolPlanJobRequest, type StudioAssetEntity, type VideoPresentationVersion } from "@breatic/shared";
import { videoContainerJobId } from "@breatic/shared/mini-tools";
import { frozenVersion } from "./frozen-presentation.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { runMiniToolExecutionTask } from "../run-execution-task.js";

const h = vi.hoisted(() => ({
  start: vi.fn(), plan: vi.fn(), list: vi.fn(), ensure: vi.fn(), inline: vi.fn(), grants: vi.fn(), findById: vi.fn(), findCoverOf: vi.fn(),
  advance: vi.fn(), registerStep: vi.fn(), finish: vi.fn(), deadline: vi.fn(), mark: vi.fn(), openPlan: vi.fn(), advancePlan: vi.fn(), record: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: h.logger as unknown as typeof actual.logger, getStreamRedis: () => ({}) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, readMiniToolExecutionPlan: h.plan, openContainerOutputs: h.grants, openMiniToolPlanJob: h.openPlan, recordMiniToolStepResult: h.record,
    assetRepo: { ...actual.assetRepo, findById: h.findById, findCoverOf: h.findCoverOf },
    miniToolExecutionService: { ...actual.miniToolExecutionService, startMiniToolExecution: h.start, markMiniToolExecutionCommitPoint: h.mark },
    runningSlotService: { ...actual.runningSlotService, startWithinLimit: async () => ({ outcome: "started", started: new Date(), publishFailures: [] }) },
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, ensureSteps: h.ensure, recordInline: h.inline } };
});
vi.mock("@worker/handlers/mini-tool/registered-plan-job.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceStagedMiniToolPlanJob: h.advance, registerMiniToolPlanJobOutputs: h.registerStep }));
vi.mock("@worker/handlers/mini-tool/execution-completion.js", async (original) => ({ ...await original<Record<string, unknown>>(), finishMiniToolExecutionAndNotify: h.finish }));
// Partial, so the reporting window end stays the real one.
vi.mock("@worker/handlers/mini-tool/advance-plan-job.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceMiniToolPlanJob: h.advancePlan }));
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.deadline }));
// A transitions run holds no model step.
vi.mock("@worker/handlers/mini-tool/run-end.js", () => ({ abandonUnresolvedModelSteps: async () => undefined }));
vi.mock("@worker/handlers/dispatch.js", () => ({ isTerminalAttempt: () => false, verifyJobLockOwnership: async () => true }));

const TASK = "50000000-0000-4000-8000-000000000401";
const PROJECT = "10000000-0000-4000-8000-000000000401";
const SPACE = "20000000-0000-4000-8000-000000000401";
const USER = "60000000-0000-4000-8000-000000000401";
const HOST = "30000000-0000-4000-8000-000000000401";
const NODE = "40000000-0000-4000-8000-000000000401";
// The draft's input ids: the host node's current video and the picked video.
const CURRENT = "90000000-0000-4000-8000-000000000401";
const PICKED = "90000000-0000-4000-8000-000000000402";
const DEADLINE = Date.now() + 3_600_000;
const LIMITS = { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
// The GL class's own limits, distinct from standard-4's so a window job's request shows which policy it took.
const GL_LIMITS = { probeStdoutBytes: 134217728, analysisStdoutBytes: 8388608, stderrTailBytes: 32768 };
const ENCODE = { crf: 23, preset: "fast" } as const;
const SIZE = { instance_type: "standard-4", vcpu: 4, memory_gib: 12, disk_gb: 20 };
const PRICES = { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 };
// The output profile admission froze from the first clip (frames-split §7.17 转场输出档 row): its size and fps, SDR BT.709.
const PROFILE = {
  width: 320, height: 180, fps: { numerator: 25, denominator: 1 }, timeBase: { numerator: 1, denominator: 25 }, pixFmt: "yuv420p",
  color: { matrix: "bt709", range: "tv", primaries: "bt709", transfer: "bt709" }, codec: "h264", encode: ENCODE, alpha: false,
};

/** One frozen source: its selected version and its storage key. */
interface Served { version: VideoPresentationVersion; key: string }
// 96 grid frames at 25 fps, 320×180, plan matrix BT.709.
const A: Served = { version: frozenVersion(), key: "video/current.mp4" };
const B: Served = { version: frozenVersion(), key: "video/picked.mp4" };
// A transparent 96-frame clip.
const CLEAR: Served = { version: frozenVersion({ transparent: true }), key: "video/clear.webm" };
// 38 grid frames at 25 fps, 160×96, whose plan decodes BT.601: its chunks must decode it by that matrix, not the output's.
const SMALL: Served = { version: frozenVersion({ width: 160, height: 96, frameCount: 38, color: { matrix: "bt601", toneMap: "none" } }), key: "video/small.mp4" };
// 120 grid frames at 30 fps: another rate than the output's 25.
const FAST: Served = { version: frozenVersion({ fps: { numerator: 30, denominator: 1 }, frameCount: 120 }), key: "video/fast.mp4" };

type Steps = Awaited<ReturnType<typeof domainModule.upstreamStepRepo.listSteps>>;
type StepPlan = Parameters<typeof domainModule.upstreamStepRepo.ensureSteps>[1];
type GrantInput = Parameters<typeof domainModule.openContainerOutputs>[0];
type Recipe = Record<string, unknown> & { kind: string };
/** A frozen layout: the encode chunks and the window chunks, output frames. */
interface Layout { encode: { start: number; end: number }[]; window: { start: number; end: number }[] }
/** A clip of the draft: in and out are frames of its own grid; the transition after it lasts seconds. */
interface Clip { inputId: string; in: number; out: number; transition: { kind: "cut" | "fade" | "wipeLeft" | "wipeRight"; duration: number } }

let steps: Steps;
let grantSequence: number;
// Scripted chunk outcomes by job id; "unsubmitted": opened only by a pass that may open.
let scripted: Map<string, "running" | "failed" | "unsubmitted">;
let current: Record<string, unknown> & { resultVersion: number; status: string; outputs: { result: unknown }[]; commitPoint?: string };

/**
 * The registered binding of a served source.
 * @param source - The fixture.
 * @returns The binding.
 */
function binding(source: Served): Record<string, unknown> {
  const { display } = source.version;
  return { assetId: createHash("sha256").update(source.key).digest("hex").replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5"),
    contentHash: source.version.sourceFingerprint, canonicalURL: `https://assets.example.test/${source.key}`, kind: "video",
    mediaInfo: { width: display.width, height: display.height, duration: (display.frameCount * display.fps.denominator) / display.fps.numerator, mimeType: "video/mp4" } };
}

/**
 * The frozen transitions plan (the admission's projection; restore DD domain rows: every per-input field keyed by draft input id).
 * @param first - The current video.
 * @param second - The picked video.
 * @param clips - The draft's two clips.
 * @param layout - The frozen layout.
 * @returns The plan.
 */
function plan(first: Served, second: Served, clips: [Clip, Clip], layout: Layout): Record<string, unknown> {
  const ref = (source: Served): { toolInputId: string; planSha256: string } => ({ toolInputId: source.version.toolInputId, planSha256: source.version.planSha256 });
  return {
    schemaVersion: 1, tool: "video.transitions", taskId: TASK, projectId: PROJECT, spaceId: SPACE, targetNodeIds: [NODE],
    binding: binding(first), sourceKey: first.key,
    bindings: { [CURRENT]: binding(first), [PICKED]: binding(second) }, sourceKeys: { [CURRENT]: first.key, [PICKED]: second.key },
    draft: { version: 1, draftId: "70000000-0000-4000-8000-000000000401", revision: "70000000-0000-4000-8000-000000000402",
      source: { nodeId: HOST, canonicalURL: `https://assets.example.test/${first.key}`, mediaInfo: binding(first).mediaInfo },
      inputs: [{ inputId: CURRENT, url: `https://assets.example.test/${first.key}`, mediaInfo: binding(first).mediaInfo, sourceNodeId: HOST },
        { inputId: PICKED, url: `https://assets.example.test/${second.key}`, mediaInfo: binding(second).mediaInfo, sourceNodeId: "30000000-0000-4000-8000-000000000402" }],
      params: { clips: clips.map((clip, at) => ({ clipId: `a0000000-0000-4000-8000-00000000040${at + 1}`, ...clip })) } },
    analysisRefs: [], outputs: [{ outputIndex: 0, nodeId: NODE, recipe: { kind: "transitions" } }],
    model: "video.transitions", credits: 1, requestFingerprint: "c".repeat(64), planFingerprint: "d".repeat(64), chargeTo: "user",
    presentationRef: { [CURRENT]: ref(first), [PICKED]: ref(second) },
    presentations: { [CURRENT]: first.version, [PICKED]: second.version }, versionIds: { [CURRENT]: first.version.versionId, [PICKED]: second.version.versionId },
    layout, stageJobs: [{ stage: "encode", jobs: layout.encode.length + layout.window.length }, { stage: "stitch", jobs: 1 }], profile: PROFILE,
    container: { containerClass: "MiniToolContainerStd4", precheckSeconds: 300, size: SIZE, prices: PRICES, limits: LIMITS, startSeconds: 3, encode: ENCODE, chunkRetries: 2 },
    windowContainer: { containerClass: "MiniToolContainerGl", precheckSeconds: 300, size: SIZE, prices: PRICES, limits: GL_LIMITS },
  };
}

// A 1 s fade between two 96-frame clips at 25 fps: the window is output frames [71, 96), 167 frames in all; the frozen
// partition has uneven encode chunks on both sides and two window chunks.
const FADE_CLIPS: [Clip, Clip] = [
  { inputId: CURRENT, in: 0, out: 96, transition: { kind: "fade", duration: 1 } },
  { inputId: PICKED, in: 0, out: 96, transition: { kind: "cut", duration: 0 } },
];
const FADE: Layout = { encode: [{ start: 0, end: 36 }, { start: 36, end: 71 }, { start: 96, end: 132 }, { start: 132, end: 167 }], window: [{ start: 71, end: 83 }, { start: 83, end: 96 }] };
// A Cut to 37 frames of the small clip: it starts on output frame 96, 133 frames in all.
const CUT_CLIPS: [Clip, Clip] = [
  { inputId: CURRENT, in: 0, out: 96, transition: { kind: "cut", duration: 0 } },
  { inputId: PICKED, in: 0, out: 37, transition: { kind: "cut", duration: 0 } },
];
const CUT: Layout = { encode: [{ start: 0, end: 48 }, { start: 48, end: 96 }, { start: 96, end: 133 }], window: [] };
// A 0.48 s (12-frame) fade into the small clip: the window is [84, 96), 121 frames in all.
const SMALL_FADE_CLIPS: [Clip, Clip] = [
  { inputId: CURRENT, in: 0, out: 96, transition: { kind: "fade", duration: 0.48 } },
  { inputId: PICKED, in: 0, out: 37, transition: { kind: "cut", duration: 0 } },
];
const SMALL_FADE: Layout = { encode: [{ start: 0, end: 84 }, { start: 96, end: 121 }], window: [{ start: 84, end: 96 }] };
// A Cut to the 30 fps clip from its own grid frame 6 to 66 (2 s): it starts on output frame 96.
const FAST_CLIPS: [Clip, Clip] = [
  { inputId: CURRENT, in: 0, out: 96, transition: { kind: "cut", duration: 0 } },
  { inputId: PICKED, in: 6, out: 66, transition: { kind: "cut", duration: 0 } },
];
const FAST_CUT: Layout = { encode: [{ start: 0, end: 96 }, { start: 96, end: 146 }], window: [] };

/**
 * Route one frozen plan through the mocked SQL lifecycle.
 * @param execution - The frozen plan.
 */
function serve(execution: Record<string, unknown>): void {
  const task = { id: TASK, userId: USER, projectId: PROJECT, spaceId: SPACE, createdAt: new Date(), status: "running", source: "mini_tool", mode: "append", keyId: null };
  const outputs = (execution.outputs as { outputIndex: number; nodeId: string; recipe: unknown }[]).map((output) => ({ ...output, result: null }));
  current = { schemaVersion: 1, runId: TASK, status: "running", planFingerprint: execution.planFingerprint, resultVersion: 0,
    sourceBindings: [execution.binding], outputs, usage: [], billingState: "idle", error: null };
  h.start.mockImplementation(async () => ({ task, execution, record: structuredClone(current) }));
  h.plan.mockResolvedValue({ task, execution });
}

/**
 * A registered canonical row for a written output.
 * @param key - The written storage key.
 * @returns The row.
 */
function asset(key: string): StudioAssetEntity {
  const id = createHash("sha256").update(key).digest("hex");
  return { id: `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20, 32)}`, studioId: "b0000000-0000-4000-8000-000000000001",
    contentHash: id, storageKey: key, fileUrl: `https://assets.example.test/${key}`, sizeBytes: 100, mimeType: key.endsWith(".webm") ? "video/webm" : "video/mp4",
    kind: "video", source: "ai", producedByUserId: USER, generationTaskId: TASK, width: 320, height: 180,
    durationSeconds: 6.68, createdAt: new Date("2026-11-30T00:00:00Z"), deletedAt: null };
}

/**
 * The staged job boundary of the stitch: the attempt writes its declared output and stages its report on the step.
 * @param input - The open-job input.
 * @param options - The boundary's options.
 * @param options.open - Whether a job ingest holds no record of may be submitted.
 * @returns The staged job.
 */
async function advance(input: OpenMiniToolPlanJobInput, options?: { open?: boolean }): Promise<Record<string, unknown>> {
  const step = steps.find((item) => item.id === input.stepId);
  if (step === undefined) throw new Error("Fixture advance lost its step");
  // Ingest and the domain both refuse a request that is not one.
  const request = (step.output.miniToolPlanJob as MiniToolPlanJobRequest | undefined) ?? (miniToolPlanJobRequestSchema.parse(input.request));
  if (step.output.miniToolPlanJob === undefined && options?.open === false) return { unopened: true };
  step.output = { ...step.output, miniToolPlanJob: structuredClone(request) };
  const outputs = request.outputs.map((output) => ({ outputIndex: output.outputIndex, storageKey: output.storageKey, sha256: asset(output.storageKey).contentHash, sizeBytes: 100,
    contentType: output.contentType, width: 320, height: 180, durationSeconds: 6.68, cover: null, upright: null }));
  const report = { schemaVersion: 2 as const, state: "done" as const, outputs, usage: { wallMs: 1000, cpuUsec: 2000000 } };
  step.output = { ...step.output, miniToolStep: { schemaVersion: 1, scope: { taskId: TASK, stepId: step.id, kind: "container_job", endpoint: step.endpoint, itemIndex: step.itemIndex },
    deadlineAt: request.deadlineAt, requestBody: null, requestFingerprint: null, chargeTo: input.chargeTo, creditMultiplier: 1, attempts: [],
    result: { outcome: "done", result: report, error: null }, error: null, conflicts: [] } };
  return { request, report, refused: null };
}

/**
 * The registration boundary: every output a staged step reported becomes its canonical row.
 * @param input - The step.
 * @param input.stepId - Its id.
 * @returns Each reported output's row.
 * @throws {Error} When the step has no staged report.
 */
async function registerStep(input: { stepId: string }): Promise<{ outputIndex: number; asset: StudioAssetEntity }[]> {
  const step = steps.find((item) => item.id === input.stepId);
  const report = (step?.output.miniToolStep as { result?: { result?: { outputs: { outputIndex: number; storageKey: string }[] } } } | undefined)?.result?.result;
  if (report === undefined) throw new Error("Fixture registration has no staged report");
  return report.outputs.map((output) => ({ outputIndex: output.outputIndex, asset: asset(output.storageKey) }));
}

/**
 * The work-object job boundary: `openMiniToolPlanJob` keeps the first request on its step.
 * @param input - The open-job input.
 * @returns The stored request and its consumption identity.
 */
async function openPlan(input: OpenMiniToolPlanJobInput): Promise<{ request: MiniToolPlanJobRequest; consumption: { identity: Record<string, unknown> } }> {
  const step = steps.find((item) => item.id === input.stepId);
  if (step === undefined) throw new Error("Fixture open lost its step");
  if (step.output.miniToolPlanJob === undefined) step.output = { ...step.output, miniToolPlanJob: miniToolPlanJobRequestSchema.parse(structuredClone(input.request)) };
  const request = step.output.miniToolPlanJob as MiniToolPlanJobRequest;
  return { request, consumption: { identity: { kind: "container", containerClass: request.containerClass, jobId: request.jobId, chunkIndex: input.chunkIndex } } };
}

/**
 * A chunk job's report: done with its one work output unless scripted otherwise.
 * @param request - The chunk request.
 * @param open - Whether a job ingest holds no record of may be submitted.
 * @returns The report.
 */
async function advancePlan(request: MiniToolPlanJobRequest, open = true): Promise<Record<string, unknown>> {
  const script = scripted.get(request.jobId);
  if (script === "unsubmitted" && !open) return { unopened: true };
  if (script === "running" || script === "unsubmitted") throw new StillRunning(Date.now() + 5000);
  if (script === "failed") return { schemaVersion: 2, state: "failed", reason: "tool_failed", outputs: [], usage: { wallMs: 1000, cpuUsec: 2000000 } };
  const output = request.outputs[0]!;
  return { schemaVersion: 2, state: "done", outputs: [{ outputIndex: output.outputIndex, storageKey: output.storageKey, sha256: "9".repeat(64), sizeBytes: 2048, contentType: output.contentType }],
    usage: { wallMs: 1000, cpuUsec: 2000000 } };
}

/**
 * `recordMiniToolStepResult`: the step keeps its result.
 * @param value - The recorded result.
 * @param value.stepId - The step.
 * @param value.outcome - Done or failed.
 * @param value.result - The report.
 * @returns The step.
 */
async function record(value: { stepId: string; outcome: "done" | "failed"; result: unknown }): Promise<Steps[number]> {
  const step = steps.find((item) => item.id === value.stepId)!;
  step.output = { ...step.output, miniToolStep: { schemaVersion: 1, scope: { taskId: TASK, stepId: step.id, kind: "container_job", endpoint: step.endpoint, itemIndex: step.itemIndex },
    deadlineAt: DEADLINE, requestBody: null, requestFingerprint: null, chargeTo: "user", creditMultiplier: 1, attempts: [],
    result: { outcome: value.outcome, result: value.result, error: value.outcome === "failed" ? { code: "tool_failed" } : null }, error: null, conflicts: [] } };
  step.status = value.outcome;
  return step;
}

/**
 * The domain commit point: a running record takes it once.
 * @returns The committed state.
 */
async function mark(): Promise<{ state: "committed"; record: typeof current }> {
  current = { ...current, commitPoint: current.commitPoint ?? "2026-11-30T08:00:00.000Z" };
  return { state: "committed", record: structuredClone(current) };
}

/**
 * Run pickups until the completion owner is called, at most twelve.
 * @returns The completion it was given, or null when none was.
 */
async function drive(): Promise<MiniToolExecutionCompletion | null> {
  const job = { id: "queue-job", data: { taskId: TASK, source: "mini_tool", executionKind: "planned" }, attemptsMade: 0, stalledCounter: 0, moveToDelayed: vi.fn() };
  for (let pickup = 0; pickup < 12 && h.finish.mock.calls.length === 0; pickup += 1) {
    try { await runMiniToolExecutionTask(job as unknown as Job<MiniToolExecutionJob>); } catch (error) { if (!(error instanceof StillRunning)) throw error; }
  }
  return (h.finish.mock.calls[0]?.[1] as MiniToolExecutionCompletion | undefined) ?? null;
}

/**
 * The chunk requests opened, first per job id, in open order.
 * @returns The requests.
 */
function chunkRequests(): MiniToolPlanJobRequest[] {
  const all = h.openPlan.mock.calls.map((call) => (call[0] as OpenMiniToolPlanJobInput).request);
  return all.filter((request, index) => all.findIndex((other) => other.jobId === request.jobId) === index);
}

/**
 * The stitch requests staged, first per job id.
 * @returns The requests.
 */
function stitchRequests(): MiniToolPlanJobRequest[] {
  const all = h.advance.mock.calls.map((call) => (call[0] as OpenMiniToolPlanJobInput).request);
  return all.filter((request, index) => all.findIndex((other) => other.jobId === request.jobId) === index);
}

/**
 * The opened request of a chunk job id.
 * @param jobId - The id.
 * @returns The request.
 * @throws {Error} When no request has it.
 */
function requestOf(jobId: string): MiniToolPlanJobRequest {
  const found = chunkRequests().find((request) => request.jobId === jobId);
  if (found === undefined) throw new Error(`No request was opened for ${jobId}; opened: ${chunkRequests().map((request) => request.jobId).join(", ")}`);
  return found;
}

/**
 * The storage key a request binds to an input id.
 * @param request - The request.
 * @param inputId - The input id a recipe names.
 * @returns The bound key, or undefined.
 */
function bound(request: MiniToolPlanJobRequest, inputId: unknown): string | undefined {
  return request.inputs.find((input) => input.inputId === inputId)?.storageKey;
}

/**
 * The one output recipe of a request.
 * @param request - The request.
 * @returns The recipe.
 */
function recipeOf(request: MiniToolPlanJobRequest): Recipe {
  expect(request.outputs).toHaveLength(1);
  return request.outputs[0]!.recipe as unknown as Recipe;
}

// §5.4 作业身份: the encode chunks (`run-chunk`) and window chunks (`run-window`, restored by §13.5) of the one output.
const encId = (k: number, attempt = 1): string => videoContainerJobId({ kind: "run-chunk", taskId: TASK, output: 0, chunk: k, attempt });
const winId = (k: number, attempt = 1): string => `${TASK}:out:0:win:${k}:a${attempt}`;

/**
 * The completion's output statuses.
 * @param completion - The completion.
 * @returns Their statuses.
 */
function statuses(completion: MiniToolExecutionCompletion | null): (string | null)[] {
  return completion?.outputs.map((output) => output.result?.status ?? null) ?? [];
}

beforeEach(() => {
  vi.resetAllMocks();
  steps = []; grantSequence = 0; scripted = new Map();
  h.deadline.mockResolvedValue(DEADLINE);
  h.list.mockImplementation(async () => steps);
  h.ensure.mockImplementation(async (_taskId: string, planned: StepPlan) => {
    for (const [position, entry] of planned.entries()) {
      if (!steps.some((step) => step.position === position)) steps.push({ ...entry, position,
        id: `c0000000-0000-4000-8000-${String(position + 1).padStart(12, "0")}`, status: "pending", predictionId: null, output: {}, inlineCostUsd: 0 });
    }
    return steps;
  });
  h.inline.mockImplementation(async (stepId: string, values: Record<string, unknown>) => {
    const step = steps.find((item) => item.id === stepId);
    if (step !== undefined) step.output = { ...step.output, ...structuredClone(values) };
  });
  h.grants.mockImplementation(async (input: GrantInput) => {
    const sequence = grantSequence++;
    return input.outputs.map((output, index) => (output as { container?: string }).container === "webm"
      ? { storageKey: `derived/grant-${sequence}/${index}.webm`, contentType: "video/webm", coverKey: `derived/grant-${sequence}/${index}.webm.cover.jpg` }
      : { storageKey: `derived/grant-${sequence}/${index}.mp4`, contentType: "video/mp4", coverKey: `derived/grant-${sequence}/${index}.cover.jpg` });
  });
  h.findCoverOf.mockResolvedValue(null);
  h.advance.mockImplementation(advance); h.registerStep.mockImplementation(registerStep); h.mark.mockImplementation(mark);
  h.openPlan.mockImplementation(openPlan); h.advancePlan.mockImplementation(advancePlan); h.record.mockImplementation(record);
  h.finish.mockImplementation(async (_taskId: string, completion: MiniToolExecutionCompletion) => ({ record: { status: completion.error === null ? "completed" : "failed" } }));
});
afterEach(() => { vi.useRealTimers(); });

describe("a transitions pickup runs its frozen chunks on their classes, then one staged stitch (§13.5 运行器, 分块与作业)", () => {
  it("TW01 sends one standard-4 chunk_encode per frozen encode window, on the clip it lies in, with the frozen profile", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    const completion = await drive();
    for (const [k, window] of FADE.encode.entries()) {
      const request = requestOf(encId(k));
      const recipe = recipeOf(request);
      expect({ containerClass: request.containerClass, limits: request.limits, kind: recipe.kind, profile: recipe.profile, frames: recipe.frames })
        .toEqual({ containerClass: "MiniToolContainerStd4", limits: LIMITS, kind: "chunk_encode", profile: PROFILE, frames: window });
      expect(bound(request, recipe.inputId)).toBe(window.end <= 71 ? A.key : B.key);
    }
    expect(statuses(completion)).toEqual(["registered"]);
    expect(completion!.error).toBeNull();
  });

  // §7.17 transition output profile row: either clip transparent makes the output VP9 with alpha.
  it.each([["first", CLEAR, B], ["second", A, CLEAR]] as const)("a transparent %s clip runs its chunks and stitch to a WebM", async (_which, first, second) => {
    const profile = { ...PROFILE, pixFmt: "yuva420p", codec: "vp9", alpha: true };
    serve({ ...plan(first, second, FADE_CLIPS, FADE), profile });
    const completion = await drive();
    expect(statuses(completion)).toEqual(["registered"]);
    expect(chunkRequests()).toHaveLength(FADE.encode.length + FADE.window.length);
    for (const request of [...chunkRequests(), ...stitchRequests()]) expect(request.outputs[0]!.contentType).toBe("video/webm");
    for (const [k] of FADE.encode.entries()) expect(recipeOf(requestOf(encId(k))).profile).toEqual(profile);
  });

  it("TW02 sends one MiniToolContainerGl transition_window per frozen window chunk, on the GL class's limits, binding both clips in order", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    await drive();
    for (const [k, frames] of FADE.window.entries()) {
      const request = requestOf(winId(k));
      const recipe = recipeOf(request);
      expect(request.containerClass).toBe("MiniToolContainerGl");
      expect(request.limits).toEqual(GL_LIMITS);
      expect(recipe).toMatchObject({ kind: "transition_window", frames, window: { startFrame: 71, frameCount: 25 }, transition: "fade", profile: PROFILE });
      expect((recipe.clips as { inputId: string }[]).map((clip) => bound(request, clip.inputId))).toEqual([A.key, B.key]);
      expect(recipe.clips).toEqual([expect.objectContaining({ placement: { startFrame: 0, inFrame: 0 } }), expect.objectContaining({ placement: { startFrame: 71, inFrame: 0 } })]);
    }
  });

  it("TW03 then exactly one standard-4 stitch, staged, binds every chunk in output order, both clips' audio and the crossfade window", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    const completion = await drive();
    const stitches = stitchRequests();
    expect(stitches).toHaveLength(1);
    const request = stitches[0]!;
    const recipe = recipeOf(request);
    expect(request.containerClass).toBe("MiniToolContainerStd4");
    expect(recipe).toMatchObject({ kind: "stitch", crossfade: { startFrame: 71, frameCount: 25 }, profile: PROFILE });
    const clips = recipe.clips as { inputId: string; audio: unknown }[];
    expect(clips.map((clip) => bound(request, clip.inputId))).toEqual([A.key, B.key]);
    expect(clips.every((clip) => clip.audio === true)).toBe(true);
    const order = [...FADE.encode.map((window, k) => ({ start: window.start, id: encId(k) })), ...FADE.window.map((window, k) => ({ start: window.start, id: winId(k) }))]
      .sort((left, right) => left.start - right.start);
    const keys = order.map(({ id }) => requestOf(id).outputs[0]!.storageKey);
    expect((recipe.chunks as { inputId: string }[]).map((chunk) => bound(request, chunk.inputId))).toEqual(keys);
    // The stitch retires the chunks it joins once it is done (§7.15).
    expect(new Set((h.advance.mock.calls[0]![1] as { retire: string[] }).retire)).toEqual(new Set(keys));
    expect(statuses(completion)).toEqual(["registered"]);
  });

  it("TW04 the stitch is registered only past the commit point, once, and no chunk is ever registered", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    const completion = await drive();
    expect(h.mark).toHaveBeenCalledExactlyOnceWith(TASK);
    expect(h.registerStep).toHaveBeenCalledTimes(1);
    expect(h.mark.mock.invocationCallOrder[0]).toBeLessThan(h.registerStep.mock.invocationCallOrder[0]!);
    const stitchStep = steps.find((step) => (step.output.miniToolPlanJob as MiniToolPlanJobRequest | undefined)?.jobId === stitchRequests()[0]!.jobId);
    expect((h.registerStep.mock.calls[0]![0] as { stepId: string }).stepId).toBe(stitchStep?.id);
    expect(completion!.outputs[0]!.result).toMatchObject({ status: "registered", assetId: asset(stitchRequests()[0]!.outputs[0]!.storageKey).id });
  });

  it("TW05 sends exactly the frozen stage's distinct chunk jobs and one stitch, no other job", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    await drive();
    const ids = chunkRequests().map((request) => request.jobId);
    expect([...ids].sort()).toEqual([...FADE.encode.map((_window, k) => encId(k)), ...FADE.window.map((_window, k) => winId(k))].sort());
    expect(stitchRequests()).toHaveLength(1);
  });

  it("TW06 a running encode chunk holds back no other chunk: every encode and window job is submitted in the same pickup", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    scripted.set(encId(0), "running");
    expect(await drive()).toBeNull();
    expect(chunkRequests().map((request) => request.jobId)).toEqual(expect.arrayContaining([...FADE.encode.map((_window, k) => encId(k)), ...FADE.window.map((_window, k) => winId(k))]));
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.registerStep).not.toHaveBeenCalled();
  });
});

describe("encode and window chunks share one stage: read first, then open (§13.5 运行器; frames-split §7.19; restore DD workChunk row)", () => {
  it("TO01 an encode chunk failed for good on every attempt opens no window job on the GL class; the run fails with one sentence and registers nothing", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    for (const attempt of [1, 2, 3]) scripted.set(encId(0, attempt), "failed");
    const completion = await drive();
    expect(chunkRequests().filter((request) => request.containerClass === "MiniToolContainerGl")).toEqual([]);
    expect(completion!.error).toEqual({ code: "mini_tool_failed", message: "tool_failed" });
    expect(statuses(completion)).toEqual(["failed"]);
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.mark).not.toHaveBeenCalled(); expect(h.registerStep).not.toHaveBeenCalled();
  });

  it("TO02 a window chunk's next attempt is not opened while an encode chunk's final failure is read in the same pickup", async () => {
    serve(plan(A, B, FADE_CLIPS, FADE));
    scripted.set(encId(0), "running"); scripted.set(winId(0), "running");
    expect(await drive()).toBeNull();
    // Encode chunk 0 then fails on every attempt it may still open, and window chunk 0's first attempt fails.
    scripted.set(encId(0), "failed"); scripted.set(encId(0, 2), "failed"); scripted.set(encId(0, 3), "failed");
    scripted.set(winId(0), "failed");
    const completion = await drive();
    expect(statuses(completion)).toEqual(["failed"]);
    expect(chunkRequests().map((request) => request.jobId)).not.toContain(winId(0, 2));
  });
});

describe("each clip is read on its own grid, its own size and its own plan matrix (§13.5 入点与出点, 输出档与放置)", () => {
  it("TF01 an encode chunk's target is its own clip's display size, never the output's: 160x96 for the small clip, 320x180 for the first", async () => {
    serve(plan(A, SMALL, CUT_CLIPS, CUT));
    await drive();
    const target = (k: number): { width: number; height: number } => recipeOf(requestOf(encId(k))).target as { width: number; height: number };
    expect([target(0), target(1)].map(({ width, height }) => ({ width, height }))).toEqual([{ width: 320, height: 180 }, { width: 320, height: 180 }]);
    expect({ width: target(2).width, height: target(2).height }).toEqual({ width: 160, height: 96 });
  });

  it("TF02 an encode chunk decodes its clip by its own plan's matrix, not the output's BT.709", async () => {
    serve(plan(A, SMALL, CUT_CLIPS, CUT));
    await drive();
    expect((recipeOf(requestOf(encId(0))).target as { colorMatrix: string }).colorMatrix).toBe("bt709");
    expect((recipeOf(requestOf(encId(2))).target as { colorMatrix: string }).colorMatrix).toBe("bt601");
  });

  it("TF03 a window chunk gives each clip its own plan's matrix and the rectangle it fits in on the output frame", async () => {
    serve(plan(A, SMALL, SMALL_FADE_CLIPS, SMALL_FADE));
    await drive();
    const recipe = recipeOf(requestOf(winId(0)));
    expect(recipe).toMatchObject({ kind: "transition_window", frames: { start: 84, end: 96 }, window: { startFrame: 84, frameCount: 12 } });
    // transitionFitRect: 320x180 fills the frame; 160x96 scales by 1.875 to 300x180, centred at x 10.
    expect(recipe.clips).toEqual([
      expect.objectContaining({ colorMatrix: "bt709", fit: { x: 0, y: 0, width: 320, height: 180 } }),
      expect.objectContaining({ colorMatrix: "bt601", fit: { x: 10, y: 0, width: 300, height: 180 } }),
    ]);
    // The small clip's encode chunk after the window is still targeted at its own size.
    expect(recipeOf(requestOf(encId(1))).target).toMatchObject({ width: 160, height: 96 });
  });

  it("TS01 a chunk of a 30 fps clip trimmed from its own grid frame 6 carries that clip's grid and its in frame 6 on that grid", async () => {
    serve(plan(A, FAST, FAST_CLIPS, FAST_CUT));
    await drive();
    expect(recipeOf(requestOf(encId(1)))).toMatchObject({ frames: { start: 96, end: 146 }, placement: { startFrame: 96, inFrame: 6 },
      grid: { fps: { numerator: 30, denominator: 1 }, frameCount: 120 } });
  });

  it("TS02 the stitch reads the trimmed clip's audio from the same in frame on its own grid", async () => {
    serve(plan(A, FAST, FAST_CLIPS, FAST_CUT));
    await drive();
    const recipe = recipeOf(stitchRequests()[0]!);
    expect((recipe.clips as { placement: unknown; grid: unknown }[])[1]).toMatchObject({ placement: { startFrame: 96, inFrame: 6 },
      grid: { fps: { numerator: 30, denominator: 1 } } });
  });
});

describe("a Cut (§5.4 派发: 转场选「直接切换」时不派 transition_window)", () => {
  it("TC01 sends no transition_window and nothing to the GL class; the stitch has no crossfade and an audio entry for both clips", async () => {
    serve(plan(A, SMALL, CUT_CLIPS, CUT));
    const completion = await drive();
    expect(chunkRequests().filter((request) => request.containerClass === "MiniToolContainerGl" || recipeOf(request).kind === "transition_window")).toEqual([]);
    expect(chunkRequests().map((request) => request.jobId).sort()).toEqual([encId(0), encId(1), encId(2)].sort());
    const request = stitchRequests()[0]!;
    const recipe = recipeOf(request);
    expect(recipe).toMatchObject({ kind: "stitch", crossfade: null, profile: PROFILE });
    const clips = recipe.clips as { inputId: string; audio: unknown }[];
    expect(clips.map((clip) => bound(request, clip.inputId))).toEqual([A.key, SMALL.key]);
    expect(clips.every((clip) => clip.audio === true)).toBe(true);
    expect(statuses(completion)).toEqual(["registered"]);
  });
});
