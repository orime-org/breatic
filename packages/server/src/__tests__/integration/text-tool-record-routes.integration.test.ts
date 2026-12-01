// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { closeAccountConsumers, getRedis, initCore, loadLocales, sessionCookieName, setSession } from "@breatic/core";
import type { Hono } from "hono";
import { insertAcceptedTextRun, finalizeTextToolRun } from "@server/modules/text-tool-run/text-tool-run.repo.js";

let sql: ReturnType<typeof postgres>;
let app: Hono;

/** Create real identities and a Project whose source Document need not still exist. */
async function accountProject(): Promise<{ userId: string; otherId: string; projectId: string; runId: string }> {
  const userId = randomUUID(); const otherId = randomUUID(); const studioId = randomUUID(); const projectId = randomUUID(); const runId = randomUUID();
  for (const id of [userId, otherId]) await sql`insert into users(id,email,email_verified) values(${id},${`${id}@example.test`},true)`;
  await sql`insert into studios(id,slug,name,type,created_by_user_id) values(${studioId},${studioId},'Text route test','personal',${userId})`;
  await sql`insert into studio_members(studio_id,user_id,role) values(${studioId},${userId},'admin')`;
  await sql`insert into projects(id,slug,name,studio_id,created_by_user_id) values(${projectId},${projectId},'Text route test',${studioId},${userId})`;
  await sql`insert into project_members(project_id,user_id,role) values(${projectId},${userId},'owner'),(${projectId},${otherId},'viewer')`;
  await insertAcceptedTextRun({ id: runId, userId, projectId, spaceId: randomUUID(), accessVersion: 0, tool: "polish", options: {} });
  await finalizeTextToolRun({ id: runId, status: "completed", result: "Private saved answer", tokens: 5, stopReason: "freeze" });
  return { userId, otherId, projectId, runId };
}

/** Sign in through the real versioned Redis store. */
async function cookie(userId: string): Promise<string> { const token = randomUUID(); await setSession(getRedis(), token, userId); return `${sessionCookieName()}=${token}`; }

beforeAll(async () => {
  initCore(process.env); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 4 });
  const { createApp } = await import("@server/app.js"); app = createApp();
});
afterAll(async () => { await closeAccountConsumers(); await sql?.end({ timeout: 1 }); });

describe("current-person text record HTTP reads", () => {
  it("lists metadata and reads a private result without a current source Document", async () => {
    const target = await accountProject(); const Cookie = await cookie(target.userId);
    const list = await app.request(`/api/v1/mini-tools/text/runs?project_id=${target.projectId}`, { headers: { Cookie } });
    expect(list.status).toBe(200);
    const page = await list.json(); expect(page).toMatchObject({ data: { runs: [{ id: target.runId, status: "completed" }], hasMore: false } });
    expect(JSON.stringify(page)).not.toContain("Private saved answer");
    const detail = await app.request(`/api/v1/mini-tools/text/runs/${target.runId}?project_id=${target.projectId}`, { headers: { Cookie } });
    expect(detail.status).toBe(200); expect(await detail.json()).toMatchObject({ data: { id: target.runId, result: "Private saved answer" } });
  });
  it("does not grant another member or Project owner the actor's private text", async () => {
    const target = await accountProject(); const Cookie = await cookie(target.otherId);
    for (const role of ["viewer", "owner"]) {
      if (role === "owner") await sql`update project_members set role='editor' where project_id=${target.projectId} and user_id=${target.userId}`;
      await sql`update project_members set role=${role} where project_id=${target.projectId} and user_id=${target.otherId}`;
      const detail = await app.request(`/api/v1/mini-tools/text/runs/${target.runId}?project_id=${target.projectId}`, { headers: { Cookie } });
      expect(detail.status).toBe(404);
      const list = await app.request(`/api/v1/mini-tools/text/runs?project_id=${target.projectId}`, { headers: { Cookie } });
      expect(list.status).toBe(200); expect(await list.json()).toMatchObject({ data: { runs: [] } });
    }
  });
  it("allows archived viewer reads and restored new sessions to read an old accepted epoch", async () => {
    const target = await accountProject();
    await sql`update projects set archived_at=now(),archived_by_user_id=${target.userId} where id=${target.projectId}`;
    await sql`update users set access_version=1 where id=${target.userId}`;
    const detail = await app.request(`/api/v1/mini-tools/text/runs/${target.runId}?project_id=${target.projectId}`, { headers: { Cookie: await cookie(target.userId) } });
    expect(detail.status).toBe(200); expect(await detail.json()).toMatchObject({ data: { result: "Private saved answer", status: "completed" } });
  });
  it("refuses absent sessions and invalidates an old session after freeze", async () => {
    const target = await accountProject(); const Cookie = await cookie(target.userId);
    const path = `/api/v1/mini-tools/text/runs/${target.runId}?project_id=${target.projectId}`;
    expect((await app.request(path)).status).toBe(401);
    await sql`update users set frozen_at=now(),freeze_reason='Test freeze',access_version=1 where id=${target.userId}`;
    expect((await app.request(path, { headers: { Cookie } })).status).toBe(401);
  });
});
