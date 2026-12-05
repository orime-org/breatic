// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { closeAccountConsumers, createAccountConsumerRuntime, env, getRedis, getStreamRedis, initCore, loadLocales, readSessionIdentity, setSession, startAccountConsumers, taskEventsStreamKey, getNodeTaskConfig, type AccountConsumerRuntime } from "@breatic/core";
import { nodeTaskService } from "@breatic/domain";
import { runAccountFreezeEffects } from "@server/modules/account-management/account-management-effects.js";
import { chatQueue } from "@server/modules/chat-queue/chat-queue.service.js";

let sql: ReturnType<typeof postgres>;
const runtimes: AccountConsumerRuntime[] = [];
const releases: Array<() => void> = [];
const errors: unknown[] = [];
beforeAll(() => { initCore({ ...process.env, CHARGING_ENABLED: "true" }); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 5 }); });
beforeEach(async () => { await startAccountConsumers((error) => errors.push(error)); });
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  for (const runtime of runtimes.splice(0)) await runtime.close();
  await closeAccountConsumers();
});
afterAll(async () => { await sql.end({ timeout: 1 }); expect(errors).toEqual([]); });

/** One real isolated actor with original queue, generation and Timeline ownership. */
async function fixture(): Promise<{ userId: string; studioId: string; projectId: string; spaceId: string; conversationId: string }> {
  const userId = randomUUID(); const studioId = randomUUID(); const projectId = randomUUID(); const conversationId = randomUUID();
  await sql`INSERT INTO users(id,email) VALUES(${userId},${`${userId}@example.test`})`;
  await sql`INSERT INTO studios(id,name,slug,type,created_by_user_id) VALUES(${studioId},'Freeze effects',${`ef-${studioId}`},'personal',${userId})`;
  await sql`INSERT INTO studio_members(studio_id,user_id,role) VALUES(${studioId},${userId},'admin')`;
  await sql`INSERT INTO projects(id,name,slug,studio_id,created_by_user_id) VALUES(${projectId},'Freeze effects',${`ef-${projectId}`},${studioId},${userId})`;
  await sql`INSERT INTO project_members(project_id,user_id,role) VALUES(${projectId},${userId},'owner')`;
  await sql`INSERT INTO conversations(id,user_id,project_id,role_preset,role_prompt) VALUES(${conversationId},${userId},${projectId},'general','')`;
  return { userId, studioId, projectId, conversationId, spaceId: randomUUID() };
}
/** An already accepted work row, independent of current request admission. */
async function task(f: Awaited<ReturnType<typeof fixture>>, version: number, status = "pending"): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO tasks(id,user_id,project_id,space_id,task_type,mode,params,admitted_access_version,status,started_at) VALUES(${id},${f.userId},${f.projectId},${f.spaceId},'image','append','{}',${version},${status},${status === "running" ? new Date() : null})`;
  return id;
}
/** An accepted Timeline execution using the product's existing row schema. */
async function timeline(f: Awaited<ReturnType<typeof fixture>>, version: number): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO timeline_executions(id,project_id,space_id,actor_user_id,kind,engine,action_id,input,input_hash,deadline_at,origin,admitted_access_version,status) VALUES(${id},${f.projectId},${f.spaceId},${f.userId},'web_animation_create','deepseek',${randomUUID()},'{}','hash',now()+interval '2 hours','web_animation_space',${version},'queued')`;
  return id;
}
/** Commit authority before calling the effect observer, under its actual actor lock. */
async function freeze(userId: string): Promise<{ key: string; userId: string; cutoffVersion: number }> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`running-tasks:${userId}`}))`;
    await tx`UPDATE users SET frozen_at=now(),freeze_reason='effects integration',access_version=1 WHERE id=${userId}`;
  });
  return { key: `bo-${randomUUID()}`, userId, cutoffVersion: 1 };
}
/** Independent real Redis subscriber and registry boot. */
function boot(): AccountConsumerRuntime {
  const runtime = createAccountConsumerRuntime({ instanceId: randomUUID(), bootId: randomUUID(), onError: (error) => errors.push(error) });
  runtimes.push(runtime); return runtime;
}

describe("complete freeze effects with actual PostgreSQL and cross-boot Redis confirmations", () => {
  it("keeps stop acknowledgement pending, then completes and preserves restored new work on old-key replay", async () => {
    const f = await fixture(); const token = randomUUID(); await setSession(getRedis(), token, f.userId);
    const oldTask = await task(f, 0); const running = await task(f, 0, "running"); const oldTimeline = await timeline(f, 0);
    await sql`INSERT INTO credit_holds(studio_id,actor_user_id,reference_id,amount,expires_at) VALUES(${f.studioId},${f.userId},${oldTask},'4',now()+interval '2 hours')`;
    await chatQueue().enqueue(f.conversationId, { id: randomUUID(), userId: f.userId, accessVersion: 0, acceptLanguage: "en", sentAt: new Date().toISOString(), message: "old", attached_chips: [] });
    let finish!: () => void; const finalizer = new Promise<void>((resolve) => { finish = resolve; }); releases.push(finish);
    const one = boot(); const two = boot(); let stopped = 0; let restoredStopped = 0;
    await one.register({ userId: f.userId, accessVersion: 0, kind: "agent", stop: async () => { stopped += 1; await finalizer; }, onError: (error) => errors.push(error) });
    await two.register({ userId: f.userId, accessVersion: 0, kind: "collab", stop: () => { stopped += 1; }, onError: (error) => errors.push(error) });
    const control = await freeze(f.userId);
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "pending", progress: { sessions: true, tasks: true, agent: false, connections: false } });
    expect(await getRedis().get(`${env.ENV}:session:${token}`)).toBeNull();
    expect(await sql`SELECT status FROM credit_holds WHERE reference_id=${oldTask}`).toEqual([{ status: "released" }]);
    expect(await sql`SELECT status FROM tasks WHERE id=${running}`).toEqual([{ status: "running" }]);
    expect(await sql`SELECT status FROM tasks WHERE id=${oldTask}`).toEqual([{ status: "cancelled" }]);
    expect(await sql`SELECT status FROM timeline_executions WHERE id=${oldTimeline}`).toEqual([{ status: "cancelled" }]);
    expect(await chatQueue().pending(f.conversationId)).toEqual([]);
    finish();
    await expect.poll(async () => (await runAccountFreezeEffects(control)).status).toBe("completed");
    expect(stopped).toBe(2);
    await sql`UPDATE users SET frozen_at=NULL,freeze_reason=NULL WHERE id=${f.userId}`;
    const freshToken = randomUUID(); await setSession(getRedis(), freshToken, f.userId);
    const freshTask = await task(f, 1); const freshTimeline = await timeline(f, 1);
    const fresh = await one.register({ userId: f.userId, accessVersion: 1, kind: "agent", stop: () => { restoredStopped += 1; }, onError: (error) => errors.push(error) });
    await chatQueue().enqueue(f.conversationId, { id: randomUUID(), userId: f.userId, accessVersion: 1, acceptLanguage: "en", sentAt: new Date().toISOString(), message: "fresh", attached_chips: [] });
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "completed", progress: { sessions: true, tasks: true, agent: true, connections: true } });
    expect(await readSessionIdentity(getRedis(), freshToken)).toEqual({ userId: f.userId, accessVersion: 1 });
    expect(fresh.isActive()).toBe(true); expect(restoredStopped).toBe(0);
    expect((await chatQueue().pending(f.conversationId)).map((value) => value.accessVersion)).toEqual([1]);
    expect(await sql`SELECT status FROM tasks WHERE id=${freshTask}`).toEqual([{ status: "pending" }]);
    expect(await sql`SELECT status FROM timeline_executions WHERE id=${freshTimeline}`).toEqual([{ status: "queued" }]);
    await fresh.release();
  });

  it("retains real failed task publication as partial progress and replays the original cancellation", async () => {
    const f = await fixture(); const old = await task(f, 0);
    await nodeTaskService.open({ projectId: f.projectId, spaceId: f.spaceId, nodeId: randomUUID(), kind: "generation", action: "generate", startedByUserId: f.userId, taskId: old, budgetMs: getNodeTaskConfig().default_budget_ms, label: "effects" });
    const control = await freeze(f.userId); const redis = getStreamRedis(); const key = taskEventsStreamKey();
    await redis.del(key); await redis.set(key, "wrong-type");
    try {
      expect(await runAccountFreezeEffects(control)).toEqual({ status: "pending", progress: { sessions: true, tasks: false, agent: true, connections: true } });
      expect(await sql`SELECT status FROM tasks WHERE id=${old}`).toEqual([{ status: "cancelled" }]);
    } finally { await redis.del(key); }
    expect(await runAccountFreezeEffects(control)).toEqual({ status: "completed", progress: { sessions: true, tasks: true, agent: true, connections: true } });
  });
});
