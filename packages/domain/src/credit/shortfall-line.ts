// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a charge that came up short is logged (inner#1444). A Studio running
 * out of credits is business as usual: the charge wrote what is missing as
 * the Studio's debt. A charge with no Studio left to owe it wrote no debt,
 * and only a person can settle that.
 */

import { parseCreditDecimal } from "@breatic/shared";
import type { ChargeOutcome } from "@domain/credit/creditLot.service.js";

/** One log line about a shortfall: its level, its fields and its message. */
export interface ShortfallLine {
  level: "warn" | "error";
  fields: Pick<ChargeOutcome, "studioId" | "charged" | "shortfall">;
  message: string;
}

/**
 * The line to log for a charge, if it came up short. The error monitor is
 * sent errors only, so a debt the ledger already holds stays out of it.
 * @param outcome - What the charge did; null when it was settled before.
 * @returns The line, or null when there is nothing to say.
 */
export function shortfallLine(outcome: ChargeOutcome | null): ShortfallLine | null {
  if (outcome === null || parseCreditDecimal(outcome.shortfall) <= 0n) return null;
  const { studioId, charged, shortfall } = outcome;
  return {
    fields: { studioId, charged, shortfall },
    ...(studioId === null
      ? { level: "error", message: "CREDIT_SHORTFALL_AFTER_COMPLETION — manual reconciliation required" }
      : { level: "warn", message: "CREDIT_SHORTFALL_AFTER_COMPLETION — recorded as the studio's debt" }),
  };
}
