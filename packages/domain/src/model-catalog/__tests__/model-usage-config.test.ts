// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Every generation model carries usage notes taken from its maker's own
 * documentation (inner#2040): what it does well, what it cannot do, what each
 * place it takes material is to it, and what its prompt can point at. The
 * agent reads them when a choice or a prompt turns on what a model can do, so a
 * model with none, or with a slot the notes leave out, is a model the agent
 * plans on a guess.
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
    const spelling = spellingPattern();
    const spelled = MODALITIES.flatMap((modality) =>
      getFullModelConfig(modality).models.flatMap((model) => {
        const { strengths, limits, inputs, prompt } = model.usage;
        return [strengths, limits, prompt, ...Object.values(inputs)].filter((text) => spelling.test(text)).map((text) => `${model.name}: ${text}`);
      }),
    );
    expect(spelled).toEqual([]);
  });

  it("are scanned for every spelling the catalog declares and for quoted reference names, and nothing else", () => {
    const spelling = spellingPattern();
    for (const text of [
      "Name the subject <Picture 1>.",
      "Refer to the inputs as Image 1 and Image 2.",
      "Call it the reference image 2.",
      "Write each shot as Shot 1: a cat.",
      "Open with [Shot 2] At 00:03.000, a door.",
      "Tag it @image1.",
      "Meta names a reference by position, such as 'the first reference'.",
    ]) expect(spelling.test(text), text).toBe(true);
    for (const text of [
      "Sound tags such as <laugh> are read as sounds.",
      "GPT Image 2.6 keeps baked-in text legible.",
      "Each video 3-30 s.",
      "Edits follow the user's 'make the lighting a bit warmer'.",
    ]) expect(spelling.test(text), text).toBe(false);
  });

  it("are found by model name, and a name the catalog has not finds none", () => {
    const [first] = getFullModelConfig("image").models;
    if (first === undefined) throw new Error("the image catalog is empty");
    expect(fullModelEntry(first.name)).toEqual(first);
    expect(fullModelEntry("no-such-model")).toBeUndefined();
  });
});

/**
 * One pattern for every way the catalog names material or writes a shot line:
 * each declared mention, into_prompt and first_into_prompt up to its {prompt},
 * with any number where the template has {n}, {start}, {end} or {at}, plus a
 * quoted name for a reference.
 */
function spellingPattern(): RegExp {
  const templates = new Set(
    MODALITIES.flatMap((modality) =>
      getFullModelConfig(modality).models.flatMap((model) =>
        Object.values(model.params ?? {}).flatMap(({ mention, into_prompt, first_into_prompt }) =>
          [mention, into_prompt, first_into_prompt].filter((text): text is string => typeof text === "string"),
        ),
      ),
    ),
  );
  const declared = [...templates].map((template) =>
    template
      .replace(/\{prompt\}[\s\S]*/, "")
      .trimEnd()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\\{n\\\}/g, String.raw`\d+(?!\.?\d)`)
      .replace(/\\\{(start|end|at)\\\}/g, String.raw`[\d.:]+`),
  );
  const quoted = String.raw`(?<![A-Za-z])['"][^'"]{0,40}\b(reference|image|picture|video|audio|clip)\b[^'"]{0,20}['"](?![A-Za-z])`;
  return new RegExp([quoted, ...declared].join("|"));
}
