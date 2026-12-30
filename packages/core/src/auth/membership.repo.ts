// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Membership identity, negotiated records and entitlement reads shared by
 * server and collab. Account and Studio decisions resolve through one SQL
 * statement containing the current tier, negotiated record and subscription
 * facts. The Studio's current admin owns its limits.
 *
 * Counted-set locks remain with their callers: account locks protect the
 * number of administered Studios, while Studio and Project locks protect
 * their own additions. Reads price one complete revision at a single instant.
 * Existing objects retain their state when an entitlement expires.
 *
 * Enterprise plan presentation keeps its negotiated-agreement branch, and an
 * active agreement's storage_bytes caps storage. A legacy enterprise account
 * whose negotiated record is absent keeps uncapped storage and the
 * MISSING_AGREEMENT_RUNNING_TASKS running tasks `runningTasksPerUserOf` gives
 * it; its other quota checks name it explicitly.
 */

import { and, asc, desc, eq, exists, gt, isNull, or, getTableColumns, sql } from "drizzle-orm";
import {
  MEMBERSHIP_TIERS,
  membershipSubscriptionSettledSchema,
  type MembershipTier,
  type MembershipSubscriptionSettledNotice,
} from "@breatic/shared";
import { db, type DbTx } from "@core/db/client.js";
import {
  membershipTierChanges,
  enterpriseMemberships,
  ordinaryMembershipGrants,
  studioMembers,
  studios,
  subscriptions,
  users,
} from "@core/db/schema.js";
import * as projectsRepo from "@core/project/projects.repo.js";
import { getMembershipLimits, subscriptionClock, type MembershipLimits } from "@core/config/membership.js";
import { subscriptionFactsForMembership } from "@core/auth/subscription.repo.js";
import { subscriptionSituation, tierForSituation } from "@core/auth/subscription-state.js";
import { resolveMembershipReading } from "@core/auth/membership-reading.js";
import { enterpriseRecordSchema, enterpriseMembershipProfileSchema, enterpriseMembershipListSchema, enterpriseMembershipPageSchema, runningTasksPerUserOf } from "@core/auth/enterprise-membership-contract.js";
import type { EnterpriseRecord, RawMembershipSnapshot, EnterpriseMembershipWrite, EnterpriseMembershipProfile, EnterpriseMembershipList } from "@core/auth/enterprise-membership-contract.js";
import type { OrdinaryMembershipGrant } from "@core/auth/account-management-contract.js";

const KNOWN_TIERS: ReadonlySet<string> = new Set(MEMBERSHIP_TIERS);

/**
 * Whose stored tier is being read.
 *
 * The account id is always here, never optional, because the row an operator
 * has to go and edit is a `users` row in both cases. The studio id is what the
 * lookup STARTED from when it started from one — useful context, not the thing
 * that is wrong.
 */
export interface TierSubject {
  /** The account whose column holds the value. */
  accountId: string;
  /** The studio the lookup began at, when it began at one. */
  studioId?: string;
}

/**
 * Name the row a message is about.
 * @param subject - Whose tier is being read
 * @returns A phrase naming the account, and the studio if there was one
 */
function describeSubject(subject: TierSubject): string {
  return subject.studioId === undefined
    ? `account ${subject.accountId}`
    : `account ${subject.accountId}, the admin of studio ${subject.studioId}`;
}

/**
 * Narrow a stored tier string to one this build knows, or throw saying which
 * row holds what.
 *
 * The second of two guards on this column. The first is the CHECK constraint
 * added in 0053, and it is the one that stops a typo from ever landing: an
 * operator moving somebody by hand types the tier name, and `Pro` is not
 * `pro`. This one catches a value that got there anyway — a direct connection,
 * a restored backup, a deployment whose migration did not run. It stays
 * BECAUSE the database can be gone around: without it the value would be cast
 * unchecked and the ceiling lookup would fail with a message naming neither
 * the account nor the value, which is what used to happen.
 *
 * It takes ids rather than a ready-made phrase so the sentence is composed in
 * one place: both routes to a tier end here, and both need the account named.
 * @param raw - The value stored in `users.membership_tier`
 * @param subject - Whose tier this is
 * @returns The same value, narrowed
 * @throws {Error} if it is not one of `MEMBERSHIP_TIERS`
 */
export function asKnownTier(raw: string, subject: TierSubject): MembershipTier {
  if (!KNOWN_TIERS.has(raw)) {
    throw new Error(
      `Unknown membership tier ${JSON.stringify(raw)} on ` +
        `${describeSubject(subject)}; ` +
        `this build knows ${MEMBERSHIP_TIERS.join(", ")}`,
    );
  }
  return raw as MembershipTier;
}

/**
 * Read limits already resolved from the same membership snapshot.
 * @param tier - The tier effective at that snapshot.
 * @param subject - The account and optional Studio for an actionable error.
 * @param negotiated - Negotiated limits when the record is active.
 * @returns The seven limits.
 * @throws {Error} When a legacy enterprise account has no negotiated record.
 */
function limitsFor(tier: MembershipTier, subject: TierSubject, negotiated: MembershipLimits | null): MembershipLimits {
  if (tier === "enterprise") {
    if (negotiated !== null) return negotiated;
    throw new Error(
      `Cannot resolve ceilings for ${describeSubject(subject)}: it is on the ` +
        `enterprise tier, whose ceilings are negotiated per customer rather ` +
        `than configured. Move that account onto a tier this deployment ` +
        `configures, or wait for its negotiated ceilings to be stored.`,
    );
  }
  return getMembershipLimits(tier);
}

