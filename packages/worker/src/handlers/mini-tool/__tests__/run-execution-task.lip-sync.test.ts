// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A planned lip-sync pickup end to end through the execution entry (inner#2047 execution design §13.4, §13.6, §10.2; §12.3,
 * §12.4; frames-split §7.19; restore DD worker rows `run-execution-task.ts` 把 video.lip-sync 分到…, test lip-sync-dispatch
 * LD01–LD04 and the gap rows `VideoModelTool`, 对口型失败映射 and 对口型 walk 的测试). It restores the old
 * lip-sync-dispatch.test.ts onto main's path: `runMiniToolExecutionTask` → `runMiniToolVideoTool` → `runMiniToolModelTool` →
 * the lip-sync walk, none of them mocked.
 *
 * - A pickup whose every step is done stages the stitch, writes the commit point, registers through
 *   `registerReportedOutputs` and commits completed once.
 * - The first final failure commits every output failed with one `{code, message, step}`, `message` a task row code; every
 *   unresolved model step is abandoned before that commit. For a lip-sync run only `tracking_output_mismatch` maps to
 *   `tool_failed`; `internal`, `no_audio_track`, and the staged report refusals `over_cap` and `empty` keep their own codes
 *   (§12.3 row 8), and a person with no face is `lipsync_no_face` naming the person by detection number (§13.6).
 * - A pickup whose steps still run moves the job back to the delayed queue and commits nothing.
 * - With the anchor on grid frame 0 the forward tracking clip is the preparation clip itself: no `prepare:fwd` (and, the
 *   anchor being the range's start, no `prepare:rev`) job runs, and each person's one SAM3 track reads the preparation (§10.2).
 *
 * Mocked: the SQL lifecycle, the deadline, the lock, the completion owner, the run end, the registration past the commit
 * point and the container and model step boundaries (`advanceAttempts`, `advanceClip`, `advanceChunks`, `advanceStaged`,
 * `advanceGenerate`), which answer as the real ones do (`UNOPENED` for unopened work while `open` is false, `StillRunning`
 * while running). The frozen plan's shape follows run-model-tools.lip-sync.test.ts.
 */
import fc from "fast-check";
import { DelayedError, type Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import type { MiniToolExecutionCompletion, MiniToolExecutionJob } from "@breatic/domain";
import { readTaskFailure } from "@breatic/shared";
import { UNOPENED } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { frozenVersion } from "./frozen-presentation.js";
import { runMiniToolExecutionTask } from "../run-execution-task.js";

const h = vi.hoisted(() => ({ start: vi.fn(), mark: vi.fn(), deadline: vi.fn(), finish: vi.fn(), register: vi.fn(), terminal: vi.fn(), abandon: vi.fn(),
  attempts: vi.fn(), clip: vi.fn(), chunks: vi.fn(), staged: vi.fn(), generate: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: h.logger as unknown as typeof actual.logger, getStreamRedis: () => ({}),
    getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://assets.test.invalid/${key}` }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual,
    runningSlotService: { ...actual.runningSlotService, startWithinLimit: async () => ({ outcome: "started", started: new Date(), publishFailures: [] }) },
    miniToolExecutionService: { ...actual.miniToolExecutionService, startMiniToolExecution: h.start, markMiniToolExecutionCommitPoint: h.mark } };
});
vi.mock("@worker/handlers/task-deadline.js", () => ({ taskDeadline: h.deadline }));
vi.mock("@worker/handlers/mini-tool/run-video-tool.js", async (original) => ({ ...await original<Record<string, unknown>>(), registerReportedOutputs: h.register }));
vi.mock("@worker/handlers/mini-tool/execution-completion.js", () => ({ finishMiniToolExecutionAndNotify: h.finish }));
vi.mock("@worker/handlers/mini-tool/run-end.js", () => ({ abandonUnresolvedModelSteps: h.abandon }));
vi.mock("@worker/handlers/dispatch.js", () => ({ isTerminalAttempt: h.terminal, verifyJobLockOwnership: async () => true }));
vi.mock("@worker/handlers/mini-tool/container-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(),
  advanceAttempts: h.attempts, advanceClip: h.clip, advanceChunks: h.chunks, advanceStaged: h.staged }));
