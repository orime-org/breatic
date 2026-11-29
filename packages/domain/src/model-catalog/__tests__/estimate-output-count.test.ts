// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A canvas image or video generation may ask for 1, 2 or 4 results in one task
 * (inner#2037, acceptance A2). Every result is its own model request, so the
 * run is priced and held as N times the single-result estimate, settled to the
 * cent by the one cent rule (`ceilToCreditCent`). The count reaches the
 * estimate as `outputCount` on the estimate input; absent means 1.
 *
 * The counts are written out here rather than read from `OUTPUT_COUNTS`, so
 * this suite reports the pricing rule on its own; the shared suite pins that
 * the export is this same list.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { ceilToCreditCent } from "@breatic/shared";
import type { EstimateInput } from "@breatic/shared/pricing";
import {
  estimateModelCredits,
  estimateTaskCredits,
  getModelCatalog,
  MIN_TASK_CREDIT_COST,
} from "../model-catalog.js";
import { restoreProcessEnv, useFullCatalog } from "./catalog-env.js";

const COUNTS = [1, 2, 4] as const;

/** The estimate input with a result count; the field the implementation adds. */
type CountedInput = EstimateInput & { outputCount?: number };

let models: string[] = [];

beforeAll(async () => {
  useFullCatalog();
  const catalog = getModelCatalog();
  const names = [...catalog.image, ...catalog.video].map((entry) => entry.name);
  // Only models an upstream here prices at their defaults, and at more than
  // zero, so a multiplied price differs from a single one.
  for (const name of names) {
    const single = await estimateModelCredits(name, { params: {} });
    if (single !== undefined && single.credits > 0) models.push(name);
  }
  // Without models the properties below would check nothing.
  expect(models.length).toBeGreaterThan(10);
});

afterAll(() => {
  restoreProcessEnv();
  models = [];
});

describe("estimate of a run asking for N results (inner#2037 A2)", () => {
  it("prices a known image model's 4 results at 4 times one, to the cent", async () => {
    const single = await estimateModelCredits("grok-imagine-image-v2.0-text-to-image", { params: {} });
    expect(single?.credits).toBeGreaterThan(0);
    const four = await estimateModelCredits("grok-imagine-image-v2.0-text-to-image", { params: {}, outputCount: 4 } as CountedInput);
    expect(four).toEqual({ credits: ceilToCreditCent(4 * single!.credits), bound: single!.bound });
  });

  it("estimateModelCredits for every image and video model and every N is ceilToCreditCent(N x single), same bound", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...models), fc.constantFrom(...COUNTS), async (model, n) => {
        const single = await estimateModelCredits(model, { params: {} });
        const counted = await estimateModelCredits(model, { params: {}, outputCount: n } as CountedInput);
        expect(counted, `${model} x${n}`).toEqual({ credits: ceilToCreditCent(n * single!.credits), bound: single!.bound });
      }),
      { numRuns: 200 },
    );
  });

  it("estimateTaskCredits (the hold) for every image and video model and every N is ceilToCreditCent(N x the single hold)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...models), fc.constantFrom(...COUNTS), async (model, n) => {
        const single = await estimateTaskCredits(model, { params: {} });
        const counted = await estimateTaskCredits(model, { params: {}, outputCount: n } as CountedInput);
        expect(counted, `${model} x${n}`).toBe(ceilToCreditCent(n * single));
        expect(counted, `${model} x${n}`).toBeGreaterThanOrEqual(n * MIN_TASK_CREDIT_COST);
      }),
      { numRuns: 200 },
    );
  });
});
