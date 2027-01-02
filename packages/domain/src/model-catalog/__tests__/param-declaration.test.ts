// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a parameter declares about how it gets filled (#269).
 *
 * A declaration that contradicts itself is worse than one that is missing:
 * the panel, the proposal tool and the enqueue gate all read it, and each
 * quietly answers around the contradiction in its own way. Refused while the
 * catalog loads, it is one message on the machine that ships the yaml.
 */

import { describe, it, expect, afterEach, vi } from "vitest";

import { assertParamDeclarations } from "../param-declaration.js";
import { fixtureUsage, slotsOf } from "./fixture-catalog.js";

/** A page a limit is written on. */
const PAGE = "https://vendor.example/docs";

/**
 * One model with the parameters a case wants to hold up.
 * @param params - The parameter declarations under test.
 * @param mode - The modes the model serves.
 * @returns A single-model list shaped the way the catalog holds it.
 */
function modelWith(
  params: Record<string, unknown>,
  mode: string | string[] = "i2v",
): Array<{ name: string; mode: string | string[]; params: Record<string, unknown> }> {
  return [{ name: "a-model", mode, params }];
}

describe("a parameter declaration", () => {
  it("passes when every field agrees with the model around it", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({
          image: { fill: "canvas", accepts: "image" },
          duration: { fill: "panel" },
          enable_camera: { fill: "panel" },
          lens: { fill: "panel", when: { flag_on: "enable_camera" } },
          end_image: { fill: "canvas", accepts: "image", modes: ["first_last"] },
          seed: { fill: "none", note: "reproducibility plumbing" },
        }, ["i2v", "first_last"]),
      ),
    ).not.toThrow();
  });

  // inner#1305: a model's own input ceilings, read by the panel and the server.
  it("passes a media param that caps its length and its size", () => {
    expect(() =>
      assertParamDeclarations(
        "audio",
        modelWith({ audio: { fill: "tool", accepts: "audio", max_total_duration: 1800, max_bytes: 536_870_912, limits_source: [PAGE] } }, "enhance"),
      ),
    ).not.toThrow();
  });

  describe("the limits it sets on a file (inner#2134)", () => {
    const image = { fill: "canvas", accepts: "image", containers: ["jpg", "png"], max_bytes: 1, min_side: 1, max_side: 2, min_pixels: 1, max_pixels: 4, max_ratio: 2.5, limits_source: [PAGE] };
    const load = (params: Record<string, unknown>) => (): void => assertParamDeclarations("video", modelWith(params));

    it("passes every limit a picture, a video and an audio can have", () => {
      expect(load({
        image,
        video: { ...image, accepts: "video", containers: ["mp4", "mov"], sizes: [[1280, 720]] },
        audio: { fill: "canvas", accepts: "audio", containers: ["mp3", "m4a"], max_bytes: 1, limits_source: [PAGE] },
      })).not.toThrow();
    });

    it.each([
      ["no page they are written on", { ...image, limits_source: undefined }, /limits_source/],
      ["a page that is no https address", { ...image, limits_source: ["the docs"] }, /limits_source/],
      ["a least side above the largest", { ...image, min_side: 3 }, /min_side/],
      ["fewest pixels above the most", { ...image, min_pixels: 5 }, /min_pixels/],
      ["a format no file of ours is in", { ...image, containers: ["jpeg"] }, /jpeg/],
      ["fixed sizes on a picture", { ...image, sizes: [[1, 1]] }, /sizes/],
      ["a frame on an audio", { fill: "canvas", accepts: "audio", max_side: 2, limits_source: [PAGE] }, /max_side/],
      ["nothing it takes", { ...image, fill: "panel", accepts: undefined }, /accepts/],
    ])("is refused with %s", (_case, declared, said) => {
      expect(load({ image: declared })).toThrow(said);
    });

    it("is refused on a slot whose files travel in a pool, whose own limits hold for them", () => {
      expect(load({ images: { ...image, fill: "pool", type: "list", mention: "image {n}" }, style_images: { ...image, type: "list", joins: "images", prompt_note: "{list}" } })).toThrow(/style_images.*joins/s);
    });

    it("is refused where a picture would be remade beside its mask, which would no longer lie on it", () => {
      const mask = { fill: "tool", accepts: "image" };
      expect(load({ image: { fill: "tool", accepts: "image", min_side: 2, limits_source: [PAGE] }, mask_image: mask })).not.toThrow();
      expect(load({ image: { fill: "tool", accepts: "image", max_side: 2, limits_source: [PAGE] }, mask_image: mask })).toThrow(/mask_image/);
    });
  });

  it("lets only a switch say that it runs another model", () => {
    expect(() =>
      assertParamDeclarations("video", modelWith({ prime: { fill: "panel", values: [true, false], default: false, label: "Prime", switches_model: true } })),
    ).not.toThrow();
    expect(() =>
      assertParamDeclarations("video", modelWith({ quality: { fill: "panel", values: ["low", "high"], default: "low", switches_model: true } })),
    ).toThrow(/a-model.*quality.*switches_model/s);
  });

  it("is refused when a slot does not say which kind of node it takes", () => {
    expect(() => assertParamDeclarations("video", modelWith({ image: { fill: "canvas" } }))).toThrow(
      /a-model.*image.*accepts/s,
    );
  });

  it("takes a pool's mention with one position placeholder", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({
          images: { fill: "pool", accepts: "image", type: "list", mention: "@image{n}" },
          videos: { fill: "pool", accepts: "video", type: "list", mention: "<VIDEO_{i}>" },
        }),
      ),
    ).not.toThrow();
  });

  it("is refused when a mention sits on a param the pool does not fill", () => {
    // Only a chip picked from the pool is written with it; anywhere else it is
    // a spelling nothing reads.
    expect(() =>
      assertParamDeclarations("video", modelWith({ image: { fill: "canvas", accepts: "image", mention: "image {n}" } })),
    ).toThrow(/a-model\.image: only a pool param, or a mini-tool's own list, writes its entries with a mention/);
  });

  it.each([
    ["no placeholder", "the image"],
    ["both placeholders", "{n} of {i}"],
    ["the same placeholder twice", "{n}{n}"],
  ])("is refused when a mention has %s", (_case, mention) => {
    expect(() =>
      assertParamDeclarations("video", modelWith({ images: { fill: "pool", accepts: "image", type: "list", mention } })),
    ).toThrow(/a-model\.images: a mention holds exactly one \{n\} or \{i\}/);
  });

  it("is refused when a pool does not say which kind of node it takes", () => {
    // The gate finds a carrier by what it accepts, so a pool that says nothing
    // carries nothing and every submission through it is refused before it is
    // sent.
    expect(() => assertParamDeclarations("video", modelWith({ images: { fill: "pool" } }))).toThrow(
      /a-model.*images.*accepts/s,
    );
  });

  it("is refused when a gate names a parameter the model does not declare", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ lens: { fill: "panel", when: { flag_on: "enable_camera" } } }),
      ),
    ).toThrow(/a-model.*lens.*enable_camera/s);
  });

  it("is refused when the prompt's condition names a parameter the model does not declare", () => {
    expect(() =>
      assertParamDeclarations("audio", [
        { name: "a-model", mode: "a2m", prompt_when: { equals: { compose: "references" } }, params: { compose_from: { fill: "panel", values: ["references", "melody"], default: "references" } } },
      ]),
    ).toThrow(/a-model.*prompt_when.*compose/s);
  });

  it("passes a prompt condition on a parameter the model declares", () => {
    expect(() =>
      assertParamDeclarations("audio", [
        { name: "a-model", mode: "a2m", prompt_when: { equals: { compose_from: "references" } }, params: { compose_from: { fill: "panel", values: ["references", "melody"], default: "references" } } },
      ]),
    ).not.toThrow();
  });

  it("is refused when it limits itself to a mode the model does not serve", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ end_image: { fill: "canvas", accepts: "image", modes: ["first_last"] } }),
      ),
    ).toThrow(/a-model.*end_image.*first_last/s);
  });

  it("passes a style slot that holds three files", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          { style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 3, optional: true } },
          "t2i",
        ),
      ),
    ).not.toThrow();
  });

  it("is refused when the style slot holds anything but three files", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          { style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 2 } },
          "t2i",
        ),
      ),
    ).toThrow(/a-model.*style_images.*3/s);
  });

  it("passes a style slot that joins the model's own pool with a prompt note", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          {
            images: { fill: "pool", accepts: "image", type: "list", max_items: 13, mention: "image {n}" },
            style_images: {
              fill: "canvas",
              accepts: "image",
              type: "list",
              max_items: 3,
              optional: true,
              joins: "images",
              prompt_note: "{list} are style references.",
            },
          },
          "i2i",
        ),
      ),
    ).not.toThrow();
  });

  it("is refused when a slot joins a param that is not one of the model's pools", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          {
            ratio: { fill: "panel", values: ["1:1"], default: "1:1" },
            style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 3, joins: "ratio", prompt_note: "{list}" },
          },
          "i2i",
        ),
      ),
    ).toThrow(/a-model.*style_images.*joins/s);
  });

  it("is refused when a slot joins a slot that itself joins another, whose files would not be sent", () => {
    const slot = { fill: "tool", accepts: "image", type: "list", max_items: 3, optional: true, mention: "image {n}", prompt_note: "{list}" };
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          {
            images: { fill: "tool", accepts: "image", type: "list", max_items: 3, mention: "image {n}" },
            first: { ...slot, joins: "images" },
            second: { ...slot, mention: undefined, joins: "first" },
          },
          "layers",
        ),
      ),
    ).toThrow(/a-model.*second.*joins "first"/s);
  });

  it("is refused when a slot joins a pool that does not say how its files are named", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          {
            images: { fill: "pool", accepts: "image", type: "list", max_items: 13 },
            style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 3, joins: "images", prompt_note: "{list}" },
          },
          "i2i",
        ),
      ),
    ).toThrow(/a-model.*style_images.*mention/s);
  });

  it("is refused when a joining slot has no prompt note naming the list", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          {
            images: { fill: "pool", accepts: "image", type: "list", max_items: 13, mention: "image {n}" },
            style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 3, joins: "images", prompt_note: "Use the style." },
          },
          "i2i",
        ),
      ),
    ).toThrow(/a-model.*style_images.*\{list\}/s);
  });

  it.each(["upstream", "upstream_values", "item_key"])("refuses %s, which says how an upstream takes the param and belongs in its binding", (key) => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith({ style_images: { fill: "canvas", accepts: "image", type: "list", max_items: 3, [key]: "image" } }, "t2i"),
      ),
    ).toThrow(new RegExp(`a-model\\.style_images.*${key}`, "s"));
  });

  it("is refused when it caps how many it takes without saying it takes a list", () => {
    // A cap counts entries, and only a list has entries. The gate reads a
    // param that does not say `list` as one URL string, so a declaration
    // carrying both reads as a single string to the gate and as an array to
    // the cap check and the transport -- the same submission judged by two
    // shapes of the same field.
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith({ images: { fill: "none", note: "no panel", accepts: "image", max_items: 20 } }, "generate"),
      ),
    ).toThrow(/a-model.*images.*max_items.*list/s);
  });

  it("is refused when it still declares a conditional cap", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({
          images: {
            fill: "pool",
            accepts: "image",
            type: "list",
            max_items: 7,
            max_items_when_present: { video: 4 },
          },
        }),
      ),
    ).toThrow(/a-model.*images.*max_items_when_present/s);
  });

  it("is refused when it does not say how it gets filled at all", () => {
    expect(() => assertParamDeclarations("video", modelWith({ seed: {} }))).toThrow(
      /a-model.*seed.*fill/s,
    );
  });

  it("is refused when it says it has no control without saying why", () => {
    expect(() =>
      assertParamDeclarations("video", modelWith({ seed: { fill: "none" } })),
    ).toThrow(/a-model.*seed.*note/s);
  });



  it("is refused when it spells the one shape a list can be any other way", () => {
    // Readers compare this field against that exact string: anything else is
    // read as one URL, so a capitalised spelling turns a list into a string
    // the source gate then finds empty.
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ images: { fill: "pool", accepts: "image", type: "List" } }),
      ),
      // The field it is about, not just the model and the param: a declaration
      // has three closed sets in it and a bare message fits any of them.
    ).toThrow(/a-model\.images: type .*"list"/s);
  });

  it("names every field the parser refused, not just the first", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ images: { fill: "nowhere", accepts: "image", type: "List" } }),
      ),
    ).toThrow(/fill[\s\S]*type|type[\s\S]*fill/);
  });

  it("is refused when a cap is zero, negative or fractional", () => {
    // Every reader takes a cap it cannot use as no cap at all, so a typo here
    // widens the limit instead of narrowing it.
    for (const bad of [0, -14, 1.5]) {
      expect(() =>
        assertParamDeclarations(
          "image",
          modelWith({ images: { fill: "pool", accepts: "image", type: "list", max_items: bad } }, "i2i"),
        ),
      ).toThrow(/a-model.*images/s);
    }
  });

  it("is refused when a list slot does not say how many files it holds", () => {
    // The slot's thumbnails, its "+ N/max" and the gate all read the cap, so a
    // list slot without one has no limit any of them can show.
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ image: { fill: "canvas", accepts: "image", type: "list" } }),
      ),
    ).toThrow(/a-model.*image.*max_items/s);
  });

  it("is refused when it names a field no declaration has", () => {
    // A misspelled key used to be dropped in silence, and the param then read
    // as whatever the missing field defaults to.
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ image: { fill: "canvas", accepts: "image", when: { sources: "video" } } }),
      ),
    ).toThrow(/a-model.*image/s);
  });

  it("lets a storyboard declare its shots written into the prompt, and nothing else (#2218)", () => {
    const shots = {
      fill: "storyboard",
      type: "items",
      max_items: 6,
      fields: { prompt: { type: "text" }, duration: { values: [1, 2, 3] } },
    };
    expect(() =>
      assertParamDeclarations("video", modelWith({ shots: { ...shots, into_prompt: "Shot {n}: {prompt}" } })),
    ).not.toThrow();
    expect(() => assertParamDeclarations("video", modelWith({ shots }))).toThrow(/a-model\.shots.*into_prompt/s);
    expect(() =>
      assertParamDeclarations("video", modelWith({ tier: { fill: "storyboard", values: ["customize"] } })),
    ).toThrow(/a-model\.tier.*type: items/s);
  });

  it("lets a list editor state a floor and name the param it stands in for", () => {
    expect(() =>
      assertParamDeclarations(
        "tts",
        modelWith({
          voice_id: { fill: "remote", remote_source: "voices" },
          speakers: { fill: "panel", type: "items", min_items: 2, max_items: 2, replaces: "voice_id" },
        }, "tts"),
      ),
    ).not.toThrow();
  });

  it("is refused when it stands in for a param the model does not declare", () => {
    expect(() =>
      assertParamDeclarations(
        "tts",
        modelWith({ speakers: { fill: "panel", type: "items", replaces: "voice" } }, "tts"),
      ),
    ).toThrow(/a-model\.speakers.*replaces "voice"/s);
  });

  it("is refused when its floor sits above its cap", () => {
    expect(() =>
      assertParamDeclarations(
        "tts",
        modelWith({ speakers: { fill: "panel", type: "items", min_items: 3, max_items: 2 } }, "tts"),
      ),
    ).toThrow(/a-model\.speakers.*min_items/s);
  });

  it("lets a choice name the language each of its values is, one for one", () => {
    const language = {
      fill: "panel",
      values: ["English (United States)", "Japanese (Japan)"],
      default: "English (United States)",
    };
    expect(() =>
      assertParamDeclarations("tts", modelWith({ language: { ...language, value_locales: ["en-US", "ja-JP"] } }, "tts")),
    ).not.toThrow();
    expect(() =>
      assertParamDeclarations("tts", modelWith({ language: { ...language, value_locales: ["en-US"] } }, "tts")),
    ).toThrow(/a-model\.language.*value_locales/s);
  });

  it("lets a choice name how each of its values reads", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({
          order: {
            fill: "panel",
            values: ["meanwhile", "left_right"],
            default: "meanwhile",
            value_labels: { meanwhile: "Together", left_right: "Left first" },
          },
        }),
      ),
    ).not.toThrow();
  });

  it("is refused when it names how a value reads that it does not offer", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({
          order: {
            fill: "panel",
            values: ["meanwhile"],
            default: "meanwhile",
            value_labels: { right_left: "Right first" },
          },
        }),
      ),
    ).toThrow(/a-model.*order.*value_labels.*right_left/s);
  });

  it("names the steps of a range", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith({
          tilt: {
            fill: "panel",
            min: -30,
            max: 60,
            step: 30,
            default: 0,
            value_labels: { "-30": "Low angle", "0": "Eye level", "30": "Elevated", "60": "High angle" },
          },
        }),
      ),
    ).not.toThrow();
  });

  it("names the steps of a range whose step is a fraction", () => {
    expect(() =>
      assertParamDeclarations(
        "tts",
        modelWith({
          stability: {
            fill: "panel",
            min: 0,
            max: 1,
            step: 0.05,
            default: 0.5,
            value_labels: { "0": "Creative", "0.5": "Natural", "0.95": "Near", "1": "Robust" },
          },
        }),
      ),
    ).not.toThrow();
    expect(() =>
      assertParamDeclarations(
        "tts",
        modelWith({
          stability: { fill: "panel", min: 0, max: 1, step: 0.05, default: 0.5, value_labels: { "0.52": "Off" } },
        }),
      ),
    ).toThrow(/stability.*value_labels.*0\.52/s);
  });

  it("is refused when it names a number the range never steps on", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith({
          tilt: {
            fill: "panel",
            min: -30,
            max: 60,
            step: 30,
            default: 0,
            value_labels: { "15": "Slightly elevated" },
          },
        }),
      ),
    ).toThrow(/a-model.*tilt.*value_labels.*15/s);
  });

  it("lets the reference pool carry as many as the model says", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith(
          { images: { fill: "pool", accepts: "image", type: "list", max_items: 13 } },
          "i2i",
        ),
      ),
    ).not.toThrow();
  });
});

