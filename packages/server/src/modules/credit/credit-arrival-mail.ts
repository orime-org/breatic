// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as userRepo from "@server/modules/auth/user.repo.js";
import { buildCreditArrivalMail, type CreditArrival } from "@server/utils/notification-mail.js";
import { sendBestEffortMail } from "@server/utils/send-best-effort-mail.js";

/**
 * Tell an account that credits arrived, after the grant's transaction has
 * committed (inner#2318). Best-effort like every notification email: the
 * grant's own record is the fact, so a mail that fails is only logged.
 * @param arrival - Who received what, and where it can be spent.
 * @returns Once the mail is queued, skipped or its failure logged.
 */
export async function sendCreditArrivalMail(arrival: CreditArrival & { userId: string }): Promise<void> {
  const { userId, ...content } = arrival;
  await sendBestEffortMail(async () => {
    const user = await userRepo.getUserById(userId);
    if (!user) return null;
    return buildCreditArrivalMail({ ...content, locale: user.locale, recipientEmail: user.email });
  }, { userId, subject: "credit_arrival" });
}
