// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { closeAccountConsumers, requestAccountConsumerFreeze, initCore } from "@breatic/core";
import { insertAcceptedTextRun, getTextRun, listTextRuns, finalizeTextToolRun } from "@server/modules/text-tool-run/text-tool-run.repo.js";

import { acceptTextRun, consumeAcceptedTextRun } from "@server/modules/text-tool-run/text-tool-run.service.js";
import type { TextToolEvent } from "@server/modules/text-tool/text-tool.service.js";
import { serializeCreditMicro } from "@breatic/shared";

let sql: ReturnType<typeof postgres>;

/** Create the product identities whose accepted private results the test owns. */
async function identities(): Promise<{ userId: string; projectId: string; spaceId: string }> {
  const userId = randomUUID();
  const studioId = randomUUID();
  const projectId = randomUUID();
  await sql`insert into users(id,email) values(${userId},${`${userId}@example.test`})`;
  await sql`insert into studios(id,created_by_user_id,slug,name,type) values(${studioId},${userId},${studioId},'Text run test','personal')`;
  await sql`insert into projects(id,studio_id,slug,name,created_by_user_id) values(${projectId},${studioId},${projectId},'Text run test',${userId})`;
  return { userId, projectId, spaceId: randomUUID() };
}

beforeAll(() => { initCore(process.env); sql = postgres(inject("DATABASE_URL"), { max: 4 }); });
afterAll(async () => { await closeAccountConsumers(); await sql?.end({ timeout: 1 }); });

