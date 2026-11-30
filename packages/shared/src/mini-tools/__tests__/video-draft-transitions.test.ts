// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 (execution design §13.5 入点与出点, 类型与时长 and 受理 rows; frames-split §7.13 Dv): the transitions draft,
 * restored from the `video.transitions` cases of the deleted `video-draft.test.ts` onto each clip's own grid.
 *
 * - `video.transitions` is one of `VIDEO_TOOL_IDS`; its draft keeps `params.clips`, each clip's `in`/`out` whole frame numbers
 *   on its own grid (`out > in`) and its transition `{ kind, duration }` with the duration in seconds.
 * - Its `presentationRef` maps each clip input's id to `{ toolInputId, planSha256 }`, and `readVideoToolDraft` reads the
 *   draft as current only when every input's ref is the selected one's; otherwise stale, keeping its values.
 *
 * Read from the mini-tools entry by name so this compiles before the tool exists.
 */
import { describe, expect, it } from "vitest";
import * as miniTools from "@shared/mini-tools/index.js";

type Ref = { toolInputId: string; planSha256: string };
type Reading = { state: string; draft?: unknown };
interface DraftApi {
  VIDEO_TOOL_IDS: readonly string[];
  videoToolDraftSchema: (toolId: string) => { parse: (value: unknown) => unknown; safeParse: (value: unknown) => { success: boolean } };
  videoToolTimelineClipSchema: { parse: (value: unknown) => unknown; safeParse: (value: unknown) => { success: boolean } };
  readVideoToolDraft: (toolId: string, value: unknown, presentationRef?: Readonly<Record<string, Ref>>) => Reading;
}
const api = miniTools as unknown as DraftApi;
const HOST = "30000000-0000-4000-8000-000000000001";
const CURRENT = "40000000-0000-4000-8000-000000000001";
const PICKED = "40000000-0000-4000-8000-000000000002";
const ref = (letter: string): Ref => ({ toolInputId: letter.repeat(64), planSha256: "d".repeat(64) });
const media = { width: 960, height: 540, duration: 5, mimeType: "video/mp4" };
const first = { clipId: "50000000-0000-4000-8000-000000000001", inputId: CURRENT, in: 30, out: 120, transition: { kind: "fade", duration: 0.5 } };
const second = { clipId: "50000000-0000-4000-8000-000000000002", inputId: PICKED, in: 48, out: 144, transition: { kind: "cut", duration: 0 } };

/**
 * A complete transitions draft with a ref per clip input.
 * @returns A fresh draft.
 */
function draft(): Record<string, unknown> {
  return {
    version: 1, draftId: "10000000-0000-4000-8000-000000000001", revision: "20000000-0000-4000-8000-000000000001",
    source: { nodeId: HOST, canonicalURL: "https://media.example.test/current.mp4", mediaInfo: media },
    inputs: [
      { inputId: CURRENT, url: "https://media.example.test/current.mp4", mediaInfo: media, sourceNodeId: HOST },
      { inputId: PICKED, url: "https://media.example.test/picked.mp4", mediaInfo: media },
    ],
    presentationRef: { [CURRENT]: ref("a"), [PICKED]: ref("b") },
    params: { clips: [first, second] },
  };
}

describe("the transitions draft (§13.5; frames-split §7.13)", () => {
  it("is a planned video tool with a collaborative draft", () => {
    expect(api.VIDEO_TOOL_IDS).toContain("video.transitions");
  });

  it("preserves two clips trimmed on their own grids, a transition length in seconds and a ref per input", () => {
    expect(api.videoToolDraftSchema("video.transitions").parse(draft())).toEqual(draft());
  });

  it.each([
    ["a fractional in-point", { ...second, in: 48.5 }],
    ["a fractional out-point", { ...second, out: 143.2 }],
    ["an out-point at the in-point", { ...second, out: 48 }],
    ["a negative in-point", { ...second, in: -1 }],
    ["a negative transition length", { ...second, transition: { kind: "fade", duration: -0.1 } }],
    ["an unknown transition", { ...second, transition: { kind: "zoom", duration: 0.5 } }],
  ])("refuses a clip with %s", (_name, bad) => {
    expect(api.videoToolTimelineClipSchema.safeParse(second).success).toBe(true);
    expect(api.videoToolTimelineClipSchema.safeParse(bad).success).toBe(false);
  });

  it("keeps a transition length that is no whole number of frames, since it is seconds", () => {
    const clip = { ...first, transition: { kind: "wipeRight", duration: 1001 / 30000 } };
    expect(api.videoToolTimelineClipSchema.parse(clip)).toEqual(clip);
  });

  it("refuses two clips with one clip id", () => {
    const value = draft();
    expect(api.videoToolDraftSchema("video.transitions").safeParse(value).success).toBe(true);
    expect(api.videoToolDraftSchema("video.transitions").safeParse({ ...value, params: { clips: [first, { ...second, clipId: first.clipId }] } }).success).toBe(false);
  });

  it("reads the draft as current only when every input's ref is the selected one's", () => {
    const value = draft();
    expect(api.readVideoToolDraft("video.transitions", value, { [CURRENT]: ref("a"), [PICKED]: ref("b") })).toEqual({ state: "supported", draft: value });
    expect(api.readVideoToolDraft("video.transitions", value, { [CURRENT]: ref("a"), [PICKED]: ref("c") })).toEqual({ state: "stale", draft: value });
    expect(api.readVideoToolDraft("video.transitions", value, { [CURRENT]: ref("c"), [PICKED]: ref("b") })).toEqual({ state: "stale", draft: value });
  });

  it("reads a draft without one input's ref as stale, keeping its values", () => {
    const value = { ...draft(), presentationRef: { [CURRENT]: ref("a") } };
    expect(api.readVideoToolDraft("video.transitions", value, { [CURRENT]: ref("a"), [PICKED]: ref("b") })).toEqual({ state: "stale", draft: value });
  });
});
