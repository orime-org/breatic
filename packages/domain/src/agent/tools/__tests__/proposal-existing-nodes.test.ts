// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas proposal on nodes already on the canvas (inner#2039 design 5.3).
 *
 * The tool is handed each canvas this conversation read (`readCanvases`), and
 * checks every node a proposal names by id (`existing`) against that record:
 * what was never read is turned away to be read first, what was read but does
 * not hold is refused with the rule and the facts read, and what holds is
 * answered with what the node held when it was read (`before`), the canvas it
 * goes to, and a price for each node that runs when the user presses Run
 * (`runsOnRun`). Every case goes through the tool's own `execute`, the way
 * the SDK calls it, after the input schema the SDK holds it to.
 */
import fc from "fast-check";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadLocales } from "@breatic/core";
import { GENERATION_NODE_MODES, PANEL_EDITOR_PARAM, setLocale, toolFailureOf, type ProposalAnswer, type ReadCanvas } from "@breatic/shared";

import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import { estimateModelCredits } from "@domain/model-catalog/model-catalog.js";
import { modelsForMode } from "@domain/model-catalog/mode-catalog.js";
import type { MaterialFacts } from "../propose-canvas-action.js";
import { inputSchema } from "../proposal-input.js";

const PHOTO = "https://resource.example/image/2026-12-07/1_photo.png";
const HERO = "https://resource.example/image/2026-12-07/1_hero.png";
const POSTER = "https://resource.example/image/2026-12-07/1_poster.png";
const LOCKED = "https://resource.example/image/2026-12-07/1_locked.png";
const SLIM = "https://resource.example/image/2026-12-07/1_slim.png";
const LONG = "https://resource.example/image/2026-12-07/1_long.png";
const STALE = "https://resource.example/image/2026-12-07/1_stale.png";

/** The registration of every picture on the canvas, should the check ask the ledger about one. */
const FACTS: ReadonlyMap<string, MaterialFacts> = new Map(
  [PHOTO, HERO, POSTER, LOCKED, SLIM, LONG, STALE].map((url) => [
    url,
    { kind: "image", media: { coverUrl: null, width: 1024, height: 1024, duration: null, mimeType: "image/png", size: 1000 } } satisfies MaterialFacts,
  ]),
);
const { materialFacts } = vi.hoisted(() => ({ materialFacts: vi.fn() }));
vi.mock("@domain/asset/material-facts.js", () => ({ materialFacts }));

const { makeProposeCanvasAction } = await import("../propose-canvas-action.js");

beforeEach(() => {
  loadLocales();
  setLocale("en");
  useFullCatalog();
  materialFacts.mockImplementation(async (_studioId: string, urls: readonly string[]) => new Map(urls.flatMap((url) => {
    const facts = FACTS.get(url);
    return facts === undefined ? [] : [[url, facts] as const];
  })));
});

afterAll(() => {
  restoreProcessEnv();
});

/** The hero's generation settings as the canvas held them when read. */
const HERO_GEN = { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k", aspect_ratio: "1:1" }, prompt: "A hero on a cliff.", outputCount: 1, promptsByMode: { t2i: "A hero on a cliff." } };
/** The poster's. */
const POSTER_GEN = { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" }, prompt: "A poster of the hero.", outputCount: 1 };

/** Canvas c1 as this conversation read it. */
const CANVAS: ReadCanvas = {
  spaceId: "c1",
  spaceName: "Cast",
  nodes: [
    // Every picture node reads with the mode and model its panel would open on, an uploaded one included.
    { id: "n-photo", type: "image", name: "Photo", locked: false, content: PHOTO, generation: { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" } }, partial: false, cut: [] },
    { id: "n-hero", type: "image", name: "Hero", locked: false, content: HERO, generation: HERO_GEN, partial: false, cut: [] },
    { id: "n-poster", type: "image", name: "Poster", locked: false, content: POSTER, generation: POSTER_GEN, partial: false, cut: [] },
    { id: "n-note", type: "text", name: "Note", locked: false, text: "Opening line.", partial: false, cut: [] },
    { id: "n-locked", type: "image", name: "Locked", locked: true, content: LOCKED, generation: HERO_GEN, partial: false, cut: [] },
    // Sent to the model as its id, type and name only; its fields are still recorded whole.
    { id: "n-slim", type: "image", name: "Slim", locked: false, content: SLIM, generation: HERO_GEN, partial: true, cut: [] },
    // Its prompt reached the model cut short.
    { id: "n-long", type: "image", name: "Long", locked: false, content: LONG, generation: { ...HERO_GEN, prompt: "A very long prompt about a hero." }, partial: false, cut: ["prompt"] },
    // Holding a value its model no longer offers.
    { id: "n-stale", type: "image", name: "Stale", locked: false, content: STALE, generation: { ...HERO_GEN, params: { resolution: "9k" } }, partial: false, cut: [] },
  ],
  edges: [{ source: "n-hero", target: "n-poster" }],
};

/**
 * One node of the read canvas.
 * @param id - Its id.
 * @returns The node.
 * @throws {Error} When the canvas has no such node.
 */
function readNode(id: string): ReadCanvas["nodes"][number] {
  const found = CANVAS.nodes.find((node) => node.id === id);
  if (found === undefined) throw new Error(`no node ${id} in the fixture`);
  return found;
}

/**
 * A proposal node standing for an existing node: its role and type as read,
 * no name, and only the fields given.
 * @param id - The node's id on the canvas.
 * @param fields - What the proposal changes or marks.
 * @returns The proposal node, as the model would send it.
 */
function at(id: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  const read = readNode(id);
  const role = read.type === "text" ? "written" : read.generation?.prompt === undefined ? "source" : "generate";
  return { role, type: read.type, existing: id, ...fields };
}

/** A new generation, so a proposal that otherwise only removes or rewrites words still generates something. */
const CAT = { role: "generate", type: "image", name: "Cat", mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" }, prompt: [{ text: "A cat." }] };

/**
 * A new picture edit.
 * @param fields - Its fills, prompt or anything else to add.
 * @returns The node.
 */
function edit(fields: Record<string, unknown>): Record<string, unknown> {
  return { role: "generate", type: "image", name: "Edit", mode: "i2i", model: "nano-banana-pro-edit-ultra", prompt: [{ text: "Edit it." }], ...fields };
}

/** A new edit drawing the node at index 0 from its pool, by an edge and a ref. */
const RESTYLE_FIRST = edit({ prompt: [{ text: "Restyle " }, { ref: 0 }] });

/**
 * A proposal on canvas c1.
 * @param nodes - Its nodes.
 * @param extra - Edges, removeEdges, or a different space_id.
 * @returns What the model would send.
 */
function onCanvas(nodes: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { space_id: "c1", nodes, edges: [], rationale: "r", groupName: "g", ...extra };
}

/**
 * The tool's answer, as the SDK would reach it: the input held to the schema, then `execute` with the turn's context.
 * @param sent - What the model sent.
 * @param readCanvases - The canvases this conversation read.
 * @returns The answer.
 */
async function propose(sent: Record<string, unknown>, readCanvases: ReadCanvas[] = [CANVAS]): Promise<ProposalAnswer> {
  const execute = makeProposeCanvasAction().execute;
  if (!execute) throw new Error("no execute");
  const run = execute as unknown as (input: unknown, options: unknown) => Promise<ProposalAnswer>;
  return Promise.resolve().then(() => run(inputSchema.parse(sent), { toolCallId: "t", messages: [], context: { studioId: "s1", readCanvases } }));
}

/**
 * A placed answer.
 * @param pending - The call.
 * @returns The answer.
 * @throws {Error} When the proposal is refused, with its reason.
 */
async function placed(pending: Promise<ProposalAnswer>): Promise<Extract<ProposalAnswer, { placed: true }>> {
  const answer = await pending;
  if (!answer.placed) throw new Error(`refused: ${answer.reason}`);
  return answer;
}

/**
 * Why an answer was refused.
 * @param pending - The call.
 * @returns The reason.
 * @throws {Error} When the proposal is placed.
 */
async function refusal(pending: Promise<ProposalAnswer>): Promise<string> {
  const answer = await pending;
  if (answer.placed) throw new Error("expected a refusal, got a placed proposal");
  return answer.reason;
}

/**
 * What a failed call carries.
 * @param pending - The call.
 * @returns Its failure.
 * @throws {Error} When the call succeeded.
 */
async function failureOf(pending: Promise<unknown>): Promise<ReturnType<typeof toolFailureOf>> {
  const err = await pending.then(
    () => {
      throw new Error("expected the call to fail");
    },
    (e: unknown) => e,
  );
  return toolFailureOf(err);
}

/**
 * The before an answer's node carries.
 * @param answer - The placed answer.
 * @param index - The node's index.
 * @returns Its before.
 */
function beforeOf(answer: Extract<ProposalAnswer, { placed: true }>, index: number): unknown {
  return (answer.nodes[index] as Record<string, unknown> | undefined)?.before;
}

/**
 * A node of a read canvas as a proposal's before carries it: everything read but how it reached the model.
 * @param canvas - The canvas read.
 * @param id - The node.
 * @returns Its fields.
 * @throws {Error} When the canvas has no such node.
 */
function recordOf(canvas: ReadCanvas, id: string): Record<string, unknown> {
  const found = canvas.nodes.find((node) => node.id === id);
  if (found === undefined) throw new Error(`no node ${id} in the fixture`);
  const { id: _id, type: _type, locked: _locked, partial: _partial, cut: _cut, ...fields } = found;
  return fields;
}

const NEW_PROMPT = [{ text: "A hero at dawn." }];

describe("the canvas a proposal on existing nodes names (design 5.3 row 1)", () => {
  it("is turned away when this conversation has not read it, saying to read it first", async () => {
    const failure = await failureOf(propose(onCanvas([at("n-hero", { prompt: NEW_PROMPT })], { space_id: "c9" })));
    expect(failure).toMatchObject({ kind: "turned_away" });
    expect(failure?.forModel).toContain("c9");
    expect(failure?.forModel).toMatch(/read/i);
  });

  it("is turned away when the conversation has read no canvas at all", async () => {
    const failure = await failureOf(propose(onCanvas([at("n-hero", { prompt: NEW_PROMPT })]), []));
    expect(failure).toMatchObject({ kind: "turned_away" });
    expect(failure?.forModel).toContain("c1");
  });

  it("is named in the answer by its id and name, and each node keeps the id it stands for", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { prompt: NEW_PROMPT })])));
    expect((answer as Record<string, unknown>).spaceId).toBe("c1");
    expect((answer as Record<string, unknown>).spaceName).toBe("Cast");
    expect((answer.nodes[0] as Record<string, unknown> | undefined)?.existing).toBe("n-hero");
  });
});

