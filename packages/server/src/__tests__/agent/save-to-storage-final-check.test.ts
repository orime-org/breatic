// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The Agent's save of a link checks ft_ itself when no message comes
 * (#1532 design 4.4 "最终查询", 5.7 F6 "截止前最终查询时刻", 5.10 F9;
 * acceptance 4, 6).
 *
 * The turn waits on the process inbox until the final-check time
 * (`deadlineAt - final_check_lead_ms`). When that passes with no message it
 * reads the ft_ instance status once: complete → its `output` is registered
 * as the message would have been; still running → recheck every
 * `poll_interval`; errored → restart through the restart route; not found
 * before the deadline → create it again under the same id. A status read that
 * fails is retried twice, then rechecked at `poll_interval`. At the deadline
 * the save fails as today: the grant is voided and nothing is registered.
 */

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type * as DomainModule from "@breatic/domain";
import type * as SharedModule from "@breatic/shared";
import { clockedWaits, drive, type ClockedWait } from "@server/__tests__/agent/helpers/clocked-waits.js";

/** Under half of the 70 s deadline, so the final check is `LEAD` before it, not capped at half the call. */
const LEAD = 30_000;
const POLL = 3_000;

const h = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  assertAccess: vi.fn(),
  assertStorageAllowance: vi.fn(),
  noteIngestSideEffects: vi.fn(),
  startUserLinkFetch: vi.fn(),
  recreateUserLinkFetch: vi.fn(),
  abortUserLinkFetch: vi.fn(),
  settleMeasuredUpload: vi.fn(),
  readInstance: vi.fn(),
  restartInstance: vi.fn(),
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
  readWorkflowInstanceAtIngest: h.readInstance,
  restartWorkflowInstanceAtIngest: h.restartInstance,
}));
vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<typeof DomainModule>();
  return {
    ...actual,
    backendUploadService: {
      ...actual.backendUploadService,
      startUserLinkFetch: h.startUserLinkFetch,
      recreateUserLinkFetch: h.recreateUserLinkFetch,
      abortUserLinkFetch: h.abortUserLinkFetch,
    },
    settleMeasuredUpload: h.settleMeasuredUpload,
  };
});
vi.mock("@server/config/rate-limits.js", () => ({ getRateLimit: () => ({ max: 30, windowSeconds: 60 }) }));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: h.assertAccess }));
vi.mock("@server/modules/asset/storageQuota.service.js", () => ({ assertStorageAllowance: h.assertStorageAllowance }));
vi.mock("@server/modules/asset/ingest-side-effects.js", () => ({ noteIngestSideEffects: h.noteIngestSideEffects }));

const { SaveRefused } = await import("@breatic/domain");
const { saveToStorageFor } = await import("@server/agent/save-to-storage.js");

const START = Date.parse("2026-11-19T00:00:00.000Z");
const DEADLINE = START + 70_000;
const FINAL_CHECK = DEADLINE - LEAD;
const LINK = "https://imgs.example/cat.jpg";
const KEY = "url/2026-11-19/k.jpg";
const FT_ID = `ft_${createHash("sha256").update(KEY, "utf8").digest("hex").slice(0, 40)}`;

const REPORT = {
  storageKey: KEY,
  sha256: "a".repeat(64),
  sizeBytes: 2048,
  contentType: "image/jpeg",
  width: 500,
  height: 375,
  durationSeconds: null,
  cover: null,
  upright: null,
};

const REGISTERED = {
  outcome: {
    status: "registered",
    assetId: "a1",
    fileUrl: "https://resource.example/url/k.jpg",
    kind: "image",
    coverUrl: null,
    ownRow: true,
    width: 500,
    height: 375,
    durationSeconds: null,
    mimeType: "image/jpeg",
    sizeBytes: 2048,
  },
};

/** Ordered record of waits and remote reads. */
let events: string[];
/** When each status read was made. */
let readTimes: number[];

/**
 * The ft_ instance's output once it is complete: the fetch_finished message body.
 * @param wait - The turn's wait.
 * @returns The output.
 */
