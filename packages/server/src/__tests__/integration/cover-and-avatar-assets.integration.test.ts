// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Project covers and studio avatars as ledgered assets (#21, #294).
 *
 * Both pictures travel the ordinary asset upload: a ticket, the ingest
 * Worker, a ledger row. The ticket is where the permission lives, and the
 * backend points the project or the studio at the row once the upload
 * registers (inner#2072 design 4.6a, F13); the page makes no second call.
 * What this pins:
 *   - a studio-scoped ticket (an avatar has no project) is issued to the
 *     studio's admin only, and lands in that studio
 *   - the purpose becomes the grant's asset source; a cover is filed as a
 *     byproduct so the project feed does not announce it
 *   - the ticket makes its upload the one the target waits for
 *     (`cover_pending_key`, `avatar_pending_key`), and registration through
 *     the pull loop's path points the target at the registered row only while
 *     it is still that upload; the last choice wins
 *   - a dedup hit at the ticket points the target at once, a live image row of
 *     the same studio only
 *   - `PUT /projects/:id/cover` and `PUT /studio/:slug/avatar` are gone;
 *     `DELETE /studio/:slug/avatar` clears the avatar and its pending key
 *   - `PATCH /projects/:id` no longer writes the thumbnail
 *   - the old byte-receiving avatar upload is gone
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

// The server opens every upload at the ingest Worker itself before it
// answers a ticket (inner#1595); that one call is answered by a double.
vi.mock("@breatic/shared", async (importOriginal) =>
  (await import("../helpers/ingest-open-double.js")).sharedWithOpenDouble(importOriginal),
);

import crypto from "node:crypto";
import postgres from "postgres";
import {
  initCore,
  getRedis,
  setSession,
  sessionCookieName,
  loadLocales,
} from "@breatic/core";
import type { Hono } from "hono";
import { closeFinishQueue, finishThroughRoute } from "@server/__tests__/helpers/queued-finish.js";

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
    connection: { application_name: "cover-avatar-assets-test" },
  });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await closeFinishQueue();
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/** A user with a session. */
async function seedUser(): Promise<{ userId: string; cookie: string }> {
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`cov-${seq++}-${crypto.randomUUID()}@example.com`}, true) RETURNING id
  `;
  const userId = users[0]!.id;
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  return { userId, cookie: `${sessionCookieName()}=${token}` };
}

/** A team studio administered by `adminId`, with one project `adminId` owns. */
async function seedStudio(adminId: string): Promise<{
  studioId: string;
  slug: string;
  projectId: string;
}> {
  const slug = `cov-s-${seq++}-${crypto.randomBytes(3).toString("hex")}`;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${adminId}, ${slug}, 'team', 'Team') RETURNING id
  `;
  const studioId = studios[0]!.id;
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${studioId}, ${adminId}, 'admin')
  `;
  const projectSlug = `cov-p-${seq++}`;
  const projects = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studioId}, ${adminId}, 'P', ${projectSlug}) RETURNING id
  `;
  const projectId = projects[0]!.id;
  await sql`
    INSERT INTO project_members (project_id, user_id, role, added_by)
    VALUES (${projectId}, ${adminId}, 'owner', null)
  `;
  return { studioId, slug, projectId };
}

/** Add `userId` to the studio at `studioRole` and to the project at `projectRole`. */
async function addMember(
  studioId: string,
  projectId: string,
  userId: string,
  studioRole: "maintainer" | "guest",
  projectRole: "editor" | "viewer" | null,
): Promise<void> {
  await sql`
    INSERT INTO studio_members (studio_id, user_id, role)
    VALUES (${studioId}, ${userId}, ${studioRole})
  `;
  if (projectRole !== null) {
    await sql`
      INSERT INTO project_members (project_id, user_id, role, added_by)
      VALUES (${projectId}, ${userId}, ${projectRole}, null)
    `;
  }
}

/** A ledger row in `studioId`; returns its id and URL. */
async function seedAsset(
  studioId: string,
  producedBy: string,
  opts: { kind?: string; deleted?: boolean; sizeBytes?: number; hash?: string } = {},
): Promise<{ id: string; fileUrl: string; hash: string; sizeBytes: number }> {
  const hash = opts.hash ?? crypto.randomBytes(32).toString("hex");
  const kind = opts.kind ?? "image";
  const sizeBytes = opts.sizeBytes ?? 4096;
  const fileUrl = `https://cdn.test.invalid/${hash}.jpg`;
  const rows = await sql<{ id: string }[]>`
    INSERT INTO studio_assets
      (studio_id, content_hash, storage_key, file_url, size_bytes,
       mime_type, kind, source, produced_by_user_id, deleted_at)
    VALUES
      (${studioId}, ${hash}, ${`image/${hash}.jpg`}, ${fileUrl}, ${sizeBytes},
       ${kind === "image" ? "image/jpeg" : "video/mp4"}, ${kind}, 'upload',
       ${producedBy}, ${opts.deleted === true ? sql`now()` : null})
    RETURNING id
  `;
  return { id: rows[0]!.id, fileUrl, hash, sizeBytes };
}

