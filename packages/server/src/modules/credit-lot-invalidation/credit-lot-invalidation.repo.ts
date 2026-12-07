// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { eq, sql } from "drizzle-orm";
import { db, creditLotInvalidationOperations, creditLotInvalidationResultSchema } from "@breatic/core";
import type { CreditLotInvalidationResult, CreditLotInvalidationWrite, DbTx } from "@breatic/core";

/** A committed original key owner and immutable decision. */
export interface StoredInvalidationOperation { requestHash: string; result: CreditLotInvalidationResult }

/**
 * Serialize the original key before evaluating any mutable lot facts.
 * @param key - The original operator confirmation key.
 * @param tx - The transaction retaining the resulting decision.
 * @throws {Error} When the database cannot acquire the original-key lock.
 */
export async function lockOperationKey(key: string, tx: DbTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`credit-lot-invalidation:${key}`}))`);
}

/**
 * Read the original decision without reevaluating today's lot state.
 * @param key - The original operator confirmation key.
 * @param tx - The enclosing original-key transaction, when present.
 * @returns The immutable decision, or null when none has committed.
 * @throws {Error} When the database fails or a stored decision violates the contract.
 */
export async function findOperation(key: string, tx?: DbTx): Promise<StoredInvalidationOperation | null> {
  const [row] = await (tx ?? db).select({ requestHash: creditLotInvalidationOperations.requestHash, result: creditLotInvalidationOperations.result })
    .from(creditLotInvalidationOperations).where(eq(creditLotInvalidationOperations.key, key)).limit(1);
  return row ? { requestHash: row.requestHash, result: creditLotInvalidationResultSchema.parse(row.result) } : null;
}

/**
 * Retain the original intent and its immutable decision with the balance effects.
 * @param input - The authenticated original identity, canonical intent and result.
 * @param input.key - The stable original confirmation key.
 * @param input.hash - The canonical intent fingerprint including original signer.
 * @param input.lotId - The original logical lot, which may be absent.
 * @param input.adminId - The authenticated original back-office operator.
 * @param input.body - The normalized original confirmation body.
 * @param input.result - The finite immutable decision.
 * @param tx - The transaction holding the original key and balance locks.
 * @throws {Error} When the original decision cannot be persisted.
 */
export async function insertOperation(input: {
  key: string; hash: string; lotId: string; adminId: string; body: CreditLotInvalidationWrite; result: CreditLotInvalidationResult;
}, tx: DbTx): Promise<void> {
  await tx.insert(creditLotInvalidationOperations).values({ key: input.key, requestHash: input.hash, lotId: input.lotId,
    requestedBy: input.adminId, requestBody: input.body, result: input.result });
}
