// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which keys a media run is accepted on, and what it holds for them (inner#1953): the media on the upstream the
 * Studio's payer pointed the model at while that key is live, a language-model step inside the run on the payer's
 * OpenRouter key when it has one; our keys otherwise. What an account's key pays for is neither held nor checked
 * against the Studio's credits.
 */

import { HoldRefused, SpendCapReachedError } from "@breatic/core";
import { serializeCreditMicro } from "@breatic/shared";
import { resolveKeys, runCallsLlm, runDescribesInput } from "@domain/provider/provider-keys.js";
import { judgeBalanceAdmission } from "@domain/credit/creditHold.service.js";
import { SMALLEST_CREDIT } from "@domain/credit/credit-math.js";
import type { RunKeys } from "@domain/provider/run-keys.js";

/**
 * The keys a media run of a Project goes out on.
 * @param projectId - The Project; its Studio's payer supplies the keys.
 * @param model - The catalog model.
 * @param params - The run's params, in our names.
 * @returns The media's keys and the language-model step's, if the run has one.
 * @throws {ProviderKeySealBroken} When the payer's sealed key cannot be opened here.
 */
export async function mediaRunKeys(projectId: string, model: string, params: Readonly<Record<string, unknown>>): Promise<RunKeys> {
  const media = await resolveKeys({ projectId }, { kind: "media", model });
  const llm = runCallsLlm(model, params) ? await resolveKeys({ projectId }, { kind: "llm" }) : null;
  return { media, llm, llmCharged: runDescribesInput(model, params) };
}

/**
 * What a run is held for: its estimate on our keys, or when it carries no keys; nothing on the payer's, where a charged
 * language-model step on our keys only needs a balance above zero, as every charged language-model call does.
 * @param keys - The run's keys; null or undefined when it carries none.
 * @param projectId - The Project; its Studio pays.
 * @param userId - Who submits it.
 * @param estimate - The run's estimate.
 * @returns The credits to hold, or null to hold nothing.
 * @throws {SpendCapReachedError} 402 when the caller or the Studio has spent its monthly limit.
 * @throws {HoldRefused} When a charged language-model step on our keys meets a balance at zero; the application
 *   explains it.
 */
export async function creditsToHold(keys: RunKeys | null | undefined, projectId: string, userId: string, estimate: () => Promise<number>): Promise<number | null> {
  if (keys === null || keys === undefined || keys.media.keyId === null) return estimate();
  if (keys.llmCharged && keys.llm?.keyId === null) {
    const refusal = await judgeBalanceAdmission(projectId, userId, SMALLEST_CREDIT);
    if (refusal?.reason === "spend_cap") throw new SpendCapReachedError(refusal.cap);
    if (refusal?.reason === "no_credits") {
      throw new HoldRefused(userId, SMALLEST_CREDIT, { studioId: refusal.studioId, spendable: refusal.spendable, held: serializeCreditMicro(0n), available: refusal.spendable });
    }
  }
  return null;
}
