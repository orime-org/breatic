// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The status of each Agent, as the route sees it (#1394, inner#2250).
 *
 * `GET /chat/agent-status` answers the caller's own conversations in one project,
 * in three groups, and nobody else's. What the groups hold against real
 * Postgres and Redis is pinned in
 * `integration/agent-rail-status.integration.test.ts`, and the lease a run
 * holds in `integration/chat-agent-status.integration.test.ts`.
 *
 * A query `validate()` refuses is answered 422 (`packages/core/src/http/validate.ts`), as on
 * every other route.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(),
  generateText: vi.fn(),
  stepCountIs: vi.fn(),
}));

const { PROJECT_ID, statuses } = vi.hoisted(() => ({
  PROJECT_ID: "11111111-1111-4111-8111-111111111111",
  statuses: vi.fn(
    async (_userId: string, _projectId: string): Promise<{ running_ids: string[]; awaiting_ids: string[]; unread_ids: string[] }> => ({
      running_ids: [],
      awaiting_ids: [],
      unread_ids: [],
    }),
  ),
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
  const base = await serverModulesMock(importOriginal);
  return { ...base, conversationService: { ...base.conversationService, agentStatuses: statuses } };
});

import { createApp } from "../../app.js";

const AUTH = { Cookie: "breatic_session=valid-token", "Content-Type": "application/json" };
const SIGNED_IN_USER = "user-1";

/**
 * Ask for the Agents' statuses.
 * @param query - The query string, without the `?`.
 * @returns The response.
 */
function askRunning(query: string): Promise<Response> {
  return Promise.resolve(createApp().request(`/api/v1/chat/agent-status?${query}`, { headers: AUTH }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /chat/agent-status", () => {
  it("answers the three status groups of the signed-in user in the asked project", async () => {
    const groups = { running_ids: ["conv-a"], awaiting_ids: ["conv-b"], unread_ids: ["conv-c"] };
    statuses.mockResolvedValueOnce(groups);

    const res = await askRunning(`project_id=${PROJECT_ID}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: groups });
    expect(statuses).toHaveBeenCalledTimes(1);
    expect(statuses).toHaveBeenCalledWith(SIGNED_IN_USER, PROJECT_ID);
  });

  it("reads the caller's own conversations even when the query names another user", async () => {
    const res = await askRunning(`project_id=${PROJECT_ID}&user_id=33333333-3333-4333-8333-333333333333`);

    expect(res.status).toBe(200);
    expect(statuses).toHaveBeenCalledWith(SIGNED_IN_USER, PROJECT_ID);
  });

  it("refuses a request with no project_id, without reading anything", async () => {
    const res = await askRunning("");

    expect(res.status).toBe(422);
    expect(statuses).not.toHaveBeenCalled();
  });

  it("refuses a project_id that is not a uuid, without reading anything", async () => {
    const res = await askRunning("project_id=not-a-uuid");

    expect(res.status).toBe(422);
    expect(statuses).not.toHaveBeenCalled();
  });

  it("answers 500 when the statuses cannot be read", async () => {
    statuses.mockRejectedValueOnce(new Error("redis unavailable"));

    const res = await askRunning(`project_id=${PROJECT_ID}`);

    expect(res.status).toBe(500);
  });
});
