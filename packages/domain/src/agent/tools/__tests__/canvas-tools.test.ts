// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two tools an agent asks before it proposes anything (#261).
 *
 * What these pin is the part a catalog test cannot: that the answer the model
 * reads carries the modes and model names, and that the tool hands the SDK
 * that text -- which is also what the turn writes down for replay.
 */

import { describe, it, expect, beforeEach, afterAll } from "vitest";

import {
  canvasCapabilities,
  renderCapabilitiesForModel,
  type CanvasCapabilityAnswer,
} from "@domain/agent/tools/canvas-capabilities.js";
import {
  generationModels,
  renderGenerationModelsForModel,
  type PricedModelsForMode,
} from "@domain/agent/tools/generation-models.js";
import { answerFor } from "@domain/agent/tools/propose-canvas-action.js";
import { inputSchema as proposalInputSchema } from "@domain/agent/tools/proposal-input.js";
import {
  directProviderKeyNames,
  restoreProcessEnv,
  useEnvWithKeys,
} from "@domain/model-catalog/__tests__/catalog-env.js";
import { estimateModelCredits } from "@domain/model-catalog/model-catalog.js";

beforeEach(() => {
  restoreProcessEnv();
  useEnvWithKeys(directProviderKeyNames());
});

afterAll(() => {
  restoreProcessEnv();
});

/**
 * Run a tool the way the SDK does.
 * @param canvasTool - The tool to run.
 * @param input - Its input.
 * @returns Whatever its execute resolved to, as the tool's own answer type.
 */
async function run<T>(canvasTool: unknown, input: unknown): Promise<T> {
  const execute = (canvasTool as { execute: (i: unknown, o: object) => Promise<T> })
    .execute;
  return execute(input, {});
}

/**
 * One model with a parameter no panel control reaches.
 * @returns The answer the tool would give for it.
 */
function withUnreachableSeed(): PricedModelsForMode {
  return {
    available: true,
    models: [
      {
        name: "fixture-model",
        displayName: "Fixture Model",
        what: "A fixture.",
        seconds: 60,
        nodeType: "image",
        takesPrompt: true,
        needs: [],
        params: { seed: { noControl: true, default: 7, what: "Random seed" } },
      },
    ],
  };
}

describe("get_canvas_capabilities", () => {
  it("answers with the modes each generation node can be set to", async () => {
    const answer = await run<CanvasCapabilityAnswer>(canvasCapabilities, {});
    expect(answer.nodes.length).toBeGreaterThan(0);
    const image = answer.nodes.find((node) => node.nodeType === "image");
    expect(image?.modes.map((mode) => mode.mode)).toContain("t2i");
  });

  it("puts the modes in front of the model, not a note saying it asked", async () => {
    const answer = await run<CanvasCapabilityAnswer>(canvasCapabilities, {});
    const rendered = renderCapabilitiesForModel(answer);
    expect(rendered).toContain("t2i");
    // The block header, not the bare word: "image" also occurs inside every
    // mode label the same answer prints.
    expect(rendered).toContain("image node:");
    // The whole point of the call: the text the model reads has to carry the
    // answer. A rendering that merely acknowledges the question leaves the
    // model with nothing to choose from.
    expect(rendered.length).toBeGreaterThan(200);
  });

  it("names a mode the way its picker names it, in the user's interface language (inner#2384)", async () => {
    // The label is what the user has to find on screen: the mode code is
    // nowhere in the picker, and the picker names it in the interface language.
    const { loadLocales, runWithLocale } = await import("@breatic/core");
    const { t } = await import("@breatic/shared");
    loadLocales();
    const rendered = await runWithLocale("zh-CN", async () => renderCapabilitiesForModel(await run<CanvasCapabilityAnswer>(canvasCapabilities, {})));
    for (const mode of ["a2m", "talking_head", "i2i"]) {
      const name = runWithLocale("zh-CN", () => t(`canvas.generatePanel.mode.${mode}`));
      expect(name).not.toMatch(/[A-Za-z]/);
      expect(rendered).toContain(`(${name})`);
    }
  });

  it("never names a mode the node's picker does not offer", async () => {
    const rendered = renderCapabilitiesForModel(await run<CanvasCapabilityAnswer>(canvasCapabilities, {}));
    for (const miniToolMode of ["upscale", "remove_bg", "extend", "interpolate"]) {
      expect(rendered, `${miniToolMode} is a mini-tool mode`).not.toContain(miniToolMode);
    }
  });
});

