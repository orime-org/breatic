// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a stored failure code as something the user can be told (#207).
 *
 * The lanes that fail an upload write a code of their own, and there are more
 * of them than a user needs to tell apart: five separate ways our own side
 * can break all leave the same thing for the person to do. So the codes are
 * many and the causes this product names are few, and the mapping between
 * them lives here rather than in the sentence file.
 *
 * A code with no cause reaches the user as itself — the raw identifier,
 * in every language.
 */

import { describe, expect, it } from "vitest";

import {
  encodeTaskFailure,
  readTaskFailure,
  TASK_FAILURE_REASONS,
} from "@shared/types/task-failure.js";
import { INGEST_SETTLEMENT_CODES } from "@shared/upload/ingest-failure.js";


describe("the cause a stored code is read as", () => {
  it("has a cause for every code an upload can be settled on", () => {
    // Walked off the codes themselves. A lane that invents one has to name
    // what the person is told, and this is what says so for the four that the
    // Map lists by hand.
    for (const code of INGEST_SETTLEMENT_CODES) {
      expect(TASK_FAILURE_REASONS).toContain(readTaskFailure(code).reason);
    }
  });

  it("gives the source's own failures a cause of their own", () => {
    expect(readTaskFailure("source_unreachable").reason).toBe("source_unreachable");
    expect(readTaskFailure("source_cut_off").reason).toBe("source_cut_off");
    expect(readTaskFailure("unsupported_type").reason).toBe("unsupported_type");
    expect(readTaskFailure("empty").reason).toBe("empty");
  });

  it("puts every way our own side broke under one cause", () => {
    // They differ in the log and nowhere else: whichever it was, the address
    // was fine and sending it again is what the person does next.
    for (const ours of [
      "store_failed",
      "assemble_failed",
      "ingest_refused",
      "type_not_reported",
      "not_started",
      // A transfer cut at the task's deadline settles as expired, so no answer
      // from the ingest Worker before it means the Worker or the line to it
      // went away (inner#1367).
      "ingest_no_answer",
      // A picture that could not be turned upright (inner#1367).
      "upright_failed",
    ]) {
      expect(readTaskFailure(ours).reason).toBe("internal");
    }
  });

  it("leaves the causes that were already named where they were", () => {
    expect(readTaskFailure("aborted").reason).toBe("aborted");
    expect(readTaskFailure("over_cap").reason).toBe("over_cap");
    expect(readTaskFailure("expired").reason).toBe("expired");
    expect(readTaskFailure("no_result").reason).toBe("no_result");
  });

  it("names the causes a run can be refused on before it starts", () => {
    // The task row is opened before credits are checked, so a refusal is a
    // failed row on the node rather than a toast with nothing behind it.
    expect(readTaskFailure("no_credits").reason).toBe("no_credits");
  });

  it("keeps the two refusals a model can answer with apart", () => {
    // `internal` promises the address was fine and sending it again is what
    // the person does next. That is false for both of these: the safety gate
    // refused this question, and the service refused these bytes — the same
    // request repeats the same answer.
    expect(readTaskFailure("declined").reason).toBe("declined");
    expect(readTaskFailure("media_refused").reason).toBe("media_refused");
  });

  it("names a container source that lacks what its operation works on", () => {
    expect(readTaskFailure("no_audio_track").reason).toBe("no_audio_track");
  });

  it("answers nothing for a sentence a provider wrote about itself", () => {
    expect(readTaskFailure("The model is overloaded, try again").reason).toBeNull();
    expect(readTaskFailure(null).reason).toBeNull();
    expect(readTaskFailure("").reason).toBeNull();
  });

});

/**
 * What a cause says about the file it happened to.
 *
 * A refusal over a format leaves the user asking which of their files this
 * was and what it was in. Both are known where the refusal is raised and
 * nowhere the sentence is written, so they are stored beside the cause.
 */
