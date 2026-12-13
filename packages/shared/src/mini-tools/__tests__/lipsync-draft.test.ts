// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 lip-sync panel draft and tool entry (execution design §13.1; restore DD shared rows VIDEO_TOOL_IDS,
 * draftSchemas["video.lip-sync"], videoToolAnalysisRefSchema people member, tools.ts video.lip-sync entry):
 *
 * - `video.lip-sync` is a panel tool, so it has a `miniToolDraft:video.lip-sync` field.
 * - Its draft is a panel draft (with the selected version's `presentationRef`) whose params are the anchor grid frame, the
 *   dialogue rows (`dialogueId` unique, nullable `personId`, `analysisRunId`, `audioInputId`, a finite non-negative
 *   `startTime`), the duration mode and an optional selected model id.
 * - It references one `people` analysis; erase and split never reference one.
 * - The menu entry is planned, reads one video and writes one video named LIPSYNC, right after erase.
 *
 * Read from the mini-tools entry by name so this compiles before the tool exists.
 */
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type ObjectValue = Record<string, unknown>;
interface PresentationRef { source: { toolInputId: string; planSha256: string } }
type Schema = { parse: (value: unknown) => unknown; safeParse: (value: unknown) => { success: boolean } };
type Reading = { state: string; draft?: unknown; value?: unknown };
interface Spec { id: string; source: string; run: { kind: string }; icon: string; outputs?: { modality: string; namePrefix: string }[]; sourceParam?: string; sourceMany?: boolean }
const api = miniTools as unknown as {
  VIDEO_TOOL_IDS: readonly string[];
  videoToolDraftSchema: (toolId: string) => Schema;
  readVideoToolDraft: (toolId: string, value: unknown, presentationRef?: PresentationRef) => Reading;
  videoToolAnalysisRefSchema: Schema;
  videoToolAnalysisRefs: (data: Readonly<Record<string, unknown>>) => ObjectValue[];
  MINI_TOOLS: readonly Spec[];
  miniToolTaskType: (tool: string) => "image" | "video";
};

const TOOL = "video.lip-sync";
const draftId = "10000000-0000-4000-8000-000000000001";
const runId = "50000000-0000-4000-8000-000000000001";
const inputId = "40000000-0000-4000-8000-000000000001";
const dialogueId = "60000000-0000-4000-8000-000000000001";
const selected: PresentationRef = { source: { toolInputId: "a".repeat(64), planSha256: "b".repeat(64) } };
const source = { nodeId: "30000000-0000-4000-8000-000000000001", canonicalURL: "https://media.example.test/source.mp4", mediaInfo: { width: 960, height: 540, duration: 5, mimeType: "video/mp4" } };

/**
 * A complete lip-sync draft on the selected version.
 * @param params - Parameter overrides.
 * @returns The draft.
 */
function draft(params: ObjectValue = {}): ObjectValue {
  return {
    version: 1, draftId, revision: "20000000-0000-4000-8000-000000000001", source: structuredClone(source), presentationRef: selected,
    inputs: [{ inputId, url: "https://media.example.test/voice.m4a", mediaInfo: { duration: 5, mimeType: "audio/mp4" } }],
    params: { anchor: { frameIndex: 3 }, dialogues: [{ dialogueId, personId: null, analysisRunId: null, audioInputId: null, startTime: 0 }], syncMode: "cut_off", ...params },
  };
}
const row = { dialogueId, personId: "person-a", analysisRunId: runId, audioInputId: inputId, startTime: 0 };
const peopleRef = { version: 1, draftId, toolId: TOOL, kind: "people", analysisRunId: runId, inputFingerprint: "a".repeat(64) };

describe("the lip-sync panel tool (restore DD VIDEO_TOOL_IDS row)", () => {
  it("LD01 is a panel tool with its own draft field", () => {
    expect(api.VIDEO_TOOL_IDS).toContain(TOOL);
  });
});

describe("the lip-sync draft (restore DD draftSchemas row)", () => {
  it("LD02 keeps the anchor, every dialogue row, the duration mode, the selected model and the presentationRef", () => {
    const value = draft({ dialogues: [row], syncMode: "bounce", modelId: "sync-lipsync-3" });
    expect(api.videoToolDraftSchema(TOOL).parse(value)).toEqual(value);
    expect(api.readVideoToolDraft(TOOL, value, selected)).toEqual({ state: "supported", draft: value });
  });

  it("LD03 keeps a draft without a selected model (the default model runs)", () => {
    const value = draft();
    expect(api.videoToolDraftSchema(TOOL).parse(value)).toEqual(value);
  });

  it.each(["cut_off", "silence", "loop", "bounce", "remap"])("LD04 keeps the %s duration mode", (syncMode) => {
    expect(api.videoToolDraftSchema(TOOL).safeParse(draft({ syncMode })).success).toBe(true);
  });

  it.each([
    ["an unknown duration mode", { syncMode: "stretch" }],
    ["an anchor in seconds", { anchor: { time: 0.12 } }],
    ["a fractional anchor frame", { anchor: { frameIndex: 1.5 } }],
    ["an empty model id", { modelId: "" }],
  ])("LD05 refuses %s", (_name, params) => {
    expect(api.videoToolDraftSchema(TOOL).safeParse(draft(params)).success).toBe(false);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])("LD06 refuses a dialogue start time %s", (startTime) => {
    expect(api.videoToolDraftSchema(TOOL).safeParse(draft({ dialogues: [{ ...row, startTime }] })).success).toBe(false);
  });

  it("LD07 keeps several independent dialogue rows for one person", () => {
    const value = draft({ dialogues: [row, { ...row, dialogueId: "60000000-0000-4000-8000-000000000002", startTime: 1.25 }] });
    expect(api.videoToolDraftSchema(TOOL).parse(value)).toEqual(value);
  });

  it("LD08 requires distinct dialogue identities", () => {
    expect(api.videoToolDraftSchema(TOOL).safeParse(draft({ dialogues: [row, { ...row, startTime: 1.25 }] })).success).toBe(false);
  });

  // frames-split §7.13 Dv: the anchor is a frame of the selected version's grid.
  it("LD09 reads as stale under another version, and without a presentationRef, keeping its values", () => {
    const value = draft({ dialogues: [row] });
    const other = { source: { ...selected.source, planSha256: "c".repeat(64) } };
    expect(api.readVideoToolDraft(TOOL, value, other)).toEqual({ state: "stale", draft: value });
    const unbound: ObjectValue = { ...value };
    delete unbound.presentationRef;
    expect(api.readVideoToolDraft(TOOL, unbound, selected)).toEqual({ state: "stale", draft: unbound });
  });
});

describe("the lip-sync people reference (restore DD videoToolAnalysisRefSchema row)", () => {
  it("LD10 keeps a lip-sync reference to a people analysis", () => {
    expect(api.videoToolAnalysisRefSchema.parse(peopleRef)).toEqual(peopleRef);
    expect(api.videoToolAnalysisRefs({ [`miniToolAnalysis:${runId}`]: peopleRef })).toEqual([peopleRef]);
  });

  it("LD11 pairs lip-sync with people only, and people with lip-sync only", () => {
    for (const kind of ["tracked_mask", "scene_cuts"]) expect(api.videoToolAnalysisRefSchema.safeParse({ ...peopleRef, kind }).success).toBe(false);
    for (const toolId of ["video.erase", "video.split", "video.expand"]) expect(api.videoToolAnalysisRefSchema.safeParse({ ...peopleRef, toolId }).success).toBe(false);
  });
});

describe("the lip-sync menu entry (restore DD tools.ts row)", () => {
  it("LD12 is a planned video tool writing one LIPSYNC video from one source video", () => {
    const spec = api.MINI_TOOLS.find((tool) => tool.id === TOOL);
    expect(spec).toMatchObject({ source: "video", run: { kind: "planned" }, icon: "UserRound", outputs: [{ modality: "video", namePrefix: "LIPSYNC" }], sourceParam: "video", sourceMany: false });
    expect(api.miniToolTaskType(TOOL)).toBe("video");
  });

  it("LD13 sits right after erase in the menu", () => {
    const ids = api.MINI_TOOLS.map((tool) => tool.id);
    expect(ids.indexOf(TOOL)).toBe(ids.indexOf("video.erase") + 1);
  });
});
