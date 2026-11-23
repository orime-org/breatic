// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * `web_fetch` checks its read itself when no message comes (#1532 design 4.4
 * "最终查询", 4.5 MediaContainer/WebReader "结果送达", 5.7 F6, 5.9 F8;
 * acceptance 6, 16).
 *
 * The turn waits on the process inbox until `request.deadlineAt -
 * final_check_lead_ms`. With no message by then it reads the result route by
 * request id once: an answer is returned; a request still running
 * (`ReadRequestRunning`) is rechecked every `poll_interval`; a read that
 * fails is retried twice, then rechecked at `poll_interval`. At the deadline
 * the read fails as today: thrown and logged as `web_fetch_read_failed`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as SharedModule from "@breatic/shared";
import type { ReadPagesAnswer, ReadPagesRequest } from "@breatic/shared";
import { clockedWaits, drive } from "@server/__tests__/agent/helpers/clocked-waits.js";

/** Under half of the 70 s deadline, so the final check is `LEAD` before it, not capped at half the call. */
const LEAD = 30_000;
const POLL = 3_000;

const h = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  start: vi.fn(),
  result: vi.fn(),
  cancel: vi.fn(),
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  checkRateLimit: h.checkRateLimit,
  getRedis: () => ({}),
  logger: h.log,
  env: { INGEST_BASE_URL: "https://ingest.test", INGEST_SHARED_SECRET: "shared-secret" },
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000, final_check_lead_ms: 30_000, cost_wait_grace_ms: 120_000 }),
  getWorkerConfig: () => ({ poll_interval: 3_000 }),
}));
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  startPageReadAtIngest: h.start,
  readPageReadAtIngest: h.result,
  cancelPageReadAtIngest: h.cancel,
}));
vi.mock("@server/config/rate-limits.js", () => ({ getRateLimit: () => ({ max: 10, windowSeconds: 60 }) }));

const shared = await import("@breatic/shared");
const { readPagesFor } = await import("@server/agent/read-pages.js");

const START = Date.parse("2026-11-19T00:00:00.000Z");
const DEADLINE = START + 70_000;

const REQUEST: ReadPagesRequest = {
  urls: ["https://a.example/one"],
  deadlineAt: DEADLINE,
  pageTimeoutMs: 30_000,
  settleMs: 8_000,
  concurrency: 6,
  maxBytes: 20_971_520,
};

const ANSWER: ReadPagesAnswer = {
  pages: [{ url: "https://a.example/one", status: "ok", httpStatus: 200, finalUrl: "https://a.example/one", title: "One", kind: "html", text: "Body" }],
  usage: { wallMs: 1_000, cpuUsec: 10_000 },
};

/** Ordered record of waits and result reads. */
let events: string[];
/** When each result read was made. */
let readTimes: number[];

/**
 * Script the result route: each call answers the next entry; the last repeats.
 * @param answers - An answer (a done record), "running" (a running record), or an Error the route rejects with.
 */
function resultAnswers(answers: readonly (ReadPagesAnswer | "running" | Error)[]): void {
  h.result.mockImplementation(async (): Promise<SharedModule.ReadRequestRecord> => {
    readTimes.push(Date.now());
    events.push("read");
    const answer = answers[Math.min(h.result.mock.calls.length - 1, answers.length - 1)];
    if (answer === "running") return { state: "running", result: null, failure: null };
    if (answer instanceof Error) throw answer;
    return { state: "done", result: answer, failure: null };
  });
}

/**
 * Run one read on the fake clock with waits that never get a message.
 * @returns The waits and how the read ended.
 */
function readWithNoMessages(): { waits: ReturnType<typeof clockedWaits>; run: () => ReturnType<typeof drive<ReadPagesAnswer>> } {
  const waits = clockedWaits(events, () => undefined);
  return { waits, run: () => drive(readPagesFor({ userId: "u1", waits })(REQUEST)) };
}

/**
 * The request id the start call carried.
 * @returns The id.
 */
function startedRequestId(): string {
  return (h.start.mock.calls[0]?.[2] as { requestId: string }).requestId;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(START);
  events = [];
  readTimes = [];
  h.checkRateLimit.mockResolvedValue({ allowed: true });
  h.start.mockResolvedValue(undefined);
  h.cancel.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("readPagesFor final check", () => {
  it("waits until the final-check time, then reads the result by its request id once and answers it", async () => {
    resultAnswers([ANSWER]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(read.waits.made[0]?.calls[0]?.until).toBe(DEADLINE - LEAD);
    expect(h.result).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.result.mock.calls[0]?.[2])).toContain(startedRequestId());
    expect(outcome).toEqual({ ok: true, value: ANSWER });
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("rechecks every poll_interval while the request is still running", async () => {
    resultAnswers(["running", "running", ANSWER]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome).toEqual({ ok: true, value: ANSWER });
    expect(h.result).toHaveBeenCalledTimes(3);
    const calls = read.waits.made[0]?.calls ?? [];
    expect(calls[1]!.until - calls[1]!.at).toBe(POLL);
    expect(calls[2]!.until - calls[2]!.at).toBe(POLL);
  });

  it("retries a failed result read twice, then rechecks at poll_interval", async () => {
    const down = new Error("ingest answered 503");
    resultAnswers([down, down, down, ANSWER]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome).toEqual({ ok: true, value: ANSWER });
    expect(events.slice(0, 6)).toEqual(["wait", "read", "read", "read", "wait", "read"]);
    const calls = read.waits.made[0]?.calls ?? [];
    expect(calls[1]!.until - calls[1]!.at).toBe(POLL);
  });

  it("fails as today at the deadline: thrown and logged as web_fetch_read_failed", async () => {
    resultAnswers(["running"]);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome.ok).toBe(false);
    expect(h.result.mock.calls.length).toBeGreaterThan(1);
    for (const at of readTimes) expect(at).toBeLessThanOrEqual(DEADLINE);
    for (const call of read.waits.made[0]?.calls ?? []) expect(call.until).toBeLessThanOrEqual(DEADLINE);
    expect(h.log.warn).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1" }), "web_fetch_read_failed");
    expect(read.waits.made[0]?.close).toHaveBeenCalledTimes(1);
  });

  it("ends at once with the request's own failure when the final check reads a failed record: one result read, no retries, no rechecks", async () => {
    // The real result-route client, and the real record-to-error step (`pageReadResultOf`) runs as it does in production.
    const actual = await vi.importActual<typeof SharedModule>("@breatic/shared");
    h.result.mockImplementation(async (...args: Parameters<typeof actual.readPageReadAtIngest>) => {
      readTimes.push(Date.now());
      events.push("read");
      return await actual.readPageReadAtIngest(...args);
    });
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ state: "failed", result: null, failure: "reader_not_started" }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const read = readWithNoMessages();

    const outcome = await read.run();

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.err).toBeInstanceOf(shared.UploadHttpError);
    expect((outcome.err as InstanceType<typeof shared.UploadHttpError>).status).toBe(503);
    expect(h.result).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readTimes).toEqual([DEADLINE - LEAD]);
    expect(read.waits.made[0]?.calls).toHaveLength(1);
  });
});
