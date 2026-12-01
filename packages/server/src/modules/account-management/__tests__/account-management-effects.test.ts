// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Core from "@breatic/core";
import type * as Domain from "@breatic/domain";

const mocks = vi.hoisted(() => ({ sessions: vi.fn(), tasks: vi.fn(), timeline: vi.fn(), queues: vi.fn(), ack: vi.fn(), error: vi.fn() }));
vi.mock("@breatic/core", async (original) => ({ ...(await original<typeof Core>()), getRedis: () => ({}), revokeSessionsBefore: mocks.sessions, requestAccountConsumerFreeze: mocks.ack, logger: { error: mocks.error } }));
vi.mock("@breatic/domain", async (original) => ({ ...(await original<typeof Domain>()), runningSlotService: { cancelAccountTasksBefore: mocks.tasks, cancelAccountTimelineBefore: mocks.timeline } }));
vi.mock("@server/agent/account-queue-effects.js", () => ({ discardAccountAgentQueuesBefore: mocks.queues }));
import { runAccountFreezeEffects } from "../account-management-effects.js";

const control = { key: "bo-00000000-0000-4000-8000-000000002264", userId: "00000000-0000-4000-8000-000000002264", cutoffVersion: 1 };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.mockResolvedValue({}); mocks.tasks.mockResolvedValue({ completed: true, cancelled: 1, publishFailures: [] });
  mocks.timeline.mockResolvedValue({ completed: true, cancelled: 1, publishFailures: [] }); mocks.queues.mockResolvedValue(undefined); mocks.ack.mockResolvedValue({ status: "completed" });
});

describe("committed account effects observations", () => {
  it("reports completed only after all four actual outcomes and uses the original cutoff", async () => {
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "completed", progress: { sessions: true, tasks: true, agent: true, connections: true } });
    expect(mocks.sessions).toHaveBeenCalledWith(expect.anything(), control.userId, 1);
    expect(mocks.tasks).toHaveBeenCalledWith({ userId: control.userId, cutoffVersion: 1 });
    expect(mocks.timeline).toHaveBeenCalledWith({ userId: control.userId, cutoffVersion: 1 });
    expect(mocks.queues).toHaveBeenCalledWith(control.userId, 1);
    expect(mocks.ack).toHaveBeenCalledWith(control);
  });
  it("retains session failure as pending while independently stopping work and connections", async () => {
    mocks.sessions.mockRejectedValue(new Error("session dependency unavailable"));
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "pending", progress: { sessions: false, tasks: true, agent: true, connections: true } });
    expect(mocks.error).toHaveBeenCalledWith(expect.objectContaining({ stage: "sessions", key: control.key }), "account_freeze_effect_failed");
  });
  it("does not mark tasks done when Timeline remains unconfirmed", async () => {
    mocks.timeline.mockResolvedValue({ completed: false, cancelled: 0, publishFailures: [new Error("publication failed")] });
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "pending", progress: { sessions: true, tasks: false, agent: true, connections: true } });
  });
  it("requires exact consumer acknowledgement for both connection and Agent completion", async () => {
    mocks.ack.mockResolvedValue({ status: "pending" });
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "pending", progress: { sessions: true, tasks: true, agent: false, connections: false } });
  });
  it("does not let queue cleanup failure skip the cross-instance stop request", async () => {
    mocks.queues.mockRejectedValue(new Error("queue dependency unavailable"));
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "pending", progress: { sessions: true, tasks: true, agent: false, connections: true } });
    expect(mocks.ack).toHaveBeenCalledWith(control);
  });
});
