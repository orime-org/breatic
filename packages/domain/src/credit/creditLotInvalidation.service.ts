// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { commerceOutboxRepo } from "@breatic/core";
import type { CreditLotInvalidationRefusal, CreditLotInvalidationSnapshot, CreditLotInvalidationWrite, DbTx } from "@breatic/core";
import { parseCreditDecimal, serializeCreditMicro } from "@breatic/shared";
import type { CreditLotEntity } from "@breatic/shared";
import * as creditLotRepo from "@domain/credit/creditLot.repo.js";

/** A transaction-local decision, before its original operation identity is attached. */
export type InvalidationDecision =
  | { status: "applied"; before: CreditLotInvalidationSnapshot; after: CreditLotInvalidationSnapshot; invalidatedCredits: string }
  | { status: "refused"; code: CreditLotInvalidationRefusal };

/**
 * Preserve the exact current facts used by preview and execution.
 * @param lot - The current lot reading.
 * @returns The fixed-precision original snapshot.
 * @throws {Error} When a stored credit amount violates its numeric representation.
 */
export function snapshotOf(lot: CreditLotEntity): CreditLotInvalidationSnapshot {
  return { userId: lot.userId, sourceId: lot.sourceId, sourceKind: lot.sourceKind, lifecycle: lot.lifecycle,
    remainingCredits: serializeCreditMicro(parseCreditDecimal(lot.remainingCredits)), designatedStudioId: lot.designatedStudioId };
}

/**
 * Explain the current lifecycle without changing the original refund process.
 * @param lifecycle - The lot's current lifecycle.
 * @returns Its finite refusal or null when the lot may be invalidated.
 */
export function lifecycleRefusal(lifecycle: CreditLotEntity["lifecycle"]): CreditLotInvalidationRefusal | null {
  if (lifecycle === "invalidated") return "already_invalidated";
  if (lifecycle === "refund_pending" || lifecycle === "refunding") return "refund_in_progress";
  if (lifecycle === "refunded") return "already_refunded";
  return null;
}

/**
 * Compare every confirmed fact after acquiring the lot lock.
 * @param current - The actual locked reading.
 * @param expected - The original operator-confirmed preview.
 * @returns Whether the complete original preview remains applicable.
 * @throws {Error} When a stored credit amount cannot be parsed.
 */
function matchesSnapshot(current: CreditLotInvalidationSnapshot, expected: CreditLotInvalidationSnapshot): boolean {
  return current.userId === expected.userId && current.sourceId === expected.sourceId && current.sourceKind === expected.sourceKind
    && current.lifecycle === expected.lifecycle && current.designatedStudioId === expected.designatedStudioId
    && parseCreditDecimal(current.remainingCredits) === parseCreditDecimal(expected.remainingCredits);
}

/**
 * Invalidate only the remainder in the caller's original-operation transaction.
 * The expected Studio debt is taken before the lot, as charges and designations do.
 * A changed designation is refused without acquiring a second Studio lock.
 * @param input - The original lot identity, confirmation body and stable request key.
 * @param input.lotId - The target lot identity.
 * @param input.body - The normalized reason and complete confirmed snapshot.
 * @param input.key - The immutable original operation key used by the ledger.
 * @param tx - The transaction already retaining the original-key lock.
 * @returns The immutable applied facts or finite refusal.
 * @throws {Error} When any balance, ledger or outbox write fails; all effects roll back.
 */
export async function invalidateLot(input: { lotId: string; body: CreditLotInvalidationWrite; key: string }, tx: DbTx): Promise<InvalidationDecision> {
  if (input.body.expected.designatedStudioId !== null) await creditLotRepo.lockDebt(input.body.expected.designatedStudioId, tx);
  const current = await creditLotRepo.lockInvalidationLot(input.lotId, tx);
  if (current === null) return { status: "refused", code: "lot_not_found" };
  if (current.deletedAt !== null) return { status: "refused", code: "lot_deleted" };
  const before = snapshotOf(current.lot);
  if (!matchesSnapshot(before, input.body.expected)) return { status: "refused", code: "snapshot_changed" };
  const code = lifecycleRefusal(current.lot.lifecycle);
  if (code !== null) return { status: "refused", code };
  const updated = await creditLotRepo.markInvalidated(input.lotId, tx);
  if (updated === null) throw new Error("Locked invalidation lot transition did not apply");
  await creditLotRepo.appendLedgerEntry({ payerUserId: current.lot.userId, actorUserId: null, studioId: null, projectId: null,
    lotId: input.lotId, entryType: "invalidation", amount: serializeCreditMicro(-parseCreditDecimal(before.remainingCredits)),
    description: input.body.reason, referenceId: input.key }, tx);
  await commerceOutboxRepo.appendLotLifecycle(updated, tx);
  return { status: "applied", before, after: snapshotOf(updated), invalidatedCredits: before.remainingCredits };
}
