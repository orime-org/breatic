// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Decisions route — the role a join request's confirmation grants reaches the decision service unchanged.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as DecisionServiceModule from "@server/modules/decision/decision.service.js";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return coreMock(importOriginal);
});

vi.mock("@breatic/domain", async () => {
  const { domainMock } = await import("../helpers/mock-core.js");
  return domainMock();
});

vi.mock("@server/modules", async (importOriginal) => {
  const { serverModulesMock } = await import("../helpers/mock-core.js");
  return serverModulesMock(importOriginal);
});

const { respond } = vi.hoisted(() => ({ respond: vi.fn() }));
vi.mock("@server/modules/decision/decision.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof DecisionServiceModule>()),
  respond,
}));

import { createApp } from "../../app.js";

const AUTH = { Cookie: "breatic_session=valid-token", "Content-Type": "application/json" };

beforeEach(() => {
  vi.clearAllMocks();
  respond.mockResolvedValue({ outcome: "confirmed" });
});

describe("POST /decisions/respond", () => {
  it.each(["viewer", "commenter", "editor"] as const)("passes the %s grant to the decision service", async (role) => {
    const app = createApp();
    const res = await app.request("/api/v1/decisions/respond", {
      method: "POST",
      headers: { ...AUTH, Origin: "https://app.test" },
      body: JSON.stringify({ token: "tok", action: "confirm", role }),
    });

    expect(res.status).toBe(200);
    expect(respond).toHaveBeenCalledWith("tok", "user-1", "confirm", role);
  });

  it("refuses an owner grant", async () => {
    const app = createApp();
    const res = await app.request("/api/v1/decisions/respond", {
      method: "POST",
      headers: { ...AUTH, Origin: "https://app.test" },
      body: JSON.stringify({ token: "tok", action: "confirm", role: "owner" }),
    });

    expect(res.status).toBe(422);
    expect(respond).not.toHaveBeenCalled();
  });
});