vi.mock("@worker/handlers/mini-tool/model-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceGenerate: h.generate }));

const TASK = "10000000-0000-4000-8000-000000000301";
const PROJECT = "20000000-0000-4000-8000-000000000301";
const USER = "30000000-0000-4000-8000-000000000301";
const NODE = "50000000-0000-4000-8000-000000000301";
const LIPSYNC = "sync-lipsync-3";
const TRACKER = "sam3-video-rle";
const REGISTERED = { status: "registered", assetId: "90000000-0000-4000-8000-000000000301" };

/** A step as the mocks tell it apart: its kind and, for a person's step, the person's index. */
interface StepId { kind: string; person: number | null; chunk?: number }
/** How a mocked step answers: done, still running, never opened yet, or failed for good with a reason. */
type Outcome = "done" | "running" | "unsubmitted" | { failed: string };

let script: (step: StepId) => Outcome;
/** The keys the run's own model-input preparation returned. */
let preparedKeys: string[];
/** Every model step the walk asked about, with its planned call. */
let asked: { model: string; itemIndex: number; input: () => Promise<{ params: Record<string, unknown> }> }[];

/**
 * The frozen lip-sync run of run-model-tools.lip-sync.test.ts: a 96-frame 25 fps source, two people (detection numbers 1
 * and 3) on one anchor, SAM3 on our wavespeed key, the lip-sync model on the payer's fal key.
 * @param anchorFrame - The people analysis's anchor, a grid frame.
 * @returns The plan.
 */
function lipSync(anchorFrame = 40): Record<string, unknown> {
  const version = frozenVersion();
  const people = [
    { personId: "person-a", detectionNumber: 1, anchor: { frameIndex: anchorFrame }, anchorFaceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
    { personId: "person-b", detectionNumber: 3, anchor: { frameIndex: anchorFrame }, anchorFaceBox: { x: 0.6, y: 0.1, width: 0.2, height: 0.2 } },
  ];
  return {
    schemaVersion: 1, tool: "video.lip-sync", taskId: TASK, projectId: PROJECT, spaceId: "40000000-0000-4000-8000-000000000301", sourceKey: "video/source.mp4",
    planFingerprint: "d".repeat(64), outputs: [{ outputIndex: 0, nodeId: NODE, recipe: { kind: "lip-sync" } }],
    presentationRef: { source: { toolInputId: version.toolInputId, planSha256: version.planSha256 } }, presentations: { source: version }, versionIds: { source: version.versionId },
    model: LIPSYNC, tracking: { model: TRACKER },
    modelKeys: {
      [TRACKER]: { keyId: null, route: { mode: "upstream", upstream: "wavespeed" } },
      [LIPSYNC]: { keyId: "60000000-0000-4000-8000-000000000301", route: { mode: "upstream", upstream: "fal" } },
    },
    persons: people,
    dialogues: [
      { dialogueId: "d1", personId: "person-a", storageKey: "audio/a.m4a", startTime: { numerator: 0, denominator: 1 }, duration: 2 },
      { dialogueId: "d2", personId: "person-b", storageKey: "audio/b.m4a", startTime: { numerator: 1, denominator: 1 }, duration: 2 },
    ],
    timeline: { duration: { numerator: 96, denominator: 25 }, mode: "cut_off" }, usedRange: { start: 0, end: 96 }, cropSize: 512, faceProfile: {},
    layout: { preparation: [{ start: 0, end: 96 }],
      tracking: anchorFrame === 0 ? { forward: [{ start: 0, end: 96 }], reverse: [] } : { forward: [{ start: anchorFrame, end: 96 }], reverse: [{ start: 0, end: anchorFrame + 1 }] },
      composite: [{ start: 0, end: 48 }, { start: 48, end: 96 }] },
    container: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 1, analysisStdoutBytes: 1, stderrTailBytes: 1 }, chunkRetries: 1,
      encode: { crf: 18, preset: "fast" }, rawDiskBytes: 1_000_000_000 },
    credits: 10, chargeTo: "user",
  };
}