/** A ticket request body for a JPEG, with the pieces a caller varies. */
function ticketBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    filename: "cover.jpg",
    content_type: "image/jpeg",
    size: 120_000,
    client_hash: crypto.randomBytes(32).toString("hex"),
    ...overrides,
  };
}

/** Send `method path` with a JSON body as the holder of `cookie`. */
async function call(
  cookie: string,
  method: string,
  path: string,
  payload?: unknown,
): Promise<Response> {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", cookie },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
  });
}

/** The grant a ticket left behind, by its storage key. */
async function grantFor(storageKey: string): Promise<{
  studio_id: string;
  project_id: string | null;
  asset_source: string | null;
  derived: boolean | null;
}> {
  const rows = await sql<
    {
      studio_id: string;
      project_id: string | null;
      asset_source: string | null;
      derived: boolean | null;
    }[]
  >`
    SELECT studio_id, project_id, asset_source, derived
    FROM upload_grants WHERE storage_key = ${storageKey}
  `;
  return rows[0]!;
}

describe("studio-scoped upload ticket", () => {
  it("issues an avatar ticket to the studio's admin, filed under that studio", async () => {
    const admin = await seedUser();
    const { studioId } = await seedStudio(admin.userId);

    const res = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({ studio_id: studioId, purpose: "studio_avatar", content_type: "image/png" }),
    );

    expect(res.status).toBe(201);
    const { data } = (await res.json()) as { data: { storageKey: string } };
    const grant = await grantFor(data.storageKey);
    expect(grant.studio_id).toBe(studioId);
    expect(grant.project_id).toBeNull();
    expect(grant.asset_source).toBe("studio_avatar");
  });

  it("refuses a studio-scoped ticket to a member below admin", async () => {
    const admin = await seedUser();
    const maintainer = await seedUser();
    const { studioId, projectId } = await seedStudio(admin.userId);
    await addMember(studioId, projectId, maintainer.userId, "maintainer", null);

    const res = await call(
      maintainer.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({ studio_id: studioId, purpose: "studio_avatar" }),
    );

    expect(res.status).toBe(403);
  });

  it("refuses a studio-scoped ticket for anything but an avatar", async () => {
    const admin = await seedUser();
    const { studioId } = await seedStudio(admin.userId);

    const withoutPurpose = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({ studio_id: studioId }),
    );
    const asCover = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({ studio_id: studioId, purpose: "project_cover" }),
    );

    expect(withoutPurpose.status).toBe(422);
    expect(asCover.status).toBe(422);
  });

  it("refuses a ticket naming both a project and a studio", async () => {
    const admin = await seedUser();
    const { studioId, projectId } = await seedStudio(admin.userId);

    const res = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({ studio_id: studioId, project_id: projectId, purpose: "studio_avatar" }),
    );

    expect(res.status).toBe(422);
  });

  it("answers a studio-scoped dedup hit with the existing row's id", async () => {
    const admin = await seedUser();
    const { studioId } = await seedStudio(admin.userId);
    const asset = await seedAsset(studioId, admin.userId);

    const res = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({
        studio_id: studioId,
        purpose: "studio_avatar",
        client_hash: asset.hash,
        size: asset.sizeBytes,
      }),
    );

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as {
      data: { alreadyExists: boolean; assetId: string; fileUrl: string };
    };
    expect(data.alreadyExists).toBe(true);
    expect(data.assetId).toBe(asset.id);
    expect(data.fileUrl).toBe(asset.fileUrl);
  });
});

describe("project cover ticket", () => {
  it("files a cover as a byproduct under the project_cover source", async () => {
    const admin = await seedUser();
    const { projectId } = await seedStudio(admin.userId);

    const res = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({ project_id: projectId, purpose: "project_cover" }),
    );

    expect(res.status).toBe(201);
    const { data } = (await res.json()) as { data: { storageKey: string } };
    const grant = await grantFor(data.storageKey);
    expect(grant.project_id).toBe(projectId);
    expect(grant.asset_source).toBe("project_cover");
    expect(grant.derived).toBe(true);
  });

  it("answers a project-scoped dedup hit with the existing row's id", async () => {
    const admin = await seedUser();
    const { studioId, projectId } = await seedStudio(admin.userId);
    const asset = await seedAsset(studioId, admin.userId);

    const res = await call(
      admin.cookie,
      "POST",
      "/assets/upload-ticket",
      ticketBody({
        project_id: projectId,
        purpose: "project_cover",
        client_hash: asset.hash,
        size: asset.sizeBytes,
      }),
    );

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { assetId: string } };
    expect(data.assetId).toBe(asset.id);
  });
});


