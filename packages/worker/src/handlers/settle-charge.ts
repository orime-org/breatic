// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Settle a charge request and log what on-call needs from it (inner#1617).
 * Every worker path that settles a recorded request by id goes through here:
 * a completed task, a Timeline execution and the sweep. A looked-up model call
 * settles through `chargeOnce` and logs on its own.
 */

import { logger } from "@breatic/core";
import { creditLotService, shortfallLine } from "@breatic/domain";

/** What every line about a stuck charge carries: who is charged, how much, and what the delivery was. */
export type SettleLogContext = { userId: string; amount: number | string } & Record<string, unknown>;

/**
 * Settle a request; never throws. A settlement that fails is already counted
 * on the request by the credit engine and stays pending for the sweep.
 * @param requestId - The request.
 * @param context - Who and what the charge is for, logged with every line.
 */
export async function settleChargeLogged(requestId: string, context: SettleLogContext): Promise<void> {
  try {
    const short = shortfallLine(await creditLotService.settleCharge(requestId));
    if (short !== null) logger[short.level]({ ...context, requestId, ...short.fields }, short.message);
  } catch (err) {
    logger.error({ ...context, err, requestId }, "credit_charge_settle_failed");
  }
}
