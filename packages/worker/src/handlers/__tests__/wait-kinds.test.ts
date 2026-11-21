// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The two kinds of waiting and the final check (breatic#1532 design 4.4).
 *
 * Waiting on remote work (a container, an instance, a read request) sleeps
 * until the path's final check, `final_check_lead_ms` before its deadline,
 * and after that re-checks every `poll_interval` until the deadline. Waiting
 * on a local resource (a refused container start, an instance that could not
 * be created, a full reading place) sleeps `poll_interval`, because no
 * completion message will come for it. `StillRunning` carries which kind it
 * is and keeps `resumeAt`. A failed status read is retried at most twice,
 * `final_check_retry_delay_ms` (`config/worker.yaml`) apart.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getWorkerConfig: () => ({ poll_interval: 3_000, final_check_retry_delay_ms: 2_500 }),
  getNodeTaskConfig: () => ({
    default_budget_ms: 7_200_000,
    final_check_lead_ms: 60_000,
    cost_wait_grace_ms: 120_000,
    cost_wait_delay_ms: 30_000,
    cost_wait_attempts: 6,
  }),
}));

const { StillRunning } = await import("@worker/handlers/still-running.js");
const { resumeAtFor, readRemoteWithRetries } = await import("@worker/handlers/final-check.js");

const DEADLINE = 10_000_000;
const FINAL_CHECK = DEADLINE - 60_000;

describe("StillRunning", () => {
  it.each(["remote", "local"] as const)("carries the %s kind beside resumeAt", (kind) => {
    const wait = new StillRunning(123, kind);

    expect(wait.kind).toBe(kind);
    expect(wait.resumeAt).toBe(123);
  });
});

describe("resumeAtFor", () => {
  it("sleeps a local wait for poll_interval", () => {
    expect(resumeAtFor("local", DEADLINE, 1_000)).toBe(4_000);
  });

  it("sleeps a remote wait until the final check before it", () => {
    expect(resumeAtFor("remote", DEADLINE, 1_000)).toBe(FINAL_CHECK);
  });

  it("re-checks a remote wait every poll_interval after the final check", () => {
    expect(resumeAtFor("remote", DEADLINE, FINAL_CHECK)).toBe(FINAL_CHECK + 3_000);
    expect(resumeAtFor("remote", DEADLINE, FINAL_CHECK + 10_000)).toBe(FINAL_CHECK + 13_000);
  });
});

describe("readRemoteWithRetries", () => {
  it("answers the read that succeeds within two retries", async () => {
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("502"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ status: "running" });

    const answer = await readRemoteWithRetries(read, { retryDelayMs: 0 });

    expect(answer).toEqual({ ok: true, value: { status: "running" } });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("gives up after the second retry and hands back the last error", async () => {
    const last = new Error("503");
    const read = vi
      .fn()
      .mockRejectedValueOnce(new Error("502"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(last)
      .mockResolvedValue({ status: "running" });

    const answer = await readRemoteWithRetries(read, { retryDelayMs: 0 });

    expect(answer).toEqual({ ok: false, err: last });
    expect(read).toHaveBeenCalledTimes(3);
  });

  describe("without options", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits the configured final_check_retry_delay_ms between tries", async () => {
      vi.useFakeTimers();
      const read = vi.fn().mockRejectedValueOnce(new Error("502")).mockResolvedValueOnce({ status: "running" });

      const answer = readRemoteWithRetries(read);
      await vi.advanceTimersByTimeAsync(2_499);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);

      await expect(answer).resolves.toEqual({ ok: true, value: { status: "running" } });
    });
  });
});
