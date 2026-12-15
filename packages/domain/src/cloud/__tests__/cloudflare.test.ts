// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Cloudflare part of the domain cloud plug point (inner#2181 design
 * 4.15.1, domain row; test spec PS-16, P1 and P2).
 *
 * The Cloudflare implementation in `src/cloud/cloudflare.ts` carries the
 * billing rule of one container run (usage, class size and prices in, USD
 * out), which must give exactly the number main's `containerCostUsd` gives:
 * credit deduction is a critical path, so P1 and P2 compare against an oracle
 * copied from main's `domain/src/credit/container-cost.ts:35-42`, with
 * `Object.is`, not an approximate match.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { cloudflare } from "@domain/cloud/cloudflare.js";
import { creditsForUsd } from "@domain/credit/usage-cost.js";

/** A run's report. */
type Usage = { wallMs: number; cpuUsec: number | null };
/** A class's instance size. */
type Size = { vcpu: number; memory_gib: number; disk_gb: number };
/** Published per-second prices. */
type Prices = { vcpu_second_usd: number; memory_gib_second_usd: number; disk_gb_second_usd: number };

/**
 * Main's `containerCostUsd` (`domain/src/credit/container-cost.ts:35-42`), copied line for line in the same order of
 * operations: without a CPU reading the class's full vCPU is billed for the wall time, and the disk is billed in full.
 * @param usage - The run's report.
 * @param size - The class's instance size.
 * @param prices - The published prices.
 * @returns The cost in USD.
 */
function mainContainerCostUsd(usage: Usage, size: Size, prices: Prices): number {
  const wallSeconds = usage.wallMs / 1000;
  const cpuSeconds = usage.cpuUsec === null ? wallSeconds * size.vcpu : usage.cpuUsec / 1_000_000;
  return (
    wallSeconds * (size.memory_gib * prices.memory_gib_second_usd + size.disk_gb * prices.disk_gb_second_usd) +
    cpuSeconds * prices.vcpu_second_usd
  );
}

/** Main's Cloudflare prices (`config/mini-tools.yaml:237-240`). */
const PRICES: Prices = { vcpu_second_usd: 0.00002, memory_gib_second_usd: 0.0000025, disk_gb_second_usd: 0.00000007 };
/** `MiniToolContainerStd1` on Cloudflare. */
const STD1: Size = { vcpu: 0.5, memory_gib: 4, disk_gb: 8 };

/** A report as P1 draws it: up to the two-hour task cap, CPU absent or up to four cores' worth of the wall time. */
const usageArb = fc.integer({ min: 0, max: 7_200_000 }).chain((wallMs) =>
  fc.record({ wallMs: fc.constant(wallMs), cpuUsec: fc.option(fc.integer({ min: 0, max: wallMs * 4000 }), { nil: null }) }),
);
const sizeDouble = fc.double({ min: 0, max: 64, noNaN: true });
const sizeArb = fc.record({ vcpu: sizeDouble, memory_gib: sizeDouble, disk_gb: sizeDouble });
const priceDouble = fc.double({ min: 0, max: 0.001, noNaN: true });
const pricesArb = fc.record({ vcpu_second_usd: priceDouble, memory_gib_second_usd: priceDouble, disk_gb_second_usd: priceDouble });

describe("the Cloudflare container billing rule through the domain plug point", () => {
  it("PS-16 bills main's three worked examples: measured CPU, missing CPU, and a disk under 0.5 GB billed in full", () => {
    const measured = { wallMs: 10_000, cpuUsec: 2_000_000 };
    const missing = { wallMs: 10_000, cpuUsec: null };
    const smallDisk = { ...STD1, disk_gb: 0.4 };

    const first = cloudflare.containerCostUsd(measured, STD1, PRICES);
    const second = cloudflare.containerCostUsd(missing, STD1, PRICES);
    const third = cloudflare.containerCostUsd(measured, smallDisk, PRICES);

    expect(first).toBeCloseTo(0.0001456, 15);
    expect(second).toBeCloseTo(0.0002056, 15);
    // 10 x (4 x 0.0000025 + 0.4 x 0.00000007) + 2 x 0.00002: the whole 0.4 GB, no free 0.5 GB taken off.
    expect(third).toBeCloseTo(0.00014028, 15);
    expect(Object.is(first, mainContainerCostUsd(measured, STD1, PRICES))).toBe(true);
    expect(Object.is(second, mainContainerCostUsd(missing, STD1, PRICES))).toBe(true);
    expect(Object.is(third, mainContainerCostUsd(measured, smallDisk, PRICES))).toBe(true);
  });

  it("P1 (property) gives exactly the number main's containerCostUsd gives", () => {
    fc.assert(
      fc.property(usageArb, sizeArb, pricesArb, (usage, size, prices) => {
        expect(Object.is(cloudflare.containerCostUsd(usage, size, prices), mainContainerCostUsd(usage, size, prices))).toBe(true);
      }),
    );
  });

  it("P2 (property) turns into exactly the credits main's cost turns into", () => {
    fc.assert(
      fc.property(usageArb, sizeArb, pricesArb, fc.double({ min: 0.001, max: 1000, noNaN: true }), (usage, size, prices, multiplier) => {
        expect(creditsForUsd(cloudflare.containerCostUsd(usage, size, prices), multiplier)).toBe(
          creditsForUsd(mainContainerCostUsd(usage, size, prices), multiplier),
        );
      }),
    );
  });
});
