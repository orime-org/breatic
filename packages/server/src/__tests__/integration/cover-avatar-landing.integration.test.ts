// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A cover or an avatar ends where the user's last choice says, whatever order
 * the uploads finish in (inner#2072 design 4.6a, state table F13, section 6
 * row 3c).
 *
 * The target holds two columns: the pointer (`thumbnail_url`, `avatar_url`)
 * and the upload it waits for (`cover_pending_key`, `avatar_pending_key`).
 * The model below is F13 written out: a ticket makes its key the pending one;
 * a ticket that finds the picture already stored points at it and clears the
 * pending key; deleting an avatar clears both; a key's first registration
 * (a finish-time dedup included) points at the registered row only while the
 * key is still pending; a replay or an `upload_media` second message changes
 * nothing; a void clears the pending key only while it is still that key.
 * fast-check drives any interleaving of these through the real routes and
 * the pull loop's registration (`settleMeasuredUpload`) against the real
 * database, and after every step the two columns must equal the model.
 *
 * A cover that registers after its project was archived does not land (the
 * archived project keeps its cover); registration still stands, and its
 * outcome says why the cover did not land (`pictureNotLanded: "archived"`)
 * so the worker can write it down. A cover a later choice superseded is not
 * reported as archived.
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
import fc from "fast-check";
import postgres from "postgres";
import { initCore, getRedis, setSession, sessionCookieName, loadLocales } from "@breatic/core";
import { settleMeasuredUpload } from "@breatic/domain";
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
  sql = postgres(inject("DATABASE_URL"), { max: 2, prepare: false, connection: { application_name: "cover-avatar-landing-test" } });
  const { createApp } = await import("@server/app.js");
  app = createApp();
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
});

let seq = 0;

/** Which target a run drives. */
type Target = "cover" | "avatar";

/** An admin who owns one project in a team studio. */
interface World {
  userId: string;
  cookie: string;
  studioId: string;
  slug: string;
  projectId: string;
}

/**
 * Seed the world one run drives.
 * @returns The world.
 */
async function seedWorld(): Promise<World> {
  const users = await sql<{ id: string }[]>`
    INSERT INTO users (email, email_verified)
    VALUES (${`landing-${seq++}-${crypto.randomUUID()}@example.com`}, true) RETURNING id
  `;
  const userId = users[0]!.id;
  const token = crypto.randomBytes(24).toString("hex");
  await setSession(getRedis(), token, userId);
  const slug = `landing-s-${seq++}-${crypto.randomBytes(3).toString("hex")}`;
  const studios = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${userId}, ${slug}, 'team', 'Team') RETURNING id
  `;
  const studioId = studios[0]!.id;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studioId}, ${userId}, 'admin')`;
  const projects = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${studioId}, ${userId}, 'P', ${`landing-p-${seq++}`}) RETURNING id
  `;
  const projectId = projects[0]!.id;
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${projectId}, ${userId}, 'owner', null)`;
  return { userId, cookie: `${sessionCookieName()}=${token}`, studioId, slug, projectId };
}

/**
 * A live image the studio already holds.
 * @param w - The world.
 * @returns Its hash and URL.
 */
async function heldImage(w: World): Promise<{ hash: string; url: string }> {
  const hash = crypto.randomBytes(32).toString("hex");
  const url = `https://cdn.test.invalid/held-${hash}.jpg`;
  await sql`
    INSERT INTO studio_assets (studio_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source, produced_by_user_id)
    VALUES (${w.studioId}, ${hash}, ${`image/${hash}.jpg`}, ${url}, 4096, 'image/jpeg', 'image', 'upload', ${w.userId})
  `;
  return { hash, url };
}

/**
 * The target's two columns.
 * @param w - The world.
 * @param target - Cover or avatar.
 * @returns The pointer and the pending key.
 */
async function columns(w: World, target: Target): Promise<{ pointer: string | null; pending: string | null }> {
  if (target === "cover") {
    const rows = await sql<{ pointer: string | null; pending: string | null }[]>`
      SELECT thumbnail_url AS pointer, cover_pending_key AS pending FROM projects WHERE id = ${w.projectId}
    `;
    return rows[0]!;
  }
  const rows = await sql<{ pointer: string | null; pending: string | null }[]>`
    SELECT avatar_url AS pointer, avatar_pending_key AS pending FROM studios WHERE id = ${w.studioId}
  `;
  return rows[0]!;
}

