// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Core from "@breatic/core";
import type { CreditLotInvalidationWrite, DbTx } from "@breatic/core";
import type { CreditLotEntity } from "@breatic/shared";
import { parseCreditDecimal, serializeCreditMicro } from "@breatic/shared";
import { invalidateLot, lifecycleRefusal, snapshotOf } from "@domain/credit/creditLotInvalidation.service.js";

const h = vi.hoisted(() => ({ order: [] as string[], lockDebt: vi.fn(), lockInvalidationLot: vi.fn(), markInvalidated: vi.fn(), appendLedgerEntry: vi.fn(), appendLotLifecycle: vi.fn() }));
vi.mock("@breatic/core", async io => ({ ...(await io<typeof Core>()), commerceOutboxRepo: { appendLotLifecycle: h.appendLotLifecycle } }));
vi.mock("@domain/credit/creditLot.repo.js", () => ({ lockDebt: h.lockDebt, lockInvalidationLot: h.lockInvalidationLot, markInvalidated: h.markInvalidated, appendLedgerEntry: h.appendLedgerEntry }));
const USER = "00000000-0000-4000-8000-000000000001";
const LOT = "00000000-0000-4000-8000-000000000002";
const STUDIO = "00000000-0000-4000-8000-000000000003";
const SOURCE = "00000000-0000-4000-8000-000000000004";
const OTHER = "00000000-0000-4000-8000-000000000005";
const KEY = "bo-00000000-0000-4000-8000-000000000006";
const tx = {} as DbTx;
const LOT_ROW: CreditLotEntity = { id: LOT, sourceId: SOURCE, sourceKind: "payment", userId: USER, purchasedCredits: "100.000000", remainingCredits: "80.000000", designatedStudioId: STUDIO, lifecycle: "active", refundAttempts: 0, createdAt: new Date("2026-12-01T00:00:00.000Z"), updatedAt: new Date("2026-12-01T00:00:00.000Z") };
const EXPECTED = { userId: USER, sourceId: SOURCE, sourceKind: "payment" as const, lifecycle: "active" as const, remainingCredits: serializeCreditMicro(parseCreditDecimal("80.000000")), designatedStudioId: STUDIO };
const BODY: CreditLotInvalidationWrite = { reason: "Invalidate issued lot", expected: EXPECTED };
const UPDATED: CreditLotEntity = { ...LOT_ROW, lifecycle: "invalidated", remainingCredits: "0.000000", designatedStudioId: null };

beforeEach(() => {
  vi.resetAllMocks(); h.order.length = 0;
  h.lockDebt.mockImplementation(async () => { h.order.push("debt"); return "0.000000"; });
  h.lockInvalidationLot.mockImplementation(async () => { h.order.push("lot"); return { lot: LOT_ROW, deletedAt: null }; });
  h.markInvalidated.mockResolvedValue(UPDATED);
  h.appendLedgerEntry.mockResolvedValue(undefined); h.appendLotLifecycle.mockResolvedValue(true);
});