function doneOutput(wait: ClockedWait): Record<string, unknown> {
  return { kind: "fetch_finished", waiter: wait.waiter, objectId: KEY, source: FT_ID, status: "done", report: REPORT };
}

/**
 * Script the status route: each call answers the next entry; the last repeats.
 * @param waitsRef - Gives the wait the output echoes.
 * @param answers - What each read answers: a reading, or an Error to reject with.
 */
function statusAnswers(waitsRef: () => ClockedWait | undefined, answers: readonly (unknown | "complete")[]): void {
  h.readInstance.mockImplementation(async () => {
    readTimes.push(Date.now());
    events.push("read");
    const answer = answers[Math.min(h.readInstance.mock.calls.length - 1, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    if (answer === "complete") {
      const wait = waitsRef();
      if (wait === undefined) throw new Error("no wait was registered");
      return { found: true, status: "complete", output: doneOutput(wait) };
    }
    return answer;
  });
}

/**
 * Run one save on the fake clock with waits that never get a message.
 * @returns The waits and how the save ended.
 */
function saveWithNoMessages(): { wait: () => ClockedWait | undefined; run: () => ReturnType<typeof drive<unknown>> } {
  const waits = clockedWaits(events, () => undefined);
  return {
    wait: () => waits.made[0],
    run: () => drive(saveToStorageFor({ projectId: "p1", userId: "u1", waits })(LINK)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(START);
  events = [];
  readTimes = [];
  h.checkRateLimit.mockResolvedValue({ allowed: true });
  h.assertAccess.mockResolvedValue(undefined);
  h.assertStorageAllowance.mockResolvedValue(undefined);
  h.startUserLinkFetch.mockResolvedValue({ storageKey: KEY, deadlineAt: DEADLINE });
  h.recreateUserLinkFetch.mockResolvedValue(undefined);
  h.abortUserLinkFetch.mockResolvedValue(undefined);
  h.restartInstance.mockResolvedValue(undefined);
  h.settleMeasuredUpload.mockResolvedValue(REGISTERED);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("saveToStorageFor final check on ft_", () => {
  it("waits until the final-check time, then reads the ft_ status once and registers its output", async () => {
    const save = saveWithNoMessages();
    statusAnswers(save.wait, ["complete"]);

    const outcome = await save.run();

    expect(save.wait()?.calls[0]?.until).toBe(FINAL_CHECK);
    expect(h.readInstance).toHaveBeenCalledTimes(1);
    expect(h.readInstance).toHaveBeenCalledWith("https://ingest.test", "shared-secret", FT_ID);
    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
    expect(h.settleMeasuredUpload).toHaveBeenCalledWith(expect.objectContaining({ storageKey: KEY, status: "done", report: REPORT }));
    expect(outcome).toEqual({ ok: true, value: { url: REGISTERED.outcome.fileUrl, mimeType: "image/jpeg", width: 500, height: 375 } });
  });

  it("rechecks every poll_interval while ft_ is still running, then registers once it completes", async () => {
    const save = saveWithNoMessages();
    statusAnswers(save.wait, [{ found: true, status: "running" }, { found: true, status: "running" }, "complete"]);

    const outcome = await save.run();

    expect(outcome.ok).toBe(true);
    expect(h.readInstance).toHaveBeenCalledTimes(3);
    const calls = save.wait()?.calls ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls[1]!.until - calls[1]!.at).toBe(POLL);
    expect(calls[2]!.until - calls[2]!.at).toBe(POLL);
    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
  });

  it("retries a failed status read twice, then rechecks at poll_interval", async () => {
    const save = saveWithNoMessages();
    const down = new Error("ingest answered 503");
    statusAnswers(save.wait, [down, down, down, "complete"]);

    const outcome = await save.run();

    expect(outcome.ok).toBe(true);
    // One final check made of a read and two retries, a wait of one poll, then the recheck.
    expect(events.slice(0, 6)).toEqual(["wait", "read", "read", "read", "wait", "read"]);
    const calls = save.wait()?.calls ?? [];
    expect(calls[1]!.until - calls[1]!.at).toBe(POLL);
    expect(h.readInstance).toHaveBeenCalledTimes(4);
    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
  });

  it("creates ft_ again under the same storage key when the status read finds none before the deadline", async () => {
    const save = saveWithNoMessages();
    statusAnswers(save.wait, [{ found: false }, "complete"]);

    const outcome = await save.run();

    expect(outcome.ok).toBe(true);
    expect(h.startUserLinkFetch).toHaveBeenCalledTimes(1);
    expect(h.recreateUserLinkFetch).toHaveBeenCalledTimes(1);
    const [storageKey, url, waiter, deadlineAt] = h.recreateUserLinkFetch.mock.calls[0] as [string, string, unknown, number];
    expect(storageKey).toBe(KEY);
    expect(url).toBe(LINK);
    expect(waiter).toEqual(save.wait()?.waiter);
    expect(deadlineAt).toBe(DEADLINE);
    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
  });

  it("restarts an errored ft_ through the restart route and keeps checking", async () => {
    const save = saveWithNoMessages();
    statusAnswers(save.wait, [{ found: true, status: "errored" }, "complete"]);

    const outcome = await save.run();

    expect(outcome.ok).toBe(true);
    expect(h.restartInstance).toHaveBeenCalledTimes(1);
    expect(h.restartInstance).toHaveBeenCalledWith("https://ingest.test", "shared-secret", FT_ID);
    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
  });

  it("fails the save at the deadline as today: the grant is voided and nothing is registered", async () => {
    const save = saveWithNoMessages();
    statusAnswers(save.wait, [{ found: true, status: "running" }]);

    const outcome = await save.run();

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.err).not.toBeInstanceOf(SaveRefused);
    expect(h.readInstance.mock.calls.length).toBeGreaterThan(1);
    for (const at of readTimes) expect(at).toBeLessThanOrEqual(DEADLINE);
    for (const call of save.wait()?.calls ?? []) expect(call.until).toBeLessThanOrEqual(DEADLINE);
    expect(h.abortUserLinkFetch).toHaveBeenCalledTimes(1);
    expect(h.abortUserLinkFetch.mock.calls[0]?.[0]).toBe(KEY);
    expect(h.settleMeasuredUpload).not.toHaveBeenCalled();
    const logged = [...h.log.warn.mock.calls, ...h.log.error.mock.calls].map((call) => call[1]);
    expect(logged).toContain("agent_save_failed");
    expect(save.wait()?.close).toHaveBeenCalledTimes(1);
  });

  it("ends the save at once with SaveRefused when the final check finds ft_ complete with a refused output, registering it once", async () => {
    const save = saveWithNoMessages();
    h.readInstance.mockImplementation(async () => {
      readTimes.push(Date.now());
      events.push("read");
      const wait = save.wait();
      if (wait === undefined) throw new Error("no wait was registered");
      return {
        found: true,
        status: "complete",
        output: { kind: "fetch_finished", waiter: wait.waiter, objectId: KEY, source: FT_ID, status: "refused", reason: "unsupported_type" },
      };
    });
    h.settleMeasuredUpload.mockResolvedValue({
      outcome: { status: "rejected", reason: "unsupported_type" },
      refused: { reason: "unsupported_type", contentType: "text/html" },
    });

    const outcome = await save.run();

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.err).toBeInstanceOf(SaveRefused);
    // settleMeasuredUpload is the step that applies the ingest report, so once here is once there.
    expect(h.settleMeasuredUpload).toHaveBeenCalledTimes(1);
    expect(h.settleMeasuredUpload).toHaveBeenCalledWith(expect.objectContaining({ storageKey: KEY, status: "refused", reason: "unsupported_type" }));
    expect(h.noteIngestSideEffects).toHaveBeenCalledTimes(1);
    expect(h.readInstance).toHaveBeenCalledTimes(1);
    expect(readTimes).toEqual([FINAL_CHECK]);
    expect(save.wait()?.calls).toHaveLength(1);
  });
});
