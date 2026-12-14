// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which cloud a build starts on by default (inner#2181, design 4.15.1, 4.15.7 #1).
 *
 * `CLOUD_PROVIDER` unset or blank starts on Cloudflare. What only the public
 * build answers, the refusal of every other cloud, is in
 * `cloud-edition-start.public-edition.test.ts`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { getConfig, initCore } from "@core/config/runtime.js";

/**
 * Minimal valid raw env for `initCore`, overridable per case.
 * @param over - Fields to override on the base env map.
 * @returns A raw env map with the required keys populated.
 */
function baseEnv(over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
    YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic_yjs",
    R2_BUCKET: "r2-assets",
    R2_ACCESS_KEY: "r2-key",
    R2_SECRET_KEY: "r2-secret",
    R2_S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
    UPLOAD_BASE_URL: "https://cdn.example.com",
    ...over,
  };
}

afterEach(() => {
  // Give the rest of the file, and the next file, the setup's configuration back.
  initCore(process.env);
});

describe("CLOUD_PROVIDER left unset", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("PS-02 starts on cloudflare when CLOUD_PROVIDER is %s", (_label, value) => {
    const env = baseEnv();
    if (value === undefined) delete env["CLOUD_PROVIDER"];
    else env["CLOUD_PROVIDER"] = value;

    expect(() => initCore(env)).not.toThrow();
    expect(getConfig().CLOUD_PROVIDER).toBe("cloudflare");
  });
});
