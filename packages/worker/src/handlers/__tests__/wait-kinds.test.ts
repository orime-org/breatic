// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Waiting on remote work and the final check (breatic#1532 design 4.4).
 *
 * Waiting on remote work (a container, an instance, a read request) sleeps
 * until the path's final check, `final_check_lead_ms` before its deadline,
 * and after that re-checks every `poll_interval` until the deadline. The wait
 * lives only in `resumeAtFor`; `StillRunning` keeps `resumeAt`.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@breatic/core", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  getWorkerConfig: () => ({ poll_interval: 3_000 }),
  getNodeTaskConfig: () => ({
    default_budget_ms: 7_200_000,
    final_check_lead_ms: 60_000,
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
  it("sleeps a remote wait until the final check before it", () => {
    expect(resumeAtFor(DEADLINE, 1_000)).toBe(FINAL_CHECK);
  });

  it("re-checks a remote wait every poll_interval after the final check", () => {
    expect(resumeAtFor(DEADLINE, FINAL_CHECK)).toBe(FINAL_CHECK + 3_000);
    expect(resumeAtFor(DEADLINE, FINAL_CHECK + 10_000)).toBe(FINAL_CHECK + 13_000);
  });

  it("caps a remote re-check at the deadline", () => {
    expect(resumeAtFor(DEADLINE, DEADLINE - 1_000)).toBe(DEADLINE);
  });

  // A pickup past the deadline (a worker that was down, a stopping job) must
  // still wait: a time at or before now re-runs the job at once, every pickup.
  it("re-checks a remote wait picked up past its deadline one poll_interval from now", () => {
    expect(resumeAtFor(DEADLINE, DEADLINE + 5_000)).toBe(DEADLINE + 5_000 + 3_000);
  });
});
