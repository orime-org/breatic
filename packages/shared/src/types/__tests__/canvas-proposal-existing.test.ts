// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal that names existing canvas nodes (inner#2039 design 5.2): a node
 * may stand for a node already on the canvas (`existing`), be run again
 * (`rerun`) or removed (`remove`), and carry what the check read of it
 * (`before`); the proposal names its canvas and the edges it removes. Which
 * nodes generate when the user presses Run is answered once, by `runsOnRun`.
 */
import fc from "fast-check";
import { describe, it, expect } from "vitest";

import { canvasProposalSchema, readRecordOf, runsOnRun, type ProposalNode, type ReadCanvasNode } from "@shared/index.js";

/** A proposal on canvas c1: a new generation fed by an existing picture, an existing generation changed, one removed. */
const ON_EXISTING = {
  spaceId: "c1",
  spaceName: "Cast",
  nodes: [
    { role: "source", type: "image", name: "Photo", existing: "n-photo" },
    {
      role: "generate",
      type: "image",
      name: "Hero",
      existing: "n-hero",
      prompt: [{ text: "A hero at dawn." }],
      before: { name: "Hero", generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt: "A hero on a cliff." } },
    },
    { role: "generate", type: "image", name: "Poster", existing: "n-poster", rerun: true, before: { name: "Poster", generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt: "A poster.", outputCount: 1 } } },
    {
      role: "written",
      type: "text",
      name: "Note",
      existing: "n-note",
      remove: true,
      before: { name: "Note", text: "Opening line." },
    },
    { role: "generate", type: "image", name: "Variant", mode: "t2i", model: "nano-banana-2", prompt: [{ text: "A variant." }] },
  ],
  edges: [{ fromIndex: 0, toIndex: 4, into: "pool" }],
  removeEdges: [{ fromIndex: 1, toIndex: 2 }],
  rationale: "Why",
  groupName: "Hero",
};

describe("canvasProposalSchema on existing nodes", () => {
  it("keeps the canvas a proposal names, by id and name", () => {
    const parsed = canvasProposalSchema.parse(ON_EXISTING) as Record<string, unknown>;
    expect(parsed.spaceId).toBe("c1");
    expect(parsed.spaceName).toBe("Cast");
  });

  it("keeps the edges it removes, by the indices of their ends", () => {
    const parsed = canvasProposalSchema.parse(ON_EXISTING) as Record<string, unknown>;
    expect(parsed.removeEdges).toEqual([{ fromIndex: 1, toIndex: 2 }]);
    expect(canvasProposalSchema.safeParse({ ...ON_EXISTING, removeEdges: [{ fromIndex: "n-hero", toIndex: 2 }] }).success).toBe(false);
  });

  it("keeps each node's existing id, rerun, remove and before", () => {
    const nodes = (canvasProposalSchema.parse(ON_EXISTING) as { nodes: Array<Record<string, unknown>> }).nodes;
    expect(nodes.map((node) => node.existing)).toEqual(["n-photo", "n-hero", "n-poster", "n-note", undefined]);
    expect(nodes.map((node) => node.rerun)).toEqual([undefined, undefined, true, undefined, undefined]);
    expect(nodes.map((node) => node.remove)).toEqual([undefined, undefined, undefined, true, undefined]);
    expect(nodes[1]?.before).toEqual({ name: "Hero", generation: { mode: "t2i", model: "nano-banana-2", params: {}, prompt: "A hero on a cliff." } });
    expect(nodes[3]?.before).toEqual({ name: "Note", text: "Opening line." });
  });

  it("takes rerun and remove only as true", () => {
    const at = (index: number, fields: Record<string, unknown>): unknown => ({
      ...ON_EXISTING,
      nodes: ON_EXISTING.nodes.map((node, i) => (i === index ? { ...node, ...fields } : node)),
    });
    expect(canvasProposalSchema.safeParse(at(2, { rerun: false })).success).toBe(false);
    expect(canvasProposalSchema.safeParse(at(3, { remove: false })).success).toBe(false);
  });

  it("refuses an existing id that is not a string", () => {
    const nodes = ON_EXISTING.nodes.map((node, i) => (i === 0 ? { ...node, existing: 7 } : node));
    expect(canvasProposalSchema.safeParse({ ...ON_EXISTING, nodes }).success).toBe(false);
  });
});

/** A new generate node. */
const NEW_GENERATION: ProposalNode = { role: "generate", type: "image", name: "Cat", mode: "t2i", model: "nano-banana-2", prompt: [{ text: "A cat." }] };

