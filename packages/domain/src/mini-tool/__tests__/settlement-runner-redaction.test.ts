// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A settlement that fails on a database query keeps the failure on the task's
 * result, which the task's user reads back (`GET /tasks/:id`); it is kept with
 * no query parameters in it (inner#2244).
 */

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  defer: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  settle: vi.fn(),
}));

vi.mock("@domain/mini-tool/settlement-lookup.service.js", () => ({
  claimMiniToolSettlement: async () => ({ nextConsumption: null, claim: { leaseToken: "lease-1", version: 1 } }),
  deferMiniToolSettlement: (...args: unknown[]) => h.defer(...args),
}));
vi.mock("@domain/mini-tool/settlement.service.js", () => ({
  settleMiniToolCharge: (...args: unknown[]) => h.settle(...args),
}));
vi.mock("@domain/task/task.repo.js", () => ({
  waitingMiniToolSettlement: async () => null,
}));
vi.mock("@domain/mini-tool/consumption.service.js", () => ({
  confirmMiniToolConsumption: vi.fn(),
  recordMiniToolConsumption: vi.fn(),
}));

const { runMiniToolSettlement } = await import("@domain/mini-tool/settlement-runner.service.js");

describe("runMiniToolSettlement redaction", () => {
  it("keeps a failed query's words with no parameters on the task", async () => {
    const token = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";
    const query = 'update "tasks" set "result" = $1 where "id" = $2';
    h.settle.mockRejectedValueOnce(Object.assign(new Error(`Failed query: ${query}\nparams: ${token},task-1`), { query, params: [token, "task-1"] }));

    await runMiniToolSettlement({ taskId: "task-1" } as never, vi.fn());

    const lastError = (h.defer.mock.calls[0]?.[0] as { lastError: string }).lastError;
    expect(lastError).not.toContain(token);
    expect(lastError).toContain("Failed query:");
  });
});
