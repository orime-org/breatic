// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { listPackage } from "@electron/asar";
import { readdirSync } from "node:fs";

/**
 * Refuse a packed app that holds more than what was staged for it
 * (stage-app.mjs): dependencies, source maps or native modules, which may be
 * built for another architecture than the app.
 * @param {string} archive - The packed app's app.asar; its list names unpacked files too.
 * @param {string} staged - The staged app directory.
 * @throws {Error} When the archive lists a path that was not staged.
 */
export function assertOnlyStagedFiles(archive, staged) {
  const slashes = (path) => path.replaceAll("\\", "/");
  const known = new Set(readdirSync(staged, { recursive: true }).map(slashes));
  const extra = listPackage(archive).map((path) => slashes(path).slice(1)).filter((path) => !known.has(path));
  if (extra.length > 0) {
    throw new Error(`${archive} holds ${extra.length} paths that were not staged, such as ${extra.slice(-5).join(", ")}`);
  }
}
