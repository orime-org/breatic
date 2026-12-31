// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Data access for `credit_lots` and `credit_ledger` (task #11).
 *
 * Credit amounts cross this boundary as decimal strings and all arithmetic on
 * them is done by Postgres in `numeric`, never in JS: a charge is split across
 * lots, and doing that in binary floating point leaves a residue on a lot that
 * can neither be spent nor refunded.
 *
 * Two rules that the queries here exist to keep, both stated once so no caller
 * has to restate them:
 *
 *   1. "Spendable" means designated to a live studio and `active`. A lot
 *      pointing at a soft-deleted studio is unspendable and reads as
 *      unassigned — studios soft-delete and the foreign key is `restrict`, so
 *      nothing cascades and the column keeps pointing at a studio that is
 *      gone. Spelling this out per query is how the two halves drift apart and
 *      an account starts showing a number it cannot spend.
 *
 *   2. The general-purpose `lockLot` locks by `id` alone. Everything deciding
 *      whether it may be charged is re-read after the lock is held. Postgres re-evaluates
 *      a `FOR UPDATE` predicate against the row as it stands once the lock is
 *      granted and skips the row if it no longer matches — so putting
 *      `lifecycle` or `designated_studio_id` in the locking predicate makes the
 *      lock come back empty at the one moment it was needed.
 */

