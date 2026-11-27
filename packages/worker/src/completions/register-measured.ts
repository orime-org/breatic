// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker service's wrapper around `settleMeasuredUpload` (inner#2072 design
 * 4.2): every upload and link conclusion registered here (by the pull loop,
 * or by an upload-finish or url-ingest task's final check) leaves the same
 * logs the synchronous finish did.
 */

import { logger } from "@breatic/core";
import { settleMeasuredUpload, urlIngestFailureLevel, type MeasuredUpload, type UploadFinishResult } from "@breatic/domain";

import { noteSideEffects } from "@worker/handlers/side-effects.js";

/**
 * Register what a message says about an upload or a pulled link.
 * @param measured - The message's conclusion.
 * @param ctx - What names the upload in the logs.
 * @returns How it ended.
 * @throws {Error} When the ledger cannot be read or written; nothing was registered.
 */
export async function registerMeasured(measured: MeasuredUpload, ctx: Record<string, unknown> = {}): Promise<UploadFinishResult> {
  const key = measured.storageKey;
  const result = await settleMeasuredUpload(measured);
  noteSideEffects(result.outcome, { key, ...ctx });
  if (result.refused !== undefined) {
    // What the sender handed over is a warning; a failure on our side stays an error.
    const { reason, contentType } = result.refused;
    logger[urlIngestFailureLevel(reason)]({ key, ...ctx, reason, contentType }, "upload_refused");
  } else if (result.outcome.status === "rejected") {
    logger.info({ key, ...ctx, reason: result.outcome.reason }, `ingest_report_${result.outcome.reason}`);
  } else {
    logger.info({ key, ...ctx, status: result.outcome.status }, "upload_finished");
  }
  if (result.outcome.status === "registered" && result.outcome.pictureNotLanded === "archived") {
    // The upload stands and the archived project keeps its old cover; this line is the only account of why.
    logger.info({ key, ...ctx }, "upload_cover_not_landed_archived");
  }
  return result;
}

