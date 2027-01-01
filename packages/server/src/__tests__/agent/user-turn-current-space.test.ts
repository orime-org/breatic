// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a message tells the model about the user's Spaces once it carries no
 * Space content (inner#2258): the Space list with the current Space marked by
 * `current_space_id`, and on a canvas the selected nodes by id, name and type,
 * whose content the model reads with the read tool when it needs it.
 */

import { describe, it, expect } from "vitest";

import { continuationMessageForModel, userTurnForModel } from "@server/agent/user-turn.js";

const cast = { id: "c1", name: "Cast", kind: "canvas" as const };
const script = { id: "d1", name: "Script", kind: "document" as const };
const spaces = [cast, script];
const hero = { id: "n1", name: "Hero", type: "image" };
const brief = { id: "n2", name: "Brief", type: "text" };

/**
 * The turn's text for a message with these Space fields.
 * @param fields - The Space fields the message carries.
 * @returns The text.
 */
function turnText(fields: Record<string, unknown>): string {
  const content = userTurnForModel({ chips: [], message: "how should these change", spaces, spaces_total: 2, ...fields });
  if (typeof content !== "string") throw new Error("a turn without pictures is text");
  return content;
}

/**
 * The section of a turn that names the selected nodes, from its heading to the next.
 * @param text - The turn.
 * @returns The section, or empty when there is none.
 */
function selectedSection(text: string): string {
  const start = text.search(/^## [^\n]*selected/im);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + 1);
  return next < 0 ? text.slice(start) : text.slice(start, next);
}

describe("the current Space in the Space list", () => {
  it("is marked by the id the message names, with no content of its own", () => {
    const text = turnText({ current_space_id: "d1" });

    expect(text).toMatch(/- "Script" \(document, id: d1\) — \S/);
    expect(text).not.toMatch(/- "Cast" \(canvas, id: c1\) — /);
    expect(text).not.toContain("## The Space the user has open");
  });

  it("is marked the same way in the message a resumed segment opens with", () => {
    const text = continuationMessageForModel("clock", { spaces, spaces_total: 2, current_space_id: "c1" });

    expect(text).toMatch(/- "Cast" \(canvas, id: c1\) — \S/);
    expect(text).not.toContain("## The Space the user has open");
  });
});

describe("the nodes selected on the current canvas", () => {
  it("are listed by id, name and type, with word that their content is read with the read tool", () => {
    const section = selectedSection(turnText({ current_space_id: "c1", selected_nodes: [hero, brief] }));

    for (const node of [hero, brief]) {
      const line = section.split("\n").find((l) => l.includes(node.id)) ?? "";
      expect(line).toContain(node.id);
      expect(line).toContain(node.name);
      expect(line).toContain(node.type);
    }
    expect(section).toContain("request_space_content");
  });

  it("go before the user's words", () => {
    const text = turnText({ current_space_id: "c1", selected_nodes: [hero] });

    expect(text.search(/^## [^\n]*selected/im)).toBeGreaterThan(text.indexOf("## Spaces in this project"));
    expect(text.search(/^## [^\n]*selected/im)).toBeLessThan(text.indexOf("## User message"));
  });

  it("have a section only when some are selected", () => {
    expect(selectedSection(turnText({ current_space_id: "c1", selected_nodes: [hero] }))).toContain("n1");
    expect(selectedSection(turnText({ current_space_id: "c1" }))).toBe("");
    expect(selectedSection(turnText({ current_space_id: "c1", selected_nodes: [] }))).toBe("");
  });

  it("are listed in the message a resumed segment opens with too", () => {
    const text = continuationMessageForModel("clock", { spaces, spaces_total: 2, current_space_id: "c1", selected_nodes: [hero] });

    expect(selectedSection(text)).toContain("n1");
  });
});

describe("a Space whose content cannot be read", () => {
  it("says so on its own line of the list, current or not, so the model never guesses what it holds", () => {
    const cut = { id: "t1", name: "Cut", kind: "timeline" as const };
    const scene = { id: "s1", name: "Scene", kind: "3d" as const };
    const motion = { id: "m1", name: "Intro", kind: "web_animation" as const };
    const content = userTurnForModel({ chips: [], message: "trim it to 30s", spaces: [cut, scene, motion, script], spaces_total: 4, current_space_id: "s1" });
    if (typeof content !== "string") throw new Error("a turn without pictures is text");

    expect(content).toMatch(/- "Scene" \(3d, id: s1\)[^\n]*cannot be read/);
    expect(content).toMatch(/- "Intro" \(web_animation, id: m1\)[^\n]*cannot be read/);
    expect(content).not.toMatch(/- "Cut" \(timeline, id: t1\)[^\n]*cannot be read/);
    expect(content).not.toMatch(/- "Script" \(document, id: d1\)[^\n]*cannot be read/);
  });

  it("when current, also has a section of its own saying its content cannot be read", () => {
    const scene = { id: "s1", name: "Scene", kind: "3d" as const };
    const section = '## The Space the user has open: "Scene" (3d)\n\nThe content of a 3d Space cannot be read.';
    const turn = userTurnForModel({ chips: [], message: "move the camera", spaces: [scene, script], spaces_total: 2, current_space_id: "s1" });
    const resumed = continuationMessageForModel("clock", { spaces: [scene, script], spaces_total: 2, current_space_id: "s1" });

    expect(turn).toContain(section);
    expect(resumed).toContain(section);
    expect(turnText({ current_space_id: "c1" })).not.toContain("## The Space the user has open");
  });

  it("is not said of a 3D Space to a local Agent, which reads it with a tool of its own (inner#2488)", () => {
    const scene = { id: "s1", name: "Scene", kind: "3d" as const };
    const motion = { id: "m1", name: "Intro", kind: "web_animation" as const };
    const turn = { chips: [], message: "make this red", spaces: [scene, motion], spaces_total: 2, current_space_id: "s1", selected_objects: [{ id: "o1", name: "Chair" }], selected_objects_total: 3 };
    const local = userTurnForModel({ ...turn, runsOn: "local" }) as string;
    expect(local).not.toMatch(/"Scene"[^\n]*cannot be read/);
    expect(local).toMatch(/"Intro"[^\n]*cannot be read/);
    for (const part of ["Chair", "o1", "2 more selected", "read_scene"]) expect(selectedSection(local)).toContain(part);
    // The online one cannot read or change them.
    expect(userTurnForModel(turn)).not.toContain("o1");
    expect(userTurnForModel({ ...turn, spaces: [script], current_space_id: "d1", selected_objects: undefined, runsOn: "local" })).not.toContain("read_scene");
  });

  it("is never said of a current Timeline, which the model reads (inner#1451)", () => {
    const cut = { id: "t1", name: "Cut", kind: "timeline" as const };
    const turn = userTurnForModel({ chips: [], message: "trim it to 30s", spaces: [cut, script], spaces_total: 2, current_space_id: "t1" });

    expect(turn).not.toContain("cannot be read");
  });
});
