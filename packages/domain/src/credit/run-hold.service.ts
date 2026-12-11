// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Holding a run's estimate (inner#1611), for every run that holds: a canvas generation, a run step, a mini-tool run,
 * a 3D generation. One place settles the estimate, names its budget and tells a refusal's cause, so a held run and
 * the sentence that refuses one read the same figure.
 */

import { env, getNodeTaskConfig, HoldRefused, SpendCapReachedError } from "@breatic/core";
import type { DbTx } from "@breatic/core";
import { ceilToCreditCent, parseCreditDecimal, quantizeQuotedCredits, type CreditDecimal } from "@breatic/shared";
import { reserveCredits } from "@domain/credit/creditHold.service.js";

/**
 * Hold a run's estimate for the task budget, the longest a run may go on (two hours, `default_budget_ms`), so a run
 * still working is still counted; inside `outer` when given. The estimate is settled to whole hundredths once, here, so
 * the hold and the refusal's choice of cause read the same figure (inner#1666). Every run that holds goes through here.
 * @param request - The run.
 * @param request.projectId - Its project; its studio pays.
 * @param request.userId - Who runs it.
 * @param request.referenceId - Its task id, which the worker releases or charges by.
 * @param request.required - Its estimate.
 * @param outer - The caller's transaction, when the hold must commit or roll back with the row it admits.
 * @throws {SpendCapReachedError} When a monthly spend limit cannot take the estimate.
 * @throws {HoldRefused} When the studio cannot cover it.
 * @throws {RangeError} When the estimate is negative or not a number.
 */
export async function holdRun(request: { projectId: string; userId: string; referenceId: string; required: number }, outer?: DbTx): Promise<void> {
  if (!env.CHARGING_ENABLED) return;
  const amount = ceilToCreditCent(request.required);
  const outcome = await reserveCredits({
    projectId: request.projectId,
    actorUserId: request.userId,
    referenceId: request.referenceId,
    amount,
    ttlMs: getNodeTaskConfig().default_budget_ms,
  }, outer);
  if (outcome.ok) return;
  if (outcome.cap !== undefined) throw new SpendCapReachedError(outcome.cap);
  throw new HoldRefused(request.userId, amount, outcome);
}

/** Why a studio could not hold a run: it owes, its running work holds what the run needs, or it is short. */
export type HoldRefusalCause = "in_debt" | "held" | "short";

/**
 * The cause a refused hold is told as. A studio that owes is named before anything else; holds are named only when
 * the balance would cover the run without them, since waiting frees credits only when running work fails or costs
 * less than it held.
 * @param figures - The studio's position when it was refused.
 * @param figures.spendable - Its designated lots less its debt.
 * @param figures.held - What its running work holds.
 * @param required - The run's settled estimate.
 * @returns The cause.
 * @throws {never} Never.
 */
export function holdRefusalCause(figures: { spendable: CreditDecimal; held: CreditDecimal }, required: number): HoldRefusalCause {
  if (parseCreditDecimal(figures.spendable) < 0n) return "in_debt";
  if (parseCreditDecimal(figures.held) > 0n && parseCreditDecimal(figures.spendable) >= quantizeQuotedCredits(required)) return "held";
  return "short";
}
