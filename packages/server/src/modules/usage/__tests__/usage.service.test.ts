// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Each usage answer is read in one snapshot. Its parts are sums of their own,
 * so a charge landing between two of them would leave a total that its
 * Projects and its people do not add up to.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { creditLotRepo } from "@breatic/domain";

/** The isolation of the transaction open right now, and the one each read ran in. */
let open: string | undefined;
const reads: [read: string, isolation: string | undefined][] = [];

/** The days each sum was asked for. */
const windows: creditLotRepo.UsageWindow[] = [];

/**
 * A read that notes the isolation it ran in.
 * @param name - What it is called in `reads`.
 * @param answer - What it answers.
 * @returns The read.
 */
function read<T>(name: string, answer: T): () => Promise<T> {
  return async () => {
    reads.push([name, open]);
    return answer;
  };
}

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../../../__tests__/helpers/mock-core.js");
  return {
    ...(await coreMock(importOriginal)),
    getStudioStorageQuota: read("quota", { adminUserId: "u-1", storageBytes: null }),
    assetRepo: { usageByStudio: read("studio", 3), usageByProject: read("projects", new Map([["p-1", 2]])), usageOutsideProjects: read("outside", 1) },
    db: {
      transaction: async (body: () => Promise<unknown>, config?: { isolationLevel?: string }) => {
        open = config?.isolationLevel ?? "default";
        try {
          return await body();
        } finally {
          open = undefined;
        }
      },
    },
  };
});

vi.mock("@breatic/domain", () => ({
  accountStorageUsage: read("account", 5),
  creditLotRepo: {
    sumConsumed: (_scope: unknown, window: creditLotRepo.UsageWindow, split: string) => {
      windows.push(window);
      return read(split, [{ key: null, consumed: "1.000000" }])();
    },
    // A day no clock here shows, so only the database can have said it.
    todayIn: async () => "2031-03-05",
  },
  projectRepo: { listNamesInStudio: read("names", []) },
  spendLimitRepo: { listPayers: read("payers", []) },
  studioRepo: { getPersonalIdentitiesByCreators: read("identities", new Map()) },
}));

const { getStudioStorage, getStudioCreditUsage, getProjectCreditUsage, consumedLast30Days } = await import("@server/modules/usage/usage.service.js");

describe("usage is read in one snapshot (U2)", () => {
  beforeEach(() => {
    reads.length = 0;
  });

  it.each([
    ["a Studio's storage", () => getStudioStorage("s-1"), ["account", "outside", "projects", "quota", "studio"]],
    ["a Studio's credits", () => getStudioCreditUsage("s-1", "30d"), ["actor", "day", "identities", "names", "payers", "project"]],
    ["a Project's credits", () => getProjectCreditUsage({ id: "p-1", studioId: "s-1" }, "30d"), ["actor", "day", "identities", "payers"]],
  ])("reads all of %s in it", async (_what, get, names) => {
    await get();
    expect(reads.sort()).toEqual(names.map((name) => [name, "repeatable read"]));
  });
});

describe("the user's today is the database's, which also says what day a run fell on", () => {
  // Node and PostgreSQL carry time zone tables of their own. When a country changes its clocks and only one knows,
  // a today worked out here can end a day before the runs of the last hour.
  it.each([
    ["a Studio's credits", () => getStudioCreditUsage("s-1", "30d", "America/Havana")],
    ["a Project's credits", () => getProjectCreditUsage({ id: "p-1", studioId: "s-1" }, "30d", "America/Havana")],
    ["the credits page's last 30 days", () => consumedLast30Days("s-1", "America/Havana")],
  ])("for %s", async (_what, get) => {
    windows.length = 0;
    await get();
    expect(new Set(windows.map((window) => JSON.stringify(window)))).toEqual(new Set([JSON.stringify({ from: "2031-02-04", until: "2031-03-05", timeZone: "America/Havana" })]));
  });
});
