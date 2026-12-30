// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a failed understand run as something the user is told (#2175).
 *
 * The run's own module says why it failed in its own vocabulary — five ways
 * an address yields nothing, five ways a service refuses. The node's task row
 * stores one of ours, and the user is told it in their own language, so the
 * two vocabularies meet here and nowhere else.
 */

import { describe, expect, it } from "vitest";
import { LongMediaBatchFailureError, LongMediaBatchIncompleteError, LongMediaProcessingFailed, MediaUnavailable, UnderstandRefused, type RefusalKind, type UnavailableKind } from "@breatic/domain";

import { readTaskFailure } from "@breatic/shared";

import {
  AnsweredNothing,
  CutShort,
  StoppedPartWay,
  ReadingBlocked,
  understandFailureCode,
  settlesNow,
} from "@worker/handlers/understand-failure.js";
import { storedFailure } from "@worker/handlers/stored-failure.js";
import { UnderstandInterrupted, UpstreamTaskFailed } from "@breatic/provider";
import { MediaRunFailed } from "@worker/handlers/media-run.js";

describe("what an address that yielded nothing is stored as", () => {
  // Each of the five says something different about what the user does
  // next, and each already has a code of ours saying exactly that.
  it.each([
    ["unreachable", "source_unreachable"],
    ["unsupported-type", "understand_unsupported_type"],
    ["too-large", "understand_over_cap"],
    ["slow", "source_cut_off"],
    ["empty", "empty"],
  ] as const)("reads %s as %s", (kind, code) => {
    expect(understandFailureCode(new MediaUnavailable(kind, {}))).toBe(code);
  });

  // The upload code's sentence names the upload ceiling, and the file this
  // refers to uploaded fine — it is on the canvas, playing. What it exceeded
  // is the ceiling a reading takes, a different number.
  it("does not borrow the upload ceiling's code", () => {
    expect(understandFailureCode(new MediaUnavailable("too-large", {}))).not.toBe(
      "over_cap",
    );
  });

  // Same shape one line up: the two lanes judge format against two tables
  // that genuinely differ — upload takes audio/mp4 and audio/webm, which a
  // reading refuses; a reading takes image/gif and video/mpeg, which upload
  // refuses. One code for both means one sentence naming the wrong list.
  it("does not borrow the upload format code", () => {
    expect(
      understandFailureCode(new MediaUnavailable("unsupported-type", {})),
    ).not.toBe("unsupported_type");
  });
});

describe("inner#2457: what a long-media job that could not process the file is stored as", () => {
  // A failed segment or job says the file could not be processed, and an
  // expired job says it ran out of time; a split the Worker refused is ours.
  it.each([
    ["segment_failed", "tool_failed"],
    ["job_failed", "tool_failed"],
    ["job_expired", "expired"],
    ["split_rejected", "internal"],
    ["too_long", "tool_failed"],
  ] as const)("reads %s as %s and settles it at once, with no queue retry", (reason, code) => {
    const failure = new LongMediaProcessingFailed(reason);
    expect(understandFailureCode(failure)).toBe(code);
    expect(settlesNow(failure)).toBe(true);
  });
});

describe("what a service that would not answer is stored as", () => {
  // `internal` promises the address was fine and that sending it again is
  // what the person does next. That is true of two of these and false of the
  // other three, which is why they do not share a code.
  it.each([
    ["content-filter", "declined"],
    ["media", "media_refused"],
    ["unfetchable", "source_unreachable"],
    ["deployment", "internal"],
    ["transient", "internal"],
  ] as const)("reads %s as %s", (kind, code) => {
    expect(understandFailureCode(new UnderstandRefused(400, "no", kind))).toBe(
      code,
    );
  });
});

describe("what a run that answered nothing is stored as", () => {
  // The service answered, so nothing refused anything — there is simply no
  // reading to put on the node. `internal` would tell the user we broke,
  // and `no_result` is the code that says what happened.
  it("is stored as the run having produced none", () => {
    expect(understandFailureCode(new AnsweredNothing())).toBe("no_result");
  });

  // The whole reason it is a type: a message read back as a code is a
  // sentence being trusted to stay spelled that way.
  it("is not read off the words of any other error", () => {
    expect(understandFailureCode(new Error("no_result"))).toBe("internal");
  });
});

