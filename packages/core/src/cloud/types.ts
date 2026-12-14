// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What core needs from the cloud a deployment runs on (inner#2181).
 *
 * Each cloud this build installs is listed in `@core/cloud/editions.js` under
 * its name; `CLOUD_PROVIDER` picks one of them, and core reaches everything
 * cloud-specific through it.
 */

import type { z } from "zod";
import type { CoreConfig } from "@core/config/schema.js";
import type { S3CompatibleConfig } from "@core/infra/storage/s3.js";

/** The name of a cloud this build installs, the deployment's `CLOUD_PROVIDER`. */
export type CloudProvider = string;

/** One cloud's part of core. */
export interface CoreCloud {
  /** The settings this cloud adds to the deployment's environment, merged into core's schema. */
  readonly envShape: z.core.$ZodShape;
  /** The names in `envShape` a deployment on this cloud cannot start without; blank counts as missing. */
  readonly requiredSettings: readonly string[];
  /**
   * The object store's connection settings.
   * @param config - The deployment's validated configuration, this cloud's settings included.
   * @returns Where the bucket is and how to reach it.
   * @throws {Error} Naming every storage setting that is empty, when any is.
   */
  storageConfig(config: CoreConfig & Readonly<Record<string, unknown>>): S3CompatibleConfig;
  /** What a container run's usage row `service` starts with on this cloud. */
  readonly containerServicePrefix: string;
}
