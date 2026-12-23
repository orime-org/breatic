// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one list of interface languages and the matcher every reader of a
 * browser's language preference shares (inner#2466, design 3.2 and 3.3).
 *
 * Imported through the main entry, where the server, the worker and web find
 * them.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  directionOf,
  englishNameOf,
  INTERFACE_LOCALE_CODES,
  INTERFACE_LOCALES,
  matchInterfaceLocale,
  TEXT_TOOL_LANGUAGES,
} from "@shared/index.js";

describe("INTERFACE_LOCALES", () => {
  it("lists every interface language in menu order, with its direction and English name", () => {
    expect(INTERFACE_LOCALES).toEqual([
      { code: "en", dir: "ltr", englishName: "English" },
      { code: "zh-CN", dir: "ltr", englishName: "Simplified Chinese" },
      { code: "zh-TW", dir: "ltr", englishName: "Traditional Chinese" },
      { code: "ja", dir: "ltr", englishName: "Japanese" },
      { code: "ko", dir: "ltr", englishName: "Korean" },
      { code: "es", dir: "ltr", englishName: "Spanish" },
      { code: "pt-BR", dir: "ltr", englishName: "Brazilian Portuguese" },
      { code: "de", dir: "ltr", englishName: "German" },
      { code: "fr", dir: "ltr", englishName: "French" },
      { code: "ar", dir: "rtl", englishName: "Arabic" },
      { code: "ru", dir: "ltr", englishName: "Russian" },
      { code: "uk", dir: "ltr", englishName: "Ukrainian" },
      { code: "tr", dir: "ltr", englishName: "Turkish" },
      { code: "th", dir: "ltr", englishName: "Thai" },
    ]);
  });

  it("gives its codes in the same order as INTERFACE_LOCALE_CODES", () => {
    expect(INTERFACE_LOCALE_CODES).toEqual(INTERFACE_LOCALES.map((locale) => locale.code));
  });

  it("is what the text tool translates into", () => {
    expect(TEXT_TOOL_LANGUAGES).toEqual(INTERFACE_LOCALES.map((locale) => locale.code));
  });
});

// Design 5.1: every page, email and region reads its text direction here.
describe("directionOf", () => {
  it("gives every interface language the direction the list has for it", () => {
    expect(INTERFACE_LOCALE_CODES.map((code) => [code, directionOf(code)])).toEqual(
      INTERFACE_LOCALES.map(({ code, dir }) => [code, dir]),
    );
  });

  it.each([
    // Languages written right to left that the interface does not ship: its
    // text is then English, so their own direction does not count.
    ["he"],
    ["fa-IR"],
    ["ur"],
    // Languages and strings that are not in the list.
    ["nl"],
    ["xx"],
    ["constructor"],
    ["*"],
    [""],
  ])("gives left to right for %j, which is not listed", (locale) => {
    expect(directionOf(locale)).toBe("ltr");
  });
});

// The name a model reads a language by: translation and media understanding ask for the same one.
describe("englishNameOf", () => {
  it("gives every interface language the English name the list has for it", () => {
    expect(INTERFACE_LOCALE_CODES.map((code) => [code, englishNameOf(code)])).toEqual(
      INTERFACE_LOCALES.map(({ code, englishName }) => [code, englishName]),
    );
    expect(englishNameOf("pt-BR")).toBe("Brazilian Portuguese");
  });

  it.each([["nl"], ["pt"], ["EN"], [""], ["constructor"], ["__proto__"], [undefined], [null], [7], [{ code: "en" }], [["en"]]])(
    "gives nothing for %j, which is no code of the list",
    (code) => {
      expect(englishNameOf(code)).toBeUndefined();
    },
  );
});

describe("matchInterfaceLocale", () => {
  it("matches every listed code to itself, whatever its case", () => {
    for (const { code } of INTERFACE_LOCALES) {
      expect([code, code.toLowerCase(), code.toUpperCase()].map((tag) => matchInterfaceLocale(tag))).toEqual([code, code, code]);
    }
  });

  it.each([
    ["ko-KR", "ko"],
    ["KO-kr", "ko"],
    ["ja-JP", "ja"],
    ["ja-JP-u-ca-japanese", "ja"],
    ["en-GB", "en"],
    ["en-US", "en"],
    ["en-Latn-US", "en"],
    ["ru-RU", "ru"],
    ["ru-Cyrl", "ru"],
    ["uk-UA", "uk"],
    ["th-TH", "th"],
    ["es-MX", "es"],
    ["es-419", "es"],
    ["pt", "pt-BR"],
    ["pt-PT", "pt-BR"],
    ["de-AT", "de"],
    ["fr-CA", "fr"],
    ["ar-EG", "ar"],
    ["tr-TR", "tr"],
  ])("matches %s by its language to %s", (tag, code) => {
    expect(matchInterfaceLocale(tag)).toBe(code);
  });

  it.each([
    ["zh-Hant"],
    ["zh-HK"],
    ["zh-MO"],
    ["zh-Hant-TW"],
    ["zh-Hant-HK"],
    ["zh-hk"],
    ["ZH-HANT"],
    // The script decides before the region.
    ["zh-Hant-CN"],
  ])("gives Traditional Chinese for %s", (tag) => {
    expect(matchInterfaceLocale(tag)).toBe("zh-TW");
  });

  it.each([
    ["zh"],
    ["ZH"],
    ["zh-Hans"],
    ["zh-SG"],
    ["zh-Hans-CN"],
    // The script decides before the region.
    ["zh-Hans-HK"],
    ["zh-hans-tw"],
    // `hant` here names a way of writing numbers, not the script.
    ["zh-CN-u-nu-hant"],
  ])("gives Simplified Chinese for %s", (tag) => {
    expect(matchInterfaceLocale(tag)).toBe("zh-CN");
  });

  it.each([
    // Languages not in the list.
    ["nl"],
    ["sv-SE"],
    // Languages whose code only starts like a listed one: Konkani, Middle
    // English, Zhuang, New Caledonian Javanese, Delaware.
    ["kok"],
    ["kok-IN"],
    ["enm"],
    ["zha"],
    ["jas"],
    ["del"],
    // Not language tags.
    [""],
    ["*"],
    ["-"],
    ["-CN"],
    ["en-"],
    ["en--US"],
    ["ko_KR"],
  ])("matches nothing for %j", (tag) => {
    expect(matchInterfaceLocale(tag)).toBeNull();
  });

  // The examples name a few neighbours; this holds for every string: it never
  // throws, and what it gives is in the tag's own language. That language is
  // read canonically: `eng` is another way of writing `en`.
  it("only ever gives a listed code of the language the tag itself names", () => {
    const subtag = fc.oneof(
      fc.constantFrom(...INTERFACE_LOCALE_CODES.map((code) => code.split("-")[0]!), "Hans", "Hant", "TW", "HK", "CN", "u", "x"),
      fc.stringMatching(/^[A-Za-z0-9]{1,8}$/),
    );
    const tagLike = fc.array(subtag, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("-"));
    fc.assert(
      fc.property(fc.oneof(tagLike, fc.string()), (tag) => {
        const code = matchInterfaceLocale(tag);
        if (code === null) return;
        expect(INTERFACE_LOCALE_CODES).toContain(code);
        expect(code.split("-")[0]).toBe(new Intl.Locale(tag.split("-")[0] ?? "").language);
      }),
    );
  });
});
