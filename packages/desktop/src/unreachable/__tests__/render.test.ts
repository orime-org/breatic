// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, it, expect, vi } from "vitest";
import type * as SharedModule from "@breatic/shared";
import { unreachableScript } from "@desktop/unreachable/render.js";

// The list has no right-to-left language yet: here it has Arabic, matched and looked up as the list's own are.
vi.mock("@breatic/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof SharedModule>();
  return {
    ...actual,
    matchInterfaceLocale: (tag: string) => (new Intl.Locale(tag).language === "ar" ? "ar" : actual.matchInterfaceLocale(tag)),
    directionOf: (locale: string) => (locale === "ar" ? "rtl" : actual.directionOf(locale)),
  };
});

const TOKENS = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "web", "src", "theme", "tokens.css"), "utf8");
const DARK_START = TOKENS.indexOf("html[data-theme='dark'] {");

/**
 * A token's value in the web app's light or dark theme, following its `var()` chain.
 * @param name - The custom property.
 * @param dark - Which theme.
 * @returns The hex value.
 */
function token(name: string, dark: boolean): string {
  const pattern = new RegExp(`${name}:\\s*([^;]+);`);
  // A token the dark theme does not redefine keeps its light declaration, whose var() then resolves in the dark theme.
  const value = ((dark ? pattern.exec(TOKENS.slice(DARK_START)) : null) ?? pattern.exec(TOKENS.slice(0, DARK_START)))?.[1]?.trim() ?? "";
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  return ref ? token(ref[1]!, dark) : value;
}

/**
 * The page's own colour variables, as its CSS declares them for one scheme.
 * @param dark - Which scheme.
 * @returns Variable name to value.
 */
function pageColours(dark: boolean): Record<string, string> {
  const script = unreachableScript({ lang: "en", title: "t", address: "a", reason: "r", retry: "Retry", retrying: "s", busy: false });
  const block = dark ? /prefers-color-scheme: dark\)\s*{\s*:root\s*{([^}]*)}/.exec(script)?.[1] : /:root\s*{([^}]*)}/.exec(script)?.[1];
  return Object.fromEntries([...(block ?? "").matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

/** An element of the stand-in page, which keeps what is set on it and takes any child. */
class PageElement {
  [property: string]: unknown;
  /** Take children. */
  append(): void {}
  /** Take new children. */
  replaceChildren(): void {}
  /** Take an attribute. */
  setAttribute(): void {}
  /** Take a listener. */
  addEventListener(): void {}
}

/**
 * Run the page's script in a stand-in document, as Electron runs it in the error entry.
 * @param locale - The operating system's language, `app.getLocale()`.
 * @returns What the script declared on `<html>`.
 */
function declaredOnPage(locale: string): { lang: unknown; dir: unknown } {
  const html = new PageElement();
  runInNewContext(unreachableScript({ lang: locale, title: "t", address: "a", reason: "r", retry: "Retry", retrying: "s", busy: false }), {
    document: { documentElement: html, head: new PageElement(), body: new PageElement(), querySelector: () => null, createElement: () => new PageElement() },
    window: new PageElement(),
    CSSStyleSheet: class {
      /** Take the page's rules. */
      replaceSync(): void {}
    },
  });
  return { lang: html.lang, dir: html.dir };
}

describe("the can't-reach page", () => {
  // The system names its language with a region, and one the product does not ship gets the English words.
  it.each([
    ["en-US", "ltr"],
    ["ar", "rtl"],
    ["ar-SA", "rtl"],
    ["he-IL", "ltr"],
  ])("runs in the direction of the words it shows on a system in %s: %s", (locale, dir) => {
    expect(declaredOnPage(locale)).toEqual({ lang: locale, dir });
  });

  it.each([false, true])("draws in the web app's colours (dark: %s), so recovering into the app does not change the surface", (dark) => {
    const page = pageColours(dark);
    expect(page["--bg"]).toBe(token("--color-background", dark));
    expect(page["--text"]).toBe(token("--color-foreground", dark));
    expect(page["--muted"]).toBe(token("--color-muted-foreground", dark));
    expect(page["--primary"]).toBe(token("--color-primary", dark));
    expect(page["--primary-text"]).toBe(token("--color-primary-foreground", dark));
    expect(page["--error"]).toBe(token("--color-status-error", dark));
  });

  it("shapes Retry like the app's form buttons", () => {
    const script = unreachableScript({ lang: "en", title: "t", address: "a", reason: "r", retry: "Retry", retrying: "s", busy: false });
    const button = /button\s*{([^}]*)}/.exec(script)?.[1] ?? "";
    expect(button).toContain(`height: ${/--control-height:\s*([^;]+);/.exec(TOKENS)?.[1]}`);
    expect(button).toContain(`border-radius: ${/--radius-chrome:\s*([^;]+);/.exec(TOKENS)?.[1]}`);
  });
});
