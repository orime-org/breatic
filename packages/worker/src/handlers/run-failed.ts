// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A model run provider answered failed, and what the task row and the node hold about it. A canvas model run throws it
 * when no upstream can take the run (`dispatch.ts`); the voice-samples maintenance run throws it with what its billed
 * answers cost (`media-run.ts`).
 */

import { encodeTaskFailure } from "@breatic/shared";
import { NoUpstreamAvailable, UpstreamTaskFailed, type Cost } from "@breatic/provider";

/**
 * What the task row and the node hold about a failed run: an upstream's failure as it read before provider, its own
 * words after the upstream's name; a model none of whose upstreams has its key, or a run every upstream here with its
 * key refused for its input (#1521), as a code each viewer reads in their own language, naming the model and the
 * variables or the limit; anything else in provider's words.
 * @param reason - provider's reason.
 * @param displayName - What the user knows the model as.
 * @returns What the row stores.
 */
function failureMessage(reason: Error, displayName: string): string {
  if (reason instanceof UpstreamTaskFailed) return `${reason.upstream} task failed: ${reason.upstreamError}`;
  if (reason instanceof NoUpstreamAvailable && reason.reasons.length > 0 && reason.reasons.every((r) => r.kind === "missing_key")) {
    const envVars = reason.reasons.map((r) => (r.kind === "missing_key" ? r.envVar : ""));
    return encodeTaskFailure("model_not_configured", { model: displayName, envVars });
  }
  if (reason instanceof NoUpstreamAvailable && reason.reasons.every((r) => r.kind !== "failed")) {
    const refused = reason.reasons.find((r) => r.kind === "unsupported_input");
    if (refused !== undefined) {
      const limit = "limit" in refused ? refused.limit : undefined;
      return encodeTaskFailure("input_refused", { model: displayName, ...(limit === undefined ? {} : { limit }) });
    }
  }
  return reason.message;
}

/** A run provider answered failed: an upstream refused or failed it, or no upstream can take it. */
export class MediaRunFailed extends Error {
  /**
   * Record why, and what the run cost before it failed.
   * @param reason - provider's reason.
   * @param costs - What the billed answers cost.
   * @param displayName - What the user knows the model as.
   */
  constructor(
    readonly reason: Error,
    readonly costs: Cost[],
    displayName: string,
  ) {
    super(failureMessage(reason, displayName), { cause: reason });
    this.name = "MediaRunFailed";
  }
}
