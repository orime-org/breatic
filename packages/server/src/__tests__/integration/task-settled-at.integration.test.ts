// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A settling failure marks the task settled in the same write (#1532 design
 * 4.7 "重入保护", 5.8 F7; acceptance 7).
 *
 * `finishFailedRun` writes `failed` whether or not the failure settles the
 * task, and a retryable failure is run again by BullMQ, so the re-entry guard
 * cannot read "settled" from the status. `taskService.markFailed(taskId,
 * error, { settles })` writes `result.settledAt` alongside `failed` only when
 * the failure settles, merging it into the existing `tasks.result` so what
 * the run recorded there (`callbackMode`, `outputGrants`, the model) stays.
 */

import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import postgres from "postgres";
import { initCore } from "@breatic/core";
import { taskService } from "@breatic/domain";

initCore(process.env);

let sql: ReturnType<typeof postgres>;
let userId: string;
const RUN = crypto.randomUUID().slice(0, 8);

const RECORDED = {
  model: "fal-ai/flux/schnell",
  callbackMode: true,
  outputGrants: [{ grantId: "grant-1", storageKey: "image/out-1.png" }],
};

/** The settling-aware form of `markFailed` the design gives the service. */
type MarkFailed = (taskId: string, error: string, options: { settles: boolean }) => Promise<boolean>;

const markFailed = taskService.markFailed as unknown as MarkFailed;

/**
 * Insert a running task whose result already holds what the run recorded.
 * @returns Its id.
 */
async function runningTaskWithResult(): Promise<string> {
  const [task] = await sql<{ id: string }[]>`
    INSERT INTO tasks (user_id, space_id, task_type, mode, status, result)
    VALUES (${userId}, ${crypto.randomUUID()}, 'image', 'overwrite', 'running', ${sql.json(RECORDED)})
    RETURNING id
  `;
  return task!.id;
}

/**
 * Read a task's status and result.
 * @param id - The task.
 * @returns Its status and result.
 */
async function readTask(id: string): Promise<{ status: string; result: Record<string, unknown> | null; error_message: string | null }> {
  const [row] = await sql<{ status: string; result: Record<string, unknown> | null; error_message: string | null }[]>`
    SELECT status, result, error_message FROM tasks WHERE id = ${id}
  `;
  return row!;
}

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "task-settled-at-test-driver" },
  });
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`settled-at-${RUN}@example.com`}, true) RETURNING id
  `;
  userId = user!.id;
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

describe("markFailed with settles", () => {
  it("writes failed and result.settledAt together, merging into the result the run recorded", async () => {
    const taskId = await runningTaskWithResult();
    const before = Date.now();

    const written = await markFailed(taskId, "upstream refused the prompt", { settles: true });

    const after = Date.now();
    const row = await readTask(taskId);
    expect(written).toBe(true);
    expect(row.status).toBe("failed");
    expect(row.error_message).toBe("upstream refused the prompt");
    expect(row.result).toMatchObject(RECORDED);
    expect(typeof row.result?.settledAt).toBe("string");
    const settledAt = Date.parse(String(row.result?.settledAt));
    expect(settledAt).toBeGreaterThanOrEqual(before - 1_000);
    expect(settledAt).toBeLessThanOrEqual(after + 1_000);
  });

  it("marks settled only a failure that settles: a retryable failure leaves settledAt absent until one that settles", async () => {
    const taskId = await runningTaskWithResult();

    await markFailed(taskId, "container start refused", { settles: false });
    const retryable = await readTask(taskId);
    expect(retryable.status).toBe("failed");
    expect(retryable.result).toEqual(RECORDED);
    expect(retryable.result).not.toHaveProperty("settledAt");

    await markFailed(taskId, "deadline passed", { settles: true });
    const settled = await readTask(taskId);
    expect(settled.result).toMatchObject(RECORDED);
    expect(settled.result).toHaveProperty("settledAt");
  });
});
