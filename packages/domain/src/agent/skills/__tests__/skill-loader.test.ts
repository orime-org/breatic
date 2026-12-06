// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The skills under the repository's `skills/` directory (inner#2139): each is
 * an agentskills.io `SKILL.md` the agent reads on demand. These cases hold
 * every skill to the format, to the templates it names and to text the agent
 * can use wherever it runs.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { GENERATION_TEMPLATES } from "@breatic/shared";

import { loadSkills, SKILLS_ROOT, type Skill } from "@domain/agent/skills/skill-loader.js";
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
  return [skill.body, ...skill.references.values()];
}

describe("the skill set", () => {
  it("has the five creation flows and the two methods", () => {
    for (const name of FLOWS) expect(byName.get(name)?.kind, name).toBe("flow");
    for (const name of METHODS) expect(byName.get(name)?.kind, name).toBe("method");
  });
});

describe.each(skills.map((skill) => [skill.name, skill] as const))("the skill %s", (_name, skill) => {
  it("keeps its references one level deep, as markdown files", () => {
    for (const file of skill.references.keys()) expect(file).toMatch(/^[a-z0-9-]+\.md$/);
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
  it("names templates that exist, the same ones in its header and its stages", () => {
    expect(skill.templates.length).toBeGreaterThan(0);
    for (const id of skill.templates) expect(templateIds.has(id), id).toBe(true);
    const named = new Set([...skill.body.matchAll(/`([a-z0-9-]+)`/g)].map((found) => found[1]));
    expect(named).toEqual(new Set(skill.templates));
  });

  it("says where to start from the user's material, the stages, and how to pick up again", () => {
    expect(skill.body).toMatch(/^## Where to start$/m);
    expect(skill.body).toMatch(/^## Stages$/m);
    expect(skill.body).toMatch(/^## Picking up$/m);
  });

  it("starts and picks up along the route get_skill lays out, not down its list", () => {
    const section = (title: string): string => skill.body.split(`## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
    expect(section("Where to start")).toMatch(/\bon the route\b/);
    expect(section("Picking up")).toMatch(/\bfirst piece on the route\b/);
    expect(section("Picking up")).not.toMatch(/\bmeans? that stage is done\b/);
  });

  it("uses a result the user brings as they wrote it, filling what it leaves open later", () => {
    const start = skill.body.split("## Where to start\n")[1]?.split("\n## ")[0] ?? "";
    expect(start).toMatch(/A result the user brings stands as they wrote it: it is not written again or put to them to confirm, and what it leaves open is filled in by the stage that uses it next\./);
  });

  it("gives the user something to see and pick in its first stage", () => {
    const stages = skill.body.split("## Stages\n")[1]?.split("\n## ")[0] ?? "";
    expect(stages.split("\n2. ")[0]).toMatch(/\bpicks?\b/);
  });
});

describe.each(["ad-film", "ecommerce-promo", "film", "short-drama"])("the flow %s", (name) => {
  it("puts its first words and the look to the user in one reply, whose answer confirms the words", () => {
    const first = byName.get(name)?.body.split("## Stages\n")[1]?.split("\n## ")[0]?.split("\n2. ")[0] ?? "";
    expect(first).toMatch(/In the same step the (look|hero picture) is (settled|made)\b/);
    expect(first).toMatch(/Checkpoint: .+ are put to the user in the same reply, which says the .+ go(es)? on as written unless the user changes (it|them); the user's answer picks the .+ and confirms the .+ with any change it carries\.$/m);
    expect(first).not.toMatch(/for the user to confirm/);
  });
});

describe.each(["ad-film", "ecommerce-promo"])("the flow %s", (name) => {
  it("builds what it says of the product only on the facts the user gives", () => {
    const stages = byName.get(name)?.body.split("## Stages\n")[1]?.split("\n## ")[0] ?? "";
    expect(stages.split("\n2. ")[0]).toMatch(/Built on the facts the user gives about the product \(what it does, its specs\)/);
  });
});

describe("the flow ecommerce-promo", () => {
  it("makes the hero picture from the user's photo, or with none from the picture they pick once the look is settled", () => {
    const stages = byName.get("ecommerce-promo")?.body.split("## Stages\n")[1]?.split("\n## ")[0] ?? "";
    expect(stages.split("\n2. ")[0]).toMatch(/`product-hero-still` from the user's photo or, with no photo, from the picture the user picks while the product's look is settled first/);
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

describe("reading a skills directory", () => {
  /**
   * A skills directory with one skill written as given.
   * @param skillText - Its SKILL.md.
   * @param files - Its references/ entries: a name and its text, or a name and null for a directory.
   * @returns The directory.
   */
  function skillsDir(skillText: string, files: [string, string | null][] = []): string {
    const root = mkdtempSync(join(tmpdir(), "skills-"));
    mkdirSync(join(root, "demo", "references"), { recursive: true });
    writeFileSync(join(root, "demo", "SKILL.md"), skillText);
    for (const [name, text] of files) {
      if (text === null) mkdirSync(join(root, "demo", "references", name));
      else writeFileSync(join(root, "demo", "references", name), text);
    }
    return root;
  }
  const HEADER = ["---", "name: demo", "description: A demo.", "license: MIT", "metadata:", "  kind: method", '  asks: "a demo"', "---", "", "The body."];

  it("reads a SKILL.md saved with Windows line ends and a byte order mark", () => {
    const [skill] = loadSkills(skillsDir("\uFEFF" + HEADER.join("\r\n")));
    expect(skill?.name).toBe("demo");
    expect(skill?.body).toBe("The body.");
  });

  it("keeps only markdown files from references/", () => {
    const [skill] = loadSkills(skillsDir(HEADER.join("\n"), [["craft.md", "Craft."], [".DS_Store", "binary"], ["nested", null]]));
    expect([...(skill?.references.keys() ?? [])]).toEqual(["craft.md"]);
  });

  it("holds a skill to having the user's words for it", () => {
    const root = skillsDir(HEADER.filter((line) => !line.startsWith("  asks")).join("\n"));
    expect(() => loadSkills(root)).toThrow(/skills\/demo\/SKILL\.md header/);
  });

  it("names the skill whose header does not hold", () => {
    const root = skillsDir(HEADER.join("\n").replace("kind: method", "kind: workflow"));
    expect(() => loadSkills(root)).toThrow(/skills\/demo\/SKILL\.md/);
  });

  it("reads the references once, when the skills are loaded", () => {
    const root = skillsDir(HEADER.join("\n"), [["craft.md", "Craft."]]);
    const [skill] = loadSkills(root);
    rmSync(join(root, "demo", "references", "craft.md"));
    expect(skill?.references.get("craft.md")).toBe("Craft.");
  });
});
