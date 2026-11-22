// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Agent picture reads check the read themselves when no message comes
 * (#1532 design 4.4 "最终查询", 4.5 MediaContainer table, 5.7 F6, 5.9 F8;
 * acceptance 6, 16).
 *
 * `readPicture` waits on the process inbox until the read's `deadlineAt -
 * final_check_lead_ms`. With no message by then it reads the result route by
 * storage key and request id once: a result is answered as before; a request
 * still running (`ReadRequestRunning`) is rechecked every `poll_interval`; a
 * read that fails is retried twice, `final_check_retry_delay_ms` apart, then
 * rechecked at `poll_interval`. At the
 * deadline it fails as today: logged as `agent_picture_prepare_failed` and
 * thrown.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Shared from "@breatic/shared";
import type { AgentPicturePreparation, PrepareAgentPictures } from "@domain/agent/prepare-agent-pictures.js";
import { clockedWaits, drive } from "@server/__tests__/agent/helpers/clocked-waits.js";

type BoundCallbacks = Pick<AgentPicturePreparation, "resolveSource" | "readPicture">;

/** Under half of the 70 s deadline, so the final check is `LEAD` before it, not capped at half the call. */
const LEAD = 30_000;
const POLL = 3_000;
const RETRY_DELAY = 1_000;

const h = vi.hoisted(() => ({
  callbacks: undefined as BoundCallbacks | undefined,
  start: vi.fn(), result: vi.fn(), cancel: vi.fn(), syncRead: vi.fn(), error: vi.fn(),
}));

vi.mock("@breatic/core", () => ({
  getAgentConfig: () => ({ agent_picture_long_edge: 1024, agent_picture_quality: 85, agent_picture_concurrency: 4 }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: 30_000, cost_wait_grace_ms: 120_000 }),
  getWorkerConfig: () => ({ poll_interval: 3_000, final_check_retry_delay_ms: 1_000 }),
  budgetDeadlineFrom: (now: number): number => now + 70_000,
  env: { INGEST_BASE_URL: "https://ingest.example.test", INGEST_SHARED_SECRET: "unit-test-secret" },
  getStorageAdapter: async () => ({ keyFromUrl: () => null, publicUrl: (key: string): string => `https://media.example/${key}` }),
  logger: { error: h.error, warn: vi.fn(), info: vi.fn() },
}));
vi.mock("@breatic/domain", async () => {
  const { createAgentPicturePreparer } = await import("@domain/agent/prepare-agent-pictures.js");
  const { userUrlSchema } = await import("@domain/asset/source-url.js");
  return {
    // The real wake-up time and retried read, driven by the config mock above.
    ...(await import("@domain/agent/completion-waits.js")),
    assetRepo: { findLiveByKeyInStudio: vi.fn() },
    createAgentPicturePreparer: (callbacks: AgentPicturePreparation): PrepareAgentPictures => {
      h.callbacks = callbacks;
      return createAgentPicturePreparer(callbacks);
    },
    userUrlSchema,
    SaveRefused: class extends Error {},
  };
});
vi.mock("@breatic/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof Shared>();
  return {
    ...actual,
    readStoredMediaAtIngest: h.syncRead,
    startMediaReadAtIngest: h.start,
    readMediaReadResultAtIngest: h.result,
    cancelMediaReadAtIngest: h.cancel,
  };
});
vi.mock("@server/agent/save-to-storage.js", () => ({ saveToStorageFor: () => vi.fn() }));

const shared = await import("@breatic/shared");
const { picturePreparerFor } = await import("@server/agent/prepare-pictures.js");

const START = Date.parse("2026-11-19T00:00:00.000Z");
const SPEC = { version: 1 as const, longEdge: 1024, quality: 85 };
const SOURCE = { storageKey: "canonical/winner.png", contentType: "image/png" };
const RESULT = { width: 1024, height: 768, duration: null, agentPicture: { outcome: "generated", sizeBytes: 4567, mediaType: "image/jpeg" } };

/** Ordered record of waits and result reads. */
let events: string[];
/** When each result read was made. */
let readTimes: number[];

/**
 * The error the result route's client throws for a request still running.
 * @returns It.
 */
