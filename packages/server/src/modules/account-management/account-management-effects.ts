// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { getRedis, INITIAL_ACCOUNT_EFFECT_PROGRESS, logger, requestAccountConsumerFreeze, revokeSessionsBefore, type AccountFreezeControl, type AccountEffectsProgress } from "@breatic/core";
import { runningSlotService } from "@breatic/domain";
import { discardAccountAgentQueuesBefore } from "@server/agent/account-queue-effects.js";

/**
 * Observe effects of an already committed decision without changing that decision.
 * @param control - The original idempotency key, actor and exclusive cutoff.
 * @returns Only stages actually confirmed by this attempt; replay can advance them.
 */
export async function runAccountFreezeEffects(control: AccountFreezeControl): Promise<{ status: "pending" | "completed"; progress: AccountEffectsProgress }> {
  const progress: AccountEffectsProgress = { ...INITIAL_ACCOUNT_EFFECT_PROGRESS };
  const target = { userId: control.userId, cutoffVersion: control.cutoffVersion };

  /**
   * Keep a dependency failure from skipping the other independent stop boundaries.
   * @param stage - The observed owner stage.
   * @param action - The actual confirmation, never an inferred completion.
   * @returns Whether that stage was confirmed.
   */
  async function observe(stage: string, action: () => Promise<boolean>): Promise<boolean> {
    try { return await action(); }
    catch (error) {
      logger.error({ err: error, ...control, stage }, "account_freeze_effect_failed");
      return false;
    }
  }

  progress.sessions = await observe("sessions", async () => {
    const result = await revokeSessionsBefore(getRedis(), control.userId, control.cutoffVersion);
    if (result.signalFailure !== undefined) throw result.signalFailure;
    return true;
  });
  const tasks = await observe("tasks", async () => {
    const result = await runningSlotService.cancelAccountTasksBefore(target);
    for (const error of result.publishFailures) logger.error({ err: error, ...control, stage: "tasks" }, "account_freeze_effect_failed");
    return result.completed && result.publishFailures.length === 0;
  });
  const timeline = await observe("timeline", async () => {
    const result = await runningSlotService.cancelAccountTimelineBefore(target);
    for (const error of result.publishFailures) logger.error({ err: error, ...control, stage: "timeline" }, "account_freeze_effect_failed");
    return result.completed && result.publishFailures.length === 0;
  });
  progress.tasks = tasks && timeline;
  const queues = await observe("agent_queues", async () => {
    await discardAccountAgentQueuesBefore(control.userId, control.cutoffVersion);
    return true;
  });
  progress.connections = await observe("consumer_ack", async () => (await requestAccountConsumerFreeze(control)).status === "completed");
  progress.agent = queues && progress.connections;
  return { status: Object.values(progress).every(Boolean) ? "completed" : "pending", progress };
}
