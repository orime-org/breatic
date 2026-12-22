// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent role templates (inner#2250 design 5.4, 7) live in
 * `locales/agent-roles/` and are merged into each locale the main catalogs
 * register, the way the template style words are, so the server copies the
 * template of the request's language with `t()`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INTERFACE_LOCALE_CODES, getAvailableLocales, resetLocales, setLocale, t } from "@breatic/shared";
import { afterEach, describe, expect, it } from "vitest";

import { loadLocales } from "../i18n/locale-loader.js";

const dirs: string[] = [];

afterEach(() => {
  resetLocales();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A locales directory with its agent-roles subdirectory.
 * @param main - Each locale's main catalog.
 * @param roles - Each locale's role template catalog.
 * @returns The directory.
 */
function localesDir(main: Record<string, unknown>, roles: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "locales-"));
  dirs.push(dir);
  mkdirSync(join(dir, "agent-roles"));
  for (const [locale, catalog] of Object.entries(main)) writeFileSync(join(dir, `${locale}.json`), JSON.stringify(catalog));
  for (const [locale, catalog] of Object.entries(roles)) writeFileSync(join(dir, "agent-roles", `${locale}.json`), JSON.stringify(catalog));
  return dir;
}

describe("loadLocales with Agent role templates", () => {
  it("merges each locale's role templates into its main catalog, beside the keys already under chat.agent", () => {
    loadLocales(
      localesDir(
        { en: { chat: { agent: { role: { director: "Director" } } } } },
        { en: { chat: { agent: { roleTemplate: { director: "In this conversation you work as the user's director." } } } } },
      ),
    );
    setLocale("en");

    expect(t("chat.agent.role.director")).toBe("Director");
    expect(t("chat.agent.roleTemplate.director")).toBe("In this conversation you work as the user's director.");
  });

  it("registers no locale from a role catalog alone", () => {
    loadLocales(localesDir({ en: { a: "A" } }, { en: { b: "B" }, ja: { b: "ビー" } }));

    expect(getAvailableLocales()).toEqual(["en"]);
  });

  it.each(INTERFACE_LOCALE_CODES)("gives every template of the shipped %s catalog back unchanged through t()", (locale) => {
    const root = new URL("../../../../", import.meta.url);
    const file = JSON.parse(readFileSync(new URL(`locales/agent-roles/${locale}.json`, root), "utf8")) as {
      chat: { agent: { roleTemplate: Record<string, string> } };
    };
    loadLocales();
    setLocale(locale);

    for (const key of ["general", "screenwriter", "director", "art_director", "storyboard_artist"]) {
      expect(t(`chat.agent.roleTemplate.${key}`), `${locale}.${key}`).toBe(file.chat.agent.roleTemplate[key]);
    }
  });
});