// A proposal decides how many nodes to lay down and which of them hold words
// rather than generate, and that decision needs the text node's part in a
// flow. The modes list answers what can be generated, so the one thing it says
// about text nodes today is that they are absent from it — which leaves the
// model to guess what mentioning one does.
describe("what get_canvas_capabilities says about text nodes", () => {
  /**
   * The rendered answer for the live catalog.
   * @returns What the model reads.
   */
  async function rendered(): Promise<string> {
    return renderCapabilitiesForModel(
      await run<CanvasCapabilityAnswer>(canvasCapabilities, {}),
    );
  }

  it("states both halves of what a mention does", async () => {
    // `serializePromptText` swaps a text mention for that node's words;
    // `mentionedReferenceUrls` takes an image node's url as reference
    // material. Those are the two outcomes, and the answer names both.
    const text = await rendered();
    expect(text).toContain("puts that node's words into the prompt");
    expect(text).toContain("as reference material");
  });

  it("says a mention names the node rather than copying it", async () => {
    // Both paths read the node at submit time, so editing the node changes
    // what every mention of it sends. A model that reads a mention as a
    // snapshot writes the words into the prompt a second time instead.
    expect(await rendered()).toContain("at the moment the user presses Generate");
  });

  it("says one text node can be mentioned by several nodes downstream", async () => {
    expect(await rendered()).toContain("mentioned by several nodes downstream");
  });

  it("names the three things a text node carries", async () => {
    // The user keeps one, the flow is described by another, and the third is
    // the prompt fragment the nodes downstream mention.
    const text = await rendered();
    expect(text).toContain("a finished piece of writing");
    expect(text).toContain("what a group of nodes is for");
    expect(text).toContain("a shared prompt fragment");
  });

  it("says it even when nothing on this canvas can generate", () => {
    // A deployment that reaches no model still lays down text nodes, so the
    // sentence naming that has to carry this alongside it.
    const text = renderCapabilitiesForModel({ nodes: [] });
    expect(text).toContain("cannot generate anything right now");
    expect(text).toContain("puts that node's words into the prompt");
  });
});

// A user who names a look ("3D like the donghua X") was told Breatic has no
// modelling or rigging (breatic#1361): the look or sound comes from the prompt.
describe("what get_canvas_capabilities says about the look or sound a mode makes", () => {
  const LOOK =
    "Every mode makes the look or sound its prompt names: a picture or video as a 3D render, anime, live action or watercolour, " +
    "audio in the voice, music or sound described.";

  it("says a look or sound comes from the prompt when something can generate", async () => {
    const text = renderCapabilitiesForModel(await run<CanvasCapabilityAnswer>(canvasCapabilities, {}));
    expect(text).toContain(LOOK);
    expect(text).not.toMatch(/modelling|rigging/);
  });

  it("says nothing about looks when nothing can generate", () => {
    const text = renderCapabilitiesForModel({ nodes: [] });
    expect(text).not.toContain("Every mode makes the look or sound its prompt names");
    expect(text).not.toMatch(/modelling|rigging/);
  });
});

describe("list_generation_models", () => {
  it("answers with the models behind one mode", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, {
      nodeType: "image",
      mode: "t2i",
    });
    expect(answer.available).toBe(true);
    if (!answer.available) return;
    expect(answer.models.length).toBeGreaterThan(0);
  });

  it("puts the model names and parameters in front of the model", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    const rendered = renderGenerationModelsForModel(answer);
    if (!answer.available) throw new Error("t2i has models");
    for (const model of answer.models) expect(rendered).toContain(model.name);
    expect(rendered.length).toBeGreaterThan(200);
  });

  it("says what the node does offer when asked for a mode it does not", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "upscale" });
    const rendered = renderGenerationModelsForModel(answer);
    expect(rendered).toContain("t2i");
  });

  it("refuses a node type that anchors no generate panel", async () => {
    const parsed = (
      canvasToolInput(generationModels) as {
        safeParse: (input: unknown) => { success: boolean };
      }
    ).safeParse({ nodeType: "text", mode: "t2i" });
    expect(parsed.success).toBe(false);
  });

  it("refuses an input carrying anything else", async () => {
    const parsed = (
      canvasToolInput(generationModels) as {
        safeParse: (input: unknown) => { success: boolean };
      }
    ).safeParse({ nodeType: "image", mode: "t2i", model: "sneaked-in" });
    expect(parsed.success).toBe(false);
  });
});

describe("list_generation_models priced at the params a step will use (breatic#1361)", () => {
  /** Settings a later step of a plan would send, which the t2i models price differently from their defaults. */
  const PARAMS = { resolution: "4k" };

  it("takes the params to price at", () => {
    const parsed = (
      canvasToolInput(generationModels) as {
        safeParse: (input: unknown) => { success: boolean };
      }
    ).safeParse({ nodeType: "image", mode: "t2i", params: PARAMS });
    expect(parsed.success).toBe(true);
  });

  it("prices each model at the params given", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i", params: PARAMS });
    if (!answer.available) throw new Error("t2i has models");
    let differs = 0;
    for (const model of answer.models) {
      // A value the model does not take is left out (`rejected`), and the run is priced without it.
      const taken = Object.fromEntries(Object.entries(PARAMS).filter(([name]) => !(model.rejected ?? []).includes(name)));
      const atParams = await estimateModelCredits(model.name, { params: taken });
      const atDefaults = await estimateModelCredits(model.name, { params: {} });
      if (atParams?.credits !== atDefaults?.credits) differs += 1;
      expect(model.price, model.name).toEqual(atParams);
    }
    // Guards the case itself: a price at the defaults would otherwise pass.
    expect(differs).toBeGreaterThan(0);
  });

  it("prices each model at its defaults when no params are given, as before", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    if (!answer.available) throw new Error("t2i has models");
    for (const model of answer.models) expect(model.price, model.name).toEqual(await estimateModelCredits(model.name, { params: {} }));
  });
});

