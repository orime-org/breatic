// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initCore, loadLocales } from "@breatic/core";
import type { DbTx } from "@breatic/core";
import { parseCreditDecimal } from "@breatic/shared";
import type { CreditLotEntity } from "@breatic/shared";
import { repayDesignatedLot } from "@domain/credit/creditLot.service.js";

const calls = vi.hoisted(() => ({ applyCharge: vi.fn(), adjustDebt: vi.fn(), appendLedgerEntry: vi.fn() }));
vi.mock("@domain/credit/creditLot.repo.js", () => calls);
const USER = "00000000-0000-4000-8000-000000000001";
const LOT = "00000000-0000-4000-8000-000000000002";
const STUDIO = "00000000-0000-4000-8000-000000000003";
const SOURCE = "00000000-0000-4000-8000-000000000004";
const tx = {} as DbTx;
const ORIGINAL: CreditLotEntity = { id: LOT, sourceId: SOURCE, sourceKind: "payment", userId: USER, purchasedCredits: "100.000000", remainingCredits: "100.000000", designatedStudioId: STUDIO, lifecycle: "active", refundAttempts: 0, createdAt: new Date("2026-12-01T00:00:00.000Z"), updatedAt: new Date("2026-12-01T00:00:00.000Z") };

beforeAll(() => { initCore({ DATABASE_URL: "postgres://localhost:5432/not_opened", NODE_ENV: "test" }); loadLocales(); });
beforeEach(() => {
  vi.clearAllMocks();
  calls.applyCharge.mockResolvedValue({ remainingCredits: "80.000000", lifecycle: "active" });
  calls.adjustDebt.mockResolvedValue("0.000000");
  calls.appendLedgerEntry.mockResolvedValue(undefined);
});

describe("credit lot invalidation repayment lifecycle guard", () => {
  it.each(["invalidated", "refund_pending", "refunding", "refunded"] as const)("refuses a %s lot before charging, changing debt or appending a repayment", async lifecycle => {
    const lot = { ...ORIGINAL, lifecycle, remainingCredits: lifecycle === "invalidated" || lifecycle === "refunded" ? "0.000000" : "100.000000", designatedStudioId: lifecycle === "invalidated" ? null : STUDIO };
    await expect(repayDesignatedLot({ lot, studioId: STUDIO, owedMicro: parseCreditDecimal("20.000000"), actorUserId: null }, tx)).rejects.toMatchObject({ statusCode: 409 });
    expect(calls.applyCharge).toHaveBeenCalledTimes(0);
    expect(calls.adjustDebt).toHaveBeenCalledTimes(0);
    expect(calls.appendLedgerEntry).toHaveBeenCalledTimes(0);
  });

  it.each(["active", "depleted"] as const)("preserves a zero repayment for a zero-balance %s lot", async lifecycle => {
    const lot = { ...ORIGINAL, lifecycle, remainingCredits: "0.000000" };
    expect(await repayDesignatedLot({ lot, studioId: STUDIO, owedMicro: parseCreditDecimal("20.000000"), actorUserId: null }, tx)).toEqual({ lot, repaidCredits: "0.000000", debtAfter: "20.000000" });
    expect(calls.applyCharge).toHaveBeenCalledTimes(0);
    expect(calls.adjustDebt).toHaveBeenCalledTimes(0);
    expect(calls.appendLedgerEntry).toHaveBeenCalledTimes(0);
  });

  it("retains active-lot repayment amounts and bookkeeping", async () => {
    expect(await repayDesignatedLot({ lot: ORIGINAL, studioId: STUDIO, owedMicro: parseCreditDecimal("20.000000"), actorUserId: null }, tx)).toEqual({ lot: { ...ORIGINAL, remainingCredits: "80.000000" }, repaidCredits: "20.000000", debtAfter: "0.000000" });
    expect(calls.applyCharge).toHaveBeenCalledExactlyOnceWith(LOT, "20.000000", tx);
    expect(calls.adjustDebt).toHaveBeenCalledExactlyOnceWith(STUDIO, "-20.000000", tx);
    expect(calls.appendLedgerEntry).toHaveBeenCalledExactlyOnceWith({ payerUserId: USER, actorUserId: null, entryType: "debt_repayment", studioId: STUDIO, amount: "-20.000000", lotId: LOT }, tx);
  });
});
