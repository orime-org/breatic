// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stopping a converted account's self-service renewal (inner#2537). An
 * enterprise conversion from pro or team opens round 1 and asks the billing
 * service, through the commerce outbox, to stop renewing the account's
 * subscriptions created up to the conversion. The billing service's receipt
 * confirms the round or says it could not; a round with no receipt by its
 * deadline needs reconciliation too, and every such round mails one alert to
 * operations. The back office may then open the next round.
 */

import { commerceOutboxRepo, env, getCommerceConfig, sendMail, type DbTx, type EnterpriseRenewalStop, type RenewalStopReceipt, type RenewalStopReceiptAnswer } from "@breatic/core";
import type { LogLine } from "@domain/log-line.js";
import * as renewalStopRepo from "@domain/membership/renewal-stop.repo.js";
import type { RenewalStopRow } from "@domain/membership/renewal-stop.repo.js";

/** The tiers whose self-service subscription a conversion asks to stop. */
const SELF_SERVICE_TIERS: ReadonlySet<string> = new Set(["pro", "team"]);

/**
 * Open round 1 of a conversion's renewal stop, in the conversion's own
 * transaction. Nothing is opened for an account that was on no self-service
 * tier, nor while the deployment sells nothing.
 * @param conversion - The applied enterprise save.
 * @param conversion.conversionKey - Its operation key.
 * @param conversion.userId - The converted account.
 * @param conversion.fromTier - The account's stored tier before the save.
 * @param tx - The save's transaction.
 * @returns Whether a round was opened, so the caller wakes the outbox relay.
 */
export async function openRenewalStop(conversion: { conversionKey: string; userId: string; fromTier: string }, tx: DbTx): Promise<boolean> {
  if (!SELF_SERVICE_TIERS.has(conversion.fromTier)) return false;
  const convertedAt = await renewalStopRepo.transactionInstant(tx);
  const appended = await commerceOutboxRepo.appendEnterpriseRenewalStop(
    { conversionKey: conversion.conversionKey, userId: conversion.userId, convertedAt: convertedAt.toISOString(), attempt: 1 },
    tx,
  );
  if (!appended) return false;
  await renewalStopRepo.openRenewalStop(
    { conversionKey: conversion.conversionKey, userId: conversion.userId, convertedAt, deadlineMinutes: getCommerceConfig().renewal_stop_receipt_deadline_minutes },
    tx,
  );
  return true;
}

/**
 * Apply the billing service's receipt for one round. Only the current round's
 * first receipt changes anything; the caller answers each round once.
 * @param conversionKey - The conversion.
 * @param attempt - The round the receipt reports.
 * @param receipt - The receipt.
 * @param tx - The transaction that claims the receipt's key.
 * @returns What to tell the billing service.
 */
export async function applyRenewalStopReceipt(conversionKey: string, attempt: number, receipt: RenewalStopReceipt, tx: DbTx): Promise<RenewalStopReceiptAnswer> {
  const row = await renewalStopRepo.lockRenewalStop(conversionKey, tx);
  if (row === null || attempt > row.attempt) return { applied: false, reason: "unknown_task" };
  if (attempt < row.attempt) return { applied: false, reason: "superseded" };
  await renewalStopRepo.storeReceipt(conversionKey, { receipt, failed: receipt.outcome === "failed" }, tx);
  return { applied: true };
}

/**
 * Open the next round of a renewal stop that needs reconciliation: the
 * billing service judges the account again from where it now stands.
 * @param conversionKey - The conversion.
 * @param tx - The retry's transaction.
 * @returns The stop as it now stands, or null when it is not in a state that may be retried.
 */
export async function openNextRenewalStopRound(conversionKey: string, tx: DbTx): Promise<EnterpriseRenewalStop | null> {
  const row = await renewalStopRepo.lockRenewalStop(conversionKey, tx);
  if (row === null || row.status !== "needs_reconciliation") return null;
  const appended = await commerceOutboxRepo.appendEnterpriseRenewalStop(
    { conversionKey, userId: row.userId, convertedAt: row.convertedAt.toISOString(), attempt: row.attempt + 1 },
    tx,
  );
  if (!appended) return null;
  return renewalStopView(await renewalStopRepo.openNextRound(conversionKey, getCommerceConfig().renewal_stop_receipt_deadline_minutes, tx));
}

/**
 * The back office's view of one stored renewal stop.
 * @param row - The stored row.
 * @returns Its version-1 view.
 */