/**
 * Ask for the target's ticket.
 * @param w - The world.
 * @param target - Cover or avatar.
 * @param hash - The client hash; a held picture's hash makes a dedup hit.
 * @returns The answer's status and, for an opened upload, its key.
 */
async function ticket(w: World, target: Target, hash: string): Promise<{ status: number; key?: string }> {
  const res = await app.request("/api/v1/assets/upload-ticket", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: w.cookie },
    body: JSON.stringify({
      filename: "picture.jpg",
      content_type: "image/jpeg",
      size: 4096,
      client_hash: hash,
      ...(target === "cover" ? { project_id: w.projectId, purpose: "project_cover" } : { studio_id: w.studioId, purpose: "studio_avatar" }),
    }),
  });
  if (res.status !== 201) return { status: res.status };
  const { data } = (await res.json()) as { data: { storageKey: string } };
  return { status: res.status, key: data.storageKey };
}

/**
 * The URL of the ledger row a key registered as.
 * @param key - The upload's key.
 * @returns The row's URL.
 */
async function registeredUrl(key: string): Promise<string> {
  const rows = await sql<{ file_url: string }[]>`
    SELECT a.file_url FROM upload_grants g JOIN studio_assets a ON a.id = g.asset_id WHERE g.storage_key = ${key}
  `;
  return rows[0]!.file_url;
}

/** One step the user or the pull loop takes. `pick` chooses among the uploads the step applies to. */
type Step =
  | { kind: "ticket" }
  | { kind: "ticketHit" }
  | { kind: "deleteAvatar" }
  | { kind: "register"; pick: number; finishDedup: boolean }
  | { kind: "replay"; pick: number }
  | { kind: "media"; pick: number }
  | { kind: "void"; pick: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.constant<Step>({ kind: "ticket" }),
  fc.constant<Step>({ kind: "ticketHit" }),
  fc.constant<Step>({ kind: "deleteAvatar" }),
  fc.record({ kind: fc.constant("register" as const), pick: fc.nat(), finishDedup: fc.boolean() }),
  fc.record({ kind: fc.constant("replay" as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant("media" as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant("void" as const), pick: fc.nat() }),
);

/**
 * Run one interleaving against a fresh world, checking the two columns
 * against the F13 model after every step.
 * @param target - Cover or avatar.
 * @param steps - The interleaving.
 */
async function runSteps(target: Target, steps: Step[]): Promise<void> {
  const w = await seedWorld();
  const model: { pointer: string | null; pending: string | null } = { pointer: null, pending: null };
  /** Uploads opened and neither registered nor voided. */
  const open: string[] = [];
  /** Uploads registered, with the report that registered them. */
  const registered: Array<{ key: string; sha256: string }> = [];

  for (const step of steps) {
    if (step.kind === "ticket") {
      const answer = await ticket(w, target, crypto.randomBytes(32).toString("hex"));
      expect(answer.status).toBe(201);
      open.push(answer.key!);
      model.pending = answer.key!;
    } else if (step.kind === "ticketHit") {
      const held = await heldImage(w);
      const answer = await ticket(w, target, held.hash);
      expect(answer.status).toBe(200);
      model.pointer = held.url;
      model.pending = null;
    } else if (step.kind === "deleteAvatar") {
      if (target !== "avatar") continue;
      const res = await app.request(`/api/v1/studio/${w.slug}/avatar`, { method: "DELETE", headers: { cookie: w.cookie } });
      expect(res.status).toBe(200);
      model.pointer = null;
      model.pending = null;
    } else if (step.kind === "register") {
      if (open.length === 0) continue;
      const [key] = open.splice(step.pick % open.length, 1);
      const sha256 = step.finishDedup ? (await heldImage(w)).hash : crypto.randomBytes(32).toString("hex");
      const result = await settleMeasuredUpload({
        storageKey: key!,
        status: "done",
        report: { storageKey: key!, sha256, sizeBytes: 4096, contentType: "image/jpeg", width: null, height: null },
      });
      expect(result.outcome.status).toBe("registered");
      registered.push({ key: key!, sha256 });
      if (model.pending === key) {
        model.pointer = await registeredUrl(key);
        model.pending = null;
      }
    } else if (step.kind === "replay" || step.kind === "media") {
      if (registered.length === 0) continue;
      const { key, sha256 } = registered[step.pick % registered.length]!;
      const result = await settleMeasuredUpload({
        storageKey: key,
        status: "done",
        report: { storageKey: key, sha256, sizeBytes: 4096, contentType: "image/jpeg", width: null, height: null },
        ...(step.kind === "media" && { media: { width: 800, height: 600, durationSeconds: null } }),
      });
      expect(result.outcome.status).toBe("already_registered");
    } else {
      if (open.length === 0) continue;
      const [key] = open.splice(step.pick % open.length, 1);
      await settleMeasuredUpload({ storageKey: key!, status: "refused", reason: "too_large" });
      if (model.pending === key) model.pending = null;
    }
    expect(await columns(w, target)).toEqual(model);
  }
}

describe.each(["cover", "avatar"] as const)("the %s ends at the last choice", (target) => {
  it("for any interleaving of tickets, hits, deletes, registrations, replays, second messages and voids", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 10 }), (steps) => runSteps(target, steps)),
      { numRuns: 12 },
    );
  });

  it("an earlier upload that registers after a later choice leaves the later one", async () => {
    await runSteps(target, [
      { kind: "ticket" },
      { kind: "ticket" },
      { kind: "register", pick: 1, finishDedup: false },
      { kind: "register", pick: 0, finishDedup: false },
    ]);
  });

  it("an upload that registers after a dedup hit at the ticket leaves the hit", async () => {
    await runSteps(target, [{ kind: "ticket" }, { kind: "ticketHit" }, { kind: "register", pick: 0, finishDedup: false }]);
  });

  it("a finish-time dedup lands the row the studio already held", async () => {
    await runSteps(target, [{ kind: "ticket" }, { kind: "register", pick: 0, finishDedup: true }]);
  });

  it("a void of the pending upload keeps the pointer and clears the wait", async () => {
    await runSteps(target, [
      { kind: "ticket" },
      { kind: "register", pick: 0, finishDedup: false },
      { kind: "ticket" },
      { kind: "void", pick: 0 },
    ]);
  });
});

