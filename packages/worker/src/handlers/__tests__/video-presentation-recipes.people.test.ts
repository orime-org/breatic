// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The people recipes on the frozen version's frame grid (inner#2047 execution design §13.4 人物识别 row; frames-split §7.16,
 * §7.17 人物检测锚帧 and frame rows; restore DD worker rows `peopleRecipeOf` and test W01, shared and ingest rows for the
 * frame recipe's `crop`).
 *
 * `peopleRecipeOf` names the anchor's grid frame of the tool input it is given, with the version's grid and source, the
 * version's PNG target in the display geometry and the frozen detector profile. A person's thumbnail is a `frame` recipe of
 * the same grid frame and target with a `crop` whose source size is the display size: the plan schema keeps that crop.
 */
import { describe, expect, it } from "vitest";
import { miniToolPlanRecipeSchema, type MiniToolPlanDetectorProfile, type MiniToolPlanRecipe, type VideoPresentationVersion } from "@breatic/shared";
import { frozenVersion } from "../mini-tool/__tests__/frozen-presentation.js";
import * as recipes from "../video-presentation-recipes.js";

/** The people recipe builder §13.4 restores; read through the namespace so collection works before it exists. */
type PeopleRecipeOf = (version: VideoPresentationVersion, input: recipes.ToolInput, frameIndex: number, profile: MiniToolPlanDetectorProfile) => MiniToolPlanRecipe;
const peopleRecipeOf: PeopleRecipeOf = (...args) => {
  const build = (recipes as unknown as { peopleRecipeOf?: PeopleRecipeOf }).peopleRecipeOf;
  if (build === undefined) throw new Error("video-presentation-recipes.ts has no peopleRecipeOf");
  return build(...args);
};

const PROFILE = { id: "detector", version: "1", weightsHash: null, params: {} };
const GRID = { fps: { numerator: 25, denominator: 1 }, gridStart: { numerator: 0, denominator: 1 }, frameCount: 96, realFrameCount: 96 };
const KEYFRAMES = { earliestKeyframeTime: 0, maxKeyframeInterval: 1.92, allKeyframes: false };
const BINDING = "70000000-0000-4000-8000-000000000001";

describe("the people detector recipe (§7.17 人物检测锚帧 row)", () => {
  it("W01 reads the anchor's grid frame of the original bound under the binding's id, in the display PNG target, with the frozen profile", () => {
    const version = frozenVersion();
    const recipe = peopleRecipeOf(version, recipes.originalInputOf(version, "video/source.mp4", BINDING), 7, PROFILE);
    expect(recipe).toEqual({ kind: "people", inputId: BINDING, grid: GRID, source: { kind: "original", keyframes: KEYFRAMES }, frameIndex: 7,
      target: { width: 320, height: 180, colorMatrix: "bt709", toneMap: "none", pngBitDepth: 8, alpha: "none" }, profile: PROFILE });
    expect(miniToolPlanRecipeSchema.parse(recipe)).toEqual(recipe);
  });

  it("W01 a portrait version's people target is its display geometry", () => {
    const version = frozenVersion({ width: 180, height: 320 });
    expect(peopleRecipeOf(version, recipes.originalInputOf(version, "k", BINDING), 0, PROFILE)).toMatchObject({ target: { width: 180, height: 320 } });
  });

  it("W01 an anchor off the grid is refused by the plan schema", () => {
    const version = frozenVersion();
    expect(miniToolPlanRecipeSchema.safeParse(peopleRecipeOf(version, recipes.originalInputOf(version, "k", BINDING), 96, PROFILE)).success).toBe(false);
  });
});

describe("a person's thumbnail is the anchor frame with a display crop (§13.4: crop 在 shared、ingest、worker 三处加回)", () => {
  it("the thumbnail frame of the people recipe's grid frame and target keeps its crop in the plan schema", () => {
    const version = frozenVersion();
    const anchor = peopleRecipeOf(version, recipes.originalInputOf(version, "k", BINDING), 48, PROFILE) as Extract<MiniToolPlanRecipe, { kind: "people" }> & Record<string, unknown>;
    const thumbnail = { kind: "frame", inputId: anchor.inputId, grid: anchor.grid, source: anchor.source, frameIndex: anchor.frameIndex, target: anchor.target,
      crop: { sourceWidth: 320, sourceHeight: 180, rect: { x: 40, y: 20, width: 80, height: 60 } } };
    expect(miniToolPlanRecipeSchema.parse(thumbnail)).toEqual(thumbnail);
  });

  it("the crop's source size is the frozen display size, for a portrait version too", () => {
    const version = frozenVersion({ width: 180, height: 320 });
    const { recipe } = recipes.frameRecipeOf(version, recipes.originalInputOf(version, "k", BINDING), 3);
    const thumbnail = { ...recipe, crop: { sourceWidth: 180, sourceHeight: 320, rect: { x: 20, y: 40, width: 40, height: 120 } } };
    expect(miniToolPlanRecipeSchema.parse(thumbnail)).toEqual(thumbnail);
    expect(miniToolPlanRecipeSchema.safeParse({ ...recipe, crop: { sourceWidth: 320, sourceHeight: 180, rect: { x: 20, y: 40, width: 40, height: 120 } } }).success).toBe(false);
  });
});
