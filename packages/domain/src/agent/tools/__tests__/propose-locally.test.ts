// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two proposal tools as a local Agent is lent them (inner#2487): what it
 * sends lands without a card, so it says itself where new nodes go and
 * whether they generate, and is told what was done rather than what the user
 * may press. The checks are the online tools' own, which have their suites.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadLocales } from "@breatic/core";
import { setLocale, type ReadCanvas } from "@breatic/shared";

vi.mock("@domain/asset/material-facts.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  materialFacts: async (_studio: string, urls: string[]) => new Map(urls.map((url) => [url, { kind: "image", media: { mimeType: "image/png" } }])),
}));

import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import { asSchema, type Tool } from "ai";
import { buildToolSet, NO_TOOL_CONTEXT, PROPOSE_CANVAS_ACTION, PROPOSE_DOCUMENT_EDIT } from "../index.js";

beforeEach(() => {
  loadLocales();
  setLocale("en");
  useFullCatalog();
});

afterAll(() => {
  restoreProcessEnv();
});

const CAT = { role: "generate", type: "image", name: "Cat", mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" }, prompt: [{ text: "A cat." }] };
const PROPOSAL = { nodes: [CAT], edges: [], rationale: "One picture." };
const CANVAS: ReadCanvas = {
  spaceId: "c1",
  spaceName: "Cast",
  nodes: [{ id: "n-hero", type: "image", name: "Hero", locked: false, generation: { mode: "t2i", model: "nano-banana-2", params: { resolution: "0.5k" }, prompt: "A hero.", outputCount: 1 }, partial: false, cut: [] }],
  edges: [],
};

/**
 * One of the tools as a local Agent has it.
 * @param name - The tool.
 * @returns The tool.
 */
const lent = (name: string): Tool => buildToolSet([name], { ...NO_TOOL_CONTEXT, runsOn: "local" })[name]!;

/**
 * Propose on a canvas and read what the program is told.
 * @param input - What the program sent.
 * @param readCanvases - The canvases it has read.
 * @returns The answer and its words.
 */
async function propose(input: Record<string, unknown>, readCanvases: ReadCanvas[] = []): Promise<{ answer: { placed: boolean }; words: string }> {
  const tool = lent(PROPOSE_CANVAS_ACTION);
  const answer = (await tool.execute!(input, { toolCallId: "t", messages: [], context: { studioId: "s", readCanvases } })) as { placed: boolean };
  const said = await tool.toModelOutput!({ toolCallId: "t", input, output: answer });
  return { answer, words: (said as { value: string }).value };
}

describe("proposing on a canvas from the user's computer", () => {
  it.each(["space_id", "generate"])("needs %s", async (field) => {
    const { [field]: _left, ...input } = { ...PROPOSAL, space_id: "c1", generate: false } as Record<string, unknown>;
    const checked = await asSchema(lent(PROPOSE_CANVAS_ACTION).inputSchema).validate!(input);
    expect(checked.success).toBe(false);
    expect(String((checked as { error: Error }).error)).toContain(field);
  });

  it("puts new nodes on the canvas it names, and states what generating them costs", async () => {
    const { answer, words } = await propose({ ...PROPOSAL, space_id: "c1", generate: false });
    expect(answer.placed).toBe(true);
    expect(words).toMatch(/on the canvas/);
    expect(words).toMatch(/nothing is generating/i);
    expect(words).toMatch(/Cat.*credits/);
  });

  it("says they are generating when it asked for that", async () => {
    const { words } = await propose({ ...PROPOSAL, space_id: "c1", generate: true });
    expect(words).toMatch(/generating/);
    expect(words).not.toMatch(/nothing is generating/i);
  });

  it("puts words on the canvas with nothing generating, whatever generate says", async () => {
    const words = (name: string): Record<string, unknown> => ({ role: "written", type: "text", name, prompt: [{ text: `${name}.` }] });
    const scenes = { nodes: [words("Shop at night"), words("Platform at dawn")], edges: [], groupName: "Scenes", rationale: "Two scenes.", space_id: "c1" };
    for (const generate of [false, true]) {
      const said = await propose({ ...scenes, generate });
      expect(said.answer).toMatchObject({ placed: true });
      expect(said.words).toBe("It is on the canvas. Nothing is generating yet.");
    }
  });

  it("puts files on the canvas that nothing there uses, beside a generation or alone", async () => {
    const file = (n: number): Record<string, unknown> => ({ role: "source", type: "image", name: `Still ${String(n)}`, material: `https://cdn/${String(n)}.png` });
    for (const nodes of [[file(1)], [file(1), file(2), CAT]]) {
      const { answer, words } = await propose({ nodes, edges: [], groupName: "Stills", rationale: "Stills.", space_id: "c1", generate: false });
      expect(words).toMatch(/on the canvas/);
      expect(answer).toMatchObject({ placed: true });
    }
  });

  it("changes a node it has read, and is told to read one it has not", async () => {
    const change = { ...PROPOSAL, nodes: [{ role: "generate", type: "image", existing: "n-hero", prompt: [{ text: "A tired hero." }] }], space_id: "c1", generate: false };
    expect((await propose(change, [CANVAS])).answer.placed).toBe(true);
    await expect(propose(change)).rejects.toThrow(/read/i);
  });

  it("puts nothing on the canvas when the proposal does not hold", async () => {
    const { answer, words } = await propose({ ...PROPOSAL, nodes: [{ ...CAT, model: "no-such-model" }], space_id: "c1", generate: true });
    expect(answer.placed).toBe(false);
    expect(words).toMatch(/refused/);
  });
});

describe("what a local Agent reads about them", () => {
  it("is not told that something has to generate on the canvas", () => {
    expect(lent(PROPOSE_CANVAS_ACTION).description).not.toMatch(/something has to generate/i);
    expect(buildToolSet([PROPOSE_CANVAS_ACTION], NO_TOOL_CONTEXT)[PROPOSE_CANVAS_ACTION]!.description).toMatch(/something has to generate/i);
  });

  it.each([PROPOSE_CANVAS_ACTION, PROPOSE_DOCUMENT_EDIT])("%s speaks of no card to press and no picture tool it does not have", (name) => {
    const { description } = lent(name);
    expect(description).not.toMatch(/as a card|the card has|press the card|user presses|save_image/i);
  });

  it("is told a document edit is in the document", async () => {
    const tool = lent(PROPOSE_DOCUMENT_EDIT);
    const input = { space_id: "d1", kind: "insert", body: "A line.", title: "Add a line" };
    const answer: unknown = await tool.execute!(input, {
      toolCallId: "t", messages: [],
      context: { readDocuments: [{ spaceId: "d1", spaceName: "Script", blocks: [] }] },
    });
    const said = await tool.toModelOutput!({ toolCallId: "t", input, output: answer });
    expect((said as { value: string }).value).toMatch(/in the document/);
  });
});
