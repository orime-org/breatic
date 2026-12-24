// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether this server is shutting down, and the runs to stop when it is
 * (inner#1717).
 *
 * A run no longer ends with the request that started it, so a deploy that
 * stops the process stops its runs on purpose, and no run starts once the flag
 * is up. An Agent run is recorded as failed with reason `shutdown`, and the
 * work that was waiting stays queued for the next instance's sync; a text tool
 * run is read to its end and charged. An Agent run whose account lease this
 * server lost ends the same way with the server still up (inner#2057).
 */

/** The reason a run's signal carries when the server stopped it. */
export class ShutdownAbort extends Error {
  /** Make the reason. */
  constructor() {
    super("The server stopped this run.");
    this.name = "ShutdownAbort";
  }
}

let shuttingDown = false;
const runs = new Set<AbortController>();

/**
 * Put the flag up and stop every run in progress.
 */
export function markShuttingDown(): void {
  shuttingDown = true;
  for (const run of runs) run.abort(new ShutdownAbort());
}

/**
 * Whether the server is shutting down.
 * @returns True once the flag is up.
 */
export function isShuttingDown(): boolean {
  return shuttingDown;
}

/**
 * Hold a run's stop, so a shutdown can stop it.
 * @param controller - The run's own stop.
 * @returns Lets the run go again.
 */
export function trackRun(controller: AbortController): () => void {
  runs.add(controller);
  if (shuttingDown) controller.abort(new ShutdownAbort());
  return () => {
    runs.delete(controller);
  };
}

/**
 * Whether a signal was raised by the server and not by the user or the account.
 * @param signal - A run's signal.
 * @returns True when the server stopped it.
 */
export function stoppedByShutdown(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason instanceof ShutdownAbort;
}

/**
 * Take the flag down again; tests only.
 */
export function resetShutdownFlagForTests(): void {
  shuttingDown = false;
  runs.clear();
}
