// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lip-sync run on the frame grid (inner#2047 execution design §13.4, §13.6; §12.4 "暂存后统一登记", "首个失败之后",
 * "等待"; frames-split §7.19; restore DD worker rows for `runMiniToolLipSync`, `PERSON_STAGES` and the walk, failure-mapping
 * and waiting gaps). It restores the old `run-lip-sync.test.ts` LR01–LR04 onto main's walk.
 *
 * `runMiniToolModelTool` walks a lip-sync run like an erase: each pickup walks once reading only what is opened (`open`
 * false) and, when that walk would open new work and nothing failed, walks again opening it. The stages run for every person
 * side by side: the run's model-input preparation and the shared tracking clips (`prepare:fwd`, `prepare:rev` through
 * `advanceClip`, shared by every person), then, only once all of those ended, each person's two SAM3 tracks (`itemIndex` 2p and
 * 2p+1), then each person's `track_join:<p>`, `faces:<p>`, `clip:<p>` and `stem:<p>` container jobs and the person's
 * lip-sync `generate` step (`itemIndex` p), then the composite chunks and one staged `stitch`. The stitch is staged through
 * `advanceStaged`, so the pickup reports and registers nothing; the commit point registers it.
 *
 * The first final failure fails the run with one task row code: a person whose faces or track join found no face is
 * `lipsync_no_face` naming that person by its frozen detection number (the smallest when several fail in one stage), any
 * other container reason `tool_failed`.
 *
 * The container steps (`advanceAttempts`, `advanceClip`, `advanceChunks`, `advanceStaged`) and the model step
 * (`advanceGenerate`) are mocked; a mock answers `UNOPENED` for work no row holds yet when `open` is false, as the real steps
 * do. Each step is told apart by the step key its job id carries (`${taskId}:<stepKey>:a<n>`) or, for a model step, by its
 * model and item index. A person step's key ends with the person, as its index or its id.
 *
 * The frozen plan's field names for what is new on main (the per-model key and route pair, `modelKeys`) are chosen here;
 * §13.4 names the pair, not the field.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import { readTaskFailure } from "@breatic/shared";
import { miniToolById } from "@breatic/shared/mini-tools";
import { UNOPENED } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { frozenVersion } from "./frozen-presentation.js";

const h = vi.hoisted(() => ({ attempts: vi.fn(), clip: vi.fn(), chunks: vi.fn(), staged: vi.fn(), generate: vi.fn(), register: vi.fn() }));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://assets.test.invalid/${key}` }) };
});
vi.mock("@worker/handlers/mini-tool/container-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(),
  advanceAttempts: h.attempts, advanceClip: h.clip, advanceChunks: h.chunks, advanceStaged: h.staged }));
