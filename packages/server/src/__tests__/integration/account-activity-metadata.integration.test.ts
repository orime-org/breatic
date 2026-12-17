// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import postgres from "postgres";
import type { Hono } from "hono";
import { initCore, loadLocales, projectEditsRepo } from "@breatic/core";
import { activityRows, rejectActivityWrites, seedActivityProject, seedActivityUser } from "./helpers/account-activity-fixture.js";
import type { ActivityProject } from "./helpers/account-activity-fixture.js";
import { closeFinishQueue, finishThroughRoute } from "@server/__tests__/helpers/queued-finish.js";

// The server opens every upload at the ingest Worker itself before it
// answers a ticket (inner#1595); that one call is answered by a double.
vi.mock("@breatic/shared", async (importOriginal) =>
  (await import("../helpers/ingest-open-double.js")).sharedWithOpenDouble(importOriginal),
);

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({ fullStream: (async function* () {})(), text: Promise.resolve(""), usage: Promise.resolve({ totalTokens: 0 }) }),
  stepCountIs: () => () => false,
  tool: (config: Record<string, unknown>) => config,
}));

initCore(process.env);
loadLocales();

let sql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 5, prepare: false });
  app = (await import("@server/app.js")).createApp();
});
afterAll(async () => {
  await closeFinishQueue();
  await sql?.end({ timeout: 1 });
});

/**
 * Send a real metadata update.
 * @param project - The real caller and Project.
 * @returns The actual Hono response.
 * @throws {Error} When the request cannot run.
 */
async function writeMetadata(project: ActivityProject): Promise<Response> {
  return app.request(`/api/v1/projects/${project.projectId}`, {
    method: "PATCH",
    headers: { Cookie: project.cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Updated activity Project", description: "A changed description" }),
  });
}

/**
 * Ask for a real cover ticket: choosing a cover is recorded here (inner#2072
 * design 4.6a), because its registration later runs in the worker.
 * @param project - The real caller and Project.
 * @returns The actual Hono response.
 * @throws {Error} When the request cannot run.
 */
async function coverTicket(project: ActivityProject): Promise<Response> {
  return app.request("/api/v1/assets/upload-ticket", {
    method: "POST",
    headers: { Cookie: project.cookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: "cover.jpg",
      content_type: "image/jpeg",
      size: 4096,
      client_hash: randomBytes(32).toString("hex"),
      project_id: project.projectId,
      purpose: "project_cover",
    }),
  });
}

