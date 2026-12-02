// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The instance drain a deploy asks for with `SIGTSTP` (inner#2287): this instance stops taking jobs and stops pulling
 * completion messages, lets what it runs finish, and reports where it stands in `/healthz` as `info.drain`. It never
 * exits by itself; the deploy stops the container once it reads `drained`.
 */

/** Where the drain stands. */
export type DrainState = "running" | "draining" | "drained";

/** What `/healthz` reports as `info.drain`. */
export interface DrainInfo {
  state: DrainState;
  /** When the drain began, ISO; null while running. */
  since: string | null;
  /** The jobs this instance is running, by queue; a queue with none is left out. */
  active: Record<string, string[]>;
  activeCount: number;
}

/** The logger calls the controller makes. */
interface DrainLog {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/** What the controller drives. */
export interface DrainDeps {
  /** Pause every worker; resolves once none takes or runs a job. */
  pauseAll: () => Promise<void>;
  /** Stop pulling completion messages. */
  stopPull: () => Promise<void>;
  /** The running-job register. */
  activeJobsByQueue: () => Record<string, string[]>;
  now: () => Date;
  log: DrainLog;
}

/**
 * Build the drain controller; it is the only writer of the drain state, which only moves running → draining → drained.
 * @param deps - What it drives.
 * @returns `drain()` to start the drain, `info()` to report it.
 */
export function createDrainController(deps: DrainDeps): { drain: () => void; info: () => DrainInfo } {
  let state: DrainState = "running";
  let since: string | null = null;

  /** Start the drain once; a later call does nothing. */
  const drain = (): void => {
    if (state !== "running") return;
    state = "draining";
    since = deps.now().toISOString();
    deps.log.info({ since }, "worker_drain_started");
    deps.stopPull().catch((err: unknown) => {
      deps.log.error({ err }, "worker_drain_stop_pull_failed");
    });
    deps.pauseAll().then(
      () => {
        state = "drained";
        deps.log.info({ since }, "worker_drain_complete");
      },
      (err: unknown) => {
        deps.log.error({ err, since }, "worker_drain_pause_failed");
      },
    );
  };

  /**
   * Where the drain stands now.
   * @returns The report.
   */
  const info = (): DrainInfo => {
    const active = Object.fromEntries(Object.entries(deps.activeJobsByQueue()).filter(([, ids]) => ids.length > 0));
    const activeCount = Object.values(active).reduce((sum, ids) => sum + ids.length, 0);
    return { state, since, active, activeCount };
  };

  return { drain, info };
}
