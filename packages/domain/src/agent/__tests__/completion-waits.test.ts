// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * When a wait for remote work wakes on its own, and how it reads that work
 * once (#1532 design 4.4).
 *
 * `nextCheckAt` sleeps until the final check, `final_check_lead_ms` before
 * the deadline but never more than half the wait's window, then every
 * `poll_interval`, never past the deadline. `readRemoteWithRetries` tries a
 * failed read again at most twice, `final_check_retry_delay_ms` apart.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const LEAD = 300_000;
const POLL = 3_000;
const RETRY_DELAY = 2_500;

vi.mock("@breatic/core", () => ({
  getNodeTaskConfig: () => ({ final_check_lead_ms: LEAD }),
  getWorkerConfig: () => ({ poll_interval: POLL, final_check_retry_delay_ms: RETRY_DELAY }),
}));

const { nextCheckAt, readRemoteWithRetries } = await import("@domain/agent/completion-waits.js");

describe("nextCheckAt", () => {
  const STARTED = 1_000_000;
  const DEADLINE = STARTED + 7_200_000;
  const FINAL_CHECK = DEADLINE - LEAD;
  const window = { startedAt: STARTED, deadlineAt: DEADLINE };

  it("sleeps until the final check, final_check_lead_ms before the deadline", () => {
    expect(nextCheckAt(STARTED, window)).toBe(FINAL_CHECK);
    expect(nextCheckAt(FINAL_CHECK - 1, window)).toBe(FINAL_CHECK);
  });

  it("re-checks every poll_interval from the final check on", () => {
    expect(nextCheckAt(FINAL_CHECK, window)).toBe(FINAL_CHECK + POLL);
    expect(nextCheckAt(FINAL_CHECK + 10_000, window)).toBe(FINAL_CHECK + 10_000 + POLL);
  });

  it("caps a re-check before the deadline at the deadline", () => {
    expect(nextCheckAt(DEADLINE - 1_000, window)).toBe(DEADLINE);
    expect(nextCheckAt(DEADLINE - 1, window)).toBe(DEADLINE);
  });

  // A wait picked up at or past its deadline (a worker that was down, a
  // stopping job) must still sleep: a moment at or before now wakes at once
  // and turns the wait into a busy loop.
  it("waits one poll_interval from now at or past the deadline, never at or before now", () => {
    expect(nextCheckAt(DEADLINE, window)).toBe(DEADLINE + POLL);
    expect(nextCheckAt(DEADLINE + 5_000, window)).toBe(DEADLINE + 5_000 + POLL);
    expect(nextCheckAt(DEADLINE + 3_600_000, window)).toBe(DEADLINE + 3_600_000 + POLL);
  });

  it("waits one poll_interval from now past the deadline of a short window", () => {
    const short = { startedAt: STARTED, deadlineAt: STARTED + 90_000 };
    expect(nextCheckAt(short.deadlineAt + 1, short)).toBe(short.deadlineAt + 1 + POLL);
  });

  it("caps the lead at half a window shorter than twice the lead", () => {
    const short = { startedAt: STARTED, deadlineAt: STARTED + 90_000 };
    const halfway = STARTED + 45_000;

    expect(nextCheckAt(STARTED, short)).toBe(halfway);
    expect(nextCheckAt(halfway, short)).toBe(halfway + POLL);
    expect(nextCheckAt(short.deadlineAt - 1_000, short)).toBe(short.deadlineAt);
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
      await vi.advanceTimersByTimeAsync(RETRY_DELAY - 1);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);

      await expect(answer).resolves.toEqual({ ok: true, value: { status: "running" } });
    });
  });
});
