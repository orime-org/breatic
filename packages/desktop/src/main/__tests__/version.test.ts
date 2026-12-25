// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The version a build of the client carries (inner#2164): a release build
 * takes it from the `desktop-v{version}` tag, every other build says
 * 0.0.0-dev, so publishing a version needs no change to the source.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGE = join(import.meta.dirname, "..", "..", "..");
const { version: PACKAGE_VERSION } = JSON.parse(readFileSync(join(PACKAGE, "package.json"), "utf8")) as { version: string };

/**
 * The version a build in an environment carries.
 * @param env - The environment the build runs in.
 * @returns The version.
 */
async function versionFor(env: Record<string, string>): Promise<string> {
  const module = (await import(join(PACKAGE, "scripts", "version.mjs"))) as {
    appVersion: (env: Record<string, string>, packageVersion: string) => string;
  };
  return module.appVersion(env, PACKAGE_VERSION);
}

describe("appVersion", () => {
  it.each(["0.2.0", "1.0.0", "10.20.30"])("gives a release build of tag desktop-v%s that version", async (version) => {
    expect(await versionFor({ BREATIC_RELEASE_BUILD: "1", GITHUB_REF_NAME: `desktop-v${version}` })).toBe(version);
  });

  it.each<Record<string, string>>([{}, { GITHUB_REF_NAME: "main" }, { BREATIC_RELEASE_BUILD: "", GITHUB_REF_NAME: "desktop-v0.2.0" }])(
    "gives a build that is no release the development version: %j",
    async (env) => {
      expect(await versionFor(env)).toBe("0.0.0-dev");
    },
  );

  // Installed clients read latest*.yml; electron-builder writes a prerelease's manifest under another name.
  it.each(["desktop-v", "desktop-v1", "desktop-v1.2", "desktop-v01.2.3", "desktop-v1.2.3.4", "desktop-v1.2.3-rc.1", "desktop-vnext", "desktop-v1.2.3 ", "v0.2.0", "main", ""])(
    "stops a release build whose tag is %j",
    async (tag) => {
      await expect(versionFor({ BREATIC_RELEASE_BUILD: "1", GITHUB_REF_NAME: tag })).rejects.toThrow(/desktop-v/);
    },
  );

  it("stops a release build that names no tag", async () => {
    await expect(versionFor({ BREATIC_RELEASE_BUILD: "1" })).rejects.toThrow(/desktop-v/);
  });
});
