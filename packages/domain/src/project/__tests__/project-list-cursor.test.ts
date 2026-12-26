// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Which ICU collation a user's project names sort by, for each interface language (inner#2466). */

import { describe, expect, it } from "vitest";

import { nameCollationFor } from "@domain/project/project-list-cursor.js";

describe("nameCollationFor", () => {
  it.each([
    ["en", "und-x-icu"],
    ["zh-CN", "zh-Hans-x-icu"],
    ["zh-TW", "zh-Hant-x-icu"],
    ["ja", "ja-x-icu"],
    ["ko", "ko-x-icu"],
    ["es", "es-x-icu"],
    ["pt-BR", "pt-BR-x-icu"],
    ["de", "de-x-icu"],
    ["fr", "fr-x-icu"],
    ["ar", "ar-x-icu"],
    ["ru", "ru-x-icu"],
    ["uk", "uk-x-icu"],
    ["tr", "tr-x-icu"],
    ["th", "th-x-icu"],
  ])("sorts names under %s by %s", (locale, collation) => {
    expect(nameCollationFor(locale)).toBe(collation);
  });

  it.each(["xx", "toString", ""])("sorts names under the unknown language %j by the root collation", (locale) => {
    expect(nameCollationFor(locale)).toBe("und-x-icu");
  });
});