describe("a node the read of its canvas did not show (design 5.3 row 2)", () => {
  it("is turned away, naming the node and saying to read it by node_ids", async () => {
    const failure = await failureOf(propose(onCanvas([{ role: "generate", type: "image", existing: "n-gone", prompt: NEW_PROMPT }])));
    expect(failure).toMatchObject({ kind: "turned_away" });
    expect(failure?.forModel).toContain("n-gone");
    expect(failure?.forModel).toContain("node_ids");
    // A node an earlier proposal changed is dropped from what was read, so the Agent is told why one it read is missing.
    expect(failure?.forModel).toMatch(/proposal .*changed/);
  });
});

describe("a node read as its name alone (design 5.3 row 3)", () => {
  it.each([
    ["changed", [at("n-slim", { prompt: NEW_PROMPT })]],
    ["run again", [at("n-slim", { rerun: true })]],
    ["removed", [at("n-slim", { remove: true }), CAT]],
  ])("is turned away when %s, to be read whole first", async (_what, nodes) => {
    const failure = await failureOf(propose(onCanvas(nodes)));
    expect(failure).toMatchObject({ kind: "turned_away" });
    expect(failure?.forModel).toContain("n-slim");
  });

  it("is taken when only referenced", async () => {
    const answer = await placed(propose(onCanvas([at("n-slim"), RESTYLE_FIRST], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] })));
    expect((answer.nodes[0] as Record<string, unknown> | undefined)?.existing).toBe("n-slim");
  });
});

describe("a field whose words reached the model cut short (design 5.3 row 4)", () => {
  it("is turned away when the proposal replaces it, naming the node and the field", async () => {
    const failure = await failureOf(propose(onCanvas([at("n-long", { prompt: NEW_PROMPT })])));
    expect(failure).toMatchObject({ kind: "turned_away" });
    expect(failure?.forModel).toContain("n-long");
    expect(failure?.forModel).toContain("prompt");
  });

  it("does not stop a change to another field of the same node", async () => {
    const answer = await placed(propose(onCanvas([at("n-long", { params: { resolution: "2k" } })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-long"));
  });
});

describe("a proposal that does not hold against what was read (design 5.3 row 5)", () => {
  it("is refused when a node's type is not the type read, saying the type read", async () => {
    const reason = await refusal(propose(onCanvas([{ ...at("n-hero", { prompt: NEW_PROMPT }), type: "video" }])));
    expect(reason).toContain("image");
    expect(reason).toMatch(/n-hero|"Hero"/);
  });

  it("is refused when one id stands for two nodes", async () => {
    const reason = await refusal(propose(onCanvas([at("n-hero", { prompt: NEW_PROMPT }), at("n-hero", { name: "Hero again" })])));
    expect(reason).toContain("n-hero");
  });

  it("is refused when a removed node carries a change too", async () => {
    const reason = await refusal(propose(onCanvas([at("n-poster", { remove: true, prompt: NEW_PROMPT }), CAT])));
    expect(reason).toMatch(/remov/i);
    expect(reason).toMatch(/n-poster|"Poster"/);
  });

  it("is refused when an edge of the proposal uses a removed node", async () => {
    const reason = await refusal(propose(onCanvas([at("n-photo", { remove: true }), RESTYLE_FIRST], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] })));
    expect(reason).toMatch(/remov/i);
    expect(reason).toMatch(/n-photo|"Photo"/);
  });

  it("is refused when a ref of the proposal uses a removed node", async () => {
    const reason = await refusal(propose(onCanvas([at("n-photo", { remove: true }), { ...CAT, prompt: [{ text: "A cat like " }, { ref: 0 }] }])));
    expect(reason).toMatch(/remov/i);
    expect(reason).toMatch(/n-photo|"Photo"/);
  });

  it("is refused when fills of the proposal use a removed node", async () => {
    const reason = await refusal(propose(onCanvas([at("n-photo", { remove: true }), edit({ fills: { style_images: [0] } })])));
    expect(reason).toMatch(/remov/i);
    expect(reason).toMatch(/n-photo|"Photo"/);
  });

  it("is refused when an edge it removes is not among the edges read", async () => {
    // The read has Hero -> Poster; this asks for Poster -> Hero.
    const reason = await refusal(propose(onCanvas([at("n-poster"), at("n-hero", { prompt: NEW_PROMPT })], { removeEdges: [{ fromIndex: 0, toIndex: 1 }] })));
    expect(reason).toMatch(/n-poster|"Poster"/);
    expect(reason).toMatch(/n-hero|"Hero"/);
  });

  it("is refused when an edge it removes ends at a new node", async () => {
    const reason = await refusal(propose(onCanvas([CAT, at("n-hero", { prompt: NEW_PROMPT })], { removeEdges: [{ fromIndex: 0, toIndex: 1 }] })));
    expect(reason).toMatch(/"Cat"|node 0/);
  });

  it("is refused when it marks to run again a node that generates nothing, naming it", async () => {
    const reason = await refusal(propose(onCanvas([at("n-photo", { rerun: true }), CAT])));
    expect(reason).toContain('"Photo"');
    expect(reason).toContain("writes nothing in it");
    const text = await refusal(propose(onCanvas([at("n-note", { rerun: true }), CAT])));
    expect(text).toContain('"Note"');
  });

  it("takes the removal of an edge the read shows, and answers with it", async () => {
    const answer = await placed(propose(onCanvas([at("n-poster"), at("n-hero", { prompt: NEW_PROMPT })], { removeEdges: [{ fromIndex: 1, toIndex: 0 }] })));
    expect((answer as Record<string, unknown>).removeEdges).toEqual([{ fromIndex: 1, toIndex: 0 }]);
  });
});

describe("a node that runs on Run, taken into a slot (design 5.3 row 6)", () => {
  it.each([
    ["marked rerun", { rerun: true }],
    ["with a changed prompt", { prompt: NEW_PROMPT }],
  ])("is refused in fills when %s, saying it goes in by an edge with into", async (_what, fields) => {
    const reason = await refusal(propose(onCanvas([at("n-hero", fields), edit({ fills: { style_images: [0] } })])));
    expect(reason).toContain("fills");
    expect(reason).toContain("into");
    expect(reason).toMatch(/n-hero|"Hero"/);
  });

  it("is a new generation refused in fills as before", async () => {
    // New nodes only, so no canvas is named.
    const reason = await refusal(propose(onCanvas([CAT, edit({ fills: { style_images: [0] } })], { space_id: undefined })));
    expect(reason).toContain("fills");
  });

  it("is not an existing node only referenced: its result fills the slot (design 5.7)", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero"), edit({ fills: { style_images: [0] } })])));
    expect(answer.nodes[1]?.fills).toEqual({ style_images: [0] });
  });
});

describe("a node read as locked (design 5.3 row 7)", () => {
  it.each([
    ["changed", [at("n-locked", { prompt: NEW_PROMPT })]],
    ["run again", [at("n-locked", { rerun: true })]],
    ["removed", [at("n-locked", { remove: true }), CAT]],
  ])("is refused when %s, saying it is locked", async (_what, nodes) => {
    const reason = await refusal(propose(onCanvas(nodes)));
    expect(reason).toMatch(/lock/i);
    expect(reason).toMatch(/n-locked|"Locked"/);
  });

  it("is taken when only referenced: an edge from it is not held by the lock", async () => {
    const answer = await placed(propose(onCanvas([at("n-locked"), RESTYLE_FIRST], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] })));
    expect((answer.nodes[0] as Record<string, unknown> | undefined)?.existing).toBe("n-locked");
  });
});