/**
 * The record and plan the pickup starts from.
 * @param plan - The frozen run.
 */
function startFrom(plan: Record<string, unknown> = lipSync()): void {
  h.start.mockResolvedValue({ task: { userId: USER, createdAt: new Date(), startedAt: new Date(), keyId: "60000000-0000-4000-8000-000000000301" }, execution: plan,
    record: { status: "running", resultVersion: 0, outputs: [{ outputIndex: 0, nodeId: NODE, recipe: { kind: "lip-sync" }, result: null }] } });
}

/**
 * A queue delivery of the accepted run.
 * @returns The job.
 */
function job(): Job<MiniToolExecutionJob> {
  return { id: TASK, data: { taskId: TASK, source: "mini_tool", executionKind: "planned" }, attemptsMade: 0, stalledCounter: 0, moveToDelayed: vi.fn() } as unknown as Job<MiniToolExecutionJob>;
}

/**
 * One pickup; a wait ends in the delayed queue.
 * @param delivery - The job.
 * @returns What the entry returned, or the DelayedError it threw.
 */
async function pickup(delivery: Job<MiniToolExecutionJob> = job()): Promise<unknown> {
  try { return await runMiniToolExecutionTask(delivery, "token"); } catch (error) { if (error instanceof DelayedError) return error; throw error; }
}

/**
 * The completion the pickup committed.
 * @returns It.
 */
function committed(): MiniToolExecutionCompletion {
  expect(h.finish).toHaveBeenCalledTimes(1);
  return h.finish.mock.calls[0]![1] as MiniToolExecutionCompletion;
}

/**
 * A container step's identity from its step key.
 * @param stepKey - The key, without the task id and attempt.
 * @returns Its identity.
 */
function containerStep(stepKey: string): StepId {
  const person = /^(track_join|faces|clip|stem):(.+)$/.exec(stepKey);
  if (person !== null) {
    const suffix = person[2]!;
    const index = suffix === "person-a" ? 0 : suffix === "person-b" ? 1 : /^\d+$/.test(suffix) ? Number(suffix) : null;
    return { kind: person[1]!, person: index };
  }
  const chunk = /^composite:(\d+)$/.exec(stepKey);
  if (chunk !== null) return { kind: "composite", person: null, chunk: Number(chunk[1]) };
  if (stepKey === "prepare:fwd" || stepKey === "prepare:rev" || stepKey === "stitch") return { kind: stepKey, person: null };
  if (stepKey === "prepare" || stepKey.startsWith("prep")) return { kind: "prepare", person: null };
  return { kind: stepKey, person: null };
}

/**
 * The step key a job id carries.
 * @param jobId - `${taskId}:<stepKey>:a<n>`.
 * @returns The step key.
 */
function keyOfJob(jobId: string): string {
  return jobId.slice(`${TASK}:`.length).replace(/:a\d+$/, "");
}

/**
 * Answer one step as the script says.
 * @param step - The step.
 * @param open - Whether new work may start.
 * @param done - Its done value.
 * @returns The value.
 */
function answer<T>(step: StepId, open: boolean, done: T): T | { failed: string } | typeof UNOPENED {
  const outcome = script(step);
  if (outcome === "unsubmitted") {
    if (!open) return UNOPENED;
    throw new StillRunning(Date.now() + 5000);
  }
  if (outcome === "running") throw new StillRunning(Date.now() + 5000);
  if (outcome === "done") return done;
  return outcome;
}

/**
 * A model step's identity: a SAM3 track of person ⌊i/2⌋, or a person's lip-sync generation.
 * @param planned - The step.
 * @param planned.model - Its model.
 * @param planned.itemIndex - Its item.
 * @returns Its identity.
 */
