// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The runtime figures breatic#1532 adds (design 4.4): how the completion pull
 * loops pull and back off, how far apart the final check's retries are, and
 * how long completion messages and request records are kept, in
 * `config/worker.yaml`; the final-check lead and the
 * cost-wait grace in `config/node-tasks.yaml`.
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

  it("spaces the final check's retries one second apart", () => {
    expect(getWorkerConfig().final_check_retry_delay_ms).toBe(1_000);
  });

  it("keeps a read request's result for a positive time", () => {
    const { request_retention_ms } = getWorkerConfig();
    expect(Number.isInteger(request_retention_ms) && request_retention_ms > 0).toBe(true);
  });
});

describe("config/node-tasks.yaml completion figures", () => {
  it("waits two minutes past a cost window for the last cost lookup", () => {
    expect(getNodeTaskConfig().cost_wait_grace_ms).toBe(120_000);
  });

  it("makes the final check inside the two-hour budget", () => {
    const { final_check_lead_ms, default_budget_ms } = getNodeTaskConfig();
    expect(Number.isInteger(final_check_lead_ms) && final_check_lead_ms > 0).toBe(true);
    expect(final_check_lead_ms).toBeLessThan(default_budget_ms);
  });
});
