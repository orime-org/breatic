// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which keys a media run is accepted on, and what it holds for them (inner#1953): the media on the upstream the
 * Studio's payer pointed the model at while that key is live, the prompt rewrite inside the run on the payer's
 * OpenRouter key when it has one; our keys otherwise. What an account's key pays for is neither held nor checked
 * against the Studio's credits.
 */

import { resolveKeys, runCallsLlm } from "@domain/provider/provider-keys.js";
import type { RunKeys } from "@domain/provider/run-keys.js";

/**
 * The keys a media run of a Project goes out on.
 * @param projectId - The Project; its Studio's payer supplies the keys.
 * @param model - The catalog model.
 * @returns The media's keys and the language-model step's, if the run has one.
 * @throws {ProviderKeySealBroken} When the payer's sealed key cannot be opened here.
 */
export async function mediaRunKeys(projectId: string, model: string): Promise<RunKeys> {
  const media = await resolveKeys({ projectId }, { kind: "media", model });
  const llm = runCallsLlm(model) ? await resolveKeys({ projectId }, { kind: "llm" }) : null;
  return { media, llm };
}

/**
 * What a run is held for: its estimate on our keys, or when it carries no keys; nothing on the payer's.
 * @param keys - The run's keys; null or undefined when it carries none.
 * @param estimate - The run's estimate.
 * @returns The credits to hold, or null to hold nothing.
 * @throws {Error} When the estimate cannot be read.
 */
export async function creditsToHold(keys: RunKeys | null | undefined, estimate: () => Promise<number>): Promise<number | null> {
  return keys === null || keys === undefined || keys.media.keyId === null ? estimate() : null;
}
