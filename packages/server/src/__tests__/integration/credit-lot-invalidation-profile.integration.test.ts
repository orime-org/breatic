// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { call, useInternalApp } from "./internal-api-harness.js";
import { GRANT_ADMIN } from "./operator-credit-grant-fixtures.js";
import { invalidationProfilePath, lotSnapshot, seedInvalidationLot } from "./credit-lot-invalidation-fixtures.js";

const suite = useInternalApp("credit-lot-invalidation-deleted-profile");

describe("credit lot invalidation unavailable profile", () => {
  it("shows a soft-deleted lot as unavailable while preserving its authoritative original facts", async () => {
    const fx = await seedInvalidationLot(suite); const snapshot = await lotSnapshot(suite.sql, fx.lotId);
    await suite.sql`update credit_lots set deleted_at=now() where id=${fx.lotId}`;
    const response = await call(suite.baseUrl, invalidationProfilePath(fx.lotId), { admin: GRANT_ADMIN });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ lotId: fx.lotId, account: { id: fx.userId, email: fx.email }, source: { id: snapshot.sourceId, kind: "payment", detail: null }, purchasedCredits: "100.000000", snapshot, canInvalidate: false, reason: "lot_deleted" });
    expect(await suite.sql`select id from credit_ledger where lot_id=${fx.lotId} and entry_type='invalidation'`).toEqual([]);
  });
});
