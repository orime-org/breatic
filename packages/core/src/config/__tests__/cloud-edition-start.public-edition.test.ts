// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What only the public build answers when it starts (inner#2181, design
 * 4.15.1, 4.15.7 #1, #15).
 *
 * The public build installs Cloudflare alone: any `CLOUD_PROVIDER` but
 * Cloudflare, a cloud this build did not install or an unknown spelling,
 * refuses to start with one English sentence naming the installed clouds, and
 * no other cloud's setting is part of the public configuration.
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

/** A cloud this build does not install. */
const OTHER = "examplecloud";

/** Settings such a cloud's edition would read, each with a non-empty value. */
const OTHER_SETTINGS = {
  EXAMPLECLOUD_REGION: "region-1",
  EXO_BUCKET: "breatic-assets",
  EXO_ACCESS_KEY: "exo-key",
  EXO_SECRET_KEY: "exo-secret",
  EXO_S3_ENDPOINT: "https://s3.region-1.example.net",
  EXO_PUBLIC_BASE_URL: "https://assets.example.net",
};

/** The public contact address the refusal names (design 4.15.7 #1). */
const CONTACT = "contact@breatic.ai";

/**
 * The refusal design 4.15.7 #1 fixes for a cloud this build does not install.
 * @param value - The `CLOUD_PROVIDER` value refused.
 * @returns The sentence the start-up error carries.
 */
function refusal(value: string): string {
  return `CLOUD_PROVIDER=${value} is not available in this edition. Supported: cloudflare. For other cloud editions, contact ${CONTACT}.`;
}

/**
 * The message `initCore` refuses `rawEnv` with.
 * @param rawEnv - The env expected to be refused.
 * @returns The thrown error's message.
 * @throws {Error} When the env starts, so the case cannot pass silently.
 */
function startFailure(rawEnv: Record<string, string | undefined>): string {
  try {
    initCore(rawEnv);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected initCore to refuse this env, but it started");
}

afterEach(() => {
  // Give the rest of the file, and the next file, the setup's configuration back.
  initCore(process.env);
});

describe("CLOUD_PROVIDER on the public build: only cloudflare is installed", () => {
  it("PS-03 refuses a cloud this build does not install, naming cloudflare and none of that cloud's settings", () => {
    const message = startFailure(baseEnv({ ...OTHER_SETTINGS, CLOUD_PROVIDER: OTHER }));

    expect(message).toContain(refusal(OTHER));
    for (const key of Object.keys(OTHER_SETTINGS)) expect(message).not.toContain(key);
  });

  it.each(["aws", "Cloudflare", OTHER.toUpperCase()])(
    "PS-04 refuses the unknown cloud %s with the same sentence as an uninstalled cloud",
    (value) => {
      const message = startFailure(baseEnv({ CLOUD_PROVIDER: value }));
      expect(message).toContain(refusal(value));

      const otherMessage = startFailure(baseEnv({ ...OTHER_SETTINGS, CLOUD_PROVIDER: OTHER }));
      expect(message.replaceAll(`CLOUD_PROVIDER=${value}`, "CLOUD_PROVIDER=<value>")).toBe(
        otherMessage.replaceAll(`CLOUD_PROVIDER=${OTHER}`, "CLOUD_PROVIDER=<value>"),
      );
    },
  );

  it.each([
    ["STORAGE_PROVIDER=r2", { STORAGE_PROVIDER: "r2" }],
    ["STORAGE_PROVIDER=s3", { STORAGE_PROVIDER: "s3" }],
    ["CLOUD_PROVIDER=cloudflare with another cloud's settings", { CLOUD_PROVIDER: "cloudflare", ...OTHER_SETTINGS }],
  ])("PS-06 starts with %s and the parsed config carries no storage-provider or other cloud's setting", (_label, over) => {
    expect(() => initCore(baseEnv(over))).not.toThrow();

    const config = getConfig();
    for (const key of ["STORAGE_PROVIDER", ...Object.keys(OTHER_SETTINGS)]) {
      expect(Object.hasOwn(config, key), key).toBe(false);
    }
  });
});
