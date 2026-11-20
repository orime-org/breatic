// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A focus crop lands in its node's reference pool from the backend
 * (breatic#1532 design 4.6a, F12, section 6 row 3b).
 *
 * The page names the pool on the ticket: `focus: {node_id, id, name, width,
 * height}` beside the canvas Space's `space_id`. The grant keeps it as its
 * `landing`; the grant itself stays node-free, so no node task opens and no
 * node history is written. Once the upload registers through the pull loop's
 * path (`settleMeasuredUpload`), or at once when the ticket finds the studio
 * already holds the bytes, a `node-focus-image` event goes onto the
 * task-events stream for collab to append. Against the real routes, ledger
 * and stream, with only the ingest Worker stood in.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, inject, vi } from "vitest";

vi.mock("ai", () => ({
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
  getStreamRedis,
  setSession,
  sessionCookieName,
  loadLocales,
  taskEventsStreamKey,
} from "@breatic/core";
import { settleMeasuredUpload, type UploadFinishResult } from "@breatic/domain";
import { canvasSpaceDocName, signSessionToken, timelineSpaceDocName } from "@breatic/shared";
import { closeFinishQueue, runQueuedFinish } from "@server/__tests__/helpers/queued-finish.js";
import type { Hono } from "hono";

try {
  initCore(process.env);
} catch {
  // already initialised by a sibling suite in this worker — fine.
}
loadLocales();

const INGEST_SECRET = process.env.INGEST_SHARED_SECRET ?? "";
const UPLOAD_ID = "r2-upload-id-focus";
const PARTS = [{ partNumber: 1, etag: "etag-1" }];

let sql: ReturnType<typeof postgres>;
let yjsSql: ReturnType<typeof postgres>;
let app: Hono;

beforeAll(async () => {
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "focus-crop-landing-test" } });
  yjsSql = postgres(inject("YJS_DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "focus-crop-landing-test" } });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await closeFinishQueue();
  await sql?.end({ timeout: 1 });
  await yjsSql?.end({ timeout: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let seq = 0;

/** An editor's world: a session, a studio, a project and one live canvas Space in it. */
interface World {
  userId: string;
  cookie: string;
  studioId: string;
  projectId: string;
  spaceId: string;
}

/**
 * A live Space document of the given name, as collab stores one.
 * @param name - The document name.
 * @param deleted - Whether the Space was deleted.
 */
async function seedSpaceDoc(name: string, deleted = false): Promise<void> {
  // An empty document's update: no structs, no deletions.
  const data = Buffer.from([0, 0]);
  await yjsSql`
    INSERT INTO yjs_documents (name, data, deleted_at)
    VALUES (${name}, ${data}, ${deleted ? yjsSql`now()` : null})
  `;
}

/**
 * Seed an owner with a project holding one canvas Space.
 * @returns The world.
 */
async function seedWorld(): Promise<World> {
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`focus-${seq++}-${crypto.randomUUID()}@example.com`}, true) RETURNING id
  `;
  const userId = users[0]!.id;
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name)
    VALUES (${userId}, ${`focus-s-${seq++}-${crypto.randomBytes(3).toString("hex")}`}, 'team', 'Team') RETURNING id
  `;
  const studioId = studios[0]!.id;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studioId}, ${userId}, 'admin')`;
  const projects = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studioId}, ${userId}, 'P', ${`focus-p-${seq++}`}) RETURNING id
  `;
  const projectId = projects[0]!.id;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${projectId}, ${userId}, 'owner', null)`;
  const spaceId = crypto.randomUUID();
  await seedSpaceDoc(canvasSpaceDocName(projectId, spaceId));
  return { userId, cookie: `${sessionCookieName()}=${token}`, studioId, projectId, spaceId };
}

/**
 * The `focus` field a crop's ticket carries.
 * @param over - Fields to change.
 * @returns The field.
 */
function focusField(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    node_id: crypto.randomUUID(),
    id: crypto.randomUUID(),
    name: "Image Node 26",
    width: 640,
    height: 360,
    ...over,
  };
}

/**
 * Ask for a crop's ticket.
 * @param w - Whose world.
 * @param body - Fields to add or change.
 * @returns The answer.
 */
async function ticket(w: World, body: Record<string, unknown>): Promise<Response> {
  return app.request("/api/v1/assets/upload-ticket", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: w.cookie },
    body: JSON.stringify({
      filename: "focus-Image Node 26.png",
      content_type: "image/png",
      size: 4096,
      client_hash: crypto.randomBytes(32).toString("hex"),
      project_id: w.projectId,
      space_id: w.spaceId,
      derived: true,
      ...body,
    }),
  });
}

/**
 * Finish the upload on `storageKey` through the route, the Worker answering
 * `answer`, and register what the up_ instance concluded.
 * @param w - Whose world.
 * @param storageKey - The upload's key.
 * @param answer - What the Worker measured.
 * @returns How the finish ended.
 * @throws {Error} When the route did not queue a finish.
 */
async function finish(w: World, storageKey: string, answer: Record<string, unknown>): Promise<UploadFinishResult> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } })),
  );
  const token = await signSessionToken(
    { storageKey, uploadId: UPLOAD_ID, contentType: "image/png", expiresAt: Date.now() + 900_000, partSize: 5 * 1024 * 1024, totalParts: 1 },
    INGEST_SECRET,
  );
  const res = await app.request(`/api/v1/assets/uploads/${UPLOAD_ID}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-upload-token": token, cookie: w.cookie },
    body: JSON.stringify({ parts: PARTS }),
  });
  if (res.status !== 202) throw new Error(`the finish route answered ${res.status}`);
  return runQueuedFinish(storageKey);
}

