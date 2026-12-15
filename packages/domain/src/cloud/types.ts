// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What domain needs from the cloud a deployment runs on (inner#2181).
 *
 * Each cloud this build installs is listed in `@domain/cloud/editions.js`
 * under its name; the deployment's `CLOUD_PROVIDER` picks one of them
 * (`deploymentCloud` in `@domain/credit/container-cost.js`).
 */

import type { ContainerUsage } from "@breatic/shared";
import type { ContainerPrices, ContainerSize } from "@domain/credit/container-cost.js";

/** One cloud's part of domain: how it bills a container run. */
export interface DomainCloud {
  /**
   * The cost of one container run in USD. A pure function of the run's
   * report, so every attempt that reads the same report charges the same number.
   * @param usage - The run's report.
   * @param size - The class's instance size.
   * @param prices - The published prices.
   * @returns The cost in USD.
   */
  containerCostUsd(usage: ContainerUsage, size: ContainerSize, prices: ContainerPrices): number;
  /**
   * Whether a run that reports no CPU reading is billed on an estimate (and
   * logged as such), rather than on what the cloud bills whatever the reading.
   */
  readonly estimatesMissingCpu: boolean;
}
