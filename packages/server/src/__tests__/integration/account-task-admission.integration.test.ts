// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { initCore, loadLocales, getStreamRedis, getNodeTaskConfig, taskEventsStreamKey } from "@breatic/core";
import { runningSlotService, timelineExecutionRepo, nodeTaskService, taskService, creditLotService, uploadGrantService } from "@breatic/domain";
import { admitSceneGeneration, holdRowedRun, openGenerationTasks } from "@server/modules/task/generation-task.js";
import { seedExecution } from "@domain/mini-tool/__tests__/execution-lifecycle-fixtures.js";
import { seedDesignatedLot } from "./studio-credit-fixtures.js";
import { waitUntilBlockedOn } from "./lock-probe.js";
import * as taskRepo from "@domain/task/task.repo.js";

let sql: ReturnType<typeof postgres>;

/**
 * Seed an independent actor and the project used by its accepted work.
 * @param version - The original account epoch.
 * @returns The isolated ownership identities.
 * @throws {Error} When fixture persistence fails.
 */
async function actor(version = 0): Promise<{ userId: string; studioId: string; projectId: string; spaceId: string }> {
  const userId = randomUUID();
  const studioId = randomUUID();
  const projectId = randomUUID();
  await sql`insert into users (id,email,access_version) values (${userId},${`${userId}@example.test`},${version})`;
  await sql`insert into studios (id,name,slug,type,created_by_user_id) values (${studioId},'Task admission',${`a-${studioId}`},'personal',${userId})`;
  await sql`insert into studio_members (studio_id,user_id,role) values (${studioId},${userId},'admin')`;
  await sql`insert into projects (id,name,slug,studio_id,created_by_user_id) values (${projectId},'Task admission',${`a-${projectId}`},${studioId},${userId})`;
  await sql`insert into project_members (project_id,user_id,role) values (${projectId},${userId},'owner')`;
  return { userId, studioId, projectId, spaceId: randomUUID() };
}

/**
 * Persist a pre-existing work identity independently of the entry under test.
 * @param f - The actor and destination.
 * @param version - The accepted immutable epoch.
 * @param status - Its original work state.
 * @returns The durable task identity.
 * @throws {Error} When fixture persistence fails.
 */
async function task(f: Awaited<ReturnType<typeof actor>>, version: number, status = "pending"): Promise<string> {
  const id = randomUUID();
  await sql`insert into tasks (id,user_id,project_id,space_id,task_type,mode,params,admitted_access_version,status,started_at)
    values (${id},${f.userId},${f.projectId},${f.spaceId},'image','append','{}',${version},${status},${status === "running" ? new Date() : null})`;
  return id;
}

/**
 * Persist a pre-existing Timeline identity independently of admission.
 * @param f - The actor and destination.
 * @param version - The accepted immutable epoch.
 * @param status - Its original execution state.
 * @returns The durable execution identity.
 * @throws {Error} When fixture persistence fails.
 */
async function timeline(f: Awaited<ReturnType<typeof actor>>, version: number, status = "queued"): Promise<string> {
  const id = randomUUID();
  await sql`insert into timeline_executions (id,project_id,space_id,actor_user_id,kind,engine,action_id,input,input_hash,deadline_at,origin,admitted_access_version,status)
    values (${id},${f.projectId},${f.spaceId},${f.userId},'web_animation_create','deepseek',${randomUUID()},'{}','hash',now()+interval '2 hours','web_animation_space',${version},${status})`;
  return id;
}

beforeAll(() => { initCore({ ...process.env, CHARGING_ENABLED: "true" }); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 8 }); });
afterAll(async () => { await getStreamRedis().quit(); await sql.end({ timeout: 1 }); });

const INSERTS = ["ordinary", "analysis", "planned"] as const;

/**
 * Exercise each real task insert with the original authenticated epoch.
 * @param kind - The physical admission writer.
 * @param f - The actor and destination.
 * @param version - The original HTTP identity epoch.
 * @returns The admitted task identity.
 * @throws {Error} When admission or persistence fails.
 */