import { and, asc, desc, eq, inArray, isNull, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@breatic/core";
import type { ActivityCursor, DbTx } from "@breatic/core";
import {
  creditLots,
  creditLedger,
  studioCreditDebts,
  studios,
  studioMembers,
  projects,
  paymentReceipts,
} from "@breatic/core";
import { GRANTED_SOURCE_KINDS, HELD_LIFECYCLES, IN_FLIGHT_REFUND_LIFECYCLES } from "@breatic/shared";
import type {
  CreditLotEntity,
  CreditSourceKind,
  CreditLotLifecycle,
  CreditLedgerEntryEntity,
  CreditLedgerEntryType,
  CreditLedgerKind,
} from "@breatic/shared";

/**
 * What makes a lot spendable, stated once.
 *
 * Designated to a studio that is still there, and still `active`. The studio
 * check is half of it: studios soft-delete and the foreign key is `restrict`,
 * so nothing cascades and the column keeps pointing at a studio that is gone.
 * Every caller composes this rather than restating it — the two halves drifting
 * apart is how an account starts showing a number it cannot spend.
 * @param studioId - The studio whose pool is being read.
 * @returns The condition, to be combined with the caller's own.
 */
function spendableByStudio(studioId: string): SQL | undefined {
  return and(
    eq(creditLots.designatedStudioId, studioId),
    eq(creditLots.lifecycle, "active"),
    isNull(creditLots.deletedAt),
    isNull(studios.deletedAt),
  );
}

/**
 * What counts as one of a studio's credits, stated once.
 *
 * The designation as it stands right now, to a studio that is still there —
 * and nothing about the lifecycle or the balance. A lot spent to nothing is
 * still designated here and still says so, at zero; a lot designated
 * elsewhere since belongs to that studio and stops appearing under this one.
 * What this feeds is what the studio holds today, which is what explains the
 * number at the top of the page.
 *
 * The refund lifecycles are absent from here because they cannot reach it: a
 * lot under refund carries no designation at all, which `credit_lots`' own
 * check enforces (0063). Naming them would filter nothing.
 * @param studioId - The studio whose credits are being read.
 * @returns The condition, to be combined with the caller's own.
 */
function designatedToStudio(studioId: string): SQL | undefined {
  return and(
    eq(creditLots.designatedStudioId, studioId),
    isNull(creditLots.deletedAt),
    isNull(studios.deletedAt),
  );
}

/**
 * Map a raw `credit_lots` row to the shared entity.
 * @param row - The Drizzle row.
 * @returns The mapped entity.
 */
function toLotEntity(row: typeof creditLots.$inferSelect): CreditLotEntity {
  return {
    id: row.id,
    sourceId: row.sourceId,
    sourceKind: row.sourceKind as CreditSourceKind,
    userId: row.userId,
    purchasedCredits: row.purchasedCredits,
    remainingCredits: row.remainingCredits,
    designatedStudioId: row.designatedStudioId,
    lifecycle: row.lifecycle as CreditLotLifecycle,
    refundAttempts: row.refundAttempts,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Map a raw `credit_ledger` row to the shared entity.
 * @param row - The Drizzle row.
 * @param names - Display names joined alongside the row.
 * @param names.actorName - Who spent it, by display name.
 * @param names.projectName - Where it was spent, by name.
 * @returns The mapped entity.
 */
function toLedgerEntity(
  row: typeof creditLedger.$inferSelect,
  names: { actorName: string | null; projectName: string | null } = {
    actorName: null,
    projectName: null,
  },
): CreditLedgerEntryEntity {
  return {
    actorName: names.actorName,
    projectName: names.projectName,
    id: row.id,
    payerUserId: row.payerUserId,
    actorUserId: row.actorUserId,
    lotId: row.lotId,
    studioId: row.studioId,
    projectId: row.projectId,
    entryType: row.entryType as CreditLedgerEntryType,
    amount: row.amount,
    model: row.model,
    provider: row.provider,
    tokensUsed: row.tokensUsed,
    description: row.description,
    referenceId: row.referenceId,
    createdAt: row.createdAt,
  };
}

/**
 * Open a lot for a payment that has completed.
 *
 * The lot is born unassigned and therefore unspendable, with no branch for
 * anything else: a buyer may top up several times in a row, and asking which
 * studio each one is for mid-purchase puts two decisions in one flow.
 * Designation is its own step.
 *
 * The unique constraint on `source_id` is what makes a repeated payment grant a
 * failed insert rather than a second grant, so this deliberately does not
 * swallow the conflict — the caller decides what a duplicate means.
 * @param data - Where this lot's credits came from and who holds them.
 * @param data.sourceId - What the credits came from. Unique across lots.
 * @param data.sourceKind - Which kind of receipt that is. Held to the
 *   receipt's own value by the composite foreign key, so it cannot be stated
 *   wrongly, only stated.
 * @param data.userId - Whose credits these are.
 * @param data.purchasedCredits - How many credits it opened, as a decimal string.
 * @param data.designatedStudioId - The studio allowed to spend them, or null
 *   for the owner to point later. Required rather than defaulted: credits
 *   nobody paid for are pinned as they are written, and a default would let
 *   that be forgotten silently.
 * @param tx - The transaction the lot and its `topup` ledger row are written
 *   in. Required: a lot's remaining balance is the ledger summed over it, so a
 *   lot that committed without its row would read as owing its whole value.
 *   The row is written here rather than by the caller, which is what makes a
 *   lot without one impossible to write.
 * @returns The new lot.
 * @throws {Error} If a lot already records this source — the unique index on
 *   `source_id` refuses the insert.
 */
export async function createLot(
  data: {
    sourceId: string;
    sourceKind: CreditSourceKind;
    userId: string;
    purchasedCredits: string;
    designatedStudioId: string | null;
  },
  tx: DbTx,
): Promise<CreditLotEntity> {
  const rows = await tx
    .insert(creditLots)
    .values({
      sourceId: data.sourceId,
      sourceKind: data.sourceKind,
      userId: data.userId,
      purchasedCredits: data.purchasedCredits,
      remainingCredits: data.purchasedCredits,
      designatedStudioId: data.designatedStudioId,
      lifecycle: "active",
    })
    .returning();
  const lot = toLotEntity(rows[0]!);
  await appendLedgerEntry(
    {
      payerUserId: data.userId,
      entryType: "topup",
      amount: data.purchasedCredits,
      lotId: lot.id,
      referenceId: data.sourceId,
    },
    tx,
  );
  return lot;
}

/**
 * The lots a studio may spend, oldest first.
 *
 * Ordered by `created_at` with `id` breaking ties, which is what "spend the
 * oldest purchase first" means in practice. This read takes no locks: it
 * chooses candidates, and each one is locked and re-checked individually
 * before anything is taken from it.
 * @param studioId - The studio whose pool to read.
 * @param tx - Optional transaction to join.
 * @returns Candidate lots in spend order.
 */
export async function listSpendableLots(
  studioId: string,
  tx?: DbTx,
): Promise<CreditLotEntity[]> {
  const conn = tx ?? db;
  const rows = await conn
    .select({ lot: creditLots })
    .from(creditLots)
    .innerJoin(studios, eq(studios.id, creditLots.designatedStudioId))
    .where(
      and(spendableByStudio(studioId), sql`${creditLots.remainingCredits} > 0`),
    )
    .orderBy(asc(creditLots.createdAt), asc(creditLots.id));
  return rows.map((row) => toLotEntity(row.lot));
}

/**
 * Take the row lock on one lot and read it back as it now stands.
 *
 * The predicate is the primary key and nothing else. Everything a caller
 * decides on — `lifecycle`, `remaining_credits`, `designated_studio_id` — is in
 * the returned row precisely because it may have changed while the lock was
 * being waited for; re-checking it here would only move the same race.
 * @param lotId - The lot to lock.
 * @param tx - The transaction holding the lock.
 * @returns The locked lot, or null if no such row exists.
 */
export async function lockLot(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .select()
    .from(creditLots)
    .where(eq(creditLots.id, lotId))
    .for("update");
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * Lock a live lot for a new request's target decision.
 *
 * Unlike the historical-row lock used for financial completion, a deleted
 * row is unavailable here. PostgreSQL re-checking this deletion predicate
 * after waiting must return null when the target was deleted meanwhile.
 * @param lotId - The live target to lock.
 * @param tx - The transaction holding the request key's lock.
 * @returns The locked live lot, or null if absent or soft-deleted.
 */
export async function lockLiveLot(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .select()
    .from(creditLots)
    .where(and(eq(creditLots.id, lotId), isNull(creditLots.deletedAt)))
    .for("update");
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/** An invalidation decision distinguishes a deleted historical lot from an absent ID. */
export interface InvalidationLot { lot: CreditLotEntity; deletedAt: Date | null }

/**
 * Read the lot's current facts without discarding its deletion state.
 * @param lotId - The original lot identity.
 * @param tx - The enclosing read transaction, when present.
 * @returns The lot and deletion fact, or null for an absent ID.
 * @throws {Error} When the database read fails.
 */
export async function readInvalidationLot(lotId: string, tx?: DbTx): Promise<InvalidationLot | null> {
  const [row] = await (tx ?? db).select().from(creditLots).where(eq(creditLots.id, lotId)).limit(1);
  return row ? { lot: toLotEntity(row), deletedAt: row.deletedAt } : null;
}

/**
 * Lock by immutable identity, then return every fact the decision rechecks.
 * @param lotId - The original lot identity.
 * @param tx - The transaction already holding the expected Studio debt lock.
 * @returns Its current locked facts, or null for an absent ID.
 * @throws {Error} When the database cannot acquire the row lock.
 */
export async function lockInvalidationLot(lotId: string, tx: DbTx): Promise<InvalidationLot | null> {
  const [row] = await tx.select().from(creditLots).where(eq(creditLots.id, lotId)).for("update");
  return row ? { lot: toLotEntity(row), deletedAt: row.deletedAt } : null;
}

/**
 * Terminate a locked live active or depleted lot without changing its original funding.
 * @param lotId - The lot whose snapshot the caller checked under its row lock.
 * @param tx - The transaction retaining the ledger and original operation together.
 * @returns The updated lot, or null if the allowed transition did not apply.
 * @throws {Error} When the database write fails.
 */
export async function markInvalidated(lotId: string, tx: DbTx): Promise<CreditLotEntity | null> {
  const [row] = await tx.update(creditLots)
    .set({ lifecycle: "invalidated", remainingCredits: "0", designatedStudioId: null, updatedAt: sql`now()` })
    .where(and(eq(creditLots.id, lotId), isNull(creditLots.deletedAt), inArray(creditLots.lifecycle, ["active", "depleted"])))
    .returning();
  return row ? toLotEntity(row) : null;
}

/**
 * The lot a payment opened, read in the caller's transaction.
 * @param paymentId - The payment, which is the lot's source.
 * @param tx - The caller's transaction.
 * @returns The lot's id and when it was granted, or null.
 */
export async function findLotGrantedFromPayment(
  paymentId: string,
  tx: DbTx,
): Promise<{ id: string; createdAt: Date } | null> {
  const rows = await tx
    .select({ id: creditLots.id, createdAt: creditLots.createdAt })
    .from(creditLots)
    .where(eq(creditLots.sourceId, paymentId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Subtract from a lot's remaining balance, in `numeric`.
 *
 * Reaching zero moves the lot to `depleted` in the same statement: a lot with
 * nothing left is not a lot anybody may take from, and leaving the two facts
 * to separate writes is what lets a query see one without the other. The
 * arithmetic happens in Postgres so the value written is exact to the column's
 * scale.
 *
 * The caller holds the row lock and has already decided this amount does not
 * exceed what is there; the database's own non-negative constraint is the
 * backstop if that is ever wrong.
 * @param lotId - The lot to charge.
 * @param amount - How much to take, as a positive decimal string.
 * @param tx - The transaction holding the lock.
 * @returns The lot's state after the charge.
 */
export async function applyCharge(
  lotId: string,
  amount: string,
  tx: DbTx,
): Promise<{ remainingCredits: string; lifecycle: CreditLotLifecycle }> {
  const result = await tx.execute(
    sql`UPDATE credit_lots
        SET remaining_credits = remaining_credits - ${amount}::numeric,
            lifecycle = CASE
              WHEN remaining_credits - ${amount}::numeric = 0 THEN 'depleted'
              ELSE lifecycle
            END,
            updated_at = NOW()
        WHERE id = ${lotId}
        RETURNING remaining_credits, lifecycle`,
  );
  const rows = result as unknown as Array<{
    remaining_credits: string;
    lifecycle: CreditLotLifecycle;
  }>;
  const row = rows[0]!;
  return { remainingCredits: row.remaining_credits, lifecycle: row.lifecycle };
}

/** One movement of credits, as the ledger records it. */
interface LedgerEntryInput {
  /** Whose money moved. Null on a debt, which nobody has paid yet. */
  payerUserId: string | null;
  entryType: CreditLedgerEntryType;
  amount: string;
  actorUserId?: string | null;
  lotId?: string | null;
  studioId?: string | null;
  projectId?: string | null;
  model?: string | null;
  provider?: string | null;
  tokensUsed?: number | null;
  description?: string | null;
  referenceId?: string | null;
}

/**
 * Append one row to the ledger.
 *
 * Every change to a lot's remaining balance writes one of these in the same
 * transaction, because the balance is defined as this table summed over that
 * lot. A charge that moved credits without appending here would make the two
 * disagree with nothing to detect it.
 * @param entry - What happened.
 * @param entry.payerUserId - Whose credits moved.
 * @param entry.entryType - Which of the four kinds of movement.
 * @param entry.amount - Signed decimal string: positive in, negative out.
 * @param entry.actorUserId - Who spent them, when that is someone.
 * @param entry.lotId - Which purchase was drawn down, when there is one.
 * @param entry.studioId - Where it happened.
 * @param entry.projectId - Which project it happened in.
 * @param entry.model - The model that consumed the credits.
 * @param entry.provider - The provider behind that model.
 * @param entry.tokensUsed - Tokens consumed, for text usage.
 * @param entry.description - A human-readable line.
 * @param entry.referenceId - Task or idempotency key; shared by every row of one charge.
 * @param tx - The transaction this entry belongs in. Required, so an entry
 *   that draws a lot down can never commit without the write that drew it.
 *   Entries that draw no lot down reach here through
 *   {@link recordStandaloneUsage}, which opens or reuses their transaction.
 * @returns The appended row.
 */
export async function appendLedgerEntry(
  entry: LedgerEntryInput,
  tx: DbTx,
): Promise<CreditLedgerEntryEntity> {
  const rows = await tx
    .insert(creditLedger)
    .values({
      payerUserId: entry.payerUserId,
      entryType: entry.entryType,
      amount: entry.amount,
      actorUserId: entry.actorUserId ?? null,
      lotId: entry.lotId ?? null,
      studioId: entry.studioId ?? null,
      projectId: entry.projectId ?? null,
      model: entry.model ?? null,
      provider: entry.provider ?? null,
      tokensUsed: entry.tokensUsed ?? null,
      description: entry.description ?? null,
      referenceId: entry.referenceId ?? null,
    })
    .returning();
  return toLedgerEntity(rows[0]!);
}

/**
 * Record usage that drew no lot down.
 *
 * Two deployments reach here: one that charges nobody, and an account whose
 * work had no studio to bill. Both still want the ledger to say what was
 * produced, and neither has a lot to keep in step with — so this write is
 * whole on its own. A parent billing transaction can also own this entry and
 * its hold release, using the same transaction as {@link appendLedgerEntry}.
 * @param entry - What happened, with `lotId` necessarily absent.
 * @param outer - Optional transaction that also claims the parent and releases its hold.
 * @returns The appended row.
 * @throws {Error} When the ledger write fails.
 */
export async function recordStandaloneUsage(
  entry: Omit<LedgerEntryInput, "lotId">,
  outer?: DbTx,
): Promise<CreditLedgerEntryEntity> {
  if (outer) return appendLedgerEntry({ ...entry, lotId: null }, outer);
  return db.transaction((tx) => appendLedgerEntry({ ...entry, lotId: null }, tx));
}

/**
 * What a studio can spend right now.
 * @param studioId - The studio to total.
 * @param tx - Optional transaction, so a page can share one snapshot.
 * @returns The sum as a decimal string; "0" when the studio has no live lots.
 */
export async function sumSpendableForStudio(
  studioId: string,
  tx?: DbTx,
): Promise<string> {
  const rows = await (tx ?? db)
    .select({ total: sql<string>`COALESCE(SUM(${creditLots.remainingCredits}), 0)::text` })
    .from(creditLots)
    .innerJoin(studios, eq(studios.id, creditLots.designatedStudioId))
    .where(spendableByStudio(studioId));
  return rows[0]?.total ?? "0";
}

/**
 * Studios where this account ran a generation that outran the credits.
 *
 * A debt row names no payer — the studio owes it and nobody has paid yet — so
 * the payer-keyed reads cannot reach it. Somebody who ran a generation that
 * did not go through needs to see that the studio owes, because the next
 * purchase they assign there is spent paying it off before anything else.
 * @param actorUserId - Who ran the generations.
 * @returns The studios, with their names.
 */
export async function studiosWithDebtFrom(
  actorUserId: string,
): Promise<{ studioId: string; studioName: string; studioSlug: string; deleted: boolean }[]> {
  const rows = await db
    .selectDistinct({
      studioId: creditLedger.studioId,
      studioName: studios.name,
      studioSlug: studios.slug,
      deleted: sql<boolean>`${studios.deletedAt} IS NOT NULL`,
    })
    .from(creditLedger)
    .leftJoin(studios, eq(studios.id, creditLedger.studioId))
    .where(
      and(
        eq(creditLedger.actorUserId, actorUserId),
        eq(creditLedger.entryType, "debt_incurred"),
        isNotNull(creditLedger.studioId),
      ),
    );
  return rows
    .filter((row): row is typeof row & { studioId: string } => row.studioId !== null)
    .map((row) => ({
      studioId: row.studioId,
      studioName: row.studioName ?? "",
      studioSlug: row.studioSlug ?? "",
      deleted: row.deleted,
    }));
}

/**
 * A row's studio is one this account administers — as a predicate, not a set.
 *
 * Both account-side reads narrow on this, and both have to put it inside the
 * query. One is a keyset page, where filtering what the server already cut
 * can empty a page while the cursor still says there is more; the other is an
 * aggregate, which groups on the very column being tested. So the shared part
 * is a fragment they each `and` into their own where, and the set-returning
 * {@link studiosAdministeredBy} stays with the caller that already holds a
 * list of ids.
 *
 * Read fresh, for the reason that function gives: administering is a role
 * that changes hands, and the question is who administers the studio now.
 * @param userId - The account reading.
 * @returns A condition on `credit_ledger.studio_id`.
 */
export function administeredByUser(userId: string): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${studioMembers}
    WHERE ${studioMembers.studioId} = ${creditLedger.studioId}
      AND ${studioMembers.userId} = ${userId}
      AND ${studioMembers.role} = 'admin'
      AND ${studioMembers.deletedAt} IS NULL
  )`;
}

/**
 * Which of these studios the account administers right now.
 *
 * Read fresh rather than carried on the lot: administering is a role that
 * changes hands, and a stored answer would be the one that was true when the
 * purchase was pointed there.
 * @param userId - The account asking.
 * @param studioIds - The studios to test; an empty list reads nothing.
 * @returns The subset it administers.
 */
export async function studiosAdministeredBy(
  userId: string,
  studioIds: string[],
): Promise<Set<string>> {
  if (studioIds.length === 0) return new Set();
  const rows = await db
    .select({ studioId: studioMembers.studioId })
    .from(studioMembers)
    .where(
      and(
        eq(studioMembers.userId, userId),
        eq(studioMembers.role, "admin"),
        isNull(studioMembers.deletedAt),
        inArray(studioMembers.studioId, [...new Set(studioIds)]),
      ),
    );
  return new Set(rows.map((row) => row.studioId));
}

/**
 * What several studios owe, in one read.
 *
 * The overview lists a studio per line and each line reports its debt; asking
 * per studio would put a query on every line.
 * @param studioIds - The studios to look up. An empty list reads nothing.
 * @returns Debt by studio id, in credits as a decimal string. A studio that
 *   owes nothing is absent rather than zero — the caller defaults it.
 */
export async function readDebtsFor(
  studioIds: string[],
): Promise<Map<string, string>> {
  if (studioIds.length === 0) return new Map();
  const rows = await db
    .select({ studioId: studioCreditDebts.studioId, amount: studioCreditDebts.amount })
    .from(studioCreditDebts)
    .where(inArray(studioCreditDebts.studioId, studioIds));
  return new Map(rows.map((row) => [row.studioId, row.amount]));
}

/**
 * What a studio owes, read without locking.
 *
 * For display and for the precheck, both of which want the number as it
 * stands. The two writers take {@link lockDebt} instead.
 * @param studioId - The studio to read.
 * @param tx - Optional transaction, so a page can share one snapshot.
 * @returns The debt as a decimal string; "0" when the studio has never owed.
 */
export async function readDebt(studioId: string, tx?: DbTx): Promise<string> {
  const rows = await (tx ?? db)
    .select({ amount: studioCreditDebts.amount })
    .from(studioCreditDebts)
    .where(eq(studioCreditDebts.studioId, studioId));
  return rows[0]?.amount ?? "0";
}

/**
 * Put this studio's debt row under lock, creating it first if it is absent.
 *
 * Two statements, and the first one is why: `SELECT ... FOR UPDATE` on a row
 * that does not exist locks nothing, so two concurrent charges on a studio
 * that has never owed would both find nothing, both insert, and one would die
 * on the unique index — losing that charge at the exact moment first debt and
 * concurrency coincide. The insert claims the row, conceding to whoever got
 * there first; the select then has something to hold.
 * @param studioId - The studio whose debt is being changed.
 * @param tx - The transaction that will hold the lock.
 * @returns What is owed as of this lock, as a decimal string.
 */
export async function lockDebt(studioId: string, tx: DbTx): Promise<string> {
  await tx
    .insert(studioCreditDebts)
    .values({ studioId, amount: "0" })
    .onConflictDoNothing({ target: studioCreditDebts.studioId });
  const rows = await tx
    .select({ amount: studioCreditDebts.amount })
    .from(studioCreditDebts)
    .where(eq(studioCreditDebts.studioId, studioId))
    .for("update");
  return rows[0]!.amount;
}

/**
 * Move a studio's debt by a signed amount, in `numeric`.
 *
 * The arithmetic happens in Postgres so the value written is exact to the
 * column's scale, the same reason {@link applyCharge} does. The caller holds
 * the lock from {@link lockDebt} and has already decided the move is within
 * range; the column's non-negative constraint is the backstop.
 * @param studioId - The studio whose debt moves.
 * @param delta - Signed decimal string: positive to owe more, negative to pay down.
 * @param tx - The transaction holding the lock.
 * @returns What is owed afterwards, as a decimal string.
 */
export async function adjustDebt(
  studioId: string,
  delta: string,
  tx: DbTx,
): Promise<string> {
  const result = await tx.execute(
    sql`UPDATE studio_credit_debts
        SET amount = amount + ${delta}::numeric, updated_at = NOW()
        WHERE studio_id = ${studioId}
        RETURNING amount`,
  );
  const rows = result as unknown as Array<{ amount: string }>;
  return rows[0]!.amount;
}

/**
 * What an account holds that is not yet spendable anywhere.
 *
 * Both halves of "unassigned" are here: a lot with no studio, and a lot whose
 * studio has been deleted. The second reads as unassigned everywhere — the
 * user sees "unassigned" rather than the name of a studio that is gone, and
 * can designate it again — so leaving it out would report money that exists
 * but that nothing can reach.
 * @param userId - The account to total.
 * @returns The sum as a decimal string; "0" when there is none.
 */
export async function sumUnassignedForUser(userId: string): Promise<string> {
  const rows = await db
    .select({ total: sql<string>`COALESCE(SUM(${creditLots.remainingCredits}), 0)::text` })
    .from(creditLots)
    .leftJoin(studios, eq(studios.id, creditLots.designatedStudioId))
    .where(
      and(
        eq(creditLots.userId, userId),
        eq(creditLots.lifecycle, "active"),
        isNull(creditLots.deletedAt),
        or(isNull(creditLots.designatedStudioId), isNotNull(studios.deletedAt)),
      ),
    );
  return rows[0]?.total ?? "0";
}

/**
 * What one account holds that it was granted rather than bought, in `numeric`.
 *
 * Asked at the moment a studio is found to have nothing to draw on, to tell
 * "this account has none" apart from "this account has some and none of it
 * reaches here". Granted credits are pinned to the holder's personal studio when
 * they are written, so any that still have a balance are by definition
 * somewhere other than the studio that just came up empty.
 *
 * Deleted studios are not tested for: a lot pointing at one is unreachable
 * from everywhere, which is the same answer this question returns.
 * @param userId - The account to total.
 * @returns The sum as a decimal string; "0" when there is none.
 */
export async function sumGrantedForUser(userId: string): Promise<string> {
  const rows = await db
    .select({
      total: sql<string>`COALESCE(SUM(${creditLots.remainingCredits}), 0)::text`,
    })
    .from(creditLots)
    .where(
      and(
        eq(creditLots.userId, userId),
        eq(creditLots.lifecycle, "active"),
        isNull(creditLots.deletedAt),
        inArray(creditLots.sourceKind, GRANTED_SOURCE_KINDS),
        sql`${creditLots.remainingCredits} > 0`,
      ),
    );
  return rows[0]?.total ?? "0";
}

/**
 * Credits an account still holds across its live lots: active and under
 * refund (`HELD_LIFECYCLES`), which is the figure the credits overlay totals and a purchase
 * confirmation states (inner#1993 §3.3 `accounts`).
 * @param userId - The account.
 * @returns The sum as decimal text.
 */
export async function sumHeldForUser(userId: string): Promise<string> {
  const rows = await db
    .select({ total: sql<string>`COALESCE(SUM(${creditLots.remainingCredits}), 0)::text` })
    .from(creditLots)
    .where(and(eq(creditLots.userId, userId), inArray(creditLots.lifecycle, HELD_LIFECYCLES), isNull(creditLots.deletedAt)));
  return rows[0]?.total ?? "0";
}

/**
 * What one account has under refund, in `numeric`.
 *
 * The two in-flight lifecycles only. A `refunded` lot is no longer held — the
 * money is back with the buyer — so counting it would report as held
 * something the account no longer has.
 *
 * No join: a lot under refund carries no designation, which the table itself
 * enforces, so there is no studio to ask about.
 * @param userId - The account to total.
 * @returns The sum as a decimal string; "0" when there is none.
 */
export async function sumUnderRefundForUser(userId: string): Promise<string> {
  const rows = await db
    .select({ total: sql<string>`COALESCE(SUM(${creditLots.remainingCredits}), 0)::text` })
    .from(creditLots)
    .where(
      and(
        eq(creditLots.userId, userId),
        inArray(creditLots.lifecycle, IN_FLIGHT_REFUND_LIFECYCLES),
        isNull(creditLots.deletedAt),
      ),
    );
  return rows[0]?.total ?? "0";
}

/**
 * One account's lots pointed at one studio, in the order a charge takes them.
 *
 * Ids rather than rows: every caller locks each one before deciding anything,
 * and the row the lock hands back is the only one worth reading. Ordering by
 * `created_at, id` is what keeps this in step with {@link listSpendableLots} —
 * two writers taking the same lots in the same order queue instead of each
 * holding half of what the other needs.
 *
 * Live studios are not required here. The caller is acting on a studio it has
 * already resolved, and joining `studios` would silently skip the lots of one
 * that had just been soft-deleted — leaving them pointed at it forever.
 * @param userId - The account whose lots to list.
 * @param studioId - The studio they point at.
 * @param tx - The enclosing transaction.
 * @returns Their ids, oldest first.
 */
export async function listDesignatedLotIds(
  userId: string,
  studioId: string,
  tx: DbTx,
): Promise<string[]> {
  const rows = await tx
    .select({ id: creditLots.id })
    .from(creditLots)
    .where(
      and(
        eq(creditLots.userId, userId),
        eq(creditLots.designatedStudioId, studioId),
        isNull(creditLots.deletedAt),
      ),
    )
    .orderBy(asc(creditLots.createdAt), asc(creditLots.id));
  return rows.map((row) => row.id);
}

/**
 * Whether any active lot, of any buyer, points at a studio.
 *
 * A spent lot keeps its designation but the credits panel offers no way to
 * unassign it, so only active lots count.
 * @param studioId - The studio they point at.
 * @param tx - The enclosing transaction.
 * @returns True if at least one does.
 */
export async function hasActiveDesignatedToStudio(
  studioId: string,
  tx: DbTx,
): Promise<boolean> {
  const rows = await tx
    .select({ id: creditLots.id })
    .from(creditLots)
    .where(
      and(
        eq(creditLots.designatedStudioId, studioId),
        eq(creditLots.lifecycle, "active"),
        isNull(creditLots.deletedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Point a lot at a studio, or at nothing.
 *
 * The caller holds the row lock and has already checked that the lifecycle
 * permits it and that the buyer administers the target.
 * @param lotId - The lot to designate.
 * @param studioId - The studio to point it at, or null to unassign it.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands.
 */
export async function setDesignation(
  lotId: string,
  studioId: string | null,
  tx: DbTx,
): Promise<CreditLotEntity> {
  const rows = await tx
    .update(creditLots)
    .set({ designatedStudioId: studioId })
    .where(eq(creditLots.id, lotId))
    .returning();
  return toLotEntity(rows[0]!);
}

/**
 * Whether anything has ever been drawn from this purchase.
 *
 * Asked of the ledger rather than the balance, for the reason the read side
 * states at `everSpent`: the refund rule turns on whether a credit was ever
 * drawn, and the ledger is the record of that. Both readers ask this one
 * question and name the same entry types.
 * @param lotId - The lot to ask about.
 * @param tx - The transaction reading it.
 * @returns True if a generation or a debt repayment has drawn on this lot.
 */
export async function hasEverSpent(lotId: string, tx: DbTx): Promise<boolean> {
  const rows = await tx
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(
      and(
        eq(creditLedger.lotId, lotId),
        inArray(creditLedger.entryType, SPENDING_ENTRY_TYPES),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * The buyer's ask: `active` to `refund_pending`, stamping when it was asked.
 *
 * Each refund edge has its own function naming the state it starts from. A
 * generic mover would compile `refunded` back to `active`, which hands
 * credits to a buyer who has already been paid out.
 *
 * The starting state is in the predicate so the write applies to the state
 * the caller decided on. The caller holds the row lock, which is what makes
 * the decision and the write see the same row; the predicate is what says so
 * in the statement, and it turns a lock that is ever missing into no rows
 * updated rather than a transition taken from a state nobody checked. The
 * same holds for the four edges below.
 * @param lotId - The lot to move.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands, or null if it was not `active`.
 */
export async function markRefundPending(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .update(creditLots)
    .set({ lifecycle: "refund_pending", refundRequestedAt: sql`now()` })
    .where(and(eq(creditLots.id, lotId), eq(creditLots.lifecycle, "active")))
    .returning();
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * An approval begins: `refund_pending` to `refunding`.
 * @param lotId - The lot to move.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands, or null if it was not `refund_pending`.
 */
export async function markRefunding(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .update(creditLots)
    .set({ lifecycle: "refunding" })
    .where(and(eq(creditLots.id, lotId), eq(creditLots.lifecycle, "refund_pending")))
    .returning();
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * The money is back with the buyer: `refunding` or `refund_pending` to
 * `refunded`, with nothing left on the lot. The caller appends the matching
 * ledger row in the same transaction.
 * @param lotId - The lot to move.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands, or null if it was in neither state.
 */
export async function markRefunded(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .update(creditLots)
    .set({ lifecycle: "refunded", remainingCredits: "0" })
    .where(
      and(
        eq(creditLots.id, lotId),
        inArray(creditLots.lifecycle, ["refunding", "refund_pending"]),
      ),
    )
    .returning();
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * Stripe did not take the money back, or the operator sent the approval back:
 * `refunding` to `refund_pending`.
 * @param lotId - The lot to move.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands, or null if it was not `refunding`.
 */
export async function markSentBack(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .update(creditLots)
    .set({ lifecycle: "refund_pending" })
    .where(and(eq(creditLots.id, lotId), eq(creditLots.lifecycle, "refunding")))
    .returning();
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * The request was turned down: `refund_pending` with credits on it back to
 * `active`, counting the attempt.
 * @param lotId - The lot to move.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands, or null if it was not such a lot.
 */
export async function markRejected(
  lotId: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .update(creditLots)
    .set({ lifecycle: "active", refundAttempts: sql`${creditLots.refundAttempts} + 1` })
    .where(
      and(
        eq(creditLots.id, lotId),
        eq(creditLots.lifecycle, "refund_pending"),
        sql`${creditLots.remainingCredits} > 0`,
      ),
    )
    .returning();
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * Credits are restored after a refund failed: `refunded`, `refunding` or
 * `refund_pending` back to `active`, with `remaining_credits` set to what the
 * caller computed. `refund_attempts` is left alone: the buyer did not ask
 * twice. The caller appends the reversing ledger row in the same transaction.
 * @param lotId - The lot to move.
 * @param remainingCredits - Its balance afterwards, as a `numeric` string.
 * @param tx - The transaction holding the lock.
 * @returns The lot as it now stands, or null if it was in none of the three states.
 */
export async function markRestored(
  lotId: string,
  remainingCredits: string,
  tx: DbTx,
): Promise<CreditLotEntity | null> {
  const rows = await tx
    .update(creditLots)
    .set({ lifecycle: "active", remainingCredits })
    .where(
      and(
        eq(creditLots.id, lotId),
        inArray(creditLots.lifecycle, ["refunded", "refunding", "refund_pending"]),
      ),
    )
    .returning();
  return rows[0] ? toLotEntity(rows[0]) : null;
}

/**
 * What booking the lot took out of the account: the negation of its `refund`
 * ledger row, or "0" when the lot was never booked. A lot is booked at most
 * once, so there is at most one such row.
 * @param lotId - The lot.
 * @param tx - The transaction holding the lot's lock.
 * @returns The credits the booking removed, as a non-negative `numeric` string.
 */
export async function readBookedCredits(lotId: string, tx: DbTx): Promise<string> {
  const rows = await tx
    .select({ credits: sql<string>`(-${creditLedger.amount})::text` })
    .from(creditLedger)
    .where(and(eq(creditLedger.lotId, lotId), eq(creditLedger.entryType, "refund")))
    .limit(1);
  return rows[0]?.credits ?? "0";
}

/**
 * Whether credits were ever restored to this purchase after a refund failed.
 * Read off the ledger, as `hasEverSpent` is: the `refund_reversed` row is the
 * record of it.
 * @param lotId - The lot to ask about.
 * @param tx - The transaction reading it.
 * @returns True if the lot has a `refund_reversed` row.
 */
export async function hasEverRestored(lotId: string, tx: DbTx): Promise<boolean> {
  const rows = await tx
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(and(eq(creditLedger.lotId, lotId), eq(creditLedger.entryType, "refund_reversed")))
    .limit(1);
  return rows.length > 0;
}

/** What a lot's row carries beyond the lot itself. */
export interface LotContext {
  /**
   * What the buyer paid for it, tax included, in the smallest unit of
   * `currency`. The same figure the purchase history prints.
   *
   * Null on credits nobody paid for, along with the currency beside it: a
   * granted lot has no price, and a zero would read as one.
   */
  paidCents: number | null;
  currency: string | null;
  /** The studio it points at, named. Null when it points at none. */
  designatedStudioName: string | null;
  /** Whether the column points at a studio at all, deleted or not. */
  designated: boolean;
  /**
   * Whether anything has ever been drawn from this purchase.
   *
   * Read off the ledger, not off the balance: the refund rule turns on
   * whether a credit was ever drawn, and the ledger is where that is
   * written. Counts both ways of drawing on a purchase, a generation and the
   * repayment of a studio's debt.
   */
  everSpent: boolean;
  /** Whether credits were restored to it after a refund failed (a `refund_reversed` row). */
  everRestored: boolean;
}

/**
 * One account's credit lots, newest first, one keyset page at a time.
 *
 * A lot arriving while someone pages would
 * shift every later row down by one under an offset, which shows a row twice
 * and hides another.
 * @param userId - Whose credit lots to list.
 * @param limit - How many rows to return.
 * @param cursor - The `(created_at, id)` of the previous page's last row.
 * @param lifecycle - Narrow to one state; omit for every lot.
 * @param lotId - Narrow to this one lot when projecting a designation reply.
 * @returns The page, newest first.
 */
export async function listLotsByUser(
  userId: string,
  limit: number,
  cursor: ActivityCursor | null,
  lifecycle?: CreditLotLifecycle,
  lotId?: string,
): Promise<(CreditLotEntity & LotContext & { cursorAt: string })[]> {
  const at = cursor ? sql`${cursor.createdAt}::timestamptz` : null;
  const rows = await db
    .select({
      lot: creditLots,
      // What the buyer paid for it, tax included, which lives on the payment's
      // receipt rather than the lot. Working it back from the credit count
      // would not do: the price table gets replaced, and an old lot was bought
      // at the price of its own day. The receipt is the product's own copy
      // (inner#1993 §4.2), so this list reads the same while the billing
      // service is down.
      //
      // `total_cents` is what Stripe worked out and is the figure the purchase
      // history prints. The face value stands in for the rare session Stripe
      // gave no total for — and reading the face value everywhere is what made
      // the same purchase show one figure here and another in the history.
      paidCents: sql<number | null>`coalesce(${paymentReceipts.totalCents}, ${paymentReceipts.amountCents})`,
      currency: paymentReceipts.currency,
      // A studio that is gone holds nothing: the moment it is deleted its
      // projects stop working, so a purchase pointed at it is pointed
      // nowhere. Both columns answer that way, which is the same answer
      // `sumUnassignedForUser` gives — one predicate, read the same in every
      // section, so a purchase is never unassigned on one screen and assigned
      // to a name that no longer exists on another.
      designatedStudioId: sql<
        string | null
      >`CASE WHEN ${studios.deletedAt} IS NULL THEN ${creditLots.designatedStudioId} END`,
      designatedStudioName: sql<
        string | null
      >`CASE WHEN ${studios.deletedAt} IS NULL THEN ${studios.name} END`,
      // The raw column, beside the projection above: the refund rule and the
      // constraint behind it both turn on whether anything is pointed at,
      // which stays true after the studio is gone.
      designated: sql<boolean>`${creditLots.designatedStudioId} IS NOT NULL`,
      // Whether anything was ever drawn from this purchase. The refund rule
      // asks the ledger rather than the balance, which is the record of it.
      // Both ways of drawing on it count — a generation and the repayment of
      // a studio's debt — which is what `SPENDING_ENTRY_TYPES` names.
      // Served by `credit_ledger_lot_idx`.
      everSpent: everSpentSql(),
      everRestored: everRestoredSql(),
      // What the caller's cursor is built from. The mapped `Date` beside it
      // has already lost the microseconds this column keeps.
      cursorAt: sql<string>`${creditLots.createdAt}::text`,
    })
    .from(creditLots)
    // Outward, because a lot need not have come from a payment. Joining
    // inward left every granted lot off this list: the credits counted
    // towards what the account holds and appeared on no screen that could
    // act on them.
    .leftJoin(paymentReceipts, eq(paymentReceipts.id, creditLots.sourceId))
    .leftJoin(studios, eq(studios.id, creditLots.designatedStudioId))
    .where(
      and(
        eq(creditLots.userId, userId),
        lotId === undefined ? undefined : eq(creditLots.id, lotId),
        isNull(creditLots.deletedAt),
        // Three sections read this list and each wants its own subset: assign
        // takes the active ones, refunds sorts by refund state, purchases take
        // everything. Narrowing after the page is cut would leave a page with
        // nothing on it while the cursor says there is more.
        lifecycle ? eq(creditLots.lifecycle, lifecycle) : undefined,
        at
          ? or(
              lt(creditLots.createdAt, at),
              and(eq(creditLots.createdAt, at), lt(creditLots.id, cursor!.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(creditLots.createdAt), desc(creditLots.id))
    .limit(limit);
  return rows.map((row) => ({
    ...toLotEntity(row.lot),
    designatedStudioId: row.designatedStudioId,
    paidCents: row.paidCents,
    currency: row.currency,
    designatedStudioName: row.designatedStudioName,
    designated: row.designated,
    everSpent: row.everSpent,
    everRestored: row.everRestored,
    cursorAt: row.cursorAt,
  }));
}

/**
 * The enclosing row's lot id, table-qualified. Drizzle drops the table name
 * from columns of a single-table select, and inside a subquery on
 * `credit_ledger` a bare `id` would resolve to the ledger's own id.
 */
const OUTER_LOT_ID = sql`${creditLots}.${sql.identifier("id")}`;

/**
 * Whether anything was ever drawn from the lot in the enclosing row, as a
 * correlated `EXISTS`; served by `credit_ledger_lot_idx`.
 * @returns The SQL fragment.
 */
function everSpentSql(): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${creditLedger}
    WHERE ${creditLedger.lotId} = ${OUTER_LOT_ID}
      AND ${inArray(creditLedger.entryType, SPENDING_ENTRY_TYPES)}
  )`;
}

/**
 * Whether credits were ever restored to the lot in the enclosing row after a
 * refund failed, as a correlated `EXISTS`.
 * @returns The SQL fragment.
 */
function everRestoredSql(): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${creditLedger}
    WHERE ${creditLedger.lotId} = ${OUTER_LOT_ID}
      AND ${creditLedger.entryType} = 'refund_reversed'
  )`;
}

/** One live lot's facts a refund decision reads (inner#1993 §3.3 `refund-lots/facts`). */
export interface LotRefundFactsRow extends CreditLotEntity {
  refundRequestedAt: Date | null;
  ledgerSum: string;
  everSpent: boolean;
  everRestored: boolean;
  designated: boolean;
}

/**
 * Read many live lots' refund facts at once; ids of deleted or unknown lots
 * are left out.
 * @param lotIds - The lots.
 * @returns One row per live lot, in no particular order.
 */
export async function readLotRefundFacts(lotIds: string[]): Promise<LotRefundFactsRow[]> {
  if (lotIds.length === 0) return [];
  const rows = await db
    .select({
      lot: creditLots,
      ledgerSum: sql<string>`(SELECT COALESCE(SUM(${creditLedger.amount}), 0)::text FROM ${creditLedger} WHERE ${creditLedger.lotId} = ${OUTER_LOT_ID})`,
      everSpent: everSpentSql(),
      everRestored: everRestoredSql(),
    })
    .from(creditLots)
    .where(and(inArray(creditLots.id, lotIds), isNull(creditLots.deletedAt)));
  return rows.map((row) => ({
    ...toLotEntity(row.lot),
    refundRequestedAt: row.lot.refundRequestedAt,
    ledgerSum: row.ledgerSum,
    everSpent: row.everSpent,
    everRestored: row.everRestored,
    designated: row.lot.designatedStudioId !== null,
  }));
}

/**
 * The bought lots the daily lot-mirror reconcile resends (inner#1993 §5.4):
 * those that changed within the window, whatever their lifecycle. Every
 * lifecycle move sets `updated_at`, so a delivery that may have been lost is
 * always inside it; a lot in a final state that reached the mirror long ago
 * changes nothing there and is not sent again. Soft-deleted lots are
 * included; the billing service mirrors them too.
 * @param windowDays - How far back a lot must have changed.
 * @returns Their ids, oldest first.
 */
export async function listLotIdsForMirror(windowDays: number): Promise<string[]> {
  const rows = await db
    .select({ id: creditLots.id })
    .from(creditLots)
    .where(
      and(
        eq(creditLots.sourceKind, "payment"),
        sql`${creditLots.updatedAt} > now() - make_interval(days => ${windowDays})`,
      ),
    )
    .orderBy(asc(creditLots.createdAt), asc(creditLots.id));
  return rows.map((r) => r.id);
}

/** One row of the product's half of purchase history. */
export interface LotHistoryRow {
  /** The payment's id for a bought lot, the lot's own id otherwise. */
  rowId: string;
  sourceKind: string;
  sourceId: string;
  /** Set on a bought lot only. */
  paymentId: string | null;
  amountCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
  currency: string;
  creditsGranted: string;
  /** Null for a completed payment with no live lot. */
  remainingCredits: string | null;
  /** Null for a completed payment with no live lot. */
  lifecycle: string | null;
  designatedStudioId: string | null;
  designatedStudioName: string | null;
  /** When the lot was ordered (bought) or granted. */
  createdAt: Date;
  /** The same instant as a keyset position (`KEYSET_INSTANT`). */
  cursorAt: string;
}

/**
 * The product's half of purchase history (inner#1993 §3.2 #5): one account's
 * live lots and its payment receipts, full-joined, newest first. A bought lot
 * is dated by its order and carries its receipt; a receipt with no live lot
 * (a soft-deleted lot, or a payment that never opened one) comes back on its
 * own, as the in-product history did. The billing service answers the other
 * half, the payments the product has no receipt for, on the same keyset.
 *
 * Each side is narrowed to the account before the join: a predicate above a
 * full join names neither side alone, so Postgres would read both tables
 * whole.
 * @param userId - Whose history.
 * @param limit - The page size; one more row is read to tell whether more exist.
 * @param cursor - The previous page's last `(cursorAt, rowId)`.
 * @returns Up to `limit + 1` rows.
 */
export async function listLotHistory(
  userId: string,
  limit: number,
  cursor: { createdAt: string; id: string } | null,
): Promise<LotHistoryRow[]> {
  const myLots = db.select().from(creditLots).where(and(eq(creditLots.userId, userId), isNull(creditLots.deletedAt))).as("my_lots");
  const myReceipts = db.select().from(paymentReceipts).where(eq(paymentReceipts.userId, userId)).as("my_receipts");
  const rowAt = sql`COALESCE(${myReceipts.orderedAt}, ${myLots.createdAt})`;
  const rowId = sql`COALESCE(${myReceipts.id}, ${myLots.id})`;
  const liveStudio = sql`CASE WHEN ${studios.deletedAt} IS NULL THEN`;
  return db
    .select({
      rowId: sql<string>`${rowId}`,
      sourceKind: sql<string>`COALESCE(${myLots.sourceKind}, ${myReceipts.sourceKind})`,
      sourceId: sql<string>`COALESCE(${myLots.sourceId}, ${myReceipts.id})`,
      paymentId: myReceipts.id,
      amountCents: myReceipts.amountCents,
      taxCents: myReceipts.taxCents,
      totalCents: myReceipts.totalCents,
      currency: sql<string>`COALESCE(${myReceipts.currency}, 'usd')`,
      creditsGranted: sql<string>`COALESCE(${myLots.purchasedCredits}, ${myReceipts.creditsGranted})::text`,
      remainingCredits: sql<string | null>`${myLots.remainingCredits}::text`,
      lifecycle: sql<string | null>`${myLots.lifecycle}`,
      designatedStudioId: sql<string | null>`${liveStudio} ${studios.id} ELSE NULL END`,
      designatedStudioName: sql<string | null>`${liveStudio} ${studios.name} ELSE NULL END`,
      createdAt: sql`${rowAt}`.mapWith(creditLots.createdAt),
      cursorAt: sql<string>`to_char(${rowAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US"+00"')`,
    })
    .from(myLots)
    .fullJoin(myReceipts, eq(myReceipts.id, myLots.sourceId))
    .leftJoin(studios, eq(studios.id, myLots.designatedStudioId))
    .where(cursor === null ? undefined : sql`(${rowAt}, ${rowId}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`)
    .orderBy(sql`${rowAt} DESC`, sql`${rowId} DESC`)
    .limit(limit + 1);
}

/** One lot a studio holds, with the buyer's display name and picture. */
export interface StudioLot extends CreditLotEntity {
  /** Who bought it. Absent when their personal studio is gone. */
  buyerName: string | null;
  buyerAvatarUrl: string | null;
}

/**
 * Every lot designated to a studio right now, newest first.
 *
 * Newest first is the direction the ledger below it reads, and the two blocks
 * on that page are read together.
 *
 * The buyer's name comes from their personal studio, which is where display
 * names live — `users` is the pure auth table. It is a different person from
 * the one on a ledger row: this is who put the money in, that is who spent
 * it.
 * @param studioId - The studio to read.
 * @param tx - Optional transaction, so the page can share one snapshot.
 * @returns The lots it holds, newest first.
 */
export async function listLotsByStudio(
  studioId: string,
  tx?: DbTx,
): Promise<StudioLot[]> {
  const buyerStudio = alias(studios, "buyer_studio");
  const rows = await (tx ?? db)
    .select({ lot: creditLots, buyerName: buyerStudio.name, buyerAvatarUrl: buyerStudio.avatarUrl })
    .from(creditLots)
    .innerJoin(studios, eq(studios.id, creditLots.designatedStudioId))
    .leftJoin(
      buyerStudio,
      and(
        eq(buyerStudio.createdByUserId, creditLots.userId),
        eq(buyerStudio.type, "personal"),
        isNull(buyerStudio.deletedAt),
      ),
    )
    .where(designatedToStudio(studioId))
    .orderBy(desc(creditLots.createdAt), desc(creditLots.id));
  return rows.map((row) => ({
    ...toLotEntity(row.lot),
    buyerName: row.buyerName,
    buyerAvatarUrl: row.buyerAvatarUrl,
  }));
}


/**
 * The two entry types that take credits out of a purchase.
 *
 * A debt is neither: it names no payer, because at the moment it is recorded
 * nobody has paid it. It is paid later, and that payment is the repayment row
 * below.
 *
 * Read twice: an account's ledger reports these two lines, and `everSpent`
 * asks whether either has ever touched a purchase. Both questions are the
 * same one — what has been drawn on this account's purchases — so they read
 * one list.
 */
const SPENDING_ENTRY_TYPES: readonly CreditLedgerEntryType[] = [
  "spend",
  "debt_repayment",
];

/** One event on an account's ledger, with every row of it added up. */
export interface PayerLedgerRow {
  id: string;
  createdAt: Date;
  cursorAt: string;
  actorUserId: string | null;
  actorName: string | null;
  studioId: string | null;
  studioName: string | null;
  projectId: string | null;
  projectName: string | null;
  model: string | null;
  provider: string | null;
  /** Which of the three kinds of line this is. */
  kind: CreditLedgerKind;
  /** What this line came to. Negative. */
  amount: string;
}

/** What the rows of one ledger line share: a charge's reference, or the row's own id when it has none. */
const LEDGER_LINE_KEY = sql<string>`COALESCE(${creditLedger.referenceId}, ${creditLedger.id}::text)`;

/**
 * The rows past the last line of the page before. The first condition says
 * nothing the second does not; it is the one an index on `created_at` can use.
 * @param cursor - That line, or null for the first page.
 * @returns The condition, or undefined for the first page.
 */
function afterLedgerCursor(cursor: ActivityCursor | null): SQL | undefined {
  if (cursor === null) return undefined;
  return sql`${creditLedger.createdAt} <= ${cursor.createdAt}::timestamptz
    AND (${creditLedger.createdAt}, ${LEDGER_LINE_KEY}) < (${cursor.createdAt}::timestamptz, ${cursor.id})`;
}

/**
 * One account's ledger, newest first, one keyset page at a time.
 *
 * Always taken by payer: this answers "where did my money go", and the person
 * who spent it is a column on each row rather than a way of selecting them.
 * @param payerUserId - Whose credits moved.
 * @param limit - How many rows to return.
 * @param cursor - The `(created_at, id)` of the previous page's last row.
 * @param studioId - Narrow to one studio, when asked for.
 * @returns The page, newest first.
 */
export async function listLedgerByPayer(
  payerUserId: string,
  limit: number,
  cursor: ActivityCursor | null,
  studioId?: string,
): Promise<PayerLedgerRow[]> {
  // Display names live on the personal studio (`users` is the pure auth
  // table), the same place the activity feed reads an actor's name from.
  const actorStudio = alias(studios, "actor_studio");
  const spendingStudio = alias(studios, "spending_studio");
  const rows = await db
    .select({
      id: LEDGER_LINE_KEY,
      createdAt: creditLedger.createdAt,
      cursorAt: sql<string>`${creditLedger.createdAt}::text`,
      actorUserId: sql<string | null>`MAX(${creditLedger.actorUserId}::text)`,
      actorName: sql<string | null>`MAX(${actorStudio.name})`,
      studioId: sql<string | null>`MAX(${creditLedger.studioId}::text)`,
      studioName: sql<string | null>`MAX(${spendingStudio.name})`,
      projectId: sql<string | null>`MAX(${creditLedger.projectId}::text)`,
      projectName: sql<string | null>`MAX(${projects.name})`,
      model: sql<string | null>`MAX(${creditLedger.model})`,
      provider: sql<string | null>`MAX(${creditLedger.provider})`,
      // Which of the three this line is. A repayment carries no project and
      // no model, so without saying so it reads as a generation that never
      // happened; and a run that drew on no purchase cost this account
      // nothing, which the figure alone cannot say.
      //
      // `unbilled` is every row of a deployment that charges nobody, and the
      // runs that reached no pool where it does charge. The line stays: this
      // list answers "what did I use", and a run the user started is part
      // of that answer whether or not it cost him.
      kind: sql<CreditLedgerKind>`CASE
        WHEN BOOL_AND(${creditLedger.lotId} IS NULL) THEN 'unbilled'
        WHEN BOOL_AND(${creditLedger.entryType} = 'debt_repayment')
        THEN 'debt_repayment' ELSE 'generation' END`,
      amount: sql<string>`COALESCE(SUM(${creditLedger.amount}), 0)::text`,
    })
    .from(creditLedger)
    .leftJoin(
      actorStudio,
      and(
        eq(actorStudio.createdByUserId, creditLedger.actorUserId),
        eq(actorStudio.type, "personal"),
        isNull(actorStudio.deletedAt),
      ),
    )
    // No liveness condition: a run that happened in a studio since deleted
    // still has to say which studio it was.
    .leftJoin(spendingStudio, eq(spendingStudio.id, creditLedger.studioId))
    .leftJoin(projects, eq(projects.id, creditLedger.projectId))
    .where(
      and(
        eq(creditLedger.payerUserId, payerUserId),
        // Written into the query rather than filtered afterwards, because this
        // is a keyset page — filtering a page that the server already cut can
        // empty it while the cursor still says there is more.
        inArray(creditLedger.entryType, SPENDING_ENTRY_TYPES),
        // Two branches, and the first is the one easy to lose. A run that
        // belongs to no studio is one the user made themselves — the text
        // tools carry no project, and a project deleted mid-task leaves the
        // same shape — so it is theirs to see. The rest is narrowed to what
        // they administer: paying for a run does not make somebody else's
        // studio, its projects and its output theirs to read.
        or(
          isNull(creditLedger.studioId),
          administeredByUser(payerUserId),
        ),
        studioId ? eq(creditLedger.studioId, studioId) : undefined,
        afterLedgerCursor(cursor),
      ),
    )
    // One generation writes a row per lot it drew on, all in the same instant.
    // Grouping in SQL rather than after paging is what keeps a page boundary
    // from landing inside a generation and showing it twice, each time with a
    // fragment of its total.
    .groupBy(creditLedger.createdAt, LEDGER_LINE_KEY)
    .orderBy(desc(creditLedger.createdAt), desc(LEDGER_LINE_KEY))
    .limit(limit);
  return rows;
}

/** What a studio's ledger can be narrowed to. */
export interface StudioLedgerFilter {
  projectId?: string;
  actorUserId?: string;
}

/** One line of a studio's ledger: everything one event moved. */
export interface StudioLedgerRow {
  /** What its rows share: the charge's reference, or the row's own id when it has none. Also the cursor's tie-break. */
  id: string;
  /** When its rows were written, all in one transaction; the page is ordered by it. */
  createdAt: Date;
  /** The same instant at the precision the column stores, for the cursor. */
  cursorAt: string;
  /** A generation, or a designation paying off what the studio owed. */
  kind: "generation" | "debt_repayment";
  actorUserId: string | null;
  actorName: string | null;
  actorAvatarUrl: string | null;
  projectId: string | null;
  projectName: string | null;
  model: string | null;
  provider: string | null;
  /** The text the charge was written with; `activityOf` reads it. */
  description: string | null;
  /** What left the pool: spends and repayments that drew on a lot. */
  charged: string;
  /** What the generation used, whether or not a lot covered it. */
  consumed: string;
  /** The part of that no lot covered. */
  owed: string;
}

/**
 * One studio's ledger, newest first, one line per event.
 *
 * Grouped in SQL rather than after paging, and the difference is a bug: one
 * generation writes a row per lot it drew on, all within the same instant, so
 * a page boundary lands inside a generation and shows it twice with a
 * fragment of its total each time.
 *
 * `(created_at, LEDGER_LINE_KEY)` is what lines are grouped and paged by: the
 * cursor trims the rows before they are grouped, so a late page reads as few
 * of them as the first (inner#1047).
 *
 * The three amounts come from disjoint filters because no single sum answers
 * all three: a generation nothing could cover writes a `spend` row with a
 * negative amount too, and adding it up would report money that never left.
 * What was charged is what drew on a lot; what was consumed is what the run
 * used; what is owed is the difference, written as its own row.
 *
 * Taken by studio, not by who paid. A generation that ran short writes its
 * `spend` rows against the lot owner and its shortfall against nobody at
 * all — the studio owes that part — so filtering by payer would leave out
 * the shortfall entirely and report the run as costing less than it did.
 *
 * `rounding_adjustment` rows are left out: they record migration 0100
 * rounding an old debt up to whole cents, which no one in the studio did.
 * @param studioId - The studio whose ledger to read.
 * @param limit - How many lines to return.
 * @param cursor - The `(created_at, id)` of the previous page's last line.
 * @param options - What narrows the read.
 * @param options.filter - Only one project's lines, one person's, or both.
 * @param options.tx - Optional transaction, so a page can share one snapshot.
 * @returns The page, newest first.
 */
export async function listLedgerByStudio(
  studioId: string,
  limit: number,
  cursor: ActivityCursor | null,
  options: { filter?: StudioLedgerFilter; tx?: DbTx } = {},
): Promise<StudioLedgerRow[]> {
  const { filter = {}, tx } = options;
  const rows = await (tx ?? db)
    .select({
      id: LEDGER_LINE_KEY,
      createdAt: creditLedger.createdAt,
      cursorAt: sql<string>`${creditLedger.createdAt}::text`,
      kind: sql<"generation" | "debt_repayment">`CASE
        WHEN BOOL_AND(${creditLedger.entryType} = 'debt_repayment')
        THEN 'debt_repayment' ELSE 'generation' END`,
      actorUserId: sql<string | null>`MAX(${creditLedger.actorUserId}::text)`,
      actorName: sql<string | null>`MAX(${studios.name})`,
      actorAvatarUrl: sql<string | null>`MAX(${studios.avatarUrl})`,
      description: sql<string | null>`MAX(${creditLedger.description})`,
      projectId: sql<string | null>`MAX(${creditLedger.projectId}::text)`,
      projectName: sql<string | null>`MAX(${projects.name})`,
      model: sql<string | null>`MAX(${creditLedger.model})`,
      provider: sql<string | null>`MAX(${creditLedger.provider})`,
      charged: sql<string>`COALESCE(SUM(${creditLedger.amount}) FILTER (
        WHERE ${creditLedger.entryType} IN ('spend', 'debt_repayment')
          AND ${creditLedger.lotId} IS NOT NULL), 0)::text`,
      consumed: sql<string>`COALESCE(SUM(${creditLedger.amount}) FILTER (
        WHERE ${creditLedger.entryType} IN ('spend', 'debt_incurred')), 0)::text`,
      owed: sql<string>`COALESCE(SUM(${creditLedger.amount}) FILTER (
        WHERE ${creditLedger.entryType} = 'debt_incurred'), 0)::text`,
    })
    .from(creditLedger)
    .leftJoin(
      studios,
      and(
        eq(studios.createdByUserId, creditLedger.actorUserId),
        eq(studios.type, "personal"),
        isNull(studios.deletedAt),
      ),
    )
    .leftJoin(projects, eq(projects.id, creditLedger.projectId))
    .where(and(
      eq(creditLedger.studioId, studioId),
      ne(creditLedger.entryType, "rounding_adjustment"),
      filter.projectId === undefined ? undefined : eq(creditLedger.projectId, filter.projectId),
      filter.actorUserId === undefined ? undefined : eq(creditLedger.actorUserId, filter.actorUserId),
      afterLedgerCursor(cursor),
    ))
    .groupBy(creditLedger.createdAt, LEDGER_LINE_KEY)
    .orderBy(desc(creditLedger.createdAt), desc(LEDGER_LINE_KEY))
    .limit(limit);
  return rows;
}

/** The entries a run's consumption is made of: what a lot or nobody paid for, and what the studio owes for it. */
const CONSUMING_ENTRY_TYPES = ["spend", "debt_incurred"] as const;

/** The user's own calendar days a sum covers, as `YYYY-MM-DD`, both ends included; a null start is no start. */
export interface UsageWindow {
  from: string | null;
  until: string;
  /** A zone both `Intl` and PostgreSQL know, since it decides which day a run fell on. */
  timeZone: string;
}

/**
 * Today on the calendar of a zone, by the same zone table {@link sumConsumed}
 * puts each run on a day with: Node's own can be older or newer, and where the
 * two disagree on the hour, a today of its own leaves out the runs just made.
 * @param timeZone - The zone, one PostgreSQL knows.
 * @returns The day, as `YYYY-MM-DD`.
 */
export async function todayIn(timeZone: string): Promise<string> {
  const rows = await db.execute<{ today: string }>(sql`SELECT (now() AT TIME ZONE ${timeZone})::date::text AS today`);
  return rows[0]!.today;
}

/**
 * What a studio or a project consumed over a window, split one way. Every
 * split reads the same rows, so the parts of any two add up to the same total.
 * @param scope - A studio's id or a project's.
 * @param scope.studioId - The studio, when it is one's.
 * @param scope.projectId - The project, when it is one's.
 * @param window - The days.
 * @param by - What to split by: the calendar day, the month's first day, the project or the person.
 * @returns One positive amount per part that consumed anything; a null key is a run with no project or no person.
 */
export async function sumConsumed(
  scope: { studioId: string } | { projectId: string }, window: UsageWindow, by: "day" | "month" | "project" | "actor",
): Promise<{ key: string | null; consumed: string }[]> {
  const local = sql`(${creditLedger.createdAt} AT TIME ZONE ${window.timeZone})`;
  const key = {
    day: sql<string | null>`${local}::date::text`,
    month: sql<string | null>`date_trunc('month', ${local})::date::text`,
    project: sql<string | null>`${creditLedger.projectId}::text`,
    actor: sql<string | null>`${creditLedger.actorUserId}::text`,
  }[by];
  return db
    .select({ key, consumed: sql<string>`(-SUM(${creditLedger.amount}))::text` })
    .from(creditLedger)
    .where(and(
      "studioId" in scope ? eq(creditLedger.studioId, scope.studioId) : eq(creditLedger.projectId, scope.projectId),
      inArray(creditLedger.entryType, CONSUMING_ENTRY_TYPES),
      sql`${local}::date <= ${window.until}::date`,
      window.from === null ? undefined : sql`${local}::date >= ${window.from}::date`,
      // The index holds instants, not the user's days: two days early covers every zone.
      window.from === null ? undefined : sql`${creditLedger.createdAt} >= ${window.from}::date - 2`,
    ))
    // By position: the zone is bound again wherever the expression is repeated, which PostgreSQL reads as another one.
    .groupBy(sql`1`)
    .orderBy(sql`1`);
}

/**
 * Everyone a studio's ledger names: who ran something, and who assigned credits that paid off its debt.
 * @param studioId - The studio.
 * @returns Their ids.
 */
export async function listLedgerActors(studioId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: creditLedger.actorUserId })
    .from(creditLedger)
    .where(and(eq(creditLedger.studioId, studioId), ne(creditLedger.entryType, "rounding_adjustment"), isNotNull(creditLedger.actorUserId)));
  return rows.flatMap((row) => row.userId ?? []);
}

/**
 * What each studio has spent of one account's money.
 *
 * Both conditions are load-bearing. Without the payer, a studio that changed
 * hands still carries the previous owner's spending under this `studio_id`,
 * and it would land on the wrong person's panel. And this cannot be derived
 * from `purchased - remaining` on the lots: spending that happened before a
 * lot was reassigned would move to the studio it was reassigned to, which
 * contradicts a purchase's history being fixed once written.
 * @param payerUserId - Whose money to account for.
 * @returns One entry per studio the account has spent in.
 */
export async function sumSpentByStudio(
  payerUserId: string,
): Promise<
  {
    studioId: string;
    studioName: string;
    studioSlug: string;
    deleted: boolean;
    spent: string;
  }[]
> {
  const rows = await db
    .select({
      studioId: creditLedger.studioId,
      studioName: studios.name,
      studioSlug: studios.slug,
      // Read rather than inferred. Whether a studio is gone is a column on the
      // table this already joins, and every other way of telling answers a
      // different question: a studio with no spendable lots left looks exactly
      // like a deleted one from the outside.
      deleted: sql<boolean>`${studios.deletedAt} IS NOT NULL`,
      spent: sql<string>`(-SUM(${creditLedger.amount}))::text`,
    })
    .from(creditLedger)
    // No liveness condition. A studio that was deleted or handed over keeps
    // the spending that happened on it: `payer_user_id` says whose money it
    // was and no later event rewrites it. AWS and Google Cloud both keep the
    // cost of resources that are gone for the same reason — the money left.
    .leftJoin(studios, eq(studios.id, creditLedger.studioId))
    .where(
      and(
        eq(creditLedger.payerUserId, payerUserId),
        // The two entry types a studio's spending is made of. Usage that
        // drew on no purchase is a `spend` row too, with no lot behind it:
        // this studio consumed it, which is what this figure answers. A repayment is a charge the studio
        // ran up before it had the credits: the debt was recorded first and
        // drawn from a lot later, and the lot is smaller by exactly that much.
        // The studio ledger totals the same two types for the same reason.
        inArray(creditLedger.entryType, ["spend", "debt_repayment"]),
        isNotNull(creditLedger.studioId),
        // The administering half of the same test the ledger list applies.
        // Its other half — a run belonging to no studio — has no line here:
        // this answers one line per studio, and such a run was in none.
        administeredByUser(payerUserId),
      ),
    )
    .groupBy(
      creditLedger.studioId,
      studios.name,
      studios.slug,
      studios.deletedAt,
    );
  return rows
    .filter(
      (row): row is {
        studioId: string;
        studioName: string | null;
        studioSlug: string | null;
        deleted: boolean;
        spent: string;
      } => row.studioId !== null,
    )
    .map((row) => ({
      studioId: row.studioId,
      studioName: row.studioName ?? "",
      studioSlug: row.studioSlug ?? "",
      deleted: row.deleted,
      spent: row.spent,
    }));
}

/**
 * How much each studio can spend of one account's money, per studio.
 * @param userId - Whose lots to group.
 * @returns One entry per studio holding a live lot of this account's.
 */
export async function sumSpendableByStudio(userId: string): Promise<
  {
    studioId: string;
    studioName: string;
    studioSlug: string;
    spendable: string;
    lotCount: number;
  }[]
> {
  const rows = await db
    .select({
      studioId: creditLots.designatedStudioId,
      studioName: studios.name,
      studioSlug: studios.slug,
      // Only what is still spendable. A spent purchase is still pointed
      // here, and still counted below, but there is nothing left of it.
      spendable: sql<string>`COALESCE(SUM(${creditLots.remainingCredits})
        FILTER (WHERE ${creditLots.lifecycle} = 'active'), 0)::text`,
      // Every purchase pointed here, spent or not. The figure answers "how
      // many did I put here", and spending one does not take it back —
      // saying "nothing assigned yet" while the purchases page shows it
      // pointing here is two answers to one question.
      lotCount: sql<number>`COUNT(*)::int`,
    })
    .from(creditLots)
    .innerJoin(studios, eq(studios.id, creditLots.designatedStudioId))
    .where(
      and(
        eq(creditLots.userId, userId),
        isNull(creditLots.deletedAt),
        isNull(studios.deletedAt),
      ),
    )
    // The name and slug join the key rather than riding along: a column in the
    // select list that is neither grouped nor aggregated makes Postgres refuse
    // the query outright.
    .groupBy(creditLots.designatedStudioId, studios.name, studios.slug);
  return rows
    .filter(
      (
        row,
      ): row is {
        studioId: string;
        studioName: string;
        studioSlug: string;
        spendable: string;
        lotCount: number;
      } => row.studioId !== null,
    )
    .map((row) => ({
      studioId: row.studioId,
      studioName: row.studioName,
      studioSlug: row.studioSlug,
      spendable: row.spendable,
      lotCount: row.lotCount,
    }));
}

