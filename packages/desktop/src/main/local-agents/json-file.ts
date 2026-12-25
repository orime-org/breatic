// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** The small JSON files the client keeps about local Agents (inner#2487). */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Read a JSON file.
 * @param path - The file.
 * @returns What it holds; null when it is missing or cannot be read.
 */
export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Write a JSON file whole: a crash half way leaves the one before.
 * @param path - The file.
 * @param value - What it holds.
 */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.part`, JSON.stringify(value, null, 2));
  renameSync(`${path}.part`, path);
}
