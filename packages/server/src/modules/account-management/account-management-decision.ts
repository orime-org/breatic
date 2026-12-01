// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { AccountManagementDecision, AccountManagementSnapshot, AccountManagementWrite, EnterpriseMembershipProfile } from "@breatic/core";

/** Locked facts needed to decide one account command. */
export interface AccountDecisionFacts {
  snapshot: AccountManagementSnapshot;
  deletedAt: string | null;
  reading: Pick<EnterpriseMembershipProfile["reading"], "effectiveTier" | "enterpriseState">;
}

/**
 * Decide the validated command from locked facts at the transaction's clock.
 * @param body - The immutable requested command.
 * @param facts - The target's locked facts or its absence.
 * @param operation - The original signed identity and database clock.
 * @returns The immutable decision to store with its fact mutation.
 */
export function decideAccountManagement(body: AccountManagementWrite, facts: AccountDecisionFacts | null, operation: AccountManagementDecision["operation"]): AccountManagementDecision {
  const before = facts?.snapshot ?? null;
  /**
   * Keep every refusal's original facts unchanged.
   * @param code - The reason the command cannot be applied.
   * @returns The durable refusal.
   */
  function refuse(code: Extract<AccountManagementDecision, { status: "refused" }>["code"]): AccountManagementDecision {
    return { status: "refused", command: body.command, operation, code, before, after: before };
  }
  if (facts === null || before === null) return refuse("account_not_found");
  if (facts.deletedAt !== null) return refuse("account_deleted");
  const { restriction, ordinaryGrant } = before;
  let after: AccountManagementSnapshot;
  if (body.command === "freeze" || body.command === "restore") {
    if (restriction.revision === 2147483647 || (body.command === "freeze" && restriction.accessVersion === 2147483647)) return refuse("version_exhausted");
    if (restriction.revision !== body.expectedRevision) return refuse("revision_conflict");
    if (body.command === "freeze" && restriction.frozenAt !== null) return refuse("already_frozen");
    if (body.command === "restore" && restriction.frozenAt === null) return refuse("already_active");
    after = { ...before, restriction: {
      frozenAt: body.command === "freeze" ? operation.recordedAt : null,
      reason: body.command === "freeze" ? body.reason : null,
      accessVersion: restriction.accessVersion + (body.command === "freeze" ? 1 : 0),
      revision: restriction.revision + 1,
    } };
  } else {
    if (ordinaryGrant?.revision === 2147483647) return refuse("version_exhausted");
    if (body.command === "revoke_ordinary_grant") {
      if (ordinaryGrant === null || ordinaryGrant.revokedAt !== null) return refuse("no_active_grant");
      if (ordinaryGrant.revision !== body.expectedRevision) return refuse("revision_conflict");
      after = { ...before, ordinaryGrant: { ...ordinaryGrant, revision: ordinaryGrant.revision + 1, revokedAt: operation.recordedAt, updatedAt: operation.recordedAt, lastOperationKey: operation.key } };
    } else {
      if ((ordinaryGrant?.revision ?? null) !== body.expectedRevision || before.storedTier !== body.expectedStoredTier) return refuse("revision_conflict");
      if (facts.reading.effectiveTier === "enterprise" || facts.reading.effectiveTier === "self_hosted") return refuse("ordinary_grant_unavailable");
      if (Date.parse(body.expiresAt) <= Date.parse(operation.recordedAt)) return refuse("grant_expired");
      after = { ...before, ordinaryGrant: {
        tier: body.tier, expiresAt: body.expiresAt, entryTimezone: body.entryTimezone,
        revision: (ordinaryGrant?.revision ?? 0) + 1, grantedAt: operation.recordedAt, revokedAt: null,
        createdAt: ordinaryGrant?.createdAt ?? operation.recordedAt, updatedAt: operation.recordedAt, lastOperationKey: operation.key,
      } };
    }
  }
  return { status: "applied", command: body.command, operation, before, after };
}
