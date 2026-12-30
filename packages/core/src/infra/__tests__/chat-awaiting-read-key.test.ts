// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The key of a user's conversations paused at a read of Spaces, in one project (inner#2258, inner#2522 design 3.4).
 *
 * The server's running-turns service writes these sets and the generation admission resume reads all of them, so
 * core gives the key once. The spelling is pinned to what the server kept before, so sets already in Redis stay found.
 */
import { describe, expect, it } from "vitest";
import { chatAwaitingReadKey, env } from "@core/index.js";

describe("chatAwaitingReadKey", () => {
  it("is the deployment prefix, the server namespace, and the user and project", () => {
    expect(chatAwaitingReadKey("u-1", "p-1")).toBe(`${env.REDIS_KEY_PREFIX}:server:chat-awaiting-read:u-1:p-1`);
  });
});