/**
 * The lines one model's entry carries before its parameter list, which is
 * where the listing says what it priced the model at.
 * @param rendered - The rendered answer.
 * @param name - The model's catalog name.
 * @returns The entry's head, or the empty string when the model is not listed.
 */
function entryHead(rendered: string, name: string): string {
  const entry = rendered.split(/\n(?=- )/).find((one) => one.includes(`(${name})`)) ?? "";
  return entry.split("\n  parameters:")[0] ?? "";
}

describe("list_generation_models naming the lowest value of a setting (inner#2160)", () => {
  it("keeps the value the call sent when it ties for the lowest price, as a take of a template does", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "t2v", params: { aspect_ratio: "9:16" } });
    if (!answer.available) throw new Error("t2v has models");
    const entry = renderGenerationModelsForModel(answer).split(/\n(?=- )/).find((one) => one.includes("(seedance-2.5-text-to-video)")) ?? "";
    expect(entry).toMatch(/aspect_ratio[^\n]*lowest at "9:16"/);
  });
});

describe("list_generation_models with params a model does not take (breatic#1361)", () => {
  it("prices every model at its defaults and names the param when the value is of the wrong type", async () => {
    const PARAMS = { duration: "5" };
    const plain = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "t2v" });
    if (!plain.available) throw new Error("t2v has models");
    // Guards the case itself: no entry at its defaults names the duration param
    // (a model that takes shots says its shots add up to duration, unquoted).
    for (const model of plain.models) expect(entryHead(renderGenerationModelsForModel(plain), model.name), model.name).not.toContain('"duration"');
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "t2v", params: PARAMS });
    if (!answer.available) throw new Error("t2v has models");
    expect(answer.models.map((model) => model.name)).toEqual(plain.models.map((model) => model.name));
    const rendered = renderGenerationModelsForModel(answer);
    for (const model of answer.models) {
      expect(model.price, model.name).toEqual(await estimateModelCredits(model.name, { params: {} }));
      const head = entryHead(rendered, model.name);
      // A model only our gateway serves has no price here, where no gateway key is set.
      if (head.includes("Not set up on this deployment")) continue;
      expect(head, model.name).toContain('"duration"');
      expect(head, model.name).not.toContain("at the params given");
    }
  });

  it("drops a param a model does not declare, prices it at its defaults and names the param", async () => {
    const PARAMS = { not_a_setting: 1 };
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i", params: PARAMS });
    if (!answer.available) throw new Error("t2i has models");
    const rendered = renderGenerationModelsForModel(answer);
    for (const model of answer.models) {
      expect(model.price, model.name).toEqual(await estimateModelCredits(model.name, { params: {} }));
      const head = entryHead(rendered, model.name);
      expect(head, model.name).toContain("not_a_setting");
      expect(head, model.name).not.toContain("at the params given");
    }
  });

  it("prices a model that takes every param given at those params, and says so", async () => {
    const PARAMS = { resolution: "0.5k" };
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i", params: PARAMS });
    if (!answer.available) throw new Error("t2i has models");
    const model = answer.models.find((one) => one.name === "nano-banana-2");
    expect(model?.price).toEqual(await estimateModelCredits("nano-banana-2", { params: PARAMS }));
    // Guards the case itself: the params given price differently from the defaults.
    expect(model?.price).not.toEqual(await estimateModelCredits("nano-banana-2", { params: {} }));
    expect(entryHead(renderGenerationModelsForModel(answer), "nano-banana-2")).toContain("at the params given");
  });
});

/**
 * One parameter's line in one model's entry.
 * @param rendered - The rendered answer.
 * @param model - The model's catalog name.
 * @param param - The parameter's name.
 * @returns The line, or the empty string when the entry has none.
 */
function paramLine(rendered: string, model: string, param: string): string {
  const entry = rendered.split(/\n(?=- )/).find((one) => one.includes(`(${model})`)) ?? "";
  return entry.split("\n").find((line) => line.startsWith(`    ${param}:`)) ?? "";
}

/**
 * What a model costs with one setting at each value it offers, others at their defaults.
 * @param model - The model's catalog name.
 * @param param - The setting.
 * @param options - The values it offers.
 * @returns The credits at each value, in the order offered.
 */
async function creditsAcross(model: string, param: string, options: readonly unknown[]): Promise<(number | undefined)[]> {
  return Promise.all(options.map(async (value) => (await estimateModelCredits(model, { params: { [param]: value } }))?.credits));
}

