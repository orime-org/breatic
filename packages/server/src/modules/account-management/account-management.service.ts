// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import {
  db, lockActorAccess, readManagedAccount, readManagedAccountList, readAccountManagementClock, lockAccountOperationKey, lockManagedAccount,
  findAccountOperation, insertAccountOperation, writeAccountRestriction, readAccountHistory,
  writeOrdinaryMembershipGrant, revokeOrdinaryMembershipGrant,
  accountManagementProfileSchema, accountManagementResultSchema, INITIAL_ACCOUNT_EFFECT_PROGRESS, observeAccountEffects, logger,
} from "@breatic/core";
import type { AccountManagementWrite, AccountManagementResult, AccountManagementProfile, AccountManagementHistory, AccountManagementList, AccountManagementListQuery } from "@breatic/core";
import { decideAccountManagement } from "@server/modules/account-management/account-management-decision.js";
import { getAccountManagementPageLimits } from "@server/config/limits.js";
import { runAccountFreezeEffects } from "@server/modules/account-management/account-management-effects.js";

/** The validated signed identity retained for one immutable command. */
export interface AccountSaveRequest {
  userId: string;
  key: string;
  hash: string;
  adminId: string;
  body: AccountManagementWrite;
}

/** A finite internal answer; infrastructure failures are handled by the listener. */
export type AccountAnswer<T> =
  | { status: 200; body: T }
  | { status: 404; body: { code: "not_found" } }
  | { status: 409; body: { code: "idempotency_conflict" } };

/**
 * Read the target and its first history page at one repeatable-read snapshot.
 * @param userId - The logical account identity, including a deleted target.
 * @returns Its current facts or absence.
 * @throws {Error} When SQL, configuration or stored contract data is invalid.
 */
export async function profile(userId: string): Promise<AccountAnswer<AccountManagementProfile>> {
  return db.transaction(async (tx): Promise<AccountAnswer<AccountManagementProfile>> => {
    const facts = await readManagedAccount(userId, tx);
    if (facts === null) return { status: 404, body: { code: "not_found" } };
    const history = await readAccountHistory(userId, 1, getAccountManagementPageLimits().pageSize, tx);
    return { status: 200, body: accountManagementProfileSchema.parse({ ...facts, history }) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/**
 * Read an authoritative account page with complete effective membership ordering.
 * @param query - Validated matching and paging.
 * @returns The complete selected page.
 * @throws {Error} When SQL, limits or stored entitlement data is invalid.
 */
export async function list(query: AccountManagementListQuery): Promise<AccountAnswer<AccountManagementList>> {
  return { status: 200, body: await readManagedAccountList(query, getAccountManagementPageLimits().scanBatch) };
}

/**
 * Read an original decision and current effect progress without executing work.
 * @param key - The original immutable operation key.
 * @returns Its result, or its currently unobserved absence.
 * @throws {Error} When SQL or persisted contract data is invalid.
 */
export async function operation(key: string): Promise<AccountAnswer<AccountManagementResult>> {
  const found = await findAccountOperation(key);
  return found === null ? { status: 404, body: { code: "not_found" } } : { status: 200, body: found.result };
}

/**
 * Read another history page without reapplying any command or effect.
 * @param userId - The logical target.
 * @param page - The validated one-based page.
 * @param pageSize - The validated configured page size.
 * @returns Stable historical decisions and their latest progress.
 * @throws {Error} When SQL or stored contract data is invalid.
 */
export async function history(userId: string, page: number, pageSize: number): Promise<AccountAnswer<AccountManagementHistory>> {
  return db.transaction(async (tx) => ({ status: 200 as const, body: await readAccountHistory(userId, page, pageSize, tx) }), { isolationLevel: "repeatable read", accessMode: "read only" });
}

/**
 * Store a command's facts and immutable result under key, actor and row locks.
 * @param request - The original signed identity and normalized body.
 * @returns The original committed decision, including still-pending effects.
 * @throws {Error} When SQL or any atomic fact write fails.
 */
export async function save(request: AccountSaveRequest): Promise<AccountAnswer<AccountManagementResult>> {
  const answer = await db.transaction(async (tx): Promise<AccountAnswer<AccountManagementResult>> => {
    await lockAccountOperationKey(request.key, tx);
    const previous = await findAccountOperation(request.key, tx);
    if (previous !== null) {
      const matches = previous.userId === request.userId && previous.adminId === request.adminId
        && previous.hash === request.hash && JSON.stringify(previous.body) === JSON.stringify(request.body);
      return matches ? { status: 200, body: previous.result } : { status: 409, body: { code: "idempotency_conflict" } };
    }
    await lockActorAccess(request.userId, tx);
    await lockManagedAccount(request.userId, tx);
    const facts = await readManagedAccount(request.userId, tx);
    const recordedAt = facts?.reading.asOf ?? await readAccountManagementClock(tx);
    const metadata = { key: request.key, accountId: request.userId, adminId: request.adminId, requestHash: request.hash, recordedAt };
    const decision = decideAccountManagement(request.body, facts === null ? null : { snapshot: facts.snapshot, deletedAt: facts.account.deletedAt, reading: facts.reading }, metadata);
    if (decision.status === "applied") {
      if (request.body.command === "freeze" || request.body.command === "restore") {
        await writeAccountRestriction(request.userId, decision.after.restriction, tx);
      } else if (request.body.command === "set_ordinary_grant") {
        decision.after.ordinaryGrant = await writeOrdinaryMembershipGrant(request.userId, request.body, decision.after.ordinaryGrant!.revision, request.key, new Date(recordedAt), tx);
      } else {
        decision.after.ordinaryGrant = await revokeOrdinaryMembershipGrant(request.userId, decision.after.ordinaryGrant!.revision, request.key, new Date(recordedAt), tx);
      }
    }
    const result = accountManagementResultSchema.parse({
      decision,
      effects: decision.status === "refused"
        ? { status: "not_required", cutoffVersion: null }
        : request.body.command === "freeze"
          ? { status: "pending", cutoffVersion: decision.after.restriction.accessVersion, progress: { ...INITIAL_ACCOUNT_EFFECT_PROGRESS } }
          : { status: "completed", cutoffVersion: null },
    });
    await insertAccountOperation({ ...request, result }, tx);
    return { status: 200, body: result };
  });
  if (answer.status === 200 && answer.body.decision.status === "applied" && answer.body.decision.command === "freeze"
    && answer.body.effects.status === "pending" && answer.body.effects.cutoffVersion !== null) {
    const original = answer.body.decision.operation;
    try {
      const observation = await runAccountFreezeEffects({ key: original.key, userId: original.accountId, cutoffVersion: answer.body.effects.cutoffVersion });
      return { status: 200, body: await observeAccountEffects(original.key, observation.progress) };
    } catch (error) {
      logger.error({ err: error, key: original.key, userId: original.accountId }, "account_management_effect_observation_failed");
    }
  }
  return answer;
}
