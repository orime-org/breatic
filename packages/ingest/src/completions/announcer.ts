// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A source's announcement state (inner#2072 design 4.1 dedupe key, 4.5, state
 * table F2): whether the latest state change of a Durable Object (or of one
 * request it runs) still has to be written into the completion outbox.
 *
 * A change bumps the write sequence and writes the latest message; a write
 * that fails stays due, and the source's retry rewrites it under the same
 * sequence so the outbox keeps one message for it. One message is written at
 * most {@link MAX_WRITES} times, as the transport sends a request
 * (root AGENTS.md#graceful-shutdown); after that it is given up, and the
 * waiting task reads the source's own report when its final query runs. The
 * sequence lives under its own storage key, apart from the record, so a
 * one-job object deleting its record never resets it; a read request's
 * sequence is deleted with its record once the result's retention ends.
 */

/** How many times one message is written before it is given up. */
export const MAX_WRITES = 3;

/** Where the latest change stands. */
export interface AnnounceState {
  phase: "none" | "due" | "announced" | "abandoned";
  /** The write sequence of the latest change; 0 before any. */
  seq: number;
  /** How many writes of the latest change failed; absent before the first. */
  failures?: number;
}

/** What happened to the source or its write. */
export type AnnounceEvent =
  | { type: "changed" }
  | { type: "written"; seq: number }
  | { type: "writeFailed"; seq: number }
  | { type: "retryDue" };

/** What the source must do next. */
export type AnnounceEffect = { type: "write"; seq: number } | { type: "abandon" };

/** The state before anything changed. */
export const NOT_ANNOUNCED: AnnounceState = { phase: "none", seq: 0 };

/**
 * The next announcement state.
 * @param state - Where it stands.
 * @param event - What happened.
 * @returns The new state and what to do.
 */
export function transitionAnnouncement(
  state: AnnounceState,
  event: AnnounceEvent,
): { state: AnnounceState; effects: AnnounceEffect[] } {
  switch (event.type) {
    case "changed": {
      const seq = state.seq + 1;
      return { state: { phase: "due", seq }, effects: [{ type: "write", seq }] };
    }
    case "written":
      return (state.phase === "due" || state.phase === "abandoned") && event.seq === state.seq
        ? { state: { phase: "announced", seq: state.seq }, effects: [] }
        : { state, effects: [] };
    case "writeFailed": {
      if (state.phase !== "due" || event.seq !== state.seq) return { state, effects: [] };
      const failures = (state.failures ?? 0) + 1;
      return failures >= MAX_WRITES
        ? { state: { phase: "abandoned", seq: state.seq, failures }, effects: [{ type: "abandon" }] }
        : { state: { phase: "due", seq: state.seq, failures }, effects: [] };
    }
    case "retryDue":
      return state.phase === "due" ? { state, effects: [{ type: "write", seq: state.seq }] } : { state, effects: [] };
  }
}

/**
 * The outbox dedupe key of one write: the same for every retry of it, and
 * different for every other source or sequence.
 * @param source - The source id (a Durable Object id, plus the request id for
 *   a request-scoped source, or an instance id plus message kind).
 * @param seq - The write sequence.
 * @returns The key.
 */
export function completionDedupeKey(source: string, seq: number | string): string {
  return `${seq}:${source}`;
}