/**
 * The cover and the pending key the project holds.
 * @param projectId - The project.
 * @returns Both columns.
 */
async function coverOf(projectId: string): Promise<{ thumbnail_url: string | null; cover_pending_key: string | null }> {
  const rows = await sql<{ thumbnail_url: string | null; cover_pending_key: string | null }[]>`
    SELECT thumbnail_url, cover_pending_key FROM projects WHERE id = ${projectId}
  `;
  return rows[0]!;
}

/**
 * The avatar and the pending key the studio holds.
 * @param studioId - The studio.
 * @returns Both columns.
 */
async function avatarOf(studioId: string): Promise<{ avatar_url: string | null; avatar_pending_key: string | null }> {
  const rows = await sql<{ avatar_url: string | null; avatar_pending_key: string | null }[]>`
    SELECT avatar_url, avatar_pending_key FROM studios WHERE id = ${studioId}
  `;
  return rows[0]!;
}

/**
 * The URL of the ledger row an upload registered as.
 * @param storageKey - The upload's key.
 * @returns The row's URL.
 */
async function registeredUrl(storageKey: string): Promise<string> {
  const rows = await sql<{ file_url: string }[]>`
    SELECT a.file_url FROM upload_grants g JOIN studio_assets a ON a.id = g.asset_id WHERE g.storage_key = ${storageKey}
  `;
  return rows[0]!.file_url;
}

/**
 * Ask for a ticket that must open an upload, and hand back its key.
 * @param cookie - Who asks.
 * @param body - The ticket's fields.
 * @returns The storage key.
 */
async function openTicket(cookie: string, body: Record<string, unknown>): Promise<string> {
  const res = await call(cookie, "POST", "/assets/upload-ticket", ticketBody(body));
  expect(res.status).toBe(201);
  const { data } = (await res.json()) as { data: { storageKey: string } };
  return data.storageKey;
}

/** A picture the Worker measured over the stored bytes. */
function measured(sha256 = crypto.randomBytes(32).toString("hex")): Record<string, unknown> {
  return { sha256, sizeBytes: 4096, contentType: "image/jpeg" };
}