function renewalStopView(row: RenewalStopRow): EnterpriseRenewalStop {
  return {
    version: 1,
    status: row.status,
    reason: row.reason,
    attempt: row.attempt,
    convertedAt: row.convertedAt.toISOString(),
    deadlineAt: row.deadlineAt.toISOString(),
    receipt: row.receipt,
    alert: row.alertOpenedAt === null
      ? null
      : { openedAt: row.alertOpenedAt.toISOString(), mailedAt: row.alertMailedAt?.toISOString() ?? null, lastError: row.alertLastError },
    retryable: row.status === "needs_reconciliation",
  };
}

/**
 * Read a conversion's renewal stop for the back office.
 * @param conversionKey - The conversion.
 * @returns Its view, or null when the conversion opened none.
 */
export async function readRenewalStop(conversionKey: string): Promise<EnterpriseRenewalStop | null> {
  const row = await renewalStopRepo.findRenewalStop(conversionKey);
  return row === null ? null : renewalStopView(row);
}

/**
 * The alert mail for one round: the conversion, its times and where the back
 * office shows it, with no customer details.
 * @param row - The round needing reconciliation.
 * @returns The subject and bodies.
 */
function alertMail(row: RenewalStopRow): { subject: string; text: string; html: string } {
  const base = env.BACK_OFFICE_URL.replace(/\/+$/, "");
  const link = base === "" ? null : `${base}/enterprise-memberships/operations/${row.conversionKey}`;
  const cause = row.reason === "billing_failed"
    ? "The billing service could not confirm that the account's self-service subscriptions stopped renewing."
    : "The billing service sent no receipt before the deadline.";
  const facts = [
    `Conversion: ${row.conversionKey}`,
    `Round: ${row.attempt}`,
    `Converted at: ${row.convertedAt.toISOString()}`,
    `Deadline: ${row.deadlineAt.toISOString()}`,
    ...(link === null ? [] : [`Back office: ${link}`]),
  ];
  const text = [cause, "Check the account's subscriptions in Stripe, then retry the renewal stop from the back office.", "", ...facts].join("\n");
  const html = [
    `<p>${cause}</p>`,
    "<p>Check the account's subscriptions in Stripe, then retry the renewal stop from the back office.</p>",
    "<ul>",
    ...facts.map((fact) => `<li>${fact}</li>`),
    "</ul>",
  ].join("");
  return { subject: `[breatic] Enterprise conversion ${row.conversionKey} needs renewal reconciliation`, text, html };
}

/**
 * Why the mail server did not take a mail, in a few words.
 * @param err - What the send threw.
 * @returns Its message.
 */
function sendError(err: unknown): string {
  return `smtp: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * One sweep: move overdue rounds to needs reconciliation, then mail every
 * open alert the mail server has not taken yet. A mail counts as sent only
 * when the mail server accepted it; anything else is recorded and the next
 * sweep sends it again.
 * @returns The lines to log.
 * @throws {Error} When the rows cannot be read or moved; the next sweep starts over.
 */
export async function sweepRenewalStops(): Promise<LogLine[]> {
  const lines: LogLine[] = [];
  for (const conversionKey of await renewalStopRepo.markOverdue()) {
    lines.push({ level: "warn", event: "renewal_stop_overdue", fields: { conversionKey } });
  }
  for (const row of await renewalStopRepo.listUnmailedAlerts()) {
    const fields = { conversionKey: row.conversionKey, attempt: row.attempt, reason: row.reason };
    if (env.ALERT_EMAIL_TO === "") {
      await renewalStopRepo.recordAlertMail(row.conversionKey, row.attempt, { mailed: false, error: "recipient_missing" });
      lines.push({ level: "error", event: "renewal_stop_alert_mail_failed", fields: { ...fields, error: "recipient_missing" } });
      continue;
    }
    let error: string | null = null;
    try {
      const result = await sendMail({ to: env.ALERT_EMAIL_TO, ...alertMail(row) });
      if (result.status === "skipped") error = result.reason;
      else if (result.status === "backend_console") error = "backend_console";
    } catch (err) {
      error = sendError(err);
    }
    await renewalStopRepo.recordAlertMail(row.conversionKey, row.attempt, error === null ? { mailed: true } : { mailed: false, error });
    lines.push(error === null
      ? { level: "info", event: "renewal_stop_alert_mailed", fields }
      : { level: "error", event: "renewal_stop_alert_mail_failed", fields: { ...fields, error } });
  }
  return lines;
}
