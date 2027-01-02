// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { changeMembershipTier, db, enterpriseMembershipOperationReadSchema, enterpriseMembershipResultSchema, getMembershipReadingForUser, getEnterpriseMembershipProfile, getEnterpriseMembershipList, lockRawMembershipSnapshot, writeEnterpriseMembershipRecord } from "@breatic/core";
import type { EnterpriseMembershipProfile, EnterpriseMembershipList, EnterpriseMembershipOperationRead, EnterpriseMembershipResult, EnterpriseMembershipWrite } from "@breatic/core";
import { openNextRenewalStopRound, openRenewalStop, readRenewalStop } from "@breatic/domain";
import { wakeCommerceRelay } from "@server/modules/commerce/commerce-relay.js";
import * as operationRepo from "@server/modules/enterprise-membership/enterprise-membership.repo.js";
import * as retryRepo from "@server/modules/enterprise-membership/renewal-stop-retry.repo.js";
import { getEnterpriseAccountPageLimits } from "@server/config/limits.js";

/** The signed identity and validated facts of one save. */
export interface MembershipSaveRequest {
  userId: string;
  key: string;
  hash: string;
  adminId: string;
  body: EnterpriseMembershipWrite;
}

/** A finite internal response whose successful body is contract checked. */
export type MembershipAnswer<T> =
  | { status: 200; body: T }
  | { status: 404; body: { code: "not_found" } }
  | { status: 409; body: { code: "idempotency_conflict" } };

/**
 * Read current membership facts and effective entitlement from one snapshot.
 * @param userId - The target account.
 * @returns The current profile or a missing-account response.
 * @throws {Error} When the database or membership configuration is unavailable.
 */
export async function profile(userId: string): Promise<MembershipAnswer<EnterpriseMembershipProfile>> {
  const body = await getEnterpriseMembershipProfile(userId);
  return body === null ? { status: 404, body: { code: "not_found" } } : { status: 200, body };
}

/**
 * Read a page of accounts interpreted as enterprise by the canonical membership repository.
 * @param query - Validated matching-account paging.
 * @param query.page - The one-based page of matching accounts.
 * @param query.pageSize - Matching accounts to return.
 * @returns Complete membership profiles and the next-page indicator.
 * @throws {Error} When membership data, paging configuration or the database is invalid.
 */
export async function list(query: { page: number; pageSize: number }): Promise<MembershipAnswer<EnterpriseMembershipList>> {
  const limits = getEnterpriseAccountPageLimits();
  return { status: 200, body: await getEnterpriseMembershipList(query.page, query.pageSize, limits.scanBatch) };
}

/**
 * Read the original committed result without recalculating current entitlement.
 * @param key - The request key retained by the back office.
 * @returns The original result, with the conversion's renewal stop beside it when the save opened one, or the currently missing record.
 * @throws {Error} When the database fails or the stored result is invalid.
 */
export async function operation(key: string): Promise<MembershipAnswer<EnterpriseMembershipOperationRead>> {
  const found = await operationRepo.findOperation(key);
  if (found === null) return { status: 404, body: { code: "not_found" } };
  const renewalStop = await readRenewalStop(key);
  return { status: 200, body: enterpriseMembershipOperationReadSchema.parse(renewalStop === null ? found.result : { ...found.result, renewalStop }) };
}

/**
 * Save all membership facts and the original response as one atomic decision.
 * @param request - The authenticated request identity and validated facts.
 * @returns Its immutable result, or a refusal of a differently used key.
 * @throws {Error} When any database write fails; the enclosing transaction rolls back.
 */
export async function save(request: MembershipSaveRequest): Promise<MembershipAnswer<EnterpriseMembershipResult>> {
  let opened = false;
  const answer = await db.transaction(async (tx): Promise<MembershipAnswer<EnterpriseMembershipResult>> => {
    await operationRepo.lockOperationKey(request.key, tx);
    const previous = await operationRepo.findOperation(request.key, tx);
    if (previous !== null) {
      return previous.requestHash === request.hash
        ? { status: 200, body: previous.result }
        : { status: 409, body: { code: "idempotency_conflict" } };
    }

    const before = await lockRawMembershipSnapshot(request.userId, tx);
    const metadata = { key: request.key, accountId: request.userId, adminId: request.adminId, requestHash: request.hash, recordedAt: new Date().toISOString() };
    let result: EnterpriseMembershipResult;
    if (before === null) {
      result = { status: "refused", operation: metadata, code: "account_not_found", before: null, after: null };
    } else if (before.storedTier !== request.body.expectedStoredTier || (before.enterprise?.revision ?? null) !== request.body.expectedRevision) {
      result = { status: "refused", operation: metadata, code: "revision_conflict", before, after: before };
    } else {
      const effectiveBefore = (await getMembershipReadingForUser(request.userId, tx)).effectiveTier;
      const fallbackTier = before.storedTier === "enterprise"
        ? before.enterprise?.fallbackTier ?? "base"
        : before.storedTier === "self_hosted" ? "self_hosted" : "base";
      const enterprise = await writeEnterpriseMembershipRecord(request.userId, request.body, fallbackTier, (before.enterprise?.revision ?? 0) + 1, tx);
      await changeMembershipTier(request.userId, "enterprise", "manual", request.key, tx);
      result = { status: "applied", operation: metadata, before, after: { userId: request.userId, storedTier: "enterprise", enterprise } };
      opened = await openRenewalStop({ conversionKey: request.key, userId: request.userId, effectiveTierBefore: effectiveBefore, expiresAt: request.body.expiresAt }, tx);
    }
    result = enterpriseMembershipResultSchema.parse(result);
    await operationRepo.insertOperation({ ...request, result }, tx);
    return { status: 200, body: result };
  });
  if (opened) wakeCommerceRelay();
  return answer;
}

/** The signed identity of one back-office retry of a renewal stop. */
export interface RenewalStopRetryRequest {
  key: string;
  hash: string;
  conversionKey: string;
  adminId: string;
}

/** The answer to a retry: the stop's next round (200), or why it may not be retried (409), as stored. */
export interface RetryAnswer {
  status: 200 | 409;
  body: Record<string, unknown>;
}

/**
 * Open the next round of a renewal stop that needs reconciliation (inner#2537
 * checklist 12). Every answer, a refusal included, is stored under the
 * retry's key in the same transaction and replayed for the same request; the
 * key sent with another request is a conflict.
 * @param request - The signed retry.
 * @returns The stop's new round, or a 409.
 * @throws {Error} When any database write fails; the transaction rolls back.
 */
export async function retryRenewalStop(request: RenewalStopRetryRequest): Promise<RetryAnswer> {
  let opened = false;
  const answer = await db.transaction(async (tx): Promise<RetryAnswer> => {
    await retryRepo.lockRetryKey(request.key, tx);
    const previous = await retryRepo.findRetry(request.key, tx);
    if (previous !== null) {
      return previous.requestHash === request.hash
        ? { status: previous.status, body: previous.body }
        : { status: 409, body: { code: "idempotency_conflict" } };
    }
    const next = await openNextRenewalStopRound(request.conversionKey, tx);
    opened = next !== null;
    const decided: RetryAnswer = next === null ? { status: 409, body: { code: "renewal_stop_not_retryable" } } : { status: 200, body: next };
    await retryRepo.insertRetry({ ...request, status: decided.status, body: decided.body }, tx);
    return decided;
  });
  if (opened) wakeCommerceRelay();
  return answer;
}
