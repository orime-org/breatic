// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The runtime figures breatic#1532 adds (design 4.4): how the completion pull
 * loops pull and back off and how long completion messages and request
 * records are kept, in `config/worker.yaml`; the final-check lead in
 * `config/node-tasks.yaml`.
 */

import { describe, expect, it } from "vitest";

import { getNodeTaskConfig } from "@core/config/node-tasks.js";
import { getWorkerConfig } from "@core/config/worker.js";

describe("config/worker.yaml completion figures", () => {
  it("holds an empty pull open for 20 seconds", () => {
    expect(getWorkerConfig().completion_pull.wait_ms).toBe(20_000);
  });

  it("gives every pull figure as a whole number of the right sign", () => {
    const pull = getWorkerConfig().completion_pull;
    expect(Number.isInteger(pull.batch_size) && pull.batch_size >= 1 && pull.batch_size <= 100).toBe(true);
    expect(Number.isInteger(pull.visibility_timeout_ms) && pull.visibility_timeout_ms > 0).toBe(true);
    expect(Number.isInteger(pull.wake_retry_delay_ms) && pull.wake_retry_delay_ms >= 0).toBe(true);
    expect(Number.isInteger(pull.error_backoff_ms) && pull.error_backoff_ms > 0).toBe(true);
  });

  it("keeps an unacknowledged completion message for seven days", () => {
    expect(getWorkerConfig().completion_retention_ms).toBe(7 * 24 * 3_600_000);
  });

  it("keeps a read request's result for a positive time", () => {
    const { request_retention_ms } = getWorkerConfig();
    expect(Number.isInteger(request_retention_ms) && request_retention_ms > 0).toBe(true);
  });
});

describe("config/node-tasks.yaml completion figures", () => {
  it("has no grace past the cost window: a task waits on its cost only by its own lookups", () => {
    expect(getNodeTaskConfig()).not.toHaveProperty("cost_wait_grace_ms");
  });

  it("makes the final check inside the two-hour budget", () => {
    const { final_check_lead_ms, default_budget_ms } = getNodeTaskConfig();
    expect(Number.isInteger(final_check_lead_ms) && final_check_lead_ms > 0).toBe(true);
    expect(final_check_lead_ms).toBeLessThan(default_budget_ms);
  });
});
