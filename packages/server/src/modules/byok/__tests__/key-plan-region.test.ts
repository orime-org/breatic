// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The key plan tells the panels whether the request reading it comes from mainland China (inner#2429), so a press with
 * relaxed moderation on is stopped there with the same sentence the server refuses it with.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  inMainland: vi.fn(),
  findOwnerStudioId: vi.fn(),
  hasActiveAgreement: vi.fn(),
  studioKeyPlan: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestInMainlandChina: h.inMainland,
  projectsRepo: { findOwnerStudioId: h.findOwnerStudioId },
  hasActiveAgreement: h.hasActiveAgreement,
}));
vi.mock("@breatic/domain", () => ({
  choiceHolds: vi.fn(),
  provider: () => ({ config: { upstreams: {} } }),
  studioKeyPlan: h.studioKeyPlan,
}));
vi.mock("@server/modules/project/project.service.js", () => ({ assertAccess: vi.fn(async () => undefined) }));

import { readKeyPlan } from "@server/modules/byok/byok.service.js";

beforeEach(() => {
  vi.clearAllMocks();
  h.findOwnerStudioId.mockResolvedValue("s1");
  h.hasActiveAgreement.mockResolvedValue(true);
  h.studioKeyPlan.mockResolvedValue(null);
});

describe("the key plan's region", () => {
  it.each([true, false])("says inMainlandChina is %s as the request's region says", async (inMainland) => {
    h.inMainland.mockReturnValue(inMainland);
    const plan = await readKeyPlan("p1", "u1");
    expect(plan.inMainlandChina).toBe(inMainland);
  });

  it("says it on a Project whose Studio is gone, too", async () => {
    h.findOwnerStudioId.mockResolvedValue(undefined);
    h.inMainland.mockReturnValue(true);
    expect((await readKeyPlan("p1", "u1")).inMainlandChina).toBe(true);
  });
});
