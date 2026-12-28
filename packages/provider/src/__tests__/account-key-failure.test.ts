// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Reading an account's key failure (inner#1953) off whatever a call threw. */

import { describe, expect, it } from "vitest";
import { AccountKeyFailure, accountKeyFailureIn, NoUpstreamAvailable } from "../errors.js";
import { deploymentKeySet, llmFailureOn } from "../keys.js";
import { accountKeys } from "./keys-harness.js";

describe("the edges of reading a key failure (inner#1953)", () => {
  it("names no upstream in the message of a failure that was given none", () => {
    expect(new AccountKeyFailure("m", "account_key_failed", { reason: "invalid" }).message).toBe("The upstream failed m on the account's key: invalid");
  });

  it("says a key set reaches no upstream of the model, and is read back through the errors that wrap it", () => {
    const missing = new AccountKeyFailure("m", "account_key_missing");
    expect(missing.message).toBe("The account's keys reach no upstream of m");
    expect(accountKeyFailureIn(new Error("wrapped", { cause: missing }))).toEqual({ kind: "account_key_missing" });
  });

  it("reads which upstream turned the key down and why, whether or not the error is an AccountKeyFailure", () => {
    const facts = { kind: "account_key_failed", upstream: "openrouter", reason: "no_balance" } as const;
    expect(accountKeyFailureIn(new Error("wrapped", { cause: new AccountKeyFailure("m", facts.kind, facts) }))).toEqual(facts);
    expect(accountKeyFailureIn(Object.assign(new Error("read back"), facts))).toEqual(facts);
  });

  it("finds no key failure on an error whose chain carries none", () => {
    expect(accountKeyFailureIn(new Error("plain", { cause: new Error("also plain") }))).toBeUndefined();
  });

  it("hands an account's key failure on as it is, and leaves a route that ran out on missing keys alone", () => {
    const turn = llmFailureOn(accountKeys({ openrouter: "acct-or" }), "m", "openrouter", () => null);
    const failure = new AccountKeyFailure("m", "account_key_failed", { upstream: "openrouter", reason: "no_balance" });
    expect(turn(failure)).toBe(failure);
    const ranOut = new NoUpstreamAvailable("m", [{ upstream: "deepseek", kind: "missing_key", envVar: "DEEPSEEK_API_KEY" }]);
    expect(turn(ranOut)).toBe(ranOut);
  });

  it("holds no deployment key for an upstream the configuration does not name", () => {
    const keys = deploymentKeySet({ upstreams: {} }, () => "never-read");
    expect(keys.keyOf("nope")).toBeUndefined();
  });
});
