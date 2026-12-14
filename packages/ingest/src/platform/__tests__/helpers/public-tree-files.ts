// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Reading the ingest package's tracked files, for the public-tree tests
 * (inner#2181 design 4.15.3). "Tracked" is what this repository holds: an
 * edition overlay copied in and not staged is not part of it.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

/** The ingest package's root. */
export const PKG = join(__dirname, "../../../..");

/**
 * The files this repository tracks under a directory of the package that are
 * on disk.
 * @param dir - The directory, relative to the package root.
 * @returns Their paths, relative to the package root.
 */
export function tracked(dir: string): string[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--", dir], { cwd: PKG, encoding: "utf8" });
  return listed.split("\0").filter((path) => path !== "" && existsSync(join(PKG, path)));
}

/**
 * Whether a path is test code: a test file or anything under `__tests__/`.
 * @param path - The path.
 * @returns True for test code.
 */
export function isTestCode(path: string): boolean {
  return path.split("/").includes("__tests__") || /\.test\.ts$/u.test(path);
}

/**
 * Every module specifier a source file imports, statically or dynamically.
 * @param text - The file's text.
 * @returns The specifiers.
 */
export function importsOf(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/gu)) found.push(match[1]!);
  return found;
}

/** The public tree's non-test TypeScript sources of the Worker, the media container and the page reader. */
export function publicSources(): string[] {
  return ["src", "container", "web-reader/src"].flatMap(tracked).filter((path) => path.endsWith(".ts") && !isTestCode(path));
}

/**
 * The tracked file an internal import names, or undefined for a package.
 * @param from - The importing file, relative to the package root.
 * @param specifier - The import specifier.
 * @returns The path it names relative to the package root, without extension.
 */
export function internalTarget(from: string, specifier: string): string | undefined {
  const bare = specifier.replace(/\.(?:m?js|ts)$/u, "");
  if (bare.startsWith(".")) return normalize(join(dirname(from), bare));
  if (bare.startsWith("@ingest/container/")) return bare.slice("@ingest/".length);
  if (bare.startsWith("@ingest/")) return join("src", bare.slice("@ingest/".length));
  return undefined;
}
