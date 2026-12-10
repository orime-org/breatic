// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Logging the lines domain hands back: domain names each line, this service writes it with its own context. */

import { logger } from "@breatic/core";
import type { LogLine } from "@breatic/domain";

/**
 * Write each line at its level, with the caller's context.
 * @param lines - What domain handed back.
 * @param ctx - Who and where, added to every line.
 */
export function logLines(lines: readonly LogLine[], ctx: Record<string, unknown>): void {
  for (const { level, event, fields } of lines) logger[level]({ ...ctx, ...fields }, event);
}
