// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The container recipes of remove-bg, erase, expand and tracking (execution design §10.2–§10.5 as read through §12.5;
 * frames-split §7.17), restored on the frame grid from the batch-six recipe test (D15-8) with the recipes it did not cover:
 *
 * - `prepare_model_input`: a window recipe with its audio, and optionally `order` (a reversed tracking clip) and `model` (the
 *   model grid; §12.5 字段名 row: the code names it `model`, since `grid` is the frame grid).
 * - `rle_join`: one or two tracks with their order and frame count, and the clip's size.
 * - `bria_mask`: the RLE input, the grid `fps` (no frame table), the range, the model grid and the mask size.
 * - `model_window` / `model_window_mask`: an expand window at the model's integer fps, its frame, source rectangle, grey fill and span.
 * - `frame_at` (§12.5): `{ inputId, time, target }`, the frame whose PTS is nearest `time` in a model result; the old
 *   `{ frameIndex, grid, source }` shape is gone.
 * - `model_composite` by `mode`: erase `{ ...windowRecipe, result, rle, range, model, matte, rleSize }`; expand
 *   `{ ...windowRecipe, backgrounds: [{ inputId, window, crop? }] }` in order; retake (inner#2262)
 *   `{ ...windowRecipe, result, range, head, tail? }`, each still with its grid frame.
 *
 * A failed job may report the three restored container reasons (§12.3 row 8, the DD's CONTAINER_FAILURES row).
 */
import { describe, expect, it } from "vitest";
import { CONTAINER_FAILURES } from "@shared/mini-tools/index.js";
import { miniToolPlanJobReportSchema, miniToolPlanJobRequestSchema, miniToolPlanRecipeSchema } from "@shared/upload/mini-tool-plan-job.js";

type Recipe = Record<string, unknown>;
const r = (numerator: number, denominator = 1): { numerator: number; denominator: number } => ({ numerator, denominator });
const SOURCE = "20000000-0000-4000-8000-000000000001";
const RESULT = "20000000-0000-4000-8000-0000000000e0";
const RLE = "20000000-0000-4000-8000-0000000000d0";
const FORWARD = "20000000-0000-4000-8000-0000000000f0";
const REVERSE = "20000000-0000-4000-8000-0000000000f1";
const BACKGROUNDS = ["20000000-0000-4000-8000-0000000000b0", "20000000-0000-4000-8000-0000000000b1"];
const UNBOUND = "20000000-0000-4000-8000-0000000000ff";
const LIMITS = { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
// A 25 fps grid of 100 frames, read from the original.
const GRID = { fps: r(25), gridStart: r(0), frameCount: 100, realFrameCount: 100 };
const ORIGINAL = { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 2, allKeyframes: false } };
const TARGET = { width: 320, height: 180, displayRect: null, colorMatrix: "bt709", toneMap: "none", alpha: "none", crf: 18, preset: "medium", format: "mp4-h264" };
const windowShape = { inputId: SOURCE, grid: GRID, source: ORIGINAL, frames: { start: 0, end: 50 }, target: TARGET };
const STANDARD = { width: 832, height: 480 };

const prepare = (): Recipe => ({ kind: "prepare_model_input", ...windowShape, audio: false, order: "reverse", model: { mode: "frames", rate: 25, frameCount: 50 } });
const rleJoin = (): Recipe => ({ kind: "rle_join", inputs: [{ inputId: REVERSE, order: "reverse", frameCount: 21 }, { inputId: FORWARD, order: "forward", frameCount: 30 }], width: 320, height: 180 });
const briaMask = (): Recipe => ({ kind: "bria_mask", inputId: RLE, fps: r(25), range: { startFrame: 0, frameCount: 50 }, model: { mode: "frames", rate: 25, frameCount: 50 }, target: { width: 320, height: 180 } });
const modelWindow = (): Recipe => ({
  kind: "model_window", ...windowShape, model: { fps: 16, frameCount: 160 }, frame: STANDARD, sourceRoi: { x: 106, y: 0, width: 620, height: 480 },
  fill: [127, 127, 127], span: { start: r(75, 8), end: r(155, 8) },
});
const modelWindowMask = (): Recipe => ({ kind: "model_window_mask", model: { fps: 16, frameCount: 80 }, frame: STANDARD, sourceRoi: { x: 106, y: 0, width: 620, height: 480 }, span: { start: r(0), end: r(4) } });
const frameAt = (): Recipe => ({ kind: "frame_at", inputId: RESULT, time: r(75, 8), target: STANDARD });
const erase = (): Recipe => ({ kind: "model_composite", mode: "erase", ...windowShape, result: RESULT, rle: RLE,
  range: { startFrame: 13, frameCount: 25 }, model: { mode: "frames", rate: 25, frameCount: 25 }, matte: { dilate: 4, feather: 4 }, rleSize: { width: 320, height: 180 } });
const [HEAD, TAIL] = ["20000000-0000-4000-8000-0000000000a0", "20000000-0000-4000-8000-0000000000a1"];
const retake = (): Recipe => ({ kind: "model_composite", mode: "retake", ...windowShape, result: RESULT, range: { startFrame: 13, frameCount: 25 },
  head: { inputId: HEAD, frameIndex: 12 }, tail: { inputId: TAIL, frameIndex: 38 } });
const expand = (): Recipe => ({
  kind: "model_composite", mode: "expand", ...windowShape,
  backgrounds: [{ inputId: BACKGROUNDS[0], window: { start: r(0), end: r(10) }, crop: { x: 0, y: 0, width: 832, height: 468 } },
    { inputId: BACKGROUNDS[1], window: { start: r(75, 8), end: r(241, 24) }, crop: { x: 0, y: 0, width: 832, height: 468 } }],
});

/**
 * A copy of a recipe with each dotted path set to its value; `undefined` deletes the key.
 * @param recipe - The control.
 * @param edits - Path to new value.
 * @returns The copy.
 * @throws {Error} When a fixture path is wrong.
 */
function changed(recipe: Recipe, edits: Record<string, unknown>): Recipe {
  const copy = structuredClone(recipe);
  for (const [path, value] of Object.entries(edits)) {
    const parts = path.split(".");
    let parent: object = copy;
    for (const part of parts.slice(0, -1)) {
      const next: unknown = Reflect.get(parent, part);
      if (typeof next !== "object" || next === null) throw new Error(`Invalid fixture path ${path}`);
      parent = next;
    }
    if (value === undefined) Reflect.deleteProperty(parent, parts.at(-1)!);
    else Reflect.set(parent, parts.at(-1)!, structuredClone(value));
  }
  return copy;
}

/**
 * A planned job request with one output and the given inputs bound.
 * @param recipe - The output recipe.
 * @param bound - The bound input ids.
 * @returns The request.
 */
function job(recipe: Recipe, bound: readonly string[]): Recipe {
  return {
    schemaVersion: 2, jobId: "T:composite:a1", containerClass: "MiniToolContainerStd4", deadlineAt: Date.parse("2026-11-27T10:00:00Z"), limits: LIMITS,
    inputs: bound.map((inputId, at) => ({ inputId, storageKey: `fixtures/input-${at}.mp4` })),
    outputs: [{ outputIndex: 0, storageKey: "results/T/composite.mp4", contentType: "video/mp4", recipe }],
    // Every planned job names the queue job its completion message wakes (inner#2072 design 4.14).
    waiter: { queue: "tasks", jobId: "T" },
  };
}

/**
 * Assert a valid control parses unchanged and a change of it is refused.
 * @param control - The valid recipe.
 * @param bad - The changed recipe.
 */
function refuses(control: Recipe, bad: Recipe): void {
  expect(miniToolPlanRecipeSchema.parse(control)).toEqual(control);
  expect(miniToolPlanRecipeSchema.safeParse(bad).success).toBe(false);
}

describe("the restored model recipes (execution design §10.2–§10.5, §12.5)", () => {
  it.each([
    ["prepare_model_input", prepare], ["rle_join", rleJoin], ["bria_mask", briaMask], ["model_window", modelWindow],
    ["model_window_mask", modelWindowMask], ["frame_at", frameAt],
  ] as const)("RR01 accepts the complete %s recipe unchanged", (_name, recipe) => {
    expect(miniToolPlanRecipeSchema.parse(recipe())).toEqual(recipe());
  });

  it("RR02 a forward model input with neither order nor model grid stays valid", () => {
    const plain = changed(prepare(), { order: undefined, model: undefined });
    expect(miniToolPlanRecipeSchema.parse(plain)).toEqual(plain);
  });

  it.each([
    ["prepare_model_input with an unknown order", prepare, { order: "bounce" }],
    ["prepare_model_input on frames past its grid", prepare, { frames: { start: 90, end: 101 } }],
    ["rle_join without tracks", rleJoin, { inputs: [] }],
    ["rle_join with three tracks", rleJoin, { inputs: [...(rleJoin().inputs as unknown[]), (rleJoin().inputs as unknown[])[0]] }],
    ["rle_join with a zero-frame track", rleJoin, { "inputs.0.frameCount": 0 }],
    ["bria_mask with a frame table", briaMask, { table: [0, 1] }],
    ["bria_mask without its model grid", briaMask, { model: undefined }],
    ["bria_mask with an empty range", briaMask, { range: { startFrame: 0, frameCount: 0 } }],
    ["model_window at a fractional model fps", modelWindow, { "model.fps": 15.5 }],
    ["model_window without its span", modelWindow, { span: undefined }],
    ["model_window with an empty span", modelWindow, { span: { start: r(2), end: r(2) } }],
    ["model_window with a fill outside 0-255", modelWindow, { fill: [127, 256, 127] }],
    ["model_window_mask with a source", modelWindowMask, { inputId: SOURCE }],
    ["frame_at in the old grid frame shape", frameAt, { time: undefined, frameIndex: 3, grid: GRID, source: ORIGINAL }],
    ["frame_at at a negative time", frameAt, { time: r(-1, 2) }],
    ["frame_at without its target", frameAt, { target: undefined }],
  ] as const)("RR03 refuses %s", (_name, recipe, edits) => {
    refuses(recipe(), changed(recipe(), edits));
  });

  it("RR04 a mask job reads no input; a join binds both tracks", () => {
    expect(miniToolPlanJobRequestSchema.safeParse(job(modelWindowMask(), [])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(rleJoin(), [FORWARD, REVERSE])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(rleJoin(), [FORWARD])).success).toBe(false);
    expect(miniToolPlanJobRequestSchema.safeParse(job(frameAt(), [RESULT])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(frameAt(), [UNBOUND])).success).toBe(false);
  });
});

describe("model_composite (§97 D15-8; frames-split §7.17, execution design §8.1, §10.4, §10.5)", () => {
  it.each([["erase", erase], ["expand", expand], ["retake", retake]] as const)("BM01 accepts the %s composite chunk", (_name, recipe) => {
    expect(miniToolPlanRecipeSchema.parse(recipe())).toEqual(recipe());
  });

  it.each([
    ["an unknown mode", erase, { mode: "inpaint" }],
    ["erase without its result", erase, { result: undefined }],
    ["erase with an empty range", erase, { range: { startFrame: 13, frameCount: 0 } }],
    ["erase without its mask", erase, { rle: undefined }],
    ["erase without its model grid", erase, { model: undefined }],
    ["erase without its matte", erase, { matte: undefined }],
    ["erase with expand's backgrounds", erase, { backgrounds: expand().backgrounds }],
    ["expand with erase's result", expand, { result: RESULT }],
    ["expand without backgrounds", expand, { backgrounds: [] }],
    // The container blends each frame from the windows' own intervals, so a recipe carries no consumption ledger.
    ["expand with a ledger", expand, { ledger: [{ overlap: r(0), consumed: { start: r(0), end: r(9, 8) } }] }],
    ["backgrounds out of order", expand, { backgrounds: [...(expand().backgrounds as unknown[])].reverse() }],
    ["no segment target", erase, { target: undefined }],
    ["retake without its result", retake, { result: undefined }],
    ["retake without its range", retake, { range: undefined }],
    ["retake without its head still", retake, { head: undefined }],
    ["retake with erase's mask", retake, { rle: RLE }],
    ["retake with expand's backgrounds", retake, { backgrounds: expand().backgrounds }],
    ["erase with a retake's still", erase, { head: retake().head }],
    ["expand with a retake's still", expand, { tail: retake().tail }],
  ] as const)("BM02 refuses %s", (_name, recipe, edits) => {
    refuses(recipe(), changed(recipe(), edits));
  });

  it("BM03 a job binds the source and every model result; an unbound result or background is refused", () => {
    expect(miniToolPlanJobRequestSchema.safeParse(job(erase(), [SOURCE, RESULT, RLE])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(erase(), [SOURCE, RESULT])).success).toBe(false);
    expect(miniToolPlanJobRequestSchema.safeParse(job(expand(), [SOURCE, ...BACKGROUNDS])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(expand(), [SOURCE, BACKGROUNDS[0]!, UNBOUND])).success).toBe(false);
    expect(miniToolPlanJobRequestSchema.safeParse(job(retake(), [SOURCE, RESULT, HEAD, TAIL])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(retake(), [SOURCE, RESULT, HEAD])).success).toBe(false);
  });
});

describe("a retake whose span closes the video (inner#2262 design §4.2)", () => {
  it("BM04 names no tail still and binds none", () => {
    const { tail: _tail, ...open } = retake();
    expect(miniToolPlanRecipeSchema.parse(open)).toEqual(open);
    expect(miniToolPlanJobRequestSchema.safeParse(job(open, [SOURCE, RESULT, HEAD])).success).toBe(true);
  });
});

describe("the restored container failures (execution design §12.3 row 8)", () => {
  // inner#2047 (execution design §13.4 找脸与裁切 row): lip-sync's face search adds no_face.
  it("CF01 CONTAINER_FAILURES holds the four kept reasons, the three restored ones and no_face", () => {
    expect([...CONTAINER_FAILURES].sort()).toEqual(["empty_foreground", "expired", "internal", "model_output_mismatch", "no_audio_track", "no_face", "tool_failed", "tracking_output_mismatch"]);
  });

  // `rle_join` fails with empty_foreground or tracking_output_mismatch, the erase composite with model_output_mismatch.
  it.each(["empty_foreground", "tracking_output_mismatch", "model_output_mismatch"])("CF02 a failed job report may give %s as its reason", (reason) => {
    const report = { schemaVersion: 2, state: "failed", outputs: [], reason, usage: { wallMs: 1000, cpuUsec: null } };
    expect(miniToolPlanJobReportSchema.parse(report)).toEqual(report);
    expect(miniToolPlanJobReportSchema.safeParse({ ...report, reason: "no_person" }).success).toBe(false);
  });
});
