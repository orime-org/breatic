// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's run step whose admission fails on our side after its rows are written (inner#2193): it ends on
 * its node as a failure, its hold is released, and the run's other steps still start. Real Postgres and Redis.
 */

import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type * as nodeTaskRepo from "@domain/node-task/node-task.repo.js";
import type * as taskRepo from "@domain/task/task.repo.js";

const ctl = vi.hoisted(() => ({ failReads: 0, failAdmits: 0 }));

vi.mock("@domain/node-task/node-task.repo.js", async (original) => {
  const actual = await original<typeof nodeTaskRepo>();
  return {
    ...actual,
    listPlacesForTask: async (...args: Parameters<typeof actual.listPlacesForTask>) => {
      if (ctl.failReads > 0) {
        ctl.failReads -= 1;
        throw new Error("synthetic read failure");
      }
      return actual.listPlacesForTask(...args);
    },
  };
});

vi.mock("@domain/task/task.repo.js", async (original) => {
  const actual = await original<typeof taskRepo>();
  return {
    ...actual,
    admitRunStep: async (...args: Parameters<typeof actual.admitRunStep>) => {
      if (ctl.failAdmits > 0) {
        ctl.failAdmits -= 1;
        throw new Error("synthetic write failure");
      }
      return actual.admitRunStep(...args);
    },
  };
});

import { createProvider } from "@breatic/provider";
import { initProvider } from "@domain/provider/instance.js";
import { readProviderConfig } from "@domain/provider/provider-config-loader.js";
import { createPgClient, initCore, loadLocales } from "@breatic/core";
import { startRun } from "@domain/task/run-step.service.js";
import { PAYMENTS_ON, seedAccount, type Account } from "../../../../server/src/__tests__/integration/paid-account-fixtures.js";

let sql: ReturnType<typeof createPgClient>;

beforeAll(() => {
  initCore(PAYMENTS_ON);
  loadLocales();
  initProvider(createProvider({ config: readProviderConfig(), keyOf: () => "suite-key", llmMaxRetries: 0, cleanText: (text) => text }));
  sql = createPgClient(inject("DATABASE_URL"), { name: "run-step-admission-failure", max: 2 });
});
afterAll(async () => {
  await sql?.end({ timeout: 1 });
  initCore(process.env);
});
beforeEach(() => {
  ctl.failReads = 0;
  ctl.failAdmits = 0;
});

/**
 * One step that takes no other step's result.
 * @param a - Where.
 * @param nodeId - Its node.
 * @returns The step.
 */
function step(a: Account, nodeId: string): Parameters<typeof startRun>[0]["run"]["steps"][number] {
  return {
    step: 0,
    node_id: nodeId,
    request: {
      project_id: a.projectId, space_id: a.spaceId, source: "task", mode: "overwrite", target_node_id: nodeId, node_ids: [nodeId],
      task_type: "image", model: "flux-schnell", params: { prompt: "a cat" },
    },
  };
}

/**
 * Where one node's step stands.
 * @param nodeId - The node.
 * @returns Its task's status, whether it has a job, its node row and its hold.
 */
async function stepOn(nodeId: string): Promise<{ task: string; job: boolean; row: string; hold: string | undefined }> {
  const [row] = await sql<{ task_id: string; status: string }[]>`select task_id, status from node_tasks where node_id = ${nodeId}`;
  const [task] = await sql<{ status: string; arq_job_id: string | null }[]>`select status, arq_job_id from tasks where id = ${row!.task_id}`;
  const [hold] = await sql<{ status: string }[]>`select status from credit_holds where reference_id = ${row!.task_id}`;
  return { task: task!.status, job: task!.arq_job_id !== null, row: row!.status, hold: hold?.status };
}

describe("a run step whose admission fails after its rows are written", () => {
  it("ends on its node as failed and holds nothing", async () => {
    const a = await seedAccount(sql, { credits: 100 });
    const node = crypto.randomUUID();
    ctl.failReads = 1;
    const started = await startRun({ userId: a.userId, accessVersion: 0, run: { project_id: a.projectId, space_id: a.spaceId, steps: [step(a, node)] } });
    expect(started.refused.map((r) => r.refusal.reason)).toEqual(["internal"]);
    expect(await stepOn(node)).toMatchObject({ task: "failed", row: "failed" });
    expect((await stepOn(node)).hold).not.toBe("held");
  });

  it("still starts the run's other steps", async () => {
    const a = await seedAccount(sql, { credits: 100 });
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    ctl.failReads = 1;
    await startRun({ userId: a.userId, accessVersion: 0, run: { project_id: a.projectId, space_id: a.spaceId, steps: [step(a, first), { ...step(a, second), step: 1 }] } });
    expect(await stepOn(first)).toMatchObject({ task: "failed", row: "failed" });
    expect(await stepOn(second)).toMatchObject({ task: "pending", job: true, row: "running" });
  });

  it("ends a step asking for relaxed moderation on its node with that reason, for a Studio with no enterprise agreement (inner#2376)", async () => {
    const a = await seedAccount(sql, { credits: 100 });
    const node = crypto.randomUUID();
    const asked = step(a, node);
    asked.request.params = { ...asked.request.params, relaxed_moderation: true };
    const started = await startRun({ userId: a.userId, accessVersion: 0, run: { project_id: a.projectId, space_id: a.spaceId, steps: [asked] } });
    expect(started.refused.map((r) => r.refusal.reason)).toEqual(["relaxed_moderation_not_allowed"]);
    expect(await stepOn(node)).toMatchObject({ task: "failed", job: false, row: "failed", hold: undefined });
  });

  it("ends a step whose admission fails before it commits, and still starts the others", async () => {
    const a = await seedAccount(sql, { credits: 100 });
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    ctl.failAdmits = 1;
    const started = await startRun({ userId: a.userId, accessVersion: 0, run: { project_id: a.projectId, space_id: a.spaceId, steps: [step(a, first), { ...step(a, second), step: 1 }] } });
    expect(started.refused.map((r) => r.refusal.reason)).toEqual(["internal"]);
    expect(await stepOn(first)).toMatchObject({ task: "failed", row: "failed" });
    expect((await stepOn(first)).hold).not.toBe("held");
    expect(await stepOn(second)).toMatchObject({ task: "pending", job: true, row: "running" });
  });
});
