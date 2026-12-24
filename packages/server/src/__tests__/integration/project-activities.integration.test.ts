// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Project activity feed — real-PG integration (ADR 2026-07-04
 * project-activity-feed).
 *
 * Pins the data invariants unit mocks cannot:
 *   - generation idempotency: two inserts with one taskId → ONE row
 *     (partial UNIQUE + ON CONFLICT), the billed-redelivery guard;
 *   - keyset pagination: page walk is stable when NEW rows land
 *     between page fetches (the reason offset pagination was rejected);
 *   - actor names resolve through the personal-studio join;
 *   - restore consumption: consumeRestoreAndAppend flips restored and
 *     appends the space:restored row in one transaction.
 */

import { describe, it, expect, beforeAll, afterAll, inject, vi } from "vitest";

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
import {
  initCore,
  getRedis,
  setSession,
  sessionCookieName,
  loadLocales,
  projectActivitiesRepo,
  getStorageAdapter,
} from "@breatic/core";
import { z } from "zod";
import {
  ProjectActivityEntrySchema,
  type ProjectActivityPage,
} from "@breatic/shared";
import type { ActivityCursor } from "@breatic/core";
import type { Hono } from "hono";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), {
    max: 2,
    prepare: false,
    connection: { application_name: "activities-test-driver" },
  });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/** Insert a user + personal studio (display name source); returns ids. */
async function insertUserWithStudio(
  name: string,
): Promise<{ userId: string; studioId: string }> {
  const email = `act-${seq++}@example.com`;
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified) VALUES (${email}, true) RETURNING id
  `;
  const userId = users[0]!.id;
  const slug = `act-p-${seq++}`;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${userId}, ${slug}, 'personal', ${name}) RETURNING id
  `;
  // Every studio has exactly one admin in production — a personal studio's
  // owner holds that row like any other studio's does. The fixture went
  // without it until #89 put a ceiling lookup on this path, which resolves a
  // studio through its CURRENT admin and rightly treats a studio with none as
  // corrupt.
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${studios[0]!.id}, ${userId}, 'admin')
  `;
  return { userId, studioId: studios[0]!.id };
}

/** Insert a team studio + project owned by `ownerUserId`; returns project id. */
async function insertProject(ownerUserId: string): Promise<string> {
  const slug = `act-studio-${seq++}`;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${ownerUserId}, ${slug}, 'team', ${`S ${slug}`}) RETURNING id
  `;
  // Same reason as above: one admin per studio is a production invariant.
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${studios[0]!.id}, ${ownerUserId}, 'admin')
  `;
  const pslug = `act-proj-${seq++}`;
  const projects = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studios[0]!.id}, ${ownerUserId}, ${`P ${pslug}`}, ${pslug})
    RETURNING id
  `;
  const projectId = projects[0]!.id;
  await sql`
    INSERT INTO project_members (project_id, user_id, role, added_by)
    VALUES (${projectId}, ${ownerUserId}, 'owner', null)
  `;
  return projectId;
}

/** Mint a real Redis session; returns the Cookie header. */
async function loginCookie(userId: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return `${sessionCookieName()}=${token}`;
}

