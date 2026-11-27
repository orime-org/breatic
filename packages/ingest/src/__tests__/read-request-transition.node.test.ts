// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One Agent read request held by MediaContainer or WebReaderContainer
 * (inner#2072 design 4.5 "MediaContainer、WebReader", state table F8).
 *
 * An Agent turn sends its read through a route keyed by its request id; the
 * object keeps one record per request (MediaContainer may hold several, one
 * per request on the same storage key) and writes a completion message when
 * the read ends, fails or is cancelled. Both objects write their records only
 * through `transitionReadRequest`; what they do to the container comes back
 * as effects, the way the mini-tool object writes through `transition()`.
 *
 * MediaContainer is shared by every read of one file, so a cancel only marks
 * its request cancelled; WebReader has one instance per request and stops it.
 */

import { describe, expect, it } from "vitest";

import {
  transitionReadRequest,
  type ReadRequestRecord,
  type ReadRequestState,
} from "@ingest/read-request-transition.js";

const NOW = 1_794_000_000_000;
const DEADLINE = NOW + 60_000;

/**
 * A record in the given state.
 * @param state - Where it is.
 * @returns The record.
 */
function at(state: ReadRequestState): ReadRequestRecord {
  return { requestId: "turn-1:read-1", state, deadlineAt: DEADLINE, result: null, failure: null, retryable: false };
}

const start = { type: "start", requestId: "turn-1:read-1", deadlineAt: DEADLINE } as const;
const cancel = { type: "cancel", requestId: "turn-1:read-1", deadlineAt: DEADLINE } as const;

describe("starting a read request", () => {
  it("starts a request that has no record yet, before its deadline", () => {
    const next = transitionReadRequest(null, start, NOW, "media");
    expect(next.record?.state).toBe("running");
    expect(next.effects).toContain("startContainer");
    expect(next.refused).toBe(false);
  });

  it("refuses a request whose deadline has passed, keeping no record and starting nothing", () => {
    const next = transitionReadRequest(null, start, DEADLINE, "page");
    expect(next).toEqual({ record: null, effects: [], refused: true });
  });

  it("keeps a running request as it is when the same request arrives again", () => {
    const next = transitionReadRequest(at("running"), start, NOW, "media");
    expect(next.record?.state).toBe("running");
    expect(next.effects).toEqual([]);
  });

  it("answers a request that already ended with what it holds, starting nothing", () => {
    const done = { ...at("done"), result: { width: 10 } };
    const next = transitionReadRequest(done, start, NOW, "media");
    expect(next.record).toEqual(done);
    expect(next.effects).toEqual([]);
  });
});

describe("a cancel that arrives before its request", () => {
  it("leaves a marker until the deadline and starts nothing", () => {
    const next = transitionReadRequest(null, cancel, NOW, "page");
    expect(next.record?.state).toBe("cancelled_early");
    expect(next.effects).toEqual([]);
  });

  it("turns the late request into a cancelled one with a message, without starting it", () => {
    const next = transitionReadRequest(at("cancelled_early"), start, NOW, "page");
    expect(next.record?.state).toBe("cancelled");
    expect(next.effects).toContain("announce");
    expect(next.effects).not.toContain("startContainer");
  });

  it("drops the marker at its deadline", () => {
    expect(transitionReadRequest(at("cancelled_early"), { type: "deadline" }, DEADLINE, "page").effects).toContain("delete");
  });
});

describe("a running read request ending", () => {
  it("ends done with its result and writes a message when the read finishes", () => {
    const next = transitionReadRequest(at("running"), { type: "read", result: { width: 640 } }, NOW, "media");
    expect(next.record).toMatchObject({ state: "done", result: { width: 640 } });
    expect(next.effects).toContain("announce");
  });

  it("ends failed and writes a message when the read fails", () => {
    const next = transitionReadRequest(at("running"), { type: "readFailed", reason: "unreadable" }, NOW, "media");
    expect(next.record).toMatchObject({ state: "failed", failure: "unreadable" });
    expect(next.effects).toContain("announce");
  });

  it("ends failed and writes a message when the container goes away", () => {
    const next = transitionReadRequest(at("running"), { type: "containerGone" }, NOW, "page");
    expect(next.record?.state).toBe("failed");
    expect(next.effects).toContain("announce");
  });

  it("fails a request left running across an object restart as retryable, with a message", () => {
    const next = transitionReadRequest(at("running"), { type: "restarted" }, NOW, "media");
    expect(next.record).toMatchObject({ state: "failed", retryable: true });
    expect(next.effects).toContain("announce");
  });

  it("fails a request still running at its deadline as retryable, with a message", () => {
    const next = transitionReadRequest(at("running"), { type: "deadline" }, DEADLINE, "page");
    expect(next.record).toMatchObject({ state: "failed", retryable: true });
    expect(next.effects).toContain("announce");
  });
});

describe("cancelling a running read request", () => {
  it("marks a MediaContainer request cancelled with a message and leaves the shared container running", () => {
    const next = transitionReadRequest(at("running"), cancel, NOW, "media");
    expect(next.record?.state).toBe("cancelled");
    expect(next.effects).toContain("announce");
    expect(next.effects).not.toContain("stopContainer");
  });

  it("marks a WebReader request cancelled with a message and stops its container", () => {
    const next = transitionReadRequest(at("running"), cancel, NOW, "page");
    expect(next.record?.state).toBe("cancelled");
    expect(next.effects).toContain("announce");
    expect(next.effects).toContain("stopContainer");
  });
});

describe("a read request that has ended", () => {
  it("ignores a late result, failure or cancel without writing another message", () => {
    for (const state of ["done", "failed", "cancelled"] as const) {
      for (const event of [
        { type: "read", result: { width: 1 } },
        { type: "readFailed", reason: "late" },
        { type: "containerGone" },
        cancel,
      ] as const) {
        const next = transitionReadRequest(at(state), event, NOW, "media");
        expect(next.record).toEqual(at(state));
        expect(next.effects).toEqual([]);
      }
    }
  });

  it("is deleted once its result retention ends", () => {
    for (const state of ["done", "failed", "cancelled"] as const) {
      expect(transitionReadRequest(at(state), { type: "retentionEnded" }, NOW, "page").effects).toContain("delete");
    }
  });
});
