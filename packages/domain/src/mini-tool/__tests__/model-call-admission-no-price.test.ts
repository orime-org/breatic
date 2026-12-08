// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as catalogModule from "@domain/model-catalog/model-catalog.js";
import type { KeySet } from "@breatic/provider";
import { admitModelCall } from "@domain/mini-tool/model-call-admission.js";
import { MIN_TASK_CREDIT_COST } from "@domain/model-catalog/model-catalog.js";

const catalog = vi.hoisted(() => ({
  findCatalogEntry: vi.fn(), servability: vi.fn(), inputRefusalFor: vi.fn(), estimateModelCredits: vi.fn(),
}));
vi.mock("@domain/model-catalog/model-catalog.js", async (original) => ({ ...await original<typeof catalogModule>(), ...catalog }));

const MODEL = "bria-fibo-video-background-remover";
const INPUT = { params: {}, durations: { video: [5.055] }, sources: ["video"] };
const DEPLOYMENT_KEYS: KeySet = { owner: "deployment", keyOf: () => "k" };

beforeEach(() => {
  vi.resetAllMocks();
  catalog.findCatalogEntry.mockReturnValue({ name: MODEL, display_name: "Video background remover" });
  catalog.servability.mockReturnValue({ servable: true });
  catalog.inputRefusalFor.mockResolvedValue(null);
});

describe("admitModelCall with no price to estimate by (inner#2339)", () => {
  it("admits a servable call the gateway has published no price for, holding the floor every unpriced run holds", async () => {
    catalog.estimateModelCredits.mockResolvedValue(undefined);
    expect(await admitModelCall(MODEL, INPUT, { media: { keys: DEPLOYMENT_KEYS, route: { mode: "default" }, keyId: null, payerUserId: null } })).toBe(MIN_TASK_CREDIT_COST);
  });
});