describe("list_generation_models says which settings set the price (breatic#1361)", () => {
  // Takes go out at the lowest value of every setting that sets the price, and
  // the Agent can only do that when the listing says which settings those are
  // and which value is the cheapest.
  it("marks a setting whose value changes the price with its cheapest value, right before its default", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    if (!answer.available) throw new Error("t2i has models");
    const options = answer.models.find((one) => one.name === "nano-banana-2")?.params["resolution"]?.options ?? [];
    const credits = await creditsAcross("nano-banana-2", "resolution", options);
    const lowest = Math.min(...credits.filter((one): one is number => one !== undefined));
    const cheapest = options[credits.indexOf(lowest)];
    // Guards the case itself: resolution changes nano-banana-2's price.
    expect(new Set(credits).size).toBeGreaterThan(1);
    expect(paramLine(renderGenerationModelsForModel(answer), "nano-banana-2", "resolution")).toContain(
      `sets the price, lowest at ${JSON.stringify(cheapest)}; defaults to "1k".`,
    );
  });

  it("marks a setting given as a range whose value changes the price with its cheaper end, right before its default", async () => {
    // Mirelo SFX 1.6: duration is a 0.1 s slider from 0.1 to 60 s, priced per second.
    const MODEL = "sfx-1.6-text-to-audio";
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "sfx" });
    if (!answer.available) throw new Error("sfx has models");
    const spec = answer.models.find((one) => one.name === MODEL)?.params["duration"];
    // Guards the case itself: duration is a range, not a list, on this model.
    expect(spec?.options).toBeUndefined();
    const ends = [spec?.min, spec?.max];
    expect(ends).toEqual([0.1, 60]);
    const credits = await creditsAcross(MODEL, "duration", ends);
    // Guards the case itself: duration changes this model's price.
    expect(credits.every((one) => one !== undefined)).toBe(true);
    expect(new Set(credits).size).toBe(2);
    expect(paramLine(renderGenerationModelsForModel(answer), MODEL, "duration")).toContain(
      `sets the price, lowest at 0.1; defaults to ${JSON.stringify(spec?.default)}.`,
    );
  });

  it("says nothing of the price on a setting whose value does not change it", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    if (!answer.available) throw new Error("t2i has models");
    const rendered = renderGenerationModelsForModel(answer);
    for (const [model, param] of [["nano-banana-2", "aspect_ratio"], ["grok-imagine-image-v2.0-text-to-image", "aspect_ratio"]] as const) {
      const options = answer.models.find((one) => one.name === model)?.params[param]?.options ?? [];
      // Guards the case itself: every value prices the same.
      expect(new Set(await creditsAcross(model, param, options)).size, `${model} ${param}`).toBe(1);
      const line = paramLine(rendered, model, param);
      expect(line, `${model} ${param}`).not.toBe("");
      expect(line, `${model} ${param}`).not.toContain("sets the price");
    }
  });

  it("marks exactly the settable settings that change each model's price, each with a value priced lowest", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    if (!answer.available) throw new Error("t2i has models");
    const rendered = renderGenerationModelsForModel(answer);
    let marked = 0;
    for (const model of answer.models) {
      for (const [name, spec] of Object.entries(model.params)) {
        if (spec.options === undefined || spec.filledBySource === true || spec.noControl === true) continue;
        const credits = await creditsAcross(model.name, name, spec.options);
        const known = credits.filter((one): one is number => one !== undefined);
        const line = paramLine(rendered, model.name, name);
        if (new Set(known).size <= 1) {
          expect(line, `${model.name} ${name}`).not.toContain("sets the price");
          continue;
        }
        const lowest = Math.min(...known);
        const said = spec.options.filter((_, i) => credits[i] === lowest).map((value) => `sets the price, lowest at ${JSON.stringify(value)}; defaults to`);
        expect(said.some((words) => line.includes(words)), `${model.name} ${name}: ${line}`).toBe(true);
        marked += 1;
      }
    }
    // Guards the case itself: some t2i setting changes its model's price.
    expect(marked).toBeGreaterThan(0);
  });

  it("keeps a gated setting named before the switch that gates it, and prices the model at both", async () => {
    const PARAMS = { camera: "Sony Venice", enable_camera: true };
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i", params: PARAMS });
    if (!answer.available) throw new Error("t2i has models");
    const model = answer.models.find((one) => one.name === "nano-banana-2");
    // Guards the case itself: camera waits on enable_camera, which comes after it.
    expect(model?.params["camera"]?.gate).toEqual({ flag_on: "enable_camera" });
    expect(model?.price).toEqual(await estimateModelCredits("nano-banana-2", { params: PARAMS }));
    const head = entryHead(renderGenerationModelsForModel(answer), "nano-banana-2");
    expect(head).toContain("at the params given");
    expect(head).not.toContain("not priced");
  });

  it("says in its description that a line only tells models apart, and the usage notes say what one does (inner#2040)", () => {
    const description: unknown = generationModels.description;
    expect(typeof description === "string" ? description : "").toContain(
      "Each line tells the models apart in a sentence; get_model_usage has each model's fuller usage notes.",
    );
    expect(description).not.toContain("a strength its line does not name");
  });
});

