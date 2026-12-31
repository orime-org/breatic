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

import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import { proposalModelEntry } from "@domain/agent/tools/proposal-dialogue.js";
import { modelsForMode } from "@domain/model-catalog/mode-catalog.js";
import { listVoices } from "@domain/model-catalog/voice-catalog.js";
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
