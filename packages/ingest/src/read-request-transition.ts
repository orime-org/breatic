// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One read request held by a MediaContainer or a WebReader object (inner#2072).
 * An Agent turn, or the worker making a copy of a run's file (inner#2134),
 * starts a read under its own request id and waits for a completion message;
 * the object keeps one record per request, writes a message when it ends, keeps
 * its result for the caller to read, and deletes it once that retention ends.
 *
 * A MediaContainer serves one storage key for every reader, so cancelling one
 * request leaves its container running; a WebReader runs one container per
 * request, so cancelling stops it.
 */

/** Where a request stands. `cancelled_early` is a cancel that came before its request. */
export type ReadRequestState = "running" | "done" | "failed" | "cancelled" | "cancelled_early";

/** One request's record. */
export interface ReadRequestRecord {
  requestId: string;
  state: ReadRequestState;
  deadlineAt: number;
  /** What the read produced, once done. */
  result: unknown;
  /** Why it failed. */
  failure: string | null;
  /** Whether the failure was ours (a restart, the deadline) rather than the read's own. */
  retryable: boolean;
}

/** What happened to a request. */
export type ReadRequestEvent =
  | { type: "start"; requestId: string; deadlineAt: number }
  | { type: "cancel"; requestId: string; deadlineAt: number }
  | { type: "read"; result: unknown }
  | { type: "readFailed"; reason: string }
  | { type: "containerGone" }
  | { type: "restarted" }
  | { type: "deadline" }
  | { type: "retentionEnded" };

/** What the object does after a transition. */
export type ReadRequestEffect = "startContainer" | "stopContainer" | "announce" | "delete";

/** A transition's result. */
export interface ReadRequestTransition {
  record: ReadRequestRecord | null;
  effects: ReadRequestEffect[];
  /** A start past its deadline: nothing is kept and nothing starts. */
  refused: boolean;
}

/** Which kind of object holds the request. */
export type ReadRequestHolder = "media" | "page";

const ENDED = new Set<ReadRequestState>(["done", "failed", "cancelled"]);

/**
 * No change.
 * @param record - The record as it is.
 * @returns The transition.
 */
function stay(record: ReadRequestRecord | null): ReadRequestTransition {
  return { record, effects: [], refused: false };
}

/**
 * End a running request.
 * @param record - The request.
 * @param update - How it ends.
 * @param effects - What to do beside writing its message.
 * @returns The transition.
 */
function end(
  record: ReadRequestRecord,
  update: Partial<ReadRequestRecord>,
  effects: ReadRequestEffect[] = [],
): ReadRequestTransition {
  return { record: { ...record, ...update }, effects: [...effects, "announce"], refused: false };
}

/**
 * Apply one event to a request.
 * @param record - The request's record, or null when none is held.
 * @param event - What happened.
 * @param now - Epoch ms.
 * @param holder - Which kind of object holds it.
 * @returns The next record and its effects.
 */
export function transitionReadRequest(
  record: ReadRequestRecord | null,
  event: ReadRequestEvent,
  now: number,
  holder: ReadRequestHolder,
): ReadRequestTransition {
  if (record === null) {
    if (event.type === "start") {
      if (now >= event.deadlineAt) return { record: null, effects: [], refused: true };
      return {
        record: { requestId: event.requestId, state: "running", deadlineAt: event.deadlineAt, result: null, failure: null, retryable: false },
        effects: ["startContainer"],
        refused: false,
      };
    }
    if (event.type === "cancel") {
      return stay({
        requestId: event.requestId,
        state: "cancelled_early",
        deadlineAt: event.deadlineAt,
        result: null,
        failure: null,
        retryable: false,
      });
    }
    return stay(null);
  }

  if (record.state === "cancelled_early") {
    if (event.type === "start") return end(record, { state: "cancelled" });
    if (event.type === "deadline" || event.type === "retentionEnded") return { record: null, effects: ["delete"], refused: false };
    return stay(record);
  }

  if (ENDED.has(record.state)) {
    return event.type === "retentionEnded" ? { record: null, effects: ["delete"], refused: false } : stay(record);
  }

  switch (event.type) {
    case "start":
      return stay(record);
    case "read":
      return end(record, { state: "done", result: event.result });
    case "readFailed":
      return end(record, { state: "failed", failure: event.reason });
    case "containerGone":
      return end(record, { state: "failed", failure: "container_gone" });
    case "restarted":
      return end(record, { state: "failed", failure: "restarted", retryable: true });
    case "deadline":
      return end(record, { state: "failed", failure: "deadline", retryable: true }, holder === "page" ? ["stopContainer"] : []);
    case "cancel":
      return end(record, { state: "cancelled" }, holder === "page" ? ["stopContainer"] : []);
    case "retentionEnded":
      return stay(record);
  }
}
