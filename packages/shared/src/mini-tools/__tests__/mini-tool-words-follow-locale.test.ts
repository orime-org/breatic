// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it } from "vitest";

import { DYNAMICS_PRESETS, dynamicsPresetKey } from "@shared/audio-dynamics.js";
import { EQ_PRESETS, eqPresetKey } from "@shared/audio-eq.js";
import { MINI_TOOLS } from "@shared/mini-tools/tools.js";
import { NODE_NAME_PREFIXES, miniToolOptionKey, miniToolVariantKey, nodeNamePrefixKey } from "@shared/mini-tools/words.js";
import { INTERFACE_LOCALE_CODES } from "@shared/i18n/interface-locales.js";

const LOCALES = INTERFACE_LOCALE_CODES;
/** Every catalog, read once: a test asks for hundreds of leaves. */
const CATALOGS = new Map<string, unknown>(LOCALES.map((lang) => [lang, JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${lang}.json`), "utf8"))]));

/**
 * One catalog's leaf at a dotted key.
 * @param lang - The locale code.
 * @param key - The dotted key.
 * @returns The leaf, or undefined.
 */
function leaf(lang: string, key: string): string | undefined {
  let at = CATALOGS.get(lang);
  for (const part of key.split(".")) at = at !== null && typeof at === "object" ? (at as Record<string, unknown>)[part] : undefined;
  return typeof at === "string" ? at : undefined;
}

/** A mini-tool's own words and the names it gives new nodes read in the interface language (inner#2384). */
describe("mini-tool words in every interface language", () => {
  const optionKeys = MINI_TOOLS.flatMap((tool) => [
    ...tool.params.flatMap((param) =>
      "kind" in param && param.kind === "enum" ? param.options.filter((o) => o.label !== undefined).map((o) => miniToolOptionKey(tool.id, param.key, o.value)) : []),
    ...("variant" in tool && tool.variant !== undefined ? tool.variant.options : []).map((o) => miniToolVariantKey(tool.id, o.value)),
  ]);

  it.each(LOCALES)("%s names every labelled option and variant", (lang) => {
    expect(optionKeys.length).toBeGreaterThan(0);
    expect(optionKeys.filter((key) => !(leaf(lang, key) ?? "").trim())).toEqual([]);
  });

  it.each(LOCALES)("%s names every equalizer and compressor preset", (lang) => {
    const keys = [
      ...[...Object.keys(EQ_PRESETS), "custom"].map((preset) => eqPresetKey(preset)),
      ...[...Object.keys(DYNAMICS_PRESETS), "custom"].map((preset) => dynamicsPresetKey(preset)),
    ];
    expect(keys.filter((key) => !(leaf(lang, key) ?? "").trim())).toEqual([]);
    if (lang === "en") return;
    // A language written in Latin letters is told from English by the word, any other by its letters.
    const latin = new Intl.Locale(lang).maximize().script === "Latn";
    expect(keys.filter((key) => (latin ? leaf(lang, key) === leaf("en", key) : /[A-Za-z]/.test(leaf(lang, key) ?? "")))).toEqual([]);
  });

  // inner#2496: a limit of one way of a tool is said of that way, since another way may take the file.
  it.each(LOCALES)("%s says a source limit of the way picked apart from one of the tool", (lang) => {
    const values = { amount: 60, unit: "seconds", kind: "video", size: "50 MB", width: 2560, height: 1440, formats: "MP4" };
    for (const root of ["canvas.miniTool.panel", "server.mini_tool"]) {
      for (const name of ["sourceTooLong", "sourceTooLarge", "sourceFrameTooLarge", "sourceFormat"]) {
        const message = new IntlMessageFormat(leaf(lang, `${root}.${name}`) ?? "", lang);
        expect(message.format({ ...values, by: "way" }), `${root}.${name}`).not.toBe(message.format({ ...values, by: "tool" }));
      }
    }
  });

  it("names every prefix a tool, a copy or a reading gives a new node", () => {
    const fromTools = MINI_TOOLS.flatMap((tool) => [
      ...("outputs" in tool && tool.outputs !== undefined ? tool.outputs : []),
    ...("output" in tool && tool.output !== undefined ? [tool.output] : []),
      ...("variant" in tool && tool.variant !== undefined ? tool.variant.options.flatMap((o) => o.outputs) : []),
    ].map((o) => o.namePrefix));
    for (const prefix of [...fromTools, "COPY", "UNDERSTAND", "TRANSCRIBE", "FRAME", "SPLIT", "SPLIT-RESULTS"]) expect(NODE_NAME_PREFIXES).toContain(prefix);
    for (const lang of LOCALES) {
      expect(NODE_NAME_PREFIXES.filter((prefix) => !(leaf(lang, nodeNamePrefixKey(prefix)) ?? "").trim()), lang).toEqual([]);
    }
    // Splitting a node's results is worded as its button is, apart from cutting a video in two (inner#2467).
    expect([leaf("zh-CN", nodeNamePrefixKey("SPLIT-RESULTS")), leaf("zh-CN", nodeNamePrefixKey("SPLIT"))]).toEqual(["拆分", "分割"]);
    expect([leaf("zh-TW", nodeNamePrefixKey("SPLIT-RESULTS")), leaf("zh-TW", nodeNamePrefixKey("SPLIT"))]).toEqual(["拆分", "分割"]);
    // HDR reads the same in every language, as the tool itself is named.
    expect(NODE_NAME_PREFIXES.filter((prefix) => /[A-Za-z]/.test((leaf("zh-CN", nodeNamePrefixKey(prefix)) ?? "A").replace(/HDR/g, "")))).toEqual([]);
  });
});