async function insert(kind: typeof INSERTS[number], f: Awaited<ReturnType<typeof actor>>, version: number): Promise<string> {
  const id = randomUUID();
  const common = { ...f, id, admittedAccessVersion: version, params: {} };
  if (kind === "ordinary") await taskRepo.createTask({ ...common, taskType: "image", mode: "append" });
  else if (kind === "analysis") await taskRepo.claimAnalysisTask(common);
  else await taskRepo.claimMiniToolExecutionTask({ ...common, taskType: "video", model: "test-model" });
  return id;
}

describe("account version task admission and first claim", () => {
  it.each(INSERTS)("records the original version at the %s insert", async (kind) => {
    const f = await actor(3);
    const id = await insert(kind, f, 3);
    expect(await sql`select admitted_access_version from tasks where id=${id}`).toEqual([{ admitted_access_version: 3 }]);
  });

  it.each(INSERTS)("rejects frozen actors at the %s insert", async (kind) => {
    const f = await actor();
    await sql`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
    await expect(insert(kind, f, 0)).rejects.toMatchObject({ code: "account_frozen" });
    expect(await sql`select id from tasks where user_id=${f.userId}`).toEqual([]);
  });

  it.each(INSERTS)("does not upgrade an old request after restore at the %s insert", async (kind) => {
    const f = await actor(1);
    await expect(insert(kind, f, 0)).rejects.toMatchObject({ code: "session_ended" });
    expect(await sql`select id from tasks where user_id=${f.userId}`).toEqual([]);
  });

  it.each(INSERTS)("refuses a deleted or absent identity at the %s insert", async (kind) => {
    const f = await actor();
    await sql`update users set deleted_at=now() where id=${f.userId}`;
    await expect(insert(kind, f, 0)).rejects.toMatchObject({ code: "session_ended" });
    await expect(insert(kind, { ...f, userId: randomUUID() }, 0)).rejects.toMatchObject({ code: "session_ended" });
    expect(await sql`select id from tasks where user_id=${f.userId}`).toEqual([]);
  });

  it.each(["frozen", "restored", "deleted"])("refuses first task claim for a %s original identity", async (state) => {
    const f = await actor();
    const id = await task(f, 0);
    await sql`update users set access_version=1,frozen_at=${state === "frozen" ? new Date() : null},freeze_reason=${state === "frozen" ? "test" : null},deleted_at=${state === "deleted" ? new Date() : null} where id=${f.userId}`;
    expect((await runningSlotService.startWithinLimit({ id, jobId: id })).outcome).toBe("ended");
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "cancelled" }]);
  });

  it.each(["frozen", "restored", "deleted"])("refuses queued Timeline claim for a %s original identity", async (state) => {
    const f = await actor();
    const id = await timeline(f, 0);
    await sql`update users set access_version=1,frozen_at=${state === "frozen" ? new Date() : null},freeze_reason=${state === "frozen" ? "test" : null},deleted_at=${state === "deleted" ? new Date() : null} where id=${f.userId}`;
    expect((await runningSlotService.claimWithinLimit(id)).outcome).toBe("ended");
    expect((await timelineExecutionRepo.findById(id))?.status).toBe("cancelled");
  });

  it("preserves already running tasks after freeze", async () => {
    const f = await actor();
    const id = await task(f, 0, "running");
    await sql`update users set access_version=1,frozen_at=now(),freeze_reason='test' where id=${f.userId}`;
    expect((await runningSlotService.startWithinLimit({ id, jobId: id })).outcome).toBe("started");
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "running" }]);
  });
});


describe("freeze cancellation terminal transactions", () => {
  it("cancels only old pending tasks, releases holds and settles original node rows", async () => {
    const f = await actor(1);
    const old = await task(f, 0);
    const running = await task(f, 0, "running");
    const fresh = await task(f, 1);
    const other = await actor(); const otherTask = await task(other, 0);
    const node = await nodeTaskService.open({ projectId: f.projectId, spaceId: f.spaceId, nodeId: randomUUID(), kind: "generation", action: "generate", startedByUserId: f.userId, taskId: old, budgetMs: getNodeTaskConfig().default_budget_ms, label: "test" });
    await sql`insert into credit_holds (studio_id,actor_user_id,reference_id,amount,expires_at) values (${f.studioId},${f.userId},${old},'4',now()+interval '2 hours')`;
    expect(await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).toMatchObject({ completed: true, cancelled: 1, publishFailures: [] });
    expect(await sql`select status from tasks where id=${old}`).toEqual([{ status: "cancelled" }]);
    expect(await sql`select status from credit_holds where reference_id=${old}`).toEqual([{ status: "released" }]);
    expect(await sql`select status,error_message from node_tasks where id=${node.id}`).toEqual([{ status: "failed", error_message: "cancelled" }]);
    expect(await sql`select status from tasks where id=${running}`).toEqual([{ status: "running" }]);
    expect(await sql`select status from tasks where id in (${fresh},${otherTask})`).toEqual([{ status: "pending" }, { status: "pending" }]);
    expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).completed).toBe(true);
  });

  it("does not claim completion when real Redis cannot publish and replays the old cancellation", async () => {
    const f = await actor(1); const old = await task(f, 0);
    await nodeTaskService.open({ projectId: f.projectId, spaceId: f.spaceId, nodeId: randomUUID(), kind: "generation", action: "generate", startedByUserId: f.userId, taskId: old, budgetMs: getNodeTaskConfig().default_budget_ms, label: "test" });
    const redis = getStreamRedis(); const key = taskEventsStreamKey();
    await redis.del(key); await redis.set(key, "wrong-type");
    try {
      const first = await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 });
      expect(first.completed).toBe(false); expect(first.publishFailures).toHaveLength(1);
      expect(await sql`select status from tasks where id=${old}`).toEqual([{ status: "cancelled" }]);
    } finally { await redis.del(key); }
    expect(await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).toMatchObject({ completed: true, publishFailures: [] });
    expect(await redis.xlen(key)).toBe(1);
  });

  it("cancels queued Timeline epochs while preserving running and restored work", async () => {
    const f = await actor(1); const old = await timeline(f, 0);
    const running = await timeline(f, 0, "running"); const fresh = await timeline(f, 1);
    expect(await runningSlotService.cancelAccountTimelineBefore({ userId: f.userId, cutoffVersion: 1 })).toMatchObject({ completed: true, cancelled: 1, publishFailures: [] });
    expect((await timelineExecutionRepo.findById(old))?.status).toBe("cancelled");
    expect((await timelineExecutionRepo.findById(running))?.status).toBe("running");
    expect((await timelineExecutionRepo.findById(fresh))?.status).toBe("queued");
  });

  it("allows the original running result and idempotent zero-cost billing to finish after freeze", async () => {
    const f = await actor(); const id = await task(f, 0, "running");
    await sql`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
    expect(await taskService.markCompletedAndBill(id, { outputs: [{ value: "saved" }] }, 0, 12, null)).toBe(true);
    expect(await taskService.markCompletedAndBill(id, { outputs: [{ value: "duplicate" }] }, 0, 12, null)).toBe(false);
    expect(await sql`select status,result,billed_credits from tasks where id=${id}`).toEqual([{ status: "completed", result: { outputs: [{ value: "saved" }] }, billed_credits: 0 }]);
  });
});


