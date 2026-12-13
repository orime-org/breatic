// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";
import { miniToolAnalysisInputSchema, miniToolAnalysisRequestSchema } from "@shared/mini-tools/index.js";

// Read by name so this file compiles before the people member is exported (restore DD analysis-input people row).
const { peopleAnalysisInputSchema } = miniTools as unknown as { peopleAnalysisInputSchema: { shape: { kind: { value: string } } } };

// Execution design §12.6 联合下标 row: with tracked_mask back in the analysis input union, every place that picked a member
// by `options[n]` picks it by kind, so each request kind keeps exactly its own editable parameters.
const identity = {
  analysisRunId: "10000000-0000-4000-8000-000000000001", projectId: "20000000-0000-4000-8000-000000000001", spaceId: "30000000-0000-4000-8000-000000000001",
  hostNodeId: "40000000-0000-4000-8000-000000000001", draftId: "50000000-0000-4000-8000-000000000001", revision: "60000000-0000-4000-8000-000000000001",
  source: { nodeId: "40000000-0000-4000-8000-000000000001", canonicalURL: "https://media.example.test/source.mp4", mediaInfo: { width: 960, height: 540, duration: 5, mimeType: "video/mp4" } },
  presentationRef: { source: { toolInputId: "a".repeat(64), planSha256: "b".repeat(64) } },
};
const trackingParams = { range: { start: 10, end: 60 }, anchor: { frameIndex: 20 }, region: { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, points: [] }, trackingPrompt: "the red car" };
const TRACKED = { ...identity, kind: "tracked_mask", params: trackingParams };
const SCENE_CUTS = { ...identity, kind: "scene_cuts", params: { range: { start: 0, end: 125 } } };
const PEOPLE = { ...identity, kind: "people", params: { anchor: { frameIndex: 20 } } };

describe("analysis requests by kind (execution design §12.6)", () => {
  // inner#2047 (execution design §13.4 人物识别 row): the people analysis is restored as its own named member.
  it("AR01 the analysis input union holds people, scene_cuts and tracked_mask", () => {
    expect(miniToolAnalysisInputSchema.options.map((option) => option.shape.kind.value).sort()).toEqual(["people", "scene_cuts", "tracked_mask"]);
    expect(peopleAnalysisInputSchema.shape.kind.value).toBe("people");
  });

  it("AR02 accepts a tracking request with its range, anchor, region and tracking prompt", () => {
    expect(miniToolAnalysisRequestSchema.parse(TRACKED)).toEqual(TRACKED);
  });

  it.each([
    ["no anchor", { range: trackingParams.range, region: trackingParams.region, trackingPrompt: "" }],
    ["no region", { range: trackingParams.range, anchor: trackingParams.anchor, trackingPrompt: "" }],
    ["a fractional range", { ...trackingParams, range: { start: 0.5, end: 60 } }],
    ["a scene_cuts parameter", { ...trackingParams, cuts: [12] }],
  ])("AR03 refuses a tracking request with %s", (_name, params) => {
    expect(miniToolAnalysisRequestSchema.safeParse({ ...TRACKED, params }).success).toBe(false);
  });

  it("AR04 a scene_cuts request still takes only its range", () => {
    expect(miniToolAnalysisRequestSchema.parse(SCENE_CUTS)).toEqual(SCENE_CUTS);
    expect(miniToolAnalysisRequestSchema.safeParse({ ...SCENE_CUTS, params: { ...SCENE_CUTS.params, anchor: { frameIndex: 3 } } }).success).toBe(false);
    expect(miniToolAnalysisRequestSchema.safeParse({ ...SCENE_CUTS, params: trackingParams }).success).toBe(false);
  });

  // Restore DD analysis-request people row: a people request edits its anchor alone.
  it("AR05 a people request takes only its anchor grid frame", () => {
    expect(miniToolAnalysisRequestSchema.parse(PEOPLE)).toEqual(PEOPLE);
    expect(miniToolAnalysisRequestSchema.safeParse({ ...PEOPLE, params: { anchor: { frameIndex: 20.5 } } }).success).toBe(false);
    expect(miniToolAnalysisRequestSchema.safeParse({ ...PEOPLE, params: { ...PEOPLE.params, range: { start: 0, end: 60 } } }).success).toBe(false);
    expect(miniToolAnalysisRequestSchema.safeParse({ ...PEOPLE, params: {} }).success).toBe(false);
  });
});
