// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The registry of the Agent Client Protocol (inner#2487): one list and one
 * protocol that editors share, read as far as a program can run here.
 */

import { z } from "zod";

/** Where the list is published. */
export const REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/** How a program is told to speak the protocol. */
const start = { args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}) };
const BinarySchema = z.object({ archive: z.url({ protocol: /^https$/ }), sha256: z.string().optional(), cmd: z.string().min(1), ...start });
const PackageSchema = z.object({ package: z.string().regex(/^[@\w][\w@./=-]*$/), ...start });
const RegistryProgramSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
  name: z.string().min(1),
  version: z.string().regex(/^[\w.+-]+$/),
  icon: z.url({ protocol: /^https$/ }).optional().catch(undefined),
  distribution: z.object({ binary: z.record(z.string(), BinarySchema).optional(), npx: PackageSchema.optional(), uvx: PackageSchema.optional() }),
});
export type RegistryProgram = z.infer<typeof RegistryProgramSchema>;

/** Claude Code and Codex are driven directly; `opencode-v2` is an old id of OpenCode, and `kimi` is the program that Kimi Code replaced. */
const SKIPPED = new Set(["claude-acp", "codex-acp", "opencode-v2", "kimi"]);

/**
 * The programs of the list that can run on this computer. An entry that cannot
 * be read is left out, so one new kind of entry does not take the list away.
 * @param raw - The list as published.
 * @param platform - The system and processor, as the registry names them.
 * @returns The programs.
 */
export function readRegistry(raw: unknown, platform: string): RegistryProgram[] {
  return z
    .object({ agents: z.array(z.unknown()) })
    .parse(raw)
    .agents.flatMap((entry) => RegistryProgramSchema.safeParse(entry).data ?? [])
    .filter(({ id, distribution }) => !SKIPPED.has(id) && (distribution.binary?.[platform] || distribution.npx || distribution.uvx));
}

/**
 * The command of an npm package, picked as npx does: its only one, or the one
 * named after the package.
 * @param name - The package.
 * @param bin - Its commands.
 * @returns The command's file.
 */
export function binOf(name: string, bin: string | Record<string, string>): string | undefined {
  if (typeof bin === "string") return bin;
  return bin[name.replace(/^@[^/]+\//, "")] ?? Object.values(bin)[0];
}