// The cases above hold up the check itself. These hold up its place in the
// loading path: take that call out of the loader and every case above stays
// green, because no declaration in the real yaml breaks one today.
describe("a panel parameter's default", () => {
  // User 2026-09-29: a control the panel draws always stands on a value, and
  // that value is the one the catalog declares, so a new node reads it there.
  it("passes when a choice defaults to one of its values and a range to a number inside it", () => {
    expect(() =>
      assertParamDeclarations(
        "image",
        modelWith({
          quality: { fill: "panel", values: ["low", "high"], default: "low" },
          chaos: { fill: "panel", min: 0, max: 100, default: 0 },
          transparency: { fill: "panel", values: [false, true], default: false },
        }, "t2i"),
      ),
    ).not.toThrow();
  });

  it("is refused when a choice declares no default, or one it does not offer", () => {
    expect(() =>
      assertParamDeclarations("image", modelWith({ aspect_ratio: { fill: "panel", values: ["1:1"], default: null } }, "t2i")),
    ).toThrow(/a-model\.aspect_ratio.*default/s);
    expect(() =>
      assertParamDeclarations("image", modelWith({ quality: { fill: "panel", values: ["low"] } }, "t2i")),
    ).toThrow(/a-model\.quality.*default/s);
    expect(() =>
      assertParamDeclarations("image", modelWith({ quality: { fill: "panel", values: ["low"], default: "max" } }, "t2i")),
    ).toThrow(/a-model\.quality.*default/s);
  });

  it("is refused when a range defaults outside itself", () => {
    expect(() =>
      assertParamDeclarations("image", modelWith({ chaos: { fill: "panel", min: 0, max: 100, default: 101 } }, "t2i")),
    ).toThrow(/a-model\.chaos.*default/s);
  });

  it("lets a choice name the value that is sent as nothing, when it offers it", () => {
    const ratio = { fill: "panel", values: ["auto", "1:1"], default: "auto" };
    expect(() =>
      assertParamDeclarations("image", modelWith({ aspect_ratio: { ...ratio, absent_value: "auto" } }, "t2i")),
    ).not.toThrow();
    expect(() =>
      assertParamDeclarations("image", modelWith({ aspect_ratio: { ...ratio, absent_value: "match" } }, "t2i")),
    ).toThrow(/a-model\.aspect_ratio.*absent_value/s);
  });

  it("lets a switch name false as the value that is sent as nothing", () => {
    const toggle = { fill: "panel", values: [true, false], default: false, absent_value: false };
    expect(() => assertParamDeclarations("video", modelWith({ camera_fixed: toggle }, "t2v"))).not.toThrow();
  });

  it("lets only a list of entries write them into the prompt, and only with a place for each one's text", () => {
    const shots = {
      fill: "storyboard",
      type: "items",
      default: null,
      modes: ["t2v"],
      fields: { prompt: { type: "text" }, duration: { values: [1, 2] } },
    };
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ shots: { ...shots, into_prompt: "Shot {n} [{start}-{end}s]: {prompt}" } }, "t2v"),
      ),
    ).not.toThrow();
    expect(() =>
      assertParamDeclarations("video", modelWith({ shots: { ...shots, into_prompt: "Shot {n}" } }, "t2v")),
    ).toThrow(/a-model\.shots.*into_prompt/s);
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ tone: { fill: "panel", values: ["a"], default: "a", into_prompt: "{prompt}" } }, "t2v"),
      ),
    ).toThrow(/a-model\.tone.*into_prompt/s);
  });

  it("lets a first entry be written apart only beside into_prompt, and only with a place for its text", () => {
    const shots = {
      fill: "storyboard",
      type: "items",
      default: null,
      modes: ["t2v"],
      into_prompt: "[Shot {n}] At {at}, {prompt}",
      fields: { prompt: { type: "text" }, duration: { values: [1, 2] } },
    };
    expect(() =>
      assertParamDeclarations("video", modelWith({ shots: { ...shots, first_into_prompt: "[Shot 1] {prompt}" } }, "t2v")),
    ).not.toThrow();
    expect(() =>
      assertParamDeclarations("video", modelWith({ shots: { ...shots, first_into_prompt: "[Shot 1]" } }, "t2v")),
    ).toThrow(/a-model\.shots.*first_into_prompt/s);
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ tone: { fill: "panel", values: ["a"], default: "a", first_into_prompt: "{prompt}" } }, "t2v"),
      ),
    ).toThrow(/a-model\.tone.*first_into_prompt/s);
  });
});