describe("the generation settings an existing node ends with (design 5.3 row 8)", () => {
  it("are judged by what the proposal sends: a value read that the model no longer offers does not refuse a new prompt", async () => {
    await placed(propose(onCanvas([at("n-stale", { prompt: NEW_PROMPT })])));
    const reason = await refusal(propose(onCanvas([at("n-stale", { params: { resolution: "9k" } })])));
    expect(reason).toContain("\"9k\"");
  });

  it("refuse a param changed to a value the control does not offer", async () => {
    const reason = await refusal(propose(onCanvas([at("n-hero", { params: { resolution: "9k" } })])));
    expect(reason).toContain("\"9k\"");
  });

  it("take a param changed to a value the control offers", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { params: { resolution: "2k" } })])));
    expect((answer.nodes[0] as Record<string, unknown> | undefined)?.existing).toBe("n-hero");
  });
});

describe("what an existing node held when read, in the answer (design 5.2 before)", () => {
  it("is the whole node as read when the prompt changes", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { prompt: NEW_PROMPT })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-hero"));
  });

  it("is the whole node as read when only the name changes", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { name: "Hero at dawn" })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-hero"));
  });

  it("is the whole node as read when a param changes", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { params: { resolution: "2k" } })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-hero"));
  });

  it("is the whole node as read when the count changes", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { outputCount: 2 })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-hero"));
  });

  it("is the whole node as read when the model changes", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { model: "gpt-image-2.6-sunburst-text-to-image" })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-hero"));
  });

  it("is the whole node as read for a node run again", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { rerun: true })])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-hero"));
  });

  it("is the whole node as read for a generation removed", async () => {
    const answer = await placed(propose(onCanvas([at("n-poster", { remove: true }), CAT])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-poster"));
  });

  it("is the whole node as read for a text node removed", async () => {
    const answer = await placed(propose(onCanvas([at("n-note", { remove: true }), CAT])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-note"));
  });

  it("is the whole node as read when a text node's words are rewritten", async () => {
    const answer = await placed(propose(onCanvas([at("n-note", { prompt: [{ text: "A new opening." }] }), CAT])));
    expect(beforeOf(answer, 0)).toEqual(recordOf(CANVAS, "n-note"));
  });

  it("is nothing for a node only referenced", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero"), edit({ fills: { style_images: [0] } })])));
    expect(beforeOf(answer, 0)).toBeUndefined();
  });

  it("is the whole node as read whenever the proposal changes anything on it", async () => {
    const changes = { name: "Hero at dawn", prompt: NEW_PROMPT, outputCount: 2, params: { resolution: "2k" } };
    await fc.assert(
      fc.asyncProperty(fc.record({ name: fc.boolean(), prompt: fc.boolean(), outputCount: fc.boolean(), params: fc.boolean() }), async (picked) => {
        const keys = (Object.keys(picked) as Array<keyof typeof picked>).filter((key) => picked[key]);
        const answer = await placed(propose(onCanvas([at("n-hero", Object.fromEntries(keys.map((key) => [key, changes[key]]))), CAT])));
        expect(beforeOf(answer, 0)).toEqual(keys.length === 0 ? undefined : recordOf(CANVAS, "n-hero"));
      }),
      { numRuns: 40 },
    );
  });
});

describe("a field empty or in another mode when read (implementation adversary round 1, B)", () => {
  /** A generation read with no prompt and no count, a styled edit, and a node with words in two modes. */
  const BLANKS: ReadCanvas = {
    ...CANVAS,
    nodes: [
      ...CANVAS.nodes,
      { id: "n-blank", type: "image", name: "Blank", locked: false, content: HERO, generation: { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" } }, partial: false, cut: [] },
      {
        id: "n-styled",
        type: "image",
        name: "Styled",
        locked: false,
        content: POSTER,
        generation: { mode: "i2i", model: "nano-banana-pro-edit-ultra", params: { style_images: [STALE] }, prompt: "Keep the roof.", slots: { i2i: { style_images: [STALE] } } },
        partial: false,
        cut: [],
      },
      {
        id: "n-modes",
        type: "image",
        name: "Modes",
        locked: false,
        content: HERO,
        generation: { ...HERO_GEN, promptsByMode: { t2i: "A hero on a cliff.", i2i: "Keep the red roof." } },
        partial: false,
        cut: [],
      },
    ],
  };

  it("records an empty prompt and no count as what they changed from", async () => {
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "image", existing: "n-blank", prompt: NEW_PROMPT, outputCount: 2 }]), [BLANKS]));
    expect(beforeOf(answer, 0)).toEqual(recordOf(BLANKS, "n-blank"));
  });

  it("records what a slot held when fills replace it, from the slot itself", async () => {
    const answer = await placed(propose(onCanvas([at("n-photo"), { role: "generate", type: "image", existing: "n-styled", fills: { style_images: [0] } }]), [BLANKS]));
    expect(beforeOf(answer, 1)).toEqual(recordOf(BLANKS, "n-styled"));
  });

  it("records a slot read empty as empty", async () => {
    const answer = await placed(propose(onCanvas([at("n-photo"), { role: "generate", type: "image", existing: "n-blank", mode: "i2i", model: "nano-banana-pro-edit-ultra", prompt: NEW_PROMPT, fills: { style_images: [0] } }]), [BLANKS]));
    expect(beforeOf(answer, 1)).toEqual(recordOf(BLANKS, "n-blank"));
  });

  it("records what a slot held when an edge from a step goes into it", async () => {
    const answer = await placed(propose(onCanvas([CAT, { role: "generate", type: "image", existing: "n-styled", prompt: [{ text: "A hero. " }, { slot: { kind: "note", label: "Pick Cat into Style" } }] }], { edges: [{ fromIndex: 0, toIndex: 1, into: "style_images" }] }), [BLANKS]));
    expect(beforeOf(answer, 1)).toEqual(recordOf(BLANKS, "n-styled"));
  });

  it("records the words of the mode it switches to, not the mode it leaves", async () => {
    const answer = await placed(propose(onCanvas([
      at("n-photo"),
      { role: "generate", type: "image", existing: "n-modes", mode: "i2i", model: "nano-banana-pro-edit-ultra", prompt: [{ text: "Restyle " }, { ref: 0 }] },
    ], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] }), [BLANKS]));
    expect(beforeOf(answer, 1)).toEqual(recordOf(BLANKS, "n-modes"));
  });
});

