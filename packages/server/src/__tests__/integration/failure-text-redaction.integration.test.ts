// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A failure's text is stored with no secret in it (inner#2244). Users read
 * these rows on the canvas, in a node's history and in the Project's activity
 * feed, so each table that keeps a failure's words is written through a
 * repository that redacts them: node tasks (`settleRunning`), node history
 * (`createFailure`) and project activities (`insertGenerationFailedIfAbsent`).
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, inject, vi } from "vitest";

// `ai` is stubbed: the real SDK is replaced with a double that reaches no
// network, so this suite needs no API key and the SDK stays out of its
// module graph.
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_n: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

import crypto from "node:crypto";
import postgres from "postgres";
import { initCore, projectActivitiesRepo } from "@breatic/core";
import { clearRegisteredSecrets, registerSecret } from "@breatic/shared";
import { nodeHistoryService, nodeTaskService } from "@breatic/domain";

initCore(process.env);

const KEY = "sk-or-v1-0123456789abcdef0123456789abcdef";
const TOKEN = "f3b1c0de9a8b7c6d5e4f3a2b1c0d9e8f";
const FAILURE = `openrouter 401 for ${KEY}; request had Authorization: Bearer ${TOKEN}`;

let sql: ReturnType<typeof postgres>;
let projectId: string;
let userId: string;
let seq = 0;

/**
 * Insert a user with a Project they own.
 * @returns The user and Project ids.
 */
async function seedProject(): Promise<{ userId: string; projectId: string }> {
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`ftr-${crypto.randomUUID()}@example.com`}, true) RETURNING id
  `;
  const uid = users[0]!.id;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${uid}, ${`ftr-s-${crypto.randomUUID().slice(0, 8)}`}, 'personal', 'Personal') RETURNING id
  `;
  const slug = `ftr-p-${seq++}-${crypto.randomUUID().slice(0, 8)}`;
  const projects = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studios[0]!.id}, ${uid}, ${`P ${slug}`}, ${slug})
    RETURNING id
  `;
  return { userId: uid, projectId: projects[0]!.id };
}

/**
 * Insert a task row for foreign keys.
 * @returns Its id.
 */
async function createTask(): Promise<string> {
  const rows = await sql<{ id: string }[]>`
    INSERT INTO tasks (user_id, project_id, space_id, task_type, mode)
    VALUES (${userId}, ${projectId}, ${crypto.randomUUID()}, 'image', 'overwrite')
    RETURNING id
  `;
  return rows[0]!.id;
}

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "failure-text-redaction-test-driver" },
  });
  ({ userId, projectId } = await seedProject());
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

afterEach(() => {
  clearRegisteredSecrets();
});

describe("stored failure text", () => {
  it("a settled node task keeps the failure without the secret", async () => {
    registerSecret(KEY);
    const opened = await nodeTaskService.open({
      projectId,
      spaceId: crypto.randomUUID(),
      nodeId: crypto.randomUUID(),
      kind: "upload",
      action: "upload",
      startedByUserId: userId,
      budgetMs: 600_000,
      label: "sunset.jpg",
    });
    await nodeTaskService.settle({ taskId: opened.id, outcome: "failed", errorMessage: FAILURE });
    const rows = await sql<{ error_message: string }[]>`SELECT error_message FROM node_tasks WHERE id = ${opened.id}`;
    expect(rows[0]!.error_message).not.toContain(KEY);
    expect(rows[0]!.error_message).not.toContain(TOKEN);
    expect(rows[0]!.error_message).toContain("openrouter 401");
  });

  it("a node history failure keeps the failure without the secret", async () => {
    registerSecret(KEY);
    const taskId = await createTask();
    const nodeId = crypto.randomUUID();
    await nodeHistoryService.recordGenerationFailure({ projectId, nodeId, userId, errorMessage: FAILURE, taskId });
    const rows = await sql<{ error_message: string }[]>`
      SELECT error_message FROM node_history WHERE task_id = ${taskId} AND node_id = ${nodeId}
    `;
    expect(rows[0]!.error_message).not.toContain(KEY);
    expect(rows[0]!.error_message).not.toContain(TOKEN);
    expect(rows[0]!.error_message).toContain("openrouter 401");
  });

  it("a failed generation in the activity feed keeps the failure without the secret", async () => {
    registerSecret(KEY);
    const taskId = await createTask();
    await projectActivitiesRepo.insertGenerationFailedIfAbsent({
      projectId,
      actorUserId: userId,
      type: "generation:failed",
      taskId,
      payload: { source: "task", executedOn: "backend", errorMessage: FAILURE },
    });
    const rows = await sql<{ payload: { errorMessage: string } }[]>`
      SELECT payload FROM project_activities WHERE task_id = ${taskId}
    `;
    expect(rows[0]!.payload.errorMessage).not.toContain(KEY);
    expect(rows[0]!.payload.errorMessage).not.toContain(TOKEN);
    expect(rows[0]!.payload.errorMessage).toContain("openrouter 401");
  });
});