describe("the loader refuses what these checks refuse", () => {
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });

  /**
   * A filesystem serving one modality fixture and the mode declarations.
   * @param fixture - The modality yaml this filesystem serves.
   * @returns A `node:fs` double over those two files.
   */
  function fsWith(fixture: string): Record<string, unknown> {
    const modes = ["video:", "  modes:", "    t2v:", "      description: text-to-video"].join("\n");
    return {
      readdirSync: () => ["fixture.yaml"],
      existsSync: (path: string) => String(path).endsWith("modes.yaml"),
      readFileSync: (path: string) => (String(path).endsWith("modes.yaml") ? modes : fixture),
    };
  }

  it("throws on a model without usage notes (inner#2040)", async () => {
    vi.resetModules();
    vi.doMock("node:fs", () =>
      fsWith(["models:", '  - name: "unnoted"', '    mode: "t2v"', "    takes_prompt: true"].join("\n")),
    );
    const mod = await import("../model-catalog.js");
    expect(() => mod.getFullModelConfig("video")).toThrow(/unnoted declares no usage notes/);
  });

  it("throws on a slot that does not say which kind of node it takes", async () => {
    vi.resetModules();
    vi.doMock("node:fs", () =>
      fsWith(
        [
          "models:",
          '  - name: "no-kind"',
          '    mode: "t2v"',
          "    takes_prompt: true",
          "    params:",
          "      image:",
          '        fill: "canvas"',
        ].join("\n"),
      ),
    );
    const mod = await import("../model-catalog.js");
    expect(() => mod.getFullModelConfig("video")).toThrow(/no-kind.*image.*accepts/s);
  });

  /**
   * A t2v model yaml with the given params and forced values.
   * @param name - The model name.
   * @param params - Yaml lines of its params, already indented under `params:`.
   * @param forces - Yaml lines of its forced values, already indented under `forces:`.
   * @returns The whole yaml file.
   */
  function forcedModel(name: string, params: string[], forces: string[]): string {
    return [
      "models:",
      `  - name: "${name}"`,
      '    mode: "t2v"',
      "    takes_prompt: true",
      ...fixtureUsage(slotsOf(params)),
      "    params:",
      ...params,
      "    forces:",
      ...forces,
    ].join("\n");
  }

  /**
   * Yaml lines of one panel switch.
   * @param name - The param name.
   * @param on - Its default.
   * @returns The lines, indented under `params:`.
   */
  function switchParam(name: string, on: boolean): string[] {
    return [
      `      ${name}:`,
      '        fill: "panel"',
      "        values: [true, false]",
      `        default: ${on}`,
    ];
  }

  // inner#1691 (design 2.3): forced values are applied round after round until
  // nothing changes, so two that keep rewriting the same param never settle
  // and the run they describe has no single set of params.
  it("throws on two forced values that keep rewriting the same param", async () => {
    vi.resetModules();
    vi.doMock("node:fs", () =>
      fsWith(
        forcedModel(
          "flip-flop",
          [...switchParam("a", true), ...switchParam("b", false)],
          [
            "      - id: b_on_with_a",
            "        when: { flag_on: a }",
            "        set: { b: true }",
            "        lock: true",
            "      - id: b_off_when_on",
            "        when: { flag_on: b }",
            "        set: { b: false }",
            "        lock: true",
          ],
        ),
      ),
    );
    const mod = await import("../model-catalog.js");
    expect(() => mod.getFullModelConfig("video")).toThrow(/flip-flop.*(b_on_with_a|b_off_when_on)/s);
  });

  // inner#2512: a forced value may wait on an input being filled, whose values nobody lists.
  it("loads a forced value that waits on an input being filled, and refuses that condition anywhere else", async () => {
    const frame = ["      end_frame:", '        fill: "canvas"', '        accepts: "image"', "        default: null"];
    const force = ["      - id: b_on_with_frame", "        when: { filled: end_frame }", "        set: { b: true }", "        lock: true"];
    vi.resetModules();
    vi.doMock("node:fs", () => fsWith(forcedModel("framed", [...frame, ...switchParam("b", false)], force)));
    expect((await import("../model-catalog.js")).getFullModelConfig("video").models[0]?.forces).toEqual([
      { id: "b_on_with_frame", when: { filled: "end_frame" }, set: { b: true }, lock: true },
    ]);
    vi.resetModules();
    vi.doMock("node:fs", () => fsWith(forcedModel("gated", [...frame, ...switchParam("b", false), "        when: { filled: end_frame }"], force)));
    const mod = await import("../model-catalog.js");
    expect(() => mod.getFullModelConfig("video")).toThrow(/gated\.b/s);
  });

  it("loads the three forced values Tripo H3.1 declares, in their order", async () => {
    vi.resetModules();
    vi.doMock("node:fs", () =>
      fsWith(
        forcedModel(
          "tripo-forces",
          [
            ...switchParam("texture", true),
            ...switchParam("pbr", true),
            "      texture_quality:",
            '        fill: "panel"',
            '        values: ["standard", "fast", "detailed", "extreme"]',
            '        default: "standard"',
            "        when: { flag_on: texture }",
            "      texture_version:",
            '        fill: "panel"',
            '        values: ["v3.0", "v3.5"]',
            '        default: "v3.0"',
            "        when: { flag_on: texture }",
            ...switchParam("generate_parts", false),
          ],
          [
            "      - id: parts_geometry_only",
            "        when: { flag_on: generate_parts }",
            "        set: { texture: false, pbr: false }",
            "        lock: true",
            "      - id: pbr_needs_texture",
            "        when: { flag_on: pbr }",
            "        set: { texture: true }",
            "        lock: true",
            "      - id: fast_uses_v35",
            '        when: { flag_on: texture, equals: { texture_quality: "fast" } }',
            '        set: { texture_version: "v3.5" }',
            "        lock: true",
          ],
        ),
      ),
    );
    const mod = await import("../model-catalog.js");
    expect(mod.getFullModelConfig("video").models[0]?.forces).toEqual([
      { id: "parts_geometry_only", when: { flag_on: "generate_parts" }, set: { texture: false, pbr: false }, lock: true },
      { id: "pbr_needs_texture", when: { flag_on: "pbr" }, set: { texture: true }, lock: true },
      {
        id: "fast_uses_v35",
        when: { flag_on: "texture", equals: { texture_quality: "fast" } },
        set: { texture_version: "v3.5" },
        lock: true,
      },
    ]);
  });
});

