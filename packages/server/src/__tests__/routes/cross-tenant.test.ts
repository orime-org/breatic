// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Cross-tenant ownership enforcement tests.
 *
 * Verifies that client-supplied project_id / conversation_id are
 * checked against the authenticated user before any side effect runs.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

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

// A generation's admission asks the project service itself (`admitSceneGeneration` for a 3D generation).
vi.mock("@server/modules/project/project.service.js", async (importOriginal) => {
  const { mocks: shared } = await import("../helpers/mock-core.js");
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    assertAccess: (...args: unknown[]) => shared.projectService.assertAccess(...args),
  };
});

import { createApp } from "../../app.js";
import { ForbiddenError } from "@breatic/core";
import { mocks } from "../helpers/mock-core.js";

// The run-once routes need a key per press; the Redis double in mock-core
// answers every claim as a first press, so one key serves the whole file.
const AUTH = {
  Cookie: "breatic_session=valid-token",
  "Content-Type": "application/json",
  "Idempotency-Key": "test-press",
};
const PROJ_UUID = "11111111-1111-4111-8111-111111111111";
const SPACE_UUID = "33333333-3333-4333-9333-333333333333";
const CONV_UUID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  mocks.projectService.assertAccess.mockReset().mockResolvedValue(undefined);
  mocks.conversationService.assertAccess.mockReset().mockResolvedValue(undefined);
  mocks.taskService.create.mockReset().mockResolvedValue({ id: "t1", taskType: "image" });
  mocks.taskService.setJobId.mockReset();
  mocks.nodeHistoryService.listByNode.mockReset();
  mocks.attachmentService.listByConversation.mockReset().mockResolvedValue([]);
});

describe("POST /canvas/tasks — project_id ownership", () => {
  // The admission asks the caller's role on the Project itself (domain's `admitGenerationRequest`, whose suite pins
  // the 404 and 403); this route answers the refusal it hands back and writes nothing of its own.
  it("rejects with 403 when caller does not own the project", async () => {
    mocks.admitGenerationRequest.mockResolvedValue({ outcome: "refused", refusal: { reason: "no_access", error: new ForbiddenError("nope") }, failures: [] });
    const app = createApp();
    const res = await app.request("/api/v1/canvas/tasks", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        project_id: PROJ_UUID,
        space_id: SPACE_UUID,
        task_type: "image",
        params: { prompt: "hi", node_id: "n-1" },
        model: "test",
        mode: "append",
      }),
    });
    expect(res.status).toBe(403);
    expect(mocks.taskService.create).not.toHaveBeenCalled();
    expect(mocks.admitGenerationRequest).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", request: expect.objectContaining({ project_id: PROJ_UUID }) }));
  });
});

describe("GET /canvas/nodes/:nodeId/history — project_id ownership", () => {
  it("rejects with 403 when caller does not own the project", async () => {
    mocks.projectService.assertAccess.mockRejectedValue(new ForbiddenError("nope"));
    const app = createApp();
    const res = await app.request(
      `/api/v1/canvas/nodes/c0000000-0000-4000-8000-000000000003/history?project_id=${PROJ_UUID}`,
      { headers: AUTH },
    );
    expect(res.status).toBe(403);
    expect(mocks.nodeHistoryService.listByNode).not.toHaveBeenCalled();
  });
});

describe("POST /assets/upload-ticket — project ownership", () => {
  it("rejects with 403 for a project this caller may not write to", async () => {
    mocks.projectService.assertAccess.mockRejectedValue(new ForbiddenError("nope"));
    const app = createApp();
    const res = await app.request("/api/v1/assets/upload-ticket", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify({
        filename: "a.png",
        content_type: "image/png",
        project_id: PROJ_UUID,
        size: 1,
        client_hash: "a".repeat(64),
      }),
    });
    expect(res.status).toBe(403);
  });
});

describe("GET /chat/conversations/:id/attachments — conversation ownership", () => {
  it("rejects with 403 for unowned conversation", async () => {
    mocks.conversationService.assertAccess.mockRejectedValue(new ForbiddenError("nope"));
    const app = createApp();
    const res = await app.request(
      `/api/v1/chat/conversations/${CONV_UUID}/attachments`,
      { headers: AUTH },
    );
    expect(res.status).toBe(403);
    expect(mocks.attachmentService.listByConversation).not.toHaveBeenCalled();
  });
});
