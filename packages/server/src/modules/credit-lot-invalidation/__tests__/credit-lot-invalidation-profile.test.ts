// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from "vitest";
import type * as Core from "@breatic/core";
import { profile } from "@server/modules/credit-lot-invalidation/credit-lot-invalidation.service.js";

const h = vi.hoisted(() => ({ tx: {}, readInvalidationLot: vi.fn(), readAccountFacts: vi.fn(), readReceiptDetails: vi.fn() }));
vi.mock("@breatic/core", async io => ({ ...(await io<typeof Core>()), db: { transaction: async (run: (tx: unknown) => Promise<unknown>) => run(h.tx) } }));
vi.mock("@breatic/domain", () => ({ creditLotRepo: { readInvalidationLot: h.readInvalidationLot }, creditSourceRepo: { readReceiptDetails: h.readReceiptDetails }, creditLotInvalidationService: {} }));
vi.mock("@server/modules/auth/user.repo.js", () => ({ readAccountFacts: h.readAccountFacts }));

describe("credit lot invalidation profile invariant failures", () => {
  it("fault injection: throws when an owner protected by the foreign key cannot be read", async () => {
    // The real FK prevents this missing owner; this explicitly injected
    // repository fault verifies failure propagation, not a reachable product bug.
    const lotId = "00000000-0000-4000-8000-000000000001";
    const userId = "00000000-0000-4000-8000-000000000002";
    h.readInvalidationLot.mockResolvedValue({ lot: { id: lotId, userId }, deletedAt: null });
    h.readAccountFacts.mockResolvedValue(null);
    await expect(profile(lotId)).rejects.toThrow("Invalidation lot owner is absent");
    expect(h.readInvalidationLot).toHaveBeenCalledExactlyOnceWith(lotId, h.tx);
    expect(h.readAccountFacts).toHaveBeenCalledExactlyOnceWith(userId, h.tx);
    expect(h.readReceiptDetails).toHaveBeenCalledTimes(0);
  });
});
