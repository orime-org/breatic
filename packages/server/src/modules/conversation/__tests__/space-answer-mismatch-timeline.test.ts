// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An answer reading a Timeline held to the request it answers (inner#1451):
 * a span of seconds asked for comes back as that span, and a whole Timeline
 * comes back whole.
 */
import { describe, it, expect } from "vitest";
import { spaceRequestInputSchema, type SpaceRequestAnswer, type SpaceRequestInput } from "@breatic/shared";

import { spaceAnswerMismatch } from "@server/modules/conversation/space-answer-mismatch.js";

/** A whole Timeline, read, every clip listed in full. */
const READ_TIMELINE = {
  id: "t1",
  name: "Cut",
  kind: "timeline",
  state: "read",
  content: "{\"tracks\":[]}",
  total_chars: 13,
  timeline: { detail: "full", clips_total: 0, clips_listed: 0 },
};

/**
 * A request for these Spaces.
 * @param spaces - Each Space asked for.
 * @returns The request, parsed.
 */
function request(...spaces: Array<Record<string, unknown>>): SpaceRequestInput {
  return spaceRequestInputSchema.parse({ spaces });
}

/**
 * A shared answer carrying these Spaces.
 * @param spaces - Each Space as read.
 * @returns The answer.
 */
function sharing(...spaces: Array<Record<string, unknown>>): SpaceRequestAnswer {
  return { toolCallId: "r1", spaces } as unknown as SpaceRequestAnswer;
}

describe("a Timeline read held to the span asked for", () => {
  it("fits when it names the same span of seconds", () => {
    const asked = request({ id: "t1", seconds: { from: 60, to: 120 } });
    expect(spaceAnswerMismatch(asked, sharing({ ...READ_TIMELINE, part: { seconds: { from: 60, to: 120 } } }))).toBeNull();
  });

  it("does not fit when it names another span, or none", () => {
    const asked = request({ id: "t1", seconds: { from: 60 } });
    expect(spaceAnswerMismatch(asked, sharing({ ...READ_TIMELINE, part: { seconds: { from: 0 } } }))).toEqual(expect.any(String));
    expect(spaceAnswerMismatch(asked, sharing({ ...READ_TIMELINE, part: { seconds: { from: 60, to: 90 } } }))).toEqual(expect.any(String));
    expect(spaceAnswerMismatch(asked, sharing(READ_TIMELINE))).toEqual(expect.any(String));
  });

  it("does not fit when a whole Timeline comes back as a span", () => {
    expect(spaceAnswerMismatch(request({ id: "t1" }), sharing({ ...READ_TIMELINE, part: { seconds: { from: 0 } } }))).toEqual(
      expect.any(String),
    );
  });

  it("fits a Timeline whole, and one that failed with the span it was asked for", () => {
    expect(spaceAnswerMismatch(request({ id: "t1" }), sharing(READ_TIMELINE))).toBeNull();
    const asked = request({ id: "t1", seconds: { from: 5 } });
    expect(spaceAnswerMismatch(asked, sharing({ id: "t1", name: "Cut", kind: "timeline", state: "failed", part: { seconds: { from: 5 } } }))).toBeNull();
  });
});
