// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A node on every model the catalog serves, as a read shows it, can be run
 * again and rewritten by a proposal (inner#2039). A read holds every param the
 * run would send -- the ones with no control, the ones behind a switch that is
 * off, a voice off the list -- and none of them is the agent's doing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { loadLocales } from "@breatic/core";
import { GENERATION_NODE_MODES, isGenerationNodeType, outputCountsFor, paramsForMode, setLocale, storyboardSpec, wireParams, type ProposalAnswer, type ReadCanvas, type ReadGeneration } from "@breatic/shared";

import { restoreProcessEnv, useEnvWithKeys, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import { proposalModelEntry } from "@domain/agent/tools/proposal-dialogue.js";
import { modelsForMode } from "@domain/model-catalog/mode-catalog.js";
import { listVoices } from "@domain/model-catalog/voice-catalog.js";
import { provider } from "@domain/provider/instance.js";
import { inputSchema } from "../proposal-input.js";

vi.mock("@domain/asset/material-facts.js", () => ({ materialFacts: vi.fn(async () => new Map()) }));

const { makeProposeCanvasAction } = await import("../propose-canvas-action.js");

/** A model a node of some type runs in some mode. */
interface Served {
  type: "image" | "video" | "audio";
  mode: string;
  model: string;
}

/**
 * Every model the catalog serves, in each mode of each node type.
 * @returns The models.
 */
function served(): Served[] {
  useFullCatalog();
  return (["image", "video", "audio"] as const).flatMap((type) =>
    GENERATION_NODE_MODES[type].flatMap((mode) => {
      const reachable = modelsForMode(type, mode);
      return (reachable.available ? reachable.models : []).map((model) => ({ type, mode, model: model.name }));
    }));
}

/**
 * The params a read shows for a node on a model nobody touched a setting of.
 * @param model - The model.
 * @param mode - The mode.
 * @returns The params.
 */
async function paramsRead(model: string, mode: string): Promise<ReadGeneration["params"]> {
  const entry = proposalModelEntry({ model });
  if (entry === undefined) throw new Error(`no ${model}`);
  const [voice] = Object.values(entry.params).some((spec) => spec.remote_source !== undefined) ? (await listVoices(model, {})).voices : [];
  const all = Object.fromEntries(Object.entries(entry.params).flatMap(([name, spec]) =>
    spec.fill === "storyboard" ? [] : [[name, spec.remote_source === undefined ? (spec.default ?? null) : (voice?.id ?? null)]]));
  return paramsForMode(wireParams(entry, all), entry.params, mode) as ReadGeneration["params"];
}

/**
 * A canvas holding one node.
 * @param node - What the node is on.
 * @param generation - What else its generation holds.
 * @returns The canvas.
 */
async function canvasOf({ type, mode, model }: Served, generation: Partial<ReadGeneration> = {}): Promise<ReadCanvas> {
  const words = "A quiet street at night, seen from a window.";
  return {
    spaceId: "c1",
    spaceName: "Cast",
    nodes: [{
      id: "n-1", type, name: "One", locked: false, content: `https://resource.example/${type}/1`, partial: false, cut: [],
      generation: { mode, model, params: await paramsRead(model, mode), prompt: words, promptsByMode: { [mode]: words }, lyricsByMode: { [mode]: "La la la, all night long." }, ...generation },
    }],
    edges: [],
  };
}

/**
 * The tool's answer to a proposal on that node.
 * @param canvas - The canvas.
 * @param type - The node's type.
 * @param fields - What the proposal sends on it.
 * @returns Why it was refused, or nothing.
 */
async function refusalOf(canvas: ReadCanvas, type: string, fields: Record<string, unknown>): Promise<string | undefined> {
  const execute = makeProposeCanvasAction().execute as unknown as (input: unknown, options: unknown) => Promise<ProposalAnswer>;
  const sent = { space_id: "c1", nodes: [{ role: "generate", type, existing: "n-1", ...fields }], edges: [], rationale: "r" };
  const answer = await execute(inputSchema.parse(sent), { toolCallId: "t", messages: [], context: { studioId: "s1", readCanvases: [canvas] } });
  return answer.placed ? undefined : answer.reason;
}

beforeAll(() => {
  loadLocales();
  setLocale("en");
  useFullCatalog();
});

afterAll(() => {
  restoreProcessEnv();
});

describe.each(served())("a $type node on $model in $mode", (one) => {
  it("runs again", async () => {
    expect(await refusalOf(await canvasOf(one), one.type, { rerun: true })).toBeUndefined();
  });

  it("takes a count back to the model's first, one request's worth (inner#2370)", async () => {
    const first = outputCountsFor(proposalModelEntry({ model: one.model })?.outputs_per_run).initial;
    expect(await refusalOf(await canvasOf(one, { outputCount: 4 }), one.type, { outputCount: first })).toBeUndefined();
  });

  // A count another model left that this one does not offer runs as the panel shows it: the model's first (inner#2370).
  it("runs again holding a count of one another model of its type left on it", async () => {
    expect(await refusalOf(await canvasOf(one, { outputCount: 1 }), one.type, { rerun: true })).toBeUndefined();
  });

  it("runs again holding what another model or mode of its type left on it", async () => {
    const left: Partial<ReadGeneration> = { outputCount: 4 };
    const entry = proposalModelEntry({ model: one.model });
    const takesShots = one.type === "video" && storyboardSpec(entry?.params ?? {}, one.mode) !== undefined;
    if (one.type === "video" && !takesShots) Object.assign(left, { prompt: undefined, multiShot: true, shots: [{ prompt: "In.", duration: 2 }, { prompt: "Out.", duration: 3 }] });
    expect(await refusalOf(await canvasOf(one, left), one.type, { rerun: true })).toBeUndefined();
  });
});

it("covers every type a generation is made on", () => {
  const types = new Set<string>(served().map((one) => one.type));
  expect([...types].every(isGenerationNodeType)).toBe(true);
  expect(types.size).toBe(3);
});

// inner#2496: a node keeps what the user chose, and the model's forced values apply over it when it runs.
describe("a setting sent to a node whose own settings force it", () => {
  const HAPPYWAN: Served = { type: "video", mode: "t2v", model: "happywan-text-to-video" };
  /**
   * The answer to these params on a node holding those.
   * @param held - What the node holds.
   * @param params - What the proposal sends.
   * @returns Why it was refused, or nothing.
   */
  async function sent(held: Record<string, string | boolean>, params: Record<string, unknown>): Promise<string | undefined> {
    const own = await paramsRead(HAPPYWAN.model, HAPPYWAN.mode);
    return refusalOf(await canvasOf(HAPPYWAN, { params: { ...own, ...held } }), HAPPYWAN.type, { params });
  }

  it("is refused, naming what sets it", async () => {
    expect(await sent({ dynamic_range: "hdr" }, { resolution: "480p" })).toContain("hdr_4k");
    expect(await sent({ resolution: "4k" }, { prime: false })).toContain("prime_4k");
  });

  it("names every setting that cannot stand and what sets each, so one correction clears them all", async () => {
    const said = await sent({ dynamic_range: "hdr" }, { resolution: "720p", prime: false });
    expect(said).toContain('"resolution" cannot be "720p" while "dynamic_range" is "hdr"');
    expect(said).toContain('"prime" cannot be false while "resolution" is "4k" ("dynamic_range" is "hdr", which holds "resolution" at "4k")');
    expect(await sent({ dynamic_range: "hdr" }, { dynamic_range: "sdr", resolution: "720p", prime: false })).toBeUndefined();
  });

  it("goes through together with a change of what forces it", async () => {
    expect(await sent({ dynamic_range: "hdr" }, { dynamic_range: "sdr", resolution: "480p" })).toBeUndefined();
  });

  it("does not hold against a proposal the value the node keeps for later", async () => {
    expect(await sent({ resolution: "480p", prime: false }, { dynamic_range: "hdr" })).toBeUndefined();
    expect(await sent({ prime: false }, { resolution: "4k" })).toBeUndefined();
  });
});

// inner#2496: a draft switch left on where the runs make no draft (the payer's own key, or no gateway) holds nothing.
it.each(["seedance-2.5-text-to-video", "kling-v4.5-preview-text-to-video"])("takes a new resolution on %s holding a draft its runs do not make", async (model) => {
  const one: Served = { type: "video", mode: "t2v", model };
  const canvas = await canvasOf(one, { params: { ...(await paramsRead(model, one.mode)), draft: true } });
  expect(await refusalOf(canvas, one.type, { params: { resolution: "1080p" } })).toContain("draft_480p");
  canvas.nodes[0]!.draftOff = true;
  expect(await refusalOf(canvas, one.type, { params: { resolution: "1080p" } })).toBeUndefined();
  expect(await refusalOf(canvas, one.type, { params: { resolution: "1080p", draft: true } })).toContain("draft_480p");
});

// inner#2512: MAGI-2 ends on a last frame at 1080p alone.
it("refuses a lower MAGI-2 resolution in the mode that ends on a frame, naming what holds it", async () => {
  const model = "magi-2-image-to-video";
  expect(await refusalOf(await canvasOf({ type: "video", mode: "i2v", model }), "video", { params: { resolution: "540p" } })).not.toContain("last_frame_1080p");
  const said = await refusalOf(await canvasOf({ type: "video", mode: "first_last", model }), "video", { params: { resolution: "540p" } });
  expect(said).toContain("last_frame_1080p");
  expect(said).toContain('"end_image" is filled');
});

// inner#2512: the mode holds the run at 1080p before its last frame is picked, as the panel shows it.
describe("a MAGI-2 node holding 540p in the mode that ends on a frame, with none picked", () => {
  const model = "magi-2-image-to-video";
  const on = async (mode: string, prompt: string): Promise<ProposalAnswer> => {
    const canvas = await canvasOf({ type: "video", mode, model }, { params: { ...(await paramsRead(model, mode)), resolution: "540p" } });
    const execute = makeProposeCanvasAction().execute as unknown as (input: unknown, options: unknown) => Promise<ProposalAnswer>;
    const sent = { space_id: "c1", nodes: [{ role: "generate", type: "video", existing: "n-1", prompt: [{ text: prompt }] }], edges: [], rationale: "r" };
    return execute(inputSchema.parse(sent), { toolCallId: "t", messages: [], context: { studioId: "s1", readCanvases: [canvas] } });
  };

  it("takes the 15,000 characters 1080p takes, where one frame alone keeps it at 540p's 8,000", async () => {
    const long = "A quiet street at night. ".repeat(380);
    expect(await on("first_last", long)).toMatchObject({ placed: true });
    expect(await on("i2v", long)).toMatchObject({ placed: false, reason: expect.stringContaining("8000 characters") });
  });

  it("is priced at 1080p, where one frame alone is priced at 540p", async () => {
    const asked = vi.spyOn(provider(), "estimate").mockImplementation((_model, input) =>
      Promise.resolve({ usd: input.params?.resolution === "1080p" ? 0.3 : 0.1, bound: "exact", upstream: "orime" }));
    try {
      const credits = async (mode: string): Promise<number | undefined> => {
        const answer = await on(mode, "A quiet street at night.");
        return answer.placed ? answer.prices?.[0]?.estimate?.credits : undefined;
      };
      expect(await credits("first_last")).toBe(30);
      expect(await credits("i2v")).toBe(10);
    } finally {
      asked.mockRestore();
    }
  });
});

// inner#2512: a proposal is judged and priced with the relaxed moderation its node runs with, which no read names.
describe("a node that runs with relaxed moderation", () => {
  const long = "A quiet street at night. ".repeat(380);
  const on = async (model: string, mode: string, relaxed: boolean, fields: Record<string, unknown>, held: Record<string, string> = {}): Promise<ProposalAnswer> => {
    const { relaxed_moderation: _switch, ...own } = await paramsRead(model, mode);
    const canvas = await canvasOf({ type: "video", mode, model }, { params: { ...own, ...held } });
    if (relaxed) canvas.nodes[0]!.relaxed = true;
    const execute = makeProposeCanvasAction().execute as unknown as (input: unknown, options: unknown) => Promise<ProposalAnswer>;
    const sent = { space_id: "c1", nodes: [{ role: "generate", type: "video", existing: "n-1", ...fields }], edges: [], rationale: "r" };
    return execute(inputSchema.parse(sent), { toolCallId: "t", messages: [], context: { studioId: "s1", readCanvases: [canvas] } });
  };
  beforeAll(() => { useEnvWithKeys(["ORIME_API_KEY"]); });
  afterAll(() => { useFullCatalog(); });

  it.each([
    ["magi-2-text-to-video", "t2v"],
    ["magi-2-image-to-video", "i2v"],
    ["magi-2-image-to-video", "first_last"],
    ["magi-2-reference-to-video", "ref"],
  ])("takes at most 8,000 characters on %s in %s, where the same words pass without it", async (model, mode) => {
    const fields = { prompt: [{ text: long }] };
    expect(await on(model, mode, false, fields)).toMatchObject({ placed: true });
    const refused = await on(model, mode, true, fields);
    expect(refused).toMatchObject({ placed: false, reason: expect.stringContaining("8000 characters") });
    expect(refused).toMatchObject({ reason: expect.stringContaining("relaxed moderation") });
  });

  it("takes no 4K on Kling, where the same resolution passes without it", async () => {
    const fields = { params: { resolution: "4k" } };
    expect(await on("kling-v4.0-text-to-video", "t2v", false, fields)).toMatchObject({ placed: true });
    expect(await on("kling-v4.0-text-to-video", "t2v", true, fields)).toMatchObject({ placed: false, reason: expect.stringContaining("relaxed moderation") });
  });

  it("leaves the switch out of what the proposal changes", async () => {
    const answer = await on("magi-2-text-to-video", "t2v", true, { params: { duration: 6 } });
    expect(answer).toMatchObject({ placed: true });
    expect(JSON.stringify(answer)).not.toContain("relaxed_moderation");
  });

  it("is judged without it on another model, whose run does not carry the switch", async () => {
    expect(await on("magi-2-text-to-video", "t2v", true, { model: "magi-2.5-text-to-video", params: {}, prompt: [{ text: long }] })).toMatchObject({ placed: true });
  });
});