/**
 * The tier an account is on.
 * @param userId - The account to look up
 * @param tx - Optional transaction handle. Callers already inside one must
 *   pass it: a read issued from within a transaction otherwise reaches for a
 *   SECOND pooled connection while the first is still held, which is how the
 *   pool exhausts itself under concurrent writes.
 * @returns That account's membership tier
 * @throws {Error} if no live account has that id — corruption or a caller
 *   bug, never user input, so it is not an AppError
 */
export async function getUserMembershipTier(
  userId: string,
  tx?: DbTx,
): Promise<MembershipTier> {
  return readUserTier(userId, tx, false);
}

/**
 * Read the tier an account is actually entitled to right now.
 *
 * The same complete snapshot resolves its limits and enterprise or
 * ordinary subscription expiry.
 * @param userId - The account to look up
 * @param tx - Transaction handle, if the caller is inside one
 * @returns The tier in force
 * @throws {Error} if no live account has that id, or its stored tier is not
 *   one this build knows
 */
export async function getHonouredTierForUser(
  userId: string,
  tx?: DbTx,
): Promise<MembershipTier> {
  return (await getMembershipReadingForUser(userId, tx)).effectiveTier;
}

/**
 * Read one account's tier, optionally taking a row lock on the way.
 * @param userId - The account to look up
 * @param tx - Transaction handle, if the caller is inside one
 * @param lock - Whether to take `FOR UPDATE` on the account's row
 * @returns That account's tier
 * @throws {Error} if no live account has that id, or its stored tier is not
 *   one this build knows
 */
async function readUserTier(
  userId: string,
  tx: DbTx | undefined,
  lock: boolean,
): Promise<MembershipTier> {
  const query = (tx ?? db)
    .select({ tier: users.membershipTier })
    .from(users)
    // Both conditions name columns a concurrent writer leaves alone, which is
    // what makes the lock sound: after waiting, the re-check still matches the
    // row. A condition naming a column the other side rewrites would make the
    // row vanish from the result at exactly the moment the lock matters.
    .where(and(eq(users.id, userId), isNull(users.deletedAt)));

  const rows = await (lock ? query.for("update") : query).limit(1);

  const tier = rows[0]?.tier;
  if (tier === undefined) {
    // A plain Error, not an AppError. `errorHandler` puts an AppError's
    // message on the wire verbatim, and this sentence is not addressed to a
    // user: every caller resolves the id from a session or from a row it
    // just read, so an id with no live account behind it means our data or
    // our code is wrong, not their input. A plain throw becomes a 500 with
    // the context logged, which is what that is.
    throw new Error(`No live account ${userId}`);
  }
  return asKnownTier(tier, { accountId: userId });
}


/** An account's tier in force, and the ceilings it carries. */
export interface AccountMembershipReading {
  /** The tier the account's ceilings are read from. */
  readonly tier: MembershipTier;
  /** Its seven ceilings; null for `enterprise`, whose ceilings are negotiated. */
  readonly limits: MembershipLimits | null;
  /** Its storage ceiling in bytes: an agreement's for `enterprise`, null for one without an agreement (inner#1968). */
  readonly storageLimitBytes: number | null;
}

/**
 * What an account's plan allows, for showing it: its tier in force and that
 * tier's ceilings, from one reading.
 *
 * Enterprise presentation uses the negotiated-agreement branch. Enforcement
 * receives the stored negotiated limits through the quota lookups.
 * @param userId - The account.
 * @param tx - Optional transaction handle; see {@link getUserMembershipTier}
 * @returns Its tier in force, that tier's ceilings and its storage ceiling.
 * @throws {Error} if no live account has that id, or its stored tier is not
 *   one this build knows
 */
export async function getMembershipForUser(
  userId: string,
  tx?: DbTx,
): Promise<AccountMembershipReading> {
  const reading = await getMembershipReadingForUser(userId, tx);
  return {
    tier: reading.effectiveTier,
    limits: reading.effectiveTier === "enterprise" ? null : reading.limits,
    storageLimitBytes: reading.storageBytes,
  };
}

/**
 * Takes the account's row for the rest of the transaction, reading nothing.
 *
 * For a caller that must serialise on the account before it writes the facts
 * it was handed — storing a subscription does, so two deliveries for one
 * account settle the tier one after the other.
 *
 * `changeMembershipTier` takes the same lock, so a caller that only writes at
 * the end needs nothing from here.
 * @param userId - The account to lock.
 * @param tx - The enclosing transaction; the lock is meaningless without one.
 * @throws {Error} if no live account has that id.
 */
export async function lockAccountRow(userId: string, tx: DbTx): Promise<void> {
  await readUserTier(userId, tx, true);
}

/**
 * Who administers a studio, and how many bytes that account's tier allows.
 *
 * An active enterprise agreement caps storage at its storage_bytes; only a
 * legacy enterprise account without one stays uncapped (inner#1968). Other
 * effective tiers use their configured storage ceiling from the same read.
 *
 * Answers the admin id too, because a storage decision needs it twice over:
 * the usage roll-up is per ACCOUNT across every studio that account
 * administers, and it is that account, not whoever tripped the gate, who gets
 * told the storage is full and can do something about it.
 * @param studioId - The studio whose storage ceiling to resolve
 * @param tx - Optional transaction handle; see {@link getUserMembershipTier}
 *   for why a caller inside a transaction must pass it
 * @returns The current admin's account id, whether that account's effective
 *   tier is enterprise (an agreement in force, or a legacy account without
 *   one), and its storage ceiling
 *   in bytes — `null` for an enterprise account without an agreement
 * @throws {Error} if the studio is gone, or has no live admin, or that admin's
 *   stored tier is not one this build knows — all three are corruption
 */