/**
 * A picture the Worker measured.
 * @param sha256 - Its hash.
 * @returns The answer.
 */
function picture(sha256 = crypto.randomBytes(32).toString("hex")): Record<string, unknown> {
  return { sha256, sizeBytes: 4096, contentType: "image/png", width: 640, height: 360 };
}

/**
 * Every focus-crop event on the stream for `docName`, oldest first.
 * @param docName - The canvas document.
 * @returns The events.
 */
async function focusEventsFor(docName: string): Promise<Array<{ nodeId: string; image: Record<string, unknown> }>> {
  const raw = (await getStreamRedis().xrange(taskEventsStreamKey(), "-", "+")) as [string, string[]][];
  return raw
    .map(([, fields]) => {
      const idx = fields.indexOf("payload");
      return idx === -1 ? null : (JSON.parse(fields[idx + 1]!) as Record<string, unknown>);
    })
    .filter((e): e is Record<string, unknown> => e !== null && e.type === "node-focus-image" && e.docName === docName)
    .map((e) => ({ nodeId: e.nodeId as string, image: e.image as Record<string, unknown> }));
}

/**
 * A ticket's storage key; fails the case when the ticket was refused.
 * @param res - The ticket's answer.
 * @returns The key.
 */
async function keyOf(res: Response): Promise<string> {
  expect(res.status).toBe(201);
  const { data } = (await res.json()) as { data: { storageKey: string } };
  return data.storageKey;
}

describe("the focus field of a ticket", () => {
  it.each([
    ["without a space", { space_id: undefined }],
    ["naming a node as well", { node_id: crypto.randomUUID() }],
    ["for a cover", { purpose: "project_cover" }],
    ["from a browser tool", { source: "mini_tool", tool_name: "image.crop" }],
    ["for a video", { content_type: "video/mp4", filename: "focus.mp4" }],
  ])("is refused %s", async (_case, body) => {
    const w = await seedWorld();

    const res = await ticket(w, { focus: focusField(), ...body });

    expect(res.status).toBe(422);
  });

  it.each([
    ["the Space names no document", async () => ({ space_id: crypto.randomUUID() })],
    ["the Space belongs to another project", async () => ({ space_id: (await seedWorld()).spaceId })],
    ["the Space is a Timeline", async (w: World) => {
      const spaceId = crypto.randomUUID();
      await seedSpaceDoc(timelineSpaceDocName(w.projectId, spaceId));
      return { space_id: spaceId };
    }],
    ["the canvas Space was deleted", async (w: World) => {
      const spaceId = crypto.randomUUID();
      await seedSpaceDoc(canvasSpaceDocName(w.projectId, spaceId), true);
      return { space_id: spaceId };
    }],
  ])("answers 400 when %s", async (_case, spaceOf) => {
    const w = await seedWorld();
    const body = await spaceOf(w);

    const res = await ticket(w, { focus: focusField(), ...body });

    expect(res.status).toBe(400);
    const grants = await sql`SELECT id FROM upload_grants WHERE project_id = ${w.projectId}`;
    expect(grants).toHaveLength(0);
  });
});