// inner#2072 design 4.6a, F13: the backend points the project at its cover
// once the upload registers; the page no longer makes a second call.
describe("a cover lands on its project", () => {
  it("makes the upload the one the project waits for, and points the project at it once it registers", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);

    const key = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    expect(await coverOf(projectId)).toEqual({ thumbnail_url: null, cover_pending_key: key });

    await finishThroughRoute(app, owner.cookie, key, measured());

    expect(await coverOf(projectId)).toEqual({ thumbnail_url: await registeredUrl(key), cover_pending_key: null });
  });

  it("keeps the previous cover's row when a new one replaces it", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    const first = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    await finishThroughRoute(app, owner.cookie, first, measured());
    const second = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    await finishThroughRoute(app, owner.cookie, second, measured());

    expect((await coverOf(projectId)).thumbnail_url).toBe(await registeredUrl(second));
    const old = await sql<{ deleted_at: Date | null }[]>`
      SELECT a.deleted_at FROM upload_grants g JOIN studio_assets a ON a.id = g.asset_id WHERE g.storage_key = ${first}
    `;
    expect(old).toHaveLength(1);
    expect(old[0]!.deleted_at).toBeNull();
  });

  it("keeps the later choice when an earlier upload registers after it", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    const earlier = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    const later = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });

    await finishThroughRoute(app, owner.cookie, later, measured());
    await finishThroughRoute(app, owner.cookie, earlier, measured());

    expect(await coverOf(projectId)).toEqual({ thumbnail_url: await registeredUrl(later), cover_pending_key: null });
  });

  it("refuses an editor and a viewer at the ticket, and lets the owner open one", async () => {
    const owner = await seedUser();
    const editor = await seedUser();
    const viewer = await seedUser();
    const { studioId, projectId } = await seedStudio(owner.userId);
    await addMember(studioId, projectId, editor.userId, "maintainer", "editor");
    await addMember(studioId, projectId, viewer.userId, "maintainer", "viewer");

    for (const who of [editor, viewer]) {
      const refused = await call(who.cookie, "POST", "/assets/upload-ticket", ticketBody({ project_id: projectId, purpose: "project_cover" }));
      expect(refused.status).toBe(403);
    }
    expect(await coverOf(projectId)).toEqual({ thumbnail_url: null, cover_pending_key: null });
    expect(await sql`SELECT id FROM upload_grants WHERE project_id = ${projectId}`).toHaveLength(0);

    const key = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    expect((await coverOf(projectId)).cover_pending_key).toBe(key);
  });

  it("points the project at a picture the studio already holds, at the ticket", async () => {
    const owner = await seedUser();
    const { studioId, projectId } = await seedStudio(owner.userId);
    const pending = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    const asset = await seedAsset(studioId, owner.userId);

    const res = await call(owner.cookie, "POST", "/assets/upload-ticket", ticketBody({
      project_id: projectId, purpose: "project_cover", client_hash: asset.hash, size: asset.sizeBytes,
    }));

    expect(res.status).toBe(200);
    expect(await coverOf(projectId)).toEqual({ thumbnail_url: asset.fileUrl, cover_pending_key: null });
    // The upload still in flight registers later and no longer changes the cover.
    await finishThroughRoute(app, owner.cookie, pending, measured());
    expect((await coverOf(projectId)).thumbnail_url).toBe(asset.fileUrl);
  });

  it("refuses a dedup hit that is not a picture, and leaves the cover alone", async () => {
    const owner = await seedUser();
    const { studioId, projectId } = await seedStudio(owner.userId);
    const video = await seedAsset(studioId, owner.userId, { kind: "video" });

    const res = await call(owner.cookie, "POST", "/assets/upload-ticket", ticketBody({
      project_id: projectId, purpose: "project_cover", client_hash: video.hash, size: video.sizeBytes,
    }));

    expect(res.status).toBe(404);
    expect(await coverOf(projectId)).toEqual({ thumbnail_url: null, cover_pending_key: null });
  });

  it("leaves an archived project's cover alone when its upload registers", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    const key = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${owner.userId} WHERE id = ${projectId}`;

    const result = await finishThroughRoute(app, owner.cookie, key, measured());

    expect(result.outcome.status).toBe("registered");
    expect((await coverOf(projectId)).thumbnail_url).toBeNull();
  });

  it("answers the upload status of a cover its archived project never took as completed with notApplied project_archived", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    const key = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${owner.userId} WHERE id = ${projectId}`;
    await finishThroughRoute(app, owner.cookie, key, measured());
    expect((await coverOf(projectId)).cover_pending_key).toBe(key);

    const res = await call(owner.cookie, "GET", `/studio-page/poll?uploads=${encodeURIComponent(key)}`);

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { uploads: Record<string, unknown>[] } };
    expect(data.uploads).toEqual([
      expect.objectContaining({ key, state: "completed", result: expect.any(Object), notApplied: "project_archived" }),
    ]);
  });

  it("answers the usual completed status for a cover that landed before its project was archived", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    const key = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    await finishThroughRoute(app, owner.cookie, key, measured());
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${owner.userId} WHERE id = ${projectId}`;

    const res = await call(owner.cookie, "GET", `/studio-page/poll?uploads=${encodeURIComponent(key)}`);

    const { data } = (await res.json()) as { data: { uploads: Record<string, unknown>[] } };
    expect(data.uploads).toHaveLength(1);
    expect(data.uploads[0]).toMatchObject({ key, state: "completed" });
    expect(data.uploads[0]).not.toHaveProperty("notApplied");
  });

  it("refuses a cover ticket on an archived project", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${owner.userId} WHERE id = ${projectId}`;

    const res = await call(owner.cookie, "POST", "/assets/upload-ticket", ticketBody({ project_id: projectId, purpose: "project_cover" }));

    expect(res.status).toBe(409);
  });

  it("clears the pending key when its upload is voided, and keeps the cover", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);
    const first = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });
    await finishThroughRoute(app, owner.cookie, first, measured());
    const second = await openTicket(owner.cookie, { project_id: projectId, purpose: "project_cover" });

    await finishThroughRoute(app, owner.cookie, second, { ...measured(), contentType: "video/mp4" });

    expect(await coverOf(projectId)).toEqual({ thumbnail_url: await registeredUrl(first), cover_pending_key: null });
  });

  it("no longer takes PUT /projects/:id/cover", async () => {
    const owner = await seedUser();
    const { studioId, projectId } = await seedStudio(owner.userId);
    const asset = await seedAsset(studioId, owner.userId);

    const res = await call(owner.cookie, "PUT", `/projects/${projectId}/cover`, { asset_id: asset.id });

    expect(res.status).toBe(404);
    expect((await coverOf(projectId)).thumbnail_url).toBeNull();
  });
});

