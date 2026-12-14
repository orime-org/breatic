// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Read one file of `config/` with the deployment's cloud's overrides
 * (inner#2181, design 4.15.7 #5).
 *
 * `config/<name>.yaml` is the main file. When `config/<name>.<CLOUD_PROVIDER>.yaml`
 * exists it is laid over the main file the way Spring Boot lays a profile's
 * file over `application.yml`: mappings merge key by key, and a list or a
 * scalar in the override replaces the main file's whole. Another cloud's
 * override file is never read. What comes out goes to the loader's own schema,
 * which decides whether a key the main file lacks is accepted.
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { MONOREPO_ROOT, configIfInitialized } from "@core/config/runtime.js";

/**
 * Whether a parsed YAML value is a mapping.
 * @param value - The value.
 * @returns True for a plain mapping, false for a list, a scalar or null.
 */
function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lay `override` over `main`: mappings merge key by key, anything else in the
 * override replaces what the main file holds there.
 * @param main - The main file's value.
 * @param override - The override file's value at the same place.
 * @returns The merged value.
 */
function overlay(main: unknown, override: unknown): unknown {
  if (!isMapping(main) || !isMapping(override)) return override;
  const merged: Record<string, unknown> = { ...main };
  for (const [key, value] of Object.entries(override)) {
    merged[key] = Object.hasOwn(main, key) ? overlay(main[key], value) : value;
  }
  return merged;
}

/**
 * Read `config/<name>.yaml` with the deployment's cloud's override laid over it.
 * @param name - The file's name without `.yaml`.
 * @param configDir - The directory holding the files; the repository's `config/` by default.
 * @returns The parsed, merged YAML, before any schema.
 * @throws {Error} When the main file cannot be read or either file is not valid YAML.
 */
export function readConfigYaml(name: string, configDir: string = resolve(MONOREPO_ROOT, "config")): unknown {
  const main = parse(readFileSync(resolve(configDir, `${name}.yaml`), "utf-8")) as unknown;
  // Before initCore there is no deployment, so no cloud's override applies;
  // every service entry runs initCore before it reads any configuration.
  const cloud = configIfInitialized()?.CLOUD_PROVIDER;
  if (cloud === undefined) return main;
  const overridePath = resolve(configDir, `${name}.${cloud}.yaml`);
  if (!existsSync(overridePath)) return main;
  const override = parse(readFileSync(overridePath, "utf-8")) as unknown;
  // An empty override file says nothing.
  return override === null || override === undefined ? main : overlay(main, override);
}
