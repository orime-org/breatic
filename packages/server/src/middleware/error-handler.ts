// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The public app's error exit: core's error handler, its events logged here.
 * Auth-class rejections and requests refused for text the database cannot
 * store are warnings; anything the handler did not recognise
 * as the caller's doing is `Unhandled error`.
 */

import { createErrorHandler, logger } from "@breatic/core";

export const errorHandler = createErrorHandler({
  report: (event) => {
    if (event.kind === "auth_rejected") {
      logger.warn({ status: event.status, name: event.name, path: event.path }, "auth_rejected");
      return;
    }
    if (event.kind === "unstorable_text") {
      logger.warn({ path: event.path, userId: event.userId }, "request_unstorable_text");
      return;
    }
    logger.error(event.status === undefined ? { err: event.err } : { err: event.err, status: event.status }, "Unhandled error");
  },
});
