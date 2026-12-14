// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Domain's `reachable()` after the address judgement moves to
 * `@breatic/shared` (inner#2181 design 4.7.4; test spec AD-08, AD-09).
 *
 * AD-09 pins what `reachable()` answers today, so the move changes no result.
 * One expectation differs from the spec's AD-09 row: a name that does not
 * resolve answers true today (`private-address.ts:79-85`, "a name that will not
 * resolve is one `fetch` cannot reach either"), and the brief for this batch
 * is that `reachable()` keeps its current results, so true is kept here.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { reachable } from "@domain/understand/private-address.js";

// Resolution is stubbed: `a.example` answers one public address,
// `split.example` a public one beside a private one, `nowhere.example` does
// not resolve.
vi.mock("node:dns/promises", () => ({
  lookup: (host: string) => {
    if (host === "a.example") return Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
    if (host === "split.example") {
      return Promise.resolve([
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ]);
    }
    return Promise.reject(new Error("ENOTFOUND"));
  },
}));

describe("reachable() keeps its results once it calls shared's judgement", () => {
  it.each([
    ["http://127.0.0.1/", false],
    ["http://[::1]/", false],
    ["http://2130706433/", false],
    ["http://0177.0.0.1/", false],
    ["not a url", false],
    ["http://a.example/x.png", true],
    ["http://split.example/x.png", false],
    // Kept as today (see the header): an unresolvable name is let through.
    ["http://nowhere.example/x.png", true],
  ] as const)("AD-09: reachable(%j) answers %s", async (url, expected) => {
    await expect(reachable(url)).resolves.toBe(expected);
  });
});

describe("the judgement lives once, in shared", () => {
  const packages = join(__dirname, "../../../..");

  it("AD-08: domain's private-address.ts holds no range table or judgement of its own and calls shared's isReachableAddress", () => {
    const source = readFileSync(join(packages, "domain/src/understand/private-address.ts"), "utf8");
    expect(source).not.toMatch(/REACHABLE_RANGES/);
    expect(source).not.toMatch(/function allowed\(/);
    expect(source).toMatch(/isReachableAddress/);
    expect(source).toMatch(/from "@breatic\/shared"/);
  });
});
