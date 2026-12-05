// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * `storage_notice_window_seconds` in `config/limits.yaml`: how long one account's "storage is full" notice silences
 * the next (#89). Read once and kept.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { MONOREPO_ROOT } from "@breatic/core";

const windowSchema = z.object({ storage_notice_window_seconds: z.number().int().positive().default(86400) });

let windowSeconds: number | undefined;

/**
 * The notice window.
 * @returns The window in seconds.
 * @throws {z.ZodError} When the value is malformed.
 */
export function storageNoticeWindowSeconds(): number {
  windowSeconds ??= windowSchema.parse(parse(readFileSync(resolve(MONOREPO_ROOT, "config", "limits.yaml"), "utf-8")) as unknown)
    .storage_notice_window_seconds;
  return windowSeconds;
}
