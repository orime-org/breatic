// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The top-up fee is applied exactly once because `rate` in cost.ts is the only code that builds a known Cost: an
// upstream reader states an UpstreamCharge, and the layer that knows the upstream, the payer and the fee rates it.

const SRC = join(__dirname, "..");

/** `state: "known"` written as a key and its value, quoted or not; what follows tells a type member from a value. */
const KNOWN = /["']?state["']?\s*:\s*["'`]known["'`]\s*(.)/g;

/**
 * The places a file builds a known Cost outside `rate`: every `state: "known"` that is not a type member (one followed
 * by `;`), save those inside the body of cost.ts's `rate`.
 * @param path - The file's path under src.
 * @param text - Its text.
 * @returns The offending line numbers.
 */
function knownBuiltOutsideRate(path: string, text: string): number[] {
  const start = path === "cost.ts" ? text.indexOf("export function rate(") : -1;
  const end = start < 0 ? -1 : text.indexOf("\n}\n", start);
  const lines: number[] = [];
  for (const match of text.matchAll(KNOWN)) {
    if (match[1] === ";") continue;
    if (match.index >= start && match.index < end) continue;
    lines.push(text.slice(0, match.index).split("\n").length);
  }
  return lines;
}

/**
 * Every non-test TypeScript file under a directory.
 * @param dir - The directory.
 * @returns Their paths.
 */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

describe("a known Cost is built only by rate", () => {
  it("finds no known Cost built anywhere else in the package's source", () => {
    const found = sources(SRC).flatMap((path) => {
      const name = relative(SRC, path);
      return knownBuiltOutsideRate(name, readFileSync(path, "utf8")).map((line) => `${name}:${line}`);
    });
    expect(found).toEqual([]);
  });

  it("still finds one inside cost.ts's rate, so the scan reads the file it guards", () => {
    const text = readFileSync(join(SRC, "cost.ts"), "utf8");
    expect([...text.matchAll(KNOWN)].filter((m) => m[1] !== ";").length).toBeGreaterThan(0);
  });

  it.each([
    ["an object literal", "const c = { state: \"known\", usd: 1, source: \"reported\" };"],
    ["a const assertion", "return { state: \"known\" as const, usd };"],
    ["a quoted key", "push({ \"state\": 'known', usd });"],
    ["a literal outside rate in cost.ts", "export function rate() {\n}\nconst c = { state: \"known\", usd: 1 };\n"],
  ])("would catch a known Cost built as %s", (_name, text) => {
    expect(knownBuiltOutsideRate(text.includes("export function rate(") ? "cost.ts" : "other.ts", text)).not.toEqual([]);
  });

  it("lets a type member through", () => {
    expect(knownBuiltOutsideRate("other.ts", "type C = { state: \"known\"; usd: number };")).toEqual([]);
  });
});
