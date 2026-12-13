// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, getMiniToolsConfig, miniToolSettlementWakeSchema, miniToolSettlementDiscoverySchema } from "@breatic/core";
import * as taskRepo from "@domain/task/task.repo.js";
import * as upstreamStepRepo from "@domain/task/upstreamStep.repo.js";
import {
  miniToolConsumptionRecordSchema, miniToolSettlementClaimSchema, miniToolSettlementSchema,
  type MiniToolConsumptionRecord, type MiniToolSettlementClaim,
  type DueMiniToolSettlement, type DueMiniToolSettlementPage,
} from "@domain/mini-tool/consumption.types.js";
import { consumptionDueAt, nextSettlementDue } from "@domain/mini-tool/consumption-due.js";
import { stepKeyId } from "@domain/mini-tool/consumption.service.js";

const claimInputSchema = miniToolSettlementWakeSchema;
const deferInputSchema = z.strictObject({
  taskId: z.string().uuid(), claim: miniToolSettlementClaimSchema, lastError: z.string(),
  resumeAt: z.number().int().positive().optional(),
});
const wakeInputSchema = z.strictObject({ taskId: z.string(), jobId: z.string() });
const discoveryInputSchema = miniToolSettlementDiscoverySchema.extend({
  limit: z.number().int().positive().refine((limit) => Number.isSafeInteger(limit + 1)),
});

/**
 * Find durable periods missed by queue delivery, process restarts or expired leases.
 * @param input - A page size and the preceding unchanged SQL cursor.
 * @returns Due identities without claiming, querying upstream or modifying computation.
 * @throws {Error} When input validation or the database read fails.
 */
export async function listDueMiniToolSettlements(input: z.infer<typeof discoveryInputSchema>): Promise<DueMiniToolSettlementPage> {
  const request = discoveryInputSchema.parse(input);
  return taskRepo.listDueMiniToolSettlements(request.limit, request.cursor);
}

/**
 * The task's waiting settlement cycle, read after the commit that left it waiting so its caller can deliver it.
 * @param taskId - The mini-tool task.
 * @returns Its current waiting cycle and due time, or null when none waits.
 * @throws {Error} When the id is invalid or the database read fails.
 */
export async function waitingMiniToolSettlement(taskId: string): Promise<DueMiniToolSettlement | null> {
  return taskRepo.waitingMiniToolSettlement(z.uuid().parse(taskId));
}

/** Committed lookup ownership and one original expense, never a replacement quote. */
export interface ClaimedMiniToolSettlement {
  taskId: string;
  claim: MiniToolSettlementClaim;
  leaseUntil: string;
  parent: { status: string; consumptionSetComplete: boolean };
  nextConsumption: { stepId: string; consumption: MiniToolConsumptionRecord } | null;
  /**
   * The payer's media key row the next consumption's model calls went out on (its own model's in a lip-sync run), whose key
   * asks about what it paid; null on our keys.
   */
  keyId: string | null;
}

/**
 * Claim one due SQL cycle before any upstream query occurs.
 * @param input - The immutable task and the wake message's original version.
 * @returns Committed ownership, or null for an ignored wake or recovered expired cycle.
 * @throws {Error} When validated persistence or a database operation fails.
 */
export async function claimMiniToolSettlement(input: z.infer<typeof claimInputSchema>): Promise<ClaimedMiniToolSettlement | null> {
  const request = claimInputSchema.parse(input);
  return db.transaction(async (tx) => {
    const task = await taskRepo.lockMiniToolConsumptionTask(request.taskId, tx);
    if (!task || task.source !== "mini_tool" || task.billedAt !== null) return null;
    const parsed = miniToolSettlementSchema.safeParse(task.result.settlement);
    if (!parsed.success) return null;
    const previous = parsed.data;
    if (previous.version !== request.settlementVersion || previous.state === "idle" || previous.state === "settled") return null;
    const clock = await taskRepo.miniToolSettlementClock(task.id, getMiniToolsConfig().settlement, tx);
    if (previous.state === "checking") {
      if (!clock.leaseExpired) return null;
      await taskRepo.storeMiniToolSettlement(task.id, {
        ...previous, version: previous.version + 1, state: "waiting", nextAttemptAt: clock.now,
        leaseToken: null, leaseUntil: null, lastError: "lease-expired", wakeRequested: false,
      }, tx);
      return null;
    }
    if (!clock.waitingDue) return null;
    const steps = await upstreamStepRepo.listSteps(task.id, tx);
    // The unrecorded item due first; one whose lookup is not yet due is never looked up early (§11.4 lookup row).
    const now = Date.parse(clock.now);
    let nextConsumption: ClaimedMiniToolSettlement["nextConsumption"] = null;
    let nextEndpoint: string | null = null;
    let unrecorded = false;
    let dueAt = Infinity;
    for (const step of steps) {
      if (step.output.miniToolConsumption === undefined) continue;
      const consumption = miniToolConsumptionRecordSchema.parse(step.output.miniToolConsumption);
      if (consumption.state === "recorded") continue;
      unrecorded = true;
      const due = consumptionDueAt(consumption, now);
      if (due <= now && due < dueAt) { dueAt = due; nextConsumption = { stepId: step.id, consumption }; nextEndpoint = step.endpoint; }
    }
    if (unrecorded && nextConsumption === null) {
      const due = nextSettlementDue(steps, now);
      await taskRepo.storeMiniToolSettlement(task.id, { ...previous, version: previous.version + 1, nextAttemptAt: new Date(due.at!).toISOString() }, tx);
      return null;
    }
    const leaseToken = randomUUID();
    await taskRepo.storeMiniToolSettlement(task.id, {
      ...previous, state: "checking", leaseToken, leaseUntil: clock.leaseUntil,
    }, tx);
    return {
      taskId: task.id, claim: { version: previous.version, leaseToken }, leaseUntil: clock.leaseUntil,
      parent: { status: task.status, consumptionSetComplete: previous.consumptionSetComplete === true }, nextConsumption,
      keyId: nextEndpoint === null ? task.keyId : stepKeyId(task, nextEndpoint),
    };
  });
}