/**
 * Create a deterministic gate for a separately observed PostgreSQL lock wait.
 * @returns Its wait and explicit release.
 * @throws {never} Never.
 */
function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("HTTP task admission order and destination race", () => {
  it("refuses old rowed work before holding or calling its create callback after restore", async () => {
    const f = await actor(1); let creates = 0;
    const opts = { ...f, taskId: randomUUID(), accessVersion: 0, credits: async () => null,
      create: async () => { creates++; return "unexpected"; } };
    await expect(holdRowedRun(opts)).rejects.toMatchObject({ code: "session_ended" });
    expect(creates).toBe(0);
  });

  it("refuses frozen Canvas and 3D credit admission even when own keys hold no credits", async () => {
    const f = await actor();
    await sql`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
    const opts = { ...f, accessVersion: 0, check: async () => "checked", credits: async () => null };
    await expect(admitSceneGeneration(opts)).rejects.toMatchObject({ code: "account_frozen" });
  });

  it("does not open destination rows after an earlier cancellation committed", async () => {
    const f = await actor(); const id = await task(f, 0, "cancelled");
    expect(await openGenerationTasks({ projectId: f.projectId, spaceId: f.spaceId, nodeIds: [randomUUID()], startedByUserId: f.userId, taskId: id, action: "generate", label: "test" })).toEqual([]);
    expect(await sql`select id from node_tasks where task_id=${id}`).toEqual([]);
  });

  it.each(["frozen", "restored", "deleted"])("does not open pending task destinations for a %s original epoch", async (state) => {
    const f = await actor(); const id = await task(f, 0);
    await sql`update users set access_version=1,frozen_at=${state === "frozen" ? new Date() : null},freeze_reason=${state === "frozen" ? "test" : null},deleted_at=${state === "deleted" ? new Date() : null} where id=${f.userId}`;
    expect(await openGenerationTasks({ projectId: f.projectId, spaceId: f.spaceId, nodeIds: [randomUUID()], startedByUserId: f.userId, taskId: id, action: "generate", label: "test" })).toEqual([]);
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "cancelled" }]);
    expect(await sql`select id from node_tasks where task_id=${id}`).toEqual([]);
  });

  it("rolls a held estimate back when task persistence fails in the same actor admission", async () => {
    const f = await actor(); const id = randomUUID();
    await expect(holdRowedRun({ ...f, taskId: id, accessVersion: 0, credits: async () => 0,
      create: async () => { throw new Error("test task persistence failed"); } })).rejects.toThrow("test task persistence failed");
    expect(await sql`select id from credit_holds where reference_id=${id}`).toEqual([]);
  });

  it("rolls every new destination back when a later node insert fails", async () => {
    const f = await actor(); const id = await task(f, 0); const bad = randomUUID();
    await sql.unsafe(`create function reject_account_task_destination() returns trigger language plpgsql as $$ begin raise exception 'test destination failure'; end $$`);
    await sql.unsafe(`create trigger reject_account_task_destination before insert on node_tasks for each row when (new.node_id='${bad}'::uuid) execute function reject_account_task_destination()`);
    try {
      await expect(openGenerationTasks({ projectId: f.projectId, spaceId: f.spaceId, nodeIds: [randomUUID(), bad], startedByUserId: f.userId, taskId: id, action: "generate", label: "test" })).rejects.toMatchObject({ statusCode: 503 });
      expect(await sql`select id from node_tasks where task_id=${id}`).toEqual([]);
      expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "pending" }]);
    } finally {
      await sql`drop trigger reject_account_task_destination on node_tasks`;
      await sql`drop function reject_account_task_destination()`;
    }
  });

  it("holds the actor before waiting on the Studio credit lock", async () => {
    const f = await actor(); const id = randomUUID(); const entered = gate(); const release = gate();
    await sql`insert into studio_credit_debts (studio_id,amount) values (${f.studioId},'0')`;
    const held = sql.begin(async (tx) => {
      await tx`select studio_id from studio_credit_debts where studio_id=${f.studioId} for update`;
      entered.resolve(); await release.promise;
    });
    await entered.promise;
    const admit = holdRowedRun({ ...f, taskId: id, accessVersion: 0, credits: async () => 0,
      create: () => taskRepo.createTask({ ...f, id, admittedAccessVersion: 0, taskType: "image", mode: "append", params: {} }) }).then((value) => ({ value }), (error: unknown) => ({ error }));
    let freeze: Promise<unknown> | undefined;
    try {
      await waitUntilBlockedOn(sql, ["studio_credit_debts", "for update"]);
      freeze = sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${f.userId}`}))`;
        await tx`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
      });
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
      expect(await sql`select access_version from users where id=${f.userId}`).toEqual([{ access_version: 0 }]);
    } finally { release.resolve(); await held; await freeze; await admit; }
    expect(await sql`select status,admitted_access_version from tasks where id=${id}`).toEqual([{ status: "pending", admitted_access_version: 0 }]);
  });
});


