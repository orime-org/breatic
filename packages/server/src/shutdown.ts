// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The order the server's account work ends in when the process stops (inner#2057). */

import { closeAccountConsumers, logger } from "@breatic/core";
import { getServerRequestDrainMs } from "@server/config/limits.js";
import { settleOpenRequests } from "@server/middleware/auth.js";
import { getCompletionInbox } from "@server/modules/completion-inbox/completion-inbox.js";
import { settleAfterReply } from "@server/utils/after-reply.js";

/**
 * End what still uses the database and Redis pools, so they can close next.
 * The requests in progress come first: stopping the account consumers they
 * hold turns their answers into failures.
 */
export async function settleAccountWork(): Promise<void> {
  await settleOpenRequests(getServerRequestDrainMs());
  await closeAccountConsumers().catch((error: unknown) => logger.error({ err: error }, "account_consumer_shutdown_failed"));
  // Freeze-detached accepted uploads still own inbox waiters after the
  // Agent run ended; drain their tracked finalizers before closing it.
  await settleAfterReply();
  await getCompletionInbox().stop().catch((error: unknown) => logger.error({ err: error }, "completion_inbox_shutdown_failed"));
}
