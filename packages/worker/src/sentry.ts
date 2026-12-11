// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Error monitoring for the job worker.
 *
 * Error and fatal log lines become Sentry events through the pino
 * integration, so every `logger.error({ err })` the application already
 * writes is reported without a second call. A blank `SENTRY_DSN` leaves the
 * SDK unstarted, which is how a self-hosted instance runs.
 */

import { resolve } from "node:path";
import * as Sentry from "@sentry/node";
import { env, errorMonitoringOptions, MONOREPO_ROOT, type ErrorMonitoringStart } from "@breatic/core";

/** How long an exit waits for pending events, in milliseconds. */
const FLUSH_TIMEOUT_MS = 2000;

/**
 * Start error monitoring when a DSN is configured.
 *
 * Called right after config bootstrap and before the first log line.
 * Unhandled rejections still reach Sentry through the SDK's integration, whose
 * `none` mode only turns off its own warning and exit; the entry's handler
 * logs them through the redacting logger and ends the process, keeping the
 * crash-and-restart behaviour the worker had before monitoring. Two it lets pass by name, `AbortError` and
 * `AI_NoOutputGeneratedError` (`isIgnoredRejection`), as the SDK does: those
 * are logged as a warning and are not fatal.
 * @returns `started`, `off` when no DSN is set, or `invalid_dsn` when the
 *   DSN is not one; the entry logs the last once its logger is up.
 */
export function initSentry(): ErrorMonitoringStart {
  const options = errorMonitoringOptions({
    dsn: env.SENTRY_DSN,
    deployment: env.ENV,
    service: "worker",
    buildInfoPath: resolve(MONOREPO_ROOT, "build-info.json"),
  });
  if (options === null) return env.SENTRY_DSN === "" ? "off" : "invalid_dsn";
  Sentry.init({
    ...options,
    integrations: [
      Sentry.pinoIntegration({ log: { levels: [] }, error: { levels: ["error", "fatal"] } }),
      // The SDK still reports rejections; the entry logs them and exits.
      Sentry.onUnhandledRejectionIntegration({ mode: "none" }),
    ],
  });
  return "started";
}

/**
 * End the process after pending error events are sent.
 *
 * Every exit in the entry goes through here: a log line reported just before
 * exiting is only queued, and `process.exit` alone would drop it.
 * @param code - The process exit code.
 * @returns Never; the process ends.
 */
export async function exitProcess(code: number): Promise<never> {
  await Sentry.flush(FLUSH_TIMEOUT_MS);
  process.exit(code);
}

/**
 * End the process right after one last step, with pending error events sent before it: the step (putting running
 * jobs back to wait at the shutdown deadline, inner#2287) hands work to other instances, so nothing of this process
 * may run between it and the exit.
 * @param last - The step.
 * @param code - The process exit code.
 * @returns Never; the process ends.
 */
export async function exitProcessAfter(last: () => Promise<unknown>, code: number): Promise<never> {
  await Sentry.flush(FLUSH_TIMEOUT_MS);
  await last();
  process.exit(code);
}
