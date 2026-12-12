// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 (execution design §13.5 入点与出点, 输出档与放置 and 分块与作业 rows; frames-split §7.17 recipe table and 转场输出档
 * row): the transition recipes, restored from the transition groups of the deleted `mini-tool-plan-batch6-recipes.test.ts`
 * (BR01–BR02, BW01–BW05, BC01–BC03, BS01–BS03) and the `transition_window` case of RK01 in `mini-tool-plan-job.test.ts`.
 *
 * - The transition output profile: `{ width, height, fps, timeBase, pixFmt, color, codec, encode: { crf, preset }, alpha }`;
 *   timeBase is 1/fps, alpha goes with vp9 and yuva420p, no alpha with h264 and yuv420p, and h264 has even sides.
 * - A clip's `placement` is `{ startFrame, inFrame }`: `startFrame` on the output grid, `inFrame` on the clip's own grid
 *   (§13.5: the container reads the in-point in the same unit the planner wrote it).
 * - `transition_window`: `{ kind, clips: [two { inputId, grid, source, placement, colorMatrix, toneMap, fit }], frames,
 *   window: { startFrame, frameCount }, transition, profile }`; `frames` is the chunk's [k0, k1) on the output grid inside the window.
 * - `chunk_encode` gains an optional `profile` with the clip's `placement`, both or neither; with them its frames are output frames.
 * - The transition `stitch`: `{ kind, chunks, clips: [two { inputId, grid, placement, frameCount, audio }], crossfade:
 *   { startFrame, frameCount } | null, profile }`; `frameCount` is output frames; `crossfade` is null for a Cut.
 */
import { describe, expect, it } from "vitest";
import { miniToolPlanJobRequestSchema, miniToolPlanRecipeSchema } from "@shared/upload/mini-tool-plan-job.js";

