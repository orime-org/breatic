// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reminding a user once before a prepaid membership term ends (inner#2158), the way the deadline sweep tells what
 * came due: the worker runs one round every `prepaid_expiry_reminder_scan_minutes`. A round finds every prepaid row
 * whose period ends in `(now, now + prepaid_expiry_reminder_days]`; for each, one transaction records the
 * `(user_id, period_end)` reminder and, only when that insert took, writes the `membership.expiring` bell; after the
 * commit it queues the mail and tells the user's pages. Domain never logs: every leg that fails comes back as a line.
 */

import type { MembershipTier } from "@breatic/shared";
import type { RenderedMail } from "@domain/mail/mail-shell.js";
import type { LogLine } from "@domain/log-line.js";

/**
 * Run one reminder round at `now`.
 * @param input - The round's instant.
 * @param input.now - The instant the window is judged from.
 * @returns A line for each leg that failed, for the caller to log.
 * @throws {Error} Always, until inner#2158 is implemented.
 */
export async function remindExpiringMemberships(input: { now: Date }): Promise<LogLine[]> {
  void input;
  throw new Error("not implemented (inner#2158)");
}

/**
 * The reminder mail for one prepaid term about to end.
 * @param input - The recipient and the term.
 * @param input.locale - The recipient's language.
 * @param input.recipientEmail - Where to send it.
 * @param input.tier - The tier whose term ends.
 * @param input.periodEnd - When it ends, ISO 8601.
 * @param input.daysLeft - The reminder window in days, as the subject states it.
 * @throws {Error} Always, until inner#2158 is implemented; then returns the laid-out mail.
 */
export function buildMembershipExpiringMail(input: {
  locale: string;
  recipientEmail: string;
  tier: MembershipTier;
  periodEnd: string;
  daysLeft: number;
}): Promise<RenderedMail> {
  void input;
  throw new Error("not implemented (inner#2158)");
}
