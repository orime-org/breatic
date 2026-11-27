// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A source's announcement state (inner#2072 design 4.1 "dedupe key", 4.5, state table F2).
 *
 * Every Durable Object that writes completion messages (mini-tool, web animation,
 * long media, and each request of MediaContainer / WebReader) keeps one
 * announcement state beside its record: `none`, `due`, `announced` or
 * `abandoned`, and a write sequence kept under its own storage key. A state
 * change bumps the sequence and writes the latest message; a failed write stays
 * due, counting the failure; a retry rewrites under the same sequence, so the
 * outbox dedupes it; the third failed write of one sequence gives it up. The
 * dedupe key is the source id plus that sequence.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  completionDedupeKey,
  transitionAnnouncement,
  type AnnounceEvent,
  type AnnounceState,
} from "@ingest/completions/announcer.js";

const NONE: AnnounceState = { phase: "none", seq: 0 };

describe("transitionAnnouncement", () => {
  it("makes the first state change due under sequence 1 and writes it at once", () => {
    expect(transitionAnnouncement(NONE, { type: "changed" })).toEqual({
      state: { phase: "due", seq: 1 },
      effects: [{ type: "write", seq: 1 }],
    });
  });

  it("bumps the sequence for a change made while a write is still due, and writes the latest", () => {
    expect(transitionAnnouncement({ phase: "due", seq: 1 }, { type: "changed" })).toEqual({
      state: { phase: "due", seq: 2 },
      effects: [{ type: "write", seq: 2 }],
    });
  });

  it("is announced once the write of its current sequence succeeds", () => {
    expect(transitionAnnouncement({ phase: "due", seq: 2 }, { type: "written", seq: 2 }).state).toEqual({
      phase: "announced",
      seq: 2,
    });
  });

  it("stays due when an older sequence's write succeeds after a newer change", () => {
    const next = transitionAnnouncement({ phase: "due", seq: 2 }, { type: "written", seq: 1 });
    expect(next.state).toEqual({ phase: "due", seq: 2 });
  });

  // The source reads the state: still due means it schedules the retry.
  it("stays due and counts the failure when the write fails", () => {
    expect(transitionAnnouncement({ phase: "due", seq: 2 }, { type: "writeFailed", seq: 2 }).state).toEqual({ phase: "due", seq: 2, failures: 1 });
    expect(transitionAnnouncement({ phase: "due", seq: 2, failures: 1 }, { type: "writeFailed", seq: 2 }).state).toEqual({
      phase: "due",
      seq: 2,
      failures: 2,
    });
  });

  it("gives the message up after its third failed write, and schedules nothing more", () => {
    const abandoned = transitionAnnouncement({ phase: "due", seq: 2, failures: 2 }, { type: "writeFailed", seq: 2 });
    expect(abandoned).toEqual({
      state: { phase: "abandoned", seq: 2, failures: 3 },
      effects: [{ type: "abandon" }],
    });
    expect(transitionAnnouncement(abandoned.state, { type: "retryDue" }).effects).toEqual([]);
  });

  it("counts a new change's writes from nothing, after one was given up", () => {
    expect(transitionAnnouncement({ phase: "abandoned", seq: 2, failures: 3 }, { type: "changed" })).toEqual({
      state: { phase: "due", seq: 3 },
      effects: [{ type: "write", seq: 3 }],
    });
    expect(transitionAnnouncement({ phase: "due", seq: 2, failures: 2 }, { type: "changed" })).toEqual({
      state: { phase: "due", seq: 3 },
      effects: [{ type: "write", seq: 3 }],
    });
  });

  it("rewrites under the same sequence when the retry comes due", () => {
    expect(transitionAnnouncement({ phase: "due", seq: 2 }, { type: "retryDue" })).toEqual({
      state: { phase: "due", seq: 2 },
      effects: [{ type: "write", seq: 2 }],
    });
  });

  it("does nothing on a retry once announced, or before anything changed", () => {
    expect(transitionAnnouncement({ phase: "announced", seq: 3 }, { type: "retryDue" }).effects).toEqual([]);
    expect(transitionAnnouncement(NONE, { type: "retryDue" }).effects).toEqual([]);
  });

  it("becomes due again under the next sequence on a change after it was announced", () => {
    expect(transitionAnnouncement({ phase: "announced", seq: 3 }, { type: "changed" })).toEqual({
      state: { phase: "due", seq: 4 },
      effects: [{ type: "write", seq: 4 }],
    });
  });

  it("never loses the latest change and never moves the sequence backwards, whatever order events come in", () => {
    const event: fc.Arbitrary<AnnounceEvent> = fc.oneof(
      fc.constant<AnnounceEvent>({ type: "changed" }),
      fc.constant<AnnounceEvent>({ type: "retryDue" }),
      fc.nat({ max: 12 }).map<AnnounceEvent>((seq) => ({ type: "written", seq })),
      fc.nat({ max: 12 }).map<AnnounceEvent>((seq) => ({ type: "writeFailed", seq })),
    );
    fc.assert(
      fc.property(fc.array(event, { maxLength: 40 }), (events) => {
        let state = NONE;
        const acked = new Set<number>();
        const failed = new Map<number, number>();
        for (const next of events) {
          const prior = state;
          const before = state.seq;
          const result = transitionAnnouncement(state, next);
          state = result.state;
          // A write can only succeed for a sequence that was already handed out.
          if (next.type === "written" && next.seq >= 1 && next.seq <= before) acked.add(next.seq);
          // The sequence only grows, by exactly one per change.
          expect(state.seq).toBe(next.type === "changed" ? before + 1 : before);
          // Every write names the current sequence.
          for (const effect of result.effects) {
            if (effect.type === "write") expect(effect.seq).toBe(state.seq);
          }
          // A failure counts against the sequence it names while that sequence is due.
          if (next.type === "writeFailed" && prior.phase === "due" && next.seq === prior.seq) {
            failed.set(next.seq, (failed.get(next.seq) ?? 0) + 1);
          }
          // A sequence is written at most three times: never again once its third write failed.
          for (const effect of result.effects) {
            if (effect.type === "write") expect(failed.get(effect.seq) ?? 0).toBeLessThan(3);
          }
          // Announced only when the latest sequence was written; given up after
          // its third failure; otherwise the latest change is still due.
          if (state.seq > 0) {
            const expected = acked.has(state.seq) ? "announced" : (failed.get(state.seq) ?? 0) >= 3 ? "abandoned" : "due";
            expect(state.phase).toBe(expected);
          } else {
            expect(state.phase).toBe("none");
          }
        }
      }),
    );
  });
});

describe("completionDedupeKey", () => {
  it("gives a retry of the same write the same key", () => {
    expect(completionDedupeKey("do-1", 3)).toBe(completionDedupeKey("do-1", 3));
  });

  it("gives every (source, sequence) pair its own key", () => {
    fc.assert(
      fc.property(fc.string(), fc.nat(), fc.string(), fc.nat(), (sourceA, seqA, sourceB, seqB) => {
        fc.pre(sourceA !== sourceB || seqA !== seqB);
        expect(completionDedupeKey(sourceA, seqA)).not.toBe(completionDedupeKey(sourceB, seqB));
      }),
    );
  });
});
