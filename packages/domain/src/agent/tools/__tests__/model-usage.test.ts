// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * get_model_usage hands the agent a model's usage notes (inner#2040), so a
 * choice or a prompt can rest on what the model is documented to do.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { asSchema } from "ai";

import { modelUsageTool } from "@domain/agent/tools/model-usage.js";
import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import { getFullModelConfig, MODALITIES } from "@domain/model-catalog/model-catalog.js";

beforeEach(() => {
  restoreProcessEnv();
  useFullCatalog();
});

afterAll(() => {
  restoreProcessEnv();
});

const inputSchema = (modelUsageTool as unknown as {
  inputSchema: { safeParse: (input: unknown) => { success: boolean; data?: unknown } };
}).inputSchema;

/**
 * Calls the tool the way the SDK does.
 * @param input - What the agent sends.
 * @returns What it answers.
 */
async function read(input: unknown): Promise<string> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new Error(`the input schema refused ${JSON.stringify(input)}`);
  const { execute } = modelUsageTool as unknown as { execute: (i: unknown, o: object) => Promise<string> };
  return execute(parsed.data, {});
}

/**
 * The first video model that takes material somewhere.
 * @returns Its full entry.
 */
function aVideoModelTakingMaterial(): ReturnType<typeof getFullModelConfig>["models"][number] {
  const found = getFullModelConfig("video").models.find((model) => Object.keys(model.usage?.inputs ?? {}).length > 0);
  if (found === undefined) throw new Error("no video model takes material");
  return found;
}

describe("get_model_usage input", () => {
  it("serializes with an object root", () => {
    const schema = asSchema(modelUsageTool.inputSchema).jsonSchema as { type?: unknown };
    expect(schema.type).toBe("object");
  });

  it("takes one to four model names", () => {
    expect(inputSchema.safeParse({ models: [] }).success).toBe(false);
    expect(inputSchema.safeParse({ models: ["a", "b", "c", "d"] }).success).toBe(true);
    expect(inputSchema.safeParse({ models: ["a", "b", "c", "d", "e"] }).success).toBe(false);
  });
});

describe("get_model_usage answer", () => {
  it("gives each named model its strengths, limits, inputs and prompt, without the source addresses", async () => {
    const model = aVideoModelTakingMaterial();
    const usage = model.usage;
    const answer = await read({ models: [model.name] });

    expect(answer).toContain(model.name);
    expect(answer).toContain(usage.strengths);
    expect(answer).toContain(usage.limits);
    expect(answer).toContain(usage.prompt);
    for (const [slot, meaning] of Object.entries(usage.inputs)) {
      expect(answer).toContain(slot);
      expect(answer).toContain(meaning);
    }
    for (const source of usage.sources) expect(answer).not.toContain(source);
  });

  it("writes no inputs for a model that takes no material, and says nothing its notes do not", async () => {
    const model = getFullModelConfig("image").models.find((entry) => Object.keys(entry.usage?.inputs ?? {}).length === 0);
    if (model === undefined) throw new Error("every image model takes material");
    const answer = await read({ models: [model.name] });
    expect(answer).not.toMatch(/Inputs:/);
    expect(answer).not.toMatch(/Takes no material/);
    expect(answer).toContain(model.usage.prompt);
  });

  it("answers several models in the order they were named", async () => {
    const [a, b] = getFullModelConfig("image").models;
    if (a === undefined || b === undefined) throw new Error("the image catalog has fewer than two models");
    const answer = await read({ models: [b.name, a.name] });
    expect(answer.indexOf(b.name)).toBeLessThan(answer.indexOf(a.name));
  });

  it("fails on a name the catalog has not, naming it", async () => {
    const [known] = getFullModelConfig("image").models;
    if (known === undefined) throw new Error("the image catalog is empty");
    await expect(read({ models: ["no-such-model", known.name] })).rejects.toThrow(/no-such-model/);
  });

  it("on a shown label instead of a catalog name, names every catalog model carrying that label", async () => {
    const models = getFullModelConfig("audio").models;
    const shared = models.find((model) => model.variant !== undefined && models.some((peer) => peer !== model && peer.display_name === model.display_name));
    if (shared?.variant === undefined || shared.display_name === undefined) throw new Error("no two audio models share a display name");
    const carriers = models.filter((model) => model.display_name === shared.display_name).map((model) => model.name);

    const byLabel = read({ models: [shared.display_name.toLowerCase()] });
    await expect(byLabel).rejects.toThrow(new RegExp(carriers.join("[^]*")));
    await expect(read({ models: [`${shared.display_name} ${shared.variant}`] })).rejects.toThrow(new RegExp(`\\b${shared.name}\\b`));
    await expect(read({ models: ["no-such-model"] })).rejects.not.toThrow(/carr/);
  });
});

describe("get_model_usage description", () => {
  const description = (): string => String((modelUsageTool as { description?: unknown }).description).replace(/\s+/g, " ");

  it("says what the notes hold and where they come from", () => {
    expect(description()).toMatch(/maker's documentation/);
    expect(description()).toMatch(/what a model does well, what it cannot do/);
  });

  it("offers the notes as information and leaves how to use them to the agent (inner#2040)", () => {
    expect(description()).toMatch(/only tells models apart; the notes say more/);
    expect(description()).not.toMatch(/\bbefore proposing\b|\bmust\b|\balways\b|\bsay why\b|\bcrop/i);
  });

  it("says which inputs are made into a file the model takes, so a format a note names rules none out (inner#2134)", async () => {
    const answer = await read({ models: ["seedance-2.5-text-to-video"] });
    expect(answer).toMatch(/Made into a JPEG or an MP3 .*: .*\baudios\b/);
    expect(answer).not.toMatch(/Made into a JPEG or an MP3 .*\bvideos\b/);
  });

  it("declares the formats of every audio input whose note names them, so another one is remade", () => {
    const silent = MODALITIES.flatMap((modality) => getFullModelConfig(modality).models).flatMap((model) =>
      Object.entries(model.usage.inputs).filter(([slot, note]) => {
        const param = model.params?.[slot] as { accepts?: string; containers?: string[] } | undefined;
        return param?.accepts === "audio" && /\b(wav|mp3)\b/i.test(note) && param.containers === undefined;
      }).map(([slot]) => `${model.name}.${slot}`));
    expect(silent).toEqual([]);
  });

  it("remakes every PNG for Wan 3.0, whose maker takes none with a transparent part", () => {
    const pictures = getFullModelConfig("video").models.filter((model) => model.name.startsWith("wan-3.0")).flatMap((model) =>
      Object.values(model.params ?? {}).filter((param) => (param as { accepts?: string }).accepts === "image" && !("joins" in (param as object))));
    expect(pictures).toHaveLength(4);
    for (const param of pictures) expect(param).toMatchObject({ containers: ["jpg", "webp"] });
  });

  it("says nothing of it for a model that states no limit on a file, or takes none", async () => {
    expect(await read({ models: ["vocal-remover"] })).not.toContain("Made into");
  });
});