function stillRunning(): Error {
  const Running = (shared as unknown as { ReadRequestRunning?: new () => Error }).ReadRequestRunning;
  if (Running === undefined) throw new Error("@breatic/shared exports no ReadRequestRunning");
  return new Running();
}

/**
 * Script the result route: each call answers the next entry; the last repeats.
 * @param answers - A result, "running", or an Error to reject with.
 */
function resultAnswers(answers: readonly (typeof RESULT | "running" | Error)[]): void {
  h.result.mockImplementation(async () => {
    readTimes.push(Date.now());
    events.push("read");
    const answer = answers[Math.min(h.result.mock.calls.length - 1, answers.length - 1)];
    if (answer === "running") throw stillRunning();
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

/**
 * Read one picture on the fake clock with waits that never get a message.
 * @returns The waits and how the read ended.
 */
function readWithNoMessages(): { waits: ReturnType<typeof clockedWaits>; run: () => ReturnType<typeof drive<unknown>> } {
  const waits = clockedWaits(events, () => undefined);
  picturePreparerFor({ projectId: "project-1", userId: "user-1", studioId: "studio-1", waits });
  const callbacks = h.callbacks;
  if (callbacks === undefined) throw new Error("picture callback factory was not installed");
  return { waits, run: () => drive(callbacks.readPicture(SOURCE, SPEC)) };
}

/**
 * The deadline the start call carried.
 * @returns It.
 */
function startedDeadline(): number {
  return (h.start.mock.calls[0]?.[2] as { deadlineAt: number }).deadlineAt;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(START);
  events = [];
  readTimes = [];
  h.callbacks = undefined;
  h.start.mockReset().mockResolvedValue(undefined);
  h.result.mockReset();
  h.cancel.mockReset().mockResolvedValue(undefined);
  h.syncRead.mockReset();
  h.error.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("readPicture final check", () => {
  it("waits until the final-check time, then reads the result by storage key and request id once and answers it", async () => {
    resultAnswers([RESULT]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(h.start).toHaveBeenCalledTimes(1);
    expect(read.waits.made[0]?.calls[0]?.until).toBe(startedDeadline() - LEAD);
    expect(h.result).toHaveBeenCalledTimes(1);
    expect(h.result.mock.calls[0]?.[2]).toMatchObject({
      storageKey: SOURCE.storageKey,
      requestId: (h.start.mock.calls[0]?.[2] as { requestId: string }).requestId,
    });
    expect(outcome).toEqual({ ok: true, value: expect.objectContaining({ sizeBytes: 4567, mediaType: "image/jpeg" }) });
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("rechecks every poll_interval while the request is still running", async () => {
    resultAnswers(["running", "running", RESULT]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome.ok).toBe(true);
    expect(h.result).toHaveBeenCalledTimes(3);
    const calls = read.waits.made[0]?.calls ?? [];
    expect(calls[1]!.until - calls[1]!.at).toBe(POLL);
    expect(calls[2]!.until - calls[2]!.at).toBe(POLL);
  });

  it("retries a failed result read twice, final_check_retry_delay_ms apart, then rechecks at poll_interval", async () => {
    const down = new Error("ingest answered 503");
    resultAnswers([down, down, down, RESULT]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome.ok).toBe(true);
    expect(events.slice(0, 6)).toEqual(["wait", "read", "read", "read", "wait", "read"]);
    expect(readTimes.slice(1, 3).map((at, i) => at - readTimes[i]!)).toEqual([RETRY_DELAY, RETRY_DELAY]);
    const calls = read.waits.made[0]?.calls ?? [];
    expect(calls[1]!.until - calls[1]!.at).toBe(POLL);
  });

  it("fails as today at the deadline: logged as agent_picture_prepare_failed and thrown", async () => {
    resultAnswers(["running"]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome.ok).toBe(false);
    expect(h.result.mock.calls.length).toBeGreaterThan(1);
    const deadline = startedDeadline();
    for (const at of readTimes) expect(at).toBeLessThanOrEqual(deadline);
    for (const call of read.waits.made[0]?.calls ?? []) expect(call.until).toBeLessThanOrEqual(deadline);
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ storageKey: SOURCE.storageKey }), "agent_picture_prepare_failed");
    expect(read.waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });
});
