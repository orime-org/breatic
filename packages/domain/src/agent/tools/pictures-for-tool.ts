// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The pictures a tool shows the model beside its answer (inner#1842). */

import { isStop, stoppedByUser } from "@domain/agent/tools/failure.js";
import type { PrepareAgentPictures } from "@domain/agent/prepare-agent-pictures.js";

/**
 * Prepare a tool's pictures, ending the tool as stopped when the turn ends
 * meanwhile. The preparer throws the signal's own reason, which on its own
 * reads as a failure of ours.
 * @param prepare - The turn's preparer.
 * @param sources - The pictures.
 * @param signal - The turn's signal.
 * @returns Each picture, ready or with why it is unavailable.
 * @throws {Error} Stopped by the user, or what the preparation failed with.
 */
export async function picturesForTool(
  prepare: PrepareAgentPictures,
  sources: Parameters<PrepareAgentPictures>[0],
  signal: AbortSignal | undefined,
): ReturnType<PrepareAgentPictures> {
  try {
    const prepared = await prepare(sources, signal);
    signal?.throwIfAborted();
    return prepared;
  } catch (err) {
    if (isStop(err, signal)) throw stoppedByUser();
    throw err;
  }
}
