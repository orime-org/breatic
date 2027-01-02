// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The three proposal tools as a local Agent is lent them (inner#2487,
 * inner#2488): what it sends lands or starts without a card, so it names the
 * Space itself and, on a canvas, says where new nodes go and whether they
 * generate, and is told what was done rather than what the user
 * may press. The checks are the online tools' own, which have their suites.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadLocales } from "@breatic/core";
import { setLocale, type ReadCanvas } from "@breatic/shared";

vi.mock("@domain/asset/material-facts.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  materialFacts: async (_studio: string, urls: string[]) => new Map<string, unknown>(urls.filter((url) => !url.includes("elsewhere")).map((url) =>
    [url, url.includes("unregistered") ? "missing" : { kind: "image", media: { mimeType: "image/png" } }])),
}));

import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import { asSchema, type Tool } from "ai";
import { resolveKeys } from "@domain/provider/provider-keys.js";
import { buildToolSet, NO_TOOL_CONTEXT, PROPOSE_CANVAS_ACTION, PROPOSE_DOCUMENT_EDIT, PROPOSE_SCENE_GENERATION, TOOL_MAP } from "../index.js";

vi.mock("@domain/provider/provider-keys.js", async (importOriginal) => {
  const real = await importOriginal<{ resolveKeys: typeof resolveKeys }>();
  return { ...real, resolveKeys: vi.fn(real.resolveKeys) };
});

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

describe("generating a 3D model from the user's computer", () => {
  const FOX = { mode: "t23d", model: "tripo-h3.1-t23d", prompt: "a red fox sitting", rationale: "A fox." };

  /**
   * Propose a 3D generation and read what the program is told.
   * @param input - What the program sent.
   * @returns The answer and its words.
   */
  async function generate(input: Record<string, unknown>): Promise<{ answer: { placed: boolean }; words: string }> {
    const tool = lent(PROPOSE_SCENE_GENERATION);
    const answer = (await tool.execute!(input, { toolCallId: "t", messages: [], context: { projectId: "p1" } })) as { placed: boolean };
    const said = await tool.toModelOutput!({ toolCallId: "t", input, output: answer });
    return { answer, words: (said as { value: string }).value };
  }

  it("needs the 3D Space it generates in, which the online Agent's never names", async () => {
    const online = buildToolSet([PROPOSE_SCENE_GENERATION], NO_TOOL_CONTEXT)[PROPOSE_SCENE_GENERATION]!;
    const fits = async (tool: Tool, input: object): Promise<boolean> => (await asSchema(tool.inputSchema).validate!(input)).success;
    expect(await fits(lent(PROPOSE_SCENE_GENERATION), FOX)).toBe(false);
    expect(await fits(lent(PROPOSE_SCENE_GENERATION), { ...FOX, space_id: "s1" })).toBe(true);
    expect(await fits(online, FOX)).toBe(true);
    expect(await fits(online, { ...FOX, space_id: "s1" })).toBe(false);
  });

  it("says it is generating, at what estimate and where the model will be", async () => {
    const { answer, words } = await generate({ ...FOX, space_id: "s1" });
    expect(answer.placed).toBe(true);
    for (const word of ["generating", "credits", "read_scene"]) expect(words).toContain(word);
  });

  it("says one on the Studio payer's own key costs no credits", async () => {
    vi.mocked(resolveKeys).mockResolvedValueOnce({ keys: { owner: "account", keyOf: () => "own" }, route: { mode: "default" }, keyId: "key-row-1", payerUserId: "payer" });
    const { answer, words } = await generate({ ...FOX, space_id: "s1" });
    expect(answer).toMatchObject({ placed: true, onPayerKey: true });
    expect(words).toContain("no credits; it runs on the Studio payer's own key");
    expect(words).not.toMatch(/estimate/);
    expect((await generate({ ...FOX, space_id: "s1" })).answer).not.toHaveProperty("onPayerKey");
  });

  it("generates nothing when the proposal does not hold", async () => {
    const { answer, words } = await generate({ ...FOX, model: "no-such-model", space_id: "s1" });
    expect(answer.placed).toBe(false);
    expect(words).toMatch(/refused.*no-such-model/);
  });
});

describe("what a local Agent reads about them", () => {
  it("is not told that something has to generate on the canvas", () => {
    expect(lent(PROPOSE_CANVAS_ACTION).description).not.toMatch(/something has to generate/i);
    expect(buildToolSet([PROPOSE_CANVAS_ACTION], NO_TOOL_CONTEXT)[PROPOSE_CANVAS_ACTION]!.description).toMatch(/something has to generate/i);
  });

  it.each([PROPOSE_CANVAS_ACTION, PROPOSE_DOCUMENT_EDIT, PROPOSE_SCENE_GENERATION])("%s speaks of no card to press and no picture tool it does not have", (name) => {
    const { description } = lent(name);
    expect(description).not.toMatch(/as a card|the card|user presses|user opens|save_image/i);
  });

  /** The server's tools a local Agent is lent. */
  const LOCAL = ["get_canvas_capabilities", "list_generation_models", "get_model_usage", "get_product_guide", "get_generation_template", "get_skill", "understand_media",
    PROPOSE_CANVAS_ACTION, PROPOSE_DOCUMENT_EDIT, PROPOSE_SCENE_GENERATION, "search_conversations", "read_conversation", "read_node_history", "list_project_activity",
    "save_memory", "delete_memory", "read_memory"];

  it.each(LOCAL)("%s names no tool only an online Agent has, arguments included", async (name) => {
    // request_space_content is the page's own, and both Agents have it.
    const online = Object.keys(TOOL_MAP).filter((one) => !LOCAL.includes(one) && one !== "request_space_content");
    expect(online).toContain("save_image");
    const { description, inputSchema } = lent(name);
    const text = `${description ?? ""} ${JSON.stringify(await asSchema(inputSchema).jsonSchema)}`;
    expect(online.filter((one) => text.includes(one))).toEqual([]);
  });

  it.each(["https://elsewhere/a.png", "https://cdn/unregistered.png"])("is told to bring in with upload_file what %s is not", async (material) => {
    for (const type of ["image", "video"]) {
      const nodes = [{ role: "source", type, name: "Still", material }];
      const { answer, words } = await propose({ nodes, edges: [], rationale: "A still.", space_id: "c1", generate: false });
      expect(answer.placed).toBe(false);
      expect(words).toContain("upload_file");
      expect(words).not.toContain("save_image");
    }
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