describe("a cause and what it was about", () => {
  it("stays the bare code when there is nothing to add", () => {
    expect(encodeTaskFailure("understand_unsupported_type")).toBe(
      "understand_unsupported_type",
    );
    expect(encodeTaskFailure("no_credits", { file: "", type: "" })).toBe(
      "no_credits",
    );
  });

  it("carries the file and the type back out", () => {
    const stored = encodeTaskFailure("understand_unsupported_type", {
      file: "1758_a1b2.aiff",
      type: "AIFF",
    });

    expect(readTaskFailure(stored)).toEqual({
      reason: "understand_unsupported_type",
      file: "1758_a1b2.aiff",
      type: "AIFF",
    });
  });

  it("carries whichever half it was given", () => {
    expect(
      readTaskFailure(encodeTaskFailure("understand_unsupported_type", { type: "AIFF" })),
    ).toEqual({ reason: "understand_unsupported_type", type: "AIFF" });
    expect(
      readTaskFailure(
        encodeTaskFailure("understand_unsupported_type", { file: "a.aiff" }),
      ),
    ).toEqual({ reason: "understand_unsupported_type", file: "a.aiff" });
  });

  // The size travels the same way the other two do, and it is the one the
  // sentence prints as a measurement rather than a name — so a value that
  // cannot be measured (a size nobody recorded, a count that came back as
  // Infinity) has to drop out rather than reach the user as a word.
  it("carries the size it measured, and only a real one", () => {
    expect(
      readTaskFailure(
        encodeTaskFailure("understand_over_cap", {
          file: "1758_a1b2.mp4",
          bytes: 31_457_280,
        }),
      ),
    ).toEqual({
      reason: "understand_over_cap",
      file: "1758_a1b2.mp4",
      bytes: 31_457_280,
    });

    expect(encodeTaskFailure("understand_over_cap", { bytes: 0 })).toBe(
      JSON.stringify({ reason: "understand_over_cap", bytes: 0 }),
    );
    expect(
      encodeTaskFailure("understand_over_cap", { bytes: Number.POSITIVE_INFINITY }),
    ).toBe("understand_over_cap");
    expect(encodeTaskFailure("understand_over_cap", { bytes: Number.NaN })).toBe(
      "understand_over_cap",
    );
  });

  // inner#856: a transcription's row and its history entry say "transcribe"
  // read off the record itself.
  it("carries which reading was cut short", () => {
    const stored = encodeTaskFailure("cut_short", { reading: "transcribe" });
    expect(readTaskFailure(stored)).toEqual({
      reason: "cut_short",
      reading: "transcribe",
    });
    expect(
      readTaskFailure(
        encodeTaskFailure("understand_over_cap", { reading: "transcribe", file: "a.mp3", bytes: 9 }),
      ),
    ).toEqual({ reason: "understand_over_cap", reading: "transcribe", file: "a.mp3", bytes: 9 });
  });

  it("drops a reading that is not one of ours", () => {
    expect(readTaskFailure('{"reason":"cut_short","reading":"guess"}')).toEqual({
      reason: "cut_short",
    });
  });

  it("names a transcription truncated by the service", () => {
    expect(TASK_FAILURE_REASONS).toContain("cut_short");
  });

  // inner#2193: a step of a run that never started because a step it waits on did not produce a result.
  it("names a run step whose upstream step did not produce a result", () => {
    expect(TASK_FAILURE_REASONS).toContain("upstream_failed");
    expect(readTaskFailure("upstream_failed")).toEqual({ reason: "upstream_failed" });
  });

  // Every row written before a cause could carry anything holds a bare code,
  // and reads back the same way it always has.
  it("reads a bare code as the cause it has always been", () => {
    expect(readTaskFailure("no_credits")).toEqual({ reason: "no_credits" });
  });

  // A provider's own error text is what that provider said, and it travels
  // as itself — including when it happens to open with a brace.
  it("claims nothing about a sentence that is not ours", () => {
    expect(readTaskFailure("{not json")).toEqual({ reason: null });
    expect(readTaskFailure('{"reason":"made_up"}')).toEqual({ reason: null });
    expect(readTaskFailure("[]")).toEqual({ reason: null });
  });
});

