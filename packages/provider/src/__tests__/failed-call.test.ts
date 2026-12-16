// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { RetryError } from "ai";
import { describe, expect, it } from "vitest";
import { NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed } from "../errors.js";
import { failedCallOf, noteFailedCall } from "../failed-call.js";

describe("failedCallOf", () => {
  it("reads the model and upstream an error names, whatever wraps it", () => {
    const refused = new UpstreamRequestRejected("m", "up", "no", [], { status: 400 });
    expect(failedCallOf(refused)).toEqual({ model: "m", upstream: "up" });
    expect(failedCallOf(new Error("ours", { cause: refused }))).toEqual({ model: "m", upstream: "up" });
    expect(failedCallOf(new UpstreamTaskFailed("up", "x"))).toEqual({ upstream: "up" });
  });

  it("names every upstream tried when none took the call", () => {
    expect(failedCallOf(new NoUpstreamAvailable("m", [
      { upstream: "a", kind: "failed", failure: "http_status", status: 503 },
      { upstream: "b", kind: "failed", failure: "no_answer" },
    ]))).toEqual({ model: "m", upstream: "a,b" });
  });

  it("reads a note on an error or a plain value that names no call, the first note standing", () => {
    const value = { code: 503, message: "busy" };
    noteFailedCall(value, { model: "m", upstream: "up" });
    noteFailedCall(value, { model: "other", upstream: "other" });
    expect(failedCallOf(value)).toEqual({ model: "m", upstream: "up" });
    const last = new Error("last");
    noteFailedCall(last, { model: "m", upstream: "up" });
    expect(failedCallOf(new RetryError({ message: "gave up", reason: "maxRetriesExceeded", errors: [new Error("first"), last] }))).toEqual({ model: "m", upstream: "up" });
  });

  it("knows nothing of a value that is no object or an error nobody noted", () => {
    noteFailedCall("text", { model: "m" });
    expect(failedCallOf("text")).toEqual({});
    expect(failedCallOf(new Error("ours"))).toEqual({});
    const partly = new Error("ours");
    noteFailedCall(partly, { model: "m", upstream: undefined });
    expect(failedCallOf(partly)).toEqual({ model: "m" });
  });
});
