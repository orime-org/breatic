// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The model catalog endpoint hands clients the catalog with each model's pricing as provider answers it now: the
 * exclusive gateway's prices change as it publishes them (inner#2339). The catalog is a double here.
 */

import { describe, expect, it, vi } from "vitest";

const { priced } = vi.hoisted(() => ({ priced: vi.fn() }));

vi.mock("@breatic/domain", async (importOriginal) => {
  const actual = await importOriginal<{ modelCatalog: Record<string, unknown> }>();
  return { ...actual, modelCatalog: { ...actual.modelCatalog, getPricedModelCatalog: priced } };
});

const { modelsRoute } = await import("@server/routes/models.js");

describe("GET /models (inner#2339)", () => {
  it("hands clients the catalog priced as provider answers now", async () => {
    const catalog = { image: [{ name: "image", pricing_rules: { model: "image", upstreams: [] } }], video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1 };
    priced.mockReturnValue(catalog);
    const response = await modelsRoute.request("/");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: catalog });
    expect(priced).toHaveBeenCalledTimes(1);
  });
});