export async function getStudioStorageQuota(
  studioId: string,
  tx?: DbTx,
): Promise<{ adminUserId: string; storageBytes: number | null; enterprise: boolean }> {
  const reading = await getMembershipReadingForStudio(studioId, tx);
  return { adminUserId: reading.subject.accountId, storageBytes: reading.storageBytes, enterprise: reading.effectiveTier === "enterprise" };
}

/** An account's plan in force: who holds it, whether it is negotiated, and its ceilings, all from one reading. */
export interface AccountPlan {
  adminUserId: string;
  /** Whether the effective tier is an enterprise agreement, whose numbers are negotiated. */
  enterprise: boolean;
  limits: MembershipLimits;
}

/**
 * The plan one reading amounts to.
 * @param reading - The complete entitlement decision.
 * @returns The plan.
 * @throws {Error} if the reading is an enterprise account without an agreement, which has no ceilings
 */
function planOf(reading: MembershipReading): AccountPlan {
  return {
    adminUserId: reading.subject.accountId,
    enterprise: reading.effectiveTier === "enterprise",
    limits: limitsFor(reading.effectiveTier, reading.subject, reading.limits),
  };
}

/**
 * The plan that applies to a studio: its current admin's.
 * @param studioId - The studio whose plan to resolve
 * @param tx - Optional transaction handle; see {@link getUserMembershipTier}
 * @returns The plan
 * @throws {Error} if the studio has no live admin, or that admin's stored
 *   tier is not one this build knows
 */
export async function getStudioPlan(studioId: string, tx?: DbTx): Promise<AccountPlan> {
  return planOf(await getMembershipReadingForStudio(studioId, tx));
}

/**
 * The ceilings that apply to a studio: its current admin's tier's.
 * @param studioId - The studio whose ceilings to resolve
 * @param tx - Optional transaction handle; see {@link getUserMembershipTier}
 * @returns That tier's seven ceilings
 * @throws {Error} if the studio has no live admin, or that admin's stored
 *   tier is not one this build knows
 */
export async function getLimitsForStudio(
  studioId: string,
  tx?: DbTx,
): Promise<MembershipLimits> {
  return (await getStudioPlan(studioId, tx)).limits;
}

/**
 * Whether a studio's current admin, who pays for its runs, has an enterprise
 * agreement in force; a legacy enterprise account without one has none.
 * @param studioId - The studio.
 * @returns Whether it does.
 * @throws {Error} if the studio has no live admin, or its data is invalid
 */
export async function hasActiveAgreement(studioId: string): Promise<boolean> {
  return (await getMembershipReadingForStudio(studioId)).enterpriseState === "active";
}

/**
 * How many tasks one person may have running at once in a studio: its
 * current admin's agreement or tier (inner#1968). An enterprise account
 * without an agreement gets 10 rather than the limits lookup's error.
 * @param studioId - The studio.
 * @param tx - Optional transaction handle; see {@link getUserMembershipTier}
 * @returns The running-task limit.
 * @throws {Error} if the studio has no live admin, or its data is invalid
 */
export async function runningTaskLimitForStudio(studioId: string, tx?: DbTx): Promise<number> {
  return runningTasksPerUserOf(await getMembershipReadingForStudio(studioId, tx));
}

/**
 * The plan that applies to an account, with that account's row locked for
 * the rest of the transaction.
 *
 * Call this when the thing being counted BELONGS TO THE ACCOUNT — today that
 * is exactly one ceiling, how many team studios this account administers.
 * {@link getMembershipForUser} reads the same tier without the lock, for showing
 * somebody what their plan allows; it answers an enterprise account with no
 * ceilings instead of refusing it.
 *
 * **Do not reach for this just because something is about to be created.** The
 * row a quota check locks is the row the COUNTED SET belongs to, which is not
 * always the row the tier is read from; the two coincide here only because an
 * account's team studios belong to that account. Counting projects in a studio
 * locks the `studios` row, counting members of a project locks the `projects`
 * row — taking the admin's account row instead would serialise every studio
 * that person administers against every other, and every project in a studio
 * against every other.
 *
 * Counting rows and then inserting is not a decision under concurrency: two
 * transactions both count, both see room, and both insert. That was tolerable
 * while the number was an internal anti-abuse cap of 50 and being one over it
 * meant nothing. It is not tolerable now that the number is what somebody
 * paid for — measured on a `pro` account, whose ceiling is one team studio,
 * three simultaneous requests left two rows behind.
 *
 * Locking the account row serialises exactly the requests that could race:
 * the second one waits, then counts and sees the first one's row. Different
 * accounts take different rows and never wait on each other.
 * @param userId - The account whose plan to resolve and whose row to lock
 * @param tx - The enclosing transaction; the lock is meaningless without one
 * @returns The plan
 * @throws {Error} if no live account has that id, or its stored tier is not
 *   one this build knows
 */
export async function lockAccountPlan(
  userId: string,
  tx: DbTx,
): Promise<AccountPlan> {
  await lockAccountRow(userId, tx);
  return getAccountPlan(userId, tx);
}

