// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What only the public tree holds (inner#2181, design 4.15.1 config row,
 * 4.15.7 #15): `config/mini-tools.yaml` and `config/storage.yaml` hold one set
 * of values again, as on main, with no per-cloud sections and no section of
 * another cloud, and `config/` has no per-cloud override file.
 *
 * The expected values are main's, written out here rather than read from main.
 */

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MONOREPO_ROOT } from "@core/config/env.js";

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

/** main `config/storage.yaml`, parsed. */
const MAIN_STORAGE = {
  upload: {
    max_upload_bytes: 2147483648,
    client_max_attempts: 3,
    client_retry_base_delay_ms: 1000,
    upload_idle_timeout_seconds: 60,
  },
  download: { archive_part_bytes: 2147483648 },
  ingest: { part_size_bytes: 8388608, ticket_expires_seconds: 300, upright_jpeg_quality: 90 },
  transfer: {
    route_max_bytes: {
      chat_message: 25165824,
      canvas_paste: 25165824,
      node_history_snapshot: 25165824,
      document_version_save: 25165824,
      local_tool_call: 25165824,
    },
    reference_ttl_seconds: 3600,
    read_lock_seconds: 60,
    read_lock_wait_seconds: 10,
    read_lock_retry_ms: 100,
  },
  quota: { notice_window_seconds: 86400 },
};

/**
 * Parse one public config file.
 * @param file - The file name inside `config/`.
 * @returns The parsed YAML.
 */
function readPublicConfig(file: string): Record<string, unknown> {
  return parse(readFileSync(resolve(MONOREPO_ROOT, "config", file), "utf-8")) as Record<string, unknown>;
}

/**
 * Every leaf path of a parsed value with the leaf it holds.
 * @param value - The value to walk.
 * @param prefix - The path walked so far.
 * @returns Each leaf's key path and value.
 */
function leaves(value: unknown, prefix: string[] = []): [string[], unknown][] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [[prefix, value]];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, [...prefix, key]));
}

/**
 * The value at a key path.
 * @param value - Where to start.
 * @param path - The keys to follow.
 * @returns The value found, or undefined when the path is absent.
 */
function at(value: unknown, path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

describe("public cloud configuration: no cloud but cloudflare is configured", () => {
  it("PS-27 the public config directory holds no per-cloud override file", () => {
    const overrideFiles = readdirSync(resolve(MONOREPO_ROOT, "config")).filter((file) => /^[^.]+\.[^.]+\.yaml$/.test(file));
    expect(overrideFiles).toEqual([]);
  });

  it("PS-31 mini-tools.yaml and storage.yaml carry one set of values, as on main", () => {
    const miniTools = readPublicConfig("mini-tools.yaml");
    const storage = readPublicConfig("storage.yaml");

    expect(Object.keys(miniTools.prices as object).sort()).toEqual(Object.keys(MAIN_PRICES).sort());
    expect(miniTools.prices).toEqual(MAIN_PRICES);
    expect(Object.keys(miniTools.classes as object).sort()).toEqual(Object.keys(MAIN_CLASSES).sort());
    expect(miniTools.classes).toEqual(MAIN_CLASSES);

    expect(Object.keys(storage).sort()).toEqual(Object.keys(MAIN_STORAGE).sort());
    for (const [path, value] of leaves(MAIN_STORAGE)) {
      expect(at(storage, path), path.join(".")).toEqual(value);
    }
  });
});
