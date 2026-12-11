// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's later run step, taken in the worker (inner#2193): what did not go out and a refusal are logged
 * with the step, through the lines domain names for them (a refusal for full storage also tells the Studio's admin
 * there), as on the server's request paths.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ take: vi.fn(), reportRefusal: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@breatic/domain", () => ({
  runStepService: { takeRunStep: calls.take },
  reportRefusal: calls.reportRefusal,
}));
vi.mock("@breatic/core", () => ({ logger: { info: calls.info, warn: calls.warn, error: calls.error } }));

import { takeRunStepJob } from "@worker/handlers/run-step.js";

const STORAGE_FULL = { reason: "storage_full", error: new Error("full"), full: { studioId: "s1", adminUserId: "u1", enterprise: false, storageBytes: 10, usedBytes: 10 } };

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset();
  calls.reportRefusal.mockResolvedValue([]);
});

describe("takeRunStepJob", () => {
  it("hands a refusal to domain and logs each of its lines with the step", async () => {
    calls.take.mockResolvedValue({ outcome: "failed", refusal: STORAGE_FULL, failures: [] });
    calls.reportRefusal.mockResolvedValue([
      { level: "info", event: "storage_quota_exceeded", fields: { studioId: "s1", purpose: "generate" } },
      { level: "error", event: "storage_notice_window_unavailable", fields: { err: "redis down" } },
    ]);
    expect(await takeRunStepJob("t1")).toMatchObject({ outcome: "failed" });
    expect(calls.reportRefusal).toHaveBeenCalledWith(STORAGE_FULL, "generate");
    expect(calls.info).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", studioId: "s1" }), "storage_quota_exceeded");
    expect(calls.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", err: "redis down" }), "storage_notice_window_unavailable");
  });

  it("logs what did not go out under the name domain gave it", async () => {
    const lost = new Error("stream down");
    calls.take.mockResolvedValue({ outcome: "failed", failures: [{ level: "error", event: "run_step_release_failed", fields: { err: lost } }] });
    await takeRunStepJob("t1");
    expect(calls.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", err: lost }), "run_step_release_failed");
  });

  it("asks nothing of domain for a step that was not refused", async () => {
    calls.take.mockResolvedValue({ outcome: "admitted", failures: [] });
    await takeRunStepJob("t1");
    expect(calls.reportRefusal).not.toHaveBeenCalled();
  });
});