function modelStep(planned: { model: string; itemIndex: number }): StepId {
  return planned.model === TRACKER
    ? { kind: planned.itemIndex % 2 === 0 ? "track:fwd" : "track:rev", person: Math.floor(planned.itemIndex / 2) }
    : { kind: "generate", person: planned.itemIndex };
}

/** Install the step boundaries' answers. */
function installSteps(): void {
  h.attempts.mockImplementation(async (_run: unknown, planned: { jobId: (attempt: number) => string }, _deadline: number, open: boolean) => {
    const key = keyOfJob(planned.jobId(1));
    const step = containerStep(key);
    const ended = answer(step, open, { key: `work/${key}.mp4` });
    if (step.kind === "prepare" && typeof ended === "object" && ended !== null && "key" in ended) preparedKeys.push(ended.key);
    return ended;
  });
  h.clip.mockImplementation(async (_run: unknown, planned: { stepKey: string }, _deadline: number, open: boolean) =>
    answer(containerStep(planned.stepKey), open, { key: `work/${planned.stepKey}.mp4` }));
  h.chunks.mockImplementation(async (_run: unknown, chunks: { jobId: (attempt: number) => string }[], _deadline: number, open: boolean) => {
    const steps = chunks.map((chunk) => containerStep(keyOfJob(chunk.jobId(1))));
    const outcomes = steps.map((step) => script(step));
    const failed = outcomes.find((outcome): outcome is { failed: string } => typeof outcome === "object");
    if (failed !== undefined) return failed;
    if (outcomes.includes("unsubmitted") && !open) return UNOPENED;
    if (outcomes.some((outcome) => outcome !== "done")) throw new StillRunning(Date.now() + 5000);
    const keys = steps.map((step, at) => `work/${step.kind}-${step.chunk ?? at}.mp4`);
    if (steps.every((step) => step.kind === "prepare")) preparedKeys.push(...keys);
    return { keys };
  });
  h.staged.mockImplementation(async (_run: unknown, planned: { stepKey: string }, _user: string, _deadline: number, open: boolean) =>
    answer(containerStep(planned.stepKey), open, { reported: true as const }));
  h.generate.mockImplementation(async (_run: unknown, planned: { model: string; itemIndex: number; input: () => Promise<{ params: Record<string, unknown> }> }, _user: string, _deadline: number, open: boolean) => {
    asked.push(planned);
    const step = modelStep(planned);
    const outcome = script(step);
    if (typeof outcome === "object") return { failed: "failed", message: "tool_failed" };
    return answer(step, open, { key: `generate:${planned.itemIndex}:${step.kind}` });
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  script = () => "done"; preparedKeys = []; asked = [];
  startFrom();
  h.deadline.mockResolvedValue(Date.now() + 3_600_000);
  h.terminal.mockReturnValue(false);
  h.abandon.mockResolvedValue(undefined);
  h.mark.mockResolvedValue({ state: "committed", record: { status: "running", resultVersion: 1, commitPoint: "2026-11-30T08:00:00.000Z" } });
  h.register.mockResolvedValue(new Map([[0, REGISTERED]]));
  h.finish.mockResolvedValue({ record: { status: "completed" } });
  installSteps();
});
afterEach(() => vi.restoreAllMocks());

describe("a planned lip-sync pickup reaches the lip-sync walk and commits once (restore DD LD01–LD04 on main's path)", () => {
  it("LD01 every step done: the walk asks both models, stages the stitch, then commit point, one registration and one completed commit", async () => {
    expect(await pickup()).toEqual({ runId: TASK, status: "completed" });
    expect(asked.some((step) => step.model === TRACKER)).toBe(true);
    expect(asked.some((step) => step.model === LIPSYNC)).toBe(true);
    expect(h.staged).toHaveBeenCalled();
    expect(h.mark).toHaveBeenCalledExactlyOnceWith(TASK);
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(h.register.mock.calls[0]![0]).toMatchObject({ tool: "video.lip-sync", taskId: TASK });
    expect(h.mark.mock.invocationCallOrder[0]).toBeLessThan(h.register.mock.invocationCallOrder[0]!);
    const completion = committed();
    expect(completion.error).toBeNull();
    expect(completion.outputs).toEqual([expect.objectContaining({ outputIndex: 0, nodeId: NODE, result: REGISTERED })]);
    expect(h.abandon).not.toHaveBeenCalled();
  });

  it("LD02 a person with no face fails every output once with lipsync_no_face naming that person; unresolved model steps are abandoned first", async () => {
    script = (step) => (step.kind === "faces" && step.person === 1 ? { failed: "no_face" } : "done");
    h.finish.mockResolvedValue({ record: { status: "failed" } });
    expect(await pickup()).toEqual({ runId: TASK, status: "failed" });
    const completion = committed();
    const error = completion.error as { code: string; message: string; step: string };
    expect(error.code).toBe("mini_tool_failed");
    expect(readTaskFailure(error.message).reason).toBe("lipsync_no_face");
    // Person-b's detection number, never its position in the run.
    expect(Object.entries(readTaskFailure(error.message)).filter(([key]) => key !== "reason").map(([, value]) => value)).toEqual([3]);
    expect(error.step).toBe("faces");
    expect(completion.outputs.map((output) => output.result)).toEqual([{ status: "failed", error }]);
    expect(h.mark).not.toHaveBeenCalled(); expect(h.register).not.toHaveBeenCalled();
    expect(h.abandon).toHaveBeenCalledExactlyOnceWith(TASK, "failed");
    expect(h.abandon.mock.invocationCallOrder[0]).toBeLessThan(h.finish.mock.invocationCallOrder[0]!);
  });

  it("LD03 steps still running: the job goes back to the delayed queue, nothing is committed and no commit point is written", async () => {
    script = (step) => (step.kind === "generate" ? "running" : "done");
    const delivery = job();
    expect(await pickup(delivery)).toBeInstanceOf(DelayedError);
    expect(delivery.moveToDelayed).toHaveBeenCalledTimes(1);
    expect(h.finish).not.toHaveBeenCalled(); expect(h.mark).not.toHaveBeenCalled(); expect(h.abandon).not.toHaveBeenCalled();
  });

  it("LD04 a pickup that finds the commit point registers without walking again", async () => {
    h.start.mockResolvedValue({ task: { userId: USER, createdAt: new Date(), startedAt: new Date() }, execution: lipSync(),
      record: { status: "running", resultVersion: 1, commitPoint: "2026-11-30T08:00:00.000Z", outputs: [{ outputIndex: 0, nodeId: NODE, recipe: { kind: "lip-sync" }, result: null }] } });
    expect(await pickup()).toEqual({ runId: TASK, status: "completed" });
    expect(asked).toEqual([]); expect(h.attempts).not.toHaveBeenCalled();
    expect(committed().outputs.map((output) => output.result)).toEqual([REGISTERED]);
  });
});

// Decision after the first wave (§12.3 row 8 for lip-sync): only tracking_output_mismatch maps to tool_failed; internal,
// no_audio_track, over_cap and empty keep their own codes.
describe("a lip-sync step's container reason as the committed task row code (§12.3 row 8; §13.6)", () => {
  it.each([
    ["track_join", "tracking_output_mismatch", "tool_failed"],
    ["faces", "tracking_output_mismatch", "tool_failed"],
    ["clip", "internal", "internal"],
    ["stem", "no_audio_track", "no_audio_track"],
    ["composite", "internal", "internal"],
    ["stitch", "over_cap", "over_cap"],
    ["stitch", "empty", "empty"],
    ["clip", "tool_failed", "tool_failed"],
  ] as const)("a %s that failed for good with %s commits %s", async (kind, reason, code) => {
    script = (step) => (step.kind === kind && (step.person === null || step.person === 0) ? { failed: reason } : "done");
    h.finish.mockResolvedValue({ record: { status: "failed" } });
    await pickup();
    const error = committed().error as { code: string; message: string };
    expect(error.code).toBe("mini_tool_failed");
    expect(readTaskFailure(error.message).reason).toBe(code);
  });

  it("property: whatever step fails and why, every output carries the one error, no commit point is written and the model steps are abandoned before the commit", async () => {
    const kinds = ["prepare", "track_join", "faces", "clip", "stem", "composite", "stitch"] as const;
    const reasons = ["tool_failed", "internal", "no_audio_track", "tracking_output_mismatch", "no_face", "empty_foreground"] as const;
    await fc.assert(fc.asyncProperty(fc.constantFrom(...kinds), fc.constantFrom(...reasons), fc.constantFrom(0, 1), async (kind, reason, person) => {
      vi.clearAllMocks(); preparedKeys = []; asked = [];
      startFrom(); h.deadline.mockResolvedValue(Date.now() + 3_600_000); h.terminal.mockReturnValue(false); h.abandon.mockResolvedValue(undefined);
      h.finish.mockResolvedValue({ record: { status: "failed" } });
      script = (step) => (step.kind === kind && (step.person === null || step.person === person) ? { failed: reason } : "done");
      await pickup();
      const completion = committed();
      expect(completion.error).not.toBeNull();
      expect(completion.outputs.every((output) => JSON.stringify(output.result) === JSON.stringify({ status: "failed", error: completion.error }))).toBe(true);
      expect(typeof readTaskFailure((completion.error as { message: string }).message).reason).toBe("string");
      expect(h.mark).not.toHaveBeenCalled(); expect(h.register).not.toHaveBeenCalled();
      expect(h.abandon).toHaveBeenCalledWith(TASK, "failed");
      expect(h.abandon.mock.invocationCallOrder[0]).toBeLessThan(h.finish.mock.invocationCallOrder[0]!);
    }), { numRuns: 40 });
  });
});

// Decision after the first wave (§10.2 对口型段): a = 0 → the forward segment is the preparation clip; no separate prepare:fwd job.
describe("the anchor on grid frame 0 (§10.2: a=0 时正向段就是现有准备片段，不另起作业)", () => {
  beforeEach(() => { startFrom(lipSync(0)); });

  it("AZ01 no prepare:fwd or prepare:rev job runs; each person has one forward SAM3 track and no reverse one", async () => {
    expect(await pickup()).toEqual({ runId: TASK, status: "completed" });
    const clipKeys = h.clip.mock.calls.map((call) => (call[1] as { stepKey: string }).stepKey);
    const jobKeys = h.attempts.mock.calls.map((call) => keyOfJob((call[1] as { jobId: (attempt: number) => string }).jobId(1)));
    expect([...clipKeys, ...jobKeys].filter((key) => key === "prepare:fwd" || key === "prepare:rev")).toEqual([]);
    expect([...new Set(asked.filter((step) => step.model === TRACKER).map((step) => step.itemIndex))].sort()).toEqual([0, 2]);
  });

  it("AZ02 each person's forward SAM3 track reads the run's own preparation clip", async () => {
    await pickup();
    expect(preparedKeys.length).toBeGreaterThan(0);
    const prepared = preparedKeys.map((key) => `https://assets.test.invalid/${key}`);
    for (const step of asked.filter((entry) => entry.model === TRACKER)) {
      const { params } = await step.input();
      expect(prepared).toContain(params.video);
    }
  });

  it("AZ03 a person's SAM3 track opens once the preparation ended, without waiting on any tracking-clip job", async () => {
    script = (step) => (step.kind === "track:fwd" ? "unsubmitted" : step.kind === "prepare" ? "done" : "unsubmitted");
    await pickup();
    expect(h.clip).not.toHaveBeenCalled();
    expect(h.generate.mock.calls.filter((call) => call[4] === true && (call[1] as { model: string }).model === TRACKER)).not.toEqual([]);
  });
});
