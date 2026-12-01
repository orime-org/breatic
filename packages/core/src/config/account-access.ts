// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { MONOREPO_ROOT } from "@core/config/runtime.js";

export const accountAccessConfigSchema = z.object({
  lease_ms: z.number().int().positive().default(15000),
  renew_ms: z.number().int().positive().default(5000),
  scan_batch: z.number().int().positive().default(100),
}).strict().refine((value) => value.renew_ms < value.lease_ms, { message: "Consumer renewal must precede lease expiry" });

/** Validated consumer lease and bounded scan behavior. */
export type AccountAccessConfig = z.infer<typeof accountAccessConfigSchema>;
let cached: AccountAccessConfig | undefined;

/**
 * Read the account-control runtime behavior from its tracked configuration.
 * @returns The lease duration, renewal interval and scan hint.
 * @throws {Error} When the file is missing or its behavior is invalid.
 */
export function getAccountAccessConfig(): AccountAccessConfig {
  cached ??= accountAccessConfigSchema.parse(parse(readFileSync(resolve(MONOREPO_ROOT, "config/account-access.yaml"), "utf8")));
  return cached;
}
