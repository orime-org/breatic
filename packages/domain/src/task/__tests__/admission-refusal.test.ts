// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The line the server's generation routes and the worker log for a refused generation (inner#2193): our own failure
 * with its cause, a bypassed panel gate as a security trace, and nothing for the user's own situation.
 */

import { describe, expect, it } from "vitest";
import { refusalLogLine } from "@domain/task/admission-refusal.js";

const error = new Error("refused");

describe("refusalLogLine", () => {
  it("logs our own failure as an error carrying its cause", () => {
    const cause = new Error("queue unreachable");
    expect(refusalLogLine({ reason: "internal", error, cause })).toEqual({ level: "error", event: "generation_admission_failed", fields: { err: cause } });
  });

  it("logs a gate refusal as a security trace with what the gate recorded", () => {
    const log = { reason: "missing_source", field: "images" };
    expect(refusalLogLine({ reason: "missing_source", error, log })).toEqual({ level: "warn", event: "execute_gate_rejected", fields: log });
  });

  it.each(["storage_full", "spend_cap_reached", "account_inactive"] as const)("logs nothing for %s, the user's own situation", (reason) => {
    expect(refusalLogLine({ reason, error })).toBeNull();
  });
});
