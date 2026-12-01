// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type DbTx } from "@core/db/client.js";
import { users } from "@core/db/schema.js";

/** The current account restriction and identity version, without private reasons. */
export type AccountAccess =
  | { status: "active" | "frozen"; accessVersion: number }
  | { status: "gone"; accessVersion: null };

/**
 * Read the account facts used by admission and session validation.
 * @param userId - The account to read.
 * @param tx - The admission transaction, when present.
 * @returns Its current restriction and version.
 * @throws {Error} When the account facts cannot be read.
 */
export async function readAccountAccess(userId: string, tx?: DbTx): Promise<AccountAccess> {
  const [row] = await (tx ?? db).select({ frozenAt: users.frozenAt, accessVersion: users.accessVersion })
    .from(users).where(and(eq(users.id, userId), isNull(users.deletedAt))).limit(1);
  return row === undefined ? { status: "gone", accessVersion: null } : { status: row.frozenAt === null ? "active" : "frozen", accessVersion: row.accessVersion };
}

/**
 * Keep the actor's existing running-task lock until transaction completion.
 * @param userId - The actor whose work is admitted.
 * @param tx - The transaction owning the lock.
 * @throws {Error} When the actor lock cannot be taken.
 */
export async function lockActorAccess(userId: string, tx: DbTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`running-tasks:${userId}`}))`);
}

/**
 * Attempt to take the same actor lock without waiting.
 * @param userId - The actor whose work is admitted.
 * @param tx - The transaction owning the lock.
 * @returns Whether this transaction holds the actor lock.
 * @throws {Error} When PostgreSQL cannot attempt the actor lock.
 */
export async function tryLockActorAccess(userId: string, tx: DbTx): Promise<boolean> {
  const rows = await tx.execute<{ got: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext(${`running-tasks:${userId}`})) as got`);
  return rows[0]?.got === true;
}
