// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * On Cloudflare, whether physical maintenance is configured follows the five
 * R2 settings alone, as on main (inner#2181, design 4.15.1); another cloud's
 * storage settings change nothing. No test double stands in for the storage settings.
 */

import { afterEach, describe, expect, it } from "vitest";
import { initCore } from "@breatic/core";
import { maintenanceAvailability } from "@server/modules/maintenance/dependencies.js";

/** A Cloudflare deployment with all five R2 settings. */
const CLOUDFLARE_ENV = {
  DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic",
  YJS_DATABASE_URL: "postgres://breatic:breatic@localhost:5432/breatic_yjs",
  CLOUD_PROVIDER: "cloudflare",
  R2_BUCKET: "b",
  R2_ACCESS_KEY: "k",
  R2_SECRET_KEY: "s",
  R2_S3_ENDPOINT: "https://acc.r2.example",
  UPLOAD_BASE_URL: "https://cdn.example",
};

afterEach(() => {
  initCore(process.env);
});

describe("maintenanceAvailability on cloudflare", () => {
  it("PS-10 is configured with the five R2 settings and not configured without UPLOAD_BASE_URL even when another cloud's settings are filled", () => {
    initCore(CLOUDFLARE_ENV);
    expect(maintenanceAvailability().configured).toBe(true);

    const { UPLOAD_BASE_URL: _dropped, ...withoutUploadBase } = CLOUDFLARE_ENV;
    initCore({
      ...withoutUploadBase,
      EXO_BUCKET: "breatic-assets",
      EXO_ACCESS_KEY: "exo-key",
      EXO_SECRET_KEY: "exo-secret",
      EXO_S3_ENDPOINT: "https://s3.region-1.example.net",
      EXO_PUBLIC_BASE_URL: "https://assets.example.net",
    });
    expect(maintenanceAvailability().configured).toBe(false);
  });
});
