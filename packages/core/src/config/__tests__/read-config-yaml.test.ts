// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Per-cloud configuration overrides (inner#2181, design 4.15.1 config row,
 * 4.15.7 #5).
 *
 * `readConfigYaml(name)` reads `config/<name>.yaml` and, when
 * `config/<name>.<CLOUD_PROVIDER>.yaml` exists, deep-merges it the Spring Boot
 * way: mappings merge key by key, lists and scalars are replaced whole. Another
 * cloud's override file is not read.
 *
 * The monorepo root is pointed at a temporary directory so each case writes
 * its own `config/` files.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";

vi.mock("@core/config/runtime.js", async (importOriginal) => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    MONOREPO_ROOT: mkdtempSync(join(tmpdir(), "read-config-yaml-")),
  };
});

const { MONOREPO_ROOT } = await import("@core/config/env.js");
const { initCore } = await import("@core/config/runtime.js");
const { readConfigYaml } = await import("@core/config/read-config-yaml.js");

const CONFIG_DIR = resolve(MONOREPO_ROOT, "config");
mkdirSync(CONFIG_DIR, { recursive: true });

let fileCounter = 0;

/**
 * A config name no earlier case has used, so no loader cache can answer it.
 * @returns A fresh config file name.
 */
function freshName(): string {
  fileCounter += 1;
  return `fixture-${fileCounter}`;
}

/**
 * Write one YAML file into the temporary config directory.
 * @param file - The file name inside `config/`.
 * @param content - The value to write as YAML.
 */
function writeConfig(file: string, content: unknown): void {
  writeFileSync(resolve(CONFIG_DIR, file), stringify(content));
}

beforeEach(() => {
  initCore({
    DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
    YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic_yjs",
    CLOUD_PROVIDER: "cloudflare",
  });
});

afterEach(() => {
  initCore(process.env);
});

describe("readConfigYaml — per-cloud overrides", () => {
  it("PS-28 a cloudflare override merges mappings key by key", () => {
    const name = freshName();
    writeConfig(`${name}.yaml`, { a: { x: 1, y: 2 }, b: 3 });
    writeConfig(`${name}.cloudflare.yaml`, { a: { x: 9 } });

    expect(readConfigYaml(name)).toEqual({ a: { x: 9, y: 2 }, b: 3 });
  });

  it("PS-29 a list in the override replaces the main file's list whole and untouched keys stay", () => {
    const name = freshName();
    writeConfig(`${name}.yaml`, { l: [1, 2, 3], m: { k: ["p", "q"] } });
    writeConfig(`${name}.cloudflare.yaml`, { l: [7] });

    expect(readConfigYaml(name)).toEqual({ l: [7], m: { k: ["p", "q"] } });
  });

  it("PS-30 another cloud's override file has no effect on cloudflare", () => {
    const name = freshName();
    writeConfig(`${name}.yaml`, { a: 1 });
    writeConfig(`${name}.examplecloud.yaml`, { a: 2 });

    expect(readConfigYaml(name)).toEqual({ a: 1 });
  });
});

/** A YAML mapping: string keys, at least one entry. */
type ConfigMap = { [key: string]: ConfigValue };
/** A leaf (number, string, boolean, list) or a nested mapping. */
type ConfigValue = number | string | boolean | (number | string | boolean)[] | ConfigMap;

const keyArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/);
const scalarArb = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)),
  fc.string(),
  fc.boolean(),
);
const leafArb = fc.oneof(scalarArb, fc.array(scalarArb, { maxLength: 4 }));
const { map: mapArb } = fc.letrec<{ map: ConfigMap; value: ConfigValue }>((tie) => ({
  map: fc.dictionary(keyArb, tie("value"), { minKeys: 1, maxKeys: 4 }),
  value: fc.oneof({ depthSize: "small", withCrossShrink: true }, leafArb, tie("map")),
}));

/**
 * Whether a value is a nested mapping rather than a leaf.
 * @param value - A config value.
 * @returns True for a plain mapping.
 */
function isMap(value: unknown): value is ConfigMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every leaf path of a mapping, a leaf being anything that is not a mapping.
 * @param map - The mapping to walk.
 * @param prefix - The path walked so far.
 * @returns Each leaf's key path.
 */
function leafPaths(map: ConfigMap, prefix: string[] = []): string[][] {
  return Object.entries(map).flatMap(([key, value]) =>
    isMap(value) ? leafPaths(value, [...prefix, key]) : [[...prefix, key]],
  );
}

/**
 * The value at a key path.
 * @param value - Where to start.
 * @param path - The keys to follow.
 * @returns The value found, or undefined when the path leaves the mappings.
 */
function at(value: unknown, path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isMap(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

/**
 * Whether `prefix` is a prefix of `path` (or equal to it).
 * @param prefix - The shorter path.
 * @param path - The longer path.
 * @returns True when every key of `prefix` starts `path`.
 */
function startsWith(path: string[], prefix: string[]): boolean {
  return prefix.length <= path.length && prefix.every((key, i) => path[i] === key);
}

describe("readConfigYaml — override properties", () => {
  it("P4 with no override file the result is the main file", () => {
    fc.assert(
      fc.property(mapArb, (main) => {
        const name = freshName();
        writeConfig(`${name}.yaml`, main);

        expect(readConfigYaml(name)).toEqual(main);
      }),
    );
  });

  it("P5 overridden leaves take the override's value and untouched leaves keep the main file's", () => {
    fc.assert(
      fc.property(mapArb, mapArb, (main, override) => {
        const name = freshName();
        writeConfig(`${name}.yaml`, main);
        writeConfig(`${name}.cloudflare.yaml`, override);

        const merged = readConfigYaml(name);
        const overridePaths = leafPaths(override);

        for (const p of overridePaths) {
          expect(at(merged, p)).toEqual(at(override, p));
        }
        for (const q of leafPaths(main)) {
          const touched = overridePaths.some((p) => startsWith(q, p) || startsWith(p, q));
          if (!touched) expect(at(merged, q)).toEqual(at(main, q));
        }
      }),
    );
  });
});
