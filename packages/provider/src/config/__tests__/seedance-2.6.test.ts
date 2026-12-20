// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Seedance 2.6 and 2.6 Flash (inner#2428): text-to-video (with references) and image-to-video, each the matching
 * Seedance 2.5 model without 480p and without a draft. 2.6 runs on WaveSpeed and OpenRouter here, and on ToAPIs through
 * our gateway, which serves its relaxed moderation; 2.6 Flash runs on WaveSpeed alone, so it has no relaxed moderation.
 */

import { describe, expect, it } from "vitest";
import { createProvider } from "../../provider.js";
import { catalog, directKeys, shipped, type CatalogModel } from "./shipped.js";

const direct = createProvider({ config: shipped(), keyOf: directKeys, llmMaxRetries: 0, cleanText: (t) => t });
const models = catalog().models;

/**
 * A catalog model by name, failing the case when the catalog does not hold it.
 * @param name - The model.
 * @returns Its entry.
 */
function model(name: string): CatalogModel & { draft_final?: string } {
  const entry = models.find((m) => m.name === name);
  expect(entry, `${name} is in the catalog`).toBeDefined();
  return entry!;
}

/** Each 2.6 model, the 2.5 model it copies, its resolutions and the upstreams it is bound to here. */
const PAIRS = [
  { name: "seedance-2.6-text-to-video", from: "seedance-2.5-text-to-video", display: "Seedance 2.6", resolutions: ["720p", "1080p", "4k"], upstreams: ["wavespeed", "openrouter"], relaxed: true },
  { name: "seedance-2.6-image-to-video", from: "seedance-2.5-image-to-video", display: "Seedance 2.6", resolutions: ["720p", "1080p", "4k"], upstreams: ["wavespeed", "openrouter"], relaxed: true },
  { name: "seedance-2.6-flash-text-to-video", from: "seedance-2.5-flash-text-to-video", display: "Seedance 2.6 Flash", resolutions: ["720p", "1080p"], upstreams: ["wavespeed"], relaxed: false },
  { name: "seedance-2.6-flash-image-to-video", from: "seedance-2.5-flash-image-to-video", display: "Seedance 2.6 Flash", resolutions: ["720p", "1080p"], upstreams: ["wavespeed"], relaxed: false },
] as const;

describe.each(PAIRS)("$name", ({ name, from, display, resolutions, upstreams, relaxed }) => {
  it("is in the catalog under its 2.6 name, with the 2.5 model's modes", () => {
    expect(model(name).display_name).toBe(display);
    expect(model(name).mode).toEqual(model(from).mode);
  });

  it("takes 720p and up, 720p by default", () => {
    expect(model(name).params.resolution).toMatchObject({ values: resolutions, default: "720p" });
  });

  it("has no draft: no switch, no forced 480p and no final model", () => {
    expect(model(name).params.draft).toBeUndefined();
    expect(model(name).forces ?? []).not.toContainEqual(expect.objectContaining({ id: "draft_480p" }));
    expect(model(name).draft_final).toBeUndefined();
  });

  it("keeps every other param of the 2.5 model as it is", () => {
    const own = { ...model(name).params };
    const theirs = { ...model(from).params } as Record<string, unknown>;
    for (const p of ["resolution", "draft", ...(relaxed ? [] : ["relaxed_moderation"])]) {
      delete (own as Record<string, unknown>)[p];
      delete theirs[p];
    }
    expect(own).toEqual(theirs);
  });

  it(relaxed ? "offers relaxed moderation, served by the gateway alone" : "offers no relaxed moderation, which no upstream of it serves", () => {
    if (relaxed) expect(model(name).params.relaxed_moderation).toMatchObject({ default: false, values: [true, false] });
    else expect(model(name).params.relaxed_moderation).toBeUndefined();
  });

  it("is bound to its upstreams here", () => {
    expect(direct.config.models[name]!.map((b) => b.upstream)).toEqual(upstreams);
  });
});