describe("account task concurrency and complete terminal work", () => {
  it("lets a first claim commit ahead of a waiting freeze and preserves that running task", async () => {
    const f = await actor(); const id = await task(f, 0); const entered = gate(); const release = gate();
    const held = sql.begin(async (tx) => { await tx`select id from tasks where id=${id} for update`; entered.resolve(); await release.promise; });
    await entered.promise;
    const claim = runningSlotService.startWithinLimit({ id, jobId: id });
    let freeze: Promise<unknown> | undefined;
    try {
      await waitUntilBlockedOn(sql, ["update", "tasks", "started_at"]);
      freeze = sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${f.userId}`}))`;
        await tx`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
      });
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
    } finally { release.resolve(); await held; await freeze; }
    expect((await claim).outcome).toBe("started");
    expect(await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).toMatchObject({ completed: true, cancelled: 0 });
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "running" }]);
  });

  it("cannot first claim behind a freeze and cancels the old pending row after the freeze commits", async () => {
    const f = await actor(); const id = await task(f, 0); const entered = gate(); const release = gate();
    const freeze = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${f.userId}`}))`;
      await tx`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
      entered.resolve(); await release.promise;
    });
    await entered.promise;
    try {
      await expect(runningSlotService.startWithinLimit({ id, jobId: id })).rejects.toMatchObject({ name: "StillRunning" });
      expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "pending" }]);
    } finally { release.resolve(); await freeze; }
    expect((await runningSlotService.startWithinLimit({ id, jobId: id })).outcome).toBe("ended");
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "cancelled" }]);
  });

  it("rolls cancellation, hold release and node terminal state back together on a real database failure", async () => {
    const f = await actor(1); const id = await task(f, 0);
    const node = await nodeTaskService.open({ projectId: f.projectId, spaceId: f.spaceId, nodeId: randomUUID(), kind: "generation", action: "generate", startedByUserId: f.userId, taskId: id, budgetMs: getNodeTaskConfig().default_budget_ms, label: "test" });
    await sql`insert into credit_holds (studio_id,actor_user_id,reference_id,amount,expires_at) values (${f.studioId},${f.userId},${id},'4',now()+interval '2 hours')`;
    await sql.unsafe(`create function reject_account_task_terminal() returns trigger language plpgsql as $$ begin raise exception 'test terminal failure'; end $$`);
    await sql.unsafe(`create trigger reject_account_task_terminal before update on node_tasks for each row when (old.id='${node.id}'::uuid) execute function reject_account_task_terminal()`);
    try {
      await expect(runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).rejects.toMatchObject({ cause: { message: "test terminal failure" } });
      expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "pending" }]);
      expect(await sql`select status from credit_holds where reference_id=${id}`).toEqual([{ status: "held" }]);
      expect(await sql`select status from node_tasks where id=${node.id}`).toEqual([{ status: "running" }]);
    } finally {
      await sql`drop trigger reject_account_task_terminal on node_tasks`;
      await sql`drop function reject_account_task_terminal()`;
    }
    expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).completed).toBe(true);
  });

  it("releases a pending planned run's existing execution and prepared pins through the original kernel", async () => {
    const f = await seedExecution(sql, "pending");
    const t = f.plan.presentationRef.source.toolInputId;
    const key = `video/${f.taskId}.prepared`;
    const [executionPin] = await sql<{ id: string }[]>`insert into presentation_pins (holder_kind,holder_id,tool_input_id) values ('execution',${f.taskId},${t}) returning id`;
    const [preparedPin] = await sql<{ id: string }[]>`insert into presentation_pins (holder_kind,holder_id,tool_input_id,prepared_key) values ('prepared',${f.taskId},${t},${key}) returning id`;
    await sql`insert into presentation_pin_objects (pin_id,storage_key) values (${executionPin!.id},${`${key}.edit`}),(${preparedPin!.id},${key})`;
    await sql`update users set access_version=1,frozen_at=now(),freeze_reason='test' where id=${f.userId}`;
    expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).cancelled).toBe(1);
    expect(await sql`select id from presentation_pins where holder_id=${f.taskId} and deleted_at is null`).toEqual([]);
    expect(await sql`select storage_key from storage_reclaim_queue where storage_key in (${key},${`${key}.edit`}) and kind='derived' order by storage_key`).toEqual([{ storage_key: key }, { storage_key: `${key}.edit` }]);
    const [row] = await sql`select status,result from tasks where id=${f.taskId}`;
    expect(row!.status).toBe("cancelled");
    expect(row!.result.miniToolExecution).toMatchObject({ status: "cancelled", error: { code: "cancelled" }, outputs: [{ result: { status: "failed", error: { code: "cancelled" } } }] });
  });

  it("ends a legacy pending analysis pin and voids only that run's unconsumed grant", async () => {
    const f = await actor(); const id = randomUUID();
    await taskRepo.claimAnalysisTask({ ...f, id, params: {} });
    const key = `video/${id}.analysis-edit`;
    const [pin] = await sql<{ id: string }[]>`insert into presentation_pins (holder_kind,holder_id,tool_input_id) values ('analysis',${id},${'a'.repeat(64)}) returning id`;
    await sql`insert into presentation_pin_objects (pin_id,storage_key) values (${pin!.id},${key})`;
    const grant = await uploadGrantService.issueUploadGrant({ projectId: f.projectId, actingUserId: f.userId, declaredSize: 0, taskType: "video", ext: ".mp4", expiresAt: new Date(Date.now() + getNodeTaskConfig().default_budget_ms), context: { generationTaskId: id } });
    await sql`update users set access_version=1,frozen_at=now(),freeze_reason='test' where id=${f.userId}`;
    expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).cancelled).toBe(1);
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "cancelled" }]);
    expect(await sql`select id from presentation_pins where holder_id=${id} and deleted_at is null`).toEqual([]);
    expect(await sql`select storage_key from storage_reclaim_queue where storage_key=${key} and kind='derived'`).toEqual([{ storage_key: key }]);
    expect(await sql`select failure_reason,voided_at is not null as voided from upload_grants where storage_key=${grant.key}`).toEqual([{ failure_reason: "cancelled", voided: true }]);
  });

  it("finishes and charges an accepted running result exactly once after the actor freezes", async () => {
    const f = await actor(); const id = await task(f, 0, "running");
    const lot = await seedDesignatedLot(sql, f, 10);
    await sql`insert into credit_holds (studio_id,actor_user_id,reference_id,amount,expires_at) values (${f.studioId},${f.userId},${id},'4',now()+interval '2 hours')`;
    await sql`update users set access_version=1,frozen_at=now(),freeze_reason='test' where id=${f.userId}`;
    const charge = { actorUserId: f.userId, projectId: f.projectId, amount: 2, releaseHold: id };
    expect(await taskService.markCompletedAndBill(id, { outputs: [{ value: "delivered" }] }, 2, 12, charge)).toBe(true);
    const [request] = await sql<{ id: string }[]>`select id from credit_charge_requests where reference_id=${id}`;
    await creditLotService.settleCharge(request!.id);
    expect(await taskService.markCompletedAndBill(id, {}, 2, 12, charge)).toBe(false);
    expect(await sql`select remaining_credits from credit_lots where id=${lot}`).toEqual([{ remaining_credits: '8.000000' }]);
    expect(await sql`select status from credit_charge_requests where reference_id=${id}`).toEqual([{ status: "settled" }]);
    expect(await sql`select status from credit_holds where reference_id=${id}`).toEqual([{ status: "released" }]);
    expect(await sql`select result from tasks where id=${id}`).toEqual([{ result: { outputs: [{ value: "delivered" }] } }]);
  });

  it("allows another member of the same Studio to start work while its admin is frozen", async () => {
    const admin = await actor(); const member = await actor();
    await sql`insert into project_members (project_id,user_id,role) values (${admin.projectId},${member.userId},'editor')`;
    const f = { ...admin, userId: member.userId };
    const id = await task(f, 0);
    await sql`update users set access_version=1,frozen_at=now(),freeze_reason='test' where id=${admin.userId}`;
    expect((await runningSlotService.startWithinLimit({ id, jobId: id })).outcome).toBe("started");
    expect(await sql`select role from studio_members where studio_id=${admin.studioId} and user_id=${admin.userId}`).toEqual([{ role: "admin" }]);
    expect(await sql`select status from tasks where id=${id}`).toEqual([{ status: "running" }]);
  });

  it("starts restored work under its own new epoch while the old cutoff finishes", async () => {
    const f = await actor(1); const old = await task(f, 0); const fresh = await task(f, 1); const freshTimeline = await timeline(f, 1);
    expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).cancelled).toBe(1);
    expect((await runningSlotService.startWithinLimit({ id: old, jobId: old })).outcome).toBe("ended");
    expect((await runningSlotService.startWithinLimit({ id: fresh, jobId: fresh })).outcome).toBe("started");
    expect((await runningSlotService.claimWithinLimit(freshTimeline)).outcome).toBe("started");
    expect(await sql`select admitted_access_version from tasks where id=${fresh}`).toEqual([{ admitted_access_version: 1 }]);
  });

  it("keeps cutoff cleanup invariant across accepted epochs and terminal states", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 5 }), fc.array(fc.record({ version: fc.integer({ min: 0, max: 5 }), status: fc.constantFrom("pending", "running", "completed", "cancelled") }), { minLength: 1, maxLength: 8 }), async (cutoff, seeds) => {
      const f = await actor(cutoff);
      const rows = await Promise.all(seeds.map(async (seed) => ({ id: await task(f, seed.version, seed.status), ...seed })));
      expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: cutoff })).completed).toBe(true);
      for (const row of rows) expect(await sql`select status from tasks where id=${row.id}`).toEqual([{ status: row.status === "pending" && row.version < cutoff ? "cancelled" : row.status }]);
    }), { numRuns: 12, seed: 189 });
  });
});


