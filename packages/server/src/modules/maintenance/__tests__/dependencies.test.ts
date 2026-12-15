// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether physical maintenance can run follows the deployment's own storage
 * settings (inner#2181): `R2_*` on Cloudflare, or whatever the installed
 * cloud's plug point names, as `storageConfigFromEnv` reads them.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({ readable: true }));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storageConfigFromEnv: () => {
    if (!storage.readable) throw new Error("storage requires its bucket setting");
    return { bucket: "assets", region: "region-1", accessKeyId: "id", secretAccessKey: "secret", publicBaseUrl: "https://assets.example" };
  },
}));

vi.mock("@server/config/maintenance.js", () => ({
  getMaintenanceConfig: () => ({ enabled: true, storageTimeoutMs: 1000 }),
}));

const { maintenanceAvailability } = await import("@server/modules/maintenance/dependencies.js");

afterEach(() => {
  storage.readable = true;
});

describe("maintenanceAvailability", () => {
  it("is configured when the deployment's storage settings are complete, with no R2 setting at all", () => {
    expect(maintenanceAvailability()).toEqual({ enabled: true, configured: true, available: true });
  });

  it("is not configured when the deployment's storage settings are incomplete", () => {
    storage.readable = false;
    expect(maintenanceAvailability()).toEqual({ enabled: true, configured: false, available: false });
  });
});
