// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The storage gate's verdict (#89): an account with no ceiling to compare against (enterprise without an agreement)
 * is never measured, and an account at its ceiling is full.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as core from "@breatic/core";

const calls = vi.hoisted(() => ({ quota: vi.fn(), usage: vi.fn() }));

vi.mock("@breatic/core", async (original) => ({ ...(await original<typeof core>()), getStudioStorageQuota: calls.quota }));
vi.mock("@domain/asset/asset.repo.js", () => ({ usageByStudios: calls.usage }));
vi.mock("@domain/studio/studio.repo.js", () => ({
  getPersonalByCreator: async () => ({ id: "personal-1" }),
  listTeamStudioIdsAdministeredBy: async () => ["team-1"],
}));

import { studioStorageFull } from "@domain/asset/storage-full.js";

beforeEach(() => {
  calls.quota.mockReset();
  calls.usage.mockReset();
});

describe("studioStorageFull", () => {
  it("does not measure an account it has no ceiling to compare against (enterprise without an agreement)", async () => {
    calls.quota.mockResolvedValue({ adminUserId: "admin-1", storageBytes: null, enterprise: true });
    expect(await studioStorageFull("team-1")).toBeNull();
    expect(calls.usage).not.toHaveBeenCalled();
  });

  it("sums the admin's whole account and calls it full at the ceiling", async () => {
    calls.quota.mockResolvedValue({ adminUserId: "admin-1", storageBytes: 100, enterprise: false });
    calls.usage.mockResolvedValue(100);
    expect(await studioStorageFull("team-1")).toEqual({ studioId: "team-1", adminUserId: "admin-1", enterprise: false, storageBytes: 100, usedBytes: 100 });
    expect(calls.usage).toHaveBeenCalledWith(["personal-1", "team-1"]);
  });
});
