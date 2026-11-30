// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A lip-sync run calls two models, each on its own frozen key and route (inner#2047 execution design §13.4 "两个模型的付款人
 * key" row, §13.6, §13.8 worker row; restore DD worker gaps "付款人 key" and "`failureMessage` 按步骤与人物取任务行 code").
 *
 * Admission resolved a key per model and froze, per model, the pair "key row + route" the model's own key gives through
 * `miniToolRunRoute`: SAM3 is bound only on wavespeed, while the lip-sync model may run on the payer's fal key. Every model
 * step therefore reads its own model's pair from the frozen plan when it sends (`keysById` of that row for `runMedia`, the
 * route, the clone owner), never the task row's `keyId`, which is shown on the task row only. A step on our keys reads no
 * key at all.
 *
 * A model step that ends failed stores the task row code of its own step and person: the lip-sync model refusing a
 * person's input is `lipsync_rejected` naming that person's detection number; the tracker refusing is `tool_failed`.
 *
 * The container steps are mocked done; the model steps (`advanceGenerate`) are the real ones, on step rows these mocks keep,
 * with `runMedia` mocked. The frozen per-model pair is held under `modelKeys`, a field name chosen here (§13.4 names the
 * pair, not the field).
 */
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as coreModule from "@breatic/core";
import type * as domainModule from "@breatic/domain";
import { UpstreamRequestRejected, type KeySet } from "@breatic/provider";
import { readTaskFailure } from "@breatic/shared";
import { MediaRunFailed } from "@worker/handlers/media-run.js";
import { StillRunning } from "@worker/handlers/still-running.js";
import { frozenVersion } from "./frozen-presentation.js";