describe("Timeline original identity and terminal announcement", () => {
  it("persists the original Timeline admission epoch and refuses an old identity after restore", async () => {
    const f = await actor(3);
    const input = { projectId: f.projectId, spaceId: f.spaceId, actorUserId: f.userId, admittedAccessVersion: 3,
      kind: "web_animation_create" as const, engine: "deepseek" as const, actionId: randomUUID(), input: {}, inputHash: "test", deadlineAt: new Date(Date.now() + getNodeTaskConfig().default_budget_ms), origin: "web_animation_space" as const };
    const row = await timelineExecutionRepo.insert(input);
    expect(await sql`select admitted_access_version from timeline_executions where id=${row!.id}`).toEqual([{ admitted_access_version: 3 }]);
    await expect(timelineExecutionRepo.insert({ ...input, actionId: randomUUID(), admittedAccessVersion: 2 })).rejects.toMatchObject({ code: "session_ended" });
    await sql`update users set frozen_at=now(),freeze_reason='test',access_version=4 where id=${f.userId}`;
    await expect(timelineExecutionRepo.insert({ ...input, actionId: randomUUID() })).rejects.toMatchObject({ code: "account_frozen" });
  });

  it("replays a cancelled Timeline announcement after real Redis rejects its first publish", async () => {
    const f = await actor(1); const old = await timeline(f, 0, "awaiting_landing");
    const redis = getStreamRedis(); const key = taskEventsStreamKey();
    await redis.del(key); await redis.set(key, "wrong-type");
    try {
      const outcome = await runningSlotService.cancelAccountTimelineBefore({ userId: f.userId, cutoffVersion: 1 });
      expect(outcome.completed).toBe(false); expect(outcome.publishFailures).toHaveLength(1);
      expect((await timelineExecutionRepo.findById(old))?.status).toBe("cancelled");
    } finally { await redis.del(key); }
    expect(await runningSlotService.cancelAccountTimelineBefore({ userId: f.userId, cutoffVersion: 1 })).toMatchObject({ completed: true, cancelled: 0, publishFailures: [] });
    expect(await redis.xlen(key)).toBe(1);
  });

  it("keeps a Timeline claim that committed before freeze and its original fence can finish", async () => {
    const f = await actor(); const id = await timeline(f, 0); const entered = gate(); const release = gate();
    const held = sql.begin(async (tx) => { await tx`select id from timeline_executions where id=${id} for update`; entered.resolve(); await release.promise; });
    await entered.promise;
    const claim = runningSlotService.claimWithinLimit(id);
    let freeze: Promise<unknown> | undefined;
    try {
      await waitUntilBlockedOn(sql, ["update", "timeline_executions", "attempt"]);
      freeze = sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${f.userId}`}))`;
        await tx`update users set frozen_at=now(),freeze_reason='test',access_version=1 where id=${f.userId}`;
      });
      await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]);
    } finally { release.resolve(); await held; await freeze; }
    const outcome = await claim;
    expect(outcome.outcome).toBe("started");
    expect((await runningSlotService.cancelAccountTimelineBefore({ userId: f.userId, cutoffVersion: 1 })).cancelled).toBe(0);
    const row = await timelineExecutionRepo.findById(id);
    const resumed = await timelineExecutionRepo.transition({ id, event: { type: "retry" } });
    expect(resumed.applied).toBe(true); expect(resumed.row.status).toBe("running"); expect(resumed.row.deadlineAt).toBe(row!.deadlineAt);
    const result = await timelineExecutionRepo.transition({ id, event: { type: "failure", fence: resumed.row.fence, reason: "provider_failed" } });
    expect(result.applied).toBe(true); expect(result.row.status).toBe("failed");
  });

  it("cleans multiple pages without touching a restored epoch or another member", async () => {
    const f = await actor(1); const other = await actor();
    const old: string[] = []; const oldTimeline: string[] = [];
    for (let n = 0; n < 103; n++) { old.push(await task(f, 0)); oldTimeline.push(await timeline(f, 0)); }
    const fresh = await task(f, 1); const freshTimeline = await timeline(f, 1); const otherTimeline = await timeline(other, 0);
    const lateTask = [...old].sort()[50]!; const lateTimeline = [...oldTimeline].sort()[50]!;
    const taskFirst = await sql`explain (analyze,buffers,format json) select id from tasks where user_id=${f.userId} and admitted_access_version<1 and status in ('pending','cancelled') order by id limit 100`;
    const taskLate = await sql`explain (analyze,buffers,format json) select id from tasks where user_id=${f.userId} and admitted_access_version<1 and status in ('pending','cancelled') and id>${lateTask}::uuid order by id limit 100`;
    const timelineFirst = await sql`explain (analyze,buffers,format json) select id from timeline_executions where actor_user_id=${f.userId} and admitted_access_version<1 and status in ('awaiting_landing','queued','cancelled') and deleted_at is null order by id limit 100`;
    const timelineLate = await sql`explain (analyze,buffers,format json) select id from timeline_executions where actor_user_id=${f.userId} and admitted_access_version<1 and status in ('awaiting_landing','queued','cancelled') and deleted_at is null and id>${lateTimeline}::uuid order by id limit 100`;
    writeFileSync(join(tmpdir(), "backoffice189-task-pagination-plans.json"), JSON.stringify({ taskFirst, taskLate, timelineFirst, timelineLate }, null, 2));
    expect((await runningSlotService.cancelAccountTasksBefore({ userId: f.userId, cutoffVersion: 1 })).cancelled).toBe(103);
    expect((await runningSlotService.cancelAccountTimelineBefore({ userId: f.userId, cutoffVersion: 1 })).cancelled).toBe(103);
    expect(await sql`select count(*)::int as n from tasks where id=any(${old}) and status='cancelled'`).toEqual([{ n: 103 }]);
    expect(await sql`select count(*)::int as n from timeline_executions where id=any(${oldTimeline}) and status='cancelled'`).toEqual([{ n: 103 }]);
    expect(await sql`select status from tasks where id=${fresh}`).toEqual([{ status: "pending" }]);
    expect((await timelineExecutionRepo.findById(freshTimeline))?.status).toBe("queued");
    expect((await timelineExecutionRepo.findById(otherTimeline))?.status).toBe("queued");
  });
});