/** An existing generate node named and nothing else: referenced, unchanged. */
const REFERENCED: ProposalNode = { role: "generate", type: "image", name: "Hero", existing: "n-hero" };

/** Each generation setting, with a value an existing node could be changed to. */
const SETTINGS: Readonly<Record<string, unknown>> = {
  mode: "i2i",
  model: "nano-banana-pro-edit-ultra",
  params: { resolution: "2k" },
  prompt: [{ text: "A hero at dawn." }],
  shots: [{ prompt: [{ text: "A wide shot." }], duration: 5 }],
  lines: [{ speaker: 1, prompt: [{ text: "Hello." }] }],
  outputCount: 2,
  fills: { image: [0] },
};

describe("runsOnRun (inner#2039 design 5.2)", () => {
  it("runs a new generate node", () => {
    expect(runsOnRun(NEW_GENERATION)).toBe(true);
  });

  it("runs no new source or written node", () => {
    expect(runsOnRun({ role: "source", type: "image", name: "Photo" })).toBe(false);
    expect(runsOnRun({ role: "written", type: "text", name: "Note", prompt: [{ text: "Words." }] })).toBe(false);
  });

  it.each(Object.keys(SETTINGS))("runs an existing generate node whose %s changes", (setting) => {
    expect(runsOnRun({ ...REFERENCED, [setting]: SETTINGS[setting] })).toBe(true);
  });

  it("runs an existing generate node marked rerun", () => {
    expect(runsOnRun({ ...REFERENCED, rerun: true })).toBe(true);
  });

  it("does not run an existing generate node that is only renamed", () => {
    expect(runsOnRun({ ...REFERENCED, name: "Hero, renamed" })).toBe(false);
  });

  it("does not run an existing generate node that is only referenced", () => {
    expect(runsOnRun(REFERENCED)).toBe(false);
  });

  it("does not run an existing source node, nor an existing written node whose words change", () => {
    expect(runsOnRun({ role: "source", type: "image", name: "Photo", existing: "n-photo" })).toBe(false);
    expect(runsOnRun({ role: "written", type: "text", name: "Note", existing: "n-note", prompt: [{ text: "New words." }] })).toBe(false);
  });

  it("does not run an existing node being removed", () => {
    expect(runsOnRun({ ...REFERENCED, remove: true })).toBe(false);
  });

  it("runs an existing generate node exactly when a generation setting changes or it is marked rerun, whatever its name", () => {
    fc.assert(
      fc.property(
        fc.subarray(Object.keys(SETTINGS)),
        fc.boolean(),
        fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
        (changed, rerun, rename) => {
          const node: ProposalNode = {
            ...REFERENCED,
            ...(rename === undefined ? {} : { name: rename }),
            ...Object.fromEntries(changed.map((key) => [key, SETTINGS[key]])),
            ...(rerun ? { rerun: true as const } : {}),
          };
          expect(runsOnRun(node)).toBe(changed.length > 0 || rerun);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("a node's before, as the read record it is (implementation adversary round 4)", () => {
  /** A generation node as a read records it, every field the read can carry set. */
  const READ: ReadCanvasNode = {
    id: "n-clip",
    type: "video",
    name: "Clip",
    locked: true,
    content: "https://ours.example/video/clip.mp4",
    generation: {
      mode: "t2v",
      model: "kling",
      params: { duration: 5 },
      prompt: "A cat walks.",
      multiShot: false,
      heldShots: [{ prompt: "In.", duration: 3 }],
      outputCount: 2,
      promptsByMode: { t2v: "A cat walks." },
      lyricsByMode: { t2v: "La." },
      slots: { i2v: { image: "https://ours.example/image/frame.png" } },
    },
    mentions: { "n-photo": "Cover" },
    partial: true,
    cut: ["prompt"],
  };

  it("is the node read, without how it reached the model and without its lock", () => {
    const { id: _id, type: _type, locked: _locked, partial: _partial, cut: _cut, ...fields } = READ;
    expect(readRecordOf(READ)).toEqual(fields);
  });

  it("keeps every field of the record through the proposal's schema", () => {
    const record = readRecordOf(READ);
    const parsed = canvasProposalSchema.parse({
      ...ON_EXISTING,
      nodes: [{ role: "generate", type: "video", name: "Clip", existing: "n-clip", rerun: true, before: record }],
      edges: [],
    });
    expect(parsed.nodes[0]?.before).toEqual(record);
  });
});
