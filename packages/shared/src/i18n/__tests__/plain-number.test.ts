// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A plain argument (`{seconds}`) given a number is written the way the
 * message's language writes numbers (inner#2466): a German user reads 12.345
 * as twelve thousand, and nobody reads sixteen decimals.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  resetLocales,
  setEveryLocaleMessages,
  setLocale,
  setLocaleMessages,
  setLocaleResolver,
  t,
  tInEveryLocale,
  tRich,
} from "@shared/i18n/index.js";
import { INTERFACE_LOCALE_CODES } from "@shared/i18n/interface-locales.js";

type Params = Record<string, string | number | Date>;

/** Both ways a message is formatted, called alike. */
const FORMATTERS: readonly (readonly [string, (key: string, params: Params) => string])[] = [
  ["t", (key, params) => t(key, params)],
  ["tRich", (key, params) => tRich(key, params, { b: (chunks) => `[${chunks.join("|")}]` })],
];

/**
 * Register one message in one locale and make that locale the active one.
 * @param locale - The locale code.
 * @param message - The ICU message, under the key `m`.
 */
function speak(locale: string, message: string): void {
  setLocaleMessages(locale, { m: message });
  setLocale(locale);
}

afterEach(() => {
  resetLocales();
});

describe.each(FORMATTERS)("%s writes a number given to a plain argument in the message's language", (_name, format) => {
  it.each([
    ["de", 12.345, "12,345"],
    ["de", 1.7083333, "1,708"],
    ["de", 1.7083333333333333, "1,708"],
    ["de", -1234.5678, "-1234,568"],
    ["fr", 12.5, "12,5"],
    ["ru", 0.25, "0,25"],
    ["pt-BR", 29.97, "29,97"],
    ["en", 1.7083333, "1.708"],
    ["ja", 2.99999, "3"],
  ])("%s: %d reads %s", (locale, value, written) => {
    speak(locale, "= {x} =");
    expect(format("m", { x: value })).toBe(`= ${written} =`);
  });

  it.each([
    ["en", 12.345, "12.345"],
    ["en", 100000, "100000"],
    ["de", 100000, "100000"],
    ["fr", 1234567, "1234567"],
    ["en", 5, "5"],
    ["de", 5, "5"],
    ["en", 0, "0"],
    ["de", 0, "0"],
    ["de", -5, "-5"],
    ["en", -1.5, "-1.5"],
  ])("and leaves %s: %d as %s, with no grouping", (locale, value, written) => {
    speak(locale, "= {x} =");
    expect(format("m", { x: value })).toBe(`= ${written} =`);
  });

  it.each(["ar", "ar-EG", "fa"])("in the digits and signs %s uses", (locale) => {
    speak(locale, "= {x} =");
    const written = new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false });
    for (const value of [12.345, 100000, -1.5]) expect(format("m", { x: value })).toBe(`= ${written.format(value)} =`);
  });

  it.each(INTERFACE_LOCALE_CODES)("with no minus before a zero in %s, and with one before a number below it", (locale) => {
    speak(locale, "= {x} =");
    for (const zero of [-0, -0.0001]) expect(format("m", { x: zero })).toBe("= 0 =");
    expect(format("m", { x: -2.5 })).toBe(`= ${new Intl.NumberFormat(locale).format(-2.5)} =`);
  });

  it("inside a plural branch, which the number itself still chooses", () => {
    speak("fr", "{seconds, plural, one {{seconds} seconde} other {{seconds} secondes}}");
    expect(format("m", { seconds: 12.345 })).toBe("12,345 secondes");
    expect(format("m", { seconds: 1.5 })).toBe("1,5 seconde");
    expect(format("m", { seconds: 1 })).toBe("1 seconde");
  });

  it("inside a select branch, and a branch of that branch", () => {
    speak("de", "{kind, select, video {{n, plural, one {{s} s, {n} Video} other {{s} s, {n} Videos}}} other {{s} s}}");
    expect(format("m", { kind: "video", n: 2, s: 1.7083333 })).toBe("1,708 s, 2 Videos");
    expect(format("m", { kind: "audio", n: 2, s: 1.7083333 })).toBe("1,708 s");
  });

  it("leaves a string exactly as given, before and after a number was given to the same message", () => {
    speak("de", "{x} s");
    expect(format("m", { x: "12.345" })).toBe("12.345 s");
    expect(format("m", { x: 12.345 })).toBe("12,345 s");
    expect(format("m", { x: "12.345" })).toBe("12.345 s");
    expect(format("m", { x: "1.70833333" })).toBe("1.70833333 s");
    expect(format("m", { x: "" })).toBe(" s");
  });

  it("writes each argument by its own kind", () => {
    speak("de", "{name}: {length} s, {when}");
    expect(format("m", { name: "clip 1.5", length: 1.5, when: "2.5" })).toBe("clip 1.5: 1,5 s, 2.5");
  });

  it("in the locale asked for when the message falls back to English", () => {
    setLocaleMessages("en", { m: "{x} seconds" });
    speak("de", "unused");
    setLocaleMessages("de", {});
    expect(format("m", { x: 12.345 })).toBe("12,345 seconds");
  });

  it("in the locale of each request on the server", () => {
    setLocaleMessages("en", { m: "{x} seconds" });
    setLocaleMessages("de", { m: "{x} Sekunden" });
    let request = "de";
    setLocaleResolver(() => request);
    expect(format("m", { x: 1.5 })).toBe("1,5 Sekunden");
    request = "en";
    expect(format("m", { x: 1.5 })).toBe("1.5 seconds");
    request = "de";
    expect(format("m", { x: 2.5 })).toBe("2,5 Sekunden");
  });
});

