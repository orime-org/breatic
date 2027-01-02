// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `enterprise_renewal_stop_retry_operations` table's one home (inner#2537):
 * the answer to each back-office retry of a renewal stop, kept under the
 * retry's own key and replayed when the key is sent again.
 */

import { eq, sql } from "drizzle-orm";
import { enterpriseRenewalStopRetryOperations } from "@breatic/core";
import type { DbTx } from "@breatic/core";

/** One stored retry answer. */
export interface StoredRetry {
  requestHash: string;
  status: 200 | 409;
  body: Record<string, unknown>;
}

/**
 * Serialize every request under one retry key before reading its answer.
 * @param key - The retry's key.
 * @param tx - The transaction that owns the decision.
 */
export async function lockRetryKey(key: string, tx: DbTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`renewal-stop-retry:${key}`}))`);
}

/**
 * Read the answer stored under a retry key.
 * @param key - The retry's key.
 * @param tx - The transaction holding the key.
 * @returns The stored answer, or null for an unused key.
 */
export async function findRetry(key: string, tx: DbTx): Promise<StoredRetry | null> {
  const rows = await tx.select({ requestHash: enterpriseRenewalStopRetryOperations.requestHash, result: enterpriseRenewalStopRetryOperations.result })
    .from(enterpriseRenewalStopRetryOperations).where(eq(enterpriseRenewalStopRetryOperations.key, key)).limit(1);
  const row = rows[0];
  if (!row) return null;
  const result = row.result as { status: 200 | 409; body: Record<string, unknown> };
  return { requestHash: row.requestHash, status: result.status, body: result.body };
}

/**
 * Store a retry's answer in the retry's transaction.
 * @param input - The retry and its answer.
 * @param input.key - The retry's key.
 * @param input.hash - The request's fingerprint.
 * @param input.conversionKey - The conversion it retried.
 * @param input.adminId - The operator the signature names.
 * @param input.status - The answer's status.
 * @param input.body - The answer's body.
 * @param tx - The retry's transaction.
 */
export async function insertRetry(
  input: { key: string; hash: string; conversionKey: string; adminId: string; status: 200 | 409; body: Record<string, unknown> },
  tx: DbTx,
): Promise<void> {
  await tx.insert(enterpriseRenewalStopRetryOperations).values({
    key: input.key,
    requestHash: input.hash,
    conversionKey: input.conversionKey,
    requestedBy: input.adminId,
    result: { status: input.status, body: input.body },
  });
}
