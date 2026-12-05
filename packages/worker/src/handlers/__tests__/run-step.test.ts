// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's later run step, taken in the worker (inner#2193): one its Studio's full storage refused tells that
 * Studio's admin and logs the refusal, as a refusal on the server's request paths does.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ take: vi.fn(), tell: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("@breatic/domain", async () => ({
  runStepService: { takeRunStep: calls.take },
  tellAdminStorageFull: calls.tell,
  refusalLogLine: (await import("../../../../domain/src/task/admission-refusal.js")).refusalLogLine,
}));
vi.mock("@breatic/core", () => ({ logger: { info: calls.info, warn: calls.warn, error: calls.error } }));

import { takeRunStepJob } from "@worker/handlers/run-step.js";

const FULL = { studioId: "s1", adminUserId: "u1", enterprise: false, storageBytes: 10, usedBytes: 10 };
const STORAGE_FULL = { reason: "storage_full", error: new Error("full"), full: FULL };

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset();
  calls.tell.mockResolvedValue([]);
});

describe("takeRunStepJob", () => {
  it("tells the admin and logs the refusal when full storage refused the step", async () => {
    calls.take.mockResolvedValue({ outcome: "failed", refusal: STORAGE_FULL });
    expect(await takeRunStepJob("t1")).toEqual({ outcome: "failed" });
    expect(calls.tell).toHaveBeenCalledWith(FULL);
    expect(calls.info).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", adminUserId: "u1", purpose: "generate" }), "storage_quota_exceeded");
  });

  it("logs each leg of the notice that failed under its own line", async () => {
    const err = new Error("redis down");
    calls.take.mockResolvedValue({ outcome: "failed", refusal: STORAGE_FULL });
    calls.tell.mockResolvedValue([{ event: "storage_notice_window_unavailable", err }]);
    await takeRunStepJob("t1");
    expect(calls.error).toHaveBeenCalledWith(expect.objectContaining({ err, adminUserId: "u1", studioId: "s1" }), "storage_notice_window_unavailable");
  });

  it("tells nobody when the step was not refused for storage", async () => {
    calls.take.mockResolvedValue({ outcome: "failed" });
    await takeRunStepJob("t1");
    expect(calls.tell).not.toHaveBeenCalled();
  });

  it("logs our own failure behind a refused step with its cause", async () => {
    const cause = new Error("queue unreachable");
    calls.take.mockResolvedValue({ outcome: "failed", refusal: { reason: "internal", error: new Error("internal"), cause } });
    await takeRunStepJob("t1");
    expect(calls.error).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", err: cause }), "generation_admission_failed");
  });

  it("logs a refused panel gate as a security trace", async () => {
    calls.take.mockResolvedValue({ outcome: "failed", refusal: { reason: "missing_source", error: new Error("no source"), log: { reason: "missing_source" } } });
    await takeRunStepJob("t1");
    expect(calls.warn).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", reason: "missing_source" }), "execute_gate_rejected");
  });
});
