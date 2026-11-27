// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the worker service's pull loop and each server process's inbox share
 * (inner#2072 design 4.2): the ingest Worker's pull and acknowledge routes, what
 * `/healthz` shows about a pull, and the pause between pulls that a stop cuts
 * short.
 */

import { setTimeout as sleep } from "node:timers/promises";

import type { CompletionAckRequest, CompletionPullRequest, LeasedCompletion } from "@breatic/shared";

/** The ingest Worker's pull and acknowledge routes. */
export interface CompletionClient {
  pull(request: CompletionPullRequest, signal?: AbortSignal): Promise<{ messages: LeasedCompletion[] }>;
  ack(request: CompletionAckRequest): Promise<void>;
}

/** What `/healthz` shows about a pull. */
export interface CompletionPullInfo {
  last_success_at: number | null;
  last_error: string | null;
}

/**
 * Wait, unless stopped first.
 * @param ms - How long.
 * @param signal - The stop signal.
 * @returns Nothing, once either happens.
 * @throws {Error} What the timer threw for any reason other than the stop.
 */
export async function pauseUntilStopped(ms: number, signal: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal }).catch((err: unknown) => {
    if (!signal.aborted) throw err;
  });
}