describe("Project metadata and durable user activity (inner#1893)", () => {
  it("P10 commits update, its last-edit record and one attributed activity", async () => {
    const project = await seedActivityProject(sql);
    expect((await writeMetadata(project)).status).toBe(200);
    const events = await activityRows(sql, project.userId);
    expect(events.map((row) => ({ kind: row.kind, project: row.project_id, actor: row.user_id }))).toEqual([
      { kind: "project_edit", project: project.projectId, actor: project.userId },
    ]);
    const [row] = await sql<{ name: string; edited: boolean }[]>`
      SELECT p.name, EXISTS(SELECT 1 FROM project_edits e WHERE e.project_id = p.id) AS edited
      FROM projects p WHERE p.id = ${project.projectId}
    `;
    expect(row?.edited).toBe(true);
    expect(row?.name).toBe("Updated activity Project");
  });

  it("P10 rolls update and last-edit state back when activity append fails", async () => {
    const project = await seedActivityProject(sql);
    const [before] = await sql<{ name: string; updated_at: string }[]>`
      SELECT name, updated_at::text FROM projects WHERE id = ${project.projectId}
    `;
    const restore = await rejectActivityWrites(sql, project.userId);
    try {
      expect((await writeMetadata(project)).status).toBe(500);
      const [after] = await sql<{ name: string; updated_at: string }[]>`
        SELECT name, updated_at::text FROM projects WHERE id = ${project.projectId}
      `;
      expect(after).toEqual(before);
      const edits = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM project_edits WHERE project_id = ${project.projectId}`;
      expect(edits[0]?.count).toBe(0);
      expect(await activityRows(sql, project.userId)).toEqual([]);
    } finally {
      await restore();
    }
  });

  it("P10 keeps archived Project update refusal free of new activity", async () => {
    const project = await seedActivityProject(sql);
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${project.userId} WHERE id = ${project.projectId}`;
    expect((await writeMetadata(project)).status).toBe(409);
    expect(await activityRows(sql, project.userId)).toEqual([]);
  });

  it("P10 records the cover choice when its ticket is issued, and the registration adds none", async () => {
    const project = await seedActivityProject(sql);
    const res = await coverTicket(project);
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as { data: { storageKey: string } };
    const atTicket = await activityRows(sql, project.userId);
    expect(atTicket.map((row) => ({ kind: row.kind, project: row.project_id, actor: row.user_id }))).toContainEqual(
      { kind: "project_edit", project: project.projectId, actor: project.userId },
    );
    const [pending] = await sql<{ cover_pending_key: string | null }[]>`SELECT cover_pending_key FROM projects WHERE id = ${project.projectId}`;
    expect(pending?.cover_pending_key).toBe(data.storageKey);

    await finishThroughRoute(app, project.cookie, data.storageKey, {
      sha256: randomBytes(32).toString("hex"), sizeBytes: 4096, contentType: "image/jpeg",
    });

    expect(await activityRows(sql, project.userId)).toHaveLength(atTicket.length);
    const [row] = await sql<{ thumbnail_url: string | null; file_url: string; edited: boolean }[]>`
      SELECT p.thumbnail_url, a.file_url, EXISTS(SELECT 1 FROM project_edits e WHERE e.project_id = p.id) AS edited
      FROM projects p, upload_grants g JOIN studio_assets a ON a.id = g.asset_id
      WHERE p.id = ${project.projectId} AND g.storage_key = ${data.storageKey}
    `;
    expect(row?.thumbnail_url).toBe(row?.file_url);
    expect(row?.edited).toBe(true);
  });

  it("P10 issues no cover ticket and marks nothing pending when activity append fails", async () => {
    const project = await seedActivityProject(sql);
    const restore = await rejectActivityWrites(sql, project.userId);
    try {
      expect((await coverTicket(project)).status).toBe(500);
      const [row] = await sql<{ thumbnail_url: string | null; cover_pending_key: string | null }[]>`
        SELECT thumbnail_url, cover_pending_key FROM projects WHERE id = ${project.projectId}
      `;
      expect(row).toEqual({ thumbnail_url: null, cover_pending_key: null });
      expect(await sql`SELECT id FROM upload_grants WHERE project_id = ${project.projectId}`).toHaveLength(0);
      expect(await activityRows(sql, project.userId)).toEqual([]);
    } finally {
      await restore();
    }
  });

  it("P10 keeps an archived Project's cover ticket refusal free of new activity", async () => {
    const project = await seedActivityProject(sql);
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${project.userId} WHERE id = ${project.projectId}`;
    expect((await coverTicket(project)).status).toBe(409);
    expect(await activityRows(sql, project.userId)).toEqual([]);
  });

  it("P10 attributes a permitted manager's edit to the actor, retaining the historical creator", async () => {
    const project = await seedActivityProject(sql);
    const manager = await seedActivityUser(sql);
    await sql`UPDATE studio_members SET role = 'guest' WHERE studio_id = ${project.studioId} AND user_id = ${project.userId}`;
    await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${project.studioId}, ${manager.userId}, 'admin')`;
    expect((await writeMetadata({ ...project, ...manager })).status).toBe(200);
    expect((await activityRows(sql, manager.userId)).map((row) => ({ kind: row.kind, project: row.project_id }))).toEqual([{ kind: "project_edit", project: project.projectId }]);
    expect(await activityRows(sql, project.userId)).toEqual([]);
    const [row] = await sql<{ created_by_user_id: string }[]>`SELECT created_by_user_id FROM projects WHERE id = ${project.projectId}`;
    expect(row?.created_by_user_id).toBe(project.userId);
  });

  it("P21 keeps automatic last-edit maintenance independent from user activity", async () => {
    const project = await seedActivityProject(sql);
    await projectEditsRepo.touchProjectEdit(project.projectId);
    const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM project_edits WHERE project_id = ${project.projectId}`;
    expect(row?.count).toBe(1);
    expect(await activityRows(sql, project.userId)).toEqual([]);
  });
});