/**
 * An account's plan in force, taking no lock: for telling someone where they stand before they act.
 * @param userId - The account.
 * @param tx - Optional transaction handle; see {@link getUserMembershipTier}
 * @returns The plan
 * @throws {Error} if no live account has that id, or its stored tier is not
 *   one this build knows
 */
export async function getAccountPlan(userId: string, tx?: DbTx): Promise<AccountPlan> {
  return planOf(await getMembershipReadingForUser(userId, tx));
}

/**
 * How many writable connections one document of this project may hold at once.
 *
 * The collab handshake's entry point (#88). It is the only call point that has
 * to resolve the owning studio ITSELF, because a document name is all collab
 * has: project → studio → that studio's admin → tier. The server's own
 * ceilings (`tier-limits.service.ts`) are asked by callers that already hold
 * the studio.
 *
 * It reaches the tier through {@link getLimitsForStudio} rather than joining
 * its own way there. That is not tidiness — those two functions are where the
 * negotiated enterprise tier is read from the database, and a call point
 * that walked its own path could answer from different facts. The extra primary-key
 * lookup is affordable here: this runs once per SPACE-DOCUMENT handshake, and
 * nowhere near per edit. The meta doc does not reach it at all — `auth.ts`
 * skips the whole ceiling decision for meta and for viewers and commenters. So the cost of
 * opening a project is one lookup per open Space tab THAT HAS A DOCUMENT, not
 * one for the project: each such tab attaches its own document and each one
 * handshakes (see the web side's `OpenSpace`; `DOC_NAME_BUILDERS` in
 * `data/yjs/space-connection.ts` decides which types have one — timeline has
 * none today and costs nothing).
 * Three open canvases, three lookups.
 * Unlike its siblings above it takes NO transaction handle, and that is not an
 * omission: the two queries it makes could not both honour one. Resolving the
 * owning studio goes through `projectsRepo.findOwnerStudioId`, which takes no
 * handle, so a handle passed here would cover the tier lookup and silently
 * leave the studio lookup outside the caller's snapshot — a contract that is
 * true of half the function. Its one caller, collab's `onAuthenticate`, is not
 * in a transaction and does not need one: it decides a ceiling for a
 * connection, it does not write. Should a caller ever need both queries in one
 * snapshot, `findOwnerStudioId` has to learn about handles first.
 * @param projectId - The project whose documents the ceiling applies to
 * @returns How many connections to one of its documents may write at once
 * @throws {Error} if no live project has that id, or the studio that owns it
 *   has no live admin, or that admin's stored tier is not one this build knows
 */
export async function getProjectConcurrentEditorLimit(
  projectId: string,
): Promise<number> {
  // `findOwnerStudioId` owns this query — its own docstring says a query
  // written twice is a query that comes apart, which is what the
  // one-table-one-repo rule exists to prevent. Writing the same select here
  // is exactly the drift it warns about, so this goes through it.
  const studioId = await projectsRepo.findOwnerStudioId(projectId);
  if (studioId === undefined) {
    // Plain Error, like its siblings above: reaching here means a live
    // connection is being made to a document of a project that is gone, which
    // is our data being inconsistent rather than anything the user did. The
    // id is in the message because collab logs this verbatim and it is the
    // only thing that says WHICH project.
    throw new Error(`No live project ${projectId}`);
  }
  return (await getLimitsForStudio(studioId)).concurrent_editors;
}

/**
 * What can cause an account to move between tiers.
 *
 * Registration is represented by the first change row's from_tier. Manual
 * membership management and subscription settlement use this writer.
 */
export const TIER_CHANGE_REASONS = [
  "registration",
  "manual",
  "subscription_activated",
  "subscription_ended",
] as const;

/** One of the things that can move an account between tiers. */
export type TierChangeReason = (typeof TIER_CHANGE_REASONS)[number];

/**
 * Move an account to a tier, and write down that it moved.
 *
 * The only writer of `users.membership_tier` outside registration. It records
 * the raw tier and its history; the enterprise management transaction also
 * saves negotiated information. Same-tier edits can update that information
 * while this writer returns without another tier-change row. Capacity checks
 * resolve the current complete membership snapshot at the time of an action.
 * Existing Studios, Projects and members remain after a downgrade; subsequent
 * additions use the newly effective capacity.
 *
 * **Concurrency.** The read takes `FOR UPDATE` on the account row, so two
 * changes arriving together queue rather than both reading the same starting
 * tier and one silently discarding the other. Without it the loser's move
 * disappears, which for a paid tier means somebody's upgrade is gone.
 *
 * **This is not idempotency**, and callers must not use it as such. Setting a
 * tier that is already set writes nothing, which absorbs a repeat of the same
 * call; it compares tiers, not event identity, so it cannot tell a redelivered
 * webhook from a new event and converges on whichever call arrives last.
 * Subscription facts are made idempotent by their delivery id
 * (`commerce_requests`), the way `creditLotService.chargeOnce` keys a charge.
 * @param userId - The account to move
 * @param toTier - The tier it should end up on
 * @param reason - What caused the move
 * @param referenceId - How the trigger is identified upstream, if it is
 * @param tx - The caller's transaction, when the move is part of a larger one.
 *   Without it this opens its own, so the update and the ledger row are always
 *   in the same transaction — a change with no record of it, or a record of a
 *   change that did not happen, are both worse than failing
 * @returns Whether anything changed, and the tier it started from
 * @throws {Error} if no live account has that id — corruption or a caller bug,
 *   never user input, so it is not an AppError
 */
