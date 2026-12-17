// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { AccountKeyFailure, NoUpstreamAvailable, UpstreamRequestRejected, UpstreamTaskFailed } from "@breatic/provider";
import { DeadlinePassed } from "@breatic/shared";
import { describe, expect, it } from "vitest";
import { MediaUnavailable, UnderstandRefused } from "../../understand/types.js";
import { gradeFailure, markTold, ModelStopped } from "../grade-failure.js";

const busy = (): NoUpstreamAvailable => new NoUpstreamAvailable("m", [{ upstream: "up", kind: "failed", failure: "http_status", status: 503 }]);
const badKey = (): UpstreamRequestRejected => new UpstreamRequestRejected("m", "up", "no", [], { status: 401 });

describe("gradeFailure", () => {
  it.each([
    ["a content refusal", new UpstreamTaskFailed("up", "no", undefined, "content_blocked"), "warn", "content_blocked"],
    ["an upstream down", busy(), "warn", "upstream_unavailable"],
    ["the account's own key", new AccountKeyFailure("m", "account_key_failed"), "warn", "account_key"],
    ["a request the upstream refused", new UpstreamRequestRejected("m", "up", "no", [], { status: 400 }), "error", "request_rejected"],
    ["our key refused", badKey(), "error", "key_refused"],
    ["an error nobody named", new TypeError("x is undefined"), "error", undefined],
    ["a task out of time", new DeadlinePassed(), "warn", "deadline"],
    ["media that could not be read", new MediaUnavailable("unreachable"), "warn", "input_refused"],
    ["an understand refused by a content filter", new UnderstandRefused(200, "no", "content-filter"), "warn", "content_blocked"],
    ["an understand whose 403 blocked the content", new UnderstandRefused(403, "SAFETY", "deployment", true), "warn", "content_blocked"],
    ["an understand whose media was refused", new UnderstandRefused(413, "too large", "media"), "warn", "input_refused"],
    ["an understand whose address could not be fetched", new UnderstandRefused(400, "Cannot fetch content", "unfetchable"), "warn", "input_refused"],
    ["an understand on our refused key", new UnderstandRefused(401, "no", "deployment", false, badKey()), "error", "key_refused"],
    ["an understand while every upstream was down", new UnderstandRefused(0, "none", "deployment", false, busy()), "warn", "upstream_unavailable"],
    ["an understand refused with nothing more known", new UnderstandRefused(0, "none", "deployment"), "error", undefined],
    ["an answer a content filter stopped", new ModelStopped("content-filter", "blocked"), "warn", "content_blocked"],
    ["an answer cut at its length", new ModelStopped("length", "cut"), "warn", "upstream_failed"],
    ["a failure wrapped in another error", new Error("run failed", { cause: new ModelStopped("content-filter", "blocked") }), "warn", "content_blocked"],
  ] as const)("grades %s", (_name, error, level, cause) => {
    expect(gradeFailure(error)).toMatchObject({ level, cause });
  });

  it("reads the model and upstream under a stop that was read from a refusal", () => {
    const refusal = new UpstreamRequestRejected("m", "up", "SAFETY", [], { status: 403 });
    expect(gradeFailure(new ModelStopped("content-filter", "blocked", refusal))).toMatchObject({ cause: "content_blocked", model: "m", upstream: "up" });
  });

  it("says which model and upstream the call was on", () => {
    expect(gradeFailure(new Error("run failed", { cause: new UpstreamRequestRejected("m", "up", "no", [], { status: 400 }) }))).toEqual({ level: "error", cause: "request_rejected", model: "m", upstream: "up" });
  });

  it("reports one failure as an error once, however it is wrapped or thrown on", () => {
    const failure = new TypeError("x is undefined");
    expect(gradeFailure(failure).level).toBe("error");
    expect(gradeFailure(failure).level).toBe("warn");
    expect(gradeFailure(new Error("job failed", { cause: failure })).level).toBe("warn");
    expect(gradeFailure(new TypeError("x is undefined")).level).toBe("error");
  });

  it("reports an error wrapped first once when its inner error comes back alone", () => {
    const inner = new Error("inner");
    expect(gradeFailure(new Error("outer", { cause: inner })).level).toBe("error");
    expect(gradeFailure(inner).level).toBe("warn");
  });

  it("takes a failure told elsewhere at its word", () => {
    expect(gradeFailure(markTold(new Error("from the child job"), "request_rejected"))).toEqual({ level: "warn", cause: "request_rejected" });
    expect(gradeFailure(new Error("run failed", { cause: markTold(new Error("x"), undefined) }))).toEqual({ level: "warn", cause: undefined });
  });

  it("grades what is no object, and a cause chain that loops", () => {
    expect(gradeFailure("boom")).toEqual({ level: "error", cause: undefined });
    const a = new Error("a");
    a.cause = new Error("b", { cause: a });
    expect(gradeFailure(a)).toEqual({ level: "error", cause: undefined });
  });
});
