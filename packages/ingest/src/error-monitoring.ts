// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where every failure this Worker answers for is written down, and what it
 * hands its error monitoring.
 *
 * One outlet, so a failure added later is reported without anyone having to
 * remember to: each one goes to the log, and each one also goes to Sentry
 * unless its caller says it came from the user's own input — a link they
 * handed us that we cannot take, or bytes of a kind we do not store. Those are
 * answered with a reason the user can act on and are nothing for us to fix.
 *
 * Reports go to `@sentry/cloudflare` unless the entry names another reporter:
 * an entry that runs on Node hands in its own (`FailureReporter`).
 */

import * as Sentry from "@sentry/cloudflare";
import {
  errorMonitoringDataCollection,
  errorMonitoringEnvironmentName,
  errorMonitoringRelease,
  isSentryDsn,
  reasonOf,
  eventWithoutSecrets,
  type ErrorMonitoringDataCollection,
  type ErrorMonitoringEnvironment,
} from "@breatic/shared";
import type { FailureReporter } from "@ingest/platform/types.js";

/** The monitoring settings a deployment may carry; none is required. */
export interface MonitoringEnv {
  /** Where events go; blank or absent turns reporting off. */
  SENTRY_DSN?: string;
  /** The full commit this deployment was built from. */
  SENTRY_RELEASE?: string;
  /** `production`, `staging` or `development`. */
  SENTRY_ENVIRONMENT?: string;
}

/** What the SDK is started with on each request. */
export interface MonitoringOptions {
  dsn: string;
  release: string | undefined;
  environment: ErrorMonitoringEnvironment;
  dataCollection: ErrorMonitoringDataCollection;
  beforeSend: typeof eventWithoutSecrets;
}

/** Where failures are reported; Cloudflare's SDK unless an entry named another. */
let reporter: FailureReporter = Sentry;

/**
 * Report failures through another SDK from now on, for an entry that does not
 * run on workerd.
 * @param next - The runtime's SDK.
 */
export function reportFailuresTo(next: FailureReporter): void {
  reporter = next;
}

/** Whether this isolate has already said its DSN is not one. */
let invalidDsnNoted = false;

/**
 * The configured DSN, or nothing when it is not a DSN.
 *
 * The SDK would answer a DSN it cannot parse with a console line and send
 * nothing; this keeps that outcome and names the setting once per isolate, so
 * a mistyped DSN turns reporting off without stopping uploads.
 * @param env - The Worker's bindings.
 * @returns The DSN to start the SDK with, empty to report nothing.
 */
function configuredDsn(env: MonitoringEnv): string {
  const dsn = env.SENTRY_DSN?.trim() ?? "";
  if (dsn === "" || isSentryDsn(dsn)) return dsn;
  if (!invalidDsnNoted) {
    invalidDsnNoted = true;
    noteFailure("ingest_sentry_dsn_invalid", {});
  }
  return "";
}

/**
 * The SDK options for this deployment.
 *
 * Both `release` and `environment` are always present: the SDK fills either
 * from the same variables when the key is missing, which would carry a
 * malformed value through unchecked. A release that is not a full commit is
 * left unset, and an environment that is not one of the shared names becomes
 * `development`.
 * @param env - The Worker's bindings.
 * @returns The options.
 */
export function monitoringOptions(env: MonitoringEnv): MonitoringOptions {
  return {
    dsn: configuredDsn(env),
    release: errorMonitoringRelease(env.SENTRY_RELEASE),
    environment: errorMonitoringEnvironmentName(env.SENTRY_ENVIRONMENT) ?? "development",
    dataCollection: errorMonitoringDataCollection(),
    beforeSend: eventWithoutSecrets,
  };
}

/** How a caller describes the failure it is writing down. */
export interface FailureKind {
  /** The user's own input caused it; it is logged and not reported. */
  userInput?: boolean;
  /**
   * Report every occurrence as its own event, still grouped as one issue.
   *
   * The SDK's default dedupe drops an event whose message, fingerprint and
   * stack equal the previous one in this isolate, whatever its contexts say.
   * A failure that has to leave a record each time it happens passes a
   * message unique to the occurrence and a fingerprint that groups them.
   */
  perOccurrence?: { message: string; fingerprint: string[] };
}

/**
 * An error as the log line carries it: its stack, and for a wrapped error the
 * reason at the bottom of its chain, which a transport that gave up after
 * several sends keeps only as the cause.
 * @param err - The error.
 * @returns The text to log.
 */
function logged(err: unknown): string | undefined {
  if (!(err instanceof Error)) return String(err);
  return err.cause === undefined ? err.stack : `${err.stack}\nreason: ${reasonOf(err)}`;
}

/**
 * Write down a failure this Worker turns into an answer of its own.
 *
 * The answer says what the browser can do about it; the reason it happened
 * exists nowhere else. Without this an operator cannot tell a wrong URL from a
 * refused claim from R2 turning an assembly down — every one of them reads as
 * the same 502 in Cloudflare's logs.
 * @param label - What failed, as one searchable token.
 * @param ctx - The key, ids and status that name this attempt.
 * @param err - The error that said so, when there was one.
 * @param kind - Whether the user's own input caused it, and whether each
 *   occurrence is its own event.
 */
export function noteFailure(
  label: string,
  ctx: Record<string, unknown>,
  err?: unknown,
  kind: FailureKind = {},
): void {
  console.error(label, err === undefined ? ctx : { ...ctx, err: logged(err) });
  if (kind.userInput === true) return;
  const hint = { tags: { label }, contexts: { ingest: ctx } };
  if (err === undefined) {
    reporter.captureMessage(kind.perOccurrence?.message ?? label, {
      level: "error",
      ...hint,
      ...(kind.perOccurrence !== undefined && { fingerprint: kind.perOccurrence.fingerprint }),
    });
  } else {
    reporter.captureException(err, hint);
  }
}

/**
 * Turn a rejected promise into null, writing down what it was.
 * @param label - What failed, as one searchable token.
 * @param ctx - The key and ids that name this attempt.
 * @param kind - Whether the user's own input caused it.
 * @returns A catch handler answering null.
 */
export function noted(
  label: string,
  ctx: Record<string, unknown>,
  kind: FailureKind = {},
): (err: unknown) => null {
  return (err: unknown): null => {
    noteFailure(label, ctx, err, kind);
    return null;
  };
}