export async function changeMembershipTier(
  userId: string,
  toTier: MembershipTier,
  reason: TierChangeReason,
  referenceId?: string,
  tx?: DbTx,
): Promise<{ changed: boolean; fromTier: MembershipTier }> {
  /**
   * The move itself, given something to run it on.
   *
   * Written once and called with either the caller's handle or a fresh one, so
   * the update and the ledger row cannot end up in different transactions by
   * taking different code paths.
   * @param handle - The transaction to do the work in
   * @returns Whether anything changed, and the tier it started from
   * @throws {Error} if no live account has that id
   */
  const run = async (
    handle: DbTx,
  ): Promise<{ changed: boolean; fromTier: MembershipTier }> => {
    const fromTier = await readUserTier(userId, handle, true);
    if (fromTier === toTier) return { changed: false, fromTier };

    await handle
      .update(users)
      .set({ membershipTier: toTier })
      .where(eq(users.id, userId));
    await handle.insert(membershipTierChanges).values({
      userId,
      fromTier,
      toTier,
      reason,
      referenceId: referenceId ?? null,
    });
    return { changed: true, fromTier };
  };

  return tx ? run(tx) : db.transaction(run);
}

/** A complete decision derived from one account and subscription snapshot. */
export type MembershipReading = EnterpriseMembershipProfile["reading"] & {
  subject: TierSubject;
  storedTier: MembershipTier;
};

/**
 * Save one ordinary grant within the caller's account-locked transaction.
 * @param userId - The locked account.
 * @param body - The validated ordinary terms.
 * @param revision - The next checked grant revision.
 * @param operationKey - The caller's immutable decision identity.
 * @param now - The same instant used by that decision.
 * @param tx - The caller's transaction, holding the actor and account locks.
 * @returns The complete saved terms.
 * @throws {Error} When persisting the grant fails.
 */
export async function writeOrdinaryMembershipGrant(userId: string, body: Pick<OrdinaryMembershipGrant, "tier" | "expiresAt" | "entryTimezone">, revision: number, operationKey: string, now: Date, tx: DbTx): Promise<OrdinaryMembershipGrant> {
  const values = {
    tier: body.tier, expiresAt: new Date(body.expiresAt), entryTimezone: body.entryTimezone,
    revision, grantedAt: now, revokedAt: null, lastOperationKey: operationKey, updatedAt: now,
  };
  const [saved] = await tx.insert(ordinaryMembershipGrants)
    .values({ ...values, userId, createdAt: now })
    .onConflictDoUpdate({ target: ordinaryMembershipGrants.userId, set: values })
    .returning(ordinaryGrantRecordSelection);
  if (saved === undefined) throw new Error(`No saved ordinary grant for ${userId}`);
  return ordinaryGrantRecordOf(saved);
}

/**
 * Retain and revoke the grant inside the caller's account-locked transaction.
 * @param userId - The locked account.
 * @param revision - The next checked grant revision.
 * @param operationKey - The caller's immutable decision identity.
 * @param now - The same instant used by that decision.
 * @param tx - The caller's transaction, holding the actor and account locks.
 * @returns The retained grant and its revocation facts.
 * @throws {Error} When no grant exists or its update fails.
 */
export async function revokeOrdinaryMembershipGrant(userId: string, revision: number, operationKey: string, now: Date, tx: DbTx): Promise<OrdinaryMembershipGrant> {
  const [saved] = await tx.update(ordinaryMembershipGrants)
    .set({ revision, revokedAt: now, updatedAt: now, lastOperationKey: operationKey })
    .where(eq(ordinaryMembershipGrants.userId, userId))
    .returning(ordinaryGrantRecordSelection);
  if (saved === undefined) throw new Error(`No ordinary grant to revoke for ${userId}`);
  return ordinaryGrantRecordOf(saved);
}

type EnterpriseRecordRow = Omit<typeof enterpriseMemberships.$inferSelect, "expiresAt" | "createdAt" | "updatedAt"> & {
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
};

