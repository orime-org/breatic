// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which keys a media run is accepted on and what it holds for them (inner#1953), as domain settles them, with a balance
 * refusal turned into the sentence a request is answered with.
 */

import { creditsToHold as heldFor, type RunKeys } from "@breatic/domain";
import { explainHoldRefusal } from "@server/modules/credit/credit-precheck.service.js";

export { accountKeys, mediaRunKeys, runRoute, taskKeyRows, type RunKeys, type TaskKeyRows } from "@breatic/domain";

/**
 * What a run is held for: its estimate on our keys, or when it carries no keys; nothing on the payer's, where a charged
 * language-model step on our keys only needs a balance above zero.
 * @param keys - The run's keys; null or undefined when it carries none.
 * @param projectId - The Project; its Studio pays.
 * @param userId - Who submits it.
 * @param estimate - The run's estimate.
 * @returns The credits to hold, or null to hold nothing.
 * @throws {AppError} 402 when a charged language-model step on our keys meets a balance at zero or a spend limit.
 */
export async function creditsToHold(keys: RunKeys | null | undefined, projectId: string, userId: string, estimate: () => Promise<number>): Promise<number | null> {
  try {
    return await heldFor(keys, projectId, userId, estimate);
  } catch (err) {
    throw await explainHoldRefusal(err);
  }
}
