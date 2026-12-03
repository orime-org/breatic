// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { db, creditLotInvalidationProfileSchema, creditLotInvalidationResultSchema } from "@breatic/core";
import type { CreditLotInvalidationProfile, CreditLotInvalidationResult, CreditLotInvalidationWrite } from "@breatic/core";
import { creditLotRepo, creditSourceRepo, creditLotInvalidationService } from "@breatic/domain";
import { parseCreditDecimal, serializeCreditMicro } from "@breatic/shared";
import * as operationRepo from "@server/modules/credit-lot-invalidation/credit-lot-invalidation.repo.js";
import * as userRepo from "@server/modules/auth/user.repo.js";

/** The signed original operator and normalized confirmation. */
export interface InvalidationRequest { lotId: string; key: string; hash: string; adminId: string; body: CreditLotInvalidationWrite }
/** The finite internal HTTP answer, including absent original results and key conflicts. */
export type InvalidationAnswer<T> = { status: 200; body: T } | { status: 404; body: { code: "not_found" } } | { status: 409; body: { code: "idempotency_conflict" } };

/**
 * Read the current lot, owner and immutable source provenance for confirmation.
 * @param lotId - The original lot identity.
 * @returns The validated current profile, or an absent lot.
 * @throws {Error} When the database or authoritative stored facts fail validation.
 */
export async function profile(lotId: string): Promise<InvalidationAnswer<CreditLotInvalidationProfile>> {
  return db.transaction(async tx => {
    const current = await creditLotRepo.readInvalidationLot(lotId, tx);
    if (current === null) return { status: 404, body: { code: "not_found" } };
    const lot = current.lot;
    const account = await userRepo.readAccountFacts(lot.userId, tx);
    if (account === null) throw new Error("Invalidation lot owner is absent");
    const details = await creditSourceRepo.readReceiptDetails([lot], tx);
    const receipt = details.get(lot.sourceId);
    const reason = current.deletedAt !== null ? "lot_deleted" : creditLotInvalidationService.lifecycleRefusal(lot.lifecycle);
    return { status: 200, body: creditLotInvalidationProfileSchema.parse({ lotId, account: { id: account.userId, email: account.email },
      source: { id: lot.sourceId, kind: lot.sourceKind, detail: receipt?.giftOrigin ?? receipt?.contractNumber ?? null },
      purchasedCredits: serializeCreditMicro(parseCreditDecimal(lot.purchasedCredits)), snapshot: creditLotInvalidationService.snapshotOf(lot),
      canInvalidate: reason === null, reason }) };
  });
}

/**
 * Retrieve the immutable original decision independently of current product state.
 * @param key - The original operator confirmation key.
 * @returns The committed decision, or an operation not currently recorded.
 * @throws {Error} When the database or stored decision fails validation.
 */
export async function operation(key: string): Promise<InvalidationAnswer<CreditLotInvalidationResult>> {
  const previous = await operationRepo.findOperation(key);
  return previous === null ? { status: 404, body: { code: "not_found" } } : { status: 200, body: previous.result };
}

/**
 * Commit one original decision with its complete balance, ledger and mirror effects.
 * @param request - The signed original confirmation identity and intent.
 * @returns Its immutable applied or refused decision, or a conflicting key reuse.
 * @throws {Error} When any write fails; all operation and balance effects roll back.
 */
export async function invalidate(request: InvalidationRequest): Promise<InvalidationAnswer<CreditLotInvalidationResult>> {
  return db.transaction(async tx => {
    await operationRepo.lockOperationKey(request.key, tx);
    const previous = await operationRepo.findOperation(request.key, tx);
    if (previous !== null) return previous.requestHash === request.hash
      ? { status: 200, body: previous.result } : { status: 409, body: { code: "idempotency_conflict" } };
    const operation = { key: request.key, lotId: request.lotId, adminId: request.adminId, requestHash: request.hash, recordedAt: new Date().toISOString() };
    const decision = await creditLotInvalidationService.invalidateLot(request, tx);
    const result = creditLotInvalidationResultSchema.parse({ ...decision, operation });
    await operationRepo.insertOperation({ ...request, result }, tx);
    return { status: 200, body: result };
  });
}
