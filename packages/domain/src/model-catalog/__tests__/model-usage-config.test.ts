// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every generation model carries usage notes taken from its maker's own
 * documentation (inner#2040): what it does well, what it cannot do, what each
 * place it takes material is to it, and what its prompt can point at. The
 * agent reads them before it picks a model or writes a prompt, so a model with
 * none, or with a slot the notes leave out, is a model the agent plans on a
 * guess.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MODALITIES, fullModelEntry, getFullModelConfig } from "../model-catalog.js";
import { assertUsageDeclared } from "../model-usage.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

beforeAll(() => {
  useFullCatalog();
});

afterAll(() => {
  restoreProcessEnv();
});

/** A complete set of notes for a model taking one picture. */
const NOTES = {
  strengths: "Keeps a face the same across shots.",
  limits: "Cannot read text placed in a picture.",
  inputs: { image: "The first frame of the video." },
  prompt: "Describes the motion; it cannot point at part of the picture.",
  sources: ["https://example.com/docs/model"],
};

/**
 * Runs the loader's check over one model taking a picture through `image`.
 * @param usage - What the model declares as its notes.
 * @returns Nothing; throws when refused.
 */
const check = (usage: unknown): void =>
  assertUsageDeclared("video", [
    { name: "m", params: { image: { fill: "canvas" }, duration: { fill: "panel" } }, usage },
  ]);

describe("the loader's check", () => {
  it("accepts complete notes", () => {
    expect(() => check(NOTES)).not.toThrow();
  });

  it("refuses a model with no notes", () => {
    expect(() => check(undefined)).toThrow(/m.*usage/);
  });

  it.each(["strengths", "limits", "prompt"] as const)("refuses notes whose %s is missing or blank", (field) => {
    expect(() => check({ ...NOTES, [field]: undefined })).toThrow(new RegExp(field));
    expect(() => check({ ...NOTES, [field]: "  " })).toThrow(new RegExp(field));
  });

  it("refuses notes that leave out a place the model takes material", () => {
    expect(() => check({ ...NOTES, inputs: {} })).toThrow(/image/);
  });

  it("refuses notes naming a place the model has not", () => {
    expect(() => check({ ...NOTES, inputs: { ...NOTES.inputs, video: "A clip." } })).toThrow(/video/);
  });

  it("refuses notes whose inputs are missing or not a map, even for a model that takes no material", () => {
    const bare = (inputs: unknown): void =>
      assertUsageDeclared("image", [{ name: "t", params: { prompt: { fill: "editor" } }, usage: { ...NOTES, inputs } }]);
    expect(() => bare({})).not.toThrow();
    for (const inputs of [undefined, null, [], "none"]) expect(() => bare(inputs)).toThrow(/t.*inputs/);
  });

  it("refuses notes with no source, or a source that is not an https address", () => {
    expect(() => check({ ...NOTES, sources: [] })).toThrow(/sources/);
    expect(() => check({ ...NOTES, sources: ["http://example.com/docs"] })).toThrow(/sources/);
    expect(() => check({ ...NOTES, sources: ["the vendor's site"] })).toThrow(/sources/);
  });
});

describe("the catalog's notes", () => {
  it("cover every model of every modality", () => {
    const missing = MODALITIES.flatMap((modality) =>
      getFullModelConfig(modality).models.filter((model) => model.usage === undefined).map((model) => model.name),
    );
    expect(missing).toEqual([]);
  });

  it("spell no way of naming material, which each upstream's mentions own (inner#2040)", () => {
    // A quoted name for a reference, "@image1"-style tags, <IMAGE_REF_0>-style tags and [Image 1]-style labels.
    const spelling = /"[^"]{0,40}\b(reference|image|picture|video|audio|clip)\b[^"]{0,20}"|@[A-Za-z]+ ?\d|<[A-Z_]+\d*>|\[(Image|Picture|Video|Audio|Shot) ?\d/;
    const spelled = MODALITIES.flatMap((modality) =>
      getFullModelConfig(modality).models.flatMap((model) => {
        const { strengths, limits, inputs, prompt } = model.usage;
        return [strengths, limits, prompt, ...Object.values(inputs)].filter((text) => spelling.test(text)).map((text) => `${model.name}: ${text}`);
      }),
    );
    expect(spelled).toEqual([]);
  });

  it("are found by model name, and a name the catalog has not finds none", () => {
    const [first] = getFullModelConfig("image").models;
    if (first === undefined) throw new Error("the image catalog is empty");
    expect(fullModelEntry(first.name)).toEqual(first);
    expect(fullModelEntry("no-such-model")).toBeUndefined();
  });
});
