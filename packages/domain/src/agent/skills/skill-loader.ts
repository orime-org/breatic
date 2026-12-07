// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The skills the agent reads on demand (inner#2139): one agentskills.io
 * `SKILL.md` per directory under the repository's `skills/`, with an optional
 * one-level `references/` of markdown files. A skill is a reference the agent
 * weighs against the user's situation: how a kind of piece is usually made and
 * which templates fit each part, or a method such as writing prompts. Judgement
 * (what to ask, how many takes, when to offer) stays in the system prompt's
 * co-creation rules.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { MONOREPO_ROOT } from "@breatic/core";

/** Where the skills live: the repository's `skills/` directory. */
export const SKILLS_ROOT = join(MONOREPO_ROOT, "skills");

/** One source a skill's knowledge was taken from. */
export interface SkillSource {
  /** Where it was read. */
  url: string;
  /** Its licence, as an SPDX identifier. */
  license: string;
}

/** One skill as the agent reads it. */
export interface Skill {
  /** Its directory's name. */
  name: string;
  /** What it does. */
  description: string;
  /** Its licence. */
  license: string;
  /** A creation flow or a method. */
  kind: "flow" | "method";
  /** The user's words for it. */
  asks: readonly string[];
  /** Where it also fits when the user has not asked for it. */
  offerWhen: readonly string[];
  /** The templates a flow names for its parts, by id. */
  templates: readonly string[];
  /** Where third-party knowledge in it came from. */
  sources: readonly SkillSource[];
  /** Its `SKILL.md` body, below the header. */
  body: string;
  /** Its `references/` markdown files: each file name and its text. */
  references: ReadonlyMap<string, string>;
}

/**
 * A list written in one header value.
 * @param value - The value, if the header has it.
 * @param separator - What separates the items.
 * @returns The items, trimmed, empty ones left out.
 * @throws {never} Never.
 */
function listOf(value: string | undefined, separator: string): string[] {
  return (value ?? "").split(separator).map((item) => item.trim()).filter((item) => item !== "");
}

const headerSchema = z.object({
  name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(64),
  description: z.string().min(1).max(1024),
  license: z.string().min(1),
  metadata: z.object({
    kind: z.enum(["flow", "method"]),
    asks: z.string().min(1),
    "offer-when": z.string().optional(),
    templates: z.string().optional(),
    sources: z.string().optional(),
  }),
});

/**
 * One source written as `<url> (<licence>)`.
 * @param text - The written source.
 * @returns The source.
 * @throws {Error} When it is not written that way.
 */
function sourceOf(text: string): SkillSource {
  const match = /^(\S+)\s+\(([^)]+)\)$/.exec(text);
  if (match === null) throw new Error(`A source is written "<url> (<licence>)", not "${text}".`);
  return { url: match[1]!, license: match[2]!.trim() };
}

/**
 * A text file's content with a byte order mark dropped and line ends made `\n`,
 * as extractPromptText normalises them, so a file saved on Windows reads the same.
 * @param path - The file.
 * @returns Its text.
 * @throws {Error} When it cannot be read.
 */
function readText(path: string): string {
  return readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/**
 * The header of one `SKILL.md`, checked.
 * @param dir - The skill's directory name.
 * @param yaml - The header's YAML.
 * @returns The header.
 * @throws {Error} When it does not parse or hold, naming the file.
 */
function headerOf(dir: string, yaml: string): z.infer<typeof headerSchema> {
  try {
    return headerSchema.parse(parseYaml(yaml));
  } catch (error) {
    throw new Error(`skills/${dir}/SKILL.md header: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

/**
 * One skill directory, read and checked; its references are read here, once.
 * @param root - The skills directory.
 * @param dir - The skill's directory name.
 * @returns The skill.
 * @throws {Error} When its `SKILL.md` is missing, its header does not hold or its name is not its directory's.
 */
function readSkill(root: string, dir: string): Skill {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(readText(join(root, dir, "SKILL.md")));
  if (match === null) throw new Error(`skills/${dir}/SKILL.md has no YAML header between --- lines.`);
  const header = headerOf(dir, match[1]!);
  if (header.name !== dir) throw new Error(`skills/${dir}/SKILL.md is named "${header.name}", not its directory's name.`);
  const referenceDir = join(root, dir, "references");
  const files = existsSync(referenceDir)
    ? readdirSync(referenceDir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md")).map((entry) => entry.name).sort()
    : [];
  return {
    name: header.name,
    description: header.description,
    license: header.license,
    kind: header.metadata.kind,
    asks: listOf(header.metadata.asks, ";"),
    offerWhen: listOf(header.metadata["offer-when"], ";"),
    templates: listOf(header.metadata.templates, ","),
    sources: listOf(header.metadata.sources, ";").map(sourceOf),
    body: match[2]!.trim(),
    references: new Map(files.map((file) => [file, readText(join(referenceDir, file)).trim()])),
  };
}

const loaded = new Map<string, readonly Skill[]>();

/**
 * Every skill under a skills directory, read once and kept.
 * @param root - The skills directory.
 * @returns The skills, by name.
 * @throws {Error} When a skill does not hold.
 */
export function loadSkills(root: string = SKILLS_ROOT): readonly Skill[] {
  const cached = loaded.get(root);
  if (cached !== undefined) return cached;
  const skills = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((dir) => readSkill(root, dir));
  loaded.set(root, skills);
  return skills;
}
