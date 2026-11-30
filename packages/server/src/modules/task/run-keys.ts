// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which keys a media run is accepted on (inner#1953), settled once when the server accepts the submission: the media
 * on the upstream the Studio's payer pointed the model at while that key is live, the prompt rewrite inside the run
 * on the payer's OpenRouter key when it has one; our keys otherwise. The task records the key rows by id, never a key.
 * What an account's key pays for is neither held nor checked against the Studio's credits.
 */

import { resolveKeys, runCallsLlm, type ResolvedKeys } from "@breatic/domain";
import type { KeySet, Route } from "@breatic/provider";

/** The keys a media run goes out on. */
export interface RunKeys {
  /** The media's keys and route. */
  media: ResolvedKeys;
  /** The keys of the run's language-model step; null when the run has none. */
  llm: ResolvedKeys | null;
}

/** The key rows a task records. */
export interface TaskKeyRows {
  keyId: string | null;
  llmKeyId: string | null;
}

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
 * The account's key set a call is handed, or undefined on our keys, which provider uses when handed none.
 * @param resolved - The keys as resolved.
 * @returns The payer's key set, or undefined.
 */
export function accountKeys(resolved: ResolvedKeys): KeySet | undefined {
  return resolved.keyId === null ? undefined : resolved.keys;
}

/**
 * The route a run takes: the upstream the payer chose when its key pays, the one asked for otherwise.
 * @param keys - The run's keys.
 * @param asked - The route the submission named, if any.
 * @returns The route, or undefined for the weights.
 */
export function runRoute(keys: RunKeys, asked: Route | undefined): Route | undefined {
  return keys.media.keyId === null ? asked : keys.media.route;
}

/**
 * The key rows a task records for its keys.
 * @param keys - The run's keys.
 * @returns The media's row and the language-model step's, null on our keys.
 */
export function taskKeyRows(keys: RunKeys): TaskKeyRows {
  return { keyId: keys.media.keyId, llmKeyId: keys.llm?.keyId ?? null };
}

/**
 * What a run is held for: its estimate on our keys, or when it carries no keys; nothing on the payer's.
 * @param keys - The run's keys; null or undefined when it carries none.
 * @param estimate - The run's estimate.
 * @returns The credits to hold, or null to hold nothing.
 */
export async function creditsToHold(keys: RunKeys | null | undefined, estimate: () => Promise<number>): Promise<number | null> {
  return keys === null || keys === undefined || keys.media.keyId === null ? estimate() : null;
}