/**
 * End the current lookup's lease with the next read's time.
 * @param input - The original lease, a diagnostic for its pending result and, for a running attempt, its final check.
 * @returns Whether this still-current owner committed the next cycle.
 * @throws {Error} When validation or persistence fails.
 */
export async function deferMiniToolSettlement(input: z.infer<typeof deferInputSchema>): Promise<boolean> {
  const request = deferInputSchema.parse(input);
  return db.transaction(async (tx) => {
    const task = await taskRepo.lockMiniToolConsumptionTask(request.taskId, tx);
    if (!task || task.source !== "mini_tool" || task.billedAt !== null) return false;
    if (!await taskRepo.hasMiniToolSettlementLease(task.id, request.claim, tx)) return false;
    const previous = miniToolSettlementSchema.parse(task.result.settlement);
    const clock = await taskRepo.miniToolSettlementClock(task.id, getMiniToolsConfig().settlement, tx);
    // A completion message that arrived during the read makes the next read due now; a running attempt is read again at
    // its final check; otherwise the unrecorded consumption due first is read after retry_ms, a model step's pending cost
    // no earlier than its own next lookup (§11.4 lookup row).
    const due = nextSettlementDue(await upstreamStepRepo.listSteps(task.id, tx), Date.parse(clock.retryAt)).at;
    const nextAttemptAt = previous.wakeRequested === true ? clock.now
      : request.resumeAt !== undefined ? new Date(request.resumeAt).toISOString()
        : due === null ? clock.retryAt : new Date(due).toISOString();
    await taskRepo.storeMiniToolSettlement(task.id, {
      ...previous, version: previous.version + 1, state: "waiting", nextAttemptAt,
      leaseToken: null, leaseUntil: null, lastError: request.lastError, wakeRequested: false,
    }, tx);
    return true;
  });
}

/** The settlement cycle a woken settlement job claims. */
export interface WokenMiniToolSettlement { taskId: string; settlementVersion: number }

/**
 * Bring a run's settlement forward when a planned job's completion message names its next unrecorded read.
 * @param input - The message's waiter job id (a planned run's task id) and its objectId (the plan job id).
 * @param input.taskId - The waiter's job id.
 * @param input.jobId - The planned job the message is about.
 * @returns The new cycle to enqueue now, or null when the wake changes nothing or only marks a held lease.
 * @throws {Error} When the database read or write fails.
 */
export async function wakeMiniToolSettlement(input: z.infer<typeof wakeInputSchema>): Promise<WokenMiniToolSettlement | null> {
  const request = wakeInputSchema.parse(input);
  if (!z.uuid().safeParse(request.taskId).success) return null;
  return db.transaction(async (tx) => {
    const task = await taskRepo.lockMiniToolConsumptionTask(request.taskId, tx);
    if (!task || task.source !== "mini_tool" || task.billedAt !== null) return null;
    const parsed = miniToolSettlementSchema.safeParse(task.result.settlement);
    if (!parsed.success) return null;
    const previous = parsed.data;
    if (previous.state !== "waiting" && previous.state !== "checking") return null;
    // Only the next read in step order, the one the settlement reads first, is brought forward.
    let next: MiniToolConsumptionRecord | null = null;
    for (const step of await upstreamStepRepo.listSteps(task.id, tx)) {
      if (step.output.miniToolConsumption === undefined) continue;
      const consumption = miniToolConsumptionRecordSchema.parse(step.output.miniToolConsumption);
      if (consumption.state === "recorded") continue;
      next = consumption;
      break;
    }
    if (next === null || next.identity.kind !== "container" || next.identity.jobId !== request.jobId) return null;
    if (previous.state === "checking") {
      if (previous.wakeRequested !== true) await taskRepo.storeMiniToolSettlement(task.id, { ...previous, wakeRequested: true }, tx);
      return null;
    }
    const clock = await taskRepo.miniToolSettlementClock(task.id, getMiniToolsConfig().settlement, tx);
    if (clock.waitingDue) return null;
    const version = previous.version + 1;
    await taskRepo.storeMiniToolSettlement(task.id, { ...previous, version, nextAttemptAt: clock.now }, tx);
    return { taskId: task.id, settlementVersion: version };
  });
}