const h = vi.hoisted(() => ({
  list: vi.fn(), ensure: vi.fn(), end: vi.fn(), delivered: vi.fn(), record: vi.fn(), transfer: vi.fn(), refused: vi.fn(), run: vi.fn(),
  keys: vi.fn(), owner: vi.fn(), attempts: vi.fn(), clip: vi.fn(), chunks: vi.fn(), staged: vi.fn(),
}));
vi.mock("@breatic/core", async (original) => {
  const actual = await original<typeof coreModule>();
  return { ...actual, logger: { ...actual.logger, error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    getStorageAdapter: async () => ({ publicUrl: (key: string) => `https://assets.test.invalid/${key}` }),
    getWorkerConfig: (): ReturnType<typeof actual.getWorkerConfig> => ({ ...actual.getWorkerConfig(), job_attempts: 3, job_backoff_delay_ms: 2000 }) };
});
vi.mock("@breatic/domain", async (original) => {
  const actual = await original<typeof domainModule>();
  return { ...actual, endMiniToolModelStep: h.end, appendMiniToolStepDeliveredCosts: h.delivered, recordMiniToolStepResult: h.record,
    recordStepSendNotAccepted: h.refused, keysById: h.keys, keyOwnerOf: h.owner, startDerivedOutputFetch: h.transfer,
    upstreamStepRepo: { ...actual.upstreamStepRepo, listSteps: h.list, ensureSteps: h.ensure, recordInline: vi.fn(async () => undefined) } };
});
vi.mock("@worker/handlers/media-run.js", async (original) => ({ ...await original<Record<string, unknown>>(), runMedia: h.run }));
vi.mock("@worker/handlers/mini-tool/container-steps.js", async (original) => ({ ...await original<Record<string, unknown>>(),
  advanceAttempts: h.attempts, advanceClip: h.clip, advanceChunks: h.chunks, advanceStaged: h.staged }));

import { runMiniToolModelTool } from "@worker/handlers/mini-tool/run-model-tools.js";

type Execution = Parameters<typeof runMiniToolModelTool>[0];
type Steps = Awaited<ReturnType<typeof domainModule.upstreamStepRepo.listSteps>>;
type StepPlan = Parameters<typeof domainModule.upstreamStepRepo.ensureSteps>[1];
/** One model's frozen pair: the key row its calls go out on (null on ours) and its route. */
interface Pair { keyId: string | null; route: { mode: "upstream"; upstream: string } }

const TASK = "10000000-0000-4000-8000-000000000301";
const USER = "30000000-0000-4000-8000-000000000301";
// The task row's key, shown on the task row only: no step sends, looks up or records on it.
const TASK_KEY = "70000000-0000-4000-8000-000000000301";
// The payer's fal key (the lip-sync model's) and the payer's wavespeed key (SAM3's, in the property).
const FAL_KEY = "71000000-0000-4000-8000-000000000301";
const WAVESPEED_KEY = "72000000-0000-4000-8000-000000000301";
const LIPSYNC = "sync-lipsync-3";
const TRACKER = "sam3-video-rle";
const DEADLINE = Date.now() + 3_600_000;
const PEOPLE = [
  { personId: "person-a", detectionNumber: 1, anchor: { frameIndex: 40 }, anchorFaceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
  { personId: "person-b", detectionNumber: 3, anchor: { frameIndex: 40 }, anchorFaceBox: { x: 0.6, y: 0.1, width: 0.2, height: 0.2 } },
];
/** SAM3 on our wavespeed, the lip-sync model on the payer's fal key: §13.8's two-upstream case. */
const MIXED: Record<string, Pair> = {
  [TRACKER]: { keyId: null, route: { mode: "upstream", upstream: "wavespeed" } },
  [LIPSYNC]: { keyId: FAL_KEY, route: { mode: "upstream", upstream: "fal" } },
};

/**
 * The frozen lip-sync run with its per-model pairs.
 * @param modelKeys - Each model's frozen key row and route.
 * @returns The plan.
 */
function lipSync(modelKeys: Record<string, Pair>): Execution {
  const version = frozenVersion();
  return {
    schemaVersion: 1, tool: "video.lip-sync", taskId: TASK, projectId: "20000000-0000-4000-8000-000000000301", spaceId: "40000000-0000-4000-8000-000000000301",
    sourceKey: "video/source.mp4", planFingerprint: "d".repeat(64), outputs: [{ outputIndex: 0, nodeId: "50000000-0000-4000-8000-000000000301", recipe: { kind: "lip-sync" } }],
    presentationRef: { source: { toolInputId: version.toolInputId, planSha256: version.planSha256 } }, presentations: { source: version }, versionIds: { source: version.versionId },
    model: LIPSYNC, tracking: { model: TRACKER }, modelKeys, persons: PEOPLE,
    dialogues: [
      { dialogueId: "d1", personId: "person-a", storageKey: "audio/a.m4a", startTime: { numerator: 0, denominator: 1 }, duration: 2 },
      { dialogueId: "d2", personId: "person-b", storageKey: "audio/b.m4a", startTime: { numerator: 1, denominator: 1 }, duration: 2 },
    ],
    timeline: { duration: { numerator: 96, denominator: 25 }, mode: "cut_off" }, usedRange: { start: 0, end: 96 }, cropSize: 512, faceProfile: {},
    layout: { preparation: [{ start: 0, end: 96 }], tracking: { forward: [{ start: 40, end: 96 }], reverse: [{ start: 0, end: 41 }] }, composite: [{ start: 0, end: 96 }] },
    container: { containerClass: "MiniToolContainerStd4", limits: { probeStdoutBytes: 1, analysisStdoutBytes: 1, stderrTailBytes: 1 }, chunkRetries: 1,
      encode: { crf: 18, preset: "fast" }, rawDiskBytes: 1_000_000_000 },
    credits: 10, chargeTo: "user",
  } as unknown as Execution;
}

let steps: Steps;
/** Each key row's key set, so a `runMedia` call is matched to the row it was read from. */
const sets = new Map<string, KeySet>();

/**
 * A key row's set, made once per row.
 * @param keyId - The row.
 * @returns Its set.
 */
function setOf(keyId: string): KeySet {
  let set = sets.get(keyId);
  if (set === undefined) {
    set = { owner: "account", keyOf: () => `secret-${keyId}` };
    sets.set(keyId, set);
  }
  return set;
}

/**
 * A model step's row recorded done with its object, as the pull loop leaves it: the row a pickup appended for it, or a new one.
 * @param model - The step's model.
 * @param itemIndex - Its item.
 * @returns Nothing.
 */
function doneStep(model: string, itemIndex: number): void {
  let step = steps.find((candidate) => candidate.kind === "generate" && candidate.endpoint === model && candidate.itemIndex === itemIndex);
  if (step === undefined) {
    step = { id: `c1000000-0000-4000-8000-${String(steps.length + 1).padStart(12, "0")}`, taskId: TASK, position: steps.length, kind: "generate", endpoint: model,
      itemIndex, status: "pending", predictionId: null, inlineCostUsd: 0, output: {} } as unknown as Steps[number];
    steps.push(step);
  }
  const id = step.id;
  step.status = "done" as Steps[number]["status"];
  step.output = { miniToolStep: { schemaVersion: 1, scope: { taskId: TASK, stepId: id, kind: "generate", endpoint: model, itemIndex },
    deadlineAt: null, requestBody: null, requestFingerprint: null, chargeTo: null, creditMultiplier: null, attempts: [],
    result: { outcome: "done", result: { stepKey: `track:${itemIndex}`, object: `generate/${itemIndex}/${id}.txt`, providerURL: "https://out.example/rle.json" }, error: null },
    error: null, conflicts: [] } };
}

/** Put every person's two SAM3 tracks done, so a pickup reaches the lip-sync generations. */
function tracksDone(): void {
  for (const itemIndex of [0, 1, 2, 3]) doneStep(TRACKER, itemIndex);
}

/**
 * What one `runMedia` call was given.
 * @param call - The call.
 * @returns Its model, route, keys and clone owner.
 */
function sent(call: unknown[]): { model: string; route: Pair["route"]; keys?: KeySet; cloneOwner: string } {
  return call[0] as { model: string; route: Pair["route"]; keys?: KeySet; cloneOwner: string };
}

/**
 * A model refusal at submit, as `runMedia` throws it.
 * @param upstream - The upstream that refused.
 * @returns The error.
 */
function refusal(upstream: string): MediaRunFailed {
  return new MediaRunFailed(new UpstreamRequestRejected("m", upstream, "refused", [], { status: 422 }), [], "Model");
}

/**
 * The numbers a stored task row code holds besides its reason, whatever field carries the person.
 * @param message - The stored code.
 * @returns Them.
 */
function numbersIn(message: string): unknown[] {
  return Object.entries(readTaskFailure(message)).filter(([key]) => key !== "reason").map(([, value]) => value);
}

/** The mocks' default answers: container steps done, every upstream still running, steps kept in `steps`. */
function reset(): void {
  vi.resetAllMocks();
  steps = [];
  h.list.mockImplementation(async () => steps);
  h.ensure.mockImplementation(async (_taskId: string, planned: StepPlan) => {
    for (const [position, entry] of planned.entries()) {
      if (!steps.some((step) => step.position === position)) steps.push({ ...entry, position, taskId: TASK,
        id: `c0000000-0000-4000-8000-${String(position + 1).padStart(12, "0")}`, status: "pending", predictionId: null, output: {}, inlineCostUsd: 0 } as Steps[number]);
    }
    return steps;
  });
  h.end.mockImplementation(async (input: { stepId: string; end: { kind: string; category?: string; error?: { message: string } } }) => {
    const step = steps.find((candidate) => candidate.id === input.stepId);
    if (step !== undefined && input.end.kind === "failed") {
      step.status = "failed";
      step.output = { ...step.output, modelStepError: { category: input.end.category, message: input.end.error?.message } };
    }
  });
  h.keys.mockImplementation(async (keyId: string | null) => (keyId === null ? null : { keys: setOf(keyId) }));
  h.owner.mockResolvedValue("80000000-0000-4000-8000-000000000301");
  h.run.mockRejectedValue(new StillRunning(Date.now() + 3000));
  h.attempts.mockImplementation(async (_run: unknown, planned: { jobId: (attempt: number) => string }) => ({ key: `work/${planned.jobId(1)}.mp4` }));
  h.clip.mockImplementation(async (_run: unknown, planned: { stepKey: string }) => ({ key: `work/${planned.stepKey}.mp4` }));
  h.chunks.mockImplementation(async (_run: unknown, chunks: unknown[]) => ({ keys: chunks.map((_chunk, k) => `work/composite-${k}.mp4`) }));
  h.staged.mockResolvedValue({ reported: true });
}

beforeEach(reset);

describe("each model step sends on its own model's frozen key and route (§13.4; §13.8 worker row)", () => {
  it("LK01 SAM3 on our wavespeed: every track goes out on the wavespeed route with no account key, read from no key row", async () => {
    await runMiniToolModelTool(lipSync(MIXED), USER, DEADLINE, TASK_KEY);
    const tracks = h.run.mock.calls.map(sent).filter((call) => call.model === TRACKER);
    expect(tracks.length).toBeGreaterThan(0);
    for (const call of tracks) {
      expect(call.route).toEqual({ mode: "upstream", upstream: "wavespeed" });
      expect(call.keys).toBeUndefined();
      expect(call.cloneOwner).toBe("deployment");
    }
    expect(h.keys.mock.calls.filter((call) => call[0] !== null)).toEqual([]);
  });

  it("LK02 the lip-sync model on the payer's fal key: every generation goes out on the fal route with the fal key row's keys", async () => {
    tracksDone();
    await runMiniToolModelTool(lipSync(MIXED), USER, DEADLINE, TASK_KEY);
    const generations = h.run.mock.calls.map(sent).filter((call) => call.model === LIPSYNC);
    expect(generations.length).toBeGreaterThan(0);
    for (const call of generations) {
      expect(call.route).toEqual({ mode: "upstream", upstream: "fal" });
      expect(call.keys).toBe(setOf(FAL_KEY));
      expect(call.cloneOwner).toBe(FAL_KEY);
    }
    expect(h.keys).toHaveBeenCalledWith(FAL_KEY);
  });

  it("LK03 the task row's key is never read for a step, whatever the run's argument names", async () => {
    await runMiniToolModelTool(lipSync(MIXED), USER, DEADLINE, TASK_KEY);
    tracksDone();
    await runMiniToolModelTool(lipSync(MIXED), USER, DEADLINE, TASK_KEY);
    expect(h.keys).not.toHaveBeenCalledWith(TASK_KEY);
    expect(h.run.mock.calls.map(sent).some((call) => call.keys === setOf(TASK_KEY) || call.cloneOwner === TASK_KEY)).toBe(false);
  });

  // Critical path (credit deduction, AI tool calls): whichever model a payer's key pays and whichever upstream it runs on,
  // each call goes out on exactly its own model's pair, so the call our keys pay is the one charged and the payer's is the one
  // recorded on the payer's key row.
  it("LK04 property: every call goes out on its own model's key row and route, never another model's or the task row's", async () => {
    await fc.assert(fc.asyncProperty(fc.boolean(), fc.boolean(), fc.constantFrom("wavespeed", "fal"), async (trackerPays, lipsyncPays, lipsyncUpstream) => {
      reset();
      const pairs: Record<string, Pair> = {
        [TRACKER]: { keyId: trackerPays ? WAVESPEED_KEY : null, route: { mode: "upstream", upstream: "wavespeed" } },
        [LIPSYNC]: { keyId: lipsyncPays ? FAL_KEY : null, route: { mode: "upstream", upstream: lipsyncPays ? lipsyncUpstream : "wavespeed" } },
      };
      await runMiniToolModelTool(lipSync(pairs), USER, DEADLINE, TASK_KEY);
      tracksDone();
      await runMiniToolModelTool(lipSync(pairs), USER, DEADLINE, TASK_KEY);
      const calls = h.run.mock.calls.map(sent);
      expect(new Set(calls.map((call) => call.model))).toEqual(new Set([TRACKER, LIPSYNC]));
      for (const call of calls) {
        const pair = pairs[call.model]!;
        expect(call.route).toEqual(pair.route);
        expect(call.keys).toBe(pair.keyId === null ? undefined : setOf(pair.keyId));
        expect(call.cloneOwner).toBe(pair.keyId ?? "deployment");
      }
      const read = new Set(h.keys.mock.calls.map((call) => call[0] as string | null).filter((id) => id !== null));
      expect(read.has(TASK_KEY)).toBe(false);
      for (const id of read) expect(Object.values(pairs).some((pair) => pair.keyId === id)).toBe(true);
    }), { numRuns: 24 });
  });
});

describe("a model step's failure names its own step and person (§13.6; restore DD failureMessage gap)", () => {
  it("LK05 the lip-sync model refusing person-b's input fails the run lipsync_rejected naming detection number 3", async () => {
    tracksDone();
    // runMedia runs each step under the step row's id; person-b's generation is item 1.
    h.run.mockImplementation(async (input: { model: string; taskId: string }) => {
      if (input.model === LIPSYNC && steps.find((step) => step.id === input.taskId)?.itemIndex === 1) throw refusal("fal");
      throw new StillRunning(Date.now() + 3000);
    });
    const pickup = await runMiniToolModelTool(lipSync(MIXED), USER, DEADLINE, TASK_KEY);
    const failedStep = steps.find((step) => step.status === "failed");
    expect(failedStep?.itemIndex).toBe(1);
    const result = pickup.results.get(0) as { status: string; error: { code: string; message: string } };
    expect(result.status).toBe("failed");
    expect(readTaskFailure(result.error.message).reason).toBe("lipsync_rejected");
    expect(numbersIn(result.error.message)).toEqual([3]);
    // The step stores that same code, so a later pickup reads it back.
    expect(h.end).toHaveBeenCalledWith(expect.objectContaining({ end: expect.objectContaining({ kind: "failed", category: "model_rejected",
      error: expect.objectContaining({ message: result.error.message }) }) }));
  });

  it("LK06 the tracker refusing a person's clip fails the run tool_failed, no lip-sync refusal", async () => {
    h.run.mockImplementation(async (input: { model: string }) => {
      if (input.model === TRACKER) throw refusal("wavespeed");
      throw new StillRunning(Date.now() + 3000);
    });
    const pickup = await runMiniToolModelTool(lipSync(MIXED), USER, DEADLINE, TASK_KEY);
    const result = pickup.results.get(0) as { status: string; error: { message: string } };
    expect(result.status).toBe("failed");
    expect(readTaskFailure(result.error.message).reason).toBe("tool_failed");
    expect(h.run.mock.calls.map(sent).some((call) => call.model === LIPSYNC)).toBe(false);
  });
});
