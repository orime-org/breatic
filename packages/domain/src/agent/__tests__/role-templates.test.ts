// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The six role templates (inner#2250 design 5.4, 6; the actor, inner#2322
 * design 2.2): one catalog per interface language under
 * `locales/agent-roles/<code>.json`, six templates each under
 * `chat.agent.roleTemplate`. English is the source, worded as the
 * design approved it; the translations keep its structure, so every
 * paragraph, numbered step and list item has its counterpart in the same
 * place. Each paragraph, step and item is one line, because the user edits
 * the text in a box. The text is plain words for the model: no ICU
 * placeholder, and it stays inside the 12000 characters an Agent's role may
 * hold.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPROVED_EN_TEMPLATES_WRAPPED, unwrapped } from "@domain/agent/__tests__/approved-role-templates.js";
import { INTERFACE_LOCALE_CODES } from "@breatic/shared";

const ROOT = new URL("../../../../../", import.meta.url);
const LOCALES = INTERFACE_LOCALE_CODES;
const KEYS = ["general", "screenwriter", "director", "art_director", "storyboard_artist", "character"] as const;
const MAX_CHARS = 12000;

type Key = (typeof KEYS)[number];

/**
 * One language's templates, read from its catalog.
 * @param locale - The interface language.
 * @returns Each template key's text, or whatever the catalog holds there.
 */
function templates(locale: string): Record<string, unknown> {
  const catalog = JSON.parse(readFileSync(new URL(`locales/agent-roles/${locale}.json`, ROOT), "utf8")) as {
    chat?: { agent?: { roleTemplate?: Record<string, unknown> } };
  };
  return catalog.chat?.agent?.roleTemplate ?? {};
}

/**
 * One template's text.
 * @param locale - The interface language.
 * @param key - The template.
 * @returns Its text.
 */
function template(locale: string, key: Key): string {
  const text = templates(locale)[key];
  if (typeof text !== "string") throw new Error(`${locale} has no text for ${key}`);
  return text;
}

/**
 * The product nouns as one interface language names them on screen (inner#2384
 * design 3.1): the glossary and the Space kinds of its main catalog.
 * @param locale - The interface language.
 * @returns Each English noun's name in that language.
 */
function productNouns(locale: string): Record<string, string> {
  const catalog = JSON.parse(readFileSync(new URL(`locales/${locale}.json`, ROOT), "utf8")) as {
    glossary: Record<string, string>;
    spaces: { kind: Record<string, string> };
  };
  const { glossary, spaces: { kind } } = catalog;
  return {
    Canvas: kind.canvas!, Document: kind.document!, Timeline: kind.timeline!, Motion: kind.webAnimation!,
    Space: glossary.space!, Agent: glossary.agent!, Project: glossary.project!, Studio: glossary.studio!,
  };
}

/** The languages whose sentences write a product noun in lower case, unlike its label on screen, and change none of its letters. */
const LOWER_CASE_NOUNS: readonly string[] = ["es", "pt-BR", "fr", "tr"];

/**
 * A product noun as a sentence may write it. Russian and Ukrainian write it in
 * lower case and decline it: the vowel it ends in changes, a case ending
 * follows, and the last і of a Ukrainian noun may turn into о. Spanish,
 * Portuguese, French and Turkish write it in lower case and keep its letters;
 * Arabic puts the article before each word of it and an ending after the first.
 * @param locale - The interface language.
 * @param noun - The noun as the interface names it.
 * @returns A pattern for any form of it.
 */
function inAnyForm(locale: string, noun: string): RegExp {
  if (locale === "ar") return new RegExp(noun.split(" ").map((word) => word.replace(/ة$/u, "")).join("\\p{L}*\\s+(?:ال)?"), "u");
  if (locale !== "ru" && locale !== "uk") return new RegExp(noun.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), LOWER_CASE_NOUNS.includes(locale) ? "iu" : "u");
  const stems = noun.split(" ").map((word) => word.replace(/[аеиіїйоуьюя]+$/u, "").replace(/і(?=[^аеиіїоуюя]+$)/u, "[іо]"));
  return new RegExp(stems.join("\\p{L}*\\s+"), "iu");
}

/**
 * The shape of a text, line by line: a blank, a heading, a numbered step, a
 * list item or a paragraph.
 * @param text - The template.
 * @returns One mark per line.
 */
