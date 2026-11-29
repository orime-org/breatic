// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The idempotency key a media run opens under (inner#2037 design 2.1). provider derives the upstream's client keys
 * from it, so the N cells of one task, each its own run, each open under a key of their own; a run that names none
 * opens under its task id, as before.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@breatic/core", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import type { MediaAnswer } from "@breatic/provider/media";

import { runMedia, type MediaRun, type MediaRunDeps } from "@worker/handlers/media-run.js";

const DONE: MediaAnswer = {
  state: "done",
  outputs: [{ kind: "url", url: "https://vendor.example/out.png" }],
  costs: [],
  servedBy: "fal",
  passedOverCosts: [],
  clones: [],
  retiredClones: [],
  warnings: [],
};

/**
 * A new run's dependencies, its plan answering done at once.
 * @returns The dependencies.
 */
function deps(): MediaRunDeps {
  const runner = { plan: vi.fn(async () => DONE), send: vi.fn(), poll: vi.fn(), recover: vi.fn(), ticketFromLegacy: vi.fn(), abandon: vi.fn(() => ({ costs: [] })) };
  return {
    runner,
    tickets: { getProviderTicket: async () => ({ ticket: null, sendingAt: null }), storeTicket: async () => true, markSending: async () => undefined, clearSending: async () => undefined },
    clones: { liveClonesFor: async () => [], recordClone: async () => true, retireClone: async () => undefined },
    sourceOf: async () => null,
    legacy: async () => ({}),
    readingPlace: async <T>(work: () => Promise<T>): Promise<T> => work(),
    pollIntervalMs: 1_000,
  };
}

const RUN: MediaRun = {
  taskId: "task-1",
  studioId: null,
  model: "nano-banana-2",
  input: async () => ({ prompt: "a cat", params: {} }),
  route: { mode: "default" },
  displayName: "Nano Banana 2",
  deadlineAt: Date.now() + 3_600_000,
  outputCount: 1,
  lastAttempt: false,
  cloneOwner: "deployment",
};

describe("the key a run opens under", () => {
  it("is the run's own idempotency key when it names one, not its task id", async () => {
    const d = deps();

    await runMedia({ ...RUN, idempotencyKey: "task-1:cell-2" } as MediaRun, d);

    expect(d.runner.plan).toHaveBeenCalledWith("nano-banana-2", { prompt: "a cat", params: {} }, RUN.route, expect.objectContaining({ idempotencyKey: "task-1:cell-2" }));
  });
});