describe("the avatar after a delete", () => {
  it("stays cleared when the upload pending at the delete registers", async () => {
    await runSteps("avatar", [{ kind: "ticket" }, { kind: "deleteAvatar" }, { kind: "register", pick: 0, finishDedup: false }]);
  });
});

describe("a cover whose project was archived before it registered", () => {
  /**
   * Register an opened upload as the pull loop does.
   * @param key - The upload's key.
   * @returns The registration's outcome.
   */
  async function register(key: string): Promise<Record<string, unknown>> {
    const result = await settleMeasuredUpload({
      storageKey: key,
      status: "done",
      report: { storageKey: key, sha256: crypto.randomBytes(32).toString("hex"), sizeBytes: 4096, contentType: "image/jpeg", width: null, height: null },
    });
    return result.outcome as unknown as Record<string, unknown>;
  }

  it("registers without landing and says the project was archived", async () => {
    const w = await seedWorld();
    const answer = await ticket(w, "cover", crypto.randomBytes(32).toString("hex"));
    expect(answer.status).toBe(201);
    const before = await columns(w, "cover");
    const projectService = await import("@server/modules/project/project.service.js");
    await projectService.archive(w.projectId, w.userId);

    const outcome = await register(answer.key!);

    expect(outcome).toMatchObject({ status: "registered", pictureNotLanded: "archived" });
    expect((await columns(w, "cover")).pointer).toBe(before.pointer);
  });

  it("does not call a cover superseded by a later choice archived", async () => {
    const w = await seedWorld();
    const first = await ticket(w, "cover", crypto.randomBytes(32).toString("hex"));
    const second = await ticket(w, "cover", crypto.randomBytes(32).toString("hex"));
    expect([first.status, second.status]).toEqual([201, 201]);

    const outcome = await register(first.key!);

    expect(outcome.status).toBe("registered");
    expect(outcome.pictureNotLanded).not.toBe("archived");
  });

  it("says nothing about a cover that landed", async () => {
    const w = await seedWorld();
    const answer = await ticket(w, "cover", crypto.randomBytes(32).toString("hex"));

    const outcome = await register(answer.key!);

    expect(outcome.status).toBe("registered");
    expect(outcome).not.toHaveProperty("pictureNotLanded");
  });
});
