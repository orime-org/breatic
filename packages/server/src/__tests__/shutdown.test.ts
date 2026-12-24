// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The order account work ends in at shutdown (inner#2057): the requests in
 * progress get their own answers before the account consumers they hold are
 * stopped, and the inbox stops only once the work after a reply has settled.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ order: [] as string[], answered: Promise.resolve(), close: vi.fn() }));
vi.mock("@breatic/core", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  closeAccountConsumers: seen.close,
}));
vi.mock("@server/middleware/auth.js", () => ({
  settleOpenRequests: async (limitMs: number) => { seen.order.push(`requests:${String(limitMs)}`); await seen.answered; },
}));
vi.mock("@server/utils/after-reply.js", () => ({ settleAfterReply: async () => { seen.order.push("after-reply"); } }));
vi.mock("@server/modules/completion-inbox/completion-inbox.js", () => ({
  getCompletionInbox: () => ({ stop: async () => { seen.order.push("inbox"); } }),
}));
import { getServerRequestDrainMs } from "../config/limits.js";
import { settleAccountWork } from "../shutdown.js";

const requests = `requests:${String(getServerRequestDrainMs())}`;

beforeEach(() => {
  seen.order = [];
  seen.answered = Promise.resolve();
  seen.close.mockReset().mockImplementation(async () => { seen.order.push("consumers"); });
});

describe("settling account work at shutdown", () => {
  it("stops the account consumers only after the requests in progress were answered", async () => {
    let answer!: () => void;
    seen.answered = new Promise<void>((resolve) => { answer = resolve; });
    const settling = settleAccountWork();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(seen.order).toEqual([requests]);
    answer();
    await settling;
    expect(seen.order).toEqual([requests, "consumers", "after-reply", "inbox"]);
  });

  it("settles the rest when the account consumers cannot be closed", async () => {
    seen.close.mockRejectedValue(new Error("redis is gone"));
    await settleAccountWork();
    expect(seen.order).toEqual([requests, "after-reply", "inbox"]);
  });
});