describe("generation idempotency (billed-redelivery guard)", () => {
  it("two success upserts with one taskId leave ONE row", async () => {
    const { userId } = await insertUserWithStudio("Gen Author");
    const projectId = await insertProject(userId);
    const taskId = crypto.randomUUID();

    // A billed redelivery re-asserts success — the upsert refreshes the
    // single row rather than duplicating it.
    await projectActivitiesRepo.upsertGenerationSucceeded({
      projectId,
      actorUserId: userId,
      type: "generation:succeeded",
      taskId,
      payload: { source: "task", executedOn: "backend" },
    });
    await projectActivitiesRepo.upsertGenerationSucceeded({
      projectId,
      actorUserId: userId,
      type: "generation:succeeded",
      taskId,
      payload: { source: "task", executedOn: "backend" },
    });

    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM project_activities WHERE task_id = ${taskId}
    `;
    expect(rows[0]!.n).toBe(1);
  });
});

describe("generation outcome authority (success wins, failure never overwrites)", () => {
  it("a later success OVERWRITES a premature/crash-net failed row (same task, one row, succeeded)", async () => {
    const { userId } = await insertUserWithStudio("Outcome A");
    const projectId = await insertProject(userId);
    const taskId = crypto.randomUUID();

    // Premature failure lands first (e.g. crash-net on a stall that
    // later resumed and succeeded).
    await projectActivitiesRepo.insertGenerationFailedIfAbsent({
      projectId,
      actorUserId: userId,
      type: "generation:failed",
      taskId,
      payload: { source: "task", executedOn: "backend", errorMessage: "stalled" },
    });
    // The winning attempt asserts success.
    await projectActivitiesRepo.upsertGenerationSucceeded({
      projectId,
      actorUserId: userId,
      type: "generation:succeeded",
      taskId,
      payload: { source: "task", executedOn: "backend", outputCount: 1 },
    });

    const rows = await sql<{ type: string }[]>`
      SELECT type FROM project_activities WHERE task_id = ${taskId}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("generation:succeeded");
  });

  it("a crash-net failure does NOT overwrite an existing success (feed stays succeeded)", async () => {
    const { userId } = await insertUserWithStudio("Outcome B");
    const projectId = await insertProject(userId);
    const taskId = crypto.randomUUID();

    await projectActivitiesRepo.upsertGenerationSucceeded({
      projectId,
      actorUserId: userId,
      type: "generation:succeeded",
      taskId,
      payload: { source: "task", executedOn: "backend", outputCount: 1 },
    });
    // A late crash-net failure for the same task must be a no-op.
    const inserted = await projectActivitiesRepo.insertGenerationFailedIfAbsent({
      projectId,
      actorUserId: userId,
      type: "generation:failed",
      taskId,
      payload: { source: "task", executedOn: "backend", errorMessage: "late net" },
    });
    expect(inserted).toBeNull();

    const rows = await sql<{ type: string }[]>`
      SELECT type FROM project_activities WHERE task_id = ${taskId}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.type).toBe("generation:succeeded");
  });
});

describe("a generation still being billed (inner#1743)", () => {
  /**
   * The row's type and payload for a task.
   * @param taskId - The task.
   * @returns Its one row.
   */
  const rowOf = async (taskId: string): Promise<{ type: string; payload: Record<string, unknown> }> => {
    const rows = await sql<{ type: string; payload: Record<string, unknown> }[]>`
      SELECT type, payload FROM project_activities WHERE task_id = ${taskId}
    `;
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  it("writes its pending amount over no row, a failed row or a row still pending", async () => {
    const { userId } = await insertUserWithStudio("Pending A");
    const projectId = await insertProject(userId);
    const taskId = crypto.randomUUID();
    const row = { projectId, actorUserId: userId, taskId };

    await projectActivitiesRepo.insertGenerationFailedIfAbsent({ ...row, type: "generation:failed", payload: { source: "task", executedOn: "backend", errorMessage: "stalled" } });
    expect(await projectActivitiesRepo.upsertGenerationSucceeded(
      { ...row, type: "generation:succeeded", payload: { source: "task", executedOn: "backend", credits: 1, billing: "pending" } },
      { whilePending: true },
    )).not.toBeNull();
    expect(await projectActivitiesRepo.upsertGenerationSucceeded(
      { ...row, type: "generation:succeeded", payload: { source: "task", executedOn: "backend", credits: 2, billing: "pending" } },
      { whilePending: true },
    )).not.toBeNull();

    expect(await rowOf(taskId)).toMatchObject({ type: "generation:succeeded", payload: { credits: 2, billing: "pending" } });
  });

  it("never covers the final amount with a pending one", async () => {
    const { userId } = await insertUserWithStudio("Pending B");
    const projectId = await insertProject(userId);
    const taskId = crypto.randomUUID();
    const row = { projectId, actorUserId: userId, taskId, type: "generation:succeeded" as const };

    await projectActivitiesRepo.upsertGenerationSucceeded({ ...row, payload: { source: "task", executedOn: "backend", credits: 18 } });
    // A stale run that still thinks the task is being billed comes in late.
    expect(await projectActivitiesRepo.upsertGenerationSucceeded(
      { ...row, payload: { source: "task", executedOn: "backend", credits: 12.5, billing: "pending" } },
      { whilePending: true },
    )).toBeNull();

    const kept = await rowOf(taskId);
    expect(kept.payload.credits).toBe(18);
    expect(kept.payload).not.toHaveProperty("billing");
  });
});

describe("GET /projects/:id/activities — keyset feed", () => {
  it("pages walk newest-first and stay stable when new rows land mid-walk", async () => {
    const { userId } = await insertUserWithStudio("Feed Author");
    const projectId = await insertProject(userId);
    const cookie = await loginCookie(userId);

    // Five rows, oldest to newest s0..s4. created_at is set explicitly
    // per row: bulk inserts can land inside one millisecond, and the
    // (created_at, id) tie-break on a random uuid would make the order
    // assertion flaky (bitten in the full concurrent suite run).
    for (let i = 0; i < 5; i++) {
      const id = await projectActivitiesRepo.insert({
        projectId,
        actorUserId: userId,
        type: "space:created",
        payload: { spaceName: `s${i}` },
      });
      await sql`
        UPDATE project_activities
        SET created_at = to_timestamp(1783000000 + ${i})
        WHERE id = ${id}
      `;
    }

    const page1Res = await app.request(
      `/api/v1/projects/${projectId}/activities?limit=2`,
      { headers: { Cookie: cookie } },
    );
    expect(page1Res.status).toBe(200);
    const page1 = ((await page1Res.json()) as { data: ProjectActivityPage }).data;
    expect(page1.items.map((i) => i.payload["spaceName"])).toEqual(["s4", "s3"]);
    expect(page1.nextCursor).not.toBeNull();

    // A NEW row lands between page fetches — offset pagination would
    // shift the window and re-serve s3; keyset must continue at s2.
    const midId = await projectActivitiesRepo.insert({
      projectId,
      actorUserId: userId,
      type: "space:created",
      payload: { spaceName: "s5-mid-walk" },
    });
    await sql`
      UPDATE project_activities
      SET created_at = to_timestamp(1783000100)
      WHERE id = ${midId}
    `;

    const page2Res = await app.request(
      `/api/v1/projects/${projectId}/activities?limit=2&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
      { headers: { Cookie: cookie } },
    );
    const page2 = ((await page2Res.json()) as { data: ProjectActivityPage }).data;
    expect(page2.items.map((i) => i.payload["spaceName"])).toEqual(["s2", "s1"]);

    // Actor display name resolves through the personal-studio join.
    expect(page1.items[0]!.actorName).toBe("Feed Author");
  });

  it("404 for a non-member (existence hidden); garbage cursor falls back to page 1", async () => {
    const { userId } = await insertUserWithStudio("Owner X");
    const stranger = await insertUserWithStudio("Stranger");
    const projectId = await insertProject(userId);

    const res = await app.request(
      `/api/v1/projects/${projectId}/activities`,
      { headers: { Cookie: await loginCookie(stranger.userId) } },
    );
    expect(res.status).toBe(404);

    const garbage = await app.request(
      `/api/v1/projects/${projectId}/activities?cursor=%%%garbage`,
      { headers: { Cookie: await loginCookie(userId) } },
    );
    expect(garbage.status).toBe(200);
  });

  it("walks every row when a page boundary falls inside one millisecond", async () => {
    // `created_at` is written by `now()` and Postgres keeps it to the
    // microsecond. Three things happening in one project a few hundred
    // microseconds apart share a millisecond, and a cursor rounded to
    // milliseconds draws the "continue from here" line in the wrong place:
    // the rows inside that gap are never served again.
    const { userId } = await insertUserWithStudio("Micro Author");
    const projectId = await insertProject(userId);
    const stamps = [
      "2026-08-22 12:00:00.789900+00",
      "2026-08-22 12:00:00.789400+00",
      "2026-08-22 12:00:00.789000+00",
    ];
    for (const stamp of stamps) {
      const id = await projectActivitiesRepo.insert({
        projectId,
        actorUserId: userId,
        type: "space:created",
        payload: { spaceName: stamp },
      });
      // A literal, because a parameterised timestamp goes through the driver
      // and loses the microseconds on the way in.
      await sql.unsafe(
        `UPDATE project_activities SET created_at = TIMESTAMPTZ '${stamp}' WHERE id = '${id}'`,
      );
    }

    const seen: string[] = [];
    let cursor: ActivityCursor | null = null;
    for (let page = 0; page < 5; page++) {
      const rows = await projectActivitiesRepo.listByProject(
        projectId,
        cursor,
        1,
      );
      if (rows.length === 0) break;
      seen.push(rows[0]!.entry.id);
      cursor = { createdAt: rows[0]!.cursorAt, id: rows[0]!.entry.id };
    }

    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });

  it("shows the cover a video got after its row was written (inner#2379)", async () => {
    const { userId } = await insertUserWithStudio("Late Cover");
    const projectId = await insertProject(userId);
    const [{ studio_id: studioId }] = await sql<[{ studio_id: string }]>`SELECT studio_id FROM projects WHERE id = ${projectId}`;
    const storage = await getStorageAdapter();
    const stem = `video/2026-12-23/1_${crypto.randomUUID()}`;
    const film = storage.publicUrl(`${stem}.mp4`);
    const cover = storage.publicUrl(`${stem}_cover.png`);
    const [image] = await sql<{ id: string }[]>`
      INSERT INTO studio_assets (studio_id, produced_by_user_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source)
      VALUES (${studioId}, ${userId}, ${crypto.randomBytes(32).toString("hex")}, ${`${stem}_cover.png`}, ${cover}, 10, 'image/png', 'image', 'cover') RETURNING id`;
    await sql`
      INSERT INTO studio_assets (studio_id, produced_by_user_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, cover_asset_id)
      VALUES (${studioId}, ${userId}, ${crypto.randomBytes(32).toString("hex")}, ${`${stem}.mp4`}, ${film}, 10, 'video/mp4', 'video', 'upload', ${image!.id})`;
    // Two films opening on the same frame share one cover row, stored under the first one's key.
    const twin = storage.publicUrl(`${stem}_twin.mp4`);
    await sql`
      INSERT INTO studio_assets (studio_id, produced_by_user_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, cover_asset_id)
      VALUES (${studioId}, ${userId}, ${crypto.randomBytes(32).toString("hex")}, ${`${stem}_twin.mp4`}, ${twin}, 10, 'video/mp4', 'video', 'upload', ${image!.id})`;
    const kept = "https://cdn.example/own-cover.png";
    const row = { projectId, actorUserId: userId };
    await projectActivitiesRepo.insert({ ...row, type: "asset:uploaded", payload: { kind: "video", fileUrl: film } });
    await projectActivitiesRepo.upsertGenerationSucceeded({ ...row, type: "generation:succeeded", taskId: crypto.randomUUID(), payload: { source: "task", kind: "video", fileUrl: film } });
    await projectActivitiesRepo.insert({ ...row, type: "asset:uploaded", payload: { kind: "video", fileUrl: film, thumbnailUrl: kept } });
    await projectActivitiesRepo.insert({ ...row, type: "asset:uploaded", payload: { kind: "video", fileUrl: "https://elsewhere.example/a.mp4" } });
    await projectActivitiesRepo.insert({ ...row, type: "asset:uploaded", payload: { kind: "video", fileUrl: twin } });
    await projectActivitiesRepo.insert({ ...row, type: "space:created", payload: { spaceName: "s" } });

    const res = await app.request(`/api/v1/projects/${projectId}/activities?limit=10`, { headers: { Cookie: await loginCookie(userId) } });
    const { items } = ((await res.json()) as { data: ProjectActivityPage }).data;

    expect(items.map((item) => item.payload["thumbnailUrl"])).toEqual([undefined, cover, undefined, kept, cover, cover]);
  });

  it("sends nothing beyond the fields the page schema declares", async () => {
    // The keyset needs `created_at` at full precision, which the row carries
    // alongside the entry. It is the cursor's raw material and its format is
    // whatever the server's Postgres session renders — the wire says
    // `createdAt` in epoch milliseconds and nothing else about this row.
    const { userId } = await insertUserWithStudio("Shape Author");
    const projectId = await insertProject(userId);
    await projectActivitiesRepo.insert({
      projectId,
      actorUserId: userId,
      type: "space:created",
      payload: { spaceName: "shape" },
    });

    const res = await app.request(
      `/api/v1/projects/${projectId}/activities?limit=5`,
      { headers: { Cookie: await loginCookie(userId) } },
    );
    const body = (await res.json()) as { data: unknown };

    expect(() =>
      z
        .object({
          items: z.array(ProjectActivityEntrySchema.strict()),
          nextCursor: z.string().nullable(),
        })
        .strict()
        .parse(body.data),
    ).not.toThrow();
  });

  it("answers a cursor the database cannot read with the first page", async () => {
    // Cursors arrive from the network. These two decode cleanly and are the
    // right shape; Postgres refuses both — `2026-02-30` as a date out of
    // range, `not-a-uuid` as a uuid it cannot parse — and the request would
    // end as a 500 on someone else's input.
    const { userId } = await insertUserWithStudio("Cursor Author");
    const projectId = await insertProject(userId);
    await projectActivitiesRepo.insert({
      projectId,
      actorUserId: userId,
      type: "space:created",
      payload: { spaceName: "only" },
    });
    const cookie = await loginCookie(userId);

    for (const cursor of [
      { c: "2026-02-30 00:00:00+00", i: crypto.randomUUID() },
      { c: "2026-07-04 03:00:00+00", i: "not-a-uuid" },
    ]) {
      const encoded = Buffer.from(JSON.stringify(cursor)).toString("base64url");
      const res = await app.request(
        `/api/v1/projects/${projectId}/activities?cursor=${encoded}`,
        { headers: { Cookie: cookie } },
      );
      expect(res.status).toBe(200);
      const page = ((await res.json()) as { data: ProjectActivityPage }).data;
      expect(page.items).toHaveLength(1);
    }
  });
});

