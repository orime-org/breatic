// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 execution design §13.6 (acceptance item 3): a failed lip-sync run tells its task row one cause, naming the
 * person. Two causes join the vocabulary: `lipsync_no_face` (a person has no face anywhere in the range used) and
 * `lipsync_rejected` (the lip-sync model would not take a person's input). `TaskFailureDetail` gains the person's number
 * (the frozen plan's `detectionNumber`, a positive integer), written by `encodeTaskFailure` and read back by
 * `readTaskFailure`. The field is named `person` here, the parameter name the restore DD gives the task-row sentence.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { encodeTaskFailure, readTaskFailure, TASK_FAILURE_REASONS, type TaskFailureDetail, type TaskFailureReason } from "@shared/types/task-failure.js";

const NEW_CODES = ["lipsync_no_face", "lipsync_rejected"] as const;
const code = (value: (typeof NEW_CODES)[number]): TaskFailureReason => value;
const withPerson = (person: unknown): TaskFailureDetail => ({ person } as unknown as TaskFailureDetail);

describe("the lip-sync failure causes (§13.6)", () => {
  it("LF01 the vocabulary holds the two new causes", () => {
    expect(NEW_CODES.filter((value) => !(TASK_FAILURE_REASONS as readonly string[]).includes(value))).toEqual([]);
  });

  it.each(NEW_CODES)("LF02 a row holding %s reads back as that cause", (value) => {
    expect(readTaskFailure(value)).toEqual({ reason: value });
  });

  it.each(NEW_CODES)("LF03 %s keeps the person's number through encoding", (value) => {
    const stored = encodeTaskFailure(code(value), withPerson(2));
    expect(readTaskFailure(stored)).toEqual({ reason: value, person: 2 });
  });

  it("LF04 the person's number travels beside a model name", () => {
    const stored = encodeTaskFailure(code("lipsync_rejected"), { ...withPerson(1), model: "Sync Lipsync 3" });
    expect(readTaskFailure(stored)).toEqual({ reason: "lipsync_rejected", person: 1, model: "Sync Lipsync 3" });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("LF05 a person number %s is not a person and is not stored", (person) => {
    expect(encodeTaskFailure(code("lipsync_no_face"), withPerson(person))).toBe("lipsync_no_face");
  });

  it.each([0, -2, 2.5, "2", null])("LF06 a stored person %j that is not a positive integer is not read back", (person) => {
    expect(readTaskFailure(JSON.stringify({ reason: "lipsync_no_face", person }))).toEqual({ reason: "lipsync_no_face" });
  });

  it("LF07 any positive person number round-trips with either cause (property)", () => {
    fc.assert(fc.property(fc.constantFrom(...NEW_CODES), fc.integer({ min: 1, max: 1_000_000 }), (value, person) => {
      expect(readTaskFailure(encodeTaskFailure(code(value), withPerson(person)))).toEqual({ reason: value, person });
    }));
  });

  // §13.6 row 3: other container failures stay `tool_failed`; a cause with nothing to add is still its bare code.
  it("LF08 a cause without a person stays its bare code", () => {
    expect(encodeTaskFailure("tool_failed")).toBe("tool_failed");
    expect(readTaskFailure("tool_failed")).toEqual({ reason: "tool_failed" });
  });
});

/**
 * inner#2047 implementation review round 2: the lip-sync model's own failures carry its words to the user. A person's
 * model task that the vendor accepted and then failed is `lipsync_model_failed`; `TaskFailureDetail.said` holds the
 * vendor's own words for it and for `lipsync_rejected`, written by `encodeTaskFailure` and read back by `readTaskFailure`.
 */
describe("the lip-sync model's own words (§13.6, review round 2)", () => {
  const withSaid = (said: unknown, person = 2): TaskFailureDetail => ({ person, said } as unknown as TaskFailureDetail);

  it("LF09 the vocabulary holds lipsync_model_failed, and a row holding it reads back as that cause", () => {
    expect((TASK_FAILURE_REASONS as readonly string[]).includes("lipsync_model_failed")).toBe(true);
    expect(readTaskFailure("lipsync_model_failed")).toEqual({ reason: "lipsync_model_failed" });
  });

  it.each(["lipsync_model_failed", "lipsync_rejected"])("LF10 %s keeps the person and the vendor's words through encoding", (value) => {
    const said = "The job failed unexpectedly. Please try again.";
    expect(readTaskFailure(encodeTaskFailure(value as TaskFailureReason, withSaid(said)))).toEqual({ reason: value, person: 2, said });
  });

  it("LF11 empty words are not stored, and stored words that are not text are not read back", () => {
    expect(readTaskFailure(encodeTaskFailure("lipsync_model_failed" as TaskFailureReason, withSaid("")))).toEqual({ reason: "lipsync_model_failed", person: 2 });
    expect(readTaskFailure(JSON.stringify({ reason: "lipsync_model_failed", person: 2, said: 7 }))).toEqual({ reason: "lipsync_model_failed", person: 2 });
  });

  it("LF12 any words round-trip (property)", () => {
    fc.assert(fc.property(fc.string({ minLength: 1 }), (said) => {
      expect(readTaskFailure(encodeTaskFailure("lipsync_model_failed" as TaskFailureReason, withSaid(said))).said).toBe(said);
    }));
  });
});