describe("a song node's lyrics written from a text node (implementation adversary round 1, B3)", () => {
  /**
   * A canvas holding a song node on a model with a lyrics box.
   * @returns The canvas.
   * @throws {Error} When the catalog has no such model.
   */
  const songCanvas = (): ReadCanvas => {
    const [mode, model] = GENERATION_NODE_MODES.audio.flatMap((one) => {
      const reachable = modelsForMode("audio", one);
      const found = reachable.available ? reachable.models.find((m) => PANEL_EDITOR_PARAM in m.params) : undefined;
      return found === undefined ? [] : [[one, found.name] as const];
    })[0] ?? [];
    if (mode === undefined || model === undefined) throw new Error("no song model in the catalog");
    return {
      ...CANVAS,
      nodes: [...CANVAS.nodes, {
        id: "n-song", type: "audio", name: "Song", locked: false,
        generation: { mode, model, params: {}, prompt: "A pop song.", lyricsByMode: { [mode]: "Old words." } },
        partial: false, cut: [],
      }],
    };
  };

  it("records the lyrics the node's mode held when a lyrics edge goes into it", async () => {
    const SONG = songCanvas();
    const lyrics = { role: "written", type: "text", name: "Lyrics", prompt: [{ text: "New words." }] };
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", rerun: true }, lyrics], {
      edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }],
    }), [SONG]));
    expect(beforeOf(answer, 0)).toEqual(recordOf(SONG, "n-song"));
  });

  it("asks for a rerun of a song whose lyrics an edge rewrites, as a slot edge does", async () => {
    const lyrics = { role: "written", type: "text", name: "Lyrics", prompt: [{ text: "New words." }] };
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song" }, lyrics], {
      edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }],
    }), [songCanvas()]));
    expect(reason).toContain("mark \"Song\" (n-song) rerun");
  });
});

describe("a clip switched between one prompt and shots (implementation adversary round 1, D1)", () => {
  /** A text-to-video model that takes shots, and the duration its shots add up to. */
  const shotModel = (): string => {
    const reachable = modelsForMode("video", "t2v");
    const found = reachable.available ? reachable.models.find((m) => m.storyboard !== undefined) : undefined;
    if (found === undefined) throw new Error("no text-to-video model with shots in the catalog");
    return found.name;
  };

  it("turns a one-prompt clip into shots: the prompt read is not judged beside the shots sent", async () => {
    const model = shotModel();
    const CLIPS: ReadCanvas = {
      ...CANVAS,
      nodes: [...CANVAS.nodes, { id: "n-clip", type: "video", name: "Clip", locked: false, generation: { mode: "t2v", model, params: { duration: 5 }, prompt: "A hero walks." }, partial: false, cut: [] }],
    };
    await placed(propose(onCanvas([{
      role: "generate", type: "video", existing: "n-clip",
      shots: [{ prompt: [{ text: "A hero walks in." }], duration: 3 }, { prompt: [{ text: "A hero walks out." }], duration: 2 }],
    }]), [CLIPS]));
  });

  it("turns a clip of shots into one prompt: the shots read are not judged beside the prompt sent", async () => {
    const model = shotModel();
    const CLIPS: ReadCanvas = {
      ...CANVAS,
      nodes: [...CANVAS.nodes, {
        id: "n-clip", type: "video", name: "Clip", locked: false,
        generation: { mode: "t2v", model, params: { duration: 5 }, shots: [{ prompt: "In.", duration: 3 }, { prompt: "Out.", duration: 2 }] },
        partial: false, cut: [],
      }],
    };
    await placed(propose(onCanvas([{ role: "generate", type: "video", existing: "n-clip", prompt: [{ text: "A hero walks." }] }]), [CLIPS]));
  });
});

describe("words recorded from the box they replace (implementation adversary round 2, B)", () => {
  /** A text-to-video model that takes shots. */
  const shotModel = (): string => {
    const reachable = modelsForMode("video", "t2v");
    const found = reachable.available ? reachable.models.find((m) => m.storyboard !== undefined) : undefined;
    if (found === undefined) throw new Error("no text-to-video model with shots in the catalog");
    return found.name;
  };
  const SHOTS = [{ prompt: "In.", duration: 3 }, { prompt: "Out.", duration: 2 }];

  /**
   * The canvas with one clip read as given.
   * @param generation - The clip's generation as read.
   * @returns The canvas.
   */
  const withClip = (generation: Record<string, unknown>): ReadCanvas => ({
    ...CANVAS,
    nodes: [...CANVAS.nodes, { id: "n-clip", type: "video", name: "Clip", locked: false, generation: generation as never, partial: false, cut: [] }],
  });

  it("records the single prompt a multi-shot clip keeps hidden, and that it was on Multi-shot, when one prompt is sent", async () => {
    const model = shotModel();
    const canvas = withClip({ mode: "t2v", model, params: {}, shots: SHOTS, multiShot: true, promptsByMode: { t2v: "A cat walks." } });
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "video", existing: "n-clip", prompt: [{ text: "A dog runs." }] }]), [canvas]));
    expect(beforeOf(answer, 0)).toEqual(recordOf(canvas, "n-clip"));
  });

  it("records the shots a single-shot clip keeps hidden, and that it was on Single shot, when shots are sent", async () => {
    const model = shotModel();
    const canvas = withClip({ mode: "t2v", model, params: { duration: 5 }, prompt: "A cat walks.", multiShot: false, heldShots: SHOTS, promptsByMode: { t2v: "A cat walks." } });
    const answer = await placed(propose(onCanvas([{
      role: "generate", type: "video", existing: "n-clip",
      shots: [{ prompt: [{ text: "A dog runs in." }], duration: 3 }, { prompt: [{ text: "A dog runs out." }], duration: 2 }],
    }]), [canvas]));
    expect(beforeOf(answer, 0)).toEqual(recordOf(canvas, "n-clip"));
  });

  it("records a dialogue's whole script, its notes included, and its speakers, when lines are sent", async () => {
    const duo = "gemini-3.8-flash-text-to-speech";
    const pair = [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }];
    const script = "[calm, slow]\nAva: Hi.\nLeo: Hello.";
    const canvas: ReadCanvas = {
      ...CANVAS,
      nodes: [...CANVAS.nodes, {
        id: "n-talk", type: "audio", name: "Talk", locked: false,
        generation: { mode: "tts", model: duo, params: { speakers: pair }, lines: [{ speaker: 1, prompt: "Hi." }, { speaker: 2, prompt: "Hello." }], promptsByMode: { tts: script } },
        partial: false, cut: [],
      }],
    };
    const answer = await placed(propose(onCanvas([{
      role: "generate", type: "audio", existing: "n-talk",
      lines: [{ speaker: 1, prompt: [{ text: "Hi." }] }, { speaker: 2, prompt: [{ text: "Hey." }] }],
    }]), [canvas]));
    expect(beforeOf(answer, 0)).toEqual(recordOf(canvas, "n-talk"));
  });

  it("records the whole node as read for a node run again, other modes' words included", async () => {
    const canvas: ReadCanvas = {
      ...CANVAS,
      nodes: [...CANVAS.nodes, {
        id: "n-modes", type: "image", name: "Modes", locked: false, content: HERO,
        generation: { ...HERO_GEN, promptsByMode: { t2i: "A hero on a cliff.", i2i: "Keep the red roof." }, lyricsByMode: { i2i: "La." } },
        partial: false, cut: [],
      }],
    };
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "image", existing: "n-modes", rerun: true }]), [canvas]));
    expect(beforeOf(answer, 0)).toEqual(recordOf(canvas, "n-modes"));
  });
});

describe("a node sent with its mode and no words (implementation adversary round 3, C)", () => {
  const duo = "gemini-3.8-flash-text-to-speech";
  const script = "A long reading of the opening chapter. ".repeat(20);
  /** A speech node holding a script in its box. */
  const SPEECH: ReadCanvas = {
    ...CANVAS,
    nodes: [...CANVAS.nodes, {
      id: "n-read", type: "audio", name: "Reading", locked: false,
      generation: { mode: "tts", model: duo, params: {}, prompt: script, promptsByMode: { tts: script } },
      partial: false, cut: [],
    }],
  };

  it("is judged and priced with the words its box holds, which the run sends", async () => {
    const withWords = await estimateModelCredits(duo, { params: {}, prompt: script });
    // Guards the case: priced with no words, the figure would differ.
    const withNone = await estimateModelCredits(duo, { params: {}, prompt: "" });
    expect(withWords).not.toEqual(withNone);

    const answer = await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-read", mode: "tts" }]), [SPEECH]));
    expect(answer.prices).toEqual([{ index: 0, estimate: withWords }]);
  });

  it("is judged on another mode with the words that mode's box holds", async () => {
    const canvas: ReadCanvas = {
      ...CANVAS,
      nodes: [...CANVAS.nodes, {
        id: "n-modes", type: "image", name: "Modes", locked: false, content: HERO,
        generation: { ...HERO_GEN, promptsByMode: { t2i: "A hero on a cliff.", i2i: "Keep the red roof." } },
        partial: false, cut: [],
      }],
    };
    await placed(propose(onCanvas([
      at("n-photo"),
      { role: "generate", type: "image", existing: "n-modes", mode: "i2i", model: "nano-banana-pro-edit-ultra", fills: { style_images: [0] } },
    ]), [canvas]));
  });
});

