// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 the lip-sync container recipes (execution design §13.4 人物识别, 找脸与裁切, 合成与拼接 rows; frames-split §7.17
 * lipsync rows; restore DD shared rows people recipe, lipsync_faces, lipsync_clip, lipsync_stem, lipsync_composite,
 * MiniToolPlanStemMix, miniToolPlanRecipeInputs, CONTAINER_FAILURES no_face; restored NF01 and LR01–LR03):
 *
 * - `people`: one grid frame of the tool source, its PNG target and the detector profile.
 * - `lipsync_faces`: `{ inputId (prepared video), track (the person's joined RLE), profile }`.
 * - `lipsync_clip`: `{ inputId, faces, track, cropSize, timeline, grid, encode }`, encoded at the plan's frozen encode.
 * - `lipsync_stem`: `{ rows: [{ inputId, startTime }], duration }`, exact rational times.
 * - `lipsync_composite`: a window recipe whose `frames` are result frames (the result may outlast the source), with
 *   `timeline`, `persons`, the `prepared` geometry, the frozen `rawDiskBytes` and the face `feather`.
 * - `stitch` takes `audio: { kind: "mix", inputs }`: the final track is the sum of every person's stem, replacing the
 *   original's audio; the stems are bound inputs and never a chunk.
 * - A `lipsync_faces` job may fail with `no_face`.
 */
import { describe, expect, it } from "vitest";
import { CONTAINER_FAILURES } from "@shared/mini-tools/index.js";
import { miniToolPlanJobReportSchema, miniToolPlanJobRequestSchema, miniToolPlanRecipeInputs, miniToolPlanRecipeSchema, type MiniToolPlanRecipe } from "@shared/upload/mini-tool-plan-job.js";

