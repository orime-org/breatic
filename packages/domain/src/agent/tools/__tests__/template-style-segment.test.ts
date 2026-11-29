// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The style paragraph of a proposed prompt (inner#2196 design 4.3): the agent
 * writes `{ style: <id>, text }` as the last paragraph of a styled template
 * node's prompt; the check refuses it anywhere else, twice, not last, holding
 * a line break, naming a style the node's set does not hold, or on a node of
 * no styled template; domain hands out the full identity
 * `{ style: { template, set, style, part }, text: "\n" + words }`. A style the
 * agent wrote the old way, as plain words in a paragraph of their own
 * (`{ text: "\n" + words }`), is handed out the same way when the words are
 * one style's part word for word, in any language.
 */

import fc from "fast-check";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { loadLocales } from "@breatic/core";
import {
  GENERATION_TEMPLATES,
  setLocale,
  t,
  templateStyleKey,
  templateStylesOf,
  type GenerationTemplate,
} from "@breatic/shared";

import { restoreProcessEnv, useFullCatalog } from "@domain/model-catalog/__tests__/catalog-env.js";

import { describeTemplate } from "../get-generation-template.js";
import { answerFor } from "../propose-canvas-action.js";
import { inputSchema } from "../proposal-input.js";

import { agentShape } from "./template-fixtures.js";

beforeEach(() => {
  loadLocales();
  setLocale("en");
  useFullCatalog();
});

afterAll(() => {
  loadLocales();
  setLocale("en");
  restoreProcessEnv();
});

/** The five interface languages every style has words in. */
const LOCALES = ["en", "ja", "ko", "zh-CN", "zh-TW"] as const;

/** Every registered template that picks from a style set. */
const STYLED = GENERATION_TEMPLATES.filter((template) => templateStylesOf(template) !== undefined);

/**
 * A registered template by id.
 * @param id - The id.
 * @returns The template.
 */
