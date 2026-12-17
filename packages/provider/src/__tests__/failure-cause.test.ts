// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { APICallError, RetryError } from "ai";
import { describe, expect, it } from "vitest";
import {
  AccountKeyFailure, DeadlinePassed, NoUpstreamAvailable, SendNotAccepted, UnderstandInterrupted, UpstreamRequestRejected, UpstreamTaskFailed,
  type UnavailableReason,
} from "../errors.js";
import { failureCauseOf, isOurFault, upstreamWordsOf, type FailureCause } from "../failure-cause.js";
import { HttpStatus, NoAnswer, NotSent } from "../http/errors.js";
import { InBandError } from "../llm/switching.js";

const URL_ = "https://up.example/v1";
const rejected = (status?: number, reason?: "content_blocked"): UpstreamRequestRejected => new UpstreamRequestRejected("m", "up", "no", [], { ...(status === undefined ? {} : { status }), ...(reason === undefined ? {} : { reason }) });
const none = (...reasons: UnavailableReason[]): NoUpstreamAvailable => new NoUpstreamAvailable("m", reasons);
const missing: UnavailableReason = { upstream: "a", kind: "missing_key", envVar: "A_KEY" };
const unsupported = { upstream: "b", kind: "unsupported_input", reason: "too long" } as UnavailableReason;
const failed = (failure: string, status?: number): UnavailableReason => ({ upstream: "c", kind: "failed", failure, ...(status === undefined ? {} : { status }) });
const api = (statusCode: number | undefined, body?: unknown, extra: { data?: unknown; cause?: unknown } = {}): APICallError => new APICallError({
  message: "said", url: URL_, requestBodyValues: {}, ...(statusCode === undefined ? {} : { statusCode }), ...(body === undefined ? {} : { responseBody: typeof body === "string" ? body : JSON.stringify(body) }), ...extra,
});
const typed = (error_type: string): object => ({ error: { code: 403, message: "no", metadata: { error_type } } });

const CASES: [string, unknown, FailureCause | undefined][] = [
  ["a task the upstream refused for its content", new UpstreamTaskFailed("up", "no", undefined, "content_blocked"), "content_blocked"],
  ["a task the upstream failed", new UpstreamTaskFailed("up", "boom"), "upstream_failed"],
  ["a submit refused for its content", rejected(403, "content_blocked"), "content_blocked"],
  ["a submit refused as invalid", rejected(400), "request_rejected"],
  ["an answer provider cannot use", rejected(), "request_rejected"],
  ["a submit refused with 401", rejected(401), "key_refused"],
  ["a submit refused with 402", rejected(402), "key_refused"],
  ["a submit refused with 403", rejected(403), "key_refused"],
  ["an understand refused with 503", rejected(503), "upstream_unavailable"],
  ["no key for any upstream", none(missing), "not_configured"],
  ["no key for one upstream and an input the other cannot take", none(missing, unsupported), "input_refused"],
  ["an input check of ours that broke", none({ ...unsupported, evaluationError: "bad formula" } as UnavailableReason), undefined],
  ["every upstream down", none(failed("http_status", 502), failed("not_sent")), "upstream_unavailable"],
  ["one upstream down and our key out of balance at the other", none(failed("http_status", 502), failed("insufficient_balance")), "key_refused"],
  ["a model the upstream does not have", none(failed("model_not_found")), "request_rejected"],
  ["an upstream withdrawn", none({ upstream: "a", kind: "not_offered" }), "withdrawn"],
  ["a model withdrawn", none({ upstream: "", kind: "model_withdrawn" }), "withdrawn"],
  ["no reason at all", none(), undefined],
  ["the account's own key", new AccountKeyFailure("m", "account_key_failed", { reason: "invalid", cause: new HttpStatus(URL_, 401, "{}") }), "account_key"],
  ["a send the upstream did not take", new SendNotAccepted("up", new HttpStatus(URL_, 429, "{}")), "upstream_unavailable"],
  ["the deadline", new DeadlinePassed(0), "deadline"],
  ["a bare 404", new HttpStatus(URL_, 404, "{}"), "request_rejected"],
  ["a request never sent", new NotSent(URL_, new Error("ECONNREFUSED")), "upstream_unavailable"],
  ["an answer that never came", new NoAnswer(URL_, new Error("reset")), "upstream_unavailable"],
  ["an interrupted understand whose answer was lost", new UnderstandInterrupted("m", [], new NoAnswer(URL_, new Error("reset"))), "upstream_unavailable"],
  ["an interrupted understand that broke in our code", new UnderstandInterrupted("m", [], new TypeError("x is undefined")), undefined],
  ["an AI SDK 400", api(400, { error: { message: "bad" } }), "request_rejected"],
  ["an AI SDK 403 typed as blocked content", api(403, typed("content_policy_violation")), "content_blocked"],
  ["an AI SDK 403 typed as a model's refusal", api(403, typed("refusal")), "content_blocked"],
  ["an AI SDK 401", api(401, "<html>"), "key_refused"],
  ["an AI SDK 429 after its retries", new RetryError({ message: "m", reason: "maxRetriesExceeded", errors: [api(500), api(429)] }), "upstream_unavailable"],
  ["an AI SDK call with no answer", api(undefined, undefined, { cause: new NotSent(URL_, new Error("x")) }), "upstream_unavailable"],
  ["a 200 that held an error", api(200, undefined, { data: { code: 502, message: "down" } }), "upstream_unavailable"],
  ["an error in a stream before its content", new InBandError({ code: 403, message: "no", metadata: { error_type: "content_policy_violation" } }), "content_blocked"],
  ["a plain error value in a stream", { code: 502, message: "The upstream stopped" }, "upstream_unavailable"],
  ["a plain error value with Anthropic's type", { type: "overloaded_error", message: "Overloaded" }, "upstream_unavailable"],
  ["a plain error value with no status", { message: "Provider returned error" }, "upstream_failed"],
  ["an error of ours", new Error("x"), undefined],
  ["an error wrapping a provider failure", new Error("run failed", { cause: new UpstreamTaskFailed("up", "boom") }), "upstream_failed"],
  ["a text", "boom", undefined],
  ["nothing", undefined, undefined],
];