describe("a new node drawing on an existing generation (implementation adversary round 1, E2 and E3)", () => {
  /** A generation never run, and an edit taking style pictures. */
  const DRAWN: ReadCanvas = {
    ...CANVAS,
    nodes: [
      ...CANVAS.nodes,
      { id: "n-empty", type: "image", name: "Empty", locked: false, generation: { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" }, prompt: "A hero." }, partial: false, cut: [] },
      {
        id: "n-styled", type: "image", name: "Styled", locked: false, content: POSTER,
        generation: { mode: "i2i", model: "nano-banana-pro-edit-ultra", params: {}, prompt: "Keep the roof." },
        partial: false, cut: [],
      },
    ],
  };

  /** The generation never run, as a proposal names it. */
  const EMPTY = { role: "generate", type: "image", existing: "n-empty" };
  /** A new edit @ing it, with the note an input empty until generated takes. */
  const DRAWS_EMPTY = edit({ prompt: [{ slot: { kind: "note", label: "Generate Empty first" } }, { text: "Restyle " }, { ref: 0 }] });

  it("is refused when the generation it draws on holds no result and does not run, naming it", async () => {
    const reason = await refusal(propose(onCanvas([EMPTY, DRAWS_EMPTY], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] }), [DRAWN]));
    expect(reason).toContain('"Empty"');
    expect(reason).toContain("no result");
  });

  it("is taken when that generation runs too: its result is there for the new node on Run", async () => {
    await placed(propose(onCanvas([{ ...EMPTY, rerun: true }, DRAWS_EMPTY], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] }), [DRAWN]));
  });

  it("is refused when an edge puts a new result into a slot of an existing node that does not run, naming it", async () => {
    const reason = await refusal(propose(onCanvas([CAT, { role: "generate", type: "image", existing: "n-styled" }], { edges: [{ fromIndex: 0, toIndex: 1, into: "style_images" }] }), [DRAWN]));
    expect(reason).toContain('"Styled"');
    expect(reason).toContain("rerun");
  });
});

/** The canvas with a node named in Chinese. */
const NAMED_IN_CJK: ReadCanvas = {
  ...CANVAS,
  nodes: CANVAS.nodes.map((node) => (node.id === "n-hero" ? { ...node, name: "主角" } : node)),
};

describe("a node of the canvas written as @ and its name in words (implementation adversary round 1, F1)", () => {
  it("is refused, naming what was typed and saying a node is @'d by a ref", async () => {
    const reason = await refusal(propose(onCanvas([at("n-poster", { prompt: [{ text: "@Hero in blue" }] })])));
    expect(reason).toContain("@Hero");
    expect(reason).toContain("ref");
  });

  it("is refused in a new node's words too", async () => {
    const reason = await refusal(propose(onCanvas([at("n-photo"), edit({ prompt: [{ text: "Restyle @Hero and " }, { ref: 0 }] })], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] })));
    expect(reason).toContain("@Hero");
  });

  /**
   * The canvas with only these nodes read, the hero's prompt @ing a cover.
   * @param nodes - The nodes read besides the hero.
   * @returns The canvas.
   */
  function heroMentioning(nodes: ReadCanvas["nodes"] = []): ReadCanvas {
    const words = "A cliff like @Cover at dusk.";
    const hero = { ...readNode("n-hero"), generation: { ...HERO_GEN, prompt: words, promptsByMode: { t2i: words } }, mentions: { cover: "Cover" } };
    return { ...CANVAS, nodes: [hero, ...nodes], edges: [] };
  }

  /** The hero's prompt reworded, its @ typed back as words. */
  const TYPED_BACK = onCanvas([at("n-hero", { prompt: [{ text: "A cliff like @Cover at night." }] })]);

  it("is refused when it names a node the node's words @ that was not read, saying which node that is", async () => {
    const reason = await refusal(propose(TYPED_BACK, [heroMentioning()]));
    expect(reason).toContain("@Cover");
    expect(reason).toContain("cover, not read");
  });

  it("is refused when the node it names was read under another name since", async () => {
    const reason = await refusal(propose(TYPED_BACK, [heroMentioning([{ ...readNode("n-photo"), id: "cover", name: "Front cover" }])]));
    expect(reason).toContain("@Cover");
    expect(reason).not.toContain("not read");
  });

  it("takes an @ that names no node of the canvas as words", async () => {
    await placed(propose(onCanvas([at("n-poster", { prompt: [{ text: "Email us @studio" }] })])));
  });

  it.each([
    ["Chinese", "让@Hero走进房间"],
    ["Japanese", "@Heroが走る"],
  ])("is refused in %s words, where no space follows a name", async (_language, words) => {
    const reason = await refusal(propose(onCanvas([at("n-poster", { prompt: [{ text: words.replace("Hero", "主角") }] })], {}), [NAMED_IN_CJK]));
    expect(reason).toContain("@主角");
  });

  it("takes a node's name inside a longer word after an @ as words", async () => {
    await placed(propose(onCanvas([at("n-poster", { prompt: [{ text: "Sunset over @Heroic Bay" }] })])));
  });

  // inner#2466: Arabic spaces its words, so a name inside a longer one names nothing.
  describe("in Arabic words", () => {
    /** The canvas with a node named in Arabic. */
    const named: ReadCanvas = { ...CANVAS, nodes: CANVAS.nodes.map((node) => (node.id === "n-hero" ? { ...node, name: "نور" } : node)) };
    /**
     * A poster proposed in these words.
     * @param words - The words.
     * @returns The answer.
     */
    const poster = (words: string): ReturnType<typeof propose> => propose(onCanvas([at("n-poster", { prompt: [{ text: words }] })], {}), [named]);

    it.each(["انظر إلى @نورة", "انظر إلى @نورة في الحديقة", "@نورهان"])("takes %j, a longer word, as words", async (words) => {
      await placed(poster(words));
    });

    it.each(["انظر إلى @نور في الحديقة", "انظر إلى @نور، ثم ابتعد", "انظر إلى @نور.", "@نور", "@نورة و@نور"])("refuses %j, which names the node", async (words) => {
      expect(await refusal(poster(words))).toContain("@نور");
    });
  });

  it("takes an @ and a node's name in a text node's words, where a ref writes nothing", async () => {
    await placed(propose(onCanvas([at("n-note", { prompt: [{ text: "Follow @Hero for more" }] })])));
  });
});

describe("the prices of a proposal on existing nodes (design 5.3, prices)", () => {
  it("prices a node run again at the settings read", async () => {
    const read = await estimateModelCredits("nano-banana-2", { params: HERO_GEN.params, prompt: HERO_GEN.prompt, outputCount: HERO_GEN.outputCount });
    // Guards the case: priced at the model's defaults, the figure would differ.
    const atDefaults = await estimateModelCredits("nano-banana-2", { params: {}, prompt: HERO_GEN.prompt });
    expect(read).not.toEqual(atDefaults);

    const answer = await placed(propose(onCanvas([at("n-hero", { rerun: true })])));
    expect(answer.prices).toEqual([{ index: 0, estimate: read }]);
  });

  it("prices a changed node at what it ends with, and leaves out nodes renamed or only referenced", async () => {
    const merged = await estimateModelCredits("nano-banana-2", { params: { resolution: "2k" }, prompt: POSTER_GEN.prompt, outputCount: POSTER_GEN.outputCount });
    const answer = await placed(propose(onCanvas([at("n-hero", { name: "Hero at dawn" }), at("n-poster", { params: { resolution: "2k" } }), at("n-photo"), edit({ fills: { style_images: [2] } })])));
    // The new edit is priced as any new generation is; only which nodes are priced is asked of it here.
    expect(answer.prices?.map((price) => price.index)).toEqual([1, 3]);
    expect(answer.prices?.[0]).toEqual({ index: 1, estimate: merged });
  });
});