describe("anything else", () => {
  // Something on our side broke, and which part is in the log rather than on
  // the node: a user has the same thing to do either way.
  it("is stored as ours to answer for", () => {
    expect(understandFailureCode(new Error("boom"))).toBe("internal");
    expect(understandFailureCode("not an error")).toBe("internal");
  });
});

describe("a reading whose content was blocked (inner#2417)", () => {
  it("is declined, whichever status the block came with", () => {
    expect(understandFailureCode(new UnderstandRefused(403, "SAFETY", "deployment", true))).toBe("declined");
    expect(understandFailureCode(new UnderstandRefused(403, "no", "deployment"))).toBe("internal");
  });
});

describe("what a failed run's row is given", () => {
  // A read's failures are ours to name, so the row holds a code and the
  // user is told it in their own language.
  it("gives a read's failure the code that names it", () => {
    expect(storedFailure("understand", new MediaUnavailable("slow", {}))).toBe(
      "source_cut_off",
    );
  });

  // A generation's failure is whatever the provider said about itself, and
  // that travels as itself — there is no code of ours for it.
  it("passes a generation's failure through in the words it came in", () => {
    expect(storedFailure("image", new Error("the model is overloaded"))).toBe(
      "the model is overloaded",
    );
  });

  // A refusal over a format leaves the user asking which of their files
  // this was and what it was in. This run holds both at the moment it
  // refuses — the address it was handed names the asset, the classification
  // carries the type it judged — and the row the user opens is on a text
  // node that holds neither (user 2026-09-20).
  it("writes down the file it refused and the type it judged", () => {
    const stored = storedFailure(
      "understand",
      new MediaUnavailable("unsupported-type", { declaredType: "audio/mp4" }),
      { sourceUrl: "https://cdn.invalid/upload/2026-09-20/1758_a1b2.m4a" },
    );

    expect(JSON.parse(stored)).toEqual({
      reason: "understand_unsupported_type",
      file: "1758_a1b2.m4a",
      type: "M4A",
    });
  });

  // The type is what the far side declared, and it declares nothing when the
  // address answered without one. The name still identifies the file.
  it("names the file when the type was never declared", () => {
    const stored = storedFailure(
      "understand",
      new MediaUnavailable("unsupported-type", {}),
      { sourceUrl: "https://cdn.invalid/upload/2026-09-20/1758_a1b2.m4a" },
    );

    expect(JSON.parse(stored)).toEqual({
      reason: "understand_unsupported_type",
      file: "1758_a1b2.m4a",
    });
  });

  // Every other cause says nothing about a format, so the row holds the bare
  // code it has always held.
  it("leaves every other cause the bare code", () => {
    expect(
      storedFailure(
        "understand",
        new MediaUnavailable("slow", { declaredType: "audio/mp4" }),
        { sourceUrl: "https://cdn.invalid/upload/2026-09-20/1758_a1b2.m4a" },
      ),
    ).toBe("source_cut_off");
  });
});

/** Every way an address can yield nothing; a kind added to the vocabulary does not compile until it is listed. */
const UNAVAILABLE_KINDS = Object.keys({
  unreachable: true, "unsupported-type": true, "too-large": true, slow: true, empty: true,
} satisfies Record<UnavailableKind, true>) as UnavailableKind[];

/** Every way a service can refuse, listed the same way. */
const REFUSAL_KINDS = Object.keys({
  "content-filter": true, media: true, unfetchable: true, deployment: true, transient: true,
} satisfies Record<RefusalKind, true>) as RefusalKind[];

