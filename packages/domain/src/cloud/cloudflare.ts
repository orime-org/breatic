// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cloudflare's part of domain (inner#888 §9, inner#2181): a container run
 * costs memory and disk for the wall time Cloudflare bills the instance for,
 * and CPU for the time the container measured itself using.
 */

import type { ContainerUsage } from "@breatic/shared";
import type { DomainCloud } from "@domain/cloud/types.js";
import type { ContainerPrices, ContainerSize } from "@domain/credit/container-cost.js";

/** Cloudflare. */
export const cloudflare: DomainCloud = {
  /**
   * The cost of one run in USD. Without a CPU reading the class's full vCPU is
   * billed for the wall time, which is the most the instance can have used.
   * @param usage - The run's report.
   * @param size - The class's instance size.
   * @param prices - The published prices.
   * @returns The cost in USD.
   */
  containerCostUsd(usage: ContainerUsage, size: ContainerSize, prices: ContainerPrices): number {
    const wallSeconds = usage.wallMs / 1000;
    const cpuSeconds = usage.cpuUsec === null ? wallSeconds * size.vcpu : usage.cpuUsec / 1_000_000;
    return (
      wallSeconds * (size.memory_gib * prices.memory_gib_second_usd + size.disk_gb * prices.disk_gb_second_usd) +
      cpuSeconds * prices.vcpu_second_usd
    );
  },
  // A missing reading is billed at the full vCPU, an estimate worth an alert.
  estimatesMissingCpu: true,
};
