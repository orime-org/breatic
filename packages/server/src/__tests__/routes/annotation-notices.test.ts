// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Annotation notices route — whoever may write annotations may ask for their notices (inner#2291 design §5): a
 * commenter passes, a viewer does not. The role ladder is pinned to the four-role ranks, so the gate is judged
 * against the ladder the product ships rather than whatever the built shared package holds.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as SharedModule from "@breatic/shared";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tool: (c: Record<string, unknown>) => c,
  streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn(),
}));

vi.mock("@breatic/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  ROLE_RANK: { viewer: 1, commenter: 2, editor: 3, owner: 4 },
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return coreMock(importOriginal);
});

vi.mock("@breatic/domain", async () => {
  const { domainMock } = await import("../helpers/mock-core.js");
  return domainMock();
});

const { createAnnotationNotices } = vi.hoisted(() => ({ createAnnotationNotices: vi.fn() }));
vi.mock("@server/modules", async (importOriginal) => {
  const { serverModulesMock } = await import("../helpers/mock-core.js");
  return { ...(await serverModulesMock(importOriginal)), annotationNoticeService: { createAnnotationNotices } };
});

import { createApp } from "../../app.js";
import { mocks } from "../helpers/mock-core.js";

const AUTH = { Cookie: "breatic_session=valid-token", "Content-Type": "application/json" };
const PID = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-9222-222222222222";

/**
 * Post one notice request as the current mocked role.
 * @returns The response.
 */
async function ask(): Promise<Response> {
  return createApp().request(`/api/v1/projects/${PID}/annotation-notices`, {
    method: "POST",
    headers: { ...AUTH, Origin: "https://app.test" },
    body: JSON.stringify({
      mentions: [OWNER],
      replies: [],
      space: { id: "33333333-3333-4333-8333-333333333333", name: "Script", type: "document" },
      target: { surface: "document", threadId: "t1" },
      excerpt: "please look",
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  createAnnotationNotices.mockResolvedValue(1);
});

describe("POST /projects/:pid/annotation-notices", () => {
  it("accepts a commenter", async () => {
    mocks.projectAuthService.loadProjectRole.mockResolvedValue("commenter");
    const res = await ask();
    expect(res.status).toBe(202);
    expect(createAnnotationNotices).toHaveBeenCalledTimes(1);
  });

  it("refuses a viewer", async () => {
    mocks.projectAuthService.loadProjectRole.mockResolvedValue("viewer");
    const res = await ask();
    expect(res.status).toBe(403);
    expect(createAnnotationNotices).not.toHaveBeenCalled();
  });
});