describe("a proposal whose only effects are on existing nodes (design 5.4, demo card 4)", () => {
  it("is placed when it only removes a node and an edge, with nothing to price", async () => {
    const answer = await placed(propose(onCanvas([at("n-note", { remove: true }), at("n-hero"), at("n-poster")], { removeEdges: [{ fromIndex: 1, toIndex: 2 }] })));
    expect(answer.prices).toEqual([]);
    expect((answer as Record<string, unknown>).removeEdges).toEqual([{ fromIndex: 1, toIndex: 2 }]);
  });

  it("is placed when it only renames a node, with nothing to price", async () => {
    const answer = await placed(propose(onCanvas([at("n-hero", { name: "Hero at dawn" })])));
    expect(answer.prices).toEqual([]);
  });

  it("is placed when it only rewrites a text node's body, with nothing to price", async () => {
    const answer = await placed(propose(onCanvas([at("n-note", { prompt: [{ text: "A new opening." }] })])));
    expect(answer.prices).toEqual([]);
  });

  it("is still refused when it names no existing node and nothing generates", async () => {
    const words = { nodes: [{ role: "written", type: "text", name: "Note", prompt: [{ text: "Words." }] }], edges: [], rationale: "r" };
    expect(await refusal(propose(words))).toMatch(/Nothing here generates/);
  });
});

describe("space_id and existing nodes go together (design 5.2)", () => {
  it("refuses a node with existing when the proposal names no canvas, naming space_id", async () => {
    const reason = await refusal(propose({ nodes: [at("n-hero", { prompt: NEW_PROMPT })], edges: [], rationale: "r" }));
    expect(reason).toContain("space_id");
  });

  it("refuses a space_id when no node of the proposal is on that canvas, naming space_id", async () => {
    const reason = await refusal(propose(onCanvas([CAT])));
    expect(reason).toContain("space_id");
  });
});

/**
 * The canvas with more nodes on it.
 * @param nodes - The nodes.
 * @returns The canvas.
 */
function withNode(...nodes: Array<Partial<ReadCanvas["nodes"][number]> & { id: string; type: string; name: string }>): ReadCanvas {
  return { ...CANVAS, nodes: [...CANVAS.nodes, ...nodes.map((node) => ({ locked: false, partial: false, cut: [], ...node }))] };
}

