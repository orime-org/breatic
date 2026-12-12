// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An upstream's own words on an error are kept storable (inner#2160): the application writes an error's message into
 * text and jsonb columns, and Postgres refuses a NUL in either and a lone surrogate in jsonb.
 */

import { describe, expect, it } from "vitest";
import { UpstreamRequestRejected, UpstreamTaskFailed } from "../errors.js";
import { snippetOf } from "../http/errors.js";

/** Words with a NUL and a lone high surrogate, as an upstream may send them. */
const UNSTORABLE = "bad\u0000input\ud83d";

/**
 * Whether text can be stored in a jsonb column: no NUL and no lone surrogate.
 * @param text - The text.
 * @returns True when it can.
 */
function storable(text: string): boolean {
  try {
    encodeURIComponent(text);
  } catch {
    return false;
  }
  return !text.includes("\u0000");
}

describe("an upstream's words on an error", () => {
  it("are cleaned on a failed task, in its words and its message", () => {
    const error = new UpstreamTaskFailed("ws_a", UNSTORABLE);
    expect(storable(error.upstreamError!)).toBe(true);
    expect(storable(error.message)).toBe(true);
    expect(error.upstreamError).toBe("badinput�");
    expect(error.message).toBe("ws_a failed the task: badinput�");
  });

  it("are cleaned on a refused request, and are none when the upstream said nothing", () => {
    const said = (upstreamError: string | undefined): string | undefined => new UpstreamRequestRejected("m", "ws_a", "refused", [], { upstreamError }).upstreamError;
    expect(said(UNSTORABLE)).toBe("badinput\uFFFD");
    expect(said("")).toBeUndefined();
    expect(said(undefined)).toBeUndefined();
  });

  it("are none on a failed task the upstream gave no words for", () => {
    for (const upstreamError of [undefined, ""]) {
      const error = new UpstreamTaskFailed("ws_a", upstreamError);
      expect(error.upstreamError).toBeUndefined();
      expect(error.message).toBe("ws_a failed the task");
    }
  });

  it("are cleaned on a refused request's message", () => {
    const error = new UpstreamRequestRejected("m", "openrouter", UNSTORABLE);
    expect(storable(error.message)).toBe(true);
    expect(error.message).toBe("badinput�");
  });
});

describe("snippetOf", () => {
  it.each([
    ["a lone high half", "a\ud83db", "a\uFFFDb"],
    ["a lone low half", "a\ude00b", "a\uFFFDb"],
    ["a low half before a high one", "\ude00\ud83d", "\uFFFD\uFFFD"],
    ["a whole pair", "a\u{1F600}b", "a\u{1F600}b"],
  ])("mends %s as String.prototype.toWellFormed does", (_case, text, mended) => {
    expect(snippetOf(text)).toBe(mended);
  });
});
