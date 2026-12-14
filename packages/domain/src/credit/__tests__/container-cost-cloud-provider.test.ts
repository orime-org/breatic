// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a container run costs on a Cloudflare deployment (inner#2181 design
 * 4.7.6; test spec CO-06). Cloudflare is billed exactly as on main, whether
 * or not a caller still names the cloud: `containerCostUsd` takes the
 * deployment's cloud from `CLOUD_PROVIDER` and ignores any extra argument.
 */

import { describe, expect, it } from "vitest";

import * as costModule from "@domain/credit/container-cost.js";
import type { ContainerPrices, ContainerSize } from "@domain/credit/container-cost.js";

/** A run's report. */
type Usage = { wallMs: number; cpuUsec: number | null };

/** The cost function, called as callers before the plug point named the cloud. */
const costOn: (usage: Usage, size: ContainerSize, prices: ContainerPrices, cloud?: "cloudflare") => number = Reflect.get(costModule, "containerCostUsd");

/** `MiniToolContainerStd1` at its Cloudflare size and today's Cloudflare prices. */
const CLOUDFLARE_STD1: ContainerSize = { vcpu: 0.5, memory_gib: 4, disk_gb: 8 };
const CLOUDFLARE_PRICES: ContainerPrices = { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 };

describe("containerCostUsd on Cloudflare", () => {
  it("CO-06: bills exactly as today, with the cloud named or left out", () => {
    const expected = 100 * (4 * 0.0000025 + 8 * 0.00000007) + 30 * 0.00002;
    const usage = { wallMs: 100_000, cpuUsec: 30_000_000 };
    expect(costOn(usage, CLOUDFLARE_STD1, CLOUDFLARE_PRICES, "cloudflare")).toBeCloseTo(expected, 12);
    expect(costOn(usage, CLOUDFLARE_STD1, CLOUDFLARE_PRICES)).toBeCloseTo(expected, 12);
  });
});