describe("listProjectActivities — the next-page cursor", () => {
  /**
   * Add entries to a project's feed, one second apart.
   * @param projectId - The project.
   * @param userId - Who did them.
   * @param n - How many.
   * @param spaceId - The Space they happened in, if any.
   * @returns Nothing.
   */
  async function seed(projectId: string, userId: string, n: number, spaceId?: string): Promise<void> {
    for (let i = 0; i < n; i++) {
      const id = await projectActivitiesRepo.insert({
        projectId,
        actorUserId: userId,
        type: "space:created",
        ...(spaceId === undefined ? {} : { spaceId }),
        payload: { spaceName: `e${String(i)}` },
      });
      await sql`UPDATE project_activities SET created_at = to_timestamp(1783000000 + ${i}) WHERE id = ${id}`;
    }
  }

  it("gives no cursor when the feed holds exactly one page", async () => {
    const { listProjectActivities } = await import("@server/modules/activity/projectActivity.service.js");
    const { getActivityFeedPageLimits } = await import("@server/config/limits.js");
    const size = getActivityFeedPageLimits().default;
    const { userId } = await insertUserWithStudio("Exact Page");
    const projectId = await insertProject(userId);
    await seed(projectId, userId, size);

    const page = await listProjectActivities(projectId, undefined, undefined);

    expect(page.items).toHaveLength(size);
    expect(page.nextCursor).toBeNull();
  });

  it("gives no cursor when a Space's entries fill exactly one page", async () => {
    const { listProjectActivities } = await import("@server/modules/activity/projectActivity.service.js");
    const { getActivityFeedPageLimits } = await import("@server/config/limits.js");
    const size = getActivityFeedPageLimits().default;
    const { userId } = await insertUserWithStudio("Exact Space Page");
    const projectId = await insertProject(userId);
    const spaceId = crypto.randomUUID();
    await seed(projectId, userId, size, spaceId);
    await seed(projectId, userId, 3);

    const page = await listProjectActivities(projectId, undefined, undefined, { spaceIds: [spaceId] });

    expect(page.items).toHaveLength(size);
    expect(page.nextCursor).toBeNull();
  });

  it("gives a cursor when one more entry is left, and the next page holds it with no cursor", async () => {
    const { listProjectActivities } = await import("@server/modules/activity/projectActivity.service.js");
    const { getActivityFeedPageLimits } = await import("@server/config/limits.js");
    const size = getActivityFeedPageLimits().default;
    const { userId } = await insertUserWithStudio("Page And One");
    const projectId = await insertProject(userId);
    await seed(projectId, userId, size + 1);

    const first = await listProjectActivities(projectId, undefined, undefined);
    expect(first.items).toHaveLength(size);
    expect(first.nextCursor).not.toBeNull();

    const second = await listProjectActivities(projectId, first.nextCursor ?? undefined, undefined);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
  });
});

