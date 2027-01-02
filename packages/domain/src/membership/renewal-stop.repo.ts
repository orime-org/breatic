// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `enterprise_renewal_stops` table's one home (inner#2537): one row per
 * enterprise conversion from pro or team, holding its current round, the
 * billing service's receipt for that round and the round's alert mail.
 *
 * A receipt and a retry change a row's status by `conversion_key`, which never
 * changes, under its row lock; the sweep moves every pending row past its
 * deadline in one update, and a row it waited on re-checks `status = 'pending'`
 * afterwards, so a row a receipt already moved is skipped.
 */

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, enterpriseRenewalStops, type DbTx, type RenewalStopReceipt } from "@breatic/core";

/** One renewal stop as stored. */
export interface RenewalStopRow {
  readonly conversionKey: string;
  readonly userId: string;
  readonly convertedAt: Date;
  readonly attempt: number;
  readonly status: "pending" | "confirmed" | "needs_reconciliation";
  readonly reason: "no_receipt" | "billing_failed" | null;
  readonly deadlineAt: Date;
  readonly receipt: RenewalStopReceipt | null;
  readonly receiptAt: Date | null;
  readonly alertOpenedAt: Date | null;
  readonly alertMailedAt: Date | null;
  readonly alertLastError: string | null;
}

const COLUMNS = {
  conversionKey: enterpriseRenewalStops.conversionKey,
  userId: enterpriseRenewalStops.userId,
  convertedAt: enterpriseRenewalStops.convertedAt,
  attempt: enterpriseRenewalStops.attempt,
  status: enterpriseRenewalStops.status,
  reason: enterpriseRenewalStops.reason,
  deadlineAt: enterpriseRenewalStops.deadlineAt,
  receipt: enterpriseRenewalStops.receipt,
  receiptAt: enterpriseRenewalStops.receiptAt,
  alertOpenedAt: enterpriseRenewalStops.alertOpenedAt,
  alertMailedAt: enterpriseRenewalStops.alertMailedAt,
  alertLastError: enterpriseRenewalStops.alertLastError,
};

/**
 * Narrow a selected row to the stored states the table's checks allow.
 * @param row - The selected columns.
 * @returns The row.
 */
function toRow(row: { [K in keyof typeof COLUMNS]: unknown }): RenewalStopRow {
  return row as unknown as RenewalStopRow;
}

/**
 * The transaction's instant to the millisecond, the precision the round's
 * times keep so that a value read back equals the one sent in the event.
 * @param tx - The transaction.
 * @returns Its `now()`, truncated to milliseconds.
 */
export async function transactionInstant(tx: DbTx): Promise<Date> {
  const rows = await tx.execute(sql`select (extract(epoch from date_trunc('milliseconds', now())) * 1000)::bigint::text as ms`);
  return new Date(Number(rows[0]!.ms));
}

/**
 * Open the first round of a conversion's renewal stop.
 * @param input - The conversion.
 * @param input.conversionKey - The enterprise save's operation key.
 * @param input.userId - The converted account.
 * @param input.convertedAt - When the conversion took effect.
 * @param input.deadlineMinutes - How long the round waits for a receipt.
 * @param tx - The conversion's transaction.
 */
export async function openRenewalStop(
  input: { conversionKey: string; userId: string; convertedAt: Date; deadlineMinutes: number },
  tx: DbTx,
): Promise<void> {
  await tx.insert(enterpriseRenewalStops).values({
    conversionKey: input.conversionKey,
    userId: input.userId,
    convertedAt: input.convertedAt,
    deadlineAt: sql`${input.convertedAt.toISOString()}::timestamptz + make_interval(mins => ${input.deadlineMinutes}::int)`,
  });
}

/**
 * Lock one conversion's renewal stop for a change.
 * @param conversionKey - The conversion.
 * @param tx - The changing transaction.
 * @returns The row, or null when the conversion opened none.
 */
