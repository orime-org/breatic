// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The structured record of a canvas the agent read (inner#2039 design 5.1):
 * beside the words the model reads, the page sends each read node's fields,
 * which the server keeps and a canvas proposal on existing nodes is checked
 * against. It travels on a read canvas in the answer to a Space request
 * (`canvas`), the way a read document carries its `blocks`.
 */
import { describe, it, expect } from "vitest";

import { readCanvasSchema, sharedSpaceSchema, type ReadCanvas } from "@shared/index.js";

/** A canvas as one read showed it: a picture, a generation fed by it, a text node and a video with shots. */
const READ: ReadCanvas = {
  spaceId: "c1",
  spaceName: "Cast",
  nodes: [
    {
      id: "n-photo",
      type: "image",
      name: "Photo",
      locked: false,
      content: "https://resource.example/image/2026-12-07/1_photo.png",
      partial: false,
      cut: [],
    },
    {
      id: "n-hero",
      type: "image",
      name: "Hero",
      locked: true,
      content: "https://resource.example/image/2026-12-07/1_hero.png",
      generation: {
        mode: "i2i",
        model: "nano-banana-pro-edit-ultra",
        params: { resolution: "1k" },
        prompt: "Restyle Photo as ink wash.",
        outputCount: 2,
      },
      partial: false,
      cut: ["prompt"],
    },
    { id: "n-note", type: "text", name: "Note", locked: false, text: "Opening line.", partial: false, cut: [] },
    {
      id: "n-clip",
      type: "video",
      name: "Clip",
      locked: false,
      generation: {
        mode: "t2v",
        model: "some-video-model",
        params: {},
        shots: [{ prompt: "A wide shot.", duration: 5 }],
        lines: [{ speaker: 1, prompt: "Hello there." }],
        outputCount: 1,
      },
      partial: true,
      cut: [],
    },
  ],
  edges: [{ source: "n-photo", target: "n-hero" }],
};

/** Every canvas reduction at zero. */
const WHOLE_CANVAS = {
  selected_total: 0,
  selected_whole: 0,
  slim: false,
  texts_cut: 0,
  names_only: 0,
  edges_not_listed: 0,
  nodes_not_listed: 0,
  groups_not_listed: 0,
};

/** A whole canvas, read, as the page answers it today. */
const READ_CANVAS = {
  id: "c1",
  name: "Cast",
  kind: "canvas",
  state: "read",
  content: "{\"nodes\":[]}",
  total_chars: 12,
  detail: WHOLE_CANVAS,
};

/** A whole document, read. */
const READ_DOCUMENT = {
  id: "d1",
  name: "Storyboard",
  kind: "document",
  state: "read",
  content: "<!-- b:1 -->\n# Scene 1",
  total_chars: 22,
  blocks: [{ id: "b1", type: "heading", text: "Scene 1", lossy: false, partial: false }],
};

/**
 * The first node of the record with some fields replaced.
 * @param fields - The fields to replace or add.
 * @returns The record, its first node changed.
 */
function withFirstNode(fields: Record<string, unknown>): unknown {
  return { ...READ, nodes: [{ ...READ.nodes[0], ...fields }, ...READ.nodes.slice(1)] };
}

describe("readCanvasSchema", () => {
  it("keeps every field of every node and edge as the page sent it", () => {
    expect(readCanvasSchema.parse(READ)).toEqual(READ);
  });

  it("takes a node holding nothing: no content, no text, no generation", () => {
    const empty = { id: "n-empty", type: "image", name: "Empty", locked: false, partial: false, cut: [] };
    expect(readCanvasSchema.parse({ ...READ, nodes: [empty], edges: [] })).toEqual({ ...READ, nodes: [empty], edges: [] });
  });

  it("names the canvas it read", () => {
    const { spaceId: _id, ...noId } = READ;
    const { spaceName: _name, ...noName } = READ;
    expect(readCanvasSchema.safeParse(noId).success).toBe(false);
    expect(readCanvasSchema.safeParse(noName).success).toBe(false);
  });

  it("refuses a node without its id, type, name or lock", () => {
    for (const field of ["id", "type", "name", "locked"]) {
      const node: Record<string, unknown> = { ...READ.nodes[0] };
      delete node[field];
      expect(readCanvasSchema.safeParse({ ...READ, nodes: [node] }).success, field).toBe(false);
    }
  });

  it("writes a prompt as words, the way serializePromptFragment writes it, not as proposal segments", () => {
    const hero = READ.nodes[1];
    const segments = { ...hero, generation: { ...hero?.generation, prompt: [{ text: "Restyle " }, { ref: 0 }] } };
    expect(readCanvasSchema.safeParse({ ...READ, nodes: [segments] }).success).toBe(false);
  });

  it("says whether a node went to the model as its name alone, as a boolean", () => {
    expect(readCanvasSchema.safeParse(withFirstNode({ partial: "yes" })).success).toBe(false);
  });

  it("lists the fields whose words the model was sent cut short, by name", () => {
    expect(readCanvasSchema.parse(withFirstNode({ cut: ["prompt", "shots", "text"] }))).toEqual(withFirstNode({ cut: ["prompt", "shots", "text"] }));
    expect(readCanvasSchema.safeParse(withFirstNode({ cut: [3] })).success).toBe(false);
  });

  it("carries each edge by the ids of its two ends", () => {
    expect(readCanvasSchema.safeParse({ ...READ, edges: [{ source: "n-photo" }] }).success).toBe(false);
    expect(readCanvasSchema.safeParse({ ...READ, edges: [{ fromIndex: 0, toIndex: 1 }] }).success).toBe(false);
  });
});

describe("a read Space's canvas record (inner#2039 design 5.1)", () => {
  it("is kept on a read canvas, beside what the model reads", () => {
    const parsed = sharedSpaceSchema.safeParse({ ...READ_CANVAS, canvas: READ });
    expect(parsed.success).toBe(true);
    expect((parsed.data as Record<string, unknown> | undefined)?.canvas).toEqual(READ);
  });

  it("is refused on a read document, as a structural refusal", () => {
    const parsed = sharedSpaceSchema.safeParse({ ...READ_DOCUMENT, canvas: READ });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.some((issue) => issue.code === "custom" && issue.params?.requestShape === true)).toBe(true);
  });

  it("is refused when it does not hold together", () => {
    expect(sharedSpaceSchema.safeParse({ ...READ_CANVAS, canvas: { ...READ, nodes: [{ id: "n1" }] } }).success).toBe(false);
  });
});