describe("credit lot invalidation domain decisions", () => {
  it.each([
    ["active", null], ["depleted", null], ["invalidated", "already_invalidated"],
    ["refund_pending", "refund_in_progress"], ["refunding", "refund_in_progress"], ["refunded", "already_refunded"],
  ] as const)("maps the current %s lifecycle to its finite decision", (lifecycle, code) => {
    expect(lifecycleRefusal(lifecycle)).toBe(code);
  });

  it("normalizes the authoritative amount without rounding micro-credits", () => {
    expect(snapshotOf({ ...LOT_ROW, remainingCredits: "80.1" })).toEqual({ ...EXPECTED, remainingCredits: "80.100000" });
  });

  it("locks the preview Studio before the lot, then records one pack-level adjustment", async () => {
    const answer = await invalidateLot({ lotId: LOT, key: KEY, body: BODY }, tx);
    expect(h.order).toEqual(["debt", "lot"]);
    expect(h.lockDebt).toHaveBeenCalledExactlyOnceWith(STUDIO, tx);
    expect(h.lockInvalidationLot).toHaveBeenCalledExactlyOnceWith(LOT, tx);
    expect(h.markInvalidated).toHaveBeenCalledExactlyOnceWith(LOT, tx);
    expect(h.appendLedgerEntry).toHaveBeenCalledExactlyOnceWith({ payerUserId: USER, actorUserId: null, studioId: null, projectId: null, lotId: LOT, entryType: "invalidation", amount: "-80.000000", description: BODY.reason, referenceId: KEY }, tx);
    expect(h.appendLotLifecycle).toHaveBeenCalledExactlyOnceWith(UPDATED, tx);
    expect(answer).toEqual({ status: "applied", before: EXPECTED, after: { ...EXPECTED, lifecycle: "invalidated", remainingCredits: "0.000000", designatedStudioId: null }, invalidatedCredits: "80.000000" });
  });

  it("skips the Studio lock for an originally unassigned lot", async () => {
    h.lockInvalidationLot.mockResolvedValue({ lot: { ...LOT_ROW, designatedStudioId: null }, deletedAt: null });
    expect(await invalidateLot({ lotId: LOT, key: KEY, body: { ...BODY, expected: { ...EXPECTED, designatedStudioId: null } } }, tx)).toMatchObject({ status: "applied", invalidatedCredits: "80.000000" });
    expect(h.lockDebt).toHaveBeenCalledTimes(0);
  });

  it.each(["missing", "deleted"] as const)("retains a finite %s target refusal without ledger or outbox writes", async state => {
    h.lockInvalidationLot.mockResolvedValue(state === "missing" ? null : { lot: LOT_ROW, deletedAt: new Date("2026-12-01T01:00:00.000Z") });
    expect(await invalidateLot({ lotId: LOT, key: KEY, body: BODY }, tx)).toEqual({ status: "refused", code: state === "missing" ? "lot_not_found" : "lot_deleted" });
    expect(h.markInvalidated).toHaveBeenCalledTimes(0); expect(h.appendLedgerEntry).toHaveBeenCalledTimes(0); expect(h.appendLotLifecycle).toHaveBeenCalledTimes(0);
  });

  it.each(["userId", "sourceId", "sourceKind", "lifecycle", "remainingCredits", "designatedStudioId"] as const)("refuses a changed %s after locking without changing funds", async field => {
    const body = structuredClone(BODY);
    if (field === "sourceKind") body.expected.sourceKind = "gift";
    else if (field === "lifecycle") body.expected.lifecycle = "depleted";
    else if (field === "remainingCredits") body.expected.remainingCredits = serializeCreditMicro(parseCreditDecimal("79.000000"));
    else body.expected[field] = OTHER;
    expect(await invalidateLot({ lotId: LOT, key: KEY, body }, tx)).toEqual({ status: "refused", code: "snapshot_changed" });
    expect(h.lockDebt).toHaveBeenCalledExactlyOnceWith(body.expected.designatedStudioId, tx);
    expect(h.markInvalidated).toHaveBeenCalledTimes(0); expect(h.appendLedgerEntry).toHaveBeenCalledTimes(0); expect(h.appendLotLifecycle).toHaveBeenCalledTimes(0);
  });

  it.each([
    ["invalidated", "already_invalidated"], ["refund_pending", "refund_in_progress"],
    ["refunding", "refund_in_progress"], ["refunded", "already_refunded"],
  ] as const)("refuses a matching %s snapshot with its current reason", async (lifecycle, code) => {
    const lot = { ...LOT_ROW, lifecycle, remainingCredits: "0.000000", designatedStudioId: null };
    h.lockInvalidationLot.mockResolvedValue({ lot, deletedAt: null });
    expect(await invalidateLot({ lotId: LOT, key: KEY, body: { ...BODY, expected: { ...EXPECTED, lifecycle, remainingCredits: serializeCreditMicro(parseCreditDecimal("0.000000")), designatedStudioId: null } } }, tx)).toEqual({ status: "refused", code });
    expect(h.markInvalidated).toHaveBeenCalledTimes(0); expect(h.appendLedgerEntry).toHaveBeenCalledTimes(0); expect(h.appendLotLifecycle).toHaveBeenCalledTimes(0);
  });

  it("preserves a zero-valued invalidation adjustment for depleted funds", async () => {
    const before = { ...EXPECTED, lifecycle: "depleted" as const, remainingCredits: serializeCreditMicro(parseCreditDecimal("0.000000")) };
    h.lockInvalidationLot.mockResolvedValue({ lot: { ...LOT_ROW, lifecycle: "depleted", remainingCredits: "0.000000" }, deletedAt: null });
    expect(await invalidateLot({ lotId: LOT, key: KEY, body: { ...BODY, expected: before } }, tx)).toEqual({ status: "applied", before, after: { ...before, lifecycle: "invalidated", designatedStudioId: null }, invalidatedCredits: "0.000000" });
    expect(h.appendLedgerEntry).toHaveBeenCalledWith(expect.objectContaining({ amount: "0.000000" }), tx);
  });

  it("throws when its locked conditional transition does not apply", async () => {
    h.markInvalidated.mockResolvedValue(null);
    await expect(invalidateLot({ lotId: LOT, key: KEY, body: BODY }, tx)).rejects.toThrow("Locked invalidation lot transition did not apply");
    expect(h.appendLedgerEntry).toHaveBeenCalledTimes(0); expect(h.appendLotLifecycle).toHaveBeenCalledTimes(0);
  });

  it.each(["ledger", "outbox"] as const)("propagates the original %s error to the enclosing transaction", async stage => {
    const cause = new Error(`Synthetic invalidation ${stage} failure`);
    (stage === "ledger" ? h.appendLedgerEntry : h.appendLotLifecycle).mockRejectedValue(cause);
    await expect(invalidateLot({ lotId: LOT, key: KEY, body: BODY }, tx)).rejects.toBe(cause);
    if (stage === "ledger") expect(h.appendLotLifecycle).toHaveBeenCalledTimes(0);
  });

  it("conserves generated precise remainders in the ledger adjustment and immutable result", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 99999999 }), async micro => {
      const credits = serializeCreditMicro(parseCreditDecimal(`${Math.trunc(micro / 1000000)}.${String(micro % 1000000).padStart(6, "0")}`));
      const lot = { ...LOT_ROW, remainingCredits: credits };
      h.lockInvalidationLot.mockResolvedValue({ lot, deletedAt: null });
      const result = await invalidateLot({ lotId: LOT, key: KEY, body: { ...BODY, expected: { ...EXPECTED, remainingCredits: credits } } }, tx);
      expect(result).toMatchObject({ status: "applied", invalidatedCredits: credits, after: { remainingCredits: "0.000000" } });
      expect(h.appendLedgerEntry).toHaveBeenLastCalledWith(expect.objectContaining({ amount: `-${credits}` }), tx);
    }), { seed: 190, numRuns: 50 });
  });
});
