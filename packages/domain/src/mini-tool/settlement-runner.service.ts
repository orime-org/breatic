// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { miniToolPlanJobRequestSchema, redactErrorText } from "@breatic/shared";
import type { MiniToolSettlementWake } from "@breatic/core";
import { miniToolConsumptionLookupSchema, type DueMiniToolSettlement, type MiniToolConsumptionLookup, type MiniToolConsumptionLookupInput } from "@domain/mini-tool/consumption.types.js";
import { settleMiniToolCharge, type MiniToolChargeResult } from "@domain/mini-tool/settlement.service.js";
import { claimMiniToolSettlement, deferMiniToolSettlement } from "@domain/mini-tool/settlement-lookup.service.js";
import { confirmMiniToolConsumption, recordMiniToolConsumption } from "@domain/mini-tool/consumption.service.js";
import { lastMiniToolConsumptionLookup, recordMiniToolConsumptionLookup } from "@domain/mini-tool/model-step.service.js";
import * as taskRepo from "@domain/task/task.repo.js";
import * as upstreamStepRepo from "@domain/task/upstreamStep.repo.js";

/** A committed cycle's current wake, independent charge result and application diagnostic. */
export interface MiniToolSettlementRunResult {
  nextWake: DueMiniToolSettlement | null;
  charge: MiniToolChargeResult | null;
  failure?: unknown;
}

/** One external read outside any SQL transaction, supplied by the worker application. */
export type MiniToolSettlementLookup = (input: MiniToolConsumptionLookupInput) => Promise<MiniToolConsumptionLookup>;
/** Queue delivery carries only the original task and current SQL cycle. */
export type { MiniToolSettlementWake } from "@breatic/core";

/**
 * Resume one durable expense or final charge under its own committed SQL lease.
 * @param input - The wake's immutable task and settlement version.
 * @param lookup - Original-identity lookup, with no ability to submit media work.
 * @returns The next current waiting identity and any independently committed charge.
 * @throws {Error} When validation or persistence prevents durable recovery.
 */
export async function runMiniToolSettlement(input: MiniToolSettlementWake, lookup: MiniToolSettlementLookup): Promise<MiniToolSettlementRunResult> {
  const owned = await claimMiniToolSettlement(input);
  let charge: MiniToolChargeResult | null = null;
  let failed = false;
  let failure: unknown;
  if (owned !== null) {
    try {
      const next = owned.nextConsumption;
      if (next === null) {
        charge = await settleMiniToolCharge(input.taskId);
        if (charge.state === "pending") await deferMiniToolSettlement({ taskId: input.taskId, claim: owned.claim, lastError: "parent-consumption-incomplete" });
      } else {
        const scope = { taskId: input.taskId, stepId: next.stepId, identity: next.consumption.identity, claim: owned.claim };
        let canRecord = next.consumption.state === "known";
        if (next.consumption.state === "pending" && next.consumption.identity.kind === "provider") {
          // A model step's waiting costs, asked once each; the last lookup the wait allows answers known or missing.
          const answer = miniToolConsumptionLookupSchema.parse(await lookup({ consumption: next.consumption, lastAttempt: lastMiniToolConsumptionLookup(next.consumption, Date.now()), keyId: owned.keyId }));
          if (answer.state !== "looked_up") throw new Error("A model step's lookup answers its waiting costs");
          const written = await recordMiniToolConsumptionLookup({ taskId: input.taskId, stepId: next.stepId, claim: owned.claim, costs: answer.costs });
          canRecord = written.state === "known";
        } else if (next.consumption.state === "pending") {
          const step = (await upstreamStepRepo.listSteps(input.taskId)).find((candidate) => candidate.id === next.stepId);
          let answer: MiniToolConsumptionLookup;
          try {
            const request: MiniToolConsumptionLookupInput = { consumption: next.consumption, plan: miniToolPlanJobRequestSchema.parse(step?.output.miniToolPlanJob) };
            // claimMiniToolSettlement committed its own short transaction before this external read.
            answer = miniToolConsumptionLookupSchema.parse(await lookup(request));
            if (answer.state === "looked_up") throw new Error("A container job's lookup answers its report");
          } catch (err) {
            // A read that failed after the transport's three sends, or answered outside its contract, is not read again:
            // the attempt is recorded at zero and the error goes to the caller's log.
            failed = true; failure = err;
            answer = { state: "known", costUsd: 0, costSource: "computed", raw: { reason: "lookup_failed" } };
          }
          if (answer.state === "pending") {
            await deferMiniToolSettlement({ taskId: input.taskId, claim: owned.claim, lastError: answer.reason, ...(answer.resumeAt === undefined ? {} : { resumeAt: answer.resumeAt }) });
          } else {
            await confirmMiniToolConsumption({ ...scope, costUsd: answer.costUsd, costSource: answer.costSource, raw: answer.raw });
            canRecord = true;
          }
        }
        if (canRecord) await recordMiniToolConsumption(scope);
      }
    } catch (err) {
      // A database error keeps the consumption for the next cycle after retry_ms.
      failed = true; failure = err;
      try {
        // Kept on the task's result, which its user reads: redacted while it is still an error (inner#2244).
        await deferMiniToolSettlement({ taskId: input.taskId, claim: owned.claim, lastError: redactErrorText(err) });
      } catch (deferError) {
        throw new AggregateError([err, deferError], "Mini-tool expense recovery could not persist its retry");
      }
    }
  }
  return { charge, nextWake: await taskRepo.waitingMiniToolSettlement(input.taskId), ...(failed ? { failure } : {}) };
}
