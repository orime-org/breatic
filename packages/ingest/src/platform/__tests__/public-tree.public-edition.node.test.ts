// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What only the public ingest package holds (inner#2181 design 4.15.3,
 * 4.15.7 #15; private-repo split test spec PS-26): its manifest has only the
 * Cloudflare Worker's scripts, another edition's build merging its own in;
 * and every internal import of its sources resolves to a tracked file, where
 * an edition overlay swaps an `editions.ts` that imports files it adds
 * (PS-23). Layer `unit`, on Node, reading files.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importsOf, internalTarget, PKG, publicSources, tracked } from "./helpers/public-tree-files.js";

describe("PS-26 the public ingest manifest", () => {
  it("PS-26 the ingest package.json has only the Worker's own scripts", () => {
    const manifest = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    expect(Object.keys(manifest.scripts ?? {}).sort()).toEqual(["deploy:worker", "dev", "lint", "test", "typecheck"]);
  });
});

describe("PS-23 the public ingest sources", () => {
  it("PS-23 every internal import of a non-test source resolves to a tracked public file", () => {
    const sources = publicSources();
    expect(sources.length).toBeGreaterThan(50);
    const files = new Set(["src", "container", "web-reader/src"].flatMap(tracked).map((path) => path.replace(/\.(?:m?js|ts)$/u, "")));
    const offending = sources.flatMap((path) =>
      importsOf(readFileSync(join(PKG, path), "utf8"))
        .filter((specifier) => {
          const target = internalTarget(path, specifier);
          return target !== undefined && !files.has(target);
        })
        .map((specifier) => `${path} -> ${specifier}`),
    );
    expect(offending).toEqual([]);
  });

});
