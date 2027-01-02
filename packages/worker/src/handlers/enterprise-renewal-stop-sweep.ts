// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The enterprise renewal-stop sweep (inner#2537): a repeating job, every
 * `renewal_stop_sweep_seconds`, moves rounds with no receipt by their
 * deadline to needs reconciliation and mails each open alert the mail server
 * has not taken yet, then logs every line the sweep hands back.
 */

import { logger } from "@breatic/core";
import { sweepRenewalStops } from "@breatic/domain";

/** The queue the sweep's repeatable job runs on. */
export const ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE = "enterprise-renewal-stop-sweep";

/**
 * Run one sweep.
 * @returns Nothing once the sweep finished and its lines are logged.
 * @throws {Error} When the rows cannot be read or moved; the job fails and the next run starts over.
 */
export async function runEnterpriseRenewalStopSweep(): Promise<void> {
  for (const line of await sweepRenewalStops()) {
    logger[line.level](line.fields, line.event);
  }
}
