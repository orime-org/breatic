// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `ObjectStore` contract on the Cloudflare branch (inner#2181 design 4.2,
 * 4.3; test spec section 2, layer `mf`): the R2 binding wrapped by
 * `platform/cloudflare/`, in real workerd.
 */

import { env } from "cloudflare:test";

import { cloudflareObjectStore } from "@ingest/platform/cloudflare/object-store.js";
import { objectStoreContract } from "./contracts/object-store-contract.js";

objectStoreContract("Cloudflare (R2)", async () => ({
  store: cloudflareObjectStore(env.BUCKET),
  keepsSuppliedSha256: true,
}));