describe("which failures settle without a queue retry", () => {
  // A read or a model call relies only on the transport's own sends, and a repeat re-reads the media and, for the
  // service ones, pays for the call again; a failure that still came back settles now, and the user starts it again.
  it.each(UNAVAILABLE_KINDS)("settles an address that yielded nothing (%s) now", (kind) => {
    expect(settlesNow(new MediaUnavailable(kind, {}))).toBe(true);
  });

  it.each(REFUSAL_KINDS)("settles a service's refusal (%s) now", (kind) => {
    expect(settlesNow(new UnderstandRefused(503, "no", kind))).toBe(true);
  });

  it("settles a model call that ended without an answer now", () => {
    expect(settlesNow(new UnderstandInterrupted("gemini", [], new Error("no answer")))).toBe(true);
  });

  // A rerun after a batch was marked unknown cannot repeat that batch's request.
  it("settles a failed long-media batch now", () => {
    const failed = new LongMediaBatchFailureError([], { startUs: "0", endUs: "1000000" }, new UnderstandRefused(503, "later", "transient"));
    expect(settlesNow(failed)).toBe(true);
  });

  // provider answered the run failed; asking again reads the same answer.
  it("settles a run provider answered failed", () => {
    expect(settlesNow(new MediaRunFailed(new UpstreamTaskFailed("wavespeed", "prompt refused"), [], "Some Model"))).toBe(true);
  });

  // Whatever broke on our side is not a judgement about this media.
  it("leaves anything it does not recognise open", () => {
    expect(settlesNow(new Error("boom"))).toBe(false);
    expect(settlesNow(new AnsweredNothing())).toBe(false);
  });
});

// inner#856: explicit service failures remain transcription failures.
describe("what a transcription that put nothing on the node is stored as", () => {
  it.each([
    [new CutShort(), "cut_short"],
    [new StoppedPartWay("error"), "internal"],
    [new ReadingBlocked("content_filter"), "declined"],
  ])("stores %o as %s", (err, code) => {
    expect(understandFailureCode(err)).toBe(code);
  });

  // Preserve the existing retry policy for explicit service failures.
  it("tries a block and a broken answer again, and stands by length", () => {
    expect(settlesNow(new ReadingBlocked("content_filter"))).toBe(false);
    expect(settlesNow(new StoppedPartWay("error"))).toBe(false);
    expect(settlesNow(new CutShort())).toBe(true);
  });

  it("writes down that the truncated result was a transcription", () => {
    const stored = storedFailure(
      "understand",
      new CutShort(),
      { sourceUrl: "https://assets.invalid/video/a.mp4", reading: "transcribe" },
    );
    expect(readTaskFailure(stored)).toEqual({
      reason: "cut_short",
      reading: "transcribe",
    });
  });

  it("keeps the file it refused beside the reading", () => {
    const stored = storedFailure(
      "understand",
      new MediaUnavailable("too-large", { bytes: 99 }),
      { sourceUrl: "https://assets.invalid/audio/1_a.m4a", reading: "transcribe" },
    );
    expect(readTaskFailure(stored)).toEqual({
      reason: "understand_over_cap",
      reading: "transcribe",
      file: "1_a.m4a",
      bytes: 99,
    });
  });

  it("names no reading for an understanding", () => {
    const stored = storedFailure("understand", new AnsweredNothing(), { sourceUrl: "https://assets.invalid/a.png" });
    expect(readTaskFailure(stored)).toEqual({ reason: "no_result" });
  });
});

// inner#2234: a batch of a long file fails for the same reasons a whole one does, and the user is told the same.
describe("what a failed long-media batch is stored as", () => {
  /**
   * A reading one of whose batches failed.
   * @param cause - What the batch threw.
   * @returns The failure the reading throws.
   */
  const batchFailed = (cause: unknown): LongMediaBatchFailureError =>
    new LongMediaBatchFailureError([], { startUs: "0", endUs: "1000000" }, cause);

  it.each([
    [new LongMediaBatchIncompleteError("length"), "cut_short"],
    [new LongMediaBatchIncompleteError("content-filter"), "declined"],
    [new LongMediaBatchIncompleteError("error"), "internal"],
    [new UnderstandRefused(200, "no", "content-filter"), "declined"],
    [new UnderstandRefused(503, "later", "transient"), "internal"],
    // The parts are ours: a part that could not be fetched says nothing about the address the user gave.
    [new MediaUnavailable("unreachable", {}), "internal"],
    [new Error("boom"), "internal"],
  ])("stores a batch failed by %o as %s", (cause, code) => {
    expect(understandFailureCode(batchFailed(cause))).toBe(code);
  });

  it("names no reading for an understanding that was cut short", () => {
    expect(readTaskFailure(storedFailure("understand", new CutShort(), { sourceUrl: "https://assets.invalid/a.mp4" })))
      .toEqual({ reason: "cut_short" });
  });
});
