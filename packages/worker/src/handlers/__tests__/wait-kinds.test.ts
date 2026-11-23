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
 * completion message will come for it. The kind lives only in `resumeAtFor`;
 * `StillRunning` keeps `resumeAt`. The retried status read is tested beside it in
 * `packages/domain/src/agent/__tests__/completion-waits.test.ts`.
 */

import { describe, expect, it, vi } from "vitest";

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

// The real wake-up time, read from the config mock above.
vi.mock("@breatic/domain", async () => await import("@domain/agent/completion-waits.js"));

const { StillRunning } = await import("@worker/handlers/still-running.js");
const { resumeAtFor } = await import("@worker/handlers/final-check.js");

const DEADLINE = 10_000_000;
const FINAL_CHECK = DEADLINE - 60_000;

describe("StillRunning", () => {
  it("carries resumeAt", () => {
    expect(new StillRunning(123).resumeAt).toBe(123);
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

  it("caps a remote re-check at the deadline", () => {
    expect(resumeAtFor("remote", DEADLINE, DEADLINE - 1_000)).toBe(DEADLINE);
  });

  // A pickup past the deadline (a worker that was down, a stopping job) must
  // still wait: a time at or before now re-runs the job at once, every pickup.
  it("re-checks a remote wait picked up past its deadline one poll_interval from now", () => {
    expect(resumeAtFor("remote", DEADLINE, DEADLINE + 5_000)).toBe(DEADLINE + 5_000 + 3_000);
  });
});
