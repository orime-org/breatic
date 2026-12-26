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

const over: { layout: Partial<MailLayout> } = vi.hoisted(() => ({ layout: {} }));

vi.mock("@breatic/core", async (importOriginal) => {
  const core = await importOriginal<typeof CoreModule>();
  return { ...core, getMailLayout: () => ({ ...core.getMailLayout(), ...over.layout }) };
});

import { loadLocales } from "@breatic/core";
import { INTERFACE_LOCALES } from "@breatic/shared";
import { renderMail, type MailMessage, type MailSpec } from "@domain/mail/mail-shell.js";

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
  it.each(["xx", "it", "zh-cn", "pt-br"])(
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
    ["es", `${SITE}/es`],
    ["pt-BR", `${SITE}/pt-BR`],
    ["de", `${SITE}/de`],
    ["fr", `${SITE}/fr`],
    ["ar", `${SITE}/ar`],
    ["ru", `${SITE}/ru`],
    ["uk", `${SITE}/uk`],
    ["tr", `${SITE}/tr`],
    ["th", `${SITE}/th`],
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

it("names the Mac system font as Chrome knows it before any Chinese one, whose Latin letters break the Turkish s-cedilla", async () => {
  const { html } = await renderMail("tr", { to: "to@example.test", subject: { key: "server.mail.footer" }, body: [] });
  const stacks = [...html.matchAll(/font-family:(-apple-system[^;"]*)/g)].map((found) => found[1]!.split(","));
  expect(stacks.length).toBeGreaterThan(0);
  for (const stack of stacks) expect(stack.slice(0, 2)).toEqual(["-apple-system", "BlinkMacSystemFont"]);
});

describe("the direction a mail is laid out in", () => {
  // One layout is compiled for every language, so the languages take turns on it.
  it("is declared on the page as the recipient's language's own, mail by mail", async () => {
    const directions: (string | undefined)[] = [];
    for (const locale of ["en", "ar", "en"]) {
      const { html } = await renderMail(locale, { to: "to@example.test", subject: { key: "server.mail.footer" }, body: [] });
      const page = /<html[^>]*>/.exec(html)?.[0] ?? "";
      expect(page).toContain(`lang="${locale}"`);
      directions.push(/\bdir="([^"]*)"/.exec(page)?.[1]);
    }
    expect(directions).toEqual(["ltr", "rtl", "ltr"]);
  });

  it("keeps the company line in its own order in Arabic", async () => {
    const { html } = await renderMail("ar", { to: "to@example.test", subject: { key: "server.mail.footer" }, body: [] });
    expect(html).toMatch(/<span dir="ltr">© \d{4} Orime, Inc\.<\/span>/);
  });

  // MJML writes `direction:ltr` and `text-align:left` inline on the sections
  // and texts it compiles, and either one wins over the page's `dir`.
  it.each([
    ["en", { direction: "ltr", side: "left" }],
    ["ar", { direction: "rtl", side: "right" }],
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

/**
 * The words a user reads in a mail's HTML, its tags dropped and its entities decoded.
 * @param html - The mail.
 * @returns The words.
 */
function wordsOf(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<style[\s\S]*?<\/style>|<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

/**
 * A value as an Arabic sentence must hold it: in one piece, whichever way it reads.
 * @param value - The value.
 * @returns It, between U+2068 and U+2069.
 */
function apart(value: string): string {
  return `\u2068${value}\u2069`;
}

const ISOLATES = /[\u2068\u2069]/;
const LINK = "https://app.test/decision?token=t&next=%2Fa";

/**
 * A mail under one catalog message.
 * @param subject - Its subject and heading.
 * @param body - Its sentences.
 * @returns The mail to render.
 */
function specOf(subject: MailMessage, body: MailMessage[]): MailSpec {
  return { to: "to@example.test", subject, body, action: { label: { key: "server.mail.project_join.action" }, href: LINK } };
}

// inner#2466: punctuation at the end of a Latin name jumps to its other side in an Arabic line.
describe("names a user typed, in an Arabic mail", () => {
  const names = { requester: "Orime, Inc.", project: "Launch film #1!" };
  const joinRequest = specOf(
    { key: "server.mail.project_join.subject", params: names },
    [{ key: "server.mail.project_join.lead", params: names }, { key: "server.mail.reason", params: { message: "Please? (1)" } }],
  );

  it("each stay in one piece in the subject, the heading, the inbox preview, the body and the plain text", async () => {
    const mail = await renderMail("ar", joinRequest);
    const heading = `طلب من ${apart(names.requester)} للانضمام إلى ${apart(names.project)}`;
    const lead = `وصلك طلب من ${apart(names.requester)} للانضمام إلى ${apart(names.project)}.`;
    expect(mail.subject).toBe(`Breatic - ${heading}`);
    expect(mail.text.split("\n\n").slice(0, 2)).toEqual([heading, `${lead} نص الرسالة: ${apart("Please? (1)")}`]);
    const html = wordsOf(mail.html);
    expect(html).toContain(heading);
    // The preview line and the body.
    expect(html.split(lead)).toHaveLength(3);
    expect(html).toContain(apart("Please? (1)"));
  });

  it("keep their marks: the bold stays around the name and the words of a request stay in italics", async () => {
    const { html } = await renderMail("ar", joinRequest);
    const bold = [...html.matchAll(/<strong>([\s\S]*?)<\/strong>/g)].map((match) => wordsOf(match[1]!).replace(ISOLATES, "").replace(ISOLATES, ""));
    expect(bold).toEqual([names.requester, names.project]);
    expect(wordsOf(/<em>([\s\S]*?)<\/em>/.exec(html)![1]!)).toContain("Please? (1)");
  });

  it.each<[string, MailMessage, string]>([
    ["inviter", { key: "server.mail.studio_invite.subject", params: { inviter: "Bob+", studio: "Hold" } }, "Bob+"],
    ["studio", { key: "server.mail.studio_invite.subject", params: { inviter: "Bob", studio: "Orime, Inc." } }, "Orime, Inc."],
    ["initiator", { key: "server.mail.project_transfer.subject", params: { initiator: "Bob.", project: "Hold" } }, "Bob."],
    ["project", { key: "server.mail.project_transfer.subject", params: { initiator: "Bob", project: "نشرة 2026!" } }, "نشرة 2026!"],
    ["tier", { key: "server.mail.membership_ended.subject", params: { tier: "Pro+" } }, "Pro+"],
    ["title", { key: "server.mail.subscription_settled.subject", params: { title: "Pro (2)" } }, "Pro (2)"],
  ])("cover the %s of a sentence, as its subject and as its body", async (_param, message, value) => {
    const mail = await renderMail("ar", specOf(message, [message]));
    expect(mail.subject).toContain(apart(value));
    expect(mail.text.split("\n\n")[0]).toContain(apart(value));
    expect(mail.text.split("\n\n")[1]).toContain(apart(value));
    // The heading, the preview and the body.
    expect(wordsOf(mail.html).split(apart(value)).length - 1).toBe(3);
  });

  it("are escaped once, and cannot bring in markup", async () => {
    const hostile = "A<b>&\"x!";
    const mail = await renderMail("ar", specOf(
      { key: "server.mail.project_join.subject", params: { requester: hostile, project: hostile } },
      [{ key: "server.mail.project_join.lead", params: { requester: hostile, project: hostile } }],
    ));
    expect(mail.html).not.toContain("A<b>");
    expect(mail.html).not.toContain("&amp;amp;");
    expect(wordsOf(mail.html)).toContain(apart(hostile));
    expect(mail.text).toContain(apart(hostile));
  });

  it("leave a role to pick its own word", async () => {
    const params = { requester: "Bob", project: "Hold", role: "editor" };
    const mail = await renderMail("ar", specOf({ key: "server.mail.role_upgrade.subject", params }, [{ key: "server.mail.role_upgrade.lead", params }]));
    expect(wordsOf(/<code[^>]*>([\s\S]*?)<\/code>/.exec(mail.html)![1]!).replace(ISOLATES, "").replace(ISOLATES, "")).toBe("محرر");
    expect(mail.text).toContain("محرر");
    expect(mail.text).not.toContain("editor");
  });

  it("leave a count to pick its own plural", async () => {
    const mail = await renderMail("ar", specOf(
      { key: "server.mail.membership_expiring.subject", params: { tier: "Pro", days: 2 } },
      [{ key: "server.mail.expiry.request", params: { days: 5 } }],
    ));
    expect(mail.subject).toContain("يومين");
    expect(mail.text).toContain("5 أيام");
  });

  it("never reach an address or a link, which must work when copied", async () => {
    over.layout = { siteUrl: SITE, contactEmail: "help@site.test" };
    const mail = await renderMail("ar", joinRequest);
    expect(mail.to).toBe("to@example.test");
    const hrefs = [...mail.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);
    expect(hrefs).toContain("mailto:help@site.test");
    expect(hrefs).toContain(LINK.replace("&", "&amp;"));
    for (const href of hrefs) expect(href).not.toMatch(ISOLATES);
    for (const words of [wordsOf(mail.html), mail.text]) {
      expect(words).toContain("help@site.test");
      expect(words).not.toMatch(/\u2068help@site\.test|help@site\.test\u2069/);
    }
    expect(mail.text.split("\n")).toContain(LINK);
    // Every mark that opens is closed.
    for (const part of [mail.subject, mail.html, mail.text]) expect(part.split("\u2068").length).toBe(part.split("\u2069").length);
  });
});

describe("names a user typed, in a mail that reads left to right", () => {
  it.each(INTERFACE_LOCALES.filter(({ dir }) => dir === "ltr").map(({ code }) => [code]))("stay in one piece when they read right to left, and as they are when not, in %s", async (locale) => {
    const params = { requester: "نورة", project: "Launch film #1!" };
    const mail = await renderMail(locale, specOf(
      { key: "server.mail.project_join.subject", params },
      [{ key: "server.mail.project_join.lead", params }, { key: "server.mail.reason", params: { message: "Please" } }],
    ));
    for (const part of [mail.subject, wordsOf(mail.html), mail.text]) {
      expect(part).toContain(apart(params.requester));
      expect(part.replaceAll(apart(params.requester), "")).not.toMatch(ISOLATES);
    }
    expect(mail.html).toContain("<strong>Launch film #1!</strong>");
    expect(mail.html).toContain("<em>Please</em>");
  });
});
