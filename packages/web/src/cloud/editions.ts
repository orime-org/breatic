// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The clouds this build installs, by name (inner#2181). The public build
 * installs Cloudflare alone; another edition's build replaces this file.
 * `vite.config.mts` refuses a `CLOUD_PROVIDER` that is not listed here.
 */

import { cloudflare } from '@web/cloud/cloudflare';
import type { WebCloud } from '@web/cloud/types';

/** Every installed cloud, keyed by the `CLOUD_PROVIDER` value that selects it. */
export const installedClouds: Readonly<Record<string, WebCloud>> = { cloudflare };
