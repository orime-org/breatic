// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The hold a chat request keeps while its runs open (inner#2522) is bookkeeping only: a failed release is logged and
 * never turns the request it belongs to into a failure, since the record left behind ends with its lease.
 */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  error: vi.fn(),
  register: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logger: { error: h.error, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  registerAccountConsumer: h.register,
}));

import { holdAgentAdmission } from "@server/agent/account-run-access.js";

describe("holdAgentAdmission", () => {
  it("registers an agent-admission consumer and logs a failed release instead of throwing it", async () => {
    const broken = new Error("redis went away");
    h.register.mockResolvedValue({ isActive: () => true, release: async () => { throw broken; } });
    const hold = await holdAgentAdmission({ userId: "00000000-0000-4000-8000-000000002522", accessVersion: 0 });
    expect(h.register).toHaveBeenCalledWith(expect.objectContaining({ kind: "agent-admission" }));
    await expect(hold.release()).resolves.toBeUndefined();
    expect(h.error).toHaveBeenCalledWith(expect.objectContaining({ err: broken }), "agent_admission_release_failed");
  });
});
