// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The language a request is answered in (inner#2466, design 3.3).
 *
 * The middleware runs in front of a route that answers with the locale it
 * finds pinned, so each case sees what a real handler would write in.
 */

import { getActiveLocale, INTERFACE_LOCALE_CODES } from "@breatic/shared";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { localeMiddleware, SUPPORTED } from "@server/middleware/i18n.js";

const app = new Hono();
app.use("*", localeMiddleware);
app.get("/x", (c) => c.text(getActiveLocale()));

/**
 * Ask the route with this header and read the locale it ran in.
 * @param acceptLanguage - The `Accept-Language` value, or undefined to send none.
 * @returns The locale pinned for the request.
 */
async function localeFor(acceptLanguage: string | undefined): Promise<string> {
  const res = await app.request("/x", acceptLanguage === undefined ? {} : { headers: { "Accept-Language": acceptLanguage } });
  return res.text();
}

describe("SUPPORTED", () => {
  it("is the interface languages", () => {
    expect(SUPPORTED).toEqual(INTERFACE_LOCALE_CODES);
  });
});

describe("localeMiddleware", () => {
  it.each(SUPPORTED.map((code) => [code]))("answers %s in that language", async (code) => {
    expect(await localeFor(code)).toBe(code);
  });

  it.each([
    ["zh-HK", "zh-TW"],
    ["zh-MO", "zh-TW"],
    ["zh-Hant", "zh-TW"],
    ["zh-Hans-HK", "zh-CN"],
    ["zh", "zh-CN"],
    ["ko-KR", "ko"],
    ["en-GB", "en"],
  ])("matches %s to %s", async (header, locale) => {
    expect(await localeFor(header)).toBe(locale);
  });

  it.each([
    ["ZH-tw", "zh-TW"],
    ["KO", "ko"],
    ["JA-jp", "ja"],
  ])("reads %s whatever its case, as %s", async (header, locale) => {
    expect(await localeFor(header)).toBe(locale);
  });

  it.each([
    ["ko-KR,ko;q=0.9,en;q=0.8", "ko"],
    // The first tag that matches at all wins over a later exact one.
    ["zh-HK, zh-CN;q=0.9, en;q=0.8", "zh-TW"],
    ["nl, sv;q=0.9, ja-JP;q=0.8, en;q=0.7", "ja"],
    // Konkani is not Korean.
    ["kok-IN, ja;q=0.9", "ja"],
  ])("walks %s in order and takes %s", async (header, locale) => {
    expect(await localeFor(header)).toBe(locale);
  });

  it.each([[undefined], [""], ["*"], ["nl, sv;q=0.9"], [";q=0.8,,-"]])("answers in English when %j matches nothing", async (header) => {
    expect(await localeFor(header)).toBe("en");
  });
});
