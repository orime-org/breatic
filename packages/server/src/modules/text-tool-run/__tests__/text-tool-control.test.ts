// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createTextToolControl } from "../text-tool-control.js";

describe("an accepted text run has separate output and production", () => {
  it("freezes output while allowing accepted generation to finish", () => {
    const control = createTextToolControl();
    expect(control.outputSignal.aborted).toBe(false);
    expect(control.producerSignal.aborted).toBe(false);
    control.stop("freeze");
    expect(control.outputSignal.aborted).toBe(true);
    expect(control.producerSignal.aborted).toBe(false);
    expect(control.stopReason()).toBe("freeze");
  });
  it("keeps normal client cancellation connected to computation", () => {
    const control = createTextToolControl();
    control.stop("client_left_or_stop");
    expect(control.outputSignal.aborted).toBe(true);
    expect(control.producerSignal.aborted).toBe(true);
    expect(control.stopReason()).toBe("client_left_or_stop");
  });
  it("does not let the disconnect caused by freeze abort computation", () => {
    const control = createTextToolControl();
    control.outputSignal.addEventListener("abort", () => control.stop("client_left_or_stop"));
    control.stop("freeze");
    expect(control.producerSignal.aborted).toBe(false);
    expect(control.stopReason()).toBe("freeze");
  });
  it("does not restart computation when freeze follows a normal leave", () => {
    const control = createTextToolControl();
    control.stop("client_left_or_stop");
    control.stop("freeze");
    expect(control.producerSignal.aborted).toBe(true);
    expect(control.stopReason()).toBe("client_left_or_stop");
  });
  it("keeps the first reason and computation decision for every later stop", () => {
    fc.assert(fc.property(fc.array(fc.constantFrom("freeze" as const, "client_left_or_stop" as const), { minLength: 1 }), (events) => {
      const control = createTextToolControl();
      events.forEach((event) => control.stop(event));
      expect(control.stopReason()).toBe(events[0]);
      expect(control.outputSignal.aborted).toBe(true);
      expect(control.producerSignal.aborted).toBe(events[0] === "client_left_or_stop");
    }));
  });
});
