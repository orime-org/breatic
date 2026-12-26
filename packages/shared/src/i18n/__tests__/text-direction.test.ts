// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The two pieces every side needs to put text of one direction into a line of
 * the other (inner#2466): keeping a value in one piece, and telling which way
 * a user's own words read. Imported through the main entry, where the server,
 * collab and web find them.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { firstStrongDirection, INTERFACE_LOCALES, isolate } from "@shared/index.js";

describe("isolate", () => {
  it("sets a value apart in a right-to-left language", () => {
    expect(isolate("1.5 GiB", "ar")).toBe("\u20681.5 GiB\u2069");
    expect(isolate("Launch film #1!", "ar")).toBe("\u2068Launch film #1!\u2069");
  });

  it.each([
    ...INTERFACE_LOCALES.filter(({ dir }) => dir === "ltr").map(({ code }): [string] => [code]),
    // Not shipped, so its lines are English.
    ["he"],
    ["xx"],
  ])("leaves a value as it is in %s", (locale) => {
    expect(isolate("1.5 GiB", locale)).toBe("1.5 GiB");
  });

  // A right-to-left value turns the numbers and marks beside it over in a left-to-right line too (inner#2466).
  it.each(["en", "de", "zh-CN"])("sets a right-to-left value apart in %s, and every value on its line with it", (locale) => {
    expect.soft(isolate("\u0645\u062D\u0645\u062F", locale)).toBe("\u2068\u0645\u062D\u0645\u062F\u2069");
    expect.soft(isolate("\u05E9\u05DC\u05D5\u05DD", locale)).toBe("\u2068\u05E9\u05DC\u05D5\u05DD\u2069");
    // The first letter of the value is not enough to go by.
    expect.soft(isolate("Anna \u0645\u062D\u0645\u062F", locale)).toBe("\u2068Anna \u0645\u062D\u0645\u062F\u2069");
    expect.soft(isolate("3 replies", locale, "\u0645\u062D\u0645\u062F 3 replies")).toBe("\u20683 replies\u2069");
    expect.soft(isolate("3 replies", locale, "Anna 3 replies")).toBe("3 replies");
  });
});

describe("firstStrongDirection", () => {
  it.each([
    ["hello", "ltr"],
    ["\u0645\u0631\u062D\u0628\u0627", "rtl"], // Arabic
    ["\u05E9\u05DC\u05D5\u05DD", "rtl"], // Hebrew
    ["\u0633\u0644\u0627\u0645", "rtl"], // Persian
    ["\u041F\u0440\u0438\u0432\u0435\u0442", "ltr"], // Russian
    ["\u4F60\u597D", "ltr"], // Chinese
    ["\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35", "ltr"], // Thai
    ["\uD55C\uAD6D\uC5B4", "ltr"], // Korean
  ])("reads %j as %s", (text, direction) => {
    expect(firstStrongDirection(text)).toBe(direction);
  });

  it.each([
    ["Breatic \u0645\u0631\u062D\u0628\u0627", "ltr"],
    ["\u0645\u0631\u062D\u0628\u0627 Breatic", "rtl"],
  ])("goes by the first letter of %j, however many follow the other way", (text, direction) => {
    expect(firstStrongDirection(text)).toBe(direction);
  });

  // What a browser's `dir="auto"` answers for each: they are strong characters, though no letters (inner#2466).
  it.each([
    ["a tatweel written as a dash", "\u0640 ", "rtl"],
    ["an Arabic question mark", "\u061F ", "rtl"],
    ["a right-to-left mark", "\u200F", "rtl"],
    ["an Arabic letter mark", "\u061C", "rtl"],
    ["a left-to-right mark", "\u200E", "ltr"],
    ["a Roman numeral", "\u2163 ", "ltr"],
    ["a flag", "\u{1F1F8}\u{1F1E6} ", "ltr"],
  ])("goes by %s before the first letter, and by it alone", (_what, before, direction) => {
    expect(firstStrongDirection(`${before}hello`)).toBe(direction);
    expect(firstStrongDirection(`${before}\u0645\u0631\u062D\u0628\u0627`)).toBe(direction);
    expect(firstStrongDirection(`12 ${before}`)).toBe(direction);
  });

  it.each([
    ["digits", "2026 "],
    ["Arabic digits", "\u0661\u0662\u0663 "],
    ["punctuation", "\u00AB(#- "],
    ["an Arabic comma", "\u060C "],
    ["European and Arabic digits with their marks", "+12.5% \u0661\u066B\u0662 "],
    ["spaces and line breaks", " \t\n\u00A0"],
    ["an emoji", "\u{1F3AC}\u{1F44D}\u{1F3FD} "],
  ])("skips %s before the first letter", (_what, before) => {
    expect(firstStrongDirection(`${before}\u0645\u0631\u062D\u0628\u0627`)).toBe("rtl");
    expect(firstStrongDirection(`${before}hello`)).toBe("ltr");
  });

  it.each([[""], ["   "], ["12.34"], ["\u0661\u0662"], ["... !? \u060C"], ["\u{1F3AC}\u{1F44D}"], ["\u2028"]])("has no direction for %j, which holds no letter", (text) => {
    expect(firstStrongDirection(text)).toBeNull();
  });

  it("reads a letter outside the basic plane, whose halves are no letters", () => {
    expect(firstStrongDirection("\u{1E900} hello")).toBe("rtl"); // Adlam, which writes Fulani
    expect(firstStrongDirection("\u{20000} \u0645")).toBe("ltr"); // A rare Chinese character
  });

  it("never changes with what follows the first letter", () => {
    fc.assert(
      fc.property(fc.constantFrom("a", "\u0645"), fc.stringMatching(/^[0-9 .,!?-]{0,6}$/), fc.string(), (letter, before, after) => {
        expect(firstStrongDirection(before + letter + after)).toBe(letter === "a" ? "ltr" : "rtl");
      }),
    );
  });
});