describe("an existing node judged by what it ends with (implementation adversary round 8)", () => {
  const CLIP_MODEL = "gemini-omni-1.1-flash-text-to-video";
  const SONG_MODEL = "mureka-v9.5-generate-song";

  /**
   * A clip on Multi-shot holding two shots of 2 and 3 seconds.
   * @returns The canvas.
   */
  const shotsCanvas = (): ReadCanvas => withNode({
    id: "n-clip", type: "video", name: "Clip", content: "https://resource.example/video/1.mp4",
    generation: { mode: "t2v", model: CLIP_MODEL, params: { duration: 5 }, multiShot: true, shots: [{ prompt: "In.", duration: 2 }, { prompt: "Out.", duration: 3 }] },
  });

  /**
   * A song with words in both its boxes.
   * @param params - Its params.
   * @returns The canvas.
   */
  const songCanvas = (params: Record<string, string> = {}): ReadCanvas => ({
    ...CANVAS,
    nodes: [
      ...CANVAS.nodes,
      {
        id: "n-song", type: "audio", name: "Song", locked: false, content: "https://resource.example/audio/1.mp3",
        generation: { mode: "a2m", model: SONG_MODEL, params, prompt: "A pop song.", promptsByMode: { a2m: "A pop song." }, lyricsByMode: { a2m: "Old words." } },
        partial: false, cut: [],
      },
      { id: "n-track", type: "audio", name: "Track", locked: false, content: "https://resource.example/audio/2.mp3", generation: { mode: "tts", model: "m", params: {} }, partial: false, cut: [] },
    ],
  });

  /** An empty picture node waiting for the user's file, as a read shows it: the default mode and model, and nothing in it. */
  const EMPTY = withNode({ id: "n-empty", type: "image", name: "Your photo", generation: { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" } } });

  it("refuses a duration its shots do not add up to", async () => {
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "video", existing: "n-clip", params: { duration: 10 } }]), [shotsCanvas()]));
    expect(reason).toContain("The shots add up to 5 seconds and duration is 10.");
  });

  it("takes the duration sent with shots that add up to it", async () => {
    await placed(propose(onCanvas([{
      role: "generate", type: "video", existing: "n-clip", params: { duration: 10 },
      shots: [{ prompt: [{ text: "In." }], duration: 4 }, { prompt: [{ text: "Out." }], duration: 6 }],
    }]), [shotsCanvas()]));
  });

  it("refuses a shot that writes nothing", async () => {
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "video", existing: "n-clip", shots: [{ prompt: [{ text: "  " }], duration: 5 }] }]), [shotsCanvas()]));
    expect(reason).toContain("Shot 1 writes nothing.");
  });

  it("refuses to run a node again that has no prompt", async () => {
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "image", existing: "n-empty", rerun: true }]), [EMPTY]));
    expect(reason).toContain("writes nothing in it");
  });

  it("only renames a node that has no prompt", async () => {
    await placed(propose(onCanvas([{ role: "generate", type: "image", existing: "n-empty", name: "Reference" }]), [EMPTY]));
  });

  it("sings the lyrics the node holds when the proposal feeds its other box or slots", async () => {
    const song = { role: "generate", type: "audio", existing: "n-song" };
    await placed(propose(onCanvas([{ ...song, prompt: [{ text: "Like " }, { ref: 1 }] }, at("n-note")], { edges: [{ fromIndex: 1, toIndex: 0, into: "pool" }] }), [songCanvas()]));
    await placed(propose(onCanvas([{ ...song, fills: { song: [1] } }, { role: "source", type: "audio", existing: "n-track" }]), [songCanvas()]));
  });

  it("refuses to feed a song that holds no lyrics in the mode it ends on", async () => {
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", mode: "t2m", model: SONG_MODEL, prompt: [{ text: "Like " }, { ref: 1 }] }, at("n-note")], { edges: [{ fromIndex: 1, toIndex: 0, into: "pool" }] }), [songCanvas()]));
    expect(reason).toContain("sings the words in its lyrics box");
  });

  it("switches a song to composing from a melody, its own prompt left unsent", async () => {
    await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", params: { compose_from: "melody" } }]), [songCanvas()]));
  });

  it("refuses the agent's own words where the model draws no prompt box", async () => {
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", params: { compose_from: "melody" }, prompt: [{ text: "A rock song." }] }]), [songCanvas()]));
    expect(reason).toContain("draws its prompt box only while");
  });

  it("draws on an empty node waiting for the user's file as on a new one", async () => {
    const answer = await placed(propose(onCanvas([
      { role: "source", type: "image", existing: "n-empty" },
      edit({ prompt: [{ text: "Restyle " }, { ref: 0 }, { slot: { kind: "note", label: "Put your photo in first" } }] }),
    ], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] }), [EMPTY]));
    expect(answer.nodes[0]).toMatchObject({ role: "source", existing: "n-empty" });
  });

  it("writes lyrics into an empty song node", async () => {
    const canvas = withNode({ id: "n-song", type: "audio", name: "Song", generation: { mode: "t2m", model: SONG_MODEL, params: {} } });
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", prompt: [{ text: "A pop song." }] }, { role: "written", type: "text", name: "Lyrics", prompt: [{ text: "New words." }] }], { edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }] }), [canvas]));
    expect(answer.nodes[0]).toMatchObject({ role: "generate", existing: "n-song" });
  });

  it("generates into an empty node the proposal gives a prompt", async () => {
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "image", existing: "n-empty", prompt: [{ text: "A cat." }] }]), [EMPTY]));
    expect(answer.nodes[0]).toMatchObject({ role: "generate", mode: "t2i", model: "nano-banana-2" });
  });

  it("switches a clip of shots to a mode that takes none, on that mode's own prompt", async () => {
    const clip = shotsCanvas();
    const canvas = { ...clip, nodes: clip.nodes.map((node) => (node.id === "n-clip" ? { ...node, generation: { ...(node.generation as NonNullable<typeof node.generation>), promptsByMode: { first_last: "From dawn to dusk." } } } : node)) };
    await placed(propose(onCanvas([{ role: "generate", type: "video", existing: "n-clip", mode: "first_last", model: "flux-3-start-end-to-video" }]), [canvas]));
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "video", existing: "n-clip", mode: "first_last", model: "flux-3-start-end-to-video" }]), [clip]));
    expect(reason).toContain("writes nothing in it");
  });

  it("moves a dialogue to a model that reads in one voice", async () => {
    const canvas = withNode({
      id: "n-talk", type: "audio", name: "Talk", content: "https://resource.example/audio/3.mp3",
      generation: {
        mode: "tts", model: "gemini-3.8-flash-text-to-speech", params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] },
        lines: [{ speaker: 1, prompt: "Hi." }, { speaker: 2, prompt: "Hello." }], promptsByMode: { tts: "Ava: Hi.\nLeo: Hello." },
      },
    });
    await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-talk", mode: "tts", model: "qwen3-tts-voice-design", params: { voice_description: "A calm narrator." } }]), [canvas]));
  });

  it("renames and unwires an empty text node", async () => {
    const canvas = { ...withNode({ id: "n-blank", type: "text", name: "Blank" }), edges: [{ source: "n-blank", target: "n-hero" }] };
    const blank = { role: "written", type: "text", existing: "n-blank" };
    await placed(propose(onCanvas([{ ...blank, name: "Script" }]), [canvas]));
    await placed(propose(onCanvas([blank, at("n-hero")], { removeEdges: [{ fromIndex: 0, toIndex: 1 }] }), [canvas]));
  });

  it("feeds a template's optional input from a node on the canvas", async () => {
    const pictures = { ...CANVAS, nodes: CANVAS.nodes.map((node) => (node.id === "n-hero" ? { ...node, name: "Me" } : node)) };
    const selfie = (tag: Record<string, unknown>): Record<string, unknown> => onCanvas([
      { role: "source", type: "image", existing: "n-photo" },
      { role: "source", type: "image", existing: "n-hero", ...tag },
      { role: "generate", type: "video", name: "Vlog", template: { id: "pet-selfie-vlog" }, prompt: [{ text: "Selfie of " }, { ref: 0 }, { text: ".\n" }, { text: "With " }, { ref: 1 }, { text: "." }] },
    ], { edges: [{ fromIndex: 0, toIndex: 2, into: "pool" }, { fromIndex: 1, toIndex: 2, into: "pool" }] });
    expect(await refusal(propose(selfie({}), [pictures]))).toContain('add { id: "pet-selfie-vlog", input: "person" } as its template.');
    const answer = await placed(propose(selfie({ template: { id: "pet-selfie-vlog", input: "person" } }), [pictures]));
    expect(answer.nodes[1]).toMatchObject({ existing: "n-hero" });
  });

  it.each([
    ["material", { material: HERO }],
    ["a template's own node", { template: { id: "character-sheet", key: "sheet" } }],
  ])("refuses %s for a node already on the canvas", async (_what, fields) => {
    const reason = await refusal(propose(onCanvas([at("n-photo", fields)])));
    expect(reason).toContain("goes into a new node");
  });

  it("turns away a replacement of lyrics or a param that reached the agent cut short", async () => {
    const canvas = songCanvas();
    const cut = (field: string): ReadCanvas => ({ ...canvas, nodes: canvas.nodes.map((node) => (node.id === "n-song" ? { ...node, cut: [field] } : node)) });
    const lyrics = onCanvas([{ role: "generate", type: "audio", existing: "n-song", rerun: true }, { role: "written", type: "text", name: "Lyrics", prompt: [{ text: "New words." }] }], { edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }] });
    expect((await failureOf(propose(lyrics, [cut("lyrics")])))?.forModel).toContain("lyrics");
    const param = onCanvas([{ role: "generate", type: "audio", existing: "n-song", params: { compose_from: "melody" } }]);
    expect((await failureOf(propose(param, [cut("compose_from")])))?.forModel).toContain("compose_from");
    await placed(propose(param, [cut("lyrics")]));
  });

  it("empties a slot", async () => {
    const answer = await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", fills: { song: [] } }]), [songCanvas()]));
    expect(answer.nodes[0]).toMatchObject({ existing: "n-song", mode: "a2m", fills: { song: [] } });
  });

  it("takes an edge into a slot or pool of a node run again on its own words, with no note or ref sent", async () => {
    const clip = withNode({
      id: "n-clip", type: "video", name: "Clip", content: "https://resource.example/video/2.mp4",
      generation: { mode: "i2v", model: "kling-v4.0-image-to-video", params: {}, prompt: "It walks.", promptsByMode: { i2v: "It walks." } },
    });
    const hero = at("n-hero", { prompt: NEW_PROMPT });
    await placed(propose(onCanvas([hero, { role: "generate", type: "video", existing: "n-clip", rerun: true }], { edges: [{ fromIndex: 0, toIndex: 1, into: "image" }] }), [clip]));
    const edit = (mentions?: Record<string, string>): ReadCanvas => withNode({
      id: "n-edit", type: "image", name: "Edit", content: POSTER, ...(mentions === undefined ? {} : { mentions }),
      generation: { mode: "i2i", model: "nano-banana-pro-edit-ultra", params: {}, prompt: "Restyle @Hero.", promptsByMode: { i2i: "Restyle @Hero." } },
    });
    const rerun = onCanvas([hero, { role: "generate", type: "image", existing: "n-edit", rerun: true }], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] });
    await placed(propose(rerun, [edit({ "n-hero": "Hero" })]));
    expect(await refusal(propose(rerun, [edit()]))).toContain("no ref @s it");
  });

  it("leaves what a node run on its own words sends to the run, and judges the words the proposal sends", async () => {
    const take = { id: "n-take", type: "video", name: "Take", content: "https://resource.example/video/4.mp4" };
    const script = { id: "n-script", type: "text", name: "Script", text: "word ".repeat(1999) };
    const ref = withNode({
      id: "n-ref", type: "video", name: "Ref", content: "https://resource.example/video/3.mp4",
      generation: { mode: "ref", model: "kling-v4.0-reference-to-video", params: { keep_original_sound: true }, prompt: "A cat.", promptsByMode: { ref: "A cat." } },
    }, take);
    const onRef = (fields: Record<string, unknown>): Record<string, unknown> => ({ role: "generate", type: "video", existing: "n-ref", ...fields });
    await placed(propose(onCanvas([onRef({ rerun: true })]), [ref]));
    await placed(propose(onCanvas([onRef({ prompt: [{ text: "A dog." }] })]), [ref]));
    await placed(propose(onCanvas([{ role: "source", type: "video", existing: "n-take" }, onRef({ prompt: [{ text: "Like " }, { ref: 0 }] })], { edges: [{ fromIndex: 0, toIndex: 1 }] }), [ref]));

    const speech = withNode({
      id: "n-speech", type: "audio", name: "Speech", content: "https://resource.example/audio/1.mp3", mentions: { "n-script": "Script" },
      generation: { mode: "tts", model: "realtime-tts-2", params: { voice_id: "Alex" }, prompt: "@Script", promptsByMode: { tts: "@Script" } },
    }, script);
    const onSpeech = (fields: Record<string, unknown>): Record<string, unknown> => ({ role: "generate", type: "audio", existing: "n-speech", ...fields });
    expect((await placed(propose(onCanvas([onSpeech({ rerun: true })]), [speech]))).prices?.[0]?.estimate?.bound).toBe("at_least");
    const long = withNode({ id: "n-speech", type: "audio", name: "Speech", content: "https://resource.example/audio/1.mp3", generation: { mode: "tts", model: "realtime-tts-2", params: { voice_id: "Alex" }, prompt: script.text, promptsByMode: { tts: script.text } } });
    await placed(propose(onCanvas([onSpeech({ rerun: true })]), [long]));
    expect(await refusal(propose(onCanvas([onSpeech({ prompt: [{ text: script.text }] })]), [long]))).toContain("2000 characters");
  });

  it("prices what an edge brings the same with its way named or left out, and a source it unwires or removes not at all", async () => {
    const CLIP = { role: "source", type: "video", existing: "n-clip" };
    const read = { id: "n-clip", type: "video", name: "Clip", content: "https://resource.example/video/5.mp4" };
    const clip = withNode(read);
    const restyle = { name: "Out", role: "generate", type: "video", mode: "ref", model: "seedance-2.5-text-to-video", prompt: [{ text: "Like " }, { ref: 0 }] };
    const priced = async (nodes: Array<Record<string, unknown>>, extra: Record<string, unknown>, canvas: ReadCanvas): Promise<unknown> => (await placed(propose(onCanvas(nodes, extra), [canvas]))).prices?.at(-1)?.estimate;
    const named = await priced([CLIP, restyle], { edges: [{ fromIndex: 0, toIndex: 1, into: "pool" }] }, clip);
    expect(await priced([CLIP, restyle], { edges: [{ fromIndex: 0, toIndex: 1 }] }, clip)).toEqual(named);

    const out = { ...withNode({
      id: "n-out", type: "video", name: "Out", content: "https://resource.example/video/6.mp4", mentions: { "n-clip": "Clip" },
      generation: { mode: "ref", model: "seedance-2.5-text-to-video", params: {}, prompt: "Like @Clip", promptsByMode: { ref: "Like @Clip" } },
    }, read), edges: [{ source: "n-clip", target: "n-out" }] };
    const rerun = { role: "generate", type: "video", existing: "n-out", rerun: true };
    const alone = await priced([{ ...rerun, rerun: undefined, prompt: [{ text: "A cat." }] }], {}, out);
    expect(await priced([rerun], {}, out)).toEqual({ ...(named as object), bound: "at_least" });
    expect(await priced([CLIP, rerun], { removeEdges: [{ fromIndex: 0, toIndex: 1 }] }, out)).toEqual(alone);
    expect(await priced([{ ...CLIP, remove: true }, rerun], {}, out)).toEqual(alone);
  });

  it("refuses to run together two nodes whose own words @ each other", async () => {
    const pair = (id: string, name: string, other: string): ReadCanvas["nodes"][number] => ({
      id, type: "image", name, locked: false, content: POSTER, mentions: { [other]: other }, partial: false, cut: [],
      generation: { mode: "i2i", model: "nano-banana-pro-edit-ultra", params: {}, prompt: `Like @${other}.`, promptsByMode: { i2i: `Like @${other}.` } },
    });
    const canvas: ReadCanvas = { ...CANVAS, nodes: [pair("n-x", "Ann", "n-y"), pair("n-y", "Ben", "n-x")], edges: [{ source: "n-x", target: "n-y" }, { source: "n-y", target: "n-x" }] };
    const ann = { role: "generate", type: "image", existing: "n-x", rerun: true };
    const ben = { role: "generate", type: "image", existing: "n-y", rerun: true };
    const reason = await refusal(propose(onCanvas([ann, ben]), [canvas]));
    expect(reason).toContain('"Ann" (n-x)');
    expect(reason).toContain('"Ben" (n-y)');
    await placed(propose(onCanvas([ann]), [canvas]));
    await placed(propose(onCanvas([ann, { ...ben, rerun: undefined, prompt: [{ text: "A man alone." }] }]), [canvas]));
  });

  it("holds lyrics written into a node to its lock and to its having been read", async () => {
    const canvas = songCanvas();
    const song = (fields: Partial<ReadCanvas["nodes"][number]>): ReadCanvas => ({ ...canvas, nodes: canvas.nodes.map((node) => (node.id === "n-song" ? { ...node, ...fields } : node)) });
    const sing = onCanvas([{ role: "generate", type: "audio", existing: "n-song", rerun: true }, { role: "written", type: "text", name: "Lyrics", prompt: [{ text: "New words." }] }], { edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }] });
    expect(await refusal(propose(sing, [song({ locked: true })]))).toContain("is locked");
    expect(await failureOf(propose(sing, [song({ partial: true })]))).toMatchObject({ kind: "turned_away" });
  });
});

