// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the move of model runs onto Cloudflare deletes (#1532 design 4.11): generation tasks and model mini-tools no
 * longer run the provider runner in this process every 3 seconds, so `runModelTask` and the failed run's
 * `abandonedCosts` are gone; the task row no longer holds a provider ticket, so the repository's ticket methods are
 * gone (the `StoredTicket` interface moves into `media-run.ts` for voice-samples, which keeps its own ticket store).
 */

import { describe, it, expect } from "vitest";

describe("the in-process model run of a task", () => {
  it("is gone from model-task.ts", async () => {
    const modelTask: Record<string, unknown> = await import("@worker/handlers/model-task.js");

    expect(modelTask.runModelTask).toBeUndefined();
    expect(modelTask.abandonedCosts).toBeUndefined();
  });

  it("leaves the task repository with no provider ticket methods", async () => {
    const { taskRepo } = await import("@breatic/domain");
    const repo = taskRepo as unknown as Record<string, unknown>;

    expect(repo.getProviderTicket).toBeUndefined();
    expect(repo.storeTicket).toBeUndefined();
    expect(repo.markSending).toBeUndefined();
    expect(repo.clearSending).toBeUndefined();
  });
});
