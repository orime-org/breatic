// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { catalog, resolvedParams, shipped } from "../../../config/__tests__/shipped.js";
import { priceUsd } from "../../../pricing/evaluate.js";
import { buildBody } from "../../body.js";

/**
 * The WaveSpeed binding of a model.
 * @param model - The model.
 * @returns The binding.
 * @throws {Error} When the model has no WaveSpeed binding.
 */
function wavespeedOf(model: string): NonNullable<ReturnType<typeof shipped>["media"]["models"][string]>["upstreams"][number] {
  const binding = shipped().media.models[model]?.upstreams.find((b) => b.upstream === "wavespeed");
  if (!binding) throw new Error(`${model} has no WaveSpeed binding`);
  return binding;
}

/**
 * The WaveSpeed body a run of this model sends, its params resolved as the application resolves them.
 * @param model - The model.
 * @param given - The run's params.
 * @param prompt - The run's prompt.
 * @returns The body.
 * @throws {Error} When the model is not in the catalog or has no WaveSpeed binding.
 */
export function bodyOf(model: string, given: Record<string, unknown>, prompt = "a cat"): Record<string, unknown> {
  const entry = catalog().models.find((m) => m.name === model);
  if (!entry) throw new Error(`${model} has no catalog entry`);
  return buildBody(wavespeedOf(model), { params: resolvedParams(entry, given), prompt });
}

/**
 * What the WaveSpeed binding charges for a run, in USD after its discount.
 * @param model - The model.
 * @param given - The run's params.
 * @param durations - The clip lengths of each upstream field, in seconds.
 * @returns The charge.
 * @throws {Error} When the model is not in the catalog or has no WaveSpeed binding.
 */
export async function chargeOf(model: string, given: Record<string, unknown>, durations: Record<string, number[]> = {}): Promise<number> {
  const pricing = wavespeedOf(model).pricing as { base_price: number; formula: string; discount_rate: number };
  return priceUsd({ basePrice: pricing.base_price, formula: pricing.formula, discountRate: pricing.discount_rate }, bodyOf(model, given), durations);
}