describe("what the rendered answer tells the model", () => {
  it("prices a model by its contract at its defaults", async () => {
    // Muse Video 2 text-to-video, 5 seconds by default, on its cheaper upstream: WaveSpeed at $0.08 a second.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "t2v" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /\(muse-video-2-text-to-video\) \(40 credits at its defaults, up to 600s\)/,
    );
  });

  // GPT Image 2.6 Sunburst in edit: $0.0585 for one image to edit at its defaults,
  // and the run cannot go without one. Part-credits are charged, so they show.
  it("prices a required source not picked yet at one item, part-credits kept", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "i2i" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /\(gpt-image-2\.6-sunburst-edit\) \(at least 5\.85 credits at its defaults/,
    );
  });

  // HappyHorse 1.1 reference-to-video takes pictures two ways: style pictures in
  // a slot and references from the pool. The edge says which, so the answer names both.
  it("says which wired node fills a slot the pool shares a kind with", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "ref" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /\(happyhorse-1\.1-reference-to-video\)[^\n]*An empty image node goes into the reference pool \(at most \d+\) by an edge with into: "pool" and a ref @'ing it and a note saying what to do first, or into a slot \(at most 3\) by an edge with into: "(\w+)" and a note saying to pick it there and no ref\. An image node holding material goes into the reference pool \(at most \d+\) by an edge with into: "pool" and a ref @'ing it, or into a slot \(at most 3\) through fills "\1", with no edge and no ref\./,
    );
  });

  // Nano Banana Pro Edit Ultra takes up to three style pictures in a slot of
  // its own beside the pool, so a wired picture can go either way.
  it("says how many wired nodes an optional slot can take instead of the pool", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "i2i" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /\(nano-banana-pro-edit-ultra\)[^\n]*An empty image node goes into the reference pool \(at most 11\) by an edge with into: "pool" and a ref @'ing it and a note saying what to do first, or into a slot \(at most 3\) by an edge with into: "style_images" and a note saying to pick it there and no ref\. An image node holding material goes into the reference pool \(at most 11\) by an edge with into: "pool" and a ref @'ing it, or into a slot \(at most 3\) through fills "style_images", with no edge and no ref\./,
    );
  });

  it("says which sources a model runs only with, one of a group where any member is enough", async () => {
    const i2v = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "i2v" }));
    expect(i2v).toMatch(/\(seedance-2\.5-image-to-video\)[^\n]* It runs only when "image" holds a node\./);
    const a2m = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "a2m" }));
    expect(a2m).toMatch(/\(mureka-v9\.5-generate-song\)[^\n]* It runs only when one of "song", "vocal", "melody" holds a node\./);
    const t2i = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" }));
    expect(t2i).toMatch(/\(nano-banana-2\)(?![^\n]*runs only when)/);
  });

  // A model that takes shots in the mode writes its words in the prompt on a
  // single-shot node and in its shots on a node with shots, so a node it @s is
  // @'d in the prompt or in the shot that speaks of it.
  it("says a node wired into a model that takes shots is @'d in the prompt, or in a shot on a node with shots", async () => {
    const said = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "ref" }));
    const line = said.split("\n- ").find((l) => l.includes("(wan-3.0-reference-to-video)")) ?? "";
    expect(line).toMatch(/Takes shots here:/);
    expect(line).toMatch(/images: [^\n]*then a mention of it in the prompt, or a shot on a node with shots\./);
  });

  it("says a node wired into the pool is mentioned in the prompt where the model takes no shots", async () => {
    const said = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "i2i" }));
    const line = said.split("\n- ").find((l) => l.includes("(nano-banana-pro-edit-ultra)")) ?? "";
    expect(line).not.toMatch(/Takes shots here|each shot/);
    expect(line).toMatch(/images: [^\n]*then a mention of it in the prompt\./);
  });

  it("says a mention of an image, video or audio node puts it in as reference material where the pool takes that kind", () => {
    expect(renderCapabilitiesForModel({ nodes: [] })).toMatch(
      /Mentioning an image, video or audio node puts it in as reference material instead, for a model whose reference pool takes that kind\./,
    );
  });

  // inner#1825: the canvas now wires a video into a sound node, so an empty one goes into the slot by an edge.
  it("says an empty video goes into a sound model's slot by an edge with a note, and one holding material through fills", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "sfx" });
    const line = renderGenerationModelsForModel(answer).split("\n").find((l) => l.includes("(hunyuan-video-foley)")) ?? "";
    expect(line).toMatch(/An empty video node goes into a slot \(at most 1\) by an edge with into: "video" and a note saying to pick it there and no ref\./);
    expect(line).toMatch(/A video node holding material goes into a slot \(at most 1\) through fills "video", with no edge and no ref\./);
    expect(line).not.toMatch(/unwired/);
  });

  it("says a node holding material goes into a slot through fills, with no note, wherever the model has a slot", async () => {
    const i2v = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "i2v" }));
    expect(i2v).toMatch(/\(seedance-2\.5-image-to-video\)[^\n]*An empty image node goes into a slot \(at most 1\) by an edge with into: "image" and a note saying to pick it there and no ref\. An image node holding material goes into a slot \(at most 1\) through fills "image", with no edge and no ref\./);
    const t2i = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" }));
    expect(t2i).toMatch(/\(krea-v2-large-text-to-image\)[^\n]*An image node holding material goes into a slot \(at most 3\) through fills "style_images", with no edge and no ref\./);
  });

  it("says the lyrics box is filled by a text node wired in, not set as a parameter", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "t2m" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /lyrics: the lyrics box on the panel, not set here; send words you wrote as a text node wired in with into: "lyrics", which is @'d there for you\./,
    );
  });

  it("names both boxes a song model's words can go into, and what each asks for", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "t2m" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /\(mureka-v9\.5-generate-song\)[^\n]*A written text node goes into the prompt by an edge with into: "pool" and a ref @'ing it, or into the lyrics box by an edge with into: "lyrics", which landing @s into that box, and no ref\./,
    );
  });

  it("says a ref can only @ words where nothing else wired in can be @'d", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "i2v" });
    const said = renderGenerationModelsForModel(answer);
    expect(said).toMatch(
      /\(seedance-2\.5-image-to-video\)[^\n]*An empty image node goes into a slot \(at most 1\) by an edge with into: "image" and a note saying to pick it there and no ref\.[^\n]*Nothing wired in but a text node can be @'d here, so a ref can only @ words\./,
    );
    const ref = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "ref" }));
    expect(ref).not.toMatch(/\(happyhorse-1\.1-reference-to-video\)[^\n]*Nothing wired in but a text node/);
  });

  it("says nodes for an optional slot cannot be @'d where the model has no pool of their kind", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /\(krea-v2-large-text-to-image\)[^\n]*An empty image node goes into a slot \(at most 3\) by an edge with into: "style_images" and a note saying to pick it there and no ref\./,
    );
  });

  it("prices a per-character model per thousand characters while it has no text", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/credits per 1000 characters of prompt/);
  });

  it("says how many results one request of a model makes and the counts it takes (inner#2370)", async () => {
    const said = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "t2m" }));
    expect(said).toMatch(/\(suno-generate-song\)[^\n]*Makes 2 results a request, so outputCount takes 2 or 4; 2 when left out\./);
    expect(said).not.toMatch(/\(mureka-v9\.5-generate-song\)[^\n]*results a request/);
  });

  it("names a model's vendor limit on the prompt, so a long script goes to a model that takes it (inner#2160)", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/\(gemini-3\.8-flash-text-to-speech\)[^\n]*takes at most 4000 bytes \(UTF-8\) in the prompt/);
  });

  it("states each prompt cap once: the catalog's cap is not repeated as the vendor's (inner#2160)", async () => {
    const said = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" }));
    expect(said).toMatch(/\(minimax-speech-2\.8-hd\)[^\n]*takes at most 10000 characters of prompt/);
    expect(said).not.toMatch(/\(minimax-speech-2\.8-hd\)[^\n]*10000 characters in the prompt/);
  });

  it("states the tightest of a model's caps on one field, which holds whatever else the run sets (inner#2160)", async () => {
    const said = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "t2m" }));
    expect(said).toMatch(/\(mureka-v9\.5-generate-song\)[^\n]*takes at most 1024 characters in the prompt/);
    expect(said).not.toMatch(/\(mureka-v9\.5-generate-song\)[^\n]*2000 characters in the prompt/);
  });

  it("leaves a cap on a param the shots fill to the shots sentence, and states none on a param the mode does not take (inner#2160)", async () => {
    const said = renderGenerationModelsForModel(await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "t2v" }));
    expect(said).not.toMatch(/"multi_prompt"/);
    expect(said).not.toMatch(/\(seedance-2\.5-text-to-video\)[^\n]*"(videos|audios)"/);
  });

  it("says when a model takes no prompt", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, {
      nodeType: "video",
      mode: "talking_head",
    });
    expect(renderGenerationModelsForModel(answer).toLowerCase()).toContain("no prompt");
  });

  it("names a parameter's declared type", async () => {
    // Stated on the slot's own line: every param the catalog gives a type to
    // is a slot, so a type clause reserved for settable fields renders never.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "i2i" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/images:[^\n]*a list/);
  });

  it("says a voice parameter's values come from elsewhere", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" });
    const rendered = renderGenerationModelsForModel(answer);
    // Asserted on the parameter's own line: the word "voices" also appears in
    // one model's prose, so a bare substring passes with the branch deleted.
    expect(rendered).toMatch(/voice_id:[^\n]*not free text/);
  });

  it("lists what the picker lists for a range it walks", async () => {
    // The picker walks an unstepped range one whole step at a time, so the
    // two ends alone would have a user ask for a value in between.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "t2v" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /duration: one of 3 \| 4 \| 5[^\n]*\| 30;/,
    );
  });

  it("states a stepped range by its bounds and step", async () => {
    // A slider, where the ends and the step say more than walking it would.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /stability: 0 to 1 in steps of 0.05;/,
    );
  });

  it("says a value the run drops applies only while its switch is on", async () => {
    // The four camera controls are drawn whatever the switch says, and the run
    // throws their values away while it is off -- so the default this states
    // is not what the run takes.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    expect(renderGenerationModelsForModel(answer)).toMatch(
      /camera:[^\n]*only while enable_camera is on/,
    );
  });

  it("says a voice stands on the first of its list rather than quoting the yaml default", async () => {
    // The panel sends the list's first voice until the user picks one, so the
    // yaml default is never what the run takes.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" });
    const rendered = renderGenerationModelsForModel(answer);
    expect(rendered).toMatch(/voice_id:[^\n]*defaults to the first entry of that list/);
    expect(rendered, "no voice line quotes a yaml default").not.toMatch(
      /voice_id:[^\n]*(Dennis|Alicia)/,
    );
  });

  it("leaves a gate off a mode whose model has no such switch", async () => {
    // Reference-to-music takes lyrics on every run: the model behind it
    // declares no instrumental switch, so a clause about one sends the user
    // looking for a control the panel never draws.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "a2m" });
    const rendered = renderGenerationModelsForModel(answer);
    expect(rendered).toMatch(/lyrics:/);
    expect(rendered, "no switch takes the lyrics box away here").not.toMatch(
      /lyrics:[^\n]*is_instrumental/,
    );
  });

  it("names the other modes of this node a model also serves", async () => {
    // What a model is good at is written once for the whole entry, so an
    // entry serving two modes says things about the other one. Naming that
    // mode is what lets a user place the sentence it belongs to.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "i2v" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/also serves first_last/i);
  });

  it("states the generation time as the ceiling the catalog measures", async () => {
    // Every catalog file heads the field "worst case". Called "about", a model
    // whose own guide says it is quick reads as two timings five times apart.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/credits at its defaults, up to 120s\)/);
  });

  it("names the parameters nothing here can reach, beside what it is for", async () => {
    // A user picks a model off the head line. A capability sold there whose
    // parameter has no control is one they cannot take, and the per-parameter
    // lines saying so are read after the choice is already made.
    // No model a panel reaches declares such a parameter today, so the answer
    // is built by hand: this is the rendering, not the catalog.
    expect(renderGenerationModelsForModel(withUnreachableSeed())).toMatch(
      /Nothing here reaches: seed\./,
    );
  });

  it("says a reference list is filled by an edge and a mention", async () => {
    // Which gesture fills the parameter belongs here, since the model picks a
    // shape out of it; how to click through that gesture is said once, in the
    // product guide, whose own test pins its three halves.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "i2i" });
    const rendered = renderGenerationModelsForModel(answer);
    expect(rendered).toMatch(/^ *images:.*an edge into this node, then a mention/m);
    expect(rendered).not.toMatch(/^ *images:.*choose that node from the list/m);
  });

  it("points at the product guide once, in its description, not on every parameter", () => {
    const description: unknown = generationModels.description;
    expect(typeof description === "string" ? description : "").toContain("get_product_guide");
  });

  it("names the product guide on no parameter line, pool or slot", async () => {
    // t2v has reference lists and no slots; talking_head has slots.
    for (const mode of ["t2v", "talking_head"] as const) {
      const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode });
      expect(renderGenerationModelsForModel(answer), mode).not.toContain("get_product_guide");
    }
  });

  it("says when the panel draws no control for a parameter", async () => {
    expect(renderGenerationModelsForModel(withUnreachableSeed())).toMatch(
      /seed: this panel draws no control for it; the run takes 7/,
    );
  });

  it("names the model the way the picker names it", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" });
    const rendered = renderGenerationModelsForModel(answer);
    if (!answer.available) throw new Error("t2i has models");
    // Asserted on the head line rather than as a substring: a display name
    // also turns up inside its own model's prose, so `toContain` passes with
    // the head rendering the id alone.
    const heads = rendered.split("\n").filter((line) => line.startsWith("- "));
    for (const model of answer.models) {
      const opening = `- ${model.displayName} (${model.name}) (`;
      expect(
        heads.some((line) => line.startsWith(opening)),
        `${model.name} is named the way the picker names it`,
      ).toBe(true);
    }
  });

  it("marks the parameters a wired node fills", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, {
      nodeType: "video",
      mode: "talking_head",
    });
    const rendered = renderGenerationModelsForModel(answer);
    // Rendered like any other field, an agent told it may set what it is shown
    // puts a URL here -- and the node takes it from the wiring instead.
    expect(rendered).toMatch(/image:[^\n]*another node on the canvas/);
  });

  it("states how much prompt a capped model takes", async () => {
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "audio", mode: "tts" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/5000 characters/);
  });

  it("states a list cap whatever else the parameter declares", async () => {
    // The cap belongs to the parameter, not to one of the shapes it can take:
    // a reference list states both its type and how many it holds.
    const answer = await run<PricedModelsForMode>(generationModels, { nodeType: "video", mode: "ref" });
    expect(renderGenerationModelsForModel(answer)).toMatch(/images:[^\n]*a list;[^\n]*at most 6/);
  });

  it("says a source slot is filled from the canvas rather than by wiring", async () => {
    // Drawing an edge fills none of these: a slot is picked by clicking a
    // node, and following an instruction to wire one leaves the slot empty.
    const answer = await run<PricedModelsForMode>(generationModels, {
      nodeType: "video",
      mode: "talking_head",
    });
    const rendered = renderGenerationModelsForModel(answer);
    expect(rendered).not.toContain("wired into this one");
    expect(rendered).toMatch(/image:[^\n]*another node on the canvas/);
  });

  it("marks an optional source slot the same as a required one", async () => {
    // LTX 2.3 can invent its speaker, so its image slot is optional.
    const answer = await run<PricedModelsForMode>(generationModels, {
      nodeType: "video",
      mode: "talking_head",
    });
    const ltx = renderGenerationModelsForModel(answer)
      .split("\n- ")
      .find((block) => block.includes("(ltx-2.3-lipsync)"));
    expect(ltx).toMatch(/image:[^\n]*another node on the canvas/);
  });
});

