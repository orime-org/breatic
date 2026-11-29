// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The provider a test of the product guide renders under. The guide states the eraser's seconds from its vendor's
 * provider rejects (inner#1306 execution design §11.5, inner#2048), which `provider()` reads, and a service entry builds
 * that provider at start; a test has no entry, so it builds one from the shipped configuration, with no keys.
 */
import { createProvider } from "@breatic/provider";

import { initProvider } from "@domain/provider/instance.js";
import { readProviderConfig } from "@domain/provider/provider-config-loader.js";

/**
 * Build this test's provider from the shipped configuration.
 * @throws {ProviderConfigError} When the shipped configuration does not validate.
 */
export function initGuideProvider(): void {
  initProvider(createProvider({ config: readProviderConfig(), keyOf: () => undefined, llmMaxRetries: 0, cleanText: (text) => text }));
}
