// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `annotation` chat attachment (inner#2413 design 3.1): an annotation assigned to an Agent travels as a chip of
 * its own type whose snapshot names the Space, where the annotation is in it (an `AnnotationTarget`), what it quotes,
 * its comments with their authors, whether its thread is resolved, and that it came from an assignment. Only this
 * type's snapshot is checked against a schema; every other type keeps its free-form record.
 *
 * Assumed where the design leaves the shape open: a comment's `at` is an ISO instant, as the chat wire carries
 * `sentAt`; `quote` and `resolved` may be left out (a sticky has neither).
 */

import { describe, expect, it } from "vitest";

import { chatAttachedChipSchema } from "@shared/schemas/api.js";

const SPACE = "33333333-3333-4333-8333-333333333333";

/** A snapshot of a Document comment thread, as an assignment sends it. */
const SNAPSHOT = {
  spaceId: SPACE,
  spaceName: "Script",
  target: { surface: "document", threadId: "t-1" },
  assigned: true,
  quote: "the opening line",
  comments: [
    { author: "Ann", text: "make it shorter @Bo", at: "2026-12-14T08:00:00.000Z" },
    { author: "Bo", text: "agreed", at: "2026-12-14T08:05:00.000Z" },
  ],
  resolved: false,
};

/**
 * An annotation chip with a snapshot.
 * @param data_snapshot - The snapshot.
 * @returns The chip.
 */
function chip(data_snapshot: Record<string, unknown>): unknown {
  return { id: "annotation-0123abcd", type: "annotation", name: "make it shorter @Bo", data_snapshot };
}

/**
 * Whether the chip schema takes a value.
 * @param value - The value.
 * @returns True when it parses.
 */
function accepts(value: unknown): boolean {
  return chatAttachedChipSchema.safeParse(value).success;
}

describe("chatAttachedChipSchema — the annotation type (inner#2413 design 3.1)", () => {
  it("takes a Document comment thread's snapshot", () => {
    expect(accepts(chip(SNAPSHOT))).toBe(true);
  });

  it("takes a media annotation thread's snapshot", () => {
    expect(accepts(chip({ ...SNAPSHOT, target: { surface: "canvas-media", nodeId: "n-1", threadId: "t-1" }, quote: "0:01.00" }))).toBe(true);
  });

  it("takes a sticky's snapshot, which has no quote and no resolved state", () => {
    const { quote: _quote, resolved: _resolved, ...sticky } = SNAPSHOT;
    expect(accepts(chip({ ...sticky, target: { surface: "canvas-sticky", nodeId: "n-1" } }))).toBe(true);
  });

  it("keeps the snapshot it parsed, target and comments included", () => {
    const parsed = chatAttachedChipSchema.parse(chip(SNAPSHOT));
    expect(parsed.type).toBe("annotation");
    expect(parsed.data_snapshot).toMatchObject({ spaceId: SPACE, target: SNAPSHOT.target, assigned: true, comments: SNAPSHOT.comments });
  });

  it("refuses an annotation snapshot without a Space or a target", () => {
    const { spaceId: _spaceId, ...noSpace } = SNAPSHOT;
    const { target: _target, ...noTarget } = SNAPSHOT;
    expect(accepts(chip(noSpace))).toBe(false);
    expect(accepts(chip(noTarget))).toBe(false);
  });

  it("refuses a target no annotation has: an unknown surface, or a media target without its thread", () => {
    expect(accepts(chip({ ...SNAPSHOT, target: { surface: "motion", threadId: "t-1" } }))).toBe(false);
    expect(accepts(chip({ ...SNAPSHOT, target: { surface: "canvas-media", nodeId: "n-1" } }))).toBe(false);
  });

  it("refuses comments that are not a list of author, text and time", () => {
    expect(accepts(chip({ ...SNAPSHOT, comments: "make it shorter" }))).toBe(false);
    expect(accepts(chip({ ...SNAPSHOT, comments: [{ text: "no author", at: "2026-12-14T08:00:00.000Z" }] }))).toBe(false);
    expect(accepts(chip({ ...SNAPSHOT, comments: [{ author: "Ann", text: 42, at: "2026-12-14T08:00:00.000Z" }] }))).toBe(false);
  });

  it("refuses an assigned flag or a resolved state that is not a boolean", () => {
    expect(accepts(chip({ ...SNAPSHOT, assigned: "yes" }))).toBe(false);
    expect(accepts(chip({ ...SNAPSHOT, resolved: "no" }))).toBe(false);
  });

  it("leaves every other type's snapshot free-form, as before", () => {
    expect(accepts({ id: "c", type: "canvas", name: "", data_snapshot: { nodes: [], edges: [], anything: 1 } })).toBe(true);
    expect(accepts({ id: "f", type: "text", name: "notes.txt", data_snapshot: { text: "n", target: "not checked" } })).toBe(true);
  });
});
