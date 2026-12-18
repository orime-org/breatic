// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Account model upstreams repository — data access for `account_model_upstreams` (inner#1953): the
 * upstream an account chose for a catalog model that is not a language model. One live choice per account and model;
 * a model without one runs on the deployment's keys.
 */

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { currentModelName, retiredNamesOf, type AccountModelUpstream } from "@breatic/shared";
import { db, type DbTx } from "@core/db/client.js";
import { lockAccountRow } from "@core/auth/membership.repo.js";
import { accountModelUpstreams, accountProviderKeys } from "@core/db/schema.js";

const entityColumns = {
  id: accountModelUpstreams.id,
  userId: accountModelUpstreams.userId,
  model: accountModelUpstreams.model,
  upstream: accountModelUpstreams.upstream,
  createdAt: accountModelUpstreams.createdAt,
  updatedAt: accountModelUpstreams.updatedAt,
};

/**
 * Set or clear the upstream an account chose for a model: the live choice is soft-deleted and, unless clearing, a
 * new one inserted, in one transaction. A choice naming an upstream the account holds no live key for is refused
 * under the account's lock, which a key's delete takes too, so a delete cannot slip between the check and the insert
 * and leave a choice that comes back with the next key. Whether the upstream can run the model is the caller's check.
 * A choice saved under a model the catalog retired into this one is the same choice (inner#2438): it is read as this
 * model's and goes with it.
 * @param userId - The account.
 * @param model - The catalog model.
 * @param upstream - The chosen upstream, or null to go back to the deployment's keys.
 * @returns False when the account holds no live key for the upstream, and nothing was written; true otherwise.
 * @throws {Error} When no live account has the id.
 */
export async function setModelUpstream(userId: string, model: string, upstream: string | null): Promise<boolean> {
  return db.transaction(async (tx) => {
    // The account's row lock serialises its key and choice writes, and refuses an account already deleted.
    await lockAccountRow(userId, tx);
    if (upstream !== null) {
      const [held] = await tx
        .select({ id: accountProviderKeys.id })
        .from(accountProviderKeys)
        .where(and(eq(accountProviderKeys.userId, userId), eq(accountProviderKeys.upstream, upstream), isNull(accountProviderKeys.deletedAt)))
        .limit(1);
      if (held === undefined) return false;
    }
    // The same choice sent again changes nothing, so it writes nothing.
    if ((await modelUpstreamFor(userId, model)) === upstream) return true;
    await tx
      .update(accountModelUpstreams)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(accountModelUpstreams.userId, userId), inArray(accountModelUpstreams.model, namesOf(model)), isNull(accountModelUpstreams.deletedAt)));
    if (upstream !== null) await tx.insert(accountModelUpstreams).values({ userId, model, upstream });
    return true;
  });
}

/**
 * A model's current name and the names retired into it, under any of which its choice may be stored.
 * @param model - The catalog model.
 * @returns The names.
 */
function namesOf(model: string): string[] {
  return [model, ...retiredNamesOf(model)];
}

/**
 * The upstream an account chose for a model: the live choice under its current name, else the latest one saved under
 * a name retired into it (inner#2438).
 * @param userId - The account.
 * @param model - The catalog model.
 * @returns The upstream, or null when the model runs on the deployment's keys.
 */
export async function modelUpstreamFor(userId: string, model: string): Promise<string | null> {
  const rows = await db
    .select({ upstream: accountModelUpstreams.upstream })
    .from(accountModelUpstreams)
    .where(and(eq(accountModelUpstreams.userId, userId), inArray(accountModelUpstreams.model, namesOf(model)), isNull(accountModelUpstreams.deletedAt)))
    .orderBy(desc(sql`${accountModelUpstreams.model} = ${model}`), desc(accountModelUpstreams.updatedAt))
    .limit(1);
  return rows[0]?.upstream ?? null;
}

/**
 * Every live choice of an account, one per model under its current name: a choice saved under a retired name counts for
 * its replacement, the one under the current name first, else the latest (inner#2438).
 * @param userId - The account.
 * @returns The choices, by model.
 */
export async function liveModelUpstreamsFor(userId: string): Promise<AccountModelUpstream[]> {
  const rows = await db
    .select(entityColumns)
    .from(accountModelUpstreams)
    .where(and(eq(accountModelUpstreams.userId, userId), isNull(accountModelUpstreams.deletedAt)))
    .orderBy(desc(accountModelUpstreams.updatedAt));
  const byModel = new Map<string, AccountModelUpstream>();
  for (const row of rows) {
    const model = currentModelName(row.model);
    const held = byModel.get(model);
    // Rows come newest first, so the first one kept for a model is its latest; one under the current name replaces it.
    if (held === undefined || (row.model === model && held.model !== model)) byModel.set(model, row);
  }
  return [...byModel.entries()].map(([model, row]) => ({ ...row, model })).sort((a, b) => a.model.localeCompare(b.model));
}

/**
 * Drop an account's choices that name an upstream, inside the transaction that deletes that upstream's key.
 * @param userId - The account.
 * @param upstream - The upstream whose key is going.
 * @param tx - The key deletion's transaction.
 * @returns Nothing.
 */
export async function dropChoicesForUpstream(userId: string, upstream: string, tx: DbTx): Promise<void> {
  await tx
    .update(accountModelUpstreams)
    .set({ deletedAt: sql`now()` })
    .where(and(eq(accountModelUpstreams.userId, userId), eq(accountModelUpstreams.upstream, upstream), isNull(accountModelUpstreams.deletedAt)));
}

/**
 * Erase deleted accounts' model choices inside the account erase's own transaction: every live choice soft-deleted.
 * @param userIds - The accounts.
 * @param tx - The erase's transaction.
 * @returns Nothing.
 */
export async function eraseForAccounts(userIds: readonly string[], tx: DbTx): Promise<void> {
  await tx
    .update(accountModelUpstreams)
    .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(inArray(accountModelUpstreams.userId, [...userIds]), isNull(accountModelUpstreams.deletedAt)));
}
