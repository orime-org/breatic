// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The lines the server's generation routes and the worker log for a refused generation (inner#2193): full storage
 * tells the admin and has its own line, our own failure is logged with its cause, a bypassed panel gate as a security
 * trace, and the user's own situation with no line.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ reportStorageFull: vi.fn() }));

vi.mock("@domain/asset/storage-full-notice.js", () => ({ reportStorageFull: calls.reportStorageFull }));

import { reportRefusal } from "@domain/task/admission-refusal.js";

const error = new Error("refused");
const FULL = { studioId: "s1", adminUserId: "u1", enterprise: false, storageBytes: 10, usedBytes: 10 };

beforeEach(() => {
  calls.reportStorageFull.mockReset();
});

describe("reportRefusal", () => {
  it("logs our own failure as an error carrying its cause", async () => {
    const cause = new Error("queue unreachable");
    expect(await reportRefusal({ reason: "internal", error, cause }, "generate")).toEqual([
      { level: "error", event: "generation_admission_failed", fields: { err: cause } },
    ]);
  });

  it("logs a gate refusal as a security trace with what the gate recorded", async () => {
    const log = { reason: "missing_source", field: "images" };
    expect(await reportRefusal({ reason: "missing_source", error, log }, "generate")).toEqual([
      { level: "warn", event: "execute_gate_rejected", fields: log },
    ]);
  });

  it("tells the admin of full storage and hands back what that logs", async () => {
    const lines = [{ level: "info", event: "storage_quota_exceeded", fields: { studioId: "s1" } }];
    calls.reportStorageFull.mockResolvedValue(lines);
    expect(await reportRefusal({ reason: "storage_full", error, full: FULL }, "generate")).toEqual(lines);
    expect(calls.reportStorageFull).toHaveBeenCalledWith(FULL, "generate");
  });

  it.each(["spend_cap_reached", "account_inactive"] as const)("logs nothing for %s, the user's own situation", async (reason) => {
    expect(await reportRefusal({ reason, error }, "generate")).toEqual([]);
    expect(calls.reportStorageFull).not.toHaveBeenCalled();
  });
});
