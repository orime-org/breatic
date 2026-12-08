// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * This process's provider for a suite that drives the app `createApp` builds, which the service entry would otherwise
 * build at start (inner#1743): the shipped configuration, with every reseller's key set, so every model is servable and
 * priced as on a deployment that configured them all. The exclusive gateway's key stays unset (inner#2339): holding it,
 * the gateway would take every call, leave each run unpriced until its published prices were read, and send that read
 * to the production gateway. A suite whose run would reach an upstream stubs `ai` or the worker's transport; the key
 * reaches no network.
 */

import { createProvider } from "@breatic/provider";
import { initProvider, readProviderConfig } from "@breatic/domain";

/** The key every upstream is given. */
const SUITE_KEY = "integration-suite-key";

/**
 * Build this process's provider from the shipped configuration, every upstream's key set but the exclusive gateway's.
 * @throws {ProviderConfigError} When the shipped configuration does not validate.
 */
export function initConfiguredProvider(): void {
  const config = readProviderConfig();
  const gatewayKeys = new Set(Object.values(config.upstreams).filter((upstream) => upstream.exclusive === true).map((upstream) => upstream.key_env));
  initProvider(createProvider({ config, keyOf: (name) => (gatewayKeys.has(name) ? undefined : SUITE_KEY), llmMaxRetries: 0, cleanText: (text) => text }));
}
