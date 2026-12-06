// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import type { CreditDecimal } from "@breatic/shared";

const { env } = vi.hoisted(() => ({ env: { CHARGING_ENABLED: true } }));
vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  env,
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
}));

const reserveCredits = vi.fn();
vi.mock("@domain/credit/creditHold.service.js", () => ({ reserveCredits: (...a: unknown[]) => reserveCredits(...a) }));

const { HoldRefused, SpendCapReachedError } = await import("@breatic/core");
const { holdRefusalCause, holdRun } = await import("@domain/credit/run-hold.service.js");

const RUN = { projectId: "p1", userId: "u1", referenceId: "task-1", required: 40 };

beforeEach(() => {
  vi.clearAllMocks();
  env.CHARGING_ENABLED = true;
  reserveCredits.mockResolvedValue({ ok: true });
});

describe("holdRun", () => {
  it("holds the estimate under the run's key for the task budget, in a transaction of its own", async () => {
    await holdRun(RUN);
    expect(reserveCredits).toHaveBeenCalledWith({ projectId: "p1", actorUserId: "u1", referenceId: "task-1", amount: 40, ttlMs: 7_200_000 }, undefined);
  });

  it("holds inside the caller's transaction when one is given", async () => {
    const tx = { claim: "transaction" } as unknown as Parameters<typeof holdRun>[1];
    await holdRun(RUN, tx);
    expect(reserveCredits).toHaveBeenCalledWith(expect.objectContaining({ referenceId: "task-1", amount: 40 }), tx);
  });

  it("holds the estimate settled to whole hundredths, and refuses with that figure (inner#1666)", async () => {
    await holdRun({ ...RUN, required: 7.000000000000001 });
    expect(reserveCredits).toHaveBeenCalledWith(expect.objectContaining({ amount: 7 }), undefined);
    reserveCredits.mockResolvedValue({ ok: false, studioId: "s1", spendable: "7.000000", held: "0.500000", available: "6.500000" });
    const err = await holdRun({ ...RUN, required: 7.000000000000001 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HoldRefused);
    expect(err).toMatchObject({ userId: "u1", required: 7, figures: { studioId: "s1", held: "0.500000" } });
  });

  it("refuses past a monthly spend limit with the limit's own error", async () => {
    reserveCredits.mockResolvedValue({ ok: false, cap: { scope: "member", limit: "10.000000", resetsAt: "2026-12-01T00:00:00.000Z" } });
    await expect(holdRun(RUN)).rejects.toBeInstanceOf(SpendCapReachedError);
  });

  it("holds nothing while charging is off", async () => {
    env.CHARGING_ENABLED = false;
    await holdRun(RUN);
    expect(reserveCredits).not.toHaveBeenCalled();
  });
});

/**
 * A studio position as a refused hold reports it.
 * @param spendable - Designated lots less debt.
 * @param held - What running work holds.
 * @returns The figures.
 */
function position(spendable: string, held: string): { spendable: CreditDecimal; held: CreditDecimal } {
  return { spendable: spendable as CreditDecimal, held: held as CreditDecimal };
}

describe("holdRefusalCause", () => {
  it("names the debt first, whatever running work holds", () => {
    expect(holdRefusalCause(position("-5", "20"), 1)).toBe("in_debt");
  });

  it("names held credits only when the balance would cover the run without them", () => {
    expect(holdRefusalCause(position("10", "8"), 5)).toBe("held");
    expect(holdRefusalCause(position("10", "8"), 11)).toBe("short");
  });

  it("calls a studio with nothing held and too little short", () => {
    expect(holdRefusalCause(position("2", "0"), 5)).toBe("short");
  });
});