describe("what the running turn reads", () => {
  it.each([
    [
      "get_canvas_capabilities",
      canvasCapabilities,
      {},
      async (): Promise<string> =>
        renderCapabilitiesForModel(await run<CanvasCapabilityAnswer>(canvasCapabilities, {})),
    ],
    [
      "list_generation_models",
      generationModels,
      { nodeType: "image", mode: "t2i" },
      async (): Promise<string> =>
        renderGenerationModelsForModel(
          await run<PricedModelsForMode>(generationModels, { nodeType: "image", mode: "t2i" }),
        ),
    ],
  ])(
    "%s converts its answer to the text the model reads",
    async (_name, canvasTool, input, renderedText) => {
      const answer = await run<unknown>(canvasTool, input);
      const convert = (
        canvasTool as {
          toModelOutput?: (arg: { output: unknown }) => { type: string; value: string };
        }
      ).toModelOutput;
      // Without this the SDK hands the model the payload as JSON, and the turn
      // writes that JSON down for replay as well.
      expect(convert, "the tool declares toModelOutput").toBeTypeOf("function");
      const converted = convert?.({ output: answer });
      expect(converted?.type).toBe("text");
      expect(converted?.value).toBe(await renderedText());
    },
  );
});

/**
 * A tool's declared input schema.
 * @param tool - The tool to read.
 * @returns Its `inputSchema`.
 */
