// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where the user is on the current Timeline (inner#1451): each message names
 * the playhead and the selected clip, so "this clip" and "from here" have a
 * meaning, and the rest of the Timeline is read with the read tool.
 */

import { describe, it, expect } from "vitest";

import { continuationMessageForModel, userTurnForModel } from "@server/agent/user-turn.js";

const cut = { id: "t1", name: "Cut", kind: "timeline" as const };
const spaces = [cut];
const clip = { id: "k1", name: "beach-02.mp4", kind: "video" as const, seconds: [12, 21] as [number, number] };

/**
 * The turn's text for a message with these Space fields.
 * @param fields - The Space fields the message carries.
 * @returns The text.
 */
function turnText(fields: Record<string, unknown>): string {
  const content = userTurnForModel({ chips: [], message: "is this clip too long", spaces, spaces_total: 1, current_space_id: "t1", ...fields });
  if (typeof content !== "string") throw new Error("a turn without pictures is text");
  return content;
}

/**
 * The section of a turn about where the user is on the Timeline, from its heading to the next.
 * @param text - The turn.
 * @returns The section, or empty when there is none.
 */
function viewSection(text: string): string {
  const start = text.search(/^## [^\n]*Timeline/m);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + 1);
  return next < 0 ? text.slice(start) : text.slice(start, next);
}

describe("where the user is on the current Timeline", () => {
  it("names the playhead in seconds and the selected clip by name, kind, span and id", () => {
    const section = viewSection(turnText({ timeline_view: { playhead_seconds: 14.25, selected_clip: clip } }));

    expect(section).toContain("14.25");
    for (const part of [clip.id, clip.name, clip.kind, "12", "21"]) expect(section).toContain(part);
    expect(section).toContain("request_space_content");
  });

  it("names the playhead alone when no clip is selected", () => {
    const section = viewSection(turnText({ timeline_view: { playhead_seconds: 3 } }));

    expect(section).toContain("3");
    expect(section).not.toContain("beach-02.mp4");
  });

  it("goes after the Space list and before the user's words", () => {
    const text = turnText({ timeline_view: { playhead_seconds: 3, selected_clip: clip } });
    const at = text.search(/^## [^\n]*Timeline/m);

    expect(at).toBeGreaterThan(text.indexOf("## Spaces in this project"));
    expect(at).toBeLessThan(text.indexOf("## User message"));
  });

  it("has no section when the message carries no view", () => {
    expect(viewSection(turnText({}))).toBe("");
  });

  it("is said in the message a resumed segment opens with too", () => {
    const text = continuationMessageForModel("clock", { spaces, spaces_total: 1, current_space_id: "t1", timeline_view: { playhead_seconds: 3, selected_clip: clip } });

    expect(viewSection(text)).toContain("k1");
  });
});
