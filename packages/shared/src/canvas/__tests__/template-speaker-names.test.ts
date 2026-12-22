// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { GENERATION_TEMPLATES } from "@shared/canvas/generation-templates.js";
import { templateNodeDefaults, templateNodeParams } from "@shared/canvas/template-expansion.js";
import { resetLocales, setLocale, setLocaleMessages } from "@shared/i18n/index.js";
import type { ProposalNode } from "@shared/types/canvas-proposal.js";
import { INTERFACE_LOCALE_CODES } from "@shared/i18n/interface-locales.js";

const LOCALES = INTERFACE_LOCALE_CODES;

/**
 * One locale's catalog as the root locales folder holds it.
 * @param locale - The locale.
 * @returns The catalog.
 */
function catalog(locale: string): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(process.cwd(), `../../locales/${locale}.json`), "utf8")) as Record<string, unknown>;
}

afterEach(() => resetLocales());

/** A template's speakers are default names, written in the creator's language (inner#2384). */
describe("template speakers are named in the interface language", () => {
  const withSpeakers = GENERATION_TEMPLATES.flatMap((template) =>
    template.nodes.flatMap((node) => (node.role === "generate" && Array.isArray(node.params?.["speakers"]) ? [{ template, node }] : [])));

  it("has a template with speakers to check", () => {
    expect(withSpeakers.length).toBeGreaterThan(0);
  });

  it.each(LOCALES)("%s names each speaker from the catalog, and each line asks for that speaker", (locale) => {
    setLocaleMessages(locale, catalog(locale));
    setLocale(locale);
    for (const { template, node } of withSpeakers) {
      const speakers = templateNodeParams(template, node)["speakers"] as { speaker: string }[];
      const table = (catalog(locale)["canvas"] as Record<string, Record<string, Record<string, unknown>>>)["template"]?.[template.id] ?? {};
      const names = table["speaker"] as Record<string, string> | undefined;
      expect(speakers.map((s) => s.speaker), template.id).toEqual(speakers.map((_, i) => names?.[String(i + 1)]));
      const lines = Object.values((table["line"] ?? {}) as Record<string, string>);
      // Russian and Ukrainian decline a name that ends in а (Ава, Авы), so there a line holds the name without it.
      const asked = (name: string): string => (locale === "ru" || locale === "uk" ? name.replace(/а$/u, "") : name);
      for (const line of lines) expect(speakers.some((s) => line.includes(asked(s.speaker))), `${template.id}: ${line}`).toBe(true);
    }
  });

  it("gives the Agent's expansion the same names", () => {
    setLocaleMessages("zh-CN", catalog("zh-CN"));
    setLocale("zh-CN");
    const template = withSpeakers[0]?.template;
    if (template === undefined) throw new Error("no template with speakers");
    const sent: ProposalNode = { role: "generate", type: "audio" } as ProposalNode;
    const speakers = templateNodeDefaults(template, undefined, sent).params?.["speakers"] as { speaker: string }[];
    expect(speakers.map((s) => s.speaker)).not.toContain("Ava");
  });
});