describe("POST /assets/deleted — report guards", () => {
  it("422 for an over-long file_url (feed-bloat cap)", async () => {
    const { userId } = await insertUserWithStudio("Deleter");
    const projectId = await insertProject(userId);
    const res = await app.request("/api/v1/assets/deleted", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: await loginCookie(userId),
      },
      body: JSON.stringify({
        project_id: projectId,
        entries: [{ file_url: `http://x/${"A".repeat(4000)}`, kind: "image" }],
      }),
    });
    expect(res.status).toBe(422);
  });

  it("rate-limits a report flood (429 before the window resets)", async () => {
    const { userId } = await insertUserWithStudio("Flooder");
    const projectId = await insertProject(userId);
    const cookie = await loginCookie(userId);
    const body = JSON.stringify({
      project_id: projectId,
      entries: [{ file_url: "http://x/f.png", kind: "image" }],
    });
    // The limiter is 120/60s per user; fire past it and assert a 429
    // appears (any authenticated editor could otherwise flood the
    // append-only feed table). Break as soon as it trips.
    let tripped = false;
    for (let i = 0; i < 130 && !tripped; i++) {
      const res = await app.request("/api/v1/assets/deleted", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body,
      });
      if (res.status === 429) tripped = true;
    }
    expect(tripped).toBe(true);
  });
});

