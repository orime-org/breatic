// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Which clouds the public build of domain installs (inner#2181 design 4.15.1;
 * test spec PS-01, domain part). `src/cloud/editions.ts` lists the clouds
 * this build installs, keyed by name, and the public build installs
 * Cloudflare alone. Another edition replaces the list, so this holds for the
 * public build only (design 4.15.7 #15).
 */

import { describe, expect, it } from "vitest";

import { installedClouds } from "@domain/cloud/editions.js";

describe("the domain editions list", () => {
  it("PS-01 (domain) the public domain build installs exactly cloudflare", () => {
    expect(Object.keys(installedClouds)).toEqual(["cloudflare"]);
  });
});
