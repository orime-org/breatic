// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The `tasks` queue, opened on first use: a module that opens it at import needs the core configuration before
 * anything that merely imports it has set it up. Server and worker both queue on it; a proposal card's run steps are
 * admitted from either (inner#2193).
 */

import { createQueue } from "@breatic/core";

let queue: ReturnType<typeof createQueue> | undefined;

/** The `tasks` queue job that releases a run step whose upstream steps have all ended; domain adds it, the worker takes it. */
export const RUN_STEP_JOB = "run-step";

/**
 * The fixed id of a run step's release job: BullMQ adds a job under an id it already holds only once, so a step
 * released twice is taken once. BullMQ refuses a custom id holding a colon, hence the dash.
 * @param taskId - The step's task.
 * @returns The job id.
 */
export function runStepJobId(taskId: string): string {
  return `run-step-${taskId}`;
}

/**
 * The `tasks` queue, opened once.
 * @returns The queue.
 * @throws {Error} When the queue's Redis configuration cannot be read.
 */
export function tasksQueue(): ReturnType<typeof createQueue> {
  queue ??= createQueue("tasks");
  return queue;
}