describe("private durable text runs", () => {
  it("keeps a genuinely admitted producer after unified freeze and refuses an old restored admission", async () => {
    const target = await identities(); const id = randomUUID(); const errors: unknown[] = [];
    const accepted = await acceptTextRun({ ...target, id, accessVersion: 0, tool: "polish", options: {} }, (error) => errors.push(error));
    try {
      expect(await getTextRun(target.userId, target.projectId, id)).toMatchObject({ status: "running" });
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${`running-tasks:${target.userId}`}))`;
        await tx`update users set frozen_at=now(),freeze_reason='Text acceptance test',access_version=1 where id=${target.userId}`;
      });
      const control = { key: `bo-${randomUUID()}`, userId: target.userId, cutoffVersion: 1 };
      await vi.waitFor(async () => expect(await requestAccountConsumerFreeze(control)).toEqual({ status: "completed" }));
      expect(accepted.consumer.isActive()).toBe(false);
      expect(accepted.control.outputSignal.aborted).toBe(true);
      expect(accepted.control.producerSignal.aborted).toBe(false);
      /** The upstream computation continues after the output consumer has stopped. */
      async function* original(): AsyncGenerator<TextToolEvent> {
        yield { type: "text_delta", text: "Original accepted answer" };
        yield { type: "done", tokens: 42, creditsUsed: serializeCreditMicro(0n) };
      }
      const deliver = vi.fn();
      await consumeAcceptedTextRun({ id, control: accepted.control, events: original(), finalize: finalizeTextToolRun, deliver, onDeliveryError: (error) => errors.push(error) });
      expect(deliver).not.toHaveBeenCalled();
      expect(await getTextRun(target.userId, target.projectId, id)).toMatchObject({ status: "completed", result: "Original accepted answer", knownUsage: { tokens: 42 } });
      await sql`update users set frozen_at=null,freeze_reason=null where id=${target.userId}`;
      const staleId = randomUUID();
      await expect(acceptTextRun({ ...target, id: staleId, accessVersion: 0, tool: "polish", options: {} }, (error) => errors.push(error))).rejects.toMatchObject({ code: "session_ended" });
      expect(await getTextRun(target.userId, target.projectId, staleId)).toBe(null);
      const fresh = await acceptTextRun({ ...target, id: randomUUID(), accessVersion: 1, tool: "polish", options: {} }, (error) => errors.push(error));
      try { expect(fresh.consumer.isActive()).toBe(true); }
      finally { await fresh.consumer.release(); }
      expect(errors).toEqual([]);
    } finally { await accepted.consumer.release(); }
  });
  it("keeps an accepted run and reads its result after the account's epoch changes", async () => {
    const target = await identities();
    const id = randomUUID();
    await insertAcceptedTextRun({ ...target, id, accessVersion: 0, tool: "polish", options: {} });
    expect(await getTextRun(target.userId, target.projectId, id)).toMatchObject({ id, status: "running", result: "", finishedAt: null });
    await sql`update users set access_version=1 where id=${target.userId}`;
    expect(await finalizeTextToolRun({ id, status: "completed", result: "Original accepted answer", tokens: 42, stopReason: "freeze" })).toBe(true);
    expect(await getTextRun(target.userId, target.projectId, id)).toMatchObject({ id, status: "completed", result: "Original accepted answer", knownUsage: { tokens: 42 } });
    expect(await getTextRun(randomUUID(), target.projectId, id)).toBe(null);
    expect(await getTextRun(target.userId, randomUUID(), id)).toBe(null);
  });
  it("does not overwrite a terminal result on repeated or competing finalization", async () => {
    const target = await identities();
    const id = randomUUID();
    await insertAcceptedTextRun({ ...target, id, accessVersion: 0, tool: "custom", options: {} });
    expect(await finalizeTextToolRun({ id, status: "aborted", result: "Accepted partial", tokens: 5, stopReason: "client_left_or_stop" })).toBe(true);
    expect(await finalizeTextToolRun({ id, status: "completed", result: "Wrong later answer", tokens: 100, stopReason: null })).toBe(false);
    expect(await getTextRun(target.userId, target.projectId, id)).toMatchObject({ status: "aborted", result: "Accepted partial", knownUsage: { tokens: 5 } });
  });
  it("never puts private result or instructions in metadata and filters by actor, Project and optional Space", async () => {
    const target = await identities();
    const id = randomUUID();
    await insertAcceptedTextRun({ ...target, id, accessVersion: 0, tool: "translate", options: { language: "ja", instructions: "Private instructions" } });
    await finalizeTextToolRun({ id, status: "completed", result: "Private result", tokens: null, stopReason: null });
    const page = await listTextRuns({ ...target, pageSize: 25 });
    expect(page).toMatchObject({ runs: [{ id, options: { language: "ja" }, status: "completed" }], hasMore: false, nextCursor: null });
    expect(JSON.stringify(page)).not.toContain("Private");
    expect(page.runs[0]).not.toHaveProperty("result");
    expect((await listTextRuns({ ...target, userId: randomUUID(), pageSize: 25 })).runs).toEqual([]);
    expect((await listTextRuns({ ...target, spaceId: randomUUID(), pageSize: 25 })).runs).toEqual([]);
  });
  it("pages rows sharing a millisecond without losing database microseconds", async () => {
    const target = await identities();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) await insertAcceptedTextRun({ ...target, id, accessVersion: 0, tool: "polish", options: {} });
    for (let i = 0; i < ids.length; i++) await sql`update text_tool_runs set created_at=${`2026-11-30T00:00:00.00000${i + 1}Z`}::timestamptz where id=${ids[i]!}`;
    const first = await listTextRuns({ ...target, pageSize: 2 });
    expect(first.runs.map((run) => run.id)).toEqual([ids[2], ids[1]]);
    expect(first.hasMore).toBe(true);
    const cursor = JSON.parse(first.nextCursor!) as { id: string; createdAt: string };
    expect(cursor).toEqual({ id: ids[1], createdAt: "2026-11-30T00:00:00.000002Z" });
    const second = await listTextRuns({ ...target, pageSize: 2, cursor });
    expect(second.runs.map((run) => run.id)).toEqual([ids[0]]);
    expect(second).toMatchObject({ hasMore: false, nextCursor: null });
  });
});
