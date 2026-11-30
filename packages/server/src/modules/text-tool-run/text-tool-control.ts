// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The first event ending a text result's output. */
export type TextToolStopReason = "freeze" | "client_left_or_stop";

/** Control of a single accepted run, held by the precise account consumer. */
export interface TextToolControl {
  readonly outputSignal: AbortSignal;
  readonly producerSignal: AbortSignal;
  stop(reason: TextToolStopReason): void;
  stopReason(): TextToolStopReason | null;
}

/**
 * Create one run's output and computation lifecycle.
 * @returns The run's cancellation control.
 */
export function createTextToolControl(): TextToolControl {
  const output = new AbortController();
  const producer = new AbortController();
  let reason: TextToolStopReason | null = null;
  return {
    outputSignal: output.signal,
    producerSignal: producer.signal,
    /**
     * Stop once, before emitting abort to listeners that can re-enter this control.
     * @param next - The first event that ended this output.
     */
    stop(next): void {
      if (reason !== null) return;
      reason = next;
      if (next === "client_left_or_stop") producer.abort();
      output.abort();
    },
    /**
     * Read the first cause without inferring it from the transport's later close.
     * @returns The first output stop cause, if any.
     */
    stopReason(): TextToolStopReason | null { return reason; },
  };
}
