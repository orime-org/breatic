// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a deployment reads while new generation is paused (inner#2522, design 5.1): the pause itself, and how much
 * already accepted work is still open. Real Postgres and Redis.
 *
 * The counts are global, and other files leave rows behind, so every case measures what its own seeded rows and
 * consumers add to a reading taken just before.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { createAccountConsumerRuntime, createPgClient, initCore, loadLocales, type AccountConsumer, type AccountConsumerRuntime } from "@breatic/core";
import * as domain from "@domain/index.js";

type Status = Awaited<ReturnType<typeof domain.generationAdmissionControl.status>>;
type Counts = Status["counts"];

let sql: ReturnType<typeof createPgClient>;
const runtimes: AccountConsumerRuntime[] = [];

beforeAll(async () => {
  initCore(process.env);
  loadLocales();
  sql = createPgClient(inject("DATABASE_URL"), { name: "generation-admission-control", max: 2 });
  await domain.generationAdmissionControl?.resume("test-setup");
});
afterEach(async () => {
  await domain.generationAdmissionControl?.resume("test-cleanup");
});
afterAll(async () => {
  for (const found of runtimes) await found.close();
  await sql?.end({ timeout: 1 });
});

/**
 * An actor with a project, so every table's foreign keys hold.
 * @returns Their ids.
 */
async function actor(): Promise<{ userId: string; projectId: string; spaceId: string }> {
  const userId = randomUUID(); const studioId = randomUUID(); const projectId = randomUUID();
  await sql`insert into users (id,email) values (${userId},${`${userId}@example.test`})`;
  await sql`insert into studios (id,name,slug,type,created_by_user_id) values (${studioId},'Pause',${`gp-${studioId}`},'personal',${userId})`;
  await sql`insert into studio_members (studio_id,user_id,role) values (${studioId},${userId},'admin')`;
  await sql`insert into projects (id,name,slug,studio_id,created_by_user_id) values (${projectId},'Pause',${`gp-${projectId}`},${studioId},${userId})`;
  return { userId, projectId, spaceId: randomUUID() };
}

/**
 * The difference between two readings, item by item.
 * @param after - The later reading.
 * @param before - The earlier reading.
 * @returns What was added.
 */
function added(after: Counts, before: Counts): Counts {
  return {
    openTasks: after.openTasks - before.openTasks,
    openTimelineExecutions: after.openTimelineExecutions - before.openTimelineExecutions,
    openLongMediaOperations: after.openLongMediaOperations - before.openLongMediaOperations,
    activeAgentRuns: after.activeAgentRuns - before.activeAgentRuns,
    activeTextToolRuns: after.activeTextToolRuns - before.activeTextToolRuns,
  };
}

const NONE: Counts = { openTasks: 0, openTimelineExecutions: 0, openLongMediaOperations: 0, activeAgentRuns: 0, activeTextToolRuns: 0 };