vi.mock("@worker/handlers/mini-tool/model-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(), advanceGenerate: h.generate }));
vi.mock("@worker/handlers/mini-tool/registered-plan-job.js", async (original) => ({ ...await original<Record<string, unknown>>(), registerMiniToolPlanJobOutputs: h.register }));

import { runMiniToolModelTool } from "@worker/handlers/mini-tool/run-model-tools.js";

type Execution = Parameters<typeof runMiniToolModelTool>[0];

const TASK = "10000000-0000-4000-8000-000000000201";
const PROJECT = "20000000-0000-4000-8000-000000000201";
const USER = "30000000-0000-4000-8000-000000000201";
// The task row's key, shown on the task row only (§13.4): a lip-sync step never sends, looks up or records on it.
const TASK_KEY = "70000000-0000-4000-8000-000000000201";
const LIPSYNC = "sync-lipsync-3";
const TRACKER = "sam3-video-rle";
const DEADLINE = Date.now() + 3_600_000;
// Two people; the second's detection number is 3, its place in the people analysis's result, so "Person N" is never the
// person's position in the run.
const PEOPLE = [
  { personId: "person-a", detectionNumber: 1, anchor: { frameIndex: 40 }, anchorFaceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
  { personId: "person-b", detectionNumber: 3, anchor: { frameIndex: 40 }, anchorFaceBox: { x: 0.6, y: 0.1, width: 0.2, height: 0.2 } },
];

/**
 * The frozen lip-sync run: a 96-frame 25 fps source, two people anchored on frame 40 (so both tracking clips exist), one
 * preparation job, two composite chunks; SAM3 on our wavespeed key, the lip-sync model on the payer's fal key.
 * @returns The plan.
 */
function lipSync(): Execution {
  const version = frozenVersion();
  return {
    schemaVersion: 1, tool: "video.lip-sync", taskId: TASK, projectId: PROJECT, spaceId: "40000000-0000-4000-8000-000000000201", sourceKey: "video/source.mp4",
    planFingerprint: "d".repeat(64), outputs: [{ outputIndex: 0, nodeId: "50000000-0000-4000-8000-000000000201", recipe: { kind: "lip-sync" } }],
    presentationRef: { source: { toolInputId: version.toolInputId, planSha256: version.planSha256 } }, presentations: { source: version }, versionIds: { source: version.versionId },
    model: LIPSYNC, tracking: { model: TRACKER },
    modelKeys: {
      [TRACKER]: { keyId: null, route: { mode: "upstream", upstream: "wavespeed" } },
      [LIPSYNC]: { keyId: "60000000-0000-4000-8000-000000000201", route: { mode: "upstream", upstream: "fal" } },
    },
    persons: PEOPLE,
    dialogues: [
      { dialogueId: "d1", personId: "person-a", storageKey: "audio/a.m4a", startTime: { numerator: 0, denominator: 1 }, duration: 2 },
      { dialogueId: "d2", personId: "person-b", storageKey: "audio/b.m4a", startTime: { numerator: 1, denominator: 1 }, duration: 2 },
    ],
    timeline: { duration: { numerator: 96, denominator: 25 }, mode: "cut_off" }, usedRange: { start: 0, end: 96 }, cropSize: 512, faceProfile: {},
    layout: { preparation: [{ start: 0, end: 96 }], tracking: { forward: [{ start: 40, end: 96 }], reverse: [{ start: 0, end: 41 }] }, composite: [{ start: 0, end: 48 }, { start: 48, end: 96 }] },
    container: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 1, analysisStdoutBytes: 1, stderrTailBytes: 1 }, chunkRetries: 1,
      encode: { crf: 18, preset: "fast" }, rawDiskBytes: 1_000_000_000 },
    credits: 10, chargeTo: "user",
  } as unknown as Execution;
}

/** How a mocked step answers: done, still running, never opened yet, or failed for good with a reason. */
type Outcome = "done" | "running" | "unsubmitted" | { failed: string };
/** A step as the mocks tell it apart: its kind and, for a person's step, the person's index. */
interface StepId { kind: string; person: number | null; chunk?: number }

let script: (step: StepId) => Outcome;
/** Every step whose new work a pickup opened (a job submitted, a ticket sent), in order. */
let opened: StepId[];

/**
 * The person a step key's suffix names, by index or by id.
 * @param suffix - The suffix.
 * @returns The person's index, or null.
 */
function personOf(suffix: string): number | null {
  const byId = PEOPLE.findIndex((person) => person.personId === suffix);
  if (byId >= 0) return byId;
  return /^\d+$/.test(suffix) ? Number(suffix) : null;
}

/**
 * A container step's identity from its step key.
 * @param stepKey - The key, without the task id and attempt.
 * @returns Its identity.
 */