const enterpriseRecordSelection = {
  ...getTableColumns(enterpriseMemberships),
  expiresAt: sql<string>`to_char(${enterpriseMemberships.expiresAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  createdAt: sql<string>`to_char(${enterpriseMemberships.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  updatedAt: sql<string>`to_char(${enterpriseMemberships.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
};

/**
 * Convert a negotiated database record to the wire's immutable facts.
 * @param row - The complete SQL record.
 * @returns Its validated representation.
 * @throws {Error} When stored membership facts violate the contract.
 */
function enterpriseRecordOf(row: EnterpriseRecordRow): EnterpriseRecord {
  return enterpriseRecordSchema.parse({
    expiresAt: row.expiresAt, entryTimezone: row.entryTimezone,
    contractNumber: row.contractNumber, fallbackTier: row.fallbackTier, revision: row.revision,
    limits: { team_studios: row.teamStudios, projects_per_studio: row.projectsPerStudio, concurrent_editors: row.concurrentEditors, studio_members: row.studioMembers, project_members: row.projectMembers, storage_bytes: row.storageBytes, running_tasks_per_user: row.runningTasksPerUser },
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  });
}

/** The complete retained grant is projected identically for reads and writers. */
const ordinaryGrantRecordSelection = {
  tier: ordinaryMembershipGrants.tier,
  expiresAt: sql<string>`to_char(${ordinaryMembershipGrants.expiresAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  entryTimezone: ordinaryMembershipGrants.entryTimezone,
  revision: ordinaryMembershipGrants.revision,
  grantedAt: sql<string>`to_char(${ordinaryMembershipGrants.grantedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  revokedAt: sql<string | null>`to_char(${ordinaryMembershipGrants.revokedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  createdAt: sql<string>`to_char(${ordinaryMembershipGrants.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  updatedAt: sql<string>`to_char(${ordinaryMembershipGrants.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
  lastOperationKey: ordinaryMembershipGrants.lastOperationKey,
};

/**
 * Validate the stored grant tier and keep the complete public facts together.
 * @param row - The SQL projection with UTC timestamp strings.
 * @returns The narrow ordinary grant fact.
 * @throws {Error} When the stored tier is outside the ordinary grant domain.
 */
function ordinaryGrantRecordOf(row: Omit<OrdinaryMembershipGrant, "tier"> & { tier: string }): OrdinaryMembershipGrant {
  if (row.tier !== "pro" && row.tier !== "team") throw new Error("Invalid ordinary grant tier");
  return { ...row, tier: row.tier };
}

/** The membership facts every reading is taken from, one row per account. */
export const membershipFactsSelection = {
  userId: users.id,
  storedTier: users.membershipTier,
  enterprise: enterpriseRecordSelection,
  ordinaryGrant: ordinaryGrantRecordSelection,
  facts: subscriptionFactsForMembership(users.id),
};

/** Joins an account's live enterprise record; every reading joins it this way. */
export const liveEnterpriseRecord = and(eq(enterpriseMemberships.userId, users.id), isNull(enterpriseMemberships.deletedAt));

/** Retained ordinary rows are joined after expiry and revocation as well. */
export const liveOrdinaryGrantRecord = eq(ordinaryMembershipGrants.userId, users.id);

/**
 * Resolve one account's reading from its facts at a moment, by the rule every reading uses.
 * @param row - The account's facts.
 * @param row.storedTier - The tier stored on the account.
 * @param row.enterprise - Its live enterprise record, if any.
 * @param row.ordinaryGrant - Its retained ordinary grant fact, including ended facts.
 * @param row.facts - Its subscriptions as the reading consumes them.
 * @param subject - Who the reading is for, for the error naming an unknown tier.
 * @param now - The moment to read at.
 * @returns The stored tier, the enterprise record and the reading.
 * @throws {Error} When the stored tier is unknown or the enterprise record is invalid.
 */
export function readingOf(
  row: { storedTier: string; enterprise: EnterpriseRecordRow | null; ordinaryGrant: { tier: string; expiresAt: string; revokedAt: string | null } | null; facts: Parameters<typeof resolveMembershipReading>[2] },
  subject: TierSubject,
  now: Date,
): { storedTier: MembershipTier; enterprise: EnterpriseRecord | null; reading: EnterpriseMembershipProfile["reading"] } {
  const storedTier = asKnownTier(row.storedTier, subject);
  const enterprise = row.enterprise === null ? null : enterpriseRecordOf(row.enterprise);
  const ordinaryGrant = row.ordinaryGrant;
  if (ordinaryGrant !== null && ordinaryGrant.tier !== "pro" && ordinaryGrant.tier !== "team") throw new Error(`Invalid ordinary grant tier for account ${subject.accountId}`);
  return { storedTier, enterprise, reading: resolveMembershipReading(storedTier, enterprise, row.facts, subscriptionClock(now), ordinaryGrant === null ? null : { ...ordinaryGrant, tier: ordinaryGrant.tier as "pro" | "team" }) };
}

/**
 * Read every membership fact with one SQL statement, resolving Studio ownership inside it.
 * @param target - An account or Studio identity.
 * @param tx - The caller's transaction.
 * @returns The profile and its membership subject, or null for an absent subject.
 * @throws {Error} When membership data or tier configuration is invalid.
 */
async function readMembershipProfile(target: { userId: string } | { studioId: string }, tx?: DbTx): Promise<{ profile: EnterpriseMembershipProfile; subject: TierSubject; facts: Parameters<typeof readingOf>[0] } | null> {
  const query = (tx ?? db)
    .select({ ...membershipFactsSelection, email: users.email, asOf: sql<string>`statement_timestamp()` })
    .from(users)
    .leftJoin(enterpriseMemberships, liveEnterpriseRecord)
    .leftJoin(ordinaryMembershipGrants, liveOrdinaryGrantRecord);
  const rows = "userId" in target
    ? await query.where(and(eq(users.id, target.userId), isNull(users.deletedAt))).limit(1)
    : await query.innerJoin(studioMembers, and(eq(studioMembers.userId, users.id), eq(studioMembers.role, "admin"), isNull(studioMembers.deletedAt))).innerJoin(studios, and(eq(studios.id, studioMembers.studioId), eq(studios.id, target.studioId), isNull(studios.deletedAt))).where(isNull(users.deletedAt)).limit(1);
  const row = rows[0];
  if (row === undefined) return null;
  const subject: TierSubject = { accountId: row.userId, ...("studioId" in target ? { studioId: target.studioId } : {}) };
  const { storedTier, enterprise, reading } = readingOf(row, subject, new Date(row.asOf));
  return { subject, facts: row, profile: { account: { id: row.userId, email: row.email }, snapshot: { userId: row.userId, storedTier, enterprise }, reading } };
}

/**
 * Snapshot the subscription settlement and surviving entitlement sources together.
 * @param userId - The account whose stored tier has just settled.
 * @param fromStoredTier - The ordinary tier actually replaced by base.
 * @param tx - The caller's transaction, still holding the account row lock.
 * @returns The one validated event both delivery channels consume.
 * @throws {Error} When the account, stored facts or configuration is invalid.
 */
export async function getSubscriptionSettlementNotice(userId: string, fromStoredTier: "pro" | "team", tx?: DbTx): Promise<MembershipSubscriptionSettledNotice> {
  const found = await readMembershipProfile({ userId }, tx);
  if (found === null) throw new Error(`No live account ${userId}`);
  const { profile, facts } = found;
  const clock = subscriptionClock(new Date(profile.reading.asOf));
  const subscription = subscriptionSituation(facts.facts, clock);
  const sources: MembershipSubscriptionSettledNotice["survivingSources"] = [];
  const manual = facts.ordinaryGrant;
  if (manual !== null && manual.revokedAt === null && Date.parse(manual.expiresAt) > clock.now.getTime() && (manual.tier === "pro" || manual.tier === "team")) {
    sources.push({ kind: "manual", tier: manual.tier, expiresAt: manual.expiresAt });
  }
  const paidTier = tierForSituation(subscription.situation, subscription.record);
  if (paidTier !== "base" && subscription.record !== null) {
    sources.push({ kind: "subscription", tier: paidTier, expiresAt: subscription.record.cancelAtPeriodEnd ? subscription.record.currentPeriodEnd?.toISOString() ?? null : null });
  }
  if (profile.reading.enterpriseState === "active" && profile.snapshot.enterprise !== null) {
    sources.push({ kind: "enterprise", tier: "enterprise", expiresAt: profile.snapshot.enterprise.expiresAt });
  }
  if (profile.snapshot.storedTier === "self_hosted" || (profile.reading.enterpriseState === "expired" && profile.snapshot.enterprise?.fallbackTier === "self_hosted")) {
    sources.push({ kind: "self_hosted", tier: "self_hosted", expiresAt: null });
  }
  return membershipSubscriptionSettledSchema.parse({ version: 1, fromStoredTier, toStoredTier: "base", asOf: profile.reading.asOf, subscriptionSituation: subscription.situation, effectiveTier: profile.reading.effectiveTier, survivingSources: sources });
}

/** One live account's membership at a fixed moment, as the cutover snapshot records it. */
export interface MembershipSnapshotRow {
  userId: string;
  effectiveTier: MembershipTier;
  limits: EnterpriseMembershipProfile["reading"]["limits"];
  settlementProtected: boolean;
}

/**
 * Every live account's membership at `now` instead of the clock, in account
 * id order, read a page at a time from the same facts by the same rule every
 * reading uses.
 * @param now - The moment to read at.
 * @param pageSize - How many accounts one query reads.
 * @yields One row per live account.
 * @throws {Error} When stored membership data or tier configuration is invalid.
 */
export async function* membershipReadingsAt(now: Date, pageSize: number): AsyncGenerator<MembershipSnapshotRow, void, undefined> {
  let after: string | null = null;
  for (;;) {
    const rows = await db
      .select(membershipFactsSelection)
      .from(users)
      .leftJoin(enterpriseMemberships, liveEnterpriseRecord)
      .leftJoin(ordinaryMembershipGrants, liveOrdinaryGrantRecord)
      .where(and(isNull(users.deletedAt), after === null ? undefined : gt(users.id, after)))
      .orderBy(asc(users.id))
      .limit(pageSize);
    for (const row of rows) {
      const { reading } = readingOf(row, { accountId: row.userId }, now);
      yield { userId: row.userId, effectiveTier: reading.effectiveTier, limits: reading.limits, settlementProtected: reading.settlementProtected };
    }
    if (rows.length < pageSize) return;
    after = rows[rows.length - 1]!.userId;
  }
}

/**
 * Read current membership facts for the internal management interface.
 * @param userId - The account.
 * @param tx - The caller's transaction.
 * @returns Its profile, or null when no live account exists.
 * @throws {Error} When stored data or configuration is invalid.
 */
export async function getEnterpriseMembershipProfile(userId: string, tx?: DbTx): Promise<EnterpriseMembershipProfile | null> {
  const found = await readMembershipProfile({ userId }, tx);
  return found === null ? null : enterpriseMembershipProfileSchema.parse(found.profile);
}

/**
 * Read effective enterprise accounts in registration order at one database snapshot and instant.
 * @param page - The one-based page of matching accounts.
 * @param pageSize - Matching accounts returned per page.
 * @param scanBatch - Candidate facts loaded by each internal query.
 * @returns Complete profiles and a probe-derived next-page indicator.
 * @throws {Error} When paging, stored membership facts, configuration or database reads are invalid.
 */
export async function getEnterpriseMembershipList(page: number, pageSize: number, scanBatch: number): Promise<EnterpriseMembershipList> {
  enterpriseMembershipPageSchema.parse({ page, pageSize });
  if (!Number.isSafeInteger(scanBatch) || scanBatch <= 0) throw new RangeError("Invalid enterprise membership scan batch");
  return db.transaction(async (tx) => {
    const [clock] = await tx.execute<{ as_of: string }>(sql`select statement_timestamp()::text as as_of`);
    const now = new Date(clock!.as_of);
    const offset = (page - 1) * pageSize;
    const accounts: EnterpriseMembershipProfile[] = [];
    let matches = 0;
    let after: { createdAt: string; id: string } | null = null;
    for (;;) {
      const rows = await tx.select({ ...membershipFactsSelection, email: users.email, cursorAt: sql<string>`${users.createdAt}::text` })
        .from(users).leftJoin(enterpriseMemberships, liveEnterpriseRecord).leftJoin(ordinaryMembershipGrants, liveOrdinaryGrantRecord)
        .where(and(isNull(users.deletedAt), or(
          eq(users.membershipTier, "enterprise"),
          and(or(eq(users.membershipTier, "base"), eq(users.membershipTier, "pro"), eq(users.membershipTier, "team")), exists(
            tx.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.userId, users.id), isNull(subscriptions.deletedAt), eq(subscriptions.tier, "enterprise"))),
          )),
        ), after === null ? undefined : sql`(${users.createdAt}, ${users.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`))
        .orderBy(desc(users.createdAt), desc(users.id)).limit(scanBatch);
      for (const row of rows) {
        const { storedTier, enterprise, reading } = readingOf(row, { accountId: row.userId }, now);
        if (reading.effectiveTier !== "enterprise") continue;
        if (matches++ < offset) continue;
        accounts.push({ account: { id: row.userId, email: row.email }, snapshot: { userId: row.userId, storedTier, enterprise }, reading });
        if (accounts.length > pageSize) return enterpriseMembershipListSchema.parse({ page, pageSize, accounts: accounts.slice(0, pageSize), hasMore: true });
      }
      if (rows.length < scanBatch) return enterpriseMembershipListSchema.parse({ page, pageSize, accounts, hasMore: false });
      const last: { cursorAt: string; userId: string } = rows[rows.length - 1]!;
      after = { createdAt: last.cursorAt, id: last.userId };
    }
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/**
 * Read one account's entitlement and settlement decision from one snapshot.
 * @param userId - The account.
 * @param tx - The caller's transaction.
 * @returns The decision and its raw tier.
 * @throws {Error} When the account is absent or its data is invalid.
 */
export async function getMembershipReadingForUser(userId: string, tx?: DbTx): Promise<MembershipReading> {
  const found = await readMembershipProfile({ userId }, tx);
  if (found === null) throw new Error(`No live account ${userId}`);
  return { ...found.profile.reading, subject: found.subject, storedTier: found.profile.snapshot.storedTier };
}

/**
 * Resolve the current administrator and membership facts together.
 * @param studioId - The Studio.
 * @param tx - The caller's transaction.
 * @returns The current administrator's complete entitlement decision.
 * @throws {Error} When no live administrator exists or its data is invalid.
 */
async function getMembershipReadingForStudio(studioId: string, tx?: DbTx): Promise<MembershipReading> {
  const found = await readMembershipProfile({ studioId }, tx);
  if (found === null) throw new Error(`No live admin for studio ${studioId}`);
  return { ...found.profile.reading, subject: found.subject, storedTier: found.profile.snapshot.storedTier };
}

/**
 * Lock a live account, then read only raw management facts.
 * @param userId - The logical target account.
 * @param tx - The enclosing management transaction.
 * @returns Its raw snapshot, or null for an absent account.
 * @throws {Error} When stored membership facts are invalid.
 */
export async function lockRawMembershipSnapshot(userId: string, tx: DbTx): Promise<RawMembershipSnapshot | null> {
  const [locked] = await tx.select({ storedTier: users.membershipTier }).from(users).where(and(eq(users.id, userId), isNull(users.deletedAt))).for("update").limit(1);
  if (locked === undefined) return null;
  const [enterprise] = await tx.select(enterpriseRecordSelection).from(enterpriseMemberships).where(and(eq(enterpriseMemberships.userId, userId), isNull(enterpriseMemberships.deletedAt))).limit(1);
  return { userId, storedTier: asKnownTier(locked.storedTier, { accountId: userId }), enterprise: enterprise === undefined ? null : enterpriseRecordOf(enterprise) };
}

/**
 * Save complete negotiated facts after the caller has locked the account.
 * @param userId - The account.
 * @param body - Validated operator facts.
 * @param fallbackTier - The preserved or newly captured origin.
 * @param revision - The next checked record revision.
 * @param tx - The enclosing management transaction.
 * @returns The complete saved record.
 * @throws {Error} When the write fails or its result violates the contract.
 */
export async function writeEnterpriseMembershipRecord(userId: string, body: EnterpriseMembershipWrite, fallbackTier: "base" | "self_hosted", revision: number, tx: DbTx): Promise<EnterpriseRecord> {
  const values = {
    userId, expiresAt: new Date(body.expiresAt), entryTimezone: body.entryTimezone, contractNumber: body.contractNumber,
    teamStudios: body.limits.team_studios, projectsPerStudio: body.limits.projects_per_studio, concurrentEditors: body.limits.concurrent_editors,
    studioMembers: body.limits.studio_members, projectMembers: body.limits.project_members, storageBytes: body.limits.storage_bytes,
    // A save without the running-task term keeps what is agreed, or the
    // column default on a first save (inner#1968).
    ...(body.limits.running_tasks_per_user === undefined ? {} : { runningTasksPerUser: body.limits.running_tasks_per_user }),
    fallbackTier, revision, deletedAt: null, updatedAt: sql`statement_timestamp()`,
  };
  const [saved] = await tx.insert(enterpriseMemberships).values(values).onConflictDoUpdate({ target: enterpriseMemberships.userId, set: values }).returning(enterpriseRecordSelection);
  if (saved === undefined) throw new Error(`No saved membership record for ${userId}`);
  return enterpriseRecordOf(saved);
}
