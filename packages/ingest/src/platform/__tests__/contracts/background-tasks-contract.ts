// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `BackgroundTasks` contract (inner#2181 design 4.2, 4.6; inner#2072
 * design 5.11 F10; test spec section 5, rows marked `契约` that both
 * platforms can run). Cloudflare wraps Workflows (`background-tasks.cloudflare.test.ts`),
 * and another platform runs the same suite over its own task store, which
 * also holds the rows only that store can show: handlers, terminate,
 * retention and settling timers.
 *
 * The interface these cases are written against (`platform/types.ts`):
 * `create(id, kind, params)` resolves once the task exists (an id that
 * already exists counts as created); `status(id)` answers
 * `{ status, output? }`, or null where `GET /workflows/{id}` answers 404;
 * `terminate(id)` resolves once the task has ended, including one that never
 * existed; `run(kind, handler)` registers how a kind runs.
 */

import { describe, expect, it } from "vitest";

import type { BackgroundTasks } from "@ingest/platform/types.js";

/** What one implementation's run hands the suite. */
export interface BackgroundTasksHarness {
  /** The implementation under test. */
  tasks: BackgroundTasks;
  /** The statuses a task just created may report on this platform. */
  liveStatuses: readonly string[];
  /** Params under which a created task of this kind does no harm. */
  paramsFor(kind: "up" | "ft" | "pk"): Promise<unknown>;
}

/**
 * A fresh task id of the shape the routes accept (`(up|ft|pk)_<40 hex>`).
 * @param kind - The kind.
 * @returns The id.
 */
export function freshTaskId(kind: "up" | "ft" | "pk"): string {
  const hex = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${kind}_${hex}`;
}

/**
 * Run the contract against one implementation.
 * @param platform - Names the implementation in the case titles.
 * @param make - Builds the harness; called once per case.
 * @returns Nothing; registers the cases.
 */
export function backgroundTasksContract(platform: string, make: () => Promise<BackgroundTasksHarness>): void {
  describe(`BackgroundTasks contract on ${platform}`, () => {
    it("BT-01: create under a new id makes a task that reports a live status", async () => {
      const { tasks, liveStatuses, paramsFor } = await make();
      const id = freshTaskId("pk");
      await tasks.create(id, "pk", await paramsFor("pk"));
      const read = await tasks.status(id);
      expect(read).not.toBeNull();
      expect(liveStatuses).toContain(read!.status);
    });

    it("BT-02: a second create under the same id counts as created", async () => {
      const { tasks, paramsFor } = await make();
      const id = freshTaskId("pk");
      const params = await paramsFor("pk");
      await tasks.create(id, "pk", params);
      await expect(tasks.create(id, "pk", params)).resolves.toBeUndefined();
      await expect(tasks.status(id)).resolves.not.toBeNull();
    });

    it("BT-03: an id never created has no status (404)", async () => {
      const { tasks } = await make();
      await expect(tasks.status(freshTaskId("up"))).resolves.toBeNull();
    });

    it("BT-07: terminating an id never created succeeds", async () => {
      const { tasks } = await make();
      await expect(tasks.terminate(freshTaskId("ft"))).resolves.toBeUndefined();
    });
  });
}
