// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which keys a media run goes out on (inner#1953), settled once when it is accepted: the payer's key set and route while
 * its key pays, our keys otherwise. The server's run routes and a planned video run's admission (inner#2048 execution
 * design §12.4) share these. The task records the key rows by id, never a key.
 */

import type { KeySet, Route } from "@breatic/provider";
import type { ResolvedKeys } from "@domain/provider/provider-keys.js";

/** The keys a media run goes out on. */
export interface RunKeys {
  /** The media's keys and route. */
  media: ResolvedKeys;
  /** The keys of the run's language-model step; null when the run has none. */
  llm: ResolvedKeys | null;
  /** True when that step is charged on our keys (a description); a prompt rewrite never is. */
  llmCharged: boolean;
}

/** The key rows a task records. */
export interface TaskKeyRows {
  keyId: string | null;
  llmKeyId: string | null;
}

/**
 * The account's key set a call is handed, or undefined on our keys, which provider uses when handed none.
 * @param resolved - The keys as resolved.
 * @returns The payer's key set, or undefined.
 * @throws {never} Never.
 */
export function accountKeys(resolved: ResolvedKeys): KeySet | undefined {
  return resolved.keyId === null ? undefined : resolved.keys;
}

/**
 * The route a run takes: the upstream the payer chose when its key pays, the one asked for otherwise.
 * @param keys - The run's keys.
 * @param asked - The route the submission named, if any.
 * @returns The route, or undefined for the weights.
 * @throws {never} Never.
 */
export function runRoute(keys: RunKeys, asked: Route | undefined): Route | undefined {
  return keys.media.keyId === null ? asked : keys.media.route;
}

/**
 * The key rows a task records for its keys.
 * @param keys - The run's keys.
 * @returns The media's row and the language-model step's, null on our keys.
 * @throws {never} Never.
 */
export function taskKeyRows(keys: RunKeys): TaskKeyRows {
  return { keyId: keys.media.keyId, llmKeyId: keys.llm?.keyId ?? null };
}
