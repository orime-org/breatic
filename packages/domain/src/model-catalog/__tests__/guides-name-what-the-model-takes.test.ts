// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the catalog's own prose is allowed to claim (#261).
 *
 * Two answers quote a sentence of it whole -- a mode's description and a
 * model's guide -- while everything around them is built from the panel
 * tables and filtered against what this deployment can reach. A user picks
 * a mode and then a model off those two sentences, so a source they name that
 * the mode has not, or a capability they sell that nothing here can set, is a
 * choice made on a promise nothing keeps.
 *
 * Only falsifiable claims are checked. "Highest aesthetic quality" is not one,
 * and a rule that flagged it would flag four fifths of the catalog; each rule
 * below is decided by what the catalog declares.
 */

import { describe, it, expect, beforeEach, afterAll } from "vitest";
import type { GenerationNodeType, ModelEntry, ParamDescriptor } from "@breatic/shared";

import { estimateModelCredits, getModelCatalog } from "../model-catalog.js";
import { entriesForNode, getCanvasCapabilities, modelsForMode } from "../mode-catalog.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

/**
 * Whether this mode gives a user somewhere to set a parameter.
 *
 * A parameter saying it has no control runs at whatever the upstream defaults
 * to, and one narrowed to other modes of the same model is not drawn here.
 * @param spec - What the model declares about it.
 * @param mode - The mode being asked about.
 * @returns True when a user on this mode can reach it.
 */
function reachable(spec: ParamDescriptor | undefined, mode: string): boolean {
  if (spec === undefined || spec.fill === undefined || spec.fill === "none") return false;
  return spec.modes === undefined || spec.modes.includes(mode);
}

/**
 * The places this mode collects material, across every model offering it.
 * @param nodeType - The generation node.
 * @param mode - The mode being asked about.
 * @returns The parameter names a user fills by pointing at a node.
 */
function slotsOffered(nodeType: GenerationNodeType, mode: string): string[] {
  const names = new Set<string>();
  for (const entry of entriesForNode(nodeType)) {
    const modes = Array.isArray(entry.mode) ? entry.mode : [entry.mode];
    if (!modes.includes(mode)) continue;
    for (const [name, spec] of Object.entries(entry.params)) {
      if ((spec.fill === "canvas" || spec.fill === "pool") && reachable(spec, mode)) {
        names.add(name);
      }
    }
  }
  return [...names];
}

/** Phrases a guide uses for a slot, and the parameters that slot arrives in. */
const PROMISED_SLOT: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/reference images?/i, ["images"]],
  [/end frames?/i, ["end_image"]],
];

/**
 * Phrases a mode's description names a source by, and the parameters it
 * arrives in. Wider than a model's list: a mode describes the gesture rather
 * than the field, so "the image becomes the first frame" and "a portrait
 * image and audio" are both a claim about which slots the picker will offer.
 */
const MODE_PROMISED_SOURCE: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/reference images?/i, ["images"]],
  [/reference videos?|driving motion/i, ["video", "videos"]],
  [/reference audio|audio (sample|track)/i, ["audio", "audios", "song"]],
  [/first frame|portrait image|character image/i, ["image"]],
  [/ends on another|end frame/i, ["end_image"]],
];

/** How a mode says it needs no source at all, which its slot list decides. */
const MODE_CLAIMS_NOTHING_NEEDED = /no (media input|reference audio) (needed|required)/i;

/**
 * Words after which the rest of their clause is being denied.
 *
 * A description says what a mode is not as readily as what it is -- "rather
 * than being the first frame", "no reference audio needed" -- and the phrases
 * above match either way round. Read without this, both of those say the mode
 * takes a source they were written to say it does not.
 */
