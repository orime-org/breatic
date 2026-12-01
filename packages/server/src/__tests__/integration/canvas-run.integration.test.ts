// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Running a proposal card (inner#2193, design 4.5 to 4.7). Real Postgres and Redis through the real Hono app,
 * payments on; no worker runs behind the queue.
 *
 * `POST /api/v1/canvas/runs` writes a task row and a node task row for every step of one card's run in one
 * transaction. A step with no upstream is admitted at once, as `POST /canvas/tasks` admits a run; a step that waits
 * on another keeps `waits_on`, holds nothing, and its node row waits (`waiting_since`). The same card runs once:
 * `(user_id, run_key, run_step)` is unique, so a second run of it answers 409 and writes nothing.
 *
 * Releasing a waiting step (`runStepService`): a step is released only once every step it waits on has ended on its
 * node row. Taken, it is failed with `upstream_failed` when one of them did not end done, and otherwise has each
 * placeholder replaced by that step's result and is admitted, once.
 */

import { initConfiguredProvider } from "@breatic/integration-tests/provider";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";

vi.mock("@breatic/shared", async (importOriginal) =>
  (await import("../helpers/ingest-open-double.js")).sharedWithOpenDouble(importOriginal),
);

import crypto from "node:crypto";
import postgres from "postgres";
import type { Hono } from "hono";
import { initCore, loadLocales } from "@breatic/core";
import { nodeHistoryService, nodeTaskService, runStepService, tasksQueue } from "@breatic/domain";
import { PAYMENTS_ON, request, seedAccount, type Account } from "./paid-account-fixtures.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  initCore(PAYMENTS_ON);
  loadLocales();
  initConfiguredProvider();
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false, connection: { application_name: "canvas-run-test" } });
  app = (await import("@server/app.js")).createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});

const UPSTREAM_RESULT = "https://cdn.example.test/voice.mp3";

/**
 * A conversation of the account's own, in its Project.
 * @param a - The account.
 * @returns Its id.
 */
async function conversationOf(a: Account): Promise<string> {
  const id = crypto.randomUUID();
  await sql`insert into conversations(id, user_id, project_id) values (${id}, ${a.userId}, ${a.projectId})`;
  return id;
}

/**
 * One step's request on a node.
 * @param a - Where.
 * @param nodeId - The node it writes over.
 * @param params - Its params beyond the prompt.
 * @returns The request.
 */
function stepRequest(a: Account, nodeId: string, params: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    project_id: a.projectId,
    space_id: a.spaceId,
    source: "task",
    mode: "overwrite",
    target_node_id: nodeId,
    node_ids: [nodeId],
    task_type: "image",
    model: "flux-schnell",
    params: { prompt: "a cat", ...params },
  };
}

/** Two nodes of one run: B waits on A's result. */
interface Chain {
  a: Account;
  conversationId: string;
  nodeA: string;
  nodeB: string;
}

/**
 * Ask for a run of a chain A → B, B taking A's result as a reference picture.
 * @param chain - Where and which nodes.
 * @param toolCallId - The card's tool call.
 * @returns The response.
 */
function runChain(chain: Chain, toolCallId = "call-1"): Promise<Response> {
  return request(app, chain.a.cookie, "POST", "/canvas/runs", {
    conversation_id: chain.conversationId,
    tool_call_id: toolCallId,
    project_id: chain.a.projectId,
    space_id: chain.a.spaceId,
    steps: [
      { step: 0, node_id: chain.nodeA, request: stepRequest(chain.a, chain.nodeA) },
      { step: 1, node_id: chain.nodeB, request: stepRequest(chain.a, chain.nodeB, { images: [{ $fromNode: chain.nodeA }] }) },
    ],
  });
}

/**
 * A fresh account with a conversation and two node ids.
 * @param credits - The account's credits.
 * @returns The chain.
 */
async function freshChain(credits = 100): Promise<Chain> {
  const a = await seedAccount(sql, { credits });
  return { a, conversationId: await conversationOf(a), nodeA: crypto.randomUUID(), nodeB: crypto.randomUUID() };
}

/**
 * Where one node's step stands.
 * @param nodeId - The node.
 * @returns Its task, hold and node row.
 */
