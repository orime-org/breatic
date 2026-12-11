// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";
import { feeOf } from "../fee.js";
import { parseProviderConfig, type ProviderConfigInput } from "../schema.js";
import { shipped } from "./shipped.js";

/**
 * The shipped configuration with one upstream's declaration replaced.
 * @param name - The upstream.
 * @param change - The fields to set on it.
 * @returns The configuration input.
 */
function withUpstream(name: string, change: Record<string, unknown>): ProviderConfigInput {
  const input = shipped();
  return { ...input, upstreams: { ...input.upstreams, [name]: { ...input.upstreams[name]!, ...change } } };
}

describe("the top-up fee an upstream's credits carry", () => {
  it("ships OpenRouter's Standard top-up fee of 5.5%", () => {
    const config = parseProviderConfig(shipped());
    expect(feeOf(config, "openrouter", "deployment")).toBe(0.055);
  });

  it("is nothing on an upstream that declares none", () => {
    const config = parseProviderConfig(shipped());
    for (const upstream of ["wavespeed", "anthropic", "google", "openai", "deepseek"]) expect(feeOf(config, upstream, "deployment"), upstream).toBe(0);
  });

  it("is nothing on an account's own key, which never buys our credits", () => {
    const config = parseProviderConfig(shipped());
    expect(feeOf(config, "openrouter", "account")).toBe(0);
  });

  it("is nothing for an upstream the configuration does not declare", () => {
    const config = parseProviderConfig(shipped());
    expect(feeOf(config, "nowhere", "deployment")).toBe(0);
  });

  it.each([-0.01, 1, 1.5])("refuses a fee of %s at load", (fee) => {
    expect(() => parseProviderConfig(withUpstream("openrouter", { top_up_fee: fee }))).toThrow(/top_up_fee/);
  });
});