type Recipe = Record<string, unknown>;
const r = (numerator: number, denominator = 1): { numerator: number; denominator: number } => ({ numerator, denominator });
const SOURCE = "20000000-0000-4000-8000-000000000001";
const FACES = "20000000-0000-4000-8000-000000000002";
const PREPARED = "20000000-0000-4000-8000-000000000003";
const RESULT = "20000000-0000-4000-8000-0000000000e0";
const RLE = "20000000-0000-4000-8000-0000000000d0";
const CHUNK = "20000000-0000-4000-8000-0000000000c0";
const STEMS = ["20000000-0000-4000-8000-0000000000a0", "20000000-0000-4000-8000-0000000000a1"];
const LIMITS = { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
// A 25 fps grid of 100 frames, read from the original.
const GRID = { fps: r(25), gridStart: r(0), frameCount: 100, realFrameCount: 100 };
const ORIGINAL = { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 2, allKeyframes: false } };
const TARGET = { width: 320, height: 180, displayRect: null, colorMatrix: "bt709", toneMap: "none", alpha: "none", crf: 18, preset: "medium", format: "mp4-h264" };
const FRAME_TARGET = { width: 320, height: 180, colorMatrix: "bt709", toneMap: "none", pngBitDepth: 8, alpha: "none" };
const YUNET = { id: "opencv-yunet-2023mar", version: "2023mar", weightsHash: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4", params: { scoreThreshold: 0.6, nmsThreshold: 0.3, topK: 5000 } };
const TIMELINE = { duration: 6, videoDuration: 4, syncMode: "loop" };

const people = (): Recipe => ({ kind: "people", inputId: SOURCE, grid: GRID, source: ORIGINAL, frameIndex: 12, target: FRAME_TARGET, profile: YUNET });
const faces = (): Recipe => ({ kind: "lipsync_faces", inputId: PREPARED, track: RLE, profile: YUNET });
const clip = (): Recipe => ({ kind: "lipsync_clip", inputId: PREPARED, faces: FACES, track: RLE, cropSize: 512, timeline: TIMELINE, grid: GRID, encode: { crf: 18, preset: "medium" } });
const stem = (): Recipe => ({ kind: "lipsync_stem", rows: [{ inputId: STEMS[0], startTime: r(0) }, { inputId: STEMS[1], startTime: r(5, 4) }], duration: r(6) });
// Result frames [100, 150): a looped result runs past the source's 100 grid frames.
const composite = (): Recipe => ({
  kind: "lipsync_composite", inputId: SOURCE, grid: GRID, source: ORIGINAL, frames: { start: 100, end: 150 }, target: TARGET, timeline: TIMELINE,
  persons: [{ result: RESULT, faces: FACES, track: RLE, cropSize: 512 }], rawDiskBytes: 1_000_000, feather: 0.1,
  prepared: { width: 854, height: 480, displayRect: { x: 0, y: 0, width: 853, height: 480 } },
});
const stitch = (): Recipe => ({
  kind: "stitch", inputId: SOURCE, grid: GRID, target: TARGET, audio: { kind: "mix", inputs: STEMS },
  chunks: [{ inputId: CHUNK, frames: { start: 0, end: 150 } }],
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
 * @param contentType - The output's content type.
 * @returns The request.
 */
function job(recipe: Recipe, bound: readonly string[], contentType = "video/mp4"): Recipe {
  return {
    schemaVersion: 2, jobId: "T:lipsync:a1", containerClass: "MiniToolContainerStd4", deadlineAt: Date.parse("2026-12-01T10:00:00Z"), limits: LIMITS,
    inputs: bound.map((inputId, at) => ({ inputId, storageKey: `fixtures/input-${at}` })),
    outputs: [{ outputIndex: 0, storageKey: "results/T/lipsync-0", contentType, recipe }],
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

/**
 * The input ids a recipe names, sorted.
 * @param recipe - A recipe fixture.
 * @returns Its inputs.
 */
const inputsOf = (recipe: Recipe): string[] => miniToolPlanRecipeInputs(recipe as unknown as MiniToolPlanRecipe).sort();

describe("the restored lip-sync recipes (§13.4; frames-split §7.17)", () => {
  it.each([
    ["people", people], ["lipsync_faces", faces], ["lipsync_clip", clip], ["lipsync_stem", stem], ["lipsync_composite", composite], ["stitch with the stem mix", stitch],
  ])("LR00 accepts the complete %s recipe", (_name, recipe) => {
    expect(miniToolPlanRecipeSchema.parse(recipe())).toEqual(recipe());
  });

  it("LR04 the people anchor lies on the grid", () => {
    refuses(people(), changed(people(), { frameIndex: 100 }));
    refuses(people(), changed(people(), { profile: undefined }));
  });

  it.each([
    ["without an encode", { encode: undefined }], ["with a crf above 51", { "encode.crf": 52 }], ["with an unknown preset", { "encode.preset": "fastest" }],
    ["with an unknown duration mode", { "timeline.syncMode": "stretch" }], ["with a zero V", { "timeline.videoDuration": 0 }], ["with a fractional crop size", { cropSize: 512.5 }],
  ])("LR01 refuses a clip %s", (_name, edits) => {
    refuses(clip(), changed(clip(), edits));
  });

  it.each([
    ["without a feather", { feather: undefined }], ["with a negative feather", { feather: -0.1 }], ["with a feather above 1", { feather: 1.5 }],
    ["without its raw disk budget", { rawDiskBytes: undefined }], ["without a person", { persons: [] }],
  ])("LR02 refuses a composite %s", (_name, edits) => {
    refuses(composite(), changed(composite(), edits));
  });

  // §5.3 model-input row: the composite reads every track and face table in the prepared video's pixels.
  it.each([
    ["without the prepared geometry", { prepared: undefined }], ["with a picture rectangle outside the prepared video", { "prepared.displayRect.width": 855 }],
  ])("LR03 refuses a composite %s", (_name, edits) => {
    refuses(composite(), changed(composite(), edits));
  });

  it.each([
    ["without a row", { rows: [] }], ["with a negative start", { "rows.0.startTime": r(-1) }], ["with a zero duration", { duration: r(0) }],
  ])("LR05 refuses a stem %s", (_name, edits) => {
    refuses(stem(), changed(stem(), edits));
  });
});

describe("the lip-sync stitch's stem mix (§13.4 合成与拼接 row)", () => {
  it.each([
    ["an empty mix", { "audio.inputs": [] }],
    ["a chunk that is a stem", { "chunks.0.inputId": STEMS[0] }],
    ["another audio kind", { "audio.kind": "original" }],
  ])("SM01 refuses %s", (_name, edits) => {
    refuses(stitch(), changed(stitch(), edits));
  });

  it("SM02 an edit-file stitch takes no stem mix", () => {
    const edit = { kind: "stitch", grid: GRID, edit: { profile: "edit_h264_intra_8bit_420" }, chunks: [{ inputId: CHUNK, frames: { start: 0, end: 100 } }] };
    refuses(edit, { ...edit, audio: { kind: "mix", inputs: STEMS } });
  });

  it("SM03 a job binds the source, every stem and every chunk", () => {
    expect(inputsOf(stitch())).toEqual([SOURCE, ...STEMS, CHUNK].sort());
    expect(miniToolPlanJobRequestSchema.safeParse(job(stitch(), [SOURCE, ...STEMS, CHUNK])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(stitch(), [SOURCE, STEMS[0]!, CHUNK])).success).toBe(false);
  });
});

describe("the inputs each lip-sync recipe reads (restore DD miniToolPlanRecipeInputs row)", () => {
  it.each([
    ["people", people, [SOURCE]],
    ["lipsync_faces", faces, [PREPARED, RLE]],
    ["lipsync_clip", clip, [PREPARED, FACES, RLE]],
    ["lipsync_stem", stem, STEMS],
    ["lipsync_composite", composite, [SOURCE, RESULT, FACES, RLE]],
  ])("RI01 %s reads exactly its bound inputs", (_name, recipe, expected) => {
    expect(inputsOf(recipe())).toEqual([...expected].sort());
  });

  // §13.4 JSON 作业输出 row: the faces job writes JSON as text/plain.
  it("RI02 a faces job writing text/plain binds its prepared video and track, and refuses a missing track", () => {
    expect(miniToolPlanJobRequestSchema.safeParse(job(faces(), [PREPARED, RLE], "text/plain")).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(faces(), [PREPARED], "text/plain")).success).toBe(false);
  });
});

describe("the lip-sync faces container failure (§13.6; frames-split §7.17 lipsync_faces row)", () => {
  it("NF01 no_face is a container failure a job report may give", () => {
    expect(CONTAINER_FAILURES).toContain("no_face");
    const report = { schemaVersion: 2, state: "failed", outputs: [], reason: "no_face", usage: { wallMs: 1000, cpuUsec: null } };
    expect(miniToolPlanJobReportSchema.parse(report)).toEqual(report);
  });
});
