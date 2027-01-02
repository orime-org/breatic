// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The server keeps a user's conversations paused at a read of Spaces under the key core gives (inner#2522, design
 * 3.4): resuming new generation lists every such set through core, so a key spelled here a second time would leave
 * the sets it writes unannounced the moment the two spellings drift.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { redis } = vi.hoisted(() => ({
  redis: { sadd: vi.fn(async () => 1), srem: vi.fn(async () => 1) },
}));

vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getRedis: () => redis,
    chatAwaitingReadKey: (userId: string, projectId: string) => `core-given:${userId}:${projectId}`,
  };
});

import { markAwaitingRead } from "@server/modules/conversation/running-turns.service.js";

beforeEach(() => {
  redis.sadd.mockClear();
  redis.srem.mockClear();
});

describe("markAwaitingRead", () => {
  it("adds the conversation to the set under core's chatAwaitingReadKey", async () => {
    await markAwaitingRead({ userId: "u-1", projectId: "p-1", conversationId: "c-1" }, true);
    expect(redis.sadd).toHaveBeenCalledWith("core-given:u-1:p-1", "c-1");
  });

  it("takes the conversation off the set under core's chatAwaitingReadKey", async () => {
    await markAwaitingRead({ userId: "u-1", projectId: "p-1", conversationId: "c-1" }, false);
    expect(redis.srem).toHaveBeenCalledWith("core-given:u-1:p-1", "c-1");
  });
});