function template(id: string): GenerationTemplate {
  const found = GENERATION_TEMPLATES.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no template ${id}`);
  return found;
}

/**
 * One part of one film style in the active language.
 * @param style - The style.
 * @param part - The part.
 * @returns The words.
 */
function film(style: string, part: string): string {
  return t(templateStyleKey("film-styles", style, part));
}

const SOUND_MODEL = "lyria-3-pro-music";
const OWN = "A 30-second music bed with no lyrics, mood: bright and playful.";

/**
 * What the model sends for one style-sound-bed node, read through the tool's schema.
 * @param prompt - Its prompt.
 * @param rest - Anything else on the node.
 * @returns The parsed input.
 */
function soundBed(prompt: unknown[], rest: Record<string, unknown> = {}): ReturnType<typeof inputSchema.parse> {
  return inputSchema.parse({
    nodes: [{ role: "generate", type: "audio", name: "Bed", template: { id: "style-sound-bed" }, prompt, ...rest }],
    edges: [],
    rationale: "A styled music bed.",
  });
}

/**
 * The reason a proposal was refused, or a marker that it was placed.
 * @param sent - What the model sent.
 * @returns The reason.
 */
function refusalOf(sent: ReturnType<typeof inputSchema.parse>): string {
  const answer = answerFor(sent);
  return answer.placed ? "placed" : answer.reason;
}

describe("the tool's schema takes a style segment", () => {
  it("accepts { style, text } in a prompt and keeps both", () => {
    const sent = { nodes: [{ role: "generate", type: "audio", name: "Bed", template: { id: "style-sound-bed" }, prompt: [{ text: OWN }, { style: "impasto-oil", text: "Strings." }] }], edges: [], rationale: "r" };
    const parsed = inputSchema.safeParse(sent);
    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data.nodes[0]?.prompt : undefined).toEqual([{ text: OWN }, { style: "impasto-oil", text: "Strings." }]);
  });

  it("refuses a style segment with a key it does not know", () => {
    // Unchanged behaviour that must stay: every segment item is strict.
    const sent = { nodes: [{ role: "generate", type: "audio", name: "Bed", prompt: [{ style: "impasto-oil", text: "Strings.", part: "sound" }] }], edges: [], rationale: "r" };
    expect(inputSchema.safeParse(sent).success).toBe(false);
  });
});

describe("a style segment the agent writes", () => {
  it("is handed out with its full identity, its words after one line break, the node's own words as they were", () => {
    const words = film("impasto-oil", "sound");
    const answer = answerFor(soundBed([{ text: OWN }, { style: "impasto-oil", text: words }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt).toEqual([
      { text: OWN },
      { style: { template: "style-sound-bed", set: "film-styles", style: "impasto-oil", part: "sound" }, text: `\n${words}` },
    ]);
  });

  it("keeps the words the agent wrote in the user's language under the style it names", () => {
    const answer = answerFor(soundBed([{ text: OWN }, { style: "rubber-hose", text: "一段轻快的三十年代舞曲。" }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt?.at(-1)).toEqual({
      style: { template: "style-sound-bed", set: "film-styles", style: "rubber-hose", part: "sound" },
      text: "\n一段轻快的三十年代舞曲。",
    });
  });

  it("is handed out on film-style-shot's still as that template's still part, and on its video as the shot part", () => {
    const shape = agentShape(template("film-style-shot"));
    const still = shape.at.get("node:still") ?? -1;
    const video = shape.at.get("node:result") ?? -1;
    const nodes = shape.sent.nodes.map((node, index) => {
      if (index === still) return { ...node, prompt: [...(node.prompt ?? []), { style: "impasto-oil", text: "Thick paint." }] };
      if (index === video) return { ...node, prompt: [...(node.prompt ?? []), { style: "impasto-oil", text: "A slow push." }] };
      return node;
    });
    const answer = answerFor(inputSchema.parse({ ...shape.sent, nodes }));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[still]?.prompt?.at(-1)).toEqual({ style: { template: "film-style-shot", set: "film-styles", style: "impasto-oil", part: "still" }, text: "\nThick paint." });
    expect(answer.nodes[video]?.prompt?.at(-1)).toEqual({ style: { template: "film-style-shot", set: "film-styles", style: "impasto-oil", part: "shot" }, text: "\nA slow push." });
  });
});

describe("a style segment the check refuses", () => {
  it("guards the cases below: each is placed with its style segment taken out", () => {
    // Unchanged behaviour that must stay, so each refusal below comes from the style segment alone.
    const speakers = [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }];
    const placed = [
      { role: "generate", type: "video", name: "Clip", template: { id: "impact-frame-hit" }, mode: "t2v", model: "kling-v3.0-4k-text-to-video", params: { duration: 5 }, shots: [{ prompt: [{ text: "A wide shot of a harbour." }], duration: 5 }] },
      { role: "generate", type: "audio", name: "Bed", template: { id: "style-sound-bed" }, mode: "tts", model: "gemini-3.8-flash-text-to-speech", params: { speakers }, lines: [{ speaker: 1, prompt: [{ text: "Hi." }] }, { speaker: 2, prompt: [{ text: "Hello." }] }] },
      { role: "generate", type: "audio", name: "Bed", template: { id: "style-sound-bed" }, prompt: [{ text: OWN }] },
      { role: "generate", type: "audio", name: "Loose", mode: "t2m", model: SOUND_MODEL, prompt: [{ text: OWN }] },
      { role: "generate", type: "audio", name: "Bed", template: { id: "ambience-sfx-bed" }, prompt: [{ text: OWN }] },
    ].map((node) => refusalOf(inputSchema.parse({ nodes: [node], edges: [], rationale: "r" })));
    expect(placed).toEqual(["placed", "placed", "placed", "placed", "placed"]);
  });

  it("in the shots of a multi-shot node, naming the node, the shots and the rule", () => {
    const sent = inputSchema.parse({
      nodes: [
        {
          role: "generate",
          type: "video",
          name: "Clip",
          template: { id: "impact-frame-hit" },
          mode: "t2v",
          model: "kling-v3.0-4k-text-to-video",
          params: { duration: 5 },
          shots: [{ prompt: [{ text: "A wide shot of a harbour." }, { style: "white-flash", text: "A white flash." }], duration: 5 }],
        },
      ],
      edges: [],
      rationale: "r",
    });
    const reason = refusalOf(sent);
    expect(reason).toContain('"Clip"');
    expect(reason).toContain("shot");
    expect(reason).toContain("style");
    expect(reason).toContain("prompt");
  });

  it("in the lines of a dialogue, naming the node, the lines and the rule", () => {
    const sent = soundBed([], {
      prompt: undefined,
      mode: "tts",
      model: "gemini-3.8-flash-text-to-speech",
      params: { speakers: [{ speaker: "Ava", voice: "Kore" }, { speaker: "Leo", voice: "Puck" }] },
      lines: [
        { speaker: 1, prompt: [{ text: "Hi." }] },
        { speaker: 2, prompt: [{ text: "Hello." }, { style: "impasto-oil", text: "Strings." }] },
      ],
    });
    const reason = refusalOf(sent);
    expect(reason).toContain('"Bed"');
    expect(reason).toContain("line");
    expect(reason).toContain("style");
    expect(reason).toContain("prompt");
  });

  it("written twice, naming the node and that it goes once", () => {
    const reason = refusalOf(soundBed([{ text: OWN }, { style: "impasto-oil", text: "Strings." }, { style: "rubber-hose", text: "A dance band." }]));
    expect(reason).toContain('"Bed"');
    expect(reason).toContain("style");
    expect(reason).toMatch(/once|one style/);
  });

  it("followed by more words, naming the node and that it goes last", () => {
    const reason = refusalOf(soundBed([{ text: OWN }, { style: "impasto-oil", text: "Strings." }, { text: " More." }]));
    expect(reason).toContain('"Bed"');
    expect(reason).toContain("style");
    expect(reason).toContain("last");
  });

  it("holding a line break, naming the node and that it is one paragraph", () => {
    const reason = refusalOf(soundBed([{ text: OWN }, { style: "impasto-oil", text: "Strings.\nHorns." }]));
    expect(reason).toContain('"Bed"');
    expect(reason).toContain("style");
    expect(reason).toMatch(/line break|paragraph/);
  });

  it("naming a style the node's set does not hold, naming the style and the set", () => {
    const reason = refusalOf(soundBed([{ text: OWN }, { style: "white-flash", text: "A flash." }]));
    expect(reason).toContain('"Bed"');
    expect(reason).toContain("white-flash");
    expect(reason).toContain("film-styles");
  });

  it("on a template's input node, naming the node, the template and the input, not that it names no template", () => {
    const sent = inputSchema.parse({
      nodes: [
        { role: "generate", type: "image", name: "Subject", mode: "t2i", model: "nano-banana", template: { id: "film-style-still", input: "subject" }, prompt: [{ text: "A girl." }, { style: "impasto-oil", text: "Oil." }] },
      ],
      edges: [],
      rationale: "r",
    });
    const reason = refusalOf(sent);
    expect(reason).toContain('"Subject"');
    expect(reason).toContain('"film-style-still"');
    expect(reason).toContain('"subject"');
    expect(reason).not.toContain("names no template");
  });

  it("on a node naming no template, naming the node and that only a styled template's node takes one", () => {
    const sent = inputSchema.parse({
      nodes: [{ role: "generate", type: "audio", name: "Loose", mode: "t2m", model: SOUND_MODEL, prompt: [{ text: OWN }, { style: "impasto-oil", text: "Strings." }] }],
      edges: [],
      rationale: "r",
    });
    const reason = refusalOf(sent);
    expect(reason).toContain('"Loose"');
    expect(reason).toContain("style");
    expect(reason).toContain("template");
  });

  it("on a node of a template that picks no style, naming the template", () => {
    const sent = inputSchema.parse({
      nodes: [{ role: "generate", type: "audio", name: "Bed", template: { id: "ambience-sfx-bed" }, prompt: [{ text: OWN }, { style: "impasto-oil", text: "Strings." }] }],
      edges: [],
      rationale: "r",
    });
    const reason = refusalOf(sent);
    expect(reason).toContain('"Bed"');
    expect(reason).toContain("ambience-sfx-bed");
    expect(reason).toContain("style");
  });
});

describe("a style the agent wrote as plain words, the old way", () => {
  it("is handed out with its full identity when its words are one style's part word for word", () => {
    const words = film("impasto-oil", "sound");
    const answer = answerFor(soundBed([{ text: OWN }, { text: `\n${words}` }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt).toEqual([
      { text: OWN },
      { style: { template: "style-sound-bed", set: "film-styles", style: "impasto-oil", part: "sound" }, text: `\n${words}` },
    ]);
  });

  it("is handed to the web smoke as the tool answers it, which lands it on the canvas", async () => {
    // The smoke's fake run replays this file, so what it lands is domain's own answer (design 8, round 9 item 2).
    const answer = answerFor(soundBed([{ text: OWN }, { text: `\n${film("impasto-oil", "sound")}` }]));
    if (!answer.placed) throw new Error(answer.reason);
    await expect(`${JSON.stringify(answer, null, 2)}\n`).toMatchFileSnapshot("../../../../../web/tests/fixtures/template-style-proposal-answer.json");
  });

  it("is handed out the same in another language than the active one", () => {
    setLocale("ja");
    const words = film("art-deco-poster", "sound");
    setLocale("en");
    const answer = answerFor(soundBed([{ text: OWN }, { text: `\n${words}` }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt?.at(-1)).toEqual({ style: { template: "style-sound-bed", set: "film-styles", style: "art-deco-poster", part: "sound" }, text: `\n${words}` });
  });

  it("stays plain words when they were edited", () => {
    const edited = `${film("impasto-oil", "sound")} Faster.`;
    const answer = answerFor(soundBed([{ text: OWN }, { text: `\n${edited}` }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt).toEqual([{ text: OWN }, { text: `\n${edited}` }]);
  });

  it("stays plain words when they are not the last paragraph", () => {
    const words = film("impasto-oil", "sound");
    const answer = answerFor(soundBed([{ text: OWN }, { text: `\n${words}` }, { text: "\nKeep it short." }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt).toEqual([{ text: OWN }, { text: `\n${words}` }, { text: "\nKeep it short." }]);
  });

  it("stays plain words on a node naming no template", () => {
    const words = film("impasto-oil", "sound");
    const sent = inputSchema.parse({
      nodes: [{ role: "generate", type: "audio", name: "Loose", mode: "t2m", model: SOUND_MODEL, prompt: [{ text: OWN }, { text: `\n${words}` }] }],
      edges: [],
      rationale: "r",
    });
    const answer = answerFor(sent);
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt).toEqual([{ text: OWN }, { text: `\n${words}` }]);
  });

  it("stays plain words when they are another part of the style than the node takes", () => {
    const shot = film("impasto-oil", "shot");
    const answer = answerFor(soundBed([{ text: OWN }, { text: `\n${shot}` }]));
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[0]?.prompt?.at(-1)).toEqual({ text: `\n${shot}` });
  });

  it("is read on film-style-still's anchor as film-style-still, though film-style-shot's still takes the same words", () => {
    const shape = agentShape(template("film-style-still"), { style: "impasto-oil" });
    const at = shape.at.get("node:result") ?? -1;
    const answer = answerFor(shape.sent);
    if (!answer.placed) throw new Error(answer.reason);
    expect(answer.nodes[at]?.prompt?.at(-1)).toEqual({
      style: { template: "film-style-still", set: "film-styles", style: "impasto-oil", part: "still" },
      text: `\n${film("impasto-oil", "still")}`,
    });
  });

  it("is, for any styled template, node, style and language, the identity the template menu gives that node", () => {
    const cases = STYLED.flatMap((one) => {
      const set = templateStylesOf(one);
      return (set?.styles ?? []).map((style) => ({ template: one, set: set?.id ?? "", style: style.id }));
    });
    fc.assert(
      fc.property(fc.constantFrom(...cases), fc.constantFrom(...LOCALES), (picked, locale) => {
        setLocale(locale);
        const shape = agentShape(picked.template, { style: picked.style });
        const expected = picked.template.nodes.flatMap((node) =>
          node.role === "generate" && node.styleWords !== undefined
            ? [{ at: shape.at.get(`node:${node.key}`) ?? -1, text: `\n${t(templateStyleKey(picked.set, picked.style, node.styleWords))}`, part: node.styleWords }]
            : [],
        );
        setLocale("en");
        const answer = answerFor(shape.sent);
        expect(answer.placed, `${picked.template.id} ${picked.style} ${locale}`).toBe(true);
        if (!answer.placed) return;
        for (const one of expected) {
          expect(answer.nodes[one.at]?.prompt?.at(-1), `${picked.template.id} ${picked.style} ${locale} ${one.part}`).toEqual({
            style: { template: picked.template.id, set: picked.set, style: picked.style, part: one.part },
            text: one.text,
          });
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe("get_generation_template with a style", () => {
  it("writes the style's paragraph as a style segment, its words with no line break", () => {
    const words = film("impasto-oil", "still");
    const text = describeTemplate(template("film-style-still"), "impasto-oil");
    expect(text).toContain(JSON.stringify({ style: "impasto-oil", text: words }));
    expect(text).not.toContain(JSON.stringify({ text: `\n${words}` }));
  });
});
