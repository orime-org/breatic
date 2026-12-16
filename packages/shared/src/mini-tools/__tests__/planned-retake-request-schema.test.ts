// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { miniToolById, miniToolPlannedRequestSchema, plannedStageJobs, VIDEO_TOOL_IDS, videoToolDraftSchema } from "@shared/mini-tools/index.js";

const id = (head: string, tail = 1): string => `${head}0000000-0000-4000-8000-00000000000${tail}`;
const hash = "a".repeat(64);
const presentationRef = { source: { toolInputId: hash, planSha256: "b".repeat(64) } };
const draft = (params: Record<string, unknown>): Record<string, unknown> => ({
  version: 1, draftId: id("6"), revision: id("7"), inputs: [], params, presentationRef,
  source: { nodeId: id("3"), canonicalURL: "https://assets.example.test/video/source.mp4", mediaInfo: { width: 1280, height: 720, duration: 8, mimeType: "video/mp4" } },
});
const RETAKE = {
  project_id: id("1"), space_id: id("2"), run_id: id("5"), presentation_ref: presentationRef, tool: "video.retake",
  draft: draft({ range: { start: 48, end: 144 }, prompt: "He waves." }), analysis_refs: [],
  outputs: [{ outputIndex: 0, nodeId: id("4"), recipe: { kind: "retake" } }],
};
const accepted = (value: unknown): boolean => miniToolPlannedRequestSchema.safeParse(value).success;

describe("video.retake (inner#2262)", () => {
  it("RQ01 is a planned video tool with one video output", () => {
    expect(VIDEO_TOOL_IDS).toContain("video.retake");
    expect(miniToolById("video.retake")).toMatchObject({ source: "video", run: { kind: "planned" }, labelKey: "canvas.miniTool.video.retake.label", outputs: [{ modality: "video", namePrefix: "RETAKE" }] });
  });

  it("RQ02 takes a request of one span, one prompt and one output", () => {
    expect(miniToolPlannedRequestSchema.parse(RETAKE)).toEqual(RETAKE);
  });

  it("RQ03 refuses an analysis, a second output or another tool's recipe", () => {
    const analysis = { version: 1, draftId: id("6"), toolId: "video.erase", kind: "tracked_mask", analysisRunId: id("8"), inputFingerprint: hash };
    expect(accepted({ ...RETAKE, analysis_refs: [analysis] })).toBe(false);
    expect(accepted({ ...RETAKE, outputs: [...RETAKE.outputs, { outputIndex: 1, nodeId: id("4", 2), recipe: { kind: "retake" } }] })).toBe(false);
    expect(accepted({ ...RETAKE, outputs: [{ ...RETAKE.outputs[0], recipe: { kind: "erase" } }] })).toBe(false);
  });

  it.each([
    ["an empty span", { range: { start: 48, end: 48 }, prompt: "" }],
    ["a span in fractions of a frame", { range: { start: 48.5, end: 144 }, prompt: "" }],
    ["no prompt field", { range: { start: 48, end: 144 } }],
    ["a region", { range: { start: 48, end: 144 }, prompt: "", region: { box: null, points: [] } }],
  ])("RQ04 a draft refuses %s", (_name, params) => {
    expect(videoToolDraftSchema("video.retake").safeParse(draft(params)).success).toBe(false);
  });

  it("RQ05 a draft keeps an empty prompt while it is edited", () => {
    const value = draft({ range: { start: 48, end: 144 }, prompt: "" });
    expect(videoToolDraftSchema("video.retake").parse(value)).toEqual(value);
  });

  it.each([1, 2])("RQ06 sends its %i stills at once, then the composite chunks, then one stitch", (stills) => {
    expect(plannedStageJobs({ stills, composite: [{ start: 0, end: 96 }, { start: 96, end: 192 }] })).toEqual([
      { stage: "prepare", jobs: stills }, { stage: "model_composite", jobs: 2 }, { stage: "stitch", jobs: 1 },
    ]);
  });
});