function canvasToolInput(tool: unknown): unknown {
  return (tool as { inputSchema: unknown }).inputSchema;
}

// The 3D catalog backs the 3D Space alone (inner#1691 design 6.1): its modes
// and models reach the canvas tools through none of their doors.
describe("the canvas tools stay closed to the 3D catalog", () => {
  it("get_canvas_capabilities names no 3D node and no 3D mode", async () => {
    const answer = await run<CanvasCapabilityAnswer>(canvasCapabilities, {});
    expect(answer.nodes.map((node) => node.nodeType).filter((type) => !["image", "video", "audio"].includes(type))).toEqual([]);
    const modes = answer.nodes.flatMap((node) => node.modes.map((mode) => mode.mode));
    expect(modes.filter((mode) => mode === "t23d" || mode === "i23d")).toEqual([]);
    expect(renderCapabilitiesForModel(answer)).not.toMatch(/t23d|i23d|tripo/i);
  });

  it.each(["3d", "three_d"])("propose_canvas_action refuses a %s node at its input", (type) => {
    const parsed = proposalInputSchema.safeParse({
      nodes: [{ role: "generate", type, name: "A fox", mode: "t23d", model: "tripo-h3.1-t23d", params: {}, prompt: [{ text: "a red fox" }] }],
      edges: [],
      rationale: "A fox model.",
    });
    expect(parsed.success).toBe(false);
    // Refused for the node type and nothing else.
    expect(parsed.error?.issues.map((issue) => issue.path.join("."))).toEqual(["nodes.0.type"]);
  });

  it.each([
    ["t23d", "tripo-h3.1-t23d"],
    ["t2i", "tripo-h3.1-t23d"],
    ["i2i", "tripo-h3.1-multiview"],
  ])("propose_canvas_action refuses an image node set to %s with %s", (mode, model) => {
    const sent = proposalInputSchema.parse({
      nodes: [{ role: "generate", type: "image", name: "A fox", mode, model, params: {}, prompt: [{ text: "a red fox" }] }],
      edges: [],
      rationale: "A fox model.",
    });
    expect(answerFor(sent).placed).toBe(false);
  });
});
