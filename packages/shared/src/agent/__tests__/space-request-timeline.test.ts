// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a Timeline (inner#1451): the Agent asks for a whole Timeline or a
 * span of seconds of it, the page answers with what it read and how far the
 * listing went, and each message says where the user is on the current
 * Timeline. Whether `seconds` names a Timeline is checked by the tool in
 * domain, which knows each Space's type.
 */
import { describe, it, expect } from "vitest";

import { chatMessageSchema, sharedSpaceSchema, spaceContentReadable, spaceRequestInputSchema } from "@shared/index.js";

/** What a read Timeline says about its listing when every clip went in full. */
const LISTED_IN_FULL = { detail: "full", clips_total: 3, clips_listed: 3 };

/** A whole Timeline, read. */
const READ_TIMELINE = {
  id: "t1",
  name: "Cut",
  kind: "timeline",
  state: "read",
  content: "{\"tracks\":[]}",
  total_chars: 13,
  timeline: LISTED_IN_FULL,
};

/**
 * Whether the request schema takes a value.
 * @param value - What the model would send.
 * @returns True when it parses.
 */
function takesRequest(value: unknown): boolean {
  return spaceRequestInputSchema.safeParse(value).success;
}

/**
 * Whether the Space-level schema takes a value.
 * @param value - One Space's read result as the browser would send it.
 * @returns True when it parses.
 */
function takesSpace(value: unknown): boolean {
  return sharedSpaceSchema.safeParse(value).success;
}

describe("which Spaces have content to read", () => {
  it("reads a Timeline as well as a canvas and a document", () => {
    expect(spaceContentReadable("timeline")).toBe(true);
    expect(spaceContentReadable("canvas")).toBe(true);
    expect(spaceContentReadable("document")).toBe(true);
  });

  it("still reads neither a 3D Space nor a Motion Space", () => {
    expect(spaceContentReadable("3d")).toBe(false);
    expect(spaceContentReadable("web_animation")).toBe(false);
  });
});

describe("asking for a span of a Timeline", () => {
  it("takes seconds from a start of 0 or more, its end optional", () => {
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: 0 } }] })).toBe(true);
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: 12.5, to: 30 } }] })).toBe(true);
  });

  it("refuses a negative start and an end not after its start", () => {
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: -1 } }] })).toBe(false);
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: 10, to: 10 } }] })).toBe(false);
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: 10, to: 4 } }] })).toBe(false);
  });

  it("asks for one part only: seconds never beside blocks or nodes", () => {
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: 0 }, blocks: { from: 1 } }] })).toBe(false);
    expect(takesRequest({ spaces: [{ id: "t1", seconds: { from: 0 }, node_ids: ["n1"] }] })).toBe(false);
  });
});

describe("a Timeline as the browser read it", () => {
  it("carries how far its listing went", () => {
    expect(takesSpace(READ_TIMELINE)).toBe(true);
    expect(takesSpace({ ...READ_TIMELINE, timeline: undefined })).toBe(false);
  });

  it("says where to read on from when clips were left out, and only then", () => {
    const cut = { detail: "brief", clips_total: 900, clips_listed: 700, listed_until_seconds: 1204.5 };
    expect(takesSpace({ ...READ_TIMELINE, timeline: cut })).toBe(true);
    expect(takesSpace({ ...READ_TIMELINE, timeline: { ...cut, listed_until_seconds: undefined } })).toBe(false);
    expect(takesSpace({ ...READ_TIMELINE, timeline: { ...LISTED_IN_FULL, listed_until_seconds: 4 } })).toBe(false);
  });

  it("never lists more clips than there are", () => {
    expect(takesSpace({ ...READ_TIMELINE, timeline: { detail: "full", clips_total: 2, clips_listed: 3 } })).toBe(false);
  });

  it("is the only kind that carries a listing record", () => {
    const canvas = {
      id: "c1", name: "Cast", kind: "canvas", state: "read", content: "{}", total_chars: 2,
      detail: { selected_total: 0, selected_whole: 0, slim: false, texts_cut: 0, names_only: 0, edges_not_listed: 0, nodes_not_listed: 0, groups_not_listed: 0 },
      timeline: LISTED_IN_FULL,
    };
    expect(takesSpace(canvas)).toBe(false);
  });

  it("repeats the span it was asked for", () => {
    const span = { seconds: { from: 60, to: 120 } };
    const parsed = sharedSpaceSchema.safeParse({ ...READ_TIMELINE, part: span });
    expect(parsed.success && "part" in parsed.data ? parsed.data.part : undefined).toEqual(span);
    expect(takesSpace({ id: "t1", name: "Cut", kind: "timeline", state: "failed", part: span })).toBe(true);
  });
});

describe("where the user is on the current Timeline, as each message says", () => {
  const base = {
    project_id: "11111111-1111-4111-8111-111111111111",
    conversation_id: "22222222-2222-4222-8222-222222222222",
    id: "33333333-3333-4333-8333-333333333333",
    message: "Is this clip too long?",
  };
  const onTimeline = { ...base, spaces: [{ id: "t1", name: "Cut", kind: "timeline" }], current_space_id: "t1" };
  const view = { playhead_seconds: 14.25, selected_clip: { id: "k1", name: "beach-02.mp4", kind: "video", seconds: [12, 21] } };

  it("carries the playhead and the selected clip when the current Space is a Timeline", () => {
    const parsed = chatMessageSchema.safeParse({ ...onTimeline, timeline_view: view });
    expect(parsed.success && (parsed.data as Record<string, unknown>).timeline_view).toEqual(view);
  });

  it("carries the playhead alone when no clip is selected", () => {
    const parsed = chatMessageSchema.safeParse({ ...onTimeline, timeline_view: { playhead_seconds: 0 } });
    expect(parsed.success && (parsed.data as Record<string, unknown>).timeline_view).toEqual({ playhead_seconds: 0 });
  });

  it("refuses a view of a Timeline when the current Space is something else", () => {
    const onCanvas = { ...base, spaces: [{ id: "c1", name: "Cast", kind: "canvas" }], current_space_id: "c1" };
    expect(chatMessageSchema.safeParse({ ...onCanvas, timeline_view: view }).success).toBe(false);
  });

  it("refuses a negative playhead and a selected clip that ends before it starts", () => {
    expect(chatMessageSchema.safeParse({ ...onTimeline, timeline_view: { playhead_seconds: -1 } }).success).toBe(false);
    const backwards = { playhead_seconds: 0, selected_clip: { ...view.selected_clip, seconds: [9, 3] } };
    expect(chatMessageSchema.safeParse({ ...onTimeline, timeline_view: backwards }).success).toBe(false);
  });
});
