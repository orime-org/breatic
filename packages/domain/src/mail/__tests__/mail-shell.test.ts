// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where a mail's marketing-site links go (inner#2466): the site has pages in
 * English, Chinese, Japanese and Korean only, so a recipient reading any other
 * interface language gets the English pages.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as CoreModule from "@breatic/core";
import type { MailLayout } from "@breatic/core";

const over: { layout: Partial<MailLayout> } = vi.hoisted(() => ({ layout: {} }));

vi.mock("@breatic/core", async (importOriginal) => {
  const core = await importOriginal<typeof CoreModule>();
  return { ...core, getMailLayout: () => ({ ...core.getMailLayout(), ...over.layout }) };
});

import { loadLocales } from "@breatic/core";
import { renderMail } from "@domain/mail/mail-shell.js";

loadLocales();

const SITE = "https://site.test";
const PAGES = ["tutorials", "about", "terms", "privacy"];

/**
 * The marketing-site links of a mail to a recipient, once each, in order.
 * @param locale - The recipient's language.
 * @returns The links of the HTML part and of the text part.
 */
async function siteLinks(locale: string): Promise<{ html: string[]; text: string[] }> {
  const mail = await renderMail(locale, {
    to: "to@example.test",
    subject: { key: "server.mail.footer" },
    body: [],
  });
  return {
    html: [...mail.html.matchAll(/href="(https:\/\/site\.test[^"]*)"/g)].map((m) => m[1]!),
    text: [...mail.text.matchAll(/https:\/\/site\.test[^\s)]*/g)].map((m) => m[0]),
  };
}

/**
 * Both parts linking to every page under one path.
 * @param base - The path's address, without a trailing slash.
 * @returns What {@link siteLinks} answers.
 */
function pagesUnder(base: string): { html: string[]; text: string[] } {
  const links = PAGES.map((page) => `${base}/${page}/`);
  return { html: links, text: links };
}

beforeEach(() => {
  over.layout = { siteUrl: SITE };
});

describe("the marketing-site links of a mail", () => {
  it.each(["es", "pt-BR", "de", "fr", "ar", "ru", "uk", "tr", "th"])(
    "go to the English pages at the root for %s, which the site has no pages in",
    async (locale) => {
      expect(await siteLinks(locale)).toEqual(pagesUnder(SITE));
    },
  );

  it.each([
    ["en", SITE],
    ["zh-CN", `${SITE}/zh-CN`],
    ["zh-TW", `${SITE}/zh-TW`],
    ["ja", `${SITE}/ja`],
    ["ko", `${SITE}/ko`],
  ])("go to the recipient's own pages for %s", async (locale, base) => {
    expect(await siteLinks(locale)).toEqual(pagesUnder(base));
  });

  it("follow the configured language the site serves at its root", async () => {
    over.layout = { siteUrl: SITE, siteRootLocale: "ja" };
    expect(await siteLinks("ja")).toEqual(pagesUnder(SITE));
    expect(await siteLinks("en")).toEqual(pagesUnder(`${SITE}/en`));
    expect(await siteLinks("ko")).toEqual(pagesUnder(`${SITE}/ko`));
  });
});
