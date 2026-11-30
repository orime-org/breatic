// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { initCore, loadLocales } from "@breatic/core";
import { assetRepo } from "@breatic/domain";
import { issueUploadTicket, type TicketItem } from "@server/modules/asset/upload-ticket.service.js";
import { waitUntilBlockedOn } from "./lock-probe.js";

let sql: ReturnType<typeof postgres>;
beforeAll(() => { initCore(process.env); loadLocales(); sql = postgres(inject("DATABASE_URL"), { max: 4 }); });
afterAll(async () => { await sql?.end({ timeout: 1 }); });

/** Seed a real owner, Project and already stored picture without any Project references. */
async function owner(): Promise<{ userId: string; studioId: string; projectId: string; hash: string }> {
  const userId = randomUUID(), studioId = randomUUID(), projectId = randomUUID(), hash = randomUUID().replaceAll("-", "").repeat(2);
  await sql`insert into users(id,email,email_verified) values(${userId},${`${userId}@example.test`},true)`;
  await sql`insert into studios(id,slug,name,type,created_by_user_id) values(${studioId},${studioId},'Dedup admission','personal',${userId})`;
  await sql`insert into studio_members(studio_id,user_id,role) values(${studioId},${userId},'admin')`;
  await sql`insert into projects(id,slug,name,studio_id,created_by_user_id) values(${projectId},${projectId},'Dedup admission',${studioId},${userId})`;
  await sql`insert into project_members(project_id,user_id,role) values(${projectId},${userId},'owner')`;
  await assetRepo.registerWithDedup({ studioId, producedByUserId: userId, contentHash: hash, storageKey: `image/${randomUUID()}.png`, fileUrl: `https://assets.example.test/${hash}.png`, sizeBytes: 128, mimeType: "image/png", kind: "image", source: "upload" });
  return { userId, studioId, projectId, hash };
}

/** Ask the actual dedup lane with the original authenticated identity. */
function reuse(who: Awaited<ReturnType<typeof owner>>, purpose?: TicketItem["purpose"], accessVersion = 0): ReturnType<typeof issueUploadTicket> {
  return issueUploadTicket({ userId: who.userId, studioId: who.studioId, ...(purpose === "studio_avatar" ? {} : { projectId: who.projectId }), accountIdentity: { userId: who.userId, accessVersion } },
    { filename: "held.png", content_type: "image/png", size: 128, client_hash: who.hash, ...(purpose === undefined ? { node_id: randomUUID(), space_id: randomUUID() } : { purpose }) }, async () => true);
}

/** Verify refusal kept the original stored asset but wrote no user edit or new upload. */
async function unchanged(who: Awaited<ReturnType<typeof owner>>): Promise<void> {
  const [rows] = await sql`select
    (select count(*)::int from project_asset_refs where project_id=${who.projectId}) as refs,
    (select count(*)::int from node_tasks where started_by_user_id=${who.userId}) as tasks,
    (select count(*)::int from upload_grants where user_id=${who.userId}) as grants,
    (select count(*)::int from account_activity_events where user_id=${who.userId}) as activity,
    (select thumbnail_url from projects where id=${who.projectId}) as cover,
    (select avatar_url from studios where id=${who.studioId}) as avatar`;
  expect(rows).toEqual({ refs: 0, tasks: 0, grants: 0, activity: 0, cover: null, avatar: null });
}

describe("dedup is new user work even though it opens no upload grant", () => {
  it.each([undefined, "project_cover", "studio_avatar"] as const)("refuses frozen dedup for %s before any edit", async (purpose) => {
    const who = await owner(); await sql`update users set frozen_at=now(),freeze_reason='Dedup admission',access_version=1 where id=${who.userId}`;
    await expect(reuse(who, purpose)).rejects.toMatchObject({ code: "account_frozen" });
    await unchanged(who);
  });

  it("does not upgrade a restored account's old dedup identity and accepts only its new identity", async () => {
    const who = await owner(); await sql`update users set access_version=1 where id=${who.userId}`;
    await expect(reuse(who, "project_cover")).rejects.toMatchObject({ code: "session_ended" });
    await unchanged(who);
    await expect(reuse(who, "project_cover", 1)).resolves.toMatchObject({ kind: "alreadyExists" });
  });

  it("waits for the earlier actor decision and refuses its dedup writes when freeze wins", async () => {
    const who = await owner(); let release!: () => void, held!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; }); const locked = new Promise<void>((resolve) => { held = resolve; });
    const freezing = sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${who.userId}`}))`; held(); await gate;
      await tx`update users set frozen_at=now(),freeze_reason='Earlier dedup freeze',access_version=1 where id=${who.userId}`;
    });
    await locked; const request = reuse(who, "studio_avatar").catch((error: unknown) => error);
    try { await waitUntilBlockedOn(sql, ["pg_advisory_xact_lock", "hashtext"]); }
    finally { release(); await freezing; }
    expect(await request).toMatchObject({ code: "account_frozen" }); await unchanged(who);
  });

  it("keeps the admitted dedup edit when only its best-effort history SQL fails", async () => {
    const who = await owner(); const constraint = `dedup_history_${randomUUID().replaceAll("-", "")}`;
    await sql.unsafe(`alter table node_history add constraint ${constraint} check (user_id <> '${who.userId}')`);
    try {
      await expect(reuse(who)).resolves.toMatchObject({ kind: "alreadyExists" });
      const [row] = await sql`select status,node_history_id from node_tasks where started_by_user_id=${who.userId}`;
      expect(row).toEqual({ status: "done", node_history_id: null });
      const [references] = await sql`select count(*)::int as count from project_asset_refs where project_id=${who.projectId} and deleted_at is null`;
      expect(references).toEqual({ count: 1 });
    } finally { await sql.unsafe(`alter table node_history drop constraint ${constraint}`); }
  });
});