const DENIAL = /\b(no|not|never|without|rather than|instead of)\b|n['’]t\b/i;

/**
 * The clauses of a description that are asserting something.
 *
 * A sentence breaks at its punctuation and at "but", so a denial in one clause
 * does not silence its neighbour, and any clause carrying a denial is left out
 * whole. The colon is not a break: "does not support: reference images" would
 * hand the object to a clause its denial had been split away from, and the rule
 * would read a denied source as a claim.
 *
 * How far a denial reaches inside its own clause is not decidable from the word
 * order -- it governs what follows in "rather than being the first frame" and
 * what precedes in "reference images are not used here" -- which is why the
 * clause goes unread rather than partly read.
 *
 * What it knows is the list above plus the n't contraction. A sentence that
 * denies some other way ("lacks", "unsupported") reads as asserting, and the
 * rule will name a source the sentence was written to rule out. That failure
 * stops a merge and asks a person to reword; it never reaches an answer.
 * @param text - The description as the answer quotes it.
 * @returns The clauses that assert, in order.
 */
function affirmedClauses(text: string): string[] {
  return text
    .split(/[.,;—]|\bbut\b/i)
    .map((clause) => clause.trim())
    .filter((clause) => clause.length > 0 && !DENIAL.test(clause));
}

/** Phrases a guide sells a capability by, and the parameter that would do it. */
const PROMISED_CAPABILITY: ReadonlyArray<readonly [RegExp, string]> = [
  [/loop(ing)?\b/i, "loop"],
  [/camera lock/i, "camera_fixed"],
  [/negative prompts?/i, "negative_prompt"],
  [/web search/i, "enable_web_search"],
];

/** A span of seconds a guide states, which the model's own duration decides. */
const STATED_SECONDS = /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*(?:s\b|sec\b|seconds\b)/i;

/** Claims about being the slowest or the dearest, which the node decides. */
const CLAIMS_EXTREME: ReadonlyArray<readonly [RegExp, "cost" | "time"]> = [
  [/most expensive/i, "cost"],
  [/cheapest/i, "cost"],
  [/slowest/i, "time"],
  [/fastest/i, "time"],
];

/** A place on a leaderboard, which moves with every release while the sentence stays (inner#2486). */
const CLAIMS_A_RANK = /\btop-?\s?(ranked|rated)\b|\b(highest|best|second-best)[- ](rated|ranked|judged|measured)\b|\bmost-voted\b|#\d|\b(leader)?boards?\b/i;

beforeEach(() => {
  restoreProcessEnv();
});

afterAll(() => {
  restoreProcessEnv();
});

describe("a model's guide", () => {
  it("claims nothing this deployment cannot give", async () => {
    useFullCatalog();
    // A catalog with no models in it would walk over nothing and say nothing.
    // Counting the keys cannot see that: every modality key is present whatever
    // it holds, so the count is a constant.
    expect(getModelCatalog().total, "the catalog loaded some models").toBeGreaterThan(0);
    const broken = new Set<string>();
    let read = 0;
    // Per mode, not per node: a guide is read where the answer prints it, and
    // both the set a superlative is measured against and the sources a user
    // can point at belong to the one mode they asked about. A node's buckets
    // also hold entries no generation mode offers -- the upscalers and the
    // background remover sit in the image bucket -- and measuring "cheapest"
    // against those measures it against models the user never sees.
    for (const { nodeType, modes } of getCanvasCapabilities()) {
      const byName = new Map(entriesForNode(nodeType).map((e) => [e.name, e]));
      for (const { mode } of modes) {
        const answer = modelsForMode(nodeType, mode);
        if (!answer.available) continue;
        const shown = answer.models
          .map((m) => byName.get(m.name))
          .filter((e): e is ModelEntry => e !== undefined);
        if (shown.length === 0) continue;
        // What a run at its defaults costs, the number the panel shows first.
        const cost = new Map<string, number>();
        for (const e of shown) {
          cost.set(e.name, (await estimateModelCredits(e.name, { params: {} }))?.credits ?? 0);
        }
        const dearest = Math.max(...cost.values());
        const cheapest = Math.min(...cost.values());
        const slowest = Math.max(...shown.map((e) => e.generation_time));
        const quickest = Math.min(...shown.map((e) => e.generation_time));
        for (const entry of shown) {
          // The same fallback the projection takes: an entry with no guide has
          // its description quoted on the head line instead, and a rule that
          // read only the guide would pass over whatever that sentence claims.
          const guide = (entry.guide || entry.description || "").replace(/\s+/g, " ");
          if (guide.length === 0) continue;
          read += 1;
          // The same clause reading the mode descriptions get: this is prose in
          // the same register, written by the same hand, and it denies as
          // readily as it asserts.
          const clauses = affirmedClauses(guide);
          const says = (phrase: RegExp): boolean =>
            clauses.some((clause) => phrase.test(clause));
          const named = (what: string): void => {
            broken.add(`${nodeType}/${mode}/${entry.name}: ${what}`);
          };
          for (const [phrase, params] of PROMISED_SLOT) {
            if (!says(phrase)) continue;
            if (params.some((param) => entry.params[param] !== undefined)) continue;
            named(`promises ${params.join(" or ")}, which it does not declare`);
          }
          for (const [phrase, param] of PROMISED_CAPABILITY) {
            if (!says(phrase)) continue;
            // Two ways the sale goes unkept, and the first is the wider one:
            // an entry with no such parameter cannot be asked for it at all,
            // whatever the panel draws.
            if (entry.params[param] === undefined) {
              named(`sells ${param}, which it does not declare`);
              continue;
            }
            if (reachable(entry.params[param], mode)) continue;
            named(`sells ${param}, for which this mode draws no control`);
          }
          const span = clauses.map((clause) => clause.match(STATED_SECONDS)).find(Boolean);
          // A span stated by a model with no length parameter is how long
          // generating takes, which the head line states as its own ceiling.
          const duration = entry.params.duration ?? entry.params.duration_seconds;
          if (span != null && duration !== undefined) {
            const [low, high] = [Number(span[1]), Number(span[2])];
            const stops = (duration?.values ?? []).filter(
              (value): value is number => typeof value === "number",
            );
            const ends =
              stops.length > 0
                ? [Math.min(...stops), Math.max(...stops)]
                : [duration?.min, duration?.max];
            if (ends[0] !== low || ends[1] !== high) {
              named(`states ${span[0]} while its duration runs ${ends[0]} to ${ends[1]}`);
            }
          }
          for (const [phrase, field] of CLAIMS_EXTREME) {
            if (!says(phrase)) continue;
            const mine = field === "cost" ? (cost.get(entry.name) ?? 0) : entry.generation_time;
            const [most, least] =
              field === "cost" ? [dearest, cheapest] : [slowest, quickest];
            const superlative = /most expensive|slowest/i.test(phrase.source) ? most : least;
            if (mine !== superlative) {
              named(`calls itself ${phrase.source} at ${mine} while this mode runs ${least} to ${most}`);
            }
          }
        }
      }
    }
    expect(read, "the catalog writes some guides").toBeGreaterThan(0);
    expect([...broken], "say what this deployment gives, or stop claiming it").toEqual([]);
  });
});

describe("a model's description and guide", () => {
  it("claim no place on a leaderboard", () => {
    useFullCatalog();
    const { image, video, audio, tts, three_d } = getModelCatalog();
    const models = [image, video, audio, tts, three_d].flat();
    expect(models.length).toBeGreaterThan(0);
    const ranked = models.filter((m) => CLAIMS_A_RANK.test(`${m.description} ${m.guide ?? ""}`)).map((m) => m.name);
    expect(ranked, "say what the model does; its rank changes").toEqual([]);
  });
});

describe("a mode's description", () => {
  it("names only the sources its picker offers", () => {
    useFullCatalog();
    const capabilities = getCanvasCapabilities();
    expect(capabilities.length, "the catalog backs some modes").toBeGreaterThan(0);
    const broken: string[] = [];
    let read = 0;
    for (const { nodeType, modes } of capabilities) {
      for (const { mode, what } of modes) {
        const text = what.replace(/\s+/g, " ");
        if (text.length === 0) continue;
        read += 1;
        const slots = slotsOffered(nodeType, mode);
        const clauses = affirmedClauses(text);
        for (const [phrase, params] of MODE_PROMISED_SOURCE) {
          if (!clauses.some((clause) => phrase.test(clause))) continue;
          if (params.some((param) => slots.includes(param))) continue;
          broken.push(
            `${nodeType}/${mode}: names ${params.join(" or ")}, which this mode does not take`,
          );
        }
        if (MODE_CLAIMS_NOTHING_NEEDED.test(text) && slots.length > 0) {
          broken.push(`${nodeType}/${mode}: says nothing is needed while it takes ${slots.join(", ")}`);
        }
      }
    }
    expect(read, "the catalog describes some modes").toBeGreaterThan(0);
    expect(broken, "describe the sources this mode offers, or stop naming them").toEqual([]);
  });
});
