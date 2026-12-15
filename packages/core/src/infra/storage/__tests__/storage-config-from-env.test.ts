// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One storage configuration for every backend caller (inner#2181, design 4.3).
 *
 * `storageConfigFromEnv()` replaces `r2ConfigFromEnv()` and reads the
 * settings of the deployment's cloud. On Cloudflare it answers what R2
 * answered before. `getStorageAdapter()` and `createMaintenanceStorage()` both
 * build from it.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

const envValues: Record<string, string> = {};

vi.mock("@core/config/env.js", () => ({
  env: new Proxy(
    {},
    {
      get: (_target, prop: string) => envValues[prop] ?? "",
    },
  ),
}));

const s3Module = (await import("@core/infra/storage/s3.js")) as unknown as Record<string, unknown>;
const storageConfigFromEnv = s3Module["storageConfigFromEnv"] as () => Record<string, unknown>;

/** A Cloudflare deployment's storage settings. */
function setCloudflareEnv(): void {
  envValues.CLOUD_PROVIDER = "cloudflare";
  envValues.R2_BUCKET = "breatic-assets";
  envValues.R2_ACCESS_KEY = "r2-key";
  envValues.R2_SECRET_KEY = "r2-secret";
  envValues.R2_S3_ENDPOINT = "https://acct.r2.cloudflarestorage.com";
  envValues.UPLOAD_BASE_URL = "https://cdn.example.com";
}

beforeEach(() => {
  for (const key of Object.keys(envValues)) delete envValues[key];
});

describe("storageConfigFromEnv — Cloudflare", () => {
  // SG-01
  it("answers the same R2 configuration r2ConfigFromEnv answered", () => {
    setCloudflareEnv();

    expect(storageConfigFromEnv()).toEqual({
      bucket: "breatic-assets",
      region: "auto",
      accessKeyId: "r2-key",
      secretAccessKey: "r2-secret",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      publicBaseUrl: "https://cdn.example.com",
    });
  });

  // SG-02
  it("refuses with the same message when R2_BUCKET and UPLOAD_BASE_URL are missing", () => {
    setCloudflareEnv();
    delete envValues.R2_BUCKET;
    delete envValues.UPLOAD_BASE_URL;

    expect(() => storageConfigFromEnv()).toThrow(
      new Error("R2 storage requires R2_BUCKET, UPLOAD_BASE_URL"),
    );
  });
});

describe("no caller is left on the R2-only configuration", () => {
  // SG-06
  it("leaves no reference to r2ConfigFromEnv or createR2MaintenanceStorage in non-test source", () => {
    const packagesDir = resolve(import.meta.dirname, "../../../../..");
    const offenders: string[] = [];
    for (const pkg of readdirSync(packagesDir)) {
      const srcDir = join(packagesDir, pkg, "src");
      let entries: string[];
      try {
        entries = readdirSync(srcDir, { recursive: true, encoding: "utf8" });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!/\.(ts|tsx|mts|cts)$/.test(entry)) continue;
        if (entry.split(/[\\/]/).includes("__tests__") || /\.(test|spec)\.tsx?$/.test(entry)) continue;
        const text = readFileSync(join(srcDir, entry), "utf8");
        if (/\b(r2ConfigFromEnv|createR2MaintenanceStorage)\b/.test(text)) {
          offenders.push(`${pkg}/src/${entry}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
