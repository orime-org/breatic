// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

import { MONOREPO_ROOT } from "@core/config/env.js";

/** Runtime parameters for keeping secrets out of every output. */
export const secretsConfigSchema = z.object({
  account_keys_registered_max: z.number().int().positive().default(1000),
  handoff_codes_registered_max: z.number().int().positive().default(1000),
  legacy_tokens_registered_max: z.number().int().positive().default(10000),
});

/** Validated secrets configuration. */
export type SecretsConfig = z.infer<typeof secretsConfigSchema>;

let cached: Readonly<SecretsConfig> | null = null;

/**
 * Load the secrets configuration on first use.
 * @returns Frozen, validated configuration from config/secrets.yaml.
 * @throws {Error} When the YAML file cannot be read or parsed.
 * @throws {z.ZodError} When a configuration value is invalid.
 */
export function getSecretsConfig(): Readonly<SecretsConfig> {
  if (cached) return cached;
  const raw = readFileSync(resolve(MONOREPO_ROOT, "config/secrets.yaml"), "utf-8");
  cached = Object.freeze(secretsConfigSchema.parse(parse(raw) as unknown));
  return cached;
}
