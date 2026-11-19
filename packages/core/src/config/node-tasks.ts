// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Node task budget loader (#186).
 *
 * Reads `config/node-tasks.yaml`: the one deadline every task on a canvas node
 * is given, whatever kind of work it is and however large.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { MONOREPO_ROOT } from "@core/config/env.js";

const nodeTaskConfigSchema = z.object({
  default_budget_ms: z.number().int().positive().default(7_200_000),
  /** How long after a generation finishes its unbilled cost is first looked up; each later lookup waits twice as long. */
  cost_wait_delay_ms: z.number().int().positive().default(30_000),
  /** How many times an unbilled cost is looked up before the task is billed on what is known. */
  cost_wait_attempts: z.number().int().positive().default(6),
  /** How long before a task's deadline its final check of the remote work runs (#1532). */
  final_check_lead_ms: z.number().int().positive().default(300_000),
  /** How long past the cost window a task keeps checking an instance whose last cost lookup is still running. */
  cost_wait_grace_ms: z.number().int().positive().default(120_000),
});

/** Validated node task configuration. */
export type NodeTaskConfig = z.infer<typeof nodeTaskConfigSchema>;

let _cached: Readonly<NodeTaskConfig> | null = null;

/**
 * Load the node task budget from YAML.
 * @returns Frozen, validated config, memoized after the first read.
 * @throws {z.ZodError} When a value is malformed.
 */
export function getNodeTaskConfig(): Readonly<NodeTaskConfig> {
  if (_cached) return _cached;

  const raw = readFileSync(
    resolve(MONOREPO_ROOT, "config/node-tasks.yaml"),
    "utf-8",
  );
  _cached = Object.freeze(nodeTaskConfigSchema.parse(parse(raw) as unknown));
  return _cached;
}

/**
 * When a task that started at `startedAt` runs out: the one place the budget
 * is added to a start (inner#1367 §4.8c).
 * @param startedAt - When the task started, in epoch ms.
 * @returns Its deadline, in epoch ms.
 * @throws {z.ZodError} When the configuration is malformed.
 */
export function budgetDeadlineFrom(startedAt: number): number {
  return startedAt + getNodeTaskConfig().default_budget_ms;
}