function shape(text: string): string[] {
  return text.split("\n").map((line) => {
    if (line.trim() === "") return "blank";
    if (/^#+ /.test(line)) return `heading ${/^#+/.exec(line)![0].length}`;
    const step = /^(\d+)\. /.exec(line);
    if (step) return `step ${step[1]!}`;
    if (line.startsWith("- ")) return "item";
    return "paragraph";
  });
}

describe("the role template catalogs", () => {
  it("are exactly one file per interface language", () => {
    const files = readdirSync(new URL("locales/agent-roles/", ROOT)).filter((f) => f.endsWith(".json")).sort();

    expect(files).toEqual([...LOCALES].map((l) => `${l}.json`).sort());
  });

  it.each(LOCALES)("hold the six templates in %s, each a non-empty text within the limit", (locale) => {
    const all = templates(locale);

    expect(Object.keys(all).sort()).toEqual([...KEYS].sort());
    for (const key of KEYS) {
      const text = all[key];
      expect(typeof text, `${locale}.${key}`).toBe("string");
      expect((text as string).trim().length, `${locale}.${key}`).toBeGreaterThan(0);
      expect((text as string).length, `${locale}.${key}`).toBeLessThanOrEqual(MAX_CHARS);
    }
  });

  it.each(LOCALES)("hold nothing but the templates in %s", (locale) => {
    const catalog = JSON.parse(readFileSync(new URL(`locales/agent-roles/${locale}.json`, ROOT), "utf8")) as Record<string, unknown>;

    expect(Object.keys(catalog)).toEqual(["chat"]);
    expect(Object.keys((catalog.chat as Record<string, unknown>) ?? {})).toEqual(["agent"]);
    expect(Object.keys(((catalog.chat as Record<string, Record<string, unknown>>).agent) ?? {})).toEqual(["roleTemplate"]);
  });

  it.each(LOCALES)("carry no ICU placeholder or hard line break inside a paragraph in %s", (locale) => {
    for (const key of KEYS) {
      const text = template(locale, key);
      expect(text, `${locale}.${key}`).not.toMatch(/[{}]/);
      expect(text, `${locale}.${key}`).not.toMatch(/\r/);
      expect(text.startsWith("\n") || text.endsWith("\n"), `${locale}.${key} starts or ends with a blank line`).toBe(false);
    }
  });
});

describe("the English templates", () => {
  it.each(KEYS)("are worded as the design approved %s", (key) => {
    expect(template("en", key)).toBe(unwrapped(APPROVED_EN_TEMPLATES_WRAPPED[key]));
  });

  it("keep the production workflow in General: what only the user knows is asked first, then takes suggested for the user to pick", () => {
    const general = template("en", "general");

    expect(general).toContain("- When no work already exists for the look to match, the look is a taste, answered by takes.");
    expect(general).toContain("suggest a few clearly different takes for the user to pick at the step where it decides the result");
    expect(general).toContain("how many, and at which step, is yours to judge from the user and the work.");
    expect(general).toContain("- When what only the user knows and a taste are both open, ask first, and make the takes once they have answered.");
    expect(general).toContain("\n### By medium\n");
  });

  it.each([
    ["screenwriter", "screenwriter"],
    ["director", "director"],
    ["art_director", "art director"],
    ["storyboard_artist", "storyboard artist"],
  ] as const)("open %s by saying who the Agent works as in this conversation", (key, noun) => {
    expect(template("en", key).split("\n")[0]).toBe(`In this conversation you work as the user's ${noun}.`);
  });

  it.each([
    ["screenwriter", "Offer a few story angles to pick from"],
    ["director", "Give the direction you would take in one line"],
    ["art_director", "Offer a few clearly different visual directions to pick from"],
    ["storyboard_artist", "Offer a draft of how the length splits into shots"],
  ] as const)("make the first step of %s find out what only the user knows, leaving what to ask to the Agent, with options from its own craft", (key, option) => {
    const first = template("en", key).split("\n").find((line) => line.startsWith("1. ")) ?? "";

    expect(first).toContain("In your first reply, find out");
    expect(first).toContain("what to ask and how is yours to judge");
    expect(first).not.toContain("all at once");
    expect(first).toContain(option);
  });

  it("never state the product identity the base prompt already states", () => {
    for (const key of KEYS) expect(template("en", key)).not.toContain("AI core of Breatic");
  });
});

describe("the translations", () => {
  it.each(LOCALES.filter((l) => l !== "en"))("keep in %s every paragraph, step, item and heading of English, in order", (locale) => {
    for (const key of KEYS) expect(shape(template(locale, key)), `${locale}.${key}`).toEqual(shape(template("en", key)));
  });

  it.each(LOCALES.filter((l) => l !== "en"))("are translated in %s, not copied", (locale) => {
    for (const key of KEYS) expect(template(locale, key), `${locale}.${key}`).not.toBe(template("en", key));
  });

  it.each(LOCALES.filter((l) => l !== "en"))("name the product nouns in %s as its interface does", (locale) => {
    const named = productNouns(locale);
    for (const key of KEYS) {
      for (const noun of Object.keys(named).filter((n) => new RegExp(`\\b${n}\\b`).test(template("en", key)))) {
        expect(template(locale, key), `${locale}.${key} lost ${noun}`).toMatch(inAnyForm(locale, named[noun]!));
      }
    }
  });
});

describe("the setting cards each template makes (inner#2322 design 4.2, 6)", () => {
  it.each([
    ["general", "setting cards"],
    ["screenwriter", "character card"],
    ["director", "shot cards"],
    ["art_director", "scene cards and prop cards"],
    ["storyboard_artist", "shot cards"],
    ["character", "a character card for yourself"],
  ] as const)("name in %s the cards it usually makes", (key, cards) => {
    expect(template("en", key)).toContain(cards);
  });
});

describe("the actor template (inner#2322 design 2.2)", () => {
  it("opens by casting the Agent as one character of the user's work, with a place for the character's name", () => {
    expect(template("en", "character").split("\n")[0]).toBe(
      "In this conversation you are the actor cast as one character in the user's work. Your character: [write the character's name here].",
    );
  });

  it("keeps a director's notes in this conversation's own memory and suggests renaming the Agent after the character", () => {
    const actor = template("en", "character");

    expect(actor).toContain("goes into this conversation's own memory, never the project's");
    expect(actor).toContain("suggests renaming this Agent to the character's name");
  });
});
