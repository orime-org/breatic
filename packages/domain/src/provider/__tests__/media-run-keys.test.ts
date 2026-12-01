// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a media run is held for, whichever keys it carries (inner#1953). */

import { describe, expect, it, vi } from "vitest";

const judge = vi.hoisted(() => vi.fn());
vi.mock("@domain/credit/creditHold.service.js", () => ({ judgeBalanceAdmission: judge }));

import { HoldRefused, SpendCapReachedError } from "@breatic/core";
import { creditsToHold } from "@domain/provider/media-run-keys.js";
import type { RunKeys } from "@domain/provider/run-keys.js";

const OURS = { keys: undefined, keyId: null, payerUserId: null } as unknown as RunKeys["media"];
const ACCOUNT = { keys: undefined, keyId: "row-1", payerUserId: "u-1" } as unknown as RunKeys["media"];

describe("creditsToHold", () => {
  it("holds the estimate when the run carries no keys at all", async () => {
    expect(await creditsToHold(null, "p", "u", async () => 7)).toBe(7);
    expect(await creditsToHold(undefined, "p", "u", async () => 7)).toBe(7);
  });

  it("holds the estimate on our keys", async () => {
    expect(await creditsToHold({ media: OURS, llm: null, llmCharged: false }, "p", "u", async () => 3)).toBe(3);
  });

  it("holds nothing on the payer's key, and checks the balance only for a charged step on ours", async () => {
    judge.mockResolvedValue(null);
    expect(await creditsToHold({ media: ACCOUNT, llm: null, llmCharged: false }, "p", "u", async () => 3)).toBeNull();
    expect(judge).not.toHaveBeenCalled();
    expect(await creditsToHold({ media: ACCOUNT, llm: OURS, llmCharged: true }, "p", "u", async () => 3)).toBeNull();
    expect(judge).toHaveBeenCalledOnce();
  });

  it("refuses a charged step on our keys at a balance at zero with the figures to explain, or at a spend limit", async () => {
    const keys = { media: ACCOUNT, llm: OURS, llmCharged: true };
    judge.mockResolvedValueOnce({ reason: "no_credits", studioId: "s1", spendable: "0.000000" });
    await expect(creditsToHold(keys, "p", "u", async () => 3)).rejects.toBeInstanceOf(HoldRefused);
    judge.mockResolvedValueOnce({ reason: "spend_cap", cap: { scope: "studio", limit: "10", resetsAt: "2027-01-01T00:00:00.000Z" } });
    await expect(creditsToHold(keys, "p", "u", async () => 3)).rejects.toBeInstanceOf(SpendCapReachedError);
  });
});