describe.each(FORMATTERS)("%s formats everything else as before", (_name, format) => {
  it("{x, number}, with its grouping", () => {
    speak("de", "{x, number}");
    expect(format("m", { x: 1234.5678 })).toBe("1.234,568");
    setLocaleMessages("en", { m: "{x, number}" });
    setLocale("en");
    expect(format("m", { x: 100000 })).toBe("100,000");
  });

  it("{x, number} of an English message in the locale asked for", () => {
    setLocaleMessages("en", { m: "{x, number}" });
    setLocaleMessages("de", {});
    setLocale("de");
    expect(format("m", { x: 1234.5 })).toBe("1.234,5");
  });

  it("# and exact plural branches", () => {
    speak("de", "{n, plural, =0 {keine} one {# Clip} other {# Clips}}");
    expect(format("m", { n: 0 })).toBe("keine");
    expect(format("m", { n: 1 })).toBe("1 Clip");
    expect(format("m", { n: 12345 })).toBe("12.345 Clips");
  });

  it("a select chosen by a number", () => {
    speak("de", "{limit, select, 1 {ein Credit} other {mehrere}}");
    expect(format("m", { limit: 1 })).toBe("ein Credit");
    expect(format("m", { limit: 2 })).toBe("mehrere");
  });

  it("a Date given to a plain argument, and one to a date argument", () => {
    const at = new Date(Date.UTC(2027, 0, 5, 12));
    speak("en", "{x}");
    expect(format("m", { x: at })).toBe(String(at));
    setLocaleMessages("en", { m: "{x, date, ::yyyyMMMd}" });
    expect(format("m", { x: at })).toBe("Jan 5, 2027");
  });

  it("a message whose argument is missing, which throws", () => {
    speak("de", "{x} s, {y}");
    expect(() => format("m", { y: 1 })).toThrow(/"x" was not provided/);
  });
});

describe("the callers' own shapes", () => {
  it("tRich hands a tag's handler the number already written", () => {
    speak("de", "<b>{credits}</b> Credits, <b>{n, plural, one {{n} Tag} other {{n} Tage}}</b>");
    const seen: string[][] = [];
    tRich("m", { credits: 1.7083333, n: 2.5 }, { b: (chunks) => { seen.push(chunks); return ""; } });
    expect(seen.map((chunks) => chunks.join(""))).toEqual(["1,708", "2,5 Tage"]);
  });

  it("t given no arguments answers the message as it is written", () => {
    speak("de", "{x} s");
    expect(t("m")).toBe("{x} s");
    expect(t("m", {})).toBe("{x} s");
  });

  it("tInEveryLocale writes the number each language's way", () => {
    setLocaleMessages("en", { canvas: { promptMark: { reference: "Pick {label}" } } });
    setEveryLocaleMessages("de", { "canvas.promptMark.reference": "{label} nehmen" });
    expect(tInEveryLocale("canvas.promptMark.reference", { label: 1.5 })).toEqual(["Pick 1.5", "1,5 nehmen"]);
  });
});