describe("restore consumption transaction", () => {
  it("consumeRestoreAndAppend flips restored + appends space:restored atomically", async () => {
    const { userId } = await insertUserWithStudio("Restorer");
    const projectId = await insertProject(userId);
    const spaceId = crypto.randomUUID();

    await projectActivitiesRepo.insert({
      projectId,
      actorUserId: userId,
      type: "space:deleted",
      spaceId,
      payload: { spaceName: "Doomed", spaceSnapshot: { id: spaceId } },
    });
    const deleted = await projectActivitiesRepo.latestUnrestoredDeleted(
      projectId,
      spaceId,
    );
    expect(deleted).not.toBeNull();

    const won = await projectActivitiesRepo.consumeRestoreAndAppend(
      deleted!.id,
      {
        projectId,
        actorUserId: userId,
        type: "space:restored",
        spaceId,
        payload: { spaceName: "Doomed" },
      },
    );
    expect(won).toBe(true);

    // The deleted row is consumed — a second restore finds nothing…
    expect(
      await projectActivitiesRepo.latestUnrestoredDeleted(projectId, spaceId),
    ).toBeNull();
    // …and the restored row exists.
    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM project_activities
      WHERE project_id = ${projectId} AND type = 'space:restored'
    `;
    expect(rows[0]!.n).toBe(1);

    // delete → restore → delete → restore loop: a NEW deletion record
    // is its own restore source.
    await projectActivitiesRepo.insert({
      projectId,
      actorUserId: userId,
      type: "space:deleted",
      spaceId,
      payload: { spaceName: "Doomed", spaceSnapshot: { id: spaceId } },
    });
    const second = await projectActivitiesRepo.latestUnrestoredDeleted(
      projectId,
      spaceId,
    );
    expect(second).not.toBeNull();
    expect(second!.id).not.toBe(deleted!.id);
  });

  it("consume is a CAS: a second consume of the same deleted row loses (no duplicate space:restored)", async () => {
    const { userId } = await insertUserWithStudio("Racer");
    const projectId = await insertProject(userId);
    const spaceId = crypto.randomUUID();
    await projectActivitiesRepo.insert({
      projectId,
      actorUserId: userId,
      type: "space:deleted",
      spaceId,
      payload: { spaceName: "Raced", spaceSnapshot: { id: spaceId } },
    });
    const deleted = await projectActivitiesRepo.latestUnrestoredDeleted(
      projectId,
      spaceId,
    );
    const restoredRow = {
      projectId,
      actorUserId: userId,
      type: "space:restored" as const,
      spaceId,
      payload: { spaceName: "Raced" },
    };
    // Two instances race the SAME deleted row: exactly one wins + appends.
    const [a, b] = await Promise.all([
      projectActivitiesRepo.consumeRestoreAndAppend(deleted!.id, restoredRow),
      projectActivitiesRepo.consumeRestoreAndAppend(deleted!.id, restoredRow),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM project_activities
      WHERE project_id = ${projectId} AND type = 'space:restored'
    `;
    expect(rows[0]!.n).toBe(1);
  });
});
