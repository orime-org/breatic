// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 restore DD shared rows planVideoDialogues and chunkVideoOutputs (restored from the old video-plan test's
 * "bounded container chunks" and "complete dialogue clock" groups): admission freezes every dialogue row with its registered
 * audio duration; A is the latest row end, cut_off takes min(V, A), silence max(V, A) and the other modes A (execution design
 * §9.2), every row keeping its explicit start. The people analysis spreads its thumbnails over container jobs with
 * `chunkVideoOutputs`. Read from the mini-tools entry by name so this compiles before they exist.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

interface Dialogue { dialogueId: string; personId: string; audioInputId: string; startTime: number; duration: number }
type SyncMode = "cut_off" | "silence" | "loop" | "bounce" | "remap";
const api = miniTools as unknown as {
  chunkVideoOutputs: <T>(outputs: readonly T[], chunkSize: number) => T[][];
  planVideoDialogues: (input: { videoDuration: number; dialogues: readonly Dialogue[]; syncMode: SyncMode }) => { duration: number; dialogues: Dialogue[] };
};
const dialogues: Dialogue[] = [
  { dialogueId: "10000000-0000-4000-8000-000000000001", personId: "person-a", audioInputId: "20000000-0000-4000-8000-000000000001", startTime: 0, duration: 4 },
  { dialogueId: "10000000-0000-4000-8000-000000000002", personId: "person-a", audioInputId: "20000000-0000-4000-8000-000000000002", startTime: 1.25, duration: 4 },
  { dialogueId: "10000000-0000-4000-8000-000000000003", personId: "person-a", audioInputId: "20000000-0000-4000-8000-000000000001", startTime: 3, duration: 7 },
];

describe("lip-sync plan entry points", () => {
  it("exports the dialogue planner and the output chunker", () => {
    expect(["chunkVideoOutputs", "planVideoDialogues"].filter((key) => !(key in miniTools))).toEqual([]);
  });
});

describe("bounded container chunks", () => {
  it("keeps all seventeen output identities and recipes across eight-output jobs", () => {
    const outputs = Array.from({ length: 17 }, (_, outputIndex) => ({ outputIndex, recipe: { kind: "frame", frameIndex: outputIndex } }));
    const chunks = api.chunkVideoOutputs(outputs, 8);
    expect(chunks.map((chunk) => chunk.length)).toEqual([8, 8, 1]);
    expect(chunks.flat()).toEqual(outputs);
    expect(chunks[2]).toEqual([outputs[16]]);
  });

  it("preserves arbitrary complete output sequences without mutation", () => {
    fc.assert(fc.property(fc.array(fc.integer()), fc.integer({ min: 1, max: 16 }), (outputs, cap) => {
      const before = [...outputs];
      const chunks = api.chunkVideoOutputs(outputs, cap);
      expect(chunks.flat()).toEqual(before);
      expect(outputs).toEqual(before);
      expect(chunks.map((chunk) => chunk.length)).toEqual(Array.from({ length: Math.ceil(outputs.length / cap) }, (_, index) => Math.min(cap, outputs.length - index * cap)));
    }));
  });

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])("rejects an invalid per-job capacity %s", (cap) => {
    expect(() => api.chunkVideoOutputs([1, 2], cap)).toThrow();
  });
});

describe("complete dialogue clock (execution design §9.2)", () => {
  it("rejects a non-finite derived audio endpoint from finite row values", () => {
    const overflow = [{ ...dialogues[0]!, startTime: Number.MAX_VALUE, duration: Number.MAX_VALUE }];
    expect(() => api.planVideoDialogues({ videoDuration: 5, dialogues: overflow, syncMode: "silence" })).toThrow();
  });

  it.each<SyncMode>(["cut_off", "silence", "loop", "bounce", "remap"])("retains every independent row in %s mode", (syncMode) => {
    expect(api.planVideoDialogues({ videoDuration: 5, dialogues, syncMode })).toEqual({ duration: syncMode === "cut_off" ? 5 : 10, dialogues });
  });

  it.each([
    ["cut_off", 2],
    ["silence", 5],
    ["loop", 2],
    ["bounce", 2],
    ["remap", 2],
  ] as const)("applies the complete %s duration rule to a shorter audio stem", (syncMode, duration) => {
    const shorter = [{ ...dialogues[0]!, startTime: 0, duration: 2 }];
    expect(api.planVideoDialogues({ videoDuration: 5, dialogues: shorter, syncMode })).toEqual({ duration, dialogues: shorter });
  });

  it("retains explicit start positions and overlapping audio for the same person", () => {
    const before = structuredClone(dialogues);
    const plan = api.planVideoDialogues({ videoDuration: 5, dialogues, syncMode: "loop" });
    expect(plan.dialogues.map((row) => [row.dialogueId, row.personId, row.audioInputId, row.startTime])).toEqual(before.map((row) => [row.dialogueId, row.personId, row.audioInputId, row.startTime]));
    expect(dialogues).toEqual(before);
    expect(plan.duration).toBe(10);
  });

  it.each([
    ["no row", []],
    ["two rows sharing a dialogue id", [dialogues[0]!, { ...dialogues[1]!, dialogueId: dialogues[0]!.dialogueId }]],
    ["a row without its registered duration", [{ ...dialogues[0]!, duration: 0 }]],
    ["a negative start", [{ ...dialogues[0]!, startTime: -1 }]],
  ])("refuses %s", (_name, rows) => {
    expect(() => api.planVideoDialogues({ videoDuration: 5, dialogues: rows as Dialogue[], syncMode: "loop" })).toThrow();
  });
});
