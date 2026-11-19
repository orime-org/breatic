// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What every lane that fetches somebody's link into storage agrees on (#207):
 * the canvas paste through the worker's queue, and the agent's save
 * (inner#1315) in the request that asked for it.
 */


/**
 * Refusals that come from the link the user handed us: it would not answer,
 * it held a kind we do not take, it was larger than the ticket allows, or it
 * sent nothing.
 */
const USER_SOURCE_REFUSALS: ReadonlySet<string> = new Set([
  "source_unreachable",
  "unsupported_type",
  "over_cap",
  "empty",
]);

/**
 * Whether a failed transfer is the link's own doing, as the one who handed it
 * over is told: it would not answer, held a kind we do not take, was larger
 * than the ticket allows, or sent nothing. No answer from the Worker at all is
 * the Worker or the line to it going away, which is ours (inner#1367).
 * @param reason - The failure reason recorded on the transfer.
 * @returns True where the link is at fault.
 * @throws {never} Never.
 */
export function isUserLinkFault(reason: string): boolean {
  return USER_SOURCE_REFUSALS.has(reason);
}

/**
 * The log level a failed transfer is recorded at.
 *
 * Error logs become error-monitoring events, so a link the user got wrong
 * is a warning; a failure on our side stays an error.
 * @param reason - The failure reason recorded on the task.
 * @returns `warn` for the user's own link, `error` otherwise.
 * @throws {never} Never.
 */
export function urlIngestFailureLevel(reason: string): "warn" | "error" {
  return isUserLinkFault(reason) ? "warn" : "error";
}

/**
 * What is signed into the ticket, for want of anything measured.
 *
 * Nobody here has seen a byte of what is behind the address, so this stands in
 * the type's place until the Worker reads the source's own answer. It is never
 * what gets stored: the ticket also carries the flag that makes the Worker
 * take the type off the source and refuse anything that is not uploadable.
 */
export const TYPE_UNKNOWN = "application/octet-stream";
