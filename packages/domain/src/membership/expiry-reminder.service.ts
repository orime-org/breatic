// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reminding a user once before a prepaid membership term ends (inner#2158), the way the deadline sweep tells what
 * came due: the worker runs one round every `prepaid_expiry_reminder_scan_minutes`. A round finds every prepaid row
 * whose period ends in `(now, now + prepaid_expiry_reminder_days]`; for each, one transaction records the
 * `(user_id, period_end)` reminder and, only when that insert took, writes the `membership.expiring` bell; after the
 * commit it queues the mail and tells the user's pages. Domain never logs: every leg that fails comes back as a line.
 */

import {
  db,
  frontendOrigin,
  getPrepaidExpiryReminderDays,
  publishNotificationsChanged,
  runWithLocale,
} from "@breatic/core";
import { daysLeftUntil, t, type MembershipTier } from "@breatic/shared";
import { renderMail, type RenderedMail } from "@domain/mail/mail-shell.js";
import { enqueueMail } from "@domain/mail/mail-queue.js";
import type { LogLine } from "@domain/log-line.js";
import * as notificationRepo from "@domain/notification/notification.repo.js";
import { claimReminder, listExpiringPrepaidTerms, type ExpiringTerm } from "@domain/membership/expiry-reminder.repo.js";

const DAY_MS = 86_400_000;

/**
 * Where the reminder's renew entrance leads: the studio page, opened on the membership panel. The bell links to
 * the same place (`packages/web/src/features/notifications/notification-headline.tsx`).
 */
const RENEW_PATH = "/studio?panel=membership";

/**
 * Run one reminder round at `now`.
 * @param input - The round's instant.
 * @param input.now - The instant the window is judged from.
 * @returns A line for each leg that failed, for the caller to log.
 * @throws {Error} When the terms in the window cannot be read; the next round reads them again.
 */
export async function remindExpiringMemberships(input: { now: Date }): Promise<LogLine[]> {
  const days = getPrepaidExpiryReminderDays();
  const terms = await listExpiringPrepaidTerms(input.now, new Date(input.now.getTime() + days * DAY_MS));
  const lines: LogLine[] = [];
  for (const term of terms) {
    lines.push(...(await remindOne(term, input.now)));
  }
  return lines;
}

/**
 * Remind one term, unless its end date already was.
 * @param term - The term and its user.
 * @param now - The round's instant, which the days left are counted from.
 * @returns The lines of the legs that failed.
 */
async function remindOne(term: ExpiringTerm, now: Date): Promise<LogLine[]> {
  const fields = { userId: term.userId, periodEnd: term.periodEnd.toISOString() };
  let claimed = false;
  try {
    // The claim and the bell commit together: a bell that cannot be written leaves no claim behind, so the next
    // round reminds this end date again rather than skipping it.
    claimed = await db.transaction(async (tx) => {
      if (!(await claimReminder({ userId: term.userId, periodEnd: term.periodEnd }, tx))) return false;
      await notificationRepo.create(
        { userId: term.userId, type: "membership.expiring", payload: { tier: term.tier, periodEnd: term.periodEnd.toISOString() } },
        tx,
      );
      return true;
    });
  } catch (err) {
    return [{ level: "error", event: "membership_expiry_reminder_failed", fields: { err, ...fields } }];
  }
  if (!claimed) return [];

  const lines: LogLine[] = [];
  // The bell is the reminder that always arrives; the mail is not sent again once its end date is claimed.
  try {
    const mail = await buildMembershipExpiringMail({
      locale: term.locale,
      recipientEmail: term.email,
      tier: term.tier,
      periodEnd: term.periodEnd.toISOString(),
      daysLeft: daysLeftUntil(term.periodEnd, now),
    });
    await enqueueMail({ mail, ctx: { userId: term.userId, subject: "membership_expiring" } });
  } catch (err) {
    lines.push({ level: "error", event: "membership_expiry_reminder_mail_failed", fields: { err, ...fields } });
  }
  try {
    await publishNotificationsChanged(term.userId);
  } catch (err) {
    lines.push({ level: "error", event: "membership_expiry_reminder_publish_failed", fields: { err, ...fields } });
  }
  return lines;
}

/**
 * The reminder mail for one prepaid term about to end.
 * @param input - The recipient and the term.
 * @param input.locale - The recipient's language.
 * @param input.recipientEmail - Where to send it.
 * @param input.tier - The tier whose term ends.
 * @param input.periodEnd - When it ends, ISO 8601.
 * @param input.daysLeft - The days the term has left, as the panel counts them.
 * @returns The laid-out mail.
 * @throws {Error} When the mail layout cannot be rendered.
 */
export function buildMembershipExpiringMail(input: {
  locale: string;
  recipientEmail: string;
  tier: MembershipTier;
  periodEnd: string;
  daysLeft: number;
}): Promise<RenderedMail> {
  // The tier is named as the membership panel names it, in the recipient's language; the end is stated in UTC and
  // labelled so, as the other membership mails state their instants, since the recipient's time zone is not known here.
  const tier = runWithLocale(input.locale, () => t(`membership.tier.${input.tier}`));
  const date = `${new Date(input.periodEnd).toLocaleString(input.locale, { timeZone: "UTC" })} UTC`;
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.membership_expiring.subject", params: { tier, days: input.daysLeft } },
    body: [
      { key: "server.mail.membership_expiring.lead", params: { tier, date } },
      { key: "server.mail.membership_expiring.one_time" },
    ],
    action: { label: { key: "server.mail.membership_expiring.action" }, href: `${frontendOrigin()}${RENEW_PATH}` },
    note: { key: "server.mail.membership_expiring.renew" },
  });
}
