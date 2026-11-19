// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The worker service's wrapper around `settleMeasuredUpload` (#1532 design
 * 4.2): every upload and link conclusion registered here (by the pull loop,
 * or by an upload-finish or url-ingest task's final check) leaves the same
 * logs the synchronous finish did.
 */

import { logger } from "@breatic/core";
import { settleMeasuredUpload, type MeasuredUpload, type UploadFinishResult } from "@breatic/domain";
import type { CompletionMessage } from "@breatic/shared";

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
    logger.info({ key, ...ctx, reason: result.refused.reason, contentType: result.refused.contentType }, "upload_refused");
  } else if (result.outcome.status === "rejected") {
    logger.info({ key, ...ctx, reason: result.outcome.reason }, `ingest_report_${result.outcome.reason}`);
  } else {
    logger.info({ key, ...ctx, status: result.outcome.status }, "upload_finished");
  }
  return result;
}

/**
 * What an upload's, a link's or a media-info message says, as registration
 * takes it.
 * @param message - The parsed message.
 * @param raw - The body as it came, whose report is registered as the Worker wrote it.
 * @returns The conclusion.
 */
export function measuredFromMessage(message: CompletionMessage, raw: Record<string, unknown>): MeasuredUpload {
  return {
    storageKey: message.objectId,
    status: message.status === "done" || message.status === "refused" ? message.status : "failed",
    ...(raw.report !== undefined && { report: raw.report as MeasuredUpload["report"] }),
    ...(message.reason !== undefined && { reason: message.reason }),
    ...(raw.media !== undefined && { media: raw.media as MeasuredUpload["media"] }),
  };
}
