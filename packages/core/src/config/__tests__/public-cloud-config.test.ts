// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * On Cloudflare the mini-tool and storage loaders answer exactly what
 * `config/mini-tools.yaml` and `config/storage.yaml` parse to, with main's
 * prices and classes (inner#2181, design 4.15.1 config row). What only the
 * public tree holds is in `public-cloud-config.public-edition.test.ts`.
 *
 * The expected values are main's, written out here rather than read from main.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MONOREPO_ROOT } from "@core/config/env.js";
import { getMiniToolsConfig, miniToolsConfigSchema } from "@core/config/mini-tools.js";
import { getStorageConfig, storageConfigSchema } from "@core/config/storage.js";

/** main `config/mini-tools.yaml` `prices`. */
const MAIN_PRICES = {
  vcpu_second_usd: 0.00002,
  memory_gib_second_usd: 0.0000025,
  disk_gb_second_usd: 0.00000007,
};

/** main `config/mini-tools.yaml` `classes`. */
const MAIN_CLASSES = {
  MediaContainer: { instance_type: "basic", vcpu: 0.25, memory_gib: 1, disk_gb: 4 },
  MiniToolContainerStd1: { instance_type: "standard-1", vcpu: 0.5, memory_gib: 4, disk_gb: 8 },
  MiniToolContainerStd4: { instance_type: "standard-4", vcpu: 4, memory_gib: 12, disk_gb: 20 },
  MiniToolContainerGl: {
    instance_type: "standard-4",
    vcpu: 4,
    memory_gib: 12,
    disk_gb: 20,
    render_pixels_per_second: 248000000,
  },
  WebReaderContainer: { instance_type: "standard-2", vcpu: 1, memory_gib: 6, disk_gb: 12 },
};

/**
 * Parse one public config file.
 * @param file - The file name inside `config/`.
 * @returns The parsed YAML.
 */
function readPublicConfig(file: string): Record<string, unknown> {
  return parse(readFileSync(resolve(MONOREPO_ROOT, "config", file), "utf-8")) as Record<string, unknown>;
}

describe("cloudflare cloud configuration", () => {
  it("PS-27 on cloudflare the loaders answer the main files, parsed and validated", () => {
    expect(getMiniToolsConfig()).toEqual(miniToolsConfigSchema.parse(readPublicConfig("mini-tools.yaml")));
    expect(getStorageConfig()).toEqual(storageConfigSchema.parse(readPublicConfig("storage.yaml")));
    expect(getMiniToolsConfig().prices).toEqual(MAIN_PRICES);
    expect(getMiniToolsConfig().classes).toEqual(MAIN_CLASSES);
  });
});
