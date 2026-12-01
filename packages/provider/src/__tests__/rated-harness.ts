// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import fc from "fast-check";
import { expect } from "vitest";
import type { Cost } from "../cost.js";

/** The top-up fee each upstream's credits carry in a test's configuration; an upstream left out carries none. */
export type Fees = Readonly<Record<string, number>>;

/** A fee an upstream may declare: none, OpenRouter's Standard 5.5%, and one large enough that a second multiplication shows. */
export const feeArb = fc.constantFrom(0, 0.055, 0.5);

/**
 * A configuration's upstreams with each one's fee declared as `top_up_fee`.
 * @param upstreams - The upstream declarations.
 * @param fees - The fees.
 * @returns The declarations, each with its fee when it has one.
 */
export function withFees<T extends Record<string, object>>(upstreams: T, fees: Fees): T {
  return Object.fromEntries(Object.entries(upstreams).map(([name, decl]) => [name, fees[name] === undefined ? decl : { ...decl, top_up_fee: fees[name] }])) as T;
}

/**
 * Hold one cost the caller was handed to how a charge becomes a Cost, and give back what the upstream charged: a known
 * cost on our keys from an upstream with a fee is the raw amount times one plus the fee and keeps the raw amount as
 * `upstreamUsd`; any other known cost is the raw amount, with no `upstreamUsd`. The payer is read from the cost's
 * marking, which the properties hold to the keys they ran on.
 * @param cost - The cost.
 * @param fees - The fees the configuration declared.
 * @returns The raw amount of a known cost; undefined for any other.
 */
export function rawCharged(cost: Cost, fees: Fees): number | undefined {
  if (cost.state !== "known") return undefined;
  expect(cost.upstream, "a known cost names the upstream that charged it").toBeDefined();
  const fee = cost.payer === "account" ? 0 : fees[cost.upstream!] ?? 0;
  if (fee === 0) {
    expect(cost.upstreamUsd, "no fee: the amount is the upstream's").toBeUndefined();
    return cost.usd;
  }
  expect(cost.upstreamUsd, "a fee keeps the upstream's own amount").toBeDefined();
  expect(cost.usd, "the fee is applied once").toBe(cost.upstreamUsd! * (1 + fee));
  return cost.upstreamUsd;
}
