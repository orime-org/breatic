// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent's catalog tools on the Studio payer's own keys (inner#1953): a model the payer runs on their own key is
 * offered as runnable even where the deployment holds no key for it, and is never quoted a credit price, since a run of
 * it costs no credits; describing its inputs on our language model is said to take credits.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadLocales } from "@breatic/core";
import { setLocale } from "@breatic/shared";

import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";
import type * as Catalog from "@domain/model-catalog/model-catalog.js";
import type * as Keys from "@domain/provider/provider-keys.js";
import { payerKeyPlan } from "@domain/provider/provider-keys.js";

import { TOOL_MAP } from "../index.js";
import { renderGenerationModelsForModel, type PricedModelsForMode } from "../generation-models.js";

const h = vi.hoisted(() => ({ mediaOnPayer: new Set<string>(), describes: new Set<string>(), llmOnPayer: false }));

vi.mock("@domain/model-catalog/model-catalog.js", async (importOriginal) => {
  const original = await importOriginal<typeof Catalog>();
  return { ...original, estimateModelCredits: vi.fn(async () => ({ credits: 5, bound: "exact" })) };
});
vi.mock("@domain/provider/provider-keys.js", async (importOriginal) => {
  const original = await importOriginal<typeof Keys>();
  return {
    ...original,
    runDescribesInput: (model: string) => h.describes.has(model),
    // The listing tools read the payer's plan, which opens no key; resolveKeys opens one and is left to the runs.
    resolveKeys: vi.fn(async () => {
      throw new Error("a listing tool opened the payer's key");
    }),
    payerKeyPlan: vi.fn(async () => ({
      payerUserId: "admin-1",
      upstreams: h.llmOnPayer ? ["openrouter"] : [],
      models: Object.fromEntries([...h.mediaOnPayer].map((model) => [model, "fal"])),
    })),
  };
});

const CONTEXT = { context: { studioId: "studio-1" } };

/**
 * The tool built for a turn, called the way the SDK calls it.
 * @param name - The tool's name.
 * @returns Its execute.
 */
function executeOf(name: string): (input: unknown, options: object) => Promise<unknown> {
  const build = TOOL_MAP[name];
  if (build === undefined) throw new Error(`${name} is not registered`);
  const { execute } = build() as unknown as { execute?: (input: unknown, options: object) => Promise<unknown> };
  if (execute === undefined) throw new Error("no execute");
  return execute;
}

/**
 * The image models of t2i as the tool answers them for the studio.
 * @returns The answer.
 */
async function imageModels(): Promise<PricedModelsForMode> {
  return (await executeOf("list_generation_models")({ nodeType: "image", mode: "t2i" }, CONTEXT)) as PricedModelsForMode;
}

beforeEach(() => {
  loadLocales();
  setLocale("en");
  useFullCatalog();
  h.mediaOnPayer.clear();
  h.describes.clear();
  h.llmOnPayer = false;
  vi.mocked(payerKeyPlan).mockClear();
});

afterAll(() => {
  restoreProcessEnv();
});

describe("list_generation_models on the Studio payer's own keys", () => {
  it("offers a model on the payer's key as runnable, at no credits, even where the deployment holds no key for it", async () => {
    const before = await imageModels();
    if (!before.available) throw new Error("t2i has no models");
    const model = before.models[0]!.name;
    h.mediaOnPayer.add(model);

    const answer = await imageModels();
    if (!answer.available) throw new Error("t2i has no models");
    const line = renderGenerationModelsForModel({ available: true, models: answer.models.filter((m) => m.name === model) });
    expect(line).toContain("no credits; it runs on the Studio payer's own key");
    expect(line).not.toContain("Not set up on this deployment");
    expect(line).not.toMatch(/\d+(\.\d+)? credits/);
  });

  it("says describing its inputs takes credits when the language model runs on ours", async () => {
    const before = await imageModels();
    if (!before.available) throw new Error("t2i has no models");
    const model = before.models[0]!.name;
    h.mediaOnPayer.add(model);
    h.describes.add(model);

    const answer = await imageModels();
    if (!answer.available) throw new Error("t2i has no models");
    const line = renderGenerationModelsForModel({ available: true, models: answer.models.filter((m) => m.name === model) });
    expect(line).toContain("it runs on the Studio payer's own key, but describing its inputs takes credits");
  });

  it("still names the params a model on the payer's key does not take", async () => {
    const before = await imageModels();
    if (!before.available) throw new Error("t2i has no models");
    const model = before.models[0]!.name;
    h.mediaOnPayer.add(model);

    const answer = (await executeOf("list_generation_models")({ nodeType: "image", mode: "t2i", params: { not_a_setting: 1 } }, CONTEXT)) as PricedModelsForMode;
    if (!answer.available) throw new Error("t2i has no models");
    const line = renderGenerationModelsForModel({ available: true, models: answer.models.filter((m) => m.name === model) });
    expect(line).toContain("no credits; it runs on the Studio payer's own key");
    expect(line).toContain(`"not_a_setting" not taken: not a setting or value it takes`);
  });

  it("prices a model on our keys in credits, as before", async () => {
    const answer = await imageModels();
    if (!answer.available) throw new Error("t2i has no models");
    expect(answer.models.every((m) => m.price?.credits === 5)).toBe(true);
  });
});

describe("the payer's plan behind the catalog tools", () => {
  it("is read once per call, however many models or nodes it answers for", async () => {
    await imageModels();
    expect(vi.mocked(payerKeyPlan)).toHaveBeenCalledTimes(1);
    vi.mocked(payerKeyPlan).mockClear();
    await executeOf("get_generation_template")({ id: "carried-object-transition" }, CONTEXT);
    expect(vi.mocked(payerKeyPlan)).toHaveBeenCalledTimes(1);
  });
});

describe("get_generation_template on the Studio payer's own keys", () => {
  it("leaves a generate node on the payer's key out of the credit sum and says so", async () => {
    const all = String(await executeOf("get_generation_template")({ id: "carried-object-transition" }, CONTEXT));
    expect(all).toMatch(/costs 15 credits/);
    h.mediaOnPayer.add("seedance-2.5-image-to-video");

    const text = String(await executeOf("get_generation_template")({ id: "carried-object-transition" }, CONTEXT));
    expect(text).toMatch(/costs 10 credits/);
    expect(text).toContain(`"result" (seedance-2.5-image-to-video): no credits; it runs on the Studio payer's own key.`);
  });

  it("names each node on credits that the sum leaves out, so a template whose other nodes are on the payer's key does not read as free (inner#2160)", async () => {
    const { estimateModelCredits } = await import("@domain/model-catalog/model-catalog.js");
    vi.mocked(estimateModelCredits).mockImplementation(async (model) => (model.startsWith("minimax-speech") ? { credits: 10, bound: "per_thousand_chars" } : { credits: 5, bound: "exact" }));
    h.mediaOnPayer.add("infinitetalk-multi");
    h.mediaOnPayer.add("nano-banana-pro-edit-ultra");

    const text = String(await executeOf("get_generation_template")({ id: "two-speaker-talk" }, CONTEXT));
    vi.mocked(estimateModelCredits).mockImplementation(async () => ({ credits: 5, bound: "exact" }));
    expect(text).toContain(`"left-voice" (minimax-speech-2.8-hd): 10 credits per 1000 characters of prompt.`);
    expect(text).toContain(`"right-voice" (minimax-speech-2.8-hd): 10 credits per 1000 characters of prompt.`);
    expect(text).toContain(`"result" (infinitetalk-multi): no credits; it runs on the Studio payer's own key.`);
  });
});