describe("PATCH /projects/:id", () => {
  it("no longer writes the thumbnail", async () => {
    const owner = await seedUser();
    const { projectId } = await seedStudio(owner.userId);

    const onlyThumbnail = await call(owner.cookie, "PATCH", `/projects/${projectId}`, {
      thumbnail_url: "https://evil.test.invalid/x.png",
    });
    const withName = await call(owner.cookie, "PATCH", `/projects/${projectId}`, {
      name: "Renamed",
      thumbnail_url: "https://evil.test.invalid/x.png",
    });

    expect(onlyThumbnail.status).toBe(422);
    expect(withName.status).toBe(200);
    const rows = await sql<{ name: string; thumbnail_url: string | null }[]>`
      SELECT name, thumbnail_url FROM projects WHERE id = ${projectId}
    `;
    expect(rows[0]!.name).toBe("Renamed");
    expect(rows[0]!.thumbnail_url).toBeNull();
  });
});


describe("an avatar lands on its studio", () => {
  it("points the studio at the upload once it registers", async () => {
    const admin = await seedUser();
    const { studioId } = await seedStudio(admin.userId);

    const key = await openTicket(admin.cookie, { studio_id: studioId, purpose: "studio_avatar", content_type: "image/png" });
    expect(await avatarOf(studioId)).toEqual({ avatar_url: null, avatar_pending_key: key });

    await finishThroughRoute(app, admin.cookie, key, { ...measured(), contentType: "image/png" }, "image/png");

    expect(await avatarOf(studioId)).toEqual({ avatar_url: await registeredUrl(key), avatar_pending_key: null });
  });

  it("points the studio at a picture it already holds, at the ticket", async () => {
    const admin = await seedUser();
    const { studioId } = await seedStudio(admin.userId);
    const asset = await seedAsset(studioId, admin.userId);

    const res = await call(admin.cookie, "POST", "/assets/upload-ticket", ticketBody({
      studio_id: studioId, purpose: "studio_avatar", client_hash: asset.hash, size: asset.sizeBytes,
    }));

    expect(res.status).toBe(200);
    expect(await avatarOf(studioId)).toEqual({ avatar_url: asset.fileUrl, avatar_pending_key: null });
  });

  it("clears the avatar and the pending key for the admin, refuses anyone below, and keeps the row", async () => {
    const admin = await seedUser();
    const maintainer = await seedUser();
    const { studioId, slug, projectId } = await seedStudio(admin.userId);
    await addMember(studioId, projectId, maintainer.userId, "maintainer", null);
    const first = await openTicket(admin.cookie, { studio_id: studioId, purpose: "studio_avatar" });
    await finishThroughRoute(app, admin.cookie, first, measured());
    const pending = await openTicket(admin.cookie, { studio_id: studioId, purpose: "studio_avatar" });

    const refused = await call(maintainer.cookie, "DELETE", `/studio/${slug}/avatar`);
    const cleared = await call(admin.cookie, "DELETE", `/studio/${slug}/avatar`);

    expect(refused.status).toBe(403);
    expect(cleared.status).toBe(200);
    expect(await avatarOf(studioId)).toEqual({ avatar_url: null, avatar_pending_key: null });
    // The upload that was still in flight registers and no longer brings an avatar back.
    await finishThroughRoute(app, admin.cookie, pending, measured());
    expect((await avatarOf(studioId)).avatar_url).toBeNull();
    const kept = await sql<{ deleted_at: Date | null }[]>`
      SELECT a.deleted_at FROM upload_grants g JOIN studio_assets a ON a.id = g.asset_id WHERE g.storage_key = ${first}
    `;
    expect(kept[0]!.deleted_at).toBeNull();
  });

  it("no longer takes PUT /studio/:slug/avatar", async () => {
    const admin = await seedUser();
    const { studioId, slug } = await seedStudio(admin.userId);
    const asset = await seedAsset(studioId, admin.userId);

    const res = await call(admin.cookie, "PUT", `/studio/${slug}/avatar`, { asset_id: asset.id });

    expect(res.status).toBe(404);
    expect((await avatarOf(studioId)).avatar_url).toBeNull();
  });

  it("no longer takes the picture's bytes directly", async () => {
    const admin = await seedUser();
    const { slug } = await seedStudio(admin.userId);

    const res = await app.request(`/api/v1/studio/${slug}/avatar`, {
      method: "POST",
      headers: { "content-type": "image/png", cookie: admin.cookie },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });

    expect(res.status).toBe(404);
  });
});