async function stepOn(nodeId: string): Promise<{
  taskId: string; status: string; waitsOn: string[]; params: Record<string, unknown>; runKey: string | null; runStep: number | null;
  hold: string | undefined; row: { status: string; waiting: boolean; error: string | null };
}> {
  const [row] = await sql<{ task_id: string; status: string; waiting_since: Date | null; error_message: string | null }[]>`
    select task_id, status, waiting_since, error_message from node_tasks where node_id = ${nodeId}`;
  if (row === undefined) throw new Error(`no row on ${nodeId}`);
  const [task] = await sql<{ status: string; waits_on: string[]; params: Record<string, unknown>; run_key: string | null; run_step: number | null }[]>`
    select status, waits_on, params, run_key, run_step from tasks where id = ${row.task_id}`;
  const [hold] = await sql<{ status: string }[]>`select status from credit_holds where reference_id = ${row.task_id}`;
  return {
    taskId: row.task_id,
    status: task!.status,
    waitsOn: task!.waits_on,
    params: task!.params,
    runKey: task!.run_key,
    runStep: task!.run_step,
    hold: hold?.status,
    row: { status: row.status, waiting: row.waiting_since !== null, error: row.error_message },
  };
}

/**
 * End a step's node row as the worker does when the generation landed: a history row with the result, and the
 * node row done pointing at it.
 * @param chain - Where.
 * @param nodeId - The node.
 */
async function finishWithResult(chain: Chain, nodeId: string): Promise<void> {
  const step = await stepOn(nodeId);
  const entry = await nodeHistoryService.recordGenerationSuccess({
    projectId: chain.a.projectId,
    nodeId,
    userId: chain.a.userId,
    content: UPSTREAM_RESULT,
    taskId: step.taskId,
    metadata: { model: "flux-schnell" },
    media: { width: null, height: null, duration: null, mimeType: null, size: null },
  });
  await sql`update tasks set status = 'completed', completed_at = now() where id = ${step.taskId}`;
  await sql`update node_tasks set status = 'done', node_history_id = ${entry.id}, settled_at = now() where task_id = ${step.taskId}`;
}

/**
 * Whether the release job of a step is on the queue.
 * @param taskId - The step's task.
 * @returns Whether it is.
 */
async function released(taskId: string): Promise<boolean> {
  return (await tasksQueue().getJob(`run-step-${taskId}`)) !== undefined;
}

describe("POST /canvas/runs", () => {
  it("admits the step with no upstream and leaves the one waiting on it waiting, holding nothing", async () => {
    const chain = await freshChain();
    const res = await runChain(chain);
    expect(res.status, await res.clone().text()).toBe(201);
    const a = await stepOn(chain.nodeA);
    const b = await stepOn(chain.nodeB);
    expect(a).toMatchObject({ status: "pending", waitsOn: [], hold: "held", runKey: `${chain.conversationId}:call-1`, runStep: 0, row: { status: "running", waiting: false } });
    expect(b).toMatchObject({ status: "pending", waitsOn: [a.taskId], hold: undefined, runStep: 1, row: { status: "running", waiting: true } });
    expect(b.params.images).toEqual([{ $fromNode: chain.nodeA }]);
    const { counts } = await nodeTaskService.harvestAndList({ projectId: chain.a.projectId, nodeId: chain.nodeB });
    expect(counts).toMatchObject({ running: 1, waiting: 1, waitingUpstream: 1 });
    const body = (await res.json()) as { data: { steps: { node_id: string; task_id: string }[] } };
    expect(body.data.steps).toEqual([{ node_id: chain.nodeA, task_id: a.taskId }, { node_id: chain.nodeB, task_id: b.taskId }]);
  });

  it("runs a card once: a second run of it answers 409 and writes nothing", async () => {
    const chain = await freshChain();
    expect((await runChain(chain)).status).toBe(201);
    const again = { ...chain, nodeA: crypto.randomUUID(), nodeB: crypto.randomUUID() };
    const res = await runChain(again);
    expect(res.status).toBe(409);
    const [{ count }] = await sql<{ count: string }[]>`select count(*)::text as count from tasks where run_key = ${`${chain.conversationId}:call-1`}`;
    expect(count).toBe("2");
    const [{ rows }] = await sql<{ rows: string }[]>`select count(*)::text as rows from node_tasks where node_id in (${again.nodeA}, ${again.nodeB})`;
    expect(rows).toBe("0");
  });

  it("lets only one of two runs of a card sent at once through", async () => {
    const chain = await freshChain();
    const other = { ...chain, nodeA: crypto.randomUUID(), nodeB: crypto.randomUUID() };
    const statuses = (await Promise.all([runChain(chain), runChain(other)])).map((res) => res.status).sort();
    expect(statuses).toEqual([201, 409]);
    const [{ holds }] = await sql<{ holds: string }[]>`
      select count(*)::text as holds from credit_holds h join tasks t on t.id::text = h.reference_id::text where t.run_key = ${`${chain.conversationId}:call-1`}`;
    expect(holds).toBe("1");
  });

  it("answers 404 for a conversation that is not the caller's", async () => {
    const chain = await freshChain();
    const stranger = await freshChain();
    const res = await runChain({ ...chain, conversationId: stranger.conversationId });
    expect(res.status).toBe(404);
  });

  it("ends a step with no upstream on its node when there are no credits for it, and keeps the request", async () => {
    const chain = await freshChain(0);
    const res = await runChain(chain);
    expect(res.status, await res.clone().text()).toBe(201);
    const a = await stepOn(chain.nodeA);
    expect(a).toMatchObject({ status: "failed", hold: undefined, row: { status: "failed", error: "no_credits" } });
    expect((await stepOn(chain.nodeB)).row).toMatchObject({ status: "running", waiting: true });
  });
});

