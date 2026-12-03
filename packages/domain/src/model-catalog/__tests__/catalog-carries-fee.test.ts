// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The catalog is built on our keys, so each upstream's availability carries the top-up fee our keys pay on its
 * credits, and only the upstream that declares one carries it (inner#2160): the browser's estimate then adds the same
 * fee the server's does.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getRawEnvVar } from "@breatic/core";
import { createProvider } from "@breatic/provider";

import { initProvider } from "../../provider/instance.js";
import { readProviderConfig } from "../../provider/provider-config-loader.js";
import { getModelCatalog, MODALITIES, resetModelCatalog } from "../model-catalog.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

beforeEach(() => {
  restoreProcessEnv();
});

afterAll(() => {
  restoreProcessEnv();
});

/**
 * Every upstream of every model in the catalog as it is sent to the browser.
 * @returns Each with its model's name.
 */
function catalogUpstreams(): { model: string; upstream: string; fee?: number }[] {
  return MODALITIES.flatMap((m) => getModelCatalog()[m]).flatMap((model) => model.availability.upstreams.map((u) => ({ model: model.name, ...u })));
}

describe("the fee in the catalog's availability", () => {
  it("is OpenRouter's shipped 5.5% wherever the shipped configuration carries one, and absent on every other upstream", () => {
    useFullCatalog();
    for (const u of catalogUpstreams()) {
      if (u.upstream === "openrouter") expect(u.fee, `${u.model} on openrouter`).toBe(0.055);
      else expect(u, `${u.model} on ${u.upstream}`).not.toHaveProperty("fee");
    }
  });

  it("is carried for each upstream that declares a fee, on every model bound to it", () => {
    useFullCatalog();
    // WaveSpeed is given a fee here, beside OpenRouter's shipped one, to show the fee follows the declaration and nothing else.
    const config = readProviderConfig();
    const withFee = { ...config, upstreams: { ...config.upstreams, wavespeed: { ...config.upstreams.wavespeed!, top_up_fee: 0.1 } } };
    initProvider(createProvider({ config: withFee, keyOf: getRawEnvVar, llmMaxRetries: 0, cleanText: (text) => text }));
    resetModelCatalog();
    const upstreams = catalogUpstreams();
    expect(upstreams.some((u) => u.upstream === "wavespeed")).toBe(true);
    for (const u of upstreams) {
      if (u.upstream === "wavespeed") expect(u.fee, `${u.model} on wavespeed`).toBe(0.1);
      else if (u.upstream === "openrouter") expect(u.fee, `${u.model} on openrouter`).toBe(0.055);
      else expect(u, `${u.model} on ${u.upstream}`).not.toHaveProperty("fee");
    }
  });
});
