// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { ACCOUNT_FROZEN_STOP } from "@server/agent/account-run-access.js";
import { runAfterReply } from "@server/utils/after-reply.js";

/** The original grant's identity and lifetime, kept with its service-owned work. */
export interface AcceptedUpload {
  readonly projectId: string;
  readonly userId: string;
  readonly uploadId: string;
  readonly deadlineAt: number;
}

/**
 * Track SQL admission before it starts, until accepted work takes over or admission fails.
 * @param identity - The original actor and Project, without an uncommitted upload id.
 * @param start - The original admission attempt.
 * @returns Its result and the handoff called once accepted work is tracked or refusal is handled.
 */
export function trackUploadAdmission<T>(identity: Pick<AcceptedUpload, "projectId" | "userId">, start: () => Promise<T>): { result: Promise<T>; handOff: () => void } {
  let handOff!: () => void;
  const transferred = new Promise<void>((resolve) => { handOff = resolve; });
  const result = Promise.resolve().then(start);
  runAfterReply({ task: "agent_upload_admission", ...identity }, async () => {
    // The caller reports its original refusal. This stage owns shutdown
    // tracking, not a second failure classification or an accepted marker.
    await result.catch(() => undefined);
    await transferred;
  });
  return { result, handOff };
}

/**
 * Let account freeze end Agent waiting while the original accepted upload settles.
 * @param identity - The original grant and its unchanged deadline.
 * @param signal - The Agent's first stop cause.
 * @param work - The original completion wait and registration, using its own stop signal.
 * @returns The Agent-visible result, or its stop before the independent work finishes.
 */
export function awaitAcceptedUpload<T>(identity: AcceptedUpload, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const uploading = new AbortController();
  let ended = false;
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const answer = new Promise<T>((done, failed) => { resolve = done; reject = failed; });

  /** Preserve ordinary cancellation; only account freeze detaches the Agent. */
  const stopped = (): void => {
    if (signal?.reason === ACCOUNT_FROZEN_STOP) {
      if (!ended) { ended = true; reject(ACCOUNT_FROZEN_STOP); }
    } else uploading.abort(signal?.reason);
  };
  signal?.addEventListener("abort", stopped, { once: true });
  if (signal?.aborted === true) stopped();

  runAfterReply({ task: "accepted_upload", ...identity }, async () => {
    try {
      const saved = await work(uploading.signal);
      if (!ended) { ended = true; resolve(saved); }
    } catch (error) {
      if (!ended) { ended = true; reject(error); }
      else throw error;
    } finally {
      signal?.removeEventListener("abort", stopped);
    }
  });
  return answer;
}
