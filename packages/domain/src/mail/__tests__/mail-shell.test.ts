// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a mail takes from its recipient's language (inner#2466): the direction
 * it is laid out in, and where its marketing-site links go. The site has pages
 * in English, Chinese, Japanese and Korean only, so a recipient reading any
 * other interface language gets the English pages.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as CoreModule from "@breatic/core";
import type { MailLayout } from "@breatic/core";
import type * as SharedModule from "@breatic/shared";

const over: { layout: Partial<MailLayout> } = vi.hoisted(() => ({ layout: {} }));

vi.mock("@breatic/core", async (importOriginal) => {
  const core = await importOriginal<typeof CoreModule>();
  return { ...core, getMailLayout: () => ({ ...core.getMailLayout(), ...over.layout }) };
});

// The list has no right-to-left language yet; Japanese stands in for one.
vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  directionOf: (locale: string) => (locale === "ja" ? "rtl" : "ltr"),
}));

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

/** Elements that never have a closing tag. */
const VOID_TAGS = new Set(["area", "base", "br", "col", "hr", "img", "input", "link", "meta", "source", "wbr"]);

/**
 * How a mail client lays out a piece of a mail: the direction it inherits,
 * from `dir` or an inline `direction`, and the side its lines start at.
 * @param html - The mail.
 * @param words - The piece's words, which occur once.
 * @returns The direction and the side.
 */
function layoutAt(html: string, words: string): { direction: string; side: string } {
  const before = html.slice(html.indexOf("<html"), html.indexOf(words)).replace(/<!--[\s\S]*?-->/g, "").replace(/<style[\s\S]*?<\/style>/g, "");
  const open = [{ direction: "ltr", align: "start" }];
  for (const [tag, closing, name] of before.matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*>/g)) {
    if (closing === "/") open.pop();
    if (closing === "/" || VOID_TAGS.has(name!)) continue;
    const style = /\bstyle="([^"]*)"/.exec(tag)?.[1] ?? "";
    const outer = open.at(-1)!;
    open.push({
      direction: /(?:^|;)\s*direction:\s*(\w+)/.exec(style)?.[1] ?? /\bdir="(\w+)"/.exec(tag)?.[1] ?? outer.direction,
      align: /(?:^|;)\s*text-align:\s*(\w+)/.exec(style)?.[1] ?? /\balign="(\w+)"/.exec(tag)?.[1] ?? outer.align,
    });
  }
  const { direction, align } = open.at(-1)!;
  return { direction, side: align !== "start" ? align : direction === "rtl" ? "right" : "left" };
}

describe("the direction a mail is laid out in", () => {
  // One layout is compiled for every language, so the languages take turns on it.
  it("is declared on the page as the recipient's language's own, mail by mail", async () => {
    const directions: (string | undefined)[] = [];
    for (const locale of ["en", "ja", "en"]) {
      const { html } = await renderMail(locale, { to: "to@example.test", subject: { key: "server.mail.footer" }, body: [] });
      const page = /<html[^>]*>/.exec(html)?.[0] ?? "";
      expect(page).toContain(`lang="${locale}"`);
      directions.push(/\bdir="([^"]*)"/.exec(page)?.[1]);
    }
    expect(directions).toEqual(["ltr", "rtl", "ltr"]);
  });

  // MJML writes `direction:ltr` and `text-align:left` inline on the sections
  // and texts it compiles, and either one wins over the page's `dir`.
  it.each([
    ["en", { direction: "ltr", side: "left" }],
    ["ja", { direction: "rtl", side: "right" }],
  ])("reaches the words in the card for %s", async (locale, layout) => {
    const { html } = await renderMail(locale, {
      to: "to@example.test",
      subject: { key: "server.mail.footer" },
      body: [],
      details: { html: "<p>Two seats</p>", text: "Two seats" },
    });
    expect(layoutAt(html, "Two seats")).toEqual(layout);
  });
});
