// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cloudflare's part of core (inner#2181): storage is R2, reached over its S3
 * API, and containers are Cloudflare Containers. R2's settings are part of
 * core's own schema, so this cloud adds none.
 */

import type { CoreCloud } from "@core/cloud/types.js";
import type { CoreConfig } from "@core/config/schema.js";
import type { S3CompatibleConfig } from "@core/infra/storage/s3.js";

/** Cloudflare. */
export const cloudflare: CoreCloud = {
  envShape: {},
  requiredSettings: [],
  /**
   * R2's connection settings, from `R2_*` and `UPLOAD_BASE_URL`.
   * @param config - The deployment's validated configuration.
   * @returns The bucket's configuration.
   * @throws {Error} Naming every empty R2 setting, in a fixed order.
   */
  storageConfig(config: CoreConfig): S3CompatibleConfig {
    const settings = {
      R2_BUCKET: config.R2_BUCKET,
      R2_ACCESS_KEY: config.R2_ACCESS_KEY,
      R2_SECRET_KEY: config.R2_SECRET_KEY,
      R2_S3_ENDPOINT: config.R2_S3_ENDPOINT,
      // R2 has no regional hostname to fall back on, and the API endpoint needs a
      // signature on every request — so without this every stored object would be
      // pinned to a URL no browser can fetch.
      UPLOAD_BASE_URL: config.UPLOAD_BASE_URL,
    };
    const missing = Object.keys(settings).filter((name) => !settings[name as keyof typeof settings]);
    if (missing.length > 0) throw new Error(`R2 storage requires ${missing.join(", ")}`);
    return {
      bucket: settings.R2_BUCKET,
      // R2 is a single region and the SDK still demands the field; "auto" is what
      // Cloudflare's own S3 API documentation uses.
      region: "auto",
      accessKeyId: settings.R2_ACCESS_KEY,
      secretAccessKey: settings.R2_SECRET_KEY,
      endpoint: settings.R2_S3_ENDPOINT,
      publicBaseUrl: settings.UPLOAD_BASE_URL,
    };
  },
  containerServicePrefix: "cloudflare-container",
};