describe("a focus crop's ticket", () => {
  it("stores where the crop lands on a grant with no node, and opens no node task", async () => {
    const w = await seedWorld();
    const focus = focusField();

    const key = await keyOf(await ticket(w, { focus }));

    const grants = await sql<{ node_id: string | null; space_id: string | null; derived: boolean | null; asset_source: string | null; landing: unknown }[]>`
      SELECT node_id, space_id, derived, asset_source, landing FROM upload_grants WHERE storage_key = ${key}
    `;
    expect(grants[0]).toEqual({
      node_id: null,
      space_id: w.spaceId,
      derived: true,
      asset_source: null,
      landing: { kind: "focus_crop", nodeId: focus.node_id, focusId: focus.id, name: "Image Node 26", width: 640, height: 360 },
    });
    expect(await sql`SELECT id FROM node_tasks WHERE storage_key = ${key}`).toHaveLength(0);
  });

  it("stores no landing on an ordinary upload's grant", async () => {
    const w = await seedWorld();

    const key = await keyOf(await ticket(w, { node_id: crypto.randomUUID() }));

    const grants = await sql<{ landing: unknown }[]>`SELECT landing FROM upload_grants WHERE storage_key = ${key}`;
    expect(grants[0]!.landing).toBeNull();
  });

  it("publishes the crop to its node at once when the studio already holds the bytes", async () => {
    const w = await seedWorld();
    const hash = crypto.randomBytes(32).toString("hex");
    const held = await sql<{ id: string; file_url: string }[]>`
      INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id)
      VALUES (${w.studioId}, ${hash}, ${`image/${hash}.png`}, ${`https://cdn.test.invalid/${hash}.png`}, 4096, 'image/png', 'image', 'upload', ${w.userId})
      RETURNING id, file_url
    `;
    const focus = focusField();

    const res = await ticket(w, { focus, client_hash: hash });

    expect(res.status).toBe(200);
    expect(await focusEventsFor(canvasSpaceDocName(w.projectId, w.spaceId))).toEqual([
      {
        nodeId: focus.node_id,
        image: { id: focus.id, url: held[0]!.file_url, name: "Image Node 26", width: 640, height: 360 },
      },
    ]);
    expect(await sql`SELECT id FROM node_tasks WHERE project_id = ${w.projectId}`).toHaveLength(0);
  });
});

describe("a focus crop registered through the pull loop", () => {
  it("publishes the crop with the registered row's address", async () => {
    const w = await seedWorld();
    const focus = focusField();
    const key = await keyOf(await ticket(w, { focus }));

    const result = await finish(w, key, picture());

    expect(result.outcome.status).toBe("registered");
    const rows = await sql<{ file_url: string }[]>`
      SELECT a.file_url FROM upload_grants g JOIN studio_assets a ON a.id = g.asset_id WHERE g.storage_key = ${key}
    `;
    expect(await focusEventsFor(canvasSpaceDocName(w.projectId, w.spaceId))).toEqual([
      { nodeId: focus.node_id, image: { id: focus.id, url: rows[0]!.file_url, name: "Image Node 26", width: 640, height: 360 } },
    ]);
  });

  it("publishes the same crop again when the message is delivered again", async () => {
    const w = await seedWorld();
    const focus = focusField();
    const key = await keyOf(await ticket(w, { focus }));
    const answer = picture();
    await finish(w, key, answer);

    const replay = await settleMeasuredUpload({
      storageKey: key,
      status: "done",
      report: { storageKey: key, sha256: answer.sha256 as string, sizeBytes: 4096, contentType: "image/png", width: 640, height: 360 },
    });

    expect(replay.outcome.status).toBe("already_registered");
    const events = await focusEventsFor(canvasSpaceDocName(w.projectId, w.spaceId));
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual(events[0]);
  });

  it("publishes the crop when the finish finds the studio already holds the bytes", async () => {
    const w = await seedWorld();
    const hash = crypto.randomBytes(32).toString("hex");
    const held = await sql<{ file_url: string }[]>`
      INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id)
      VALUES (${w.studioId}, ${hash}, ${`image/${hash}.png`}, ${`https://cdn.test.invalid/${hash}.png`}, 4096, 'image/png', 'image', 'upload', ${w.userId})
      RETURNING file_url
    `;
    const focus = focusField();
    // The ticket's hash is another one, so the ticket misses and the finish dedups.
    const key = await keyOf(await ticket(w, { focus }));

    await finish(w, key, picture(hash));

    expect(await focusEventsFor(canvasSpaceDocName(w.projectId, w.spaceId))).toEqual([
      { nodeId: focus.node_id, image: { id: focus.id, url: held[0]!.file_url, name: "Image Node 26", width: 640, height: 360 } },
    ]);
  });

  it("publishes nothing for a crop whose upload was refused", async () => {
    const w = await seedWorld();
    const key = await keyOf(await ticket(w, { focus: focusField() }));

    await settleMeasuredUpload({ storageKey: key, status: "refused", reason: "too_large" });

    expect(await focusEventsFor(canvasSpaceDocName(w.projectId, w.spaceId))).toEqual([]);
  });
});
