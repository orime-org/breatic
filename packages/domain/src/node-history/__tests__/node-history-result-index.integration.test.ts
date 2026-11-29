// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One generation history row per successful result (inner#2037 A8, design
 * 2.2): a task asking for N results records each successful one on its node,
 * so a generation success is unique per (task_id, node_id, result index)
 * rather than per (task_id, node_id) as migration 0036 has it. Recording the
 * same result again (a billed redelivery, a second live execution) still
 * resolves to the row already there.
 *
 * Real Postgres; the repository is called with the result's index as
 * `resultIndex`. Each result has its own content, so the per-node content
 * index (0087) never ties two results together.
 */

import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import fc from "fast-check";
import { createPgClient, initCore } from "@breatic/core";
import { nodeHistoryRepo } from "@domain/index.js";

const NO_MEDIA = { width: null, height: null, duration: null, mimeType: null, size: null };

let pg: ReturnType<typeof createPgClient>;

beforeAll(() => {
  initCore(process.env);
  pg = createPgClient(inject("DATABASE_URL"), { name: "node-history-result-index", max: 3 });
});

afterAll(async () => {
  await pg.end();
});

interface Fixture { userId: string; projectId: string; taskId: string; nodeId: string }

/**
 * A user, a team studio, a project and one image task on it.
 * @returns Their ids and a fresh node id.
 * @throws {Error} When the fixture SQL fails.
 */
async function seed(): Promise<Fixture> {
  const userId = crypto.randomUUID();
  const studioId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  await pg`INSERT INTO users (id, email, email_verified) VALUES (${userId}, ${`nh-ri-${userId}@example.test`}, true)`;
  await pg`INSERT INTO studios (id, created_by_user_id, slug, type, name) VALUES (${studioId}, ${userId}, ${`s-${studioId}`}, 'team', 'History')`;
  await pg`INSERT INTO projects (id, studio_id, created_by_user_id, slug, name) VALUES (${projectId}, ${studioId}, ${userId}, ${`p-${projectId}`}, 'History')`;
  await pg`INSERT INTO tasks (id, user_id, project_id, space_id, task_type, mode) VALUES (${taskId}, ${userId}, ${projectId}, ${crypto.randomUUID()}, 'image', 'overwrite')`;
  return { userId, projectId, taskId, nodeId: crypto.randomUUID() };
}

/**
 * Record one result of the task on the node.
 * @param f - Where.
 * @param resultIndex - Which of the task's results.
 * @param content - Its address.
 * @returns The row the repository answers with.
 */
function record(f: Fixture, resultIndex: number, content: string): ReturnType<typeof nodeHistoryRepo.createGenerationSuccessIfAbsent> {
  const call = nodeHistoryRepo.createGenerationSuccessIfAbsent as (data: Record<string, unknown>) => ReturnType<typeof nodeHistoryRepo.createGenerationSuccessIfAbsent>;
  return call({
    projectId: f.projectId,
    nodeId: f.nodeId,
    userId: f.userId,
    content,
    taskId: f.taskId,
    metadata: { model: "test-model" },
    media: NO_MEDIA,
    resultIndex,
  });
}

/**
 * The live success generation rows of the task on the node.
 * @param f - Where.
 * @returns Their ids and contents, oldest first.
 */
function rows(f: Fixture): Promise<{ id: string; content: string }[]> {
  return pg<{ id: string; content: string }[]>`
    SELECT id, content FROM node_history
    WHERE task_id = ${f.taskId} AND node_id = ${f.nodeId}
      AND entry_type = 'generation' AND status = 'success' AND deleted_at IS NULL
    ORDER BY created_at, id`;
}

describe("node_history generation success per result index (inner#2037 A8)", () => {
  it("results 0 and 1 of one task on one node are two rows, and recording 0 again resolves to its first row", async () => {
    const f = await seed();
    const first = await record(f, 0, `https://assets.test.invalid/${f.taskId}/0.png`);
    const second = await record(f, 1, `https://assets.test.invalid/${f.taskId}/1.png`);
    // A redelivery of result 0 that persisted its output again under a new address.
    const again = await record(f, 0, `https://assets.test.invalid/${f.taskId}/0-again.png`);

    expect(second.id).not.toBe(first.id);
    expect(again.id).toBe(first.id);
    expect(await rows(f)).toEqual([
      { id: first.id, content: `https://assets.test.invalid/${f.taskId}/0.png` },
      { id: second.id, content: `https://assets.test.invalid/${f.taskId}/1.png` },
    ]);
  });

  it("whatever order and repetition results 0 to 3 are recorded in, the node keeps one row per distinct index", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 8 }), async (indexes) => {
        const f = await seed();
        const firstRowOf = new Map<number, string>();
        for (const [call, index] of indexes.entries()) {
          const row = await record(f, index, `https://assets.test.invalid/${f.taskId}/${index}-${call}.png`);
          const earlier = firstRowOf.get(index);
          if (earlier === undefined) firstRowOf.set(index, row.id);
          else expect(row.id, `index ${index} recorded again`).toBe(earlier);
        }
        expect((await rows(f)).map((r) => r.id).sort()).toEqual([...firstRowOf.values()].sort());
      }),
      { numRuns: 30 },
    );
  });

  it("a credit update naming a result index writes that result's row only; one naming none writes every row", async () => {
    const f = await seed();
    await record(f, 0, `https://assets.test.invalid/${f.taskId}/0.png`);
    await record(f, 1, `https://assets.test.invalid/${f.taskId}/1.png`);
    const credits = async (): Promise<unknown[]> =>
      (await pg<{ credits: unknown }[]>`
        SELECT (metadata ->> 'credits')::numeric::float8 AS credits FROM node_history
        WHERE task_id = ${f.taskId} AND node_id = ${f.nodeId} ORDER BY result_index`).map((row) => row.credits);

    await nodeHistoryRepo.updateGenerationCredits(f.taskId, 1.5, 1);
    expect(await credits()).toEqual([null, 1.5]);

    await nodeHistoryRepo.updateGenerationCredits(f.taskId, 4);
    expect(await credits()).toEqual([4, 4]);
  });
});
