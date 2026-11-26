// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Payer } from "@provider/cost.js";
import type { ProviderConfig } from "@provider/config/schema.js";

/**
 * The top-up fee a charge on these keys carries: the upstream's `top_up_fee` on our keys, nothing on an account's own.
 * @param config - The provider configuration.
 * @param upstream - The upstream that charged.
 * @param owner - Whose keys paid.
 * @returns The fee as a fraction.
 */
export function feeOf(config: Pick<ProviderConfig, "upstreams">, upstream: string, owner: Payer): number {
  if (owner === "account") return 0;
  return config.upstreams[upstream]?.top_up_fee ?? 0;
}
