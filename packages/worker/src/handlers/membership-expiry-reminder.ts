// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid membership expiry reminder (inner#2158): a repeating job, every
 * `prepaid_expiry_reminder_scan_minutes`, runs one domain round at the
 * database's now and logs every line the round hands back.
 */

/** The queue the reminder's repeatable job runs on. */
export const MEMBERSHIP_EXPIRY_REMINDER_QUEUE = "membership-expiry-reminder";

/**
 * Run one reminder round.
 * @param opts - The round's instant; the database's now when absent.
 * @param opts.now - The instant to judge at.
 * @returns Nothing once the round finished and its lines are logged.
 * @throws {Error} Always, until inner#2158 is implemented.
 */
export async function runMembershipExpiryReminders(opts: { now?: Date } = {}): Promise<void> {
  void opts;
  throw new Error("not implemented (inner#2158)");
}
