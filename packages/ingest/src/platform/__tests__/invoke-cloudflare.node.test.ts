// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cloudflare never calls a container's `/invoke` (inner#2181 design 4.7.2;
 * test spec IV-08). Layer `unit`.
 *
 * Miniflare runs no container image, so the Cloudflare side's container calls
 * cannot be recorded at run time here; what they are is read off the source:
 * outside a platform directory another cloud's edition overlays (any
 * `platform/<cloud>/` but `cloudflare/`) no Worker file names the `/invoke`
 * path. The existing Cloudflare container cases
 * (`/probe`, `/presentation` and `/read` answered when done, `/run` and
 * `/long-media/*` answered 202) keep running unchanged in the workers
 * project.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/** The Worker's sources. */
const SRC = join(__dirname, "../..");

/**
 * Every TypeScript file under a directory, tests left out.
 * @param dir - The directory.
 * @returns The paths.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "__tests__") return [];
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("IV-08: Cloudflare's container calls", () => {
  it("no Worker file outside an overlaid platform directory names the /invoke path", () => {
    const cloudflare = sources(SRC).filter((path) => {
      const [top, dir, ...rest] = relative(SRC, path).split(sep);
      return !(top === "platform" && rest.length > 0 && dir !== "cloudflare");
    });
    expect(cloudflare.length).toBeGreaterThan(10);
    const naming = cloudflare.filter((path) => /["'`/]invoke["'`]/u.test(readFileSync(path, "utf8"))).map((path) => relative(SRC, path));
    expect(naming).toEqual([]);
  });
});
