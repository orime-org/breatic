// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbTx } from "@breatic/core";

const state = vi.hoisted(() => ({
  change: vi.fn(), reading: vi.fn(), snapshot: vi.fn(), oldBell: vi.fn(), bell: vi.fn(),
}));
vi.mock("@breatic/core", () => ({
  changeMembershipTier: state.change,
  getMembershipReadingForUser: state.reading,
  getSubscriptionSettlementNotice: state.snapshot,
}));
vi.mock("@breatic/domain", () => ({ enqueueMail: vi.fn() }));
vi.mock("@server/modules/notification/notification.service.js", () => ({
  createMembershipEnded: state.oldBell,
  createMembershipSubscriptionSettled: state.bell,
}));

import { settleTier } from "../settle-tier.js";

const tx = { identity: "one-transaction" } as unknown as DbTx;
const instant = "2026-11-30T04:00:00.000Z";
const snapshot = {
  version: 1, fromStoredTier: "pro", toStoredTier: "base", asOf: instant,
  subscriptionSituation: "none", effectiveTier: "team",
  survivingSources: [{ kind: "manual", tier: "team", expiresAt: "2099-01-01T00:00:00.000Z" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  state.change.mockResolvedValue({ changed: true, fromTier: "pro" });
  state.reading.mockResolvedValue({ storedTier: "pro", settlementProtected: false });
  state.snapshot.mockResolvedValue(snapshot);
});

describe("subscription settlement notice uses committed entitlement facts", () => {
  it("retains manual Team in the new bell payload and the caller's mail snapshot", async () => {
    const result = await settleTier({ userId: "account-one", toTier: "base", tx });
    expect(state.bell).toHaveBeenCalledWith({ userId: "account-one", payload: snapshot, tx });
    expect(state.snapshot).toHaveBeenCalledWith("account-one", "pro", tx);
    expect(result).toMatchObject({ changed: true, fromTier: "pro", endedFrom: "pro", notice: snapshot });
    expect(state.oldBell).not.toHaveBeenCalled();
  });

  it.each(["pro", "team"] as const)("does not claim a stored %s first invoice had previously settled", async (fromTier) => {
    state.change.mockResolvedValue({ changed: true, fromTier });
    const fact = { ...snapshot, fromStoredTier: fromTier, subscriptionSituation: "firstPaymentUnsettled", effectiveTier: "base", survivingSources: [] };
    state.snapshot.mockResolvedValue(fact);
    const result = await settleTier({ userId: "account-one", toTier: "base", tx });
    expect(state.bell).toHaveBeenCalledWith({ userId: "account-one", payload: fact, tx });
    expect(result).toMatchObject({ notice: fact });
  });

  it.each([
    { changed: false, fromTier: "pro" as const, toTier: "base" as const },
    { changed: true, fromTier: "base" as const, toTier: "base" as const },
    { changed: true, fromTier: "pro" as const, toTier: "team" as const },
    { changed: true, fromTier: "team" as const, toTier: "pro" as const },
    { changed: true, fromTier: "enterprise" as const, toTier: "base" as const },
  ])("keeps the original notification gate for $fromTier to $toTier changed=$changed", async ({ changed, fromTier, toTier }) => {
    state.change.mockResolvedValue({ changed, fromTier });
    const result = await settleTier({ userId: "account-one", toTier, tx });
    expect(state.bell).not.toHaveBeenCalled();
    expect(state.snapshot).not.toHaveBeenCalled();
    expect(result.endedFrom).toBeNull();
  });

  it("keeps enterprise and self-hosted protection ahead of the raw-tier change", async () => {
    state.reading.mockResolvedValue({ storedTier: "enterprise", settlementProtected: true });
    const result = await settleTier({ userId: "account-one", toTier: "base", tx });
    expect(state.change).not.toHaveBeenCalled();
    expect(state.bell).not.toHaveBeenCalled();
    expect(state.snapshot).not.toHaveBeenCalled();
    expect(result.endedFrom).toBeNull();
  });

  it("forms the snapshot after the stored-tier change and before persisting the bell", async () => {
    const calls: string[] = [];
    state.change.mockImplementation(async () => { calls.push("change"); return { changed: true, fromTier: "pro" }; });
    state.snapshot.mockImplementation(async () => { calls.push("snapshot"); return snapshot; });
    state.bell.mockImplementation(async () => { calls.push("bell"); });
    await settleTier({ userId: "account-one", toTier: "base", tx });
    expect(calls).toEqual(["change", "snapshot", "bell"]);
  });
});