describe("generationAdmissionControl", () => {
  it("is exported from the domain barrel with pause, resume and status", () => {
    expect(typeof domain.generationAdmissionControl?.pause).toBe("function");
    expect(typeof domain.generationAdmissionControl?.resume).toBe("function");
    expect(typeof domain.generationAdmissionControl?.status).toBe("function");
  });

  it("counts pending and running tasks and nothing that has ended", async () => {
    const f = await actor();
    const before = await domain.generationAdmissionControl.status();
    for (const status of ["pending", "running", "completed", "failed", "cancelled"]) {
      await sql`insert into tasks (id,user_id,project_id,space_id,task_type,mode,params,status,started_at)
        values (${randomUUID()},${f.userId},${f.projectId},${f.spaceId},'image','append','{}',${status},${status === "pending" ? null : new Date()})`;
    }
    // A run step waiting on another is a pending task, and is open.
    await sql`insert into tasks (id,user_id,project_id,space_id,task_type,mode,params,status,waits_on)
      values (${randomUUID()},${f.userId},${f.projectId},${f.spaceId},'image','append','{}','pending',${`{${randomUUID()}}`}::uuid[])`;
    expect(added((await domain.generationAdmissionControl.status()).counts, before.counts)).toEqual({ ...NONE, openTasks: 3 });
  });

  it("counts Timeline executions that are not deleted and have not ended", async () => {
    const f = await actor();
    const before = await domain.generationAdmissionControl.status();
    const insert = async (status: string, deleted = false): Promise<void> => {
      await sql`insert into timeline_executions (id,project_id,space_id,actor_user_id,kind,engine,action_id,input,input_hash,deadline_at,origin,status,deleted_at)
        values (${randomUUID()},${f.projectId},${f.spaceId},${f.userId},'web_animation_create','deepseek',${randomUUID()},'{}','hash',now()+interval '2 hours','web_animation_space',${status},${deleted ? new Date() : null})`;
    };
    for (const status of ["queued", "running", "awaiting_landing", "cancelling"]) await insert(status);
    for (const status of ["succeeded", "failed", "cancelled", "expired"]) await insert(status);
    await insert("queued", true);
    expect(added((await domain.generationAdmissionControl.status()).counts, before.counts)).toEqual({ ...NONE, openTimelineExecutions: 4 });
  });

  it("counts long media operations that are queued, running or blocked and not deleted", async () => {
    const f = await actor();
    const before = await domain.generationAdmissionControl.status();
    const insert = async (status: string, deleted = false): Promise<void> => {
      await sql`insert into media_understanding_operations
        (actor_user_id,project_id,origin_kind,origin_key,request_digest,sources,question,mode,locale,model,prompt_version,deadline_at,status,
         recovery_group_id,logical_request_id,user_action_id,root_deadline_at,deleted_at)
        values (${f.userId},${f.projectId},'test',${randomUUID()},'digest','[]','q','test','en','test-model','v1',now()+interval '2 hours',${status},
         ${randomUUID()},${randomUUID()},${randomUUID()},now()+interval '2 hours',${deleted ? new Date() : null})`;
    };
    for (const status of ["queued", "running", "blocked"]) await insert(status);
    for (const status of ["ready", "partial", "failed", "cancelled", "expired"]) await insert(status);
    await insert("running", true);
    expect(added((await domain.generationAdmissionControl.status()).counts, before.counts)).toEqual({ ...NONE, openLongMediaOperations: 3 });
  });

  it("counts agent and agent-admission consumers as Agent runs and text consumers as text tool runs, while they are live", async () => {
    const f = await actor();
    const found = createAccountConsumerRuntime({ instanceId: randomUUID(), bootId: randomUUID() });
    runtimes.push(found);
    const before = await domain.generationAdmissionControl.status();
    const held: AccountConsumer[] = [];
    for (const kind of ["agent", "agent", "agent-admission", "text", "ws", "http"]) {
      held.push(await found.register({ userId: f.userId, accessVersion: 0, kind, stop: () => {}, onError: () => {} }));
    }
    expect(added((await domain.generationAdmissionControl.status()).counts, before.counts)).toEqual({ ...NONE, activeAgentRuns: 3, activeTextToolRuns: 1 });
    for (const handle of held) await handle.release();
    expect(added((await domain.generationAdmissionControl.status()).counts, before.counts)).toEqual(NONE);
  });

  it("says idle exactly when all five counts are zero", async () => {
    const status = await domain.generationAdmissionControl.status();
    expect(status.idle).toBe(Object.values(status.counts).every((n) => n === 0));
    const f = await actor();
    await sql`insert into tasks (id,user_id,project_id,space_id,task_type,mode,params,status)
      values (${randomUUID()},${f.userId},${f.projectId},${f.spaceId},'image','append','{}','pending')`;
    expect((await domain.generationAdmissionControl.status()).idle).toBe(false);
  });

  it("reports no pause when none is open, and the open pause with its age while one is", async () => {
    expect(await domain.generationAdmissionControl.status()).toMatchObject({ paused: false, pausedAt: null, pausedBy: null, pausedSeconds: null });
    const paused = await domain.generationAdmissionControl.pause("release-v0059");
    expect(paused).toMatchObject({ paused: true, pausedBy: "release-v0059", alreadyPaused: false });
    const status = await domain.generationAdmissionControl.status();
    expect(status).toMatchObject({ paused: true, pausedBy: "release-v0059", pausedAt: paused.pausedAt.toISOString() });
    expect(status.pausedSeconds).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(status.pausedSeconds)).toBe(true);
    const resumed = await domain.generationAdmissionControl.resume("release-v0059");
    expect(resumed).toMatchObject({ paused: false, resumedBy: "release-v0059", wasPaused: true });
    expect(await domain.generationAdmissionControl.status()).toMatchObject({ paused: false, pausedAt: null, pausedBy: null, pausedSeconds: null });
  });

  it("puts out only aggregate numbers, no task ids, users or content", async () => {
    const status = await domain.generationAdmissionControl.status();
    expect(Object.keys(status).sort()).toEqual(["counts", "idle", "paused", "pausedAt", "pausedBy", "pausedSeconds"]);
    expect(Object.keys(status.counts).sort()).toEqual(["activeAgentRuns", "activeTextToolRuns", "openLongMediaOperations", "openTasks", "openTimelineExecutions"]);
    for (const n of Object.values(status.counts)) expect(Number.isInteger(n)).toBe(true);
  });
});
