// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading a skill (inner#2139): the tool's description indexes every skill
 * in one line, and the full text, or one of its references, is read only when
 * the agent means to use it.
 */
import { describe, expect, it } from "vitest";

import type { Skill } from "@domain/agent/skills/skill-catalog.js";
import { makeGetSkill } from "@domain/agent/tools/get-skill.js";
import { BASELINE_TOOLS } from "@domain/agent/tools/index.js";
import { GET_SKILL } from "@domain/agent/tools/tool-names.js";

const references: Record<string, string> = { "shots.md": "How to write a shot list." };
const flow: Skill = {
  name: "ad-film",
  description: "Make an ad film from a brief to the finished cut.",
  license: "LicenseRef-Breatic-Source-Available-2.0",
  kind: "flow",
  asks: ["make an ad", "a commercial for my product"],
  offerWhen: ["they ask for one shot of a product they mean to advertise"],
  templates: ["product-ad-15s"],
  sources: [],
  body: "## Where to start\n\nFrom what they have.\n\n## Stages\n\n1. product-ad-15s\n\n## Picking up\n\nRead the canvas.",
  references: Object.keys(references),
  reference: (file) => {
    const text = references[file];
    if (text === undefined) throw new Error(`no ${file}`);
    return text;
  },
};

/**
 * Run the tool's execute as the SDK would.
 * @param input - The call's input.
 * @returns What it answers.
 */
async function call(input: { name: string; file?: string }): Promise<unknown> {
  const tool = makeGetSkill([flow]);
  return tool.execute!(input, { toolCallId: "c1", messages: [] } as never);
}

describe("get_skill", () => {
  it("is one of the agent's baseline tools", () => {
    expect(BASELINE_TOOLS).toContain(GET_SKILL);
  });

  it("indexes every skill by its name, what it does, the user's words for it and when it also fits", () => {
    const description = makeGetSkill([flow]).description ?? "";
    expect(description).toContain("ad-film");
    expect(description).toContain(flow.description);
    for (const ask of flow.asks) expect(description).toContain(ask);
    for (const fit of flow.offerWhen) expect(description).toContain(fit);
  });

  it("answers a skill's full text with the names of its references", async () => {
    const answer = String(await call({ name: "ad-film" }));
    expect(answer).toContain(flow.body);
    expect(answer).toContain("shots.md");
  });

  it("answers one reference of a skill", async () => {
    expect(String(await call({ name: "ad-film", file: "shots.md" }))).toBe(references["shots.md"]);
  });

  it("throws, naming the skills there are, for a skill that does not exist", async () => {
    await expect(call({ name: "nope" })).rejects.toThrow(/nope[\s\S]*ad-film/);
  });

  it("throws, naming its references, for a reference the skill does not have", async () => {
    await expect(call({ name: "ad-film", file: "nope.md" })).rejects.toThrow(/nope\.md[\s\S]*shots\.md/);
  });
});
