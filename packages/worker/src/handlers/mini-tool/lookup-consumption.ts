// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { env, logger } from "@breatic/core";
import { containerCostUsd, miniToolConsumptionRecordSchema, type MiniToolConsumptionLookup, type MiniToolConsumptionLookupInput,
  type MiniToolConsumptionRecord } from "@breatic/domain";
import type { Cost } from "@breatic/provider";
import { miniToolPlanJobRequestSchema, readMiniToolPlanJob, type MiniToolPlanJobRequest, type UntilDeadline } from "@breatic/shared";
import { liveKeys, lookUp, payerOf, unanswered, type WaitingCost } from "@worker/handlers/cost-wait.js";
import { planReportingEnd } from "@worker/handlers/mini-tool/advance-plan-job.js";
import { resumeAtFor } from "@worker/handlers/final-check.js";

export type { MiniToolConsumptionLookup, MiniToolConsumptionLookupInput } from "@breatic/domain";

/**
 * Ask provider again about each cost a model step waits on (inner#1306 execution design §11.4 lookup row; inner#2048 §12.4
 * cost follow-up), as a canvas generation's wait does (`cost-wait.ts`): each cost not yet answered once, in order, with
 * the keys of whoever paid it; one the payer's key paid is asked with the task's key row read when asked, and is `KEY_GONE`
 * once that row is gone, so the lookup always ends and the settlement records it.
 * @param consumption - The step's pending consumption.
 * @param lastAttempt - Whether no later lookup follows.
 * @param keyId - The task's media key row; null on our keys.
 * @returns Each waiting cost's answer, in order.
 * @throws {Error} When a lookup on our keys fails; the settlement defers and asks again.
 */
async function lookupModelStep(consumption: MiniToolConsumptionRecord, lastAttempt: boolean, keyId: string | null): Promise<MiniToolConsumptionLookup> {
  const waiting = (consumption.waiting ?? []) as WaitingCost[];
  // The key row is read only when a cost it paid is still unanswered (§12.4 worker pickup, as `keysWhenAsked`).
  const asks = waiting.some((entry) => unanswered(entry) && payerOf(entry.cost, entry.lookup) === "account");
  const media = keyId === null || !asks ? undefined : await liveKeys(keyId);
  const found = await lookUp(waiting, lastAttempt, media === undefined ? {} : { media });
  const costs: Cost[] = found.map((entry) => entry.cost!);
  for (const cost of costs) {
    if (cost.state === "missing") logger.warn({ ctx: { consumptionKey: consumption.consumptionKey, reason: cost.reason } }, "cost_unavailable");
  }
  return { state: "looked_up", costs };
}

/**
 * Record an attempt the user is not charged for because its usage cannot be billed, and log why.
 * @param plan - The attempt's request.
 * @param reason - Why its usage cannot be billed.
 * @returns A known zero naming the reason.
 * @throws {never} Never.
 */
function zeroed(plan: MiniToolPlanJobRequest, reason: "report_window_closed" | "amount_invalid"): MiniToolConsumptionLookup {
  logger.error({ ctx: { jobId: plan.jobId, containerClass: plan.containerClass, reason } }, "mini_tool_consumption_unbilled");
  return { state: "known", costUsd: 0, costSource: "computed", raw: { reason } };
}

/**
 * Read one original upstream identity without submitting or changing computation.
 * @param input - The durable consumption and any original planned request.
 * @param bound - This read's lifetime, independent of the completed computation deadline.
 * @returns The actual expense, zero for an attempt that never ran, ran past its reporting window or reported an invalid
 * amount, or pending while it runs inside the window.
 * @throws {Error} When configuration, identity, transport or report validation fails.
 */
export async function lookupMiniToolConsumption(input: MiniToolConsumptionLookupInput, bound: UntilDeadline): Promise<MiniToolConsumptionLookup> {
  const consumption = miniToolConsumptionRecordSchema.parse(input.consumption);
  if (consumption.state !== "pending") {
    return { state: "known", costUsd: consumption.costUsd!, costSource: "computed", raw: consumption.raw };
  }
  const identity = consumption.identity;
  if (identity.kind === "provider") return lookupModelStep(consumption, input.lastAttempt === true, input.keyId ?? null);
  const plan = miniToolPlanJobRequestSchema.parse(input.plan);
  if (plan.jobId !== identity.jobId || plan.containerClass !== identity.containerClass) {
    throw new Error("Consumption identity differs from its original container request");
  }
  const report = await readMiniToolPlanJob(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, plan, bound);
  // Ingest turns a submit after the job's deadline into a failed record, so a job it does not hold once the reporting window
  // (advanceMiniToolPlanJob's) has closed was never submitted: an attempt that never ran costs the user nothing.
  const now = Date.now();
  const reportingEnd = planReportingEnd(plan.deadlineAt);
  if (report === null && now >= reportingEnd) return { state: "known", costUsd: 0, costSource: "computed", raw: null };
  if (report === null || report.state === "starting" || report.state === "running") {
    // An attempt still running when its window closed reports no usage we can bill; the settlement logs it.
    if (now >= reportingEnd) return zeroed(plan, "report_window_closed");
    return { state: "pending", reason: "container-report-pending", resumeAt: resumeAtFor(reportingEnd, now) };
  }
  // An ended attempt with no usage had a container that never started or vanished without measuring itself: the
  // failure is ours, so it costs the user nothing. Missing CPU time alone is priced from the provisioned vCPU.
  if (report.usage === null) return { state: "known", costUsd: 0, costSource: "computed", raw: report };
  const policy = consumption.containerPricing!;
  const costUsd = containerCostUsd(report.usage, policy.size, policy.prices);
  if (!Number.isFinite(costUsd) || costUsd < 0) return zeroed(plan, "amount_invalid");
  return { state: "known", costUsd, costSource: "computed", raw: report };
}