function containerStep(stepKey: string): StepId {
  const person = /^(track_join|faces|clip|stem):(.+)$/.exec(stepKey);
  if (person !== null) return { kind: person[1]!, person: personOf(person[2]!) };
  const chunk = /^composite:(\d+)$/.exec(stepKey);
  if (chunk !== null) return { kind: "composite", person: null, chunk: Number(chunk[1]) };
  if (stepKey === "prepare:fwd" || stepKey === "prepare:rev" || stepKey === "stitch") return { kind: stepKey, person: null };
  // The run's own model-input preparation: a keyed `prepare`, or §5.4 `prep` ids.
  if (stepKey === "prepare" || stepKey.startsWith("prep:")) return { kind: "prepare", person: null };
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
 * Answer one step as the script says, as the real step answers: `UNOPENED` for unopened work while `open` is false,
 * `StillRunning` while it runs.
 * @param step - The step.
 * @param open - Whether new work may start.
 * @param done - Its done value.
 * @returns The value.
 */
function answer<T>(step: StepId, open: boolean, done: T): T | { failed: string } | typeof UNOPENED {
  const outcome = script(step);
  if (outcome === "unsubmitted") {
    if (!open) return UNOPENED;
    opened.push(step);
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

/**
 * The calls a mock received with `open` true.
 * @param mock - The mock.
 * @param at - Where its `open` argument is.
 * @returns Them.
 */
function openCalls(mock: ReturnType<typeof vi.fn>, at: number): unknown[][] {
  return mock.mock.calls.filter((call) => call[at] === true);
}

/**
 * The person number a stored task row code names, whatever field carries it.
 * @param message - The stored code.
 * @returns The numbers it holds.
 */
function numbersIn(message: string): unknown[] {
  return Object.entries(readTaskFailure(message)).filter(([key]) => key !== "reason").map(([, value]) => value);
}

beforeEach(() => {
  vi.resetAllMocks();
  opened = [];
  script = () => "done";
  h.attempts.mockImplementation(async (_run: unknown, planned: { jobId: (attempt: number) => string }, _deadline: number, open: boolean) => {
    const key = keyOfJob(planned.jobId(1));
    return answer(containerStep(key), open, { key: `work/${key}.mp4` });
  });
  h.clip.mockImplementation(async (_run: unknown, planned: { stepKey: string }, _deadline: number, open: boolean) =>
    answer(containerStep(planned.stepKey), open, { key: `work/${planned.stepKey}.mp4` }));
  h.chunks.mockImplementation(async (_run: unknown, chunks: { jobId: (attempt: number) => string }[], _deadline: number, open: boolean) => {
    const steps = chunks.map((chunk) => containerStep(keyOfJob(chunk.jobId(1))));
    const outcomes = steps.map((step) => script(step));
    const failed = outcomes.find((outcome): outcome is { failed: string } => typeof outcome === "object");
    if (failed !== undefined) return failed;
    if (outcomes.includes("unsubmitted") && !open) return UNOPENED;
    if (open) opened.push(...steps.filter((_step, at) => outcomes[at] === "unsubmitted"));
    if (outcomes.some((outcome) => outcome !== "done")) throw new StillRunning(Date.now() + 5000);
    return { keys: steps.map((step) => `work/composite-${step.chunk}.mp4`) };
  });
  h.staged.mockImplementation(async (_run: unknown, planned: { stepKey: string }, _user: string, _deadline: number, open: boolean) =>
    answer(containerStep(planned.stepKey), open, { reported: true as const }));
  h.generate.mockImplementation(async (_run: unknown, planned: { model: string; itemIndex: number }, _user: string, _deadline: number, open: boolean) => {
    const step = modelStep(planned);
    const outcome = script(step);
    if (typeof outcome === "object") return { failed: "failed", message: "tool_failed" };
    return answer(step, open, { key: `generate:${planned.itemIndex}:${step.kind}` });
  });
});

describe("a lip-sync pickup walks its stages twice: read first, then open (§13.4; §12.4 首个失败之后; frames-split §7.19)", () => {
  it("LW01 a run whose every step is done is reported: its stitch is staged, never registered in the pickup", async () => {
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(pickup.results.get(0)).toEqual({ status: "reported" });
    expect(pickup.waiting).toBe(false);
    expect(h.staged).toHaveBeenCalled();
    expect(h.register).not.toHaveBeenCalled();
  });

  it("LW02 the stitch is staged under the tool's output prefix, retiring the composite chunks it joins", async () => {
    await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const planned = h.staged.mock.calls[0]![1] as { stepKey: string; namePrefix: string; container: string; retire: string[] };
    expect(planned.stepKey).toBe("stitch");
    expect(typeof planned.namePrefix).toBe("string");
    expect(planned.namePrefix).toBe(miniToolById("video.lip-sync")?.outputs?.[0]?.namePrefix);
    expect(planned.container).toBe("mp4");
    expect(planned.retire).toEqual(["work/composite-0.mp4", "work/composite-1.mp4"]);
  });

  it("LW03 a fresh run opens nothing in its first walk and opens the preparation in the second", async () => {
    script = () => "unsubmitted";
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(pickup.waiting).toBe(true);
    expect(pickup.results.size).toBe(0);
    // The first walk read only: every advance it made had `open` false, and some answered UNOPENED.
    const first = [...h.attempts.mock.calls, ...h.clip.mock.calls].filter((call) => call[3] === false);
    expect(first.length).toBeGreaterThan(0);
    expect(opened.map((step) => step.kind)).toContain("prepare");
    expect(h.generate).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.anything(), true);
  });

  it("LW04 only the stitch left to open: the second walk opens it and nothing else", async () => {
    script = (step) => (step.kind === "stitch" ? "unsubmitted" : "done");
    await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(h.staged.mock.calls.map((call) => call[4])).toEqual([false, true]);
    expect(opened.map((step) => step.kind).filter((kind) => kind !== "stitch")).toEqual([]);
  });
});

describe("the shared tracking clips and the SAM3 wait (§13.4 跟踪 row; §12.4 等待 row; run-tracked-mask.ts)", () => {
  it("LW05 prepare:fwd and prepare:rev are advanced once each per walk for all people, never per person", async () => {
    await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const keys = h.clip.mock.calls.map((call) => (call[1] as { stepKey: string }).stepKey);
    expect(keys.filter((key) => key === "prepare:fwd")).toHaveLength(1);
    expect(keys.filter((key) => key === "prepare:rev")).toHaveLength(1);
    expect(h.clip.mock.calls.map((call) => (call[1] as { order: string }).order).sort()).toEqual(["forward", "reverse"]);
  });

  it.each(["prepare", "prepare:fwd", "prepare:rev"])("LW06 while %s still runs no SAM3 track is advanced and the pickup waits", async (running) => {
    script = (step) => (step.kind === running ? "running" : "done");
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(h.generate).not.toHaveBeenCalled();
    expect(pickup.waiting).toBe(true);
    expect(pickup.results.size).toBe(0);
  });

  it("LW07 each person's tracks are SAM3 steps at item 2p and 2p+1; each person's generation is the lip-sync model at item p", async () => {
    await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const asked = h.generate.mock.calls.map((call) => call[1] as { model: string; itemIndex: number });
    expect(asked.filter((step) => step.model === TRACKER).map((step) => step.itemIndex).sort()).toEqual([0, 1, 2, 3]);
    expect(asked.filter((step) => step.model === LIPSYNC).map((step) => step.itemIndex).sort()).toEqual([0, 1]);
    expect(asked.every((step) => step.model === TRACKER || step.model === LIPSYNC)).toBe(true);
  });

  it("LW08 a person's join, faces, clip and stem are each that person's own container step", async () => {
    await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const steps = h.attempts.mock.calls.map((call) => containerStep(keyOfJob((call[1] as { jobId: (attempt: number) => string }).jobId(1))));
    for (const kind of ["track_join", "faces", "clip", "stem"]) {
      expect(steps.filter((step) => step.kind === kind).map((step) => step.person).sort(), kind).toEqual([0, 1]);
    }
  });

  it("LW09 the composite waits for every person's generation", async () => {
    script = (step) => (step.kind === "generate" && step.person === 1 ? "running" : "done");
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(h.chunks).not.toHaveBeenCalled();
    expect(h.staged).not.toHaveBeenCalled();
    expect(pickup.waiting).toBe(true);
  });
});

describe("the first final failure fails the run with one sentence naming the person (§13.6; restore DD LR01–LR04)", () => {
  it("LR01 a person with no face fails the run lipsync_no_face naming that person; no other person's generation opens", async () => {
    script = (step) => {
      if (step.kind === "faces" && step.person === 1) return { failed: "no_face" };
      if (step.kind === "generate") return "unsubmitted";
      return "done";
    };
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const result = pickup.results.get(0) as { status: string; error: { code: string; message: string; step: string } };
    expect(result.status).toBe("failed");
    expect(result.error.code).toBe("mini_tool_failed");
    expect(readTaskFailure(result.error.message).reason).toBe("lipsync_no_face");
    // Person-b's detection number, never its position in the run.
    expect(numbersIn(result.error.message)).toEqual([3]);
    expect(openCalls(h.generate, 4)).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("LR04 a track join that found no tracked foreground fails the run lipsync_no_face naming that person", async () => {
    script = (step) => (step.kind === "track_join" && step.person === 0 ? { failed: "empty_foreground" } : "done");
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const error = (pickup.results.get(0) as { error: { message: string } }).error;
    expect(readTaskFailure(error.message).reason).toBe("lipsync_no_face");
    expect(numbersIn(error.message)).toEqual([1]);
  });

  it("LR06 two people with no face in the same stage: the sentence names the smallest detection number", async () => {
    script = (step) => (step.kind === "faces" ? { failed: "no_face" } : "done");
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const error = (pickup.results.get(0) as { error: { message: string } }).error;
    expect(readTaskFailure(error.message).reason).toBe("lipsync_no_face");
    expect(numbersIn(error.message)).toEqual([1]);
  });

  it.each([
    ["track_join", { failed: "tracking_output_mismatch" }],
    ["clip", { failed: "tool_failed" }],
    ["stem", { failed: "tool_failed" }],
    ["composite", { failed: "tool_failed" }],
    ["stitch", { failed: "tool_failed" }],
    ["prepare:rev", { failed: "tool_failed" }],
  ] as const)("LR02 a %s that failed for good fails the run tool_failed", async (kind, failed) => {
    script = (step) => (step.kind === kind ? failed : "done");
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    const result = pickup.results.get(0) as { status: string; error: { code: string; message: string } };
    expect(result.status).toBe("failed");
    expect(result.error.code).toBe("mini_tool_failed");
    expect(readTaskFailure(result.error.message).reason).toBe("tool_failed");
  });

  it("LR03 a person's generation stored failed fails the run with the code it stored, the other person's steps all read", async () => {
    script = (step) => (step.kind === "generate" && step.person === 1 ? { failed: "failed" } : "done");
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(pickup.results.get(0)).toMatchObject({ status: "failed", error: { code: "mini_tool_failed", message: "tool_failed" } });
    expect(h.generate.mock.calls.map((call) => modelStep(call[1] as { model: string; itemIndex: number })))
      .toEqual(expect.arrayContaining([{ kind: "generate", person: 0 }, { kind: "generate", person: 1 }]));
    expect(h.chunks).not.toHaveBeenCalled();
  });

  it("LR07 a failure read in the first walk opens nothing in that pickup, though other work is unopened", async () => {
    script = (step) => {
      if (step.kind === "track_join" && step.person === 0) return { failed: "empty_foreground" };
      if (step.person === 1) return "unsubmitted";
      return "done";
    };
    await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(opened).toEqual([]);
    expect([...h.attempts.mock.calls, ...h.clip.mock.calls].filter((call) => call[3] === true)).toEqual([]);
    expect(openCalls(h.generate, 4)).toEqual([]);
  });

  it("LR08 a step expired at the deadline ends the run expired", async () => {
    script = (step) => (step.kind === "clip" && step.person === 0 ? { failed: "expired" } : "done");
    h.attempts.mockImplementation(async (_run: unknown, planned: { jobId: (attempt: number) => string }, _deadline: number, open: boolean) => {
      const step = containerStep(keyOfJob(planned.jobId(1)));
      const ended = answer(step, open, { key: "work/x.mp4" });
      return typeof ended === "object" && "failed" in ended && ended.failed === "expired" ? { failed: "expired", expired: true } : ended;
    });
    const pickup = await runMiniToolModelTool(lipSync(), USER, DEADLINE, TASK_KEY);
    expect(pickup.results.get(0)).toEqual({ status: "failed", error: { code: "expired", message: "expired", step: "expired" } });
  });
});
