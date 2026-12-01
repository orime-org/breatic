// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The long-media dispatch sweep is retired with inner#2072 (design 4.11, acceptance item 13b): the long-media Durable
 * Object writes completion messages, so nothing sweeps for due dispatches any more. A job scheduler lives in Redis
 * beyond the code that made it, so the worker removes the old one once on startup, as core removes the ads sweep
 * (`unscheduleAdsUploadSweep`), and never schedules it again.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi, describe, it, expect } from "vitest";
import type * as coreModule from "@breatic/core";

const h = vi.hoisted(() => ({ createQueue: vi.fn(), removeJobScheduler: vi.fn(async () => true) }));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<typeof coreModule>()),
  createQueue: h.createQueue,
}));

// Loaded at the top level, as worker-queues.test.ts does, so the module graph's
// load time is not charged to the case's own timeout.
const { removeRetiredSchedulers } = await import("@worker/queues.js");

const entry = readFileSync(resolve(import.meta.dirname, "../index.ts"), "utf-8")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"))
  .join("\n");

describe("the retired long-media dispatch sweep", () => {
  it("is removed from the long-media-dispatch queue by removeRetiredSchedulers", async () => {
    h.createQueue.mockReturnValue({ removeJobScheduler: h.removeJobScheduler });

    await removeRetiredSchedulers();

    expect(h.createQueue).toHaveBeenCalledWith("long-media-dispatch");
    expect(h.removeJobScheduler).toHaveBeenCalledWith("long-media-dispatch-sweep");
  });

  it("is removed on the worker's startup and no longer scheduled there", () => {
    expect(entry).toMatch(/removeRetiredSchedulers\(\)/);
    expect(entry).not.toMatch(/runLongMediaDispatchSweep/);
  });
});
