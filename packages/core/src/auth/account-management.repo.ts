// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { MEMBERSHIP_TIERS } from "@breatic/shared";
import { db, type DbTx } from "@core/db/client.js";
import { accountManagementOperations, enterpriseMemberships, ordinaryMembershipGrants, projectLastOpened, studios, users } from "@core/db/schema.js";
import { membershipFactsSelection, liveEnterpriseRecord, liveOrdinaryGrantRecord, readingOf } from "@core/auth/membership.repo.js";
import { subscriptionSituation } from "@core/auth/subscription-state.js";
import { subscriptionClock } from "@core/config/membership.js";
import { accountManagementWriteSchema, accountManagementSnapshotSchema, accountManagementDecisionSchema, accountManagementResultSchema, accountManagementHistorySchema, accountManagementListSchema, INITIAL_ACCOUNT_EFFECT_PROGRESS } from "@core/auth/account-management-contract.js";
import type { AccountManagementSnapshot, AccountManagementResult, AccountManagementWrite, AccountManagementHistory, AccountManagementProfile, AccountManagementListQuery, AccountManagementList, ManagedAccountRow, AccountEffectsProgress } from "@core/auth/account-management-contract.js";

/** One loaded account and all its entitlement facts at the same instant. */
export interface ManagedAccountFacts {
  snapshot: AccountManagementSnapshot;
  account: AccountManagementProfile["account"];
  enterprise: AccountManagementProfile["enterprise"];
  reading: AccountManagementProfile["reading"];
  subscription: AccountManagementProfile["subscription"];
}

/** The immutable original request beside its current effect progress. */
export interface ManagedAccountOperation {
  userId: string;
  adminId: string;
  hash: string;
  body: AccountManagementWrite;
  result: AccountManagementResult;
}

/**
 * Validate the stored identity and project only applicable cleanup observations.
 * @param row - One stored operation and its current monotone progress.
 * @returns Its immutable decision and current effect observation.
 * @throws {Error} When the stored contract or row identity is invalid.
 */
function resultOf(row: typeof accountManagementOperations.$inferSelect): AccountManagementResult {
  const decision = accountManagementDecisionSchema.parse(row.decision);
  const result = accountManagementResultSchema.parse({ decision, effects: {
    status: row.effects, cutoffVersion: row.cutoffVersion,
    ...(decision.status === "applied" && decision.command === "freeze" ? { progress: row.effectProgress } : {}),
  } });
  const operation = result.decision.operation;
  if (operation.key !== row.key || operation.accountId !== row.targetUserId || operation.adminId !== row.requestedBy || operation.requestHash !== row.requestHash) throw new Error("Invalid stored account operation identity");
  return result;
}

/**
 * Read an operation clock even when its logical target does not exist.
 * @param tx - The operation transaction.
 * @returns The database statement's UTC instant.
 * @throws {Error} When the database clock cannot be read.
 */
export async function readAccountManagementClock(tx: DbTx): Promise<string> {
  const [row] = await tx.execute<{ at: string }>(sql`select statement_timestamp()::text as at`);
  return new Date(row!.at).toISOString();
}

/**
 * Load retained account facts including a deleted target for read-only history.
 * @param userId - The logical account target.
 * @param tx - The caller's snapshot or decision transaction.
 * @returns Its facts, or null when the account never existed.
 * @throws {Error} When SQL, configured limits or stored facts are invalid.
 */
