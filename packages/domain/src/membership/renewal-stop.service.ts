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

import { commerceOutboxRepo, db, env, getCommerceConfig, runWithLocale, sendMail, type DbTx, type EnterpriseRenewalStop, type RenewalStopReceipt, type RenewalStopReceiptAnswer } from "@breatic/core";
import { t } from "@breatic/shared";
import type { LogLine } from "@domain/log-line.js";
import * as renewalStopRepo from "@domain/membership/renewal-stop.repo.js";
import type { RenewalStopRow } from "@domain/membership/renewal-stop.repo.js";

/** The tiers whose self-service subscription a conversion asks to stop. */
const SELF_SERVICE_TIERS: ReadonlySet<string> = new Set(["pro", "team"]);

/**
 * Open round 1 of a conversion's renewal stop, in the conversion's own
 * transaction: the account was on a self-service tier in effect before the
 * save, an expired agreement's account with a Pro subscription included, and
 * the agreement saved is in force now. Nothing is opened otherwise, nor while
 * the deployment sells nothing.
 * @param conversion - The applied enterprise save.
 * @param conversion.conversionKey - Its operation key.
 * @param conversion.userId - The converted account.
 * @param conversion.effectiveTierBefore - The tier in effect for the account before the save.
 * @param conversion.expiresAt - When the saved agreement ends.
 * @param tx - The save's transaction.
 * @returns Whether a round was opened, so the caller wakes the outbox relay.
 */
export async function openRenewalStop(
  conversion: { conversionKey: string; userId: string; effectiveTierBefore: string; expiresAt: string },
  tx: DbTx,
): Promise<boolean> {
  if (!SELF_SERVICE_TIERS.has(conversion.effectiveTierBefore)) return false;
  const convertedAt = await renewalStopRepo.transactionInstant(tx);
  if (Date.parse(conversion.expiresAt) <= convertedAt.getTime()) return false;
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

/** The language operations read alerts in (inner#2537 §5.5). */
const ALERT_LOCALE = "zh-CN";

/**
 * An instant as Beijing time, the zone operations work in.
 * @param at - The instant.
 * @returns It, in Beijing time.
 */
function beijingTime(at: Date): string {
  return at.toLocaleString(ALERT_LOCALE, { timeZone: "Asia/Shanghai", hour12: false });
}

/**
 * The alert mail for one round, in operations' language: the conversion, its
 * times in UTC and Beijing time, why it needs reconciliation and where the
 * back office shows it, with no customer details.
 * @param row - The round needing reconciliation.
 * @returns The subject and bodies.
 */
function alertMail(row: RenewalStopRow): { subject: string; text: string; html: string } {
  return runWithLocale(ALERT_LOCALE, () => {
    const base = env.BACK_OFFICE_URL.replace(/\/+$/, "");
    const reason = row.reason === "billing_failed" ? t("server.mail.renewal_stop_alert.reason_billing_failed") : t("server.mail.renewal_stop_alert.reason_no_receipt");
    const body = t("server.mail.renewal_stop_alert.body", { reason });
    const facts = t("server.mail.renewal_stop_alert.facts", {
      conversionKey: row.conversionKey,
      round: row.attempt,
      convertedAtUtc: row.convertedAt.toISOString(),
      convertedAtBeijing: beijingTime(row.convertedAt),
      deadline: row.deadlineAt.toISOString(),
    }).split("\n");
    // The back office opens an operation at its enterprise accounts page by the bare UUID of its `bo-<uuid>` key.
    const request = row.conversionKey.slice("bo-".length);
    const link = base === "" ? [] : [t("server.mail.renewal_stop_alert.link", { recordUrl: `${base}/accounts/enterprise?request=${request}` })];
    const lines = [...facts, ...link];
    return {
      subject: t("server.mail.renewal_stop_alert.subject", { conversionKey: row.conversionKey }),
      text: [body, "", ...lines].join("\n"),
      html: [`<p>${body}</p>`, "<ul>", ...lines.map((line) => `<li>${line}</li>`), "</ul>"].join(""),
    };
  });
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
 * Send one round's alert while holding its row, and record how it went in the
 * same transaction, so a concurrent sweep never sends it a second time.
 * @param round - The round.
 * @param round.conversionKey - Its conversion.
 * @param round.attempt - Its number.
 * @returns The line to log, or null when another sweep holds the row or the round moved on.
 */
async function mailAlert(round: { conversionKey: string; attempt: number }): Promise<LogLine | null> {
  return await db.transaction(async (tx): Promise<LogLine | null> => {
    const row = await renewalStopRepo.claimUnmailedAlert(round.conversionKey, round.attempt, tx);
    if (row === null) return null;
    const fields = { conversionKey: row.conversionKey, attempt: row.attempt, reason: row.reason };
    let error: string | null = null;
    try {
      const result = await sendMail({ to: env.ALERT_EMAIL_TO, ...alertMail(row) });
      if (result.status === "skipped") error = result.reason;
      else if (result.status === "backend_console") error = "backend_console";
    } catch (err) {
      error = sendError(err);
    }
    await renewalStopRepo.recordAlertMail(row.conversionKey, error === null ? { mailed: true } : { mailed: false, error }, tx);
    return error === null
      ? { level: "info", event: "renewal_stop_alert_mailed", fields }
      : { level: "error", event: "renewal_stop_alert_mail_failed", fields: { ...fields, error } };
  });
}

/**
 * One sweep: move overdue rounds to needs reconciliation, then mail every
 * open alert the mail server has not taken yet. A mail counts as sent only
 * when the mail server accepted it; anything else is recorded and the next
 * sweep sends it again. Without a recipient nothing is sent, and the sweep
 * logs one error for all the alerts waiting.
 * @returns The lines to log.
 * @throws {Error} When the rows cannot be read or moved; the next sweep starts over.
 */
export async function sweepRenewalStops(): Promise<LogLine[]> {
  const lines: LogLine[] = [];
  for (const conversionKey of await renewalStopRepo.markOverdue()) {
    lines.push({ level: "warn", event: "renewal_stop_overdue", fields: { conversionKey } });
  }
  const unmailed = await renewalStopRepo.listUnmailedAlerts();
  if (unmailed.length === 0) return lines;
  if (env.ALERT_EMAIL_TO === "") {
    await renewalStopRepo.markAlertsWithoutRecipient();
    lines.push({ level: "error", event: "renewal_stop_alert_recipient_missing", fields: { waiting: unmailed.length } });
    return lines;
  }
  for (const round of unmailed) {
    const line = await mailAlert(round);
    if (line !== null) lines.push(line);
  }
  return lines;
}
