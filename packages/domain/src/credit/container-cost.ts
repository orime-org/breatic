// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What one container run cost (inner#888 §9), by the billing rule of the
 * cloud the deployment runs on (inner#2181). A pure function of the job's
 * report, so every attempt that reads the same report charges the same number.
 */

import { env } from "@breatic/core";
import type { ContainerUsage } from "@breatic/shared";
import { installedClouds } from "@domain/cloud/editions.js";
import type { DomainCloud } from "@domain/cloud/types.js";

/** The size of the instance type a container class runs on. */
export interface ContainerSize {
  vcpu: number;
  memory_gib: number;
  disk_gb: number;
}

/** Published per-second prices. */
export interface ContainerPrices {
  vcpu_second_usd: number;
  memory_gib_second_usd: number;
  disk_gb_second_usd: number;
}

/**
 * The installed cloud the deployment's `CLOUD_PROVIDER` names.
 * @returns Its part of domain.
 * @throws {Error} When this build of domain does not install that cloud; core refuses such a deployment at startup.
 */
export function deploymentCloud(): DomainCloud {
  const name = env.CLOUD_PROVIDER;
  const cloud = Object.hasOwn(installedClouds, name) ? installedClouds[name] : undefined;
  if (cloud === undefined) throw new Error(`CLOUD_PROVIDER=${name} is not installed in this build of @breatic/domain`);
  return cloud;
}

/**
 * The cost of one run in USD on the deployment's cloud.
 * @param usage - The run's report.
 * @param size - The class's instance size.
 * @param prices - The published prices.
 * @returns The cost in USD.
 * @throws {Error} When the deployment's cloud is not installed.
 */
export function containerCostUsd(usage: ContainerUsage, size: ContainerSize, prices: ContainerPrices): number {
  return deploymentCloud().containerCostUsd(usage, size, prices);
}
