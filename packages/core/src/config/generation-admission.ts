// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { z } from "zod";

import { readConfigYaml } from "@core/config/read-config-yaml.js";

/** Runtime parameters of the generation admission pause (inner#2522). */
export const generationAdmissionConfigSchema = z.object({
  /** How long a refused request is told to wait before trying again, in whole seconds. */
  retry_after_seconds: z.number().int().positive().default(30),
});

/** Validated generation admission configuration. */
export type GenerationAdmissionConfig = z.infer<typeof generationAdmissionConfigSchema>;

let cached: Readonly<GenerationAdmissionConfig> | null = null;

/**
 * Load the generation admission configuration on first use.
 * @returns Frozen, validated configuration from config/generation-admission.yaml.
 * @throws {Error} When the YAML file cannot be read or parsed.
 * @throws {z.ZodError} When a configuration value is invalid.
 */
export function getGenerationAdmissionConfig(): Readonly<GenerationAdmissionConfig> {
  if (cached) return cached;
  cached = Object.freeze(generationAdmissionConfigSchema.parse(readConfigYaml("generation-admission") ?? {}));
  return cached;
}
