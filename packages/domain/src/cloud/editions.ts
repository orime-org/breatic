// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The clouds this build installs, by name (inner#2181). The public build
 * installs Cloudflare alone; another edition's build replaces this file.
 */

import { cloudflare } from "@domain/cloud/cloudflare.js";
import type { DomainCloud } from "@domain/cloud/types.js";

/** Every installed cloud, keyed by the `CLOUD_PROVIDER` value that selects it. */
export const installedClouds: Readonly<Record<string, DomainCloud>> = { cloudflare };
