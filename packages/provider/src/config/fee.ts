// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ChargeTerms, Payer } from "@provider/cost.js";
import type { ProviderConfig, UpstreamDecl } from "@provider/config/schema.js";

/**
 * The terms a charge of one upstream on these keys is rated under: the upstream's `top_up_fee` on our keys, nothing on
 * an account's own.
 * @param upstream - The upstream that charged.
 * @param decl - Its declaration, when the configuration has one.
 * @param owner - Whose keys paid.
 * @returns The terms.
 */
export function termsOf(upstream: string, decl: Pick<UpstreamDecl, "top_up_fee"> | undefined, owner: Payer): ChargeTerms {
  return { upstream, owner, fee: owner === "account" ? 0 : decl?.top_up_fee ?? 0 };
}

/**
 * The top-up fee a charge on these keys carries: the upstream's `top_up_fee` on our keys, nothing on an account's own.
 * @param config - The provider configuration.
 * @param upstream - The upstream that charged.
 * @param owner - Whose keys paid.
 * @returns The fee as a fraction.
 */
export function feeOf(config: Pick<ProviderConfig, "upstreams">, upstream: string, owner: Payer): number {
  return termsOf(upstream, config.upstreams[upstream], owner).fee;
}