export async function lockRenewalStop(conversionKey: string, tx: DbTx): Promise<RenewalStopRow | null> {
  const rows = await tx.select(COLUMNS).from(enterpriseRenewalStops)
    .where(and(eq(enterpriseRenewalStops.conversionKey, conversionKey), isNull(enterpriseRenewalStops.deletedAt)))
    .for("update");
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * Read one conversion's renewal stop.
 * @param conversionKey - The conversion.
 * @returns The row, or null when the conversion opened none.
 */
export async function findRenewalStop(conversionKey: string): Promise<RenewalStopRow | null> {
  const rows = await db.select(COLUMNS).from(enterpriseRenewalStops)
    .where(and(eq(enterpriseRenewalStops.conversionKey, conversionKey), isNull(enterpriseRenewalStops.deletedAt)));
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * Store the current round's receipt and the status it leads to. A round that
 * needs reconciliation keeps an alert already opened and opens one otherwise.
 * @param conversionKey - The conversion, locked by the caller.
 * @param change - What the receipt decided.
 * @param change.receipt - The receipt as received.
 * @param change.failed - Whether the billing service could not confirm the round.
 * @param tx - The receipt's transaction.
 */
export async function storeReceipt(conversionKey: string, change: { receipt: RenewalStopReceipt; failed: boolean }, tx: DbTx): Promise<void> {
  await tx.update(enterpriseRenewalStops).set({
    receipt: change.receipt,
    receiptAt: sql`now()`,
    status: change.failed ? "needs_reconciliation" : "confirmed",
    reason: change.failed ? "billing_failed" : null,
    alertOpenedAt: change.failed ? sql`coalesce(${enterpriseRenewalStops.alertOpenedAt}, now())` : enterpriseRenewalStops.alertOpenedAt,
    updatedAt: sql`now()`,
  }).where(eq(enterpriseRenewalStops.conversionKey, conversionKey));
}

/**
 * Open the next round: a new deadline, and the receipt and alert of the round
 * before cleared.
 * @param conversionKey - The conversion, locked by the caller.
 * @param deadlineMinutes - How long the round waits for a receipt.
 * @param tx - The retry's transaction.
 * @returns The row as it now stands.
 */
export async function openNextRound(conversionKey: string, deadlineMinutes: number, tx: DbTx): Promise<RenewalStopRow> {
  const rows = await tx.update(enterpriseRenewalStops).set({
    attempt: sql`${enterpriseRenewalStops.attempt} + 1`,
    status: "pending",
    reason: null,
    deadlineAt: sql`date_trunc('milliseconds', now()) + make_interval(mins => ${deadlineMinutes}::int)`,
    receipt: null,
    receiptAt: null,
    alertOpenedAt: null,
    alertMailedAt: null,
    alertLastError: null,
    updatedAt: sql`now()`,
  }).where(eq(enterpriseRenewalStops.conversionKey, conversionKey)).returning(COLUMNS);
  return toRow(rows[0]!);
}

/**
 * Move every pending round past its deadline to needs reconciliation for want
 * of a receipt, opening its alert.
 * @returns The conversions moved.
 */
export async function markOverdue(): Promise<string[]> {
  const rows = await db.update(enterpriseRenewalStops).set({
    status: "needs_reconciliation",
    reason: "no_receipt",
    alertOpenedAt: sql`now()`,
    updatedAt: sql`now()`,
  }).where(and(
    eq(enterpriseRenewalStops.status, "pending"),
    sql`${enterpriseRenewalStops.deadlineAt} <= now()`,
    isNull(enterpriseRenewalStops.deletedAt),
  )).returning({ conversionKey: enterpriseRenewalStops.conversionKey });
  return rows.map((row) => row.conversionKey);
}

/**
 * The rounds whose alert is open and not yet taken by the mail server, oldest first.
 * @returns Each round's conversion and number.
 */
export async function listUnmailedAlerts(): Promise<Array<{ conversionKey: string; attempt: number }>> {
  return await db.select({ conversionKey: enterpriseRenewalStops.conversionKey, attempt: enterpriseRenewalStops.attempt })
    .from(enterpriseRenewalStops).where(and(
      eq(enterpriseRenewalStops.status, "needs_reconciliation"),
      isNull(enterpriseRenewalStops.alertMailedAt),
      isNull(enterpriseRenewalStops.deletedAt),
    )).orderBy(asc(enterpriseRenewalStops.alertOpenedAt));
}

/**
 * Claim one round's alert for sending: the same round, still needing
 * reconciliation and not yet mailed. A row another sweep is sending is
 * skipped, so each alert goes out once; a receipt or retry waits for the send.
 * @param conversionKey - The conversion.
 * @param attempt - The round.
 * @param tx - The transaction that sends the alert and records how it went.
 * @returns The row, or null when it is being sent, was mailed or moved on.
 */
export async function claimUnmailedAlert(conversionKey: string, attempt: number, tx: DbTx): Promise<RenewalStopRow | null> {
  const rows = await tx.select(COLUMNS).from(enterpriseRenewalStops).where(and(
    eq(enterpriseRenewalStops.conversionKey, conversionKey),
    eq(enterpriseRenewalStops.attempt, attempt),
    eq(enterpriseRenewalStops.status, "needs_reconciliation"),
    isNull(enterpriseRenewalStops.alertMailedAt),
    isNull(enterpriseRenewalStops.deletedAt),
  )).for("update", { skipLocked: true });
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * Record how one claimed alert's mail went.
 * @param conversionKey - The conversion, claimed by the caller.
 * @param outcome - `mailed`, or why the mail server did not take it.
 * @param tx - The claiming transaction.
 */
export async function recordAlertMail(conversionKey: string, outcome: { mailed: true } | { mailed: false; error: string }, tx: DbTx): Promise<void> {
  await tx.update(enterpriseRenewalStops).set(outcome.mailed
    ? { alertMailedAt: sql`now()`, alertLastError: null, updatedAt: sql`now()` }
    : { alertLastError: outcome.error.slice(0, 500), updatedAt: sql`now()` },
  ).where(eq(enterpriseRenewalStops.conversionKey, conversionKey));
}

/**
 * Mark every unmailed alert as having no recipient, leaving rows already marked alone.
 */
export async function markAlertsWithoutRecipient(): Promise<void> {
  await db.update(enterpriseRenewalStops).set({ alertLastError: "recipient_missing", updatedAt: sql`now()` }).where(and(
    eq(enterpriseRenewalStops.status, "needs_reconciliation"),
    isNull(enterpriseRenewalStops.alertMailedAt),
    isNull(enterpriseRenewalStops.deletedAt),
    sql`${enterpriseRenewalStops.alertLastError} is distinct from 'recipient_missing'`,
  ));
}
