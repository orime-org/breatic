// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The request's region from Cloudflare's country header (inner#2429): only `CN` is mainland China; no header, an
 * unknown country (`XX`), Tor (`T1`) and every other country are not.
 */

import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { requestInMainlandChina } from "@breatic/core";
import { requestRegionMiddleware } from "@server/middleware/request-region.js";

/**
 * An app whose one route answers whether its request is in mainland China.
 * @returns The app.
 */
function appSeeingRegion(): Hono {
  const app = new Hono();
  app.use("*", requestRegionMiddleware);
  app.get("/probe", async (c) => {
    await Promise.resolve();
    return c.json({ inMainland: requestInMainlandChina() });
  });
  return app;
}

/**
 * Whether a request with this country header is in mainland China.
 * @param country - The header's value; undefined sends none.
 * @returns What the handler saw.
 */
async function seen(country: string | undefined): Promise<boolean> {
  const res = await appSeeingRegion().request("/probe", country === undefined ? {} : { headers: { "CF-IPCountry": country } });
  return ((await res.json()) as { inMainland: boolean }).inMainland;
}

describe("requestRegionMiddleware", () => {
  it("puts a request Cloudflare places in mainland China in scope as such", async () => {
    expect(await seen("CN")).toBe(true);
  });

  it("reads the header trimmed and in any case", async () => {
    expect(await seen(" cn ")).toBe(true);
  });

  it.each([["US"], ["XX"], ["T1"], ["HK"], [""]])("does not take %j for mainland China", async (country) => {
    expect(await seen(country)).toBe(false);
  });

  it("treats a request without the header as outside mainland China", async () => {
    expect(await seen(undefined)).toBe(false);
  });
});
