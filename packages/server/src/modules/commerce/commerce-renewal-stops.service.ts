// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The billing service's receipt for one round of stopping a converted
 * account's self-service renewal (inner#2537 §5.3), answered once per round.
 * A receipt changes only the renewal stop, never the enterprise agreement,
 * the tier or anything bought afterwards.
 */

import { fingerprint, type RenewalStopReceipt } from "@breatic/core";
import { applyRenewalStopReceipt } from "@breatic/domain";
import { answerOnce } from "@server/modules/commerce/commerce-request.service.js";
import type { StoredAnswer } from "@server/modules/commerce/commerce-request.repo.js";

const ROUTE = "/internal/v1/commerce/enterprise-renewal-stops/:conversionKey/attempts/:attempt";

/**
 * Apply one round's receipt once.
 * @param conversionKey - The conversion.
 * @param attempt - The round it reports.
 * @param receipt - The receipt.
 * @returns 200 `{ applied: true }`, or `{ applied: false, reason }` for an older round or an unknown conversion; 422 for a reused round.
 * @throws {Error} When the database fails; nothing is stored, so the redelivery applies it.
 */
export async function receiveRenewalStopReceipt(conversionKey: string, attempt: number, receipt: RenewalStopReceipt): Promise<StoredAnswer> {
  return await answerOnce(
    { key: `renewal-stop:${conversionKey}:${attempt}`, kind: "renewal_stop_receipt", hash: fingerprint("PUT", ROUTE, `${conversionKey}:${attempt}`, receipt) },
    async (tx) => {
      const answer = await applyRenewalStopReceipt(conversionKey, attempt, receipt, tx);
      return { status: answer.applied ? "applied" : "refused", httpStatus: 200, body: answer };
    },
  );
}