type Recipe = Record<string, unknown>;
const r = (numerator: number, denominator = 1): { numerator: number; denominator: number } => ({ numerator, denominator });
const SOURCE_A = "20000000-0000-4000-8000-000000000001";
const SOURCE_B = "20000000-0000-4000-8000-000000000002";
const CHUNK = "20000000-0000-4000-8000-0000000000c0";
const LIMITS = { probeStdoutBytes: 268435456, analysisStdoutBytes: 16777216, stderrTailBytes: 65536 };
// A 25 fps grid of 100 frames, and a 24 fps grid of 200 frames for a second clip at another rate.
const GRID = { fps: r(25), gridStart: r(0), frameCount: 100, realFrameCount: 100 };
const GRID_24 = { fps: r(24), gridStart: r(0), frameCount: 200, realFrameCount: 200 };
const ORIGINAL = { kind: "original", keyframes: { earliestKeyframeTime: 0, maxKeyframeInterval: 2, allKeyframes: false } };
const OPAQUE = { width: 320, height: 180, fps: r(25), timeBase: r(1, 25), pixFmt: "yuv420p", color: { matrix: "bt709", range: "tv", primaries: "bt709", transfer: "bt709" }, codec: "h264", encode: { crf: 18, preset: "medium" }, alpha: false };
const TRANSPARENT = { ...OPAQUE, width: 97, pixFmt: "yuva420p", codec: "vp9", alpha: true };
const TARGET = { width: 320, height: 180, displayRect: null, colorMatrix: "bt709", toneMap: "none", alpha: "none", crf: 18, preset: "medium", format: "mp4-h264" };
const SDR = { colorMatrix: "bt709", toneMap: "none" };
const HDR = { colorMatrix: "bt2020nc", toneMap: "sdr-bt709" };
// Each clip sits in its fitted rectangle on the 320x180 output (`transitionFitRect`).
const FIT = { x: 0, y: 0, width: 320, height: 180 };
const windowClips = (): Recipe[] => [
  { inputId: SOURCE_A, grid: GRID, source: { kind: "edit" }, placement: { startFrame: 0, inFrame: 0 }, ...HDR, fit: FIT },
  { inputId: SOURCE_B, grid: GRID, source: ORIGINAL, placement: { startFrame: 75, inFrame: 0 }, ...SDR, fit: FIT },
];
const windowChunk = (): Recipe => ({
  kind: "transition_window", clips: windowClips(),
  frames: { start: 75, end: 90 }, window: { startFrame: 75, frameCount: 15 }, transition: "fade", profile: OPAQUE,
});
const encodeChunk = (): Recipe => ({ kind: "chunk_encode", inputId: SOURCE_A, grid: GRID, source: ORIGINAL, frames: { start: 0, end: 25 }, target: TARGET });
const stitchClips = (): Recipe[] => [
  { inputId: SOURCE_A, grid: GRID, placement: { startFrame: 0, inFrame: 0 }, frameCount: 90, audio: true },
  { inputId: SOURCE_B, grid: GRID, placement: { startFrame: 75, inFrame: 0 }, frameCount: 120, audio: false },
];
const transitionStitch = (): Recipe => ({
  kind: "stitch", chunks: [{ inputId: CHUNK, frames: { start: 0, end: 195 } }],
  clips: stitchClips(), crossfade: { startFrame: 75, frameCount: 15 }, profile: OPAQUE,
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
    schemaVersion: 2, jobId: "T:out:0:win:0:a1", containerClass: "MiniToolContainerGl", deadlineAt: Date.parse("2026-11-30T10:00:00Z"), limits: LIMITS,
    inputs: bound.map((inputId, at) => ({ inputId, storageKey: `fixtures/input-${at}.mp4` })),
    outputs: [{ outputIndex: 0, storageKey: "results/T/out-0-win-0.mp4", contentType: "video/mp4", recipe }],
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

describe("the transition recipe kinds (frames-split §7.17)", () => {
  it("RK01 the recipe union has the transition_window kind", () => {
    expect(miniToolPlanRecipeSchema.options.map((option) => option.shape.kind.value)).toContain("transition_window");
  });
});

describe("the transition output profile inside recipes (frames-split §7.17 转场输出档 row)", () => {
  it.each([["opaque", OPAQUE], ["transparent", TRANSPARENT]])("BR01 a window chunk carries the %s profile unchanged", (_name, profile) => {
    const recipe = changed(windowChunk(), { profile });
    expect(miniToolPlanRecipeSchema.parse(recipe)).toEqual(recipe);
  });

  it.each([
    ["h264 with alpha", { ...OPAQUE, alpha: true }],
    ["vp9 without alpha", { ...TRANSPARENT, alpha: false }],
    ["yuva420p on h264", { ...OPAQUE, pixFmt: "yuva420p" }],
    ["yuv420p with alpha", { ...TRANSPARENT, pixFmt: "yuv420p" }],
    ["an odd h264 side", { ...OPAQUE, width: 321 }],
    ["a time base that is not 1/fps", { ...OPAQUE, timeBase: r(1, 30) }],
    ["a full-range colour", { ...OPAQUE, color: { ...OPAQUE.color, range: "pc" } }],
    ["a non-BT.709 transfer", { ...OPAQUE, color: { ...OPAQUE.color, transfer: "smpte2084" } }],
    ["no encode settings", { ...OPAQUE, encode: undefined }],
    ["an unknown preset", { ...OPAQUE, encode: { crf: 18, preset: "placebo" } }],
  ])("BR02 refuses a profile with %s", (_name, profile) => {
    refuses(windowChunk(), changed(windowChunk(), { profile }));
  });
});

describe("transition_window (frames-split §7.17)", () => {
  it("BW01 accepts a window chunk of two clips inside the window", () => {
    expect(miniToolPlanRecipeSchema.parse(windowChunk())).toEqual(windowChunk());
    const tail = changed(windowChunk(), { frames: { start: 80, end: 90 }, transition: "wipeRight" });
    expect(miniToolPlanRecipeSchema.parse(tail)).toEqual(tail);
  });

  it.each([
    ["one clip", { clips: [windowClips()[0]] }],
    ["three clips", { clips: [...windowClips(), windowClips()[0]] }],
    ["a clip without its grid", { "clips.1.grid": undefined }],
    ["a clip without its placement", { "clips.1.placement": undefined }],
    ["frames before the window", { frames: { start: 74, end: 90 } }],
    ["frames past the window", { frames: { start: 75, end: 91 } }],
    ["empty frames", { frames: { start: 80, end: 80 } }],
    ["a zero-frame window", { window: { startFrame: 75, frameCount: 0 } }],
    ["a Cut", { transition: "cut" }],
    ["no profile", { profile: undefined }],
    ["a segment target instead of the profile", { profile: undefined, target: TARGET }],
  ])("BW02 refuses %s", (_name, edits) => {
    refuses(windowChunk(), changed(windowChunk(), edits));
  });

  it("BW04 each clip carries its own conversion: an HDR clip tone mapped with its plan matrix beside an SDR clip", () => {
    const parsed = miniToolPlanRecipeSchema.parse(windowChunk()) as unknown as { clips: Recipe[] };
    expect(parsed.clips.map(({ colorMatrix, toneMap }) => ({ colorMatrix, toneMap }))).toEqual([HDR, SDR]);
  });

  it.each([
    ["a clip without its matrix", { "clips.0.colorMatrix": undefined }],
    ["a clip without its tone mapping", { "clips.0.toneMap": undefined }],
    ["a clip without its fitted rectangle", { "clips.0.fit": undefined }],
    ["an empty matrix", { "clips.1.colorMatrix": "" }],
    ["an unknown tone mapping", { "clips.0.toneMap": "hdr10" }],
    ["one conversion for the whole window instead of per clip", { "clips.0.colorMatrix": undefined, "clips.0.toneMap": undefined, "clips.1.colorMatrix": undefined, "clips.1.toneMap": undefined, colorMatrix: "bt709", toneMap: "none" }],
  ])("BW05 refuses %s", (_name, edits) => {
    refuses(windowChunk(), changed(windowChunk(), edits));
  });

  // §13.5 入点与出点 row: a second clip at another rate keeps its own grid and its in-point on that grid.
  it("BW06 accepts a second clip on its own 24 fps grid with an in-point that is no output frame", () => {
    const mixed = changed(windowChunk(), { "clips.1.grid": GRID_24, "clips.1.placement": { startFrame: 75, inFrame: 48 } });
    expect(miniToolPlanRecipeSchema.parse(mixed)).toEqual(mixed);
  });

  it("BW03 a job binds both clip inputs; a clip on an unbound input is refused", () => {
    expect(miniToolPlanJobRequestSchema.safeParse(job(windowChunk(), [SOURCE_A, SOURCE_B])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(windowChunk(), [SOURCE_A])).success).toBe(false);
  });
});

describe("chunk_encode with the transition profile (frames-split §7.17)", () => {
  it("BC01 accepts an encode chunk with the profile and its placement and keeps one without either", () => {
    const withProfile = { ...encodeChunk(), profile: OPAQUE, placement: { startFrame: 0, inFrame: 0 }, frames: { start: 0, end: 30 } };
    expect(miniToolPlanRecipeSchema.parse(withProfile)).toEqual(withProfile);
    expect(miniToolPlanRecipeSchema.parse(encodeChunk())).toEqual(encodeChunk());
  });

  it("BC02 refuses an encode chunk with an invalid profile", () => {
    const control = { ...encodeChunk(), profile: OPAQUE, placement: { startFrame: 0, inFrame: 0 }, frames: { start: 0, end: 30 } };
    refuses(control, { ...control, profile: { ...OPAQUE, alpha: true } });
  });

  // With the profile the frames are output frames, so a 24 fps clip of 100 grid frames may cover output frames past 100.
  it("BC04 an encode chunk with the profile counts its frames on the output grid, not its clip's grid", () => {
    const second = { ...encodeChunk(), inputId: SOURCE_B, grid: { ...GRID_24, frameCount: 100, realFrameCount: 100 }, profile: OPAQUE, placement: { startFrame: 75, inFrame: 48 }, frames: { start: 90, end: 140 } };
    expect(miniToolPlanRecipeSchema.parse(second)).toEqual(second);
  });

  it.each([
    ["the profile without its placement", { ...encodeChunk(), profile: OPAQUE }],
    ["a placement without the profile", { ...encodeChunk(), placement: { startFrame: 0, inFrame: 0 } }],
    ["empty output frames", { ...encodeChunk(), profile: OPAQUE, placement: { startFrame: 0, inFrame: 0 }, frames: { start: 30, end: 30 } }],
  ])("BC03 refuses %s", (_name, bad) => {
    expect(miniToolPlanRecipeSchema.safeParse(encodeChunk()).success).toBe(true);
    expect(miniToolPlanRecipeSchema.safeParse(bad).success).toBe(false);
    // The control with the profile and its placement parses, so the refusal is the change's alone.
    expect(miniToolPlanRecipeSchema.safeParse({ ...encodeChunk(), profile: OPAQUE, placement: { startFrame: 0, inFrame: 0 } }).success).toBe(true);
  });
});

describe("the transition stitch (frames-split §7.17 stitch row)", () => {
  it("BS01 accepts the two clips' audio entries with a crossfade, a silent clip and a Cut", () => {
    expect(miniToolPlanRecipeSchema.parse(transitionStitch())).toEqual(transitionStitch());
    const cut = changed(transitionStitch(), { crossfade: null, "clips.1.audio": true });
    expect(miniToolPlanRecipeSchema.parse(cut)).toEqual(cut);
  });

  it.each([
    ["one clip", { clips: [stitchClips()[0]] }],
    ["a zero-frame crossfade", { crossfade: { startFrame: 75, frameCount: 0 } }],
    ["no profile", { profile: undefined }],
    ["the single-source audio beside the clips", { audio: true }],
    ["a chunk on a clip input", { chunks: [{ inputId: SOURCE_A, frames: { start: 0, end: 195 } }] }],
  ])("BS02 refuses %s", (_name, edits) => {
    refuses(transitionStitch(), changed(transitionStitch(), edits));
  });

  it("BS03 a job binds the chunks and both clips; an unbound clip is refused", () => {
    expect(miniToolPlanJobRequestSchema.safeParse(job(transitionStitch(), [CHUNK, SOURCE_A, SOURCE_B])).success).toBe(true);
    expect(miniToolPlanJobRequestSchema.safeParse(job(transitionStitch(), [CHUNK, SOURCE_A])).success).toBe(false);
  });

  // §13.5: the second clip's audio starts at its own-grid in-point, so the stitch keeps that grid and in-point.
  it("BS04 accepts a second clip on its own 24 fps grid with its own-grid in-point", () => {
    const mixed = changed(transitionStitch(), { "clips.1.grid": GRID_24, "clips.1.placement": { startFrame: 75, inFrame: 48 } });
    expect(miniToolPlanRecipeSchema.parse(mixed)).toEqual(mixed);
  });
});
