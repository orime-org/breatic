// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The prepaid membership expiry reminder (inner#2158): a repeating job, every
 * `prepaid_expiry_reminder_scan_minutes`, runs one domain round at the
 * database's now and logs every line the round hands back.
 */

import { logger } from "@breatic/core";
import { readDatabaseClock, remindExpiringMemberships } from "@breatic/domain";

/** The queue the reminder's repeatable job runs on. */
export const MEMBERSHIP_EXPIRY_REMINDER_QUEUE = "membership-expiry-reminder";

/**
 * Run one reminder round.
 * @param opts - The round's instant; the database's now when absent.
 * @param opts.now - The instant to judge at.
 * @returns Nothing once the round finished and its lines are logged.
 * @throws {Error} When the round cannot read the terms in its window; the job fails and the next run reads them again.
 */
export async function runMembershipExpiryReminders(opts: { now?: Date } = {}): Promise<void> {
  const now = opts.now ?? await readDatabaseClock();
  for (const line of await remindExpiringMemberships({ now })) {
    logger[line.level](line.fields, line.event);
  }
}