export async function readManagedAccount(userId: string, tx: DbTx): Promise<ManagedAccountFacts | null> {
  const [row] = await tx.select({
    ...membershipFactsSelection, email: users.email,
    deletedAt: sql<string | null>`to_char(${users.deletedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    frozenAt: sql<string | null>`to_char(${users.frozenAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    freezeReason: users.freezeReason, accessVersion: users.accessVersion, revision: users.accountRevision,
    asOf: sql<string>`statement_timestamp()::text`,
  }).from(users)
    .leftJoin(enterpriseMemberships, liveEnterpriseRecord)
    .leftJoin(ordinaryMembershipGrants, liveOrdinaryGrantRecord)
    .where(eq(users.id, userId)).limit(1);
  if (row === undefined) return null;
  const now = new Date(row.asOf);
  const resolved = readingOf(row, { accountId: row.userId }, now);
  const subscription = subscriptionSituation(row.facts, subscriptionClock(now));
  return {
    account: { id: row.userId, email: row.email, deletedAt: row.deletedAt },
    snapshot: accountManagementSnapshotSchema.parse({
      userId: row.userId, storedTier: resolved.storedTier,
      restriction: { frozenAt: row.frozenAt, reason: row.freezeReason, accessVersion: row.accessVersion, revision: row.revision },
      ordinaryGrant: row.ordinaryGrant,
    }),
    reading: resolved.reading, enterprise: resolved.enterprise,
    subscription: { situation: subscription.situation, tier: subscription.record?.tier ?? null, expiresAt: subscription.record?.currentPeriodEnd?.toISOString() ?? null },
  };
}

/**
 * Serialize one request key before acquiring its account actor lock.
 * @param key - The immutable request key.
 * @param tx - The operation transaction.
 * @throws {Error} When the lock cannot be acquired.
 */
export async function lockAccountOperationKey(key: string, tx: DbTx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'account-management:' + key}))`);
}

/**
 * Lock the account row after the shared actor lock, including deleted targets.
 * @param userId - The logical target.
 * @param tx - The operation transaction.
 * @throws {Error} When the row lock cannot be acquired.
 */
export async function lockManagedAccount(userId: string, tx: DbTx): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
}

/**
 * Read one original identity and decision without executing effects.
 * @param key - The original operation key.
 * @param tx - An optional snapshot transaction.
 * @returns Its committed result, or null while no row is committed.
 * @throws {Error} When SQL or stored contract data is invalid.
 */
export async function findAccountOperation(key: string, tx?: DbTx): Promise<ManagedAccountOperation | null> {
  const [row] = await (tx ?? db).select().from(accountManagementOperations)
    .where(and(eq(accountManagementOperations.key, key), isNull(accountManagementOperations.deletedAt))).limit(1);
  if (row === undefined) return null;
  const result = resultOf(row);
  return {
    userId: row.targetUserId, adminId: row.requestedBy, hash: row.requestHash,
    body: accountManagementWriteSchema.parse(row.requestBody), result,
  };
}

/**
 * Store the original decision atomically with its account mutation.
 * @param input - The original signed request and validated result.
 * @param tx - The decision transaction.
 * @throws {Error} When storing the operation fails.
 */
export async function insertAccountOperation(input: ManagedAccountOperation, tx: DbTx): Promise<void> {
  await tx.insert(accountManagementOperations).values({
    key: input.result.decision.operation.key, targetUserId: input.userId, requestedBy: input.adminId,
    requestHash: input.hash, requestBody: input.body, decision: input.result.decision,
    cutoffVersion: input.result.effects.cutoffVersion, effects: input.result.effects.status,
    effectProgress: input.result.effects.progress ?? { ...INITIAL_ACCOUNT_EFFECT_PROGRESS },
    createdAt: new Date(input.result.decision.operation.recordedAt), updatedAt: new Date(input.result.decision.operation.recordedAt),
  });
}

/**
 * Apply only the restriction facts decided under the account row lock.
 * @param userId - The locked account.
 * @param restriction - Its accepted next state.
 * @param tx - The operation transaction.
 * @throws {Error} When the locked row disappeared or the write fails.
 */
export async function writeAccountRestriction(userId: string, restriction: AccountManagementSnapshot["restriction"], tx: DbTx): Promise<void> {
  const changed = await tx.update(users).set({
    frozenAt: restriction.frozenAt === null ? null : new Date(restriction.frozenAt), freezeReason: restriction.reason,
    accessVersion: restriction.accessVersion, accountRevision: restriction.revision,
  }).where(eq(users.id, userId)).returning({ id: users.id });
  if (changed.length !== 1) throw new Error("Locked account disappeared");
}

/**
 * Observe confirmed cleanup stages without changing the original decision.
 * @param key - The original freeze key.
 * @param progress - Stages confirmed by the current owner attempt.
 * @returns The original decision and latest monotone progress.
 * @throws {Error} When the original operation cannot be read.
 */
export async function observeAccountEffects(key: string, progress: AccountEffectsProgress): Promise<AccountManagementResult> {
  const table = accountManagementOperations;
  const merged = sql<AccountEffectsProgress>`jsonb_build_object(
    'sessions', coalesce((${table.effectProgress}->>'sessions')::boolean,false) or ${progress.sessions},
    'tasks', coalesce((${table.effectProgress}->>'tasks')::boolean,false) or ${progress.tasks},
    'agent', coalesce((${table.effectProgress}->>'agent')::boolean,false) or ${progress.agent},
    'connections', coalesce((${table.effectProgress}->>'connections')::boolean,false) or ${progress.connections}
  )`;
  await db.update(table).set({
    effectProgress: merged,
    effects: sql`case when (${merged}->>'sessions')::boolean and (${merged}->>'tasks')::boolean
      and (${merged}->>'agent')::boolean and (${merged}->>'connections')::boolean then 'completed' else 'pending' end`,
  }).where(and(eq(table.key, key), eq(table.effects, "pending"), sql`${table.cutoffVersion} is not null`, isNull(table.deletedAt)));
  const found = await findAccountOperation(key);
  if (found === null) throw new Error("Account operation disappeared");
  return found.result;
}

/**
 * Read a stable page of the target's immutable decisions and current progress.
 * @param userId - The logical target, including deleted accounts.
 * @param page - One-based page number.
 * @param pageSize - Validated page size.
 * @param tx - The caller's snapshot transaction.
 * @returns One page plus its probe-derived next-page indicator.
 * @throws {Error} When SQL or persisted results are invalid.
 */
export async function readAccountHistory(userId: string, page: number, pageSize: number, tx: DbTx): Promise<AccountManagementHistory> {
  const rows = await tx.select().from(accountManagementOperations)
    .where(and(eq(accountManagementOperations.targetUserId, userId), isNull(accountManagementOperations.deletedAt)))
    .orderBy(desc(accountManagementOperations.createdAt), desc(accountManagementOperations.key))
    .offset((page - 1) * pageSize).limit(pageSize + 1);
  return accountManagementHistorySchema.parse({
    page, pageSize, hasMore: rows.length > pageSize,
    operations: rows.slice(0, pageSize).map(resultOf),
  });
}

/**
 * Compare effective tiers with the original registration and identity tie breakers.
 * @param a - One resolved account.
 * @param b - Another resolved account.
 * @param direction - The requested tier direction.
 * @returns The complete stable ordering.
 */
function compareManagedAccounts(a: ManagedAccountRow, b: ManagedAccountRow, direction: "asc" | "desc"): number {
  const rank = MEMBERSHIP_TIERS.indexOf(a.membershipTier) - MEMBERSHIP_TIERS.indexOf(b.membershipTier);
  if (rank !== 0) return direction === "asc" ? rank : -rank;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

/**
 * Read one page using the same membership facts and resolver as every quota.
 * @param query - Validated matching and ordering.
 * @param scanBatch - Candidates read per keyset batch for effective-tier ordering.
 * @returns A page at one repeatable-read snapshot and one instant.
 * @throws {Error} When paging, SQL, stored facts or configuration is invalid.
 */
export async function readManagedAccountList(query: AccountManagementListQuery, scanBatch: number): Promise<AccountManagementList> {
  if (!Number.isSafeInteger(query.page * query.pageSize + 1) || query.page <= 0 || query.pageSize <= 0 || !Number.isSafeInteger(scanBatch) || scanBatch <= 0) throw new RangeError("Invalid managed account page");
  return db.transaction(async (tx) => {
    const asOf = await readAccountManagementClock(tx);
    const now = new Date(asOf);
    const offset = (query.page - 1) * query.pageSize;
    const lastOpened = sql<string | null>`to_char((select max(${projectLastOpened.lastOpenedAt}) from ${projectLastOpened} where ${projectLastOpened.userId} = ${users.id}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    const select = {
      ...membershipFactsSelection, email: users.email,
      createdAt: sql<string>`to_char(${users.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      frozenAt: sql<string | null>`to_char(${users.frozenAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      lastOpenedAt: lastOpened, name: studios.name, slug: studios.slug, avatarUrl: studios.avatarUrl,
    };
    const base = and(isNull(users.deletedAt), query.email === undefined ? undefined : eq(users.email, query.email));
    /**
     * Keep all dates at database precision until ordering and paging finish.
     * @param row - The complete candidate identity and entitlement facts.
     * @returns Its identity and canonical effective membership.
     * @throws {Error} When stored entitlement facts are invalid.
     */
    function resolveRow(row: {
      userId: string; email: string; createdAt: string; frozenAt: string | null; lastOpenedAt: string | null;
      name: string | null; slug: string | null; avatarUrl: string | null;
    } & Parameters<typeof readingOf>[0]): ManagedAccountRow {
      const { reading } = readingOf(row, { accountId: row.userId }, now);
      return { id: row.userId, email: row.email, membershipTier: reading.effectiveTier, createdAt: row.createdAt, frozenAt: row.frozenAt,
        lastOpenedAt: row.lastOpenedAt, name: row.name, slug: row.slug, avatarUrl: row.avatarUrl };
    }
    const kept: ManagedAccountRow[] = [];
    if (query.sort === "membership_tier") {
      let after: string | null = null;
      const capacity = offset + query.pageSize + 1;
      for (;;) {
        const rows = await tx.select(select).from(users)
          .leftJoin(enterpriseMemberships, liveEnterpriseRecord).leftJoin(ordinaryMembershipGrants, liveOrdinaryGrantRecord)
          .leftJoin(studios, and(eq(studios.createdByUserId, users.id), eq(studios.type, "personal"), isNull(studios.deletedAt)))
          .where(and(base, after === null ? undefined : gt(users.id, after))).orderBy(asc(users.id)).limit(scanBatch);
        for (const row of rows) {
          const account = resolveRow(row);
          let lower = 0;
          let upper = kept.length;
          while (lower < upper) {
            const middle = Math.floor((lower + upper) / 2);
            if (compareManagedAccounts(account, kept[middle]!, query.dir ?? "desc") < 0) upper = middle;
            else lower = middle + 1;
          }
          if (lower < capacity) kept.splice(lower, 0, account);
          if (kept.length > capacity) kept.pop();
        }
        if (rows.length < scanBatch) break;
        after = rows[rows.length - 1]!.userId;
      }
      return accountManagementListSchema.parse({ page: query.page, pageSize: query.pageSize, accounts: kept.slice(offset, offset + query.pageSize), hasMore: kept.length > offset + query.pageSize, asOf });
    }
    const primary = query.sort === "last_opened_at" ? lastOpened : users.createdAt;
    const order = query.dir === "asc" ? sql`${primary} asc nulls last` : sql`${primary} desc nulls last`;
    const rows = await tx.select(select).from(users)
      .leftJoin(enterpriseMemberships, liveEnterpriseRecord).leftJoin(ordinaryMembershipGrants, liveOrdinaryGrantRecord)
      .leftJoin(studios, and(eq(studios.createdByUserId, users.id), eq(studios.type, "personal"), isNull(studios.deletedAt)))
      .where(base).orderBy(order, desc(users.createdAt), desc(users.id)).offset(offset).limit(query.pageSize + 1);
    return accountManagementListSchema.parse({ page: query.page, pageSize: query.pageSize, accounts: rows.slice(0, query.pageSize).map(resolveRow), hasMore: rows.length > query.pageSize, asOf });
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
