// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 the planned lip-sync request (restore DD planned-request-schema rows; frames-split §10.8 request row, frames-split
 * 第 945 行 "一次执行只引用一份 people 结果"): a public `{ kind: "lip-sync" }` recipe with no time or container capability, one
 * output, and exactly one people analysis reference; whether each row's personId belongs to it is admission's check.
 */
import { describe, expect, it } from "vitest";
import { miniToolExecutionRecipeSchema, miniToolPlannedRequestSchema, videoToolAnalysisRefs } from "@shared/mini-tools/index.js";

const ids = {
  project: "10000000-0000-4000-8000-000000000001",
  space: "20000000-0000-4000-8000-000000000001",
  source: "30000000-0000-4000-8000-000000000001",
  output: "40000000-0000-4000-8000-000000000001",
  other: "40000000-0000-4000-8000-000000000002",
  run: "50000000-0000-4000-8000-000000000001",
  draft: "60000000-0000-4000-8000-000000000001",
  revision: "70000000-0000-4000-8000-000000000001",
  analysis: "80000000-0000-4000-8000-000000000001",
  audio: "90000000-0000-4000-8000-000000000001",
};
const hash = "a".repeat(64);
const presentationRef = { source: { toolInputId: hash, planSha256: "b".repeat(64) } };
const source = { nodeId: ids.source, canonicalURL: "https://assets.example.test/video/source.mp4", mediaInfo: { width: 960, height: 540, duration: 5, mimeType: "video/mp4" } };
const people = { version: 1, draftId: ids.draft, toolId: "video.lip-sync", kind: "people", analysisRunId: ids.analysis, inputFingerprint: hash };
const LIP_SYNC = {
  project_id: ids.project, space_id: ids.space, run_id: ids.run, presentation_ref: presentationRef, tool: "video.lip-sync",
  draft: {
    version: 1, draftId: ids.draft, revision: ids.revision, source, presentationRef,
    inputs: [{ inputId: ids.audio, url: "https://assets.example.test/audio/voice.m4a", mediaInfo: { duration: 3, mimeType: "audio/mp4" } }],
    params: { anchor: { frameIndex: 12 }, dialogues: [{ dialogueId: "a0000000-0000-4000-8000-000000000001", personId: "person-1", analysisRunId: ids.analysis, audioInputId: ids.audio, startTime: 0 }], syncMode: "loop" },
  },
  analysis_refs: [people],
  outputs: [{ outputIndex: 0, nodeId: ids.output, recipe: { kind: "lip-sync" } }],
};
const accepted = (value: unknown): boolean => miniToolPlannedRequestSchema.safeParse(value).success;

describe("the planned lip-sync request (restore DD planned-request-schema rows)", () => {
  it("PL01 accepts one output over one people analysis", () => {
    expect(miniToolPlannedRequestSchema.parse(LIP_SYNC)).toEqual(LIP_SYNC);
  });

  it("PL02 the public recipe is its kind alone", () => {
    expect(miniToolExecutionRecipeSchema.safeParse({ kind: "lip-sync" }).success).toBe(true);
    expect(miniToolExecutionRecipeSchema.safeParse({ kind: "lip-sync", duration: 3 }).success).toBe(false);
  });

  it.each([
    ["no people analysis", []],
    ["two people analyses", [people, { ...people, analysisRunId: "80000000-0000-4000-8000-000000000002" }]],
    ["another tool's analysis", [{ ...people, toolId: "video.erase", kind: "tracked_mask" }]],
  ])("PL03 refuses %s", (_name, refs) => {
    expect(accepted(LIP_SYNC)).toBe(true);
    expect(accepted({ ...LIP_SYNC, analysis_refs: refs })).toBe(false);
  });

  it.each([
    ["a second output", { outputs: [...LIP_SYNC.outputs, { outputIndex: 1, nodeId: ids.other, recipe: { kind: "lip-sync" } }] }],
    ["another recipe", { outputs: [{ ...LIP_SYNC.outputs[0], recipe: { kind: "erase" } }] }],
    ["the source as its output", { outputs: [{ ...LIP_SYNC.outputs[0], nodeId: ids.source }] }],
  ])("PL04 refuses %s", (_name, change) => {
    expect(accepted({ ...LIP_SYNC, ...change })).toBe(false);
  });

  // The other planned tools still never take a people reference.
  it("PL05 an erase refuses a people reference", () => {
    const erase = {
      ...LIP_SYNC, tool: "video.erase", analysis_refs: [{ ...people, toolId: "video.erase" }],
      draft: { ...LIP_SYNC.draft, inputs: [], params: { range: { start: 0, end: 3 }, anchor: { frameIndex: 0 }, region: { box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, points: [] }, trackingPrompt: "" } },
      outputs: [{ outputIndex: 0, nodeId: ids.output, recipe: { kind: "erase" } }],
    };
    expect(accepted(erase)).toBe(false);
  });

  it("PL06 a node's references keep their stored order across the three analysis kinds, and each tool selects its own", () => {
    const nodeData = {
      "miniToolAnalysis:80000000-0000-4000-8000-000000000011": { ...people, analysisRunId: "80000000-0000-4000-8000-000000000011", toolId: "video.erase", kind: "tracked_mask" },
      "miniToolAnalysis:80000000-0000-4000-8000-000000000012": { ...people, analysisRunId: "80000000-0000-4000-8000-000000000012" },
      "miniToolAnalysis:80000000-0000-4000-8000-000000000013": { ...people, analysisRunId: "80000000-0000-4000-8000-000000000013", toolId: "video.split", kind: "scene_cuts" },
    };
    const references = videoToolAnalysisRefs(nodeData);
    expect(references.map((reference) => reference.kind)).toEqual(["tracked_mask", "people", "scene_cuts"]);
    // Widened to string: the tool id union has no lip-sync member until it is restored.
    const selected = references.filter((reference) => (reference.toolId as string) === "video.lip-sync");
    expect(miniToolPlannedRequestSchema.parse({ ...LIP_SYNC, analysis_refs: selected })).toEqual({ ...LIP_SYNC, analysis_refs: selected });
  });
});