describe("a parameter declaration with a key nobody reads", () => {
  it("is refused rather than dropped in silence", () => {
    expect(() =>
      assertParamDeclarations(
        "video",
        modelWith({ images: { fill: "pool", accepts: "image", max_item: 7 } }),
      ),
    ).toThrow(/max_item/);
  });
});

// inner#1691 (design 2.3): the declarations the 3D entries need.
describe("the declarations 3D generation adds", () => {
  it("lets a condition also require another param to hold a value", () => {
    expect(() =>
      assertParamDeclarations(
        "three_d",
        modelWith(
          {
            texture: { fill: "panel", values: [true, false], default: true },
            texture_version: { fill: "panel", values: ["v3.0", "v3.5"], default: "v3.0", when: { flag_on: "texture" } },
            delight: {
              fill: "panel",
              values: [true, false],
              default: true,
              when: { flag_on: "texture", equals: { texture_version: "v3.5" } },
            },
          },
          "t23d",
        ),
      ),
    ).not.toThrow();
  });

  it("lets an integer that may be left blank state bounds that depend on other params", () => {
    expect(() =>
      assertParamDeclarations(
        "three_d",
        modelWith(
          {
            smart_low_poly: { fill: "panel", values: [true, false], default: false },
            geometry_quality: { fill: "panel", values: ["standard", "detailed"], default: "standard" },
            face_limit: {
              fill: "panel",
              type: "integer",
              min: 1,
              max: 1_500_000,
              default: null,
              bounds: [
                { when: { flag_on: "smart_low_poly" }, min: 500, max: 20_000 },
                { when: { equals: { geometry_quality: "detailed" } }, max: 2_000_000 },
              ],
            },
            model_seed: { fill: "panel", type: "integer", min: 0, max: 2_147_483_647, default: null },
          },
          "t23d",
        ),
      ),
    ).not.toThrow();
  });

  it("lets a free text param cap its length", () => {
    expect(() =>
      assertParamDeclarations(
        "three_d",
        modelWith({ negative_prompt: { fill: "panel", type: "text", max_length: 255, default: null } }, "t23d"),
      ),
    ).not.toThrow();
  });

  it("still refuses a key a condition does not have", () => {
    expect(() =>
      assertParamDeclarations(
        "three_d",
        modelWith(
          {
            texture: { fill: "panel", values: [true, false], default: true },
            delight: { fill: "panel", values: [true, false], default: true, when: { flag_on: "texture", equal: { texture: true } } },
          },
          "t23d",
        ),
      ),
    ).toThrow(/a-model\.delight.*equal/s);
  });

  it("still refuses a key no declaration has beside the new ones", () => {
    expect(() =>
      assertParamDeclarations(
        "three_d",
        modelWith({ negative_prompt: { fill: "panel", type: "text", max_length: 255, maxLength: 255, default: null } }, "t23d"),
      ),
    ).toThrow(/a-model\.negative_prompt.*maxLength/s);
  });
});
