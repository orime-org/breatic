// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker schedules the renewal-stop sweep (inner#2537 design §5.5): a
 * job scheduler `enterprise-renewal-stop-sweep` repeating every
 * `renewal_stop_sweep_seconds` of `config/commerce.yaml`, registered only
 * where the deployment sells, as the lot-mirror reconcile is; a failed run
 * and a failed schedule are logged. What one pass does is tested against the
 * database in the integration-tests package
 * (`enterprise-renewal-stop-alert.integration.test.ts`).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { getCommerceConfig, getWorkerConfig } from "@breatic/core";

const { ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE, runEnterpriseRenewalStopSweep } = await import("@worker/handlers/enterprise-renewal-stop-sweep.js");

const entry = readFileSync(resolve(import.meta.dirname, "../../index.ts"), "utf-8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
  .join("\n");

/**
 * The text before the brace that opens the block holding a position.
 * @param source - The entry's code.
 * @param at - A position inside some block.
 * @returns What stands before that block's `{` on its line.
 */
function enclosingHeader(source: string, at: number): string {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const ch = source[i];
    if (ch === "}") depth++;
    else if (ch === "{") {
      if (depth === 0) return source.slice(source.lastIndexOf("\n", i) + 1, i).trim();
      depth--;
    }
  }
  return "";
}

describe("the worker entry schedules the renewal-stop sweep", () => {
  it("names its own queue after the scheduler", () => {
    expect(ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE).toBe("enterprise-renewal-stop-sweep");
    expect(typeof runEnterpriseRenewalStopSweep).toBe("function");
  });

  it("runs a worker on the queue that calls one sweep, and logs a failed run", () => {
    expect(entry).toMatch(/createWorker[^\n]*\(\s*ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE\s*,[^\n]*runEnterpriseRenewalStopSweep\(\)/);
    expect(entry).toMatch(/logger\.error\([^\n]*"enterprise_renewal_stop_sweep_failed"\)/);
  });

  it("repeats it every renewal_stop_sweep_seconds and logs a failed schedule", () => {
    expect(entry).toMatch(/upsertJobScheduler\([\s\S]{0,200}every:\s*getCommerceConfig\(\)\.renewal_stop_sweep_seconds\s*\*\s*1_?000/);
    expect(entry).toMatch(/logger\.error\([^\n]*"enterprise_renewal_stop_sweep_schedule_failed"\)/);
  });

  it("registers it only where the deployment sells", () => {
    const at = entry.search(/createWorker[^\n]*\(\s*ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE/);
    expect(at).toBeGreaterThan(0);
    expect(enclosingHeader(entry, at)).toMatch(/^if \(env\.SELLING\)$/);
    const scheduled = entry.search(/upsertJobScheduler\([\s\S]{0,200}renewal_stop_sweep_seconds/);
    expect(scheduled).toBeGreaterThan(0);
    expect(enclosingHeader(entry, scheduled)).toMatch(/^if \(env\.SELLING\)$/);
  });

  it("reads a sixty-second interval from the tracked config", () => {
    expect(getCommerceConfig().renewal_stop_sweep_seconds).toBe(60);
  });

  it("runs one sweep at a time, so no alert is sent twice", () => {
    expect(getWorkerConfig().concurrency.per_queue[ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE]).toBe(1);
  });
});