describe("failureCauseOf", () => {
  it.each(CASES)("reads %s", (_name, error, cause) => {
    expect(failureCauseOf(error)).toBe(cause);
  });

  it("ends on a cause chain that loops", () => {
    const a = new Error("a");
    a.cause = new Error("b", { cause: a });
    expect(failureCauseOf(a)).toBeUndefined();
  });
});

describe("isOurFault", () => {
  it("is true of what only we can mend, an unknown failure included", () => {
    expect(([undefined, "request_rejected", "key_refused", "not_configured"] as const).map(isOurFault)).toEqual([true, true, true, true]);
  });
  it("is false of the content, the input, the upstream, the account's key and the deadline", () => {
    expect((["content_blocked", "input_refused", "upstream_failed", "upstream_unavailable", "withdrawn", "account_key", "deadline"] as const).map(isOurFault)).toEqual(Array(7).fill(false));
  });
});

describe("upstreamWordsOf", () => {
  it.each([
    ["a failed task", new UpstreamTaskFailed("up", "Flagged"), "Flagged"],
    ["a refused submit", new UpstreamRequestRejected("m", "up", "ours", [], { status: 400, upstreamError: "bad field" }), "bad field"],
    ["a status", new HttpStatus(URL_, 400, '{"error":{"message":"too long"}}'), "too long"],
    ["an AI SDK error's body", api(403, { error: { message: "Blocked" } }), "Blocked"],
    ["an AI SDK error's data", api(200, undefined, { data: { code: 403, message: "Blocked" } }), "Blocked"],
    ["an error in a stream before its content", new InBandError({ code: 403, message: "Blocked" }), "Blocked"],
    ["a plain error value", { code: 403, message: "Blocked" }, "Blocked"],
    ["an error wrapping one", new Error("ours", { cause: new UpstreamTaskFailed("up", "Flagged") }), "Flagged"],
    ["an error of ours", new Error("ours"), undefined],
    ["a task failed without words", new UpstreamTaskFailed("up", undefined), undefined],
  ])("reads %s", (_name, error, said) => {
    expect(upstreamWordsOf(error)).toBe(said);
  });
});
