// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The music models, read off the real config.
 *
 * These read the config rather than a fixture because the failure they exist
 * to catch lives between two files: the worker builds its request from the
 * params a model DECLARES (`handlers/model-params.ts` drops anything else), so a
 * field the panel collects and the yaml does not name reaches the vendor as
 * nothing, and every browser-side test still passes.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { isModelTool, miniToolById } from "@breatic/shared/mini-tools";

import { getFullModelConfig, getModelCatalog, type FullModelEntry } from "@domain/model-catalog/model-catalog.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

beforeAll(useFullCatalog);
afterAll(restoreProcessEnv);

/**
 * The audio bucket's entry for a model name.
 * @param name - Model id as the catalog spells it.
 * @returns The full config entry.
 * @throws {Error} When the catalog has no such audio model.
 */
function audioEntry(name: string): FullModelEntry {
  const found = getFullModelConfig("audio").models.find((m) => m.name === name);
  if (!found) throw new Error(`no audio model named ${name}`);
  return found;
}

describe("Mureka V9.5 Song", () => {
  const song = (): FullModelEntry => audioEntry("mureka-v9.5-generate-song");

  it("serves both music modes", () => {
    expect(song().mode).toEqual(["t2m", "a2m"]);
  });

  it("collects lyrics in the lyrics editor", () => {
    expect(song().params?.lyrics).toMatchObject({ fill: "editor" });
  });

  // Reference song, melody and vocal are three audio slots of Reference to
  // Music; each upstream's binding names the field it is sent as.
  it.each(["song", "melody", "vocal"])("takes %s as an optional audio slot of a2m", (param) => {
    expect(song().params?.[param]).toMatchObject({
      fill: "canvas",
      accepts: "audio",
      optional: true,
      modes: ["a2m"],
    });
  });

  it("needs at least one of the three in a2m", () => {
    expect(song().source_groups).toEqual([{ mode: "a2m", any_of: ["song", "vocal", "melody"] }]);
  });
});

describe("Lyria 3 Pro", () => {
  it("takes one optional reference image", () => {
    expect(audioEntry("lyria-3-pro-music").params?.image).toMatchObject({
      fill: "canvas",
      accepts: "image",
      optional: true,
    });
  });
});

describe("Suno (inner#2370)", () => {
  it.each(["suno-generate-song", "suno-cover"])("%s makes two songs a request and runs on the gateway alone", (name) => {
    const entry = getModelCatalog().audio.find((m) => m.name === name);
    expect(entry?.outputs_per_run).toBe(2);
    expect(entry?.availability.upstreams.map((u) => u.upstream)).toEqual(["orime"]);
  });

  it.each(["suno-generate-song", "suno-cover"])("%s names its description box Song description", (name) => {
    expect(getModelCatalog().audio.find((m) => m.name === name)?.prompt_label).toBe("songDescription");
  });

  it("collects lyrics in the lyrics editor, in the own-lyrics way only", () => {
    expect(audioEntry("suno-generate-song").params?.lyrics).toMatchObject({ fill: "editor", when: { equals: { mode: "lyrics" } } });
  });
});

describe("every music model a reseller serves runs on WaveSpeed first", () => {
  it("puts WaveSpeed before every other upstream", () => {
    const music = getModelCatalog().audio.filter((m) =>
      (Array.isArray(m.mode) ? m.mode : [m.mode]).some((x) => x === "t2m" || x === "a2m"),
    );
    expect(music.length).toBeGreaterThan(0);
    // A model only our gateway serves has no reseller to put first (inner#2370).
    for (const model of music.filter((m) => m.availability.upstreams.some((u) => u.upstream !== "orime"))) {
      expect(model.availability.upstreams[0]?.upstream, model.name).toBe("wavespeed");
    }
  });
});

// inner#2370: a setting Suno's song, Cover and Extend share stands in the same place among the others on each.
describe("Suno's shared settings", () => {
  it("come in one order on the song, Cover and Extend", () => {
    const order = (name: string): string[] => Object.keys(audioEntry(name).params ?? {});
    const song = order("suno-generate-song");
    for (const name of ["suno-cover", "suno-extend"]) {
      const own = order(name);
      const shared = song.filter((key) => own.includes(key));
      expect(own.filter((key) => song.includes(key)), name).toEqual(shared);
    }
    const extend = miniToolById("audio.extend");
    const panel = extend !== undefined && isModelTool(extend) ? extend.params.map((param) => param.key) : [];
    expect(panel.filter((key) => song.includes(key))).toEqual(song.filter((key) => panel.includes(key)));
    expect(song.indexOf("max_mode")).toBeLessThan(song.indexOf("title"));
  });
});
