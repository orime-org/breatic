// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One call to the ingest Worker's web-animation job routes (inner#2072 design 4.8): the worker's submit and read, the
 * server's cancel when the user cancels, and the worker's one cancel after a failed call (none after a submit answered
 * 503).
 */

import { env } from "@breatic/core";
import { httpRequest, untilDeadlineIfAhead } from "@breatic/shared";

/**
 * Send one call, on the transport's three sends.
 * @param url - The endpoint.
 * @param init - Method and body.
 * @param endsAt - When the job's last report is due; calls before it are bounded by it.
 * @returns What the Worker answered.
 * @throws {unknown} The transport's own failure when no delivery produced a response.
 */
export async function sendWebAnimationJobCall(url: string, init: RequestInit, endsAt: number): Promise<Response> {
  return httpRequest(
    url,
    { ...init, headers: { "x-ingest-secret": env.INGEST_SHARED_SECRET, "content-type": "application/json" } },
    { replaySafe: true, ...untilDeadlineIfAhead(endsAt) },
  );
}