describe("a model run refused here (#1521)", () => {
  it("keeps the model's name and the limit a refused input broke, for each viewer's own sentence", () => {
    const limit = { field: "prompt", measure: "characters", max: 8000 } as const;
    expect(readTaskFailure(encodeTaskFailure("input_refused", { model: "Gemini 3.8 Flash TTS", limit }))).toEqual({
      reason: "input_refused",
      model: "Gemini 3.8 Flash TTS",
      limit,
    });
    expect(readTaskFailure(encodeTaskFailure("input_refused", { model: "Gemini 3.8 Flash TTS" }))).toEqual({ reason: "input_refused", model: "Gemini 3.8 Flash TTS" });
  });

  it("keeps the model's name and the variables a deployment is missing", () => {
    expect(readTaskFailure(encodeTaskFailure("model_not_configured", { model: "Voice Model", envVars: ["WAVESPEED_API_KEY", "OPENROUTER_API_KEY"] }))).toEqual({
      reason: "model_not_configured",
      model: "Voice Model",
      envVars: ["WAVESPEED_API_KEY", "OPENROUTER_API_KEY"],
    });
  });

  it("keeps the model's name and the upstream that is no longer offered (inner#2312)", () => {
    expect(readTaskFailure(encodeTaskFailure("upstream_not_offered", { model: "Voice Model", upstream: "reseller" }))).toEqual({
      reason: "upstream_not_offered",
      model: "Voice Model",
      upstream: "reseller",
    });
  });

  it("keeps the track a separation answered without (inner#2082)", () => {
    expect(readTaskFailure(encodeTaskFailure("track_missing", { track: "sfx" }))).toEqual({ reason: "track_missing", track: "sfx" });
  });

  it("reads a run whose model left the catalog (inner#2082)", () => {
    expect(readTaskFailure(encodeTaskFailure("model_retired"))).toEqual({ reason: "model_retired" });
  });

  it("keeps a seconds limit a media run was refused on, fractional bounds included", () => {
    const limits = [
      { field: "videos", measure: "seconds", max: 30 },
      { field: "videos", measure: "seconds", min: 1 },
      { field: "videos", measure: "seconds", max: 0.5 },
    ] as const;
    for (const limit of limits) {
      expect(readTaskFailure(encodeTaskFailure("input_refused", { limit }))).toEqual({ reason: "input_refused", limit });
    }
  });

  it("keeps a bytes limit a text was refused on, and only a whole count of bytes", () => {
    const limit = { field: "prompt", measure: "bytes", max: 4000 } as const;
    expect(readTaskFailure(encodeTaskFailure("input_refused", { limit }))).toEqual({ reason: "input_refused", limit });
    expect(readTaskFailure(JSON.stringify({ reason: "input_refused", limit: { ...limit, max: 0.5 } }))).toEqual({ reason: "input_refused" });
  });

  it("keeps the setting relaxed moderation refused a run on (inner#2496)", () => {
    expect(readTaskFailure(encodeTaskFailure("input_refused", { model: "Kling 4.0", relaxed: "resolution" }))).toEqual({ reason: "input_refused", model: "Kling 4.0", relaxed: "resolution" });
    expect(readTaskFailure(JSON.stringify({ reason: "input_refused", relaxed: 3 }))).toEqual({ reason: "input_refused" });
  });

  it("keeps the limit a file broke (inner#2134), and only one that is what it claims to be", () => {
    const media = { field: "videos", name: "video", item: 2, measure: "side", max: 2160, actual: { size: [3840, 2160] } } as const;
    expect(readTaskFailure(encodeTaskFailure("input_refused", { model: "M", media }))).toEqual({ reason: "input_refused", model: "M", media });
    expect(readTaskFailure(JSON.stringify({ reason: "input_refused", media: { ...media, measure: "fps" } }))).toEqual({ reason: "input_refused" });
  });

  it("drops a stored limit or variable list that is not what it claims to be", () => {
    const stored = JSON.stringify({ reason: "input_refused", model: 3, limit: { field: "prompt" }, envVars: ["A", 2] });
    expect(readTaskFailure(stored)).toEqual({ reason: "input_refused" });
  });
});