describe("releasing a waiting step", () => {
  it("releases nothing while a step it waits on is still running", async () => {
    const chain = await freshChain();
    await runChain(chain);
    const a = await stepOn(chain.nodeA);
    const b = await stepOn(chain.nodeB);
    await runStepService.releaseDependentsOf(a.taskId);
    expect(await released(b.taskId)).toBe(false);
  });

  it("releases it once the step it waits on ended, and taken, fills in that step's result and admits it", async () => {
    const chain = await freshChain();
    await runChain(chain);
    const a = await stepOn(chain.nodeA);
    await finishWithResult(chain, chain.nodeA);
    await runStepService.releaseDependentsOf(a.taskId);
    const b = await stepOn(chain.nodeB);
    expect(await released(b.taskId)).toBe(true);
    expect(await runStepService.takeRunStep(b.taskId)).toEqual({ outcome: "admitted" });
    expect(await stepOn(chain.nodeB)).toMatchObject({ status: "pending", waitsOn: [], hold: "held", row: { status: "running", waiting: false } });
    expect((await stepOn(chain.nodeB)).params.images).toEqual([UPSTREAM_RESULT]);
  });

  it("admits a step taken twice once", async () => {
    const chain = await freshChain();
    await runChain(chain);
    await finishWithResult(chain, chain.nodeA);
    const b = await stepOn(chain.nodeB);
    const outcomes = await Promise.all([runStepService.takeRunStep(b.taskId), runStepService.takeRunStep(b.taskId)]);
    expect(outcomes.map((one) => one.outcome).sort()).toEqual(["admitted", "nothing"]);
    const [{ holds }] = await sql<{ holds: string }[]>`select count(*)::text as holds from credit_holds where reference_id = ${b.taskId}`;
    expect(holds).toBe("1");
  });

  it("ends it with upstream_failed when a step it waits on failed, holding nothing", async () => {
    const chain = await freshChain();
    await runChain(chain);
    const a = await stepOn(chain.nodeA);
    await sql`update tasks set status = 'failed' where id = ${a.taskId}`;
    await sql`update node_tasks set status = 'failed', error_message = 'no_result', settled_at = now() where task_id = ${a.taskId}`;
    const b = await stepOn(chain.nodeB);
    expect(await runStepService.takeRunStep(b.taskId)).toEqual({ outcome: "failed" });
    expect(await stepOn(chain.nodeB)).toMatchObject({ status: "failed", hold: undefined, row: { status: "failed", error: "upstream_failed" } });
  });

  it("is released by the sweep when the step it waits on ended outside the worker, through a cancel", async () => {
    const chain = await freshChain();
    await runChain(chain);
    const a = await stepOn(chain.nodeA);
    const cancelled = await request(app, chain.a.cookie, "POST", `/canvas/tasks/${a.taskId}/cancel`, {});
    expect(cancelled.status, await cancelled.clone().text()).toBe(200);
    const b = await stepOn(chain.nodeB);
    expect(await released(b.taskId)).toBe(false);
    await runStepService.sweepRunSteps();
    expect(await released(b.taskId)).toBe(true);
  });

  it("is not harvested as expired while it waits, however long", async () => {
    const chain = await freshChain();
    await runChain(chain);
    const b = await stepOn(chain.nodeB);
    await sql`update node_tasks set started_at = now() - interval '3 hours' where task_id = ${b.taskId}`;
    await nodeTaskService.harvestAndList({ projectId: chain.a.projectId, nodeId: chain.nodeB });
    expect((await stepOn(chain.nodeB)).row.status).toBe("running");
  });
});
