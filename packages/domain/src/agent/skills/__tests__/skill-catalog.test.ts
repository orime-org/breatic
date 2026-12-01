// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The skills under the repository's `skills/` directory (inner#2139): each is
 * an agentskills.io `SKILL.md` the agent reads on demand. These cases hold
 * every skill to the format, to the templates it names and to text the agent
 * can use wherever it runs.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { GENERATION_TEMPLATES } from "@breatic/shared";

import { loadSkills, SKILLS_ROOT, type Skill } from "@domain/agent/skills/skill-catalog.js";
import { TEMPLATE_CRAFT } from "@domain/agent/tools/template-craft.js";

const skills = loadSkills();
const byName = new Map(skills.map((skill) => [skill.name, skill]));
const templateIds = new Set(GENERATION_TEMPLATES.map((template) => template.id));
const FLOWS = ["character-to-shots", "ad-film", "short-drama", "film", "ecommerce-promo"];
const METHODS = ["writing-prompts", "script-to-storyboard"];
const ALLOWED_LICENSES = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "MIT-0", "CC-BY-4.0"];

/**
 * Every text of a skill the model can be handed: its body and each reference.
 * @param skill - The skill.
 * @returns Those texts.
 */
function textsOf(skill: Skill): string[] {
  return [skill.body, ...skill.references.map((file) => skill.reference(file))];
}

describe("the skill set", () => {
  it("has the five creation flows and the two methods", () => {
    for (const name of FLOWS) expect(byName.get(name)?.kind, name).toBe("flow");
    for (const name of METHODS) expect(byName.get(name)?.kind, name).toBe("method");
  });
});

describe.each(skills.map((skill) => [skill.name, skill] as const))("the skill %s", (_name, skill) => {
  it("has a valid header: its directory's name, a description and a licence", () => {
    expect(skill.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(skill.name.length).toBeLessThanOrEqual(64);
    expect(skill.description.length).toBeGreaterThan(0);
    expect(skill.description.length).toBeLessThanOrEqual(1024);
    expect(skill.license.length).toBeGreaterThan(0);
    expect(skill.asks.length).toBeGreaterThan(0);
  });

  it("keeps its references one level deep, as markdown files", () => {
    for (const file of skill.references) expect(file).toMatch(/^[a-z0-9-]+\.md$/);
  });

  it("asks for no local file, path or script", () => {
    for (const text of textsOf(skill)) {
      expect(text).not.toMatch(/```(bash|sh|shell|zsh|python)/);
      expect(text).not.toMatch(/\/Users\/|~\/|\.py\b|\.sh\b|scripts\//);
    }
  });

  it("names its sources under an allowed licence", () => {
    for (const source of skill.sources) expect(ALLOWED_LICENSES).toContain(source.license);
  });
});

describe.each(skills.filter((skill) => skill.kind === "flow").map((skill) => [skill.name, skill] as const))("the flow %s", (_name, skill) => {
  it("names templates that exist, and names each in its stages", () => {
    expect(skill.templates.length).toBeGreaterThan(0);
    for (const id of skill.templates) {
      expect(templateIds.has(id), id).toBe(true);
      expect(skill.body, id).toContain(id);
    }
  });

  it("says where to start from the user's material, the stages, and how to pick up again", () => {
    expect(skill.body).toMatch(/^## Where to start$/m);
    expect(skill.body).toMatch(/^## Stages$/m);
    expect(skill.body).toMatch(/^## Picking up$/m);
  });
});

describe("the craft a template is read with", () => {
  const FINGERPRINTS: Record<keyof typeof TEMPLATE_CRAFT, string> = {
    picture: "37a1232f69afda4f9f56f9ac54ebf88272d0a0c9ec2df815a740eeda843c1d2a",
    video: "128bfc2200f0f253f00d873a41da609b866c17db237ecf4fcdcb59032cdd711a",
    audio: "f62eb807379a7275a85b17101ff7eb15e1369f1e4841088eafdb6ef3d4554be8",
    character: "f412e66d50622546fa5bfeb35439bac889b41112e2f5c3ba5f2cebeb00621e8d",
  };

  it.each(Object.keys(FINGERPRINTS) as (keyof typeof TEMPLATE_CRAFT)[])("comes from writing-prompts' %s reference, word for word as before", (part) => {
    const file = readFileSync(join(SKILLS_ROOT, "writing-prompts", "references", `${part}.md`), "utf8").trim();
    expect(TEMPLATE_CRAFT[part]).toBe(file);
    expect(createHash("sha256").update(TEMPLATE_CRAFT[part]).digest("hex")).toBe(FINGERPRINTS[part]);
  });
});
