// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a completion message as an upload's conclusion (inner#2072 design 4.2),
 * for the worker service's pull loop and final checks and an Agent turn's
 * saved link alike.
 */

import type { CompletionMessage } from "@breatic/shared";
import type { MeasuredUpload } from "@domain/asset/upload-finish.service.js";

/**
 * What an upload's, a link's or a media-info message says, as registration
 * takes it: the report and numbers as the message schema read them, so a
 * number the ledger cannot hold reads as none.
 * @param message - The parsed message.
 * @returns The conclusion.
 */
export function measuredFromMessage(message: CompletionMessage): MeasuredUpload {
  return {
    storageKey: message.objectId,
    status: message.status === "done" || message.status === "refused" ? message.status : "failed",
    ...("report" in message && message.report !== undefined && { report: message.report }),
    ...(message.reason !== undefined && { reason: message.reason }),
    ...("media" in message && { media: message.media }),
    ...(message.kind === "fetch_finished" && { fromLink: true }),
  };
}