describe("the upstream's limits on a node on the canvas the proposal runs (implementation adversary round 12)", () => {
  /**
   * A canvas holding a Kling text-to-video node at 720p with its own words.
   * @param params - Params it holds beside those.
   * @returns The canvas.
   */
  const kling = (params: Record<string, unknown>): ReadCanvas => withNode({
    id: "n-k", type: "video", name: "Kling", content: "https://resource.example/video/7.mp4",
    generation: { mode: "t2v", model: "kling-v4.0-text-to-video", params: { resolution: "720p", duration: 5, ...params }, prompt: "A cat runs.", promptsByMode: { t2v: "A cat runs." } },
  });
  const onKling = (fields: Record<string, unknown>): Record<string, unknown> => ({ role: "generate", type: "video", existing: "n-k", ...fields });

  it("refuses a param the proposal sends that the upstream refuses beside what the node holds", async () => {
    expect(await refusal(propose(onCanvas([onKling({ params: { dynamic_range: "hdr" } })]), [kling({})]))).toContain("needs resolution 1080p or 4k");
  });

  it("leaves to the run a limit the node breaks as it stands, whatever else the proposal changes", async () => {
    await placed(propose(onCanvas([onKling({ params: { duration: 10 } })]), [kling({ dynamic_range: "hdr" })]));
    await placed(propose(onCanvas([onKling({ prompt: [{ text: "A dog runs." }] })]), [kling({ dynamic_range: "hdr" })]));
  });

  it("refuses a switch the proposal turns on that the material the node holds cannot serve", async () => {
    const ref = withNode({
      id: "n-ref", type: "video", name: "Ref", content: "https://resource.example/video/3.mp4",
      generation: { mode: "ref", model: "kling-v4.0-reference-to-video", params: {}, prompt: "A cat.", promptsByMode: { ref: "A cat." } },
    });
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "video", existing: "n-ref", params: { keep_original_sound: true } }]), [ref]));
    expect(reason).toContain("keep_original_sound");
  });

  it("refuses a prompt the proposal sends past the limit the lyrics the song holds set, even where the held prompt breaks it too", async () => {
    /**
     * A canvas holding a song with lyrics and a prompt.
     * @param prompt - The prompt it holds.
     * @returns The canvas.
     */
    const song = (prompt: string): ReadCanvas => withNode({
      id: "n-song", type: "audio", name: "Song", content: "https://resource.example/audio/2.mp3",
      generation: { mode: "t2m", model: "mureka-v9.5-generate-song", params: {}, prompt, promptsByMode: { t2m: prompt }, lyricsByMode: { t2m: "Old words." } },
    });
    const longer = onCanvas([{ role: "generate", type: "audio", existing: "n-song", prompt: [{ text: "a".repeat(1500) }] }]);
    expect(await refusal(propose(longer, [song("A pop song.")]))).toContain("1024");
    expect(await refusal(propose(longer, [song("b".repeat(1500))]))).toContain("1024");
    await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", rerun: true }]), [song("b".repeat(1500))]));
  });

  it("refuses a limit the proposal breaks behind one the node already breaks as it stands", async () => {
    const ref = withNode({
      id: "n-ref", type: "video", name: "Ref", content: "https://resource.example/video/3.mp4",
      generation: { mode: "ref", model: "kling-v4.0-reference-to-video", params: { resolution: "720p", dynamic_range: "hdr" }, prompt: "A cat.", promptsByMode: { ref: "A cat." } },
    });
    const reason = await refusal(propose(onCanvas([{ role: "generate", type: "video", existing: "n-ref", params: { keep_original_sound: true } }]), [ref]));
    expect(reason).toContain("keep_original_sound");
  });

  it("refuses lyrics an edge writes past their limit, even where the node breaks other limits or the same one as it stands", async () => {
    /**
     * A canvas holding a song with a prompt and lyrics.
     * @param prompt - The prompt it holds.
     * @param lyrics - The lyrics it holds.
     * @returns The canvas.
     */
    const song = (prompt: string, lyrics: string): ReadCanvas => withNode({
      id: "n-song", type: "audio", name: "Song", content: "https://resource.example/audio/2.mp3",
      generation: { mode: "t2m", model: "mureka-v9.5-generate-song", params: {}, prompt, promptsByMode: { t2m: prompt }, lyricsByMode: { t2m: lyrics } },
    });
    const sing = onCanvas([
      { role: "generate", type: "audio", existing: "n-song", rerun: true },
      { role: "written", type: "text", name: "Lyrics", prompt: [{ text: "y".repeat(6000) }] },
    ], { edges: [{ fromIndex: 1, toIndex: 0, into: PANEL_EDITOR_PARAM }] });
    expect(await refusal(propose(sing, [song("b".repeat(1500), "Old words.")]))).toContain("5000");
    expect(await refusal(propose(sing, [song("A pop song.", "x".repeat(6000))]))).toContain("5000");
    await placed(propose(onCanvas([{ role: "generate", type: "audio", existing: "n-song", rerun: true }]), [song("A pop song.", "x".repeat(6000))]));
  });
});
