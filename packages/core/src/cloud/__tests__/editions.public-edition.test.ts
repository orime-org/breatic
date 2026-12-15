// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The public build's cloud plug point in core (inner#2181, design 4.15.1).
 *
 * `src/cloud/editions.ts` lists which clouds this build installs, keyed by the
 * cloud's name; the public build installs Cloudflare alone. The container
 * usage row's service prefix is taken through the plug point, and the public
 * plug point carries no other cloud's prefix.
 */

import { describe, expect, it } from "vitest";
import { cloudflare } from "@core/cloud/cloudflare.js";
import { installedClouds } from "@core/cloud/editions.js";

describe("core cloud editions", () => {
  it("PS-01 the public core build installs exactly cloudflare", () => {
    expect(Object.keys(installedClouds)).toEqual(["cloudflare"]);
  });

  it("PS-11 cloudflare's container usage service prefix is cloudflare-container and no other cloud's prefix is installed", () => {
    expect(cloudflare.containerServicePrefix).toBe("cloudflare-container");

    const prefixes = Object.fromEntries(
      Object.keys(installedClouds).map((name) => [name, installedClouds[name]?.containerServicePrefix]),
    );
    expect(prefixes).toEqual({ cloudflare: "cloudflare-container" });
  });
});
