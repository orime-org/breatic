// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether an asset row's media is still to be read, against the real ledger
 * and the real event stream (inner#2379, DD 5.2).
 *
 * Two columns hold it: when the next read is due (none due: null) and how many
 * were asked for. A row is settled (null, 0), owed (a due time) or given up
 * (null, with reads behind it). What this pins, one block per event that
 * reaches a row:
 *   - registering an upload whose media was, or was not, read
 *   - bytes the studio already holds, found at finish and before the upload
 *   - the sweep claiming what is due
 *   - a later read's message filling the rows, the node history and telling
 *     every Project that shows the file
 *   - a paste into another studio
 *   - the rows that stood before the columns did (migration 0166)
 */

import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import { resolve } from "node:path";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { assetRepo as coreAssetRepo, getStorageAdapter, getStreamRedis, getWorkerConfig, initCore, loadLocales, taskEventsStreamKey } from "@breatic/core";
import { applyMediaRead, ingestReportService, settleMeasuredUpload, type IngestReport } from "@breatic/domain";
import { coverKeyFor } from "@breatic/core";
import { projectMetaDocName } from "@breatic/shared";
import { checkUploadDedup } from "@server/modules/asset/assetUpload.service.js";
import { pasteAssets } from "@server/modules/asset/pasteAssets.service.js";

try {
  initCore(process.env);
} catch {
  // Already initialised by a sibling suite in this worker.
}
loadLocales();

const DELAYS = getWorkerConfig().media_read_sweep.retry_delays_ms;
const FIRST_DELAY = DELAYS[0]!;
const MIGRATION = resolve(import.meta.dirname, "../../../../core/src/db/migrations/0166_media_read_due.sql");

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  sql = postgres(inject("DATABASE_URL"), { max: 4, prepare: false, connection: { application_name: "media-read-state-test" } });
});

afterAll(async () => {
  // Every suite shares one database, and others read the reclaim queue a page at a time.
  await sql`DELETE FROM storage_reclaim_queue WHERE studio_id IN (SELECT id FROM studios WHERE slug LIKE 'mrs-%')`;
  await sql?.end({ timeout: 1 });
});

const hash = (): string => crypto.randomBytes(32).toString("hex");

/** A studio with its admin and one Project. */
interface Scope { userId: string; studioId: string; projectId: string }

async function project(scope: { userId: string; studioId: string }): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO projects (studio_id, created_by_user_id, name, slug)
    VALUES (${scope.studioId}, ${scope.userId}, 'P', ${`mrs-${crypto.randomUUID()}`}) RETURNING id`;
  return row!.id;
}

async function scope(): Promise<Scope> {
  const tag = crypto.randomUUID();
  const [user] = await sql<{ id: string }[]>`INSERT INTO users (email, email_verified) VALUES (${`mrs-${tag}@example.com`}, true) RETURNING id`;
  const [studio] = await sql<{ id: string }[]>`
    INSERT INTO studios (created_by_user_id, slug, type, name) VALUES (${user!.id}, ${`mrs-${tag}`}, 'team', 'S') RETURNING id`;
  await sql`INSERT INTO studio_members (studio_id, user_id, role) VALUES (${studio!.id}, ${user!.id}, 'admin')`;
  const owner = { userId: user!.id, studioId: studio!.id };
  const projectId = await project(owner);
  await sql`INSERT INTO project_members (project_id, user_id, role, added_by) VALUES (${projectId}, ${owner.userId}, 'owner', null)`;
  return { ...owner, projectId };
}

type State = { due: Date | null; attempts: number };
const SETTLED: State = { due: null, attempts: 0 };

interface Row {
  id: string; storage_key: string; file_url: string; mime_type: string; kind: string; content_hash: string;
  width: number | null; height: number | null; duration_seconds: string | null; cover_asset_id: string | null;
  media_read_due_at: Date | null; media_read_attempts: number;
}

async function rowOf(id: string): Promise<Row> {
  const [row] = await sql<Row[]>`SELECT * FROM studio_assets WHERE id = ${id}`;
  return row!;
}

async function stateOf(id: string): Promise<State> {
  const row = await rowOf(id);
  return { due: row.media_read_due_at, attempts: row.media_read_attempts };
}

/** Write a row straight into the ledger, in the state a case starts from. */
async function given(
  owner: { userId: string; studioId: string },
  state: State,
  over: Partial<{ key: string; hash: string; mime: string; width: number; height: number; duration: number }> = {},
): Promise<Row> {
  const mime = over.mime ?? "video/mp4";
  const key = over.key ?? `${mime.split("/")[0]}/2026-12-22/${crypto.randomUUID()}.bin`;
  const url = (await getStorageAdapter()).publicUrl(key);
  const [row] = await sql<Row[]>`
    INSERT INTO studio_assets (studio_id, produced_by_user_id, content_hash, storage_key, file_url, size_bytes, mime_type, kind, source,
      width, height, duration_seconds, media_read_due_at, media_read_attempts)
    VALUES (${owner.studioId}, ${owner.userId}, ${over.hash ?? hash()}, ${key}, ${url}, 1024, ${mime}, ${mime.split("/")[0]!}, 'upload',
      ${over.width ?? null}, ${over.height ?? null}, ${over.duration ?? null}, ${state.due}, ${state.attempts})
    RETURNING *`;
  return row!;
}

const past = (): Date => new Date(Date.now() - 60_000);
const later = (): Date => new Date(Date.now() + 3_600_000);

/** Issue a grant and hand its report to registration. */
async function register(
  owner: Scope,
  report: Partial<Extract<IngestReport, { outcome: "completed" }>>,
  grant: { assetSource?: string; derived?: boolean } = {},
): Promise<{ key: string; assetId: string }> {
  const type = report.contentType ?? "video/mp4";
  const key = `${type.split("/")[0]}/2026-12-22/${crypto.randomUUID()}.bin`;
  await sql`
    INSERT INTO upload_grants (user_id, studio_id, storage_key, declared_size, expires_at, project_id, asset_source, derived)
    VALUES (${owner.userId}, ${owner.studioId}, ${key}, 4096, now() + interval '2 hours', ${owner.projectId}, ${grant.assetSource ?? null}, ${grant.derived ?? null})`;
  const outcome = await ingestReportService.applyIngestReport({
    storageKey: key, outcome: "completed", sha256: hash(), sizeBytes: 1024, contentType: type, ...report,
  });
  if (outcome.status !== "registered") throw new Error(`not registered: ${outcome.status}`);
  return { key, assetId: outcome.assetId };
}

/** What the Worker reports about a cover it cut for a key. */
function coverFor(key: string): NonNullable<Extract<IngestReport, { outcome: "completed" }>["cover"]> {
  return { storageKey: coverKeyFor(key), sha256: hash(), sizeBytes: 10, contentType: "image/png", width: 640, height: 360 };
}

/** The media events on the stream about one address. */
async function eventsAbout(url: string): Promise<Array<{ docName: string; media: unknown }>> {
  const entries = await getStreamRedis().xrange(taskEventsStreamKey(), "-", "+");
  return entries
    .map(([, fields]) => JSON.parse(fields[1]!) as { type: string; content?: string; docName: string; media: unknown })
    .filter((event) => event.type === "asset-media" && event.content === url)
    .map(({ docName, media }) => ({ docName, media }));
}

async function historyRow(owner: Scope, content: string, over: { projectId?: string; width?: number; thumbnail?: string; status?: string } = {}): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO node_history (project_id, node_id, user_id, entry_type, status, content, media_width, thumbnail_url)
    VALUES (${over.projectId ?? owner.projectId}, ${crypto.randomUUID()}, ${owner.userId}, 'upload', ${over.status ?? "success"}, ${content}, ${over.width ?? null}, ${over.thumbnail ?? null})
    RETURNING id`;
  return row!.id;
}

/** Reclaim an object, after which its key can never be registered again. */
async function reclaim(key: string): Promise<void> {
  const [operation] = await sql<{ id: string }[]>`
    INSERT INTO storage_reclaim_operations (key, fingerprint, decision, scope, state, changed_by, changed_at, next_check_at)
    VALUES (${crypto.randomUUID()}, 'f', '{}', '[]', 'completed', 'test', now(), now()) RETURNING id`;
  await sql`
    INSERT INTO storage_reclaim_objects (storage_key, operation_id, scope, retired_at, latest)
    VALUES (${key}, ${operation!.id}, ${sql.json({ storageKey: key })}, now(), '{}')`;
}

/** Run a case while the database refuses the writes to studio_assets a condition names. */
async function whileRefusing(when: string, run: () => Promise<void>): Promise<void> {
  await sql.unsafe(`
    CREATE FUNCTION refuse_write() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'write refused'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER refuse_write BEFORE INSERT OR UPDATE ON studio_assets FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION refuse_write()`);
  try {
    await run();
  } finally {
    await sql.unsafe("DROP TRIGGER refuse_write ON studio_assets; DROP FUNCTION refuse_write()");
  }
}

const FILM = { width: 1920, height: 1080, durationSeconds: 12.5 };
const NOTHING = { width: null, height: null, durationSeconds: null };

describe("registering an upload", () => {
  it.each([
    ["a film that was read", { ...FILM, mediaRead: "read" as const }, {}],
    ["a file read to hold no numbers", { mediaRead: "read" as const }, {}],
    ["audio a container job made, with its length", { contentType: "audio/mpeg", durationSeconds: 3 }, {}],
    ["a document", { contentType: "application/pdf" }, {}],
    ["a segment cut for long-media understanding", { ...FILM }, { derived: true }],
    ["a segment without numbers", {}, { derived: true }],
  ])("owes no read for %s", async (_what, report, grant) => {
    const { assetId } = await register(await scope(), report, grant);

    expect(await stateOf(assetId)).toEqual(SETTLED);
  });

  it.each([
    ["a read that failed", { mediaRead: "failed" as const }, {}],
    ["a Project cover, whose read comes after it", { contentType: "image/jpeg" }, { assetSource: "project_cover" }],
    ["a report that says nothing of its read and holds no number", {}, {}],
    ["a film a container job made without a cover", { ...FILM }, { assetSource: "ai", derived: true }],
  ])("owes a read after the first delay for %s", async (_what, report, grant) => {
    const before = Date.now();
    const { assetId } = await register(await scope(), report, grant);

    const state = await stateOf(assetId);
    expect(state.attempts).toBe(0);
    expect(state.due!.getTime()).toBeGreaterThanOrEqual(before + FIRST_DELAY);
    expect(state.due!.getTime()).toBeLessThanOrEqual(Date.now() + FIRST_DELAY);
  });

  it("files the numbers of a film whose cover was missed, and owes the cover", async () => {
    const { assetId } = await register(await scope(), { ...FILM, mediaRead: "failed" });

    const row = await rowOf(assetId);
    expect(row).toMatchObject({ width: 1920, height: 1080, duration_seconds: "12.500", cover_asset_id: null, media_read_attempts: 0 });
    expect(row.media_read_due_at).not.toBeNull();
  });

  it("owes a read for a film whose cover was cut and could not be filed", async () => {
    await whileRefusing("NEW.source = 'cover'", async () => {
      const { assetId } = await register(await scope(), { ...FILM, mediaRead: "read", cover: coverFor("video/2026-12-22/cut.mp4") });

      const row = await rowOf(assetId);
      expect(row).toMatchObject({ width: 1920, cover_asset_id: null, media_read_attempts: 0 });
      expect(row.media_read_due_at).not.toBeNull();
    });
  });

  it("settles an avatar's row when its own read's message arrives", async () => {
    const owner = await scope();
    const { key, assetId } = await register(owner, { contentType: "image/jpeg" }, { assetSource: "studio_avatar" });
    const row = await rowOf(assetId);

    await settleMeasuredUpload({
      storageKey: key, status: "done", media: { width: 800, height: 450, durationSeconds: null },
      report: { storageKey: key, sha256: row.content_hash, sizeBytes: 1024, contentType: "image/jpeg", ...NOTHING, cover: null, upright: null },
    });

    expect(await rowOf(assetId)).toMatchObject({ width: 800, height: 450, media_read_due_at: null, media_read_attempts: 0 });
  });
});

describe("an avatar's own read, over bytes the studio already holds", () => {
  it("fills the standing row that waits for its media", async () => {
    const owner = await scope();
    const held = await given(owner, { due: null, attempts: 5 }, { mime: "image/jpeg" });
    const { key } = await register(owner, { sha256: held.content_hash, contentType: "image/jpeg" }, { assetSource: "studio_avatar" });

    await settleMeasuredUpload({
      storageKey: key, status: "done", media: { width: 800, height: 450, durationSeconds: null },
      report: { storageKey: key, sha256: held.content_hash, sizeBytes: 1024, contentType: "image/jpeg", ...NOTHING, cover: null, upright: null },
    });

    expect(await rowOf(held.id)).toMatchObject({ width: 800, height: 450, media_read_due_at: null, media_read_attempts: 0 });
  });
});

describe("bytes the studio already holds, found at finish", () => {
  it.each([["owed", (): State => ({ due: later(), attempts: 2 })], ["given up", (): State => ({ due: null, attempts: 5 })]])(
    "fills an %s row from this upload's read, its corrected type included, and tells the Projects",
    async (_name, state) => {
      const owner = await scope();
      const held = await given(owner, state());
      const history = await historyRow(owner, held.file_url);

      const { assetId } = await register(owner, { sha256: held.content_hash, contentType: "audio/mp4", durationSeconds: 7.5, mediaRead: "read" });

      expect(assetId).toBe(held.id);
      expect(await rowOf(held.id)).toMatchObject({
        duration_seconds: "7.500", width: null, mime_type: "audio/mp4", kind: "audio", media_read_due_at: null, media_read_attempts: 0,
      });
      const [entry] = await sql`SELECT duration_seconds FROM node_history WHERE id = ${history}`;
      expect(entry!.duration_seconds).toBe("7.500");
      expect(await eventsAbout(held.file_url)).toContainEqual({
        docName: projectMetaDocName(owner.projectId), media: { coverUrl: null, width: null, height: null, duration: 7.5 },
      });
    },
  );

  it("gives an owed film the cover this upload cut", async () => {
    const owner = await scope();
    const held = await given(owner, { due: later(), attempts: 0 });

    await register(owner, { sha256: held.content_hash, ...FILM, mediaRead: "read", cover: coverFor(held.storage_key) });

    const row = await rowOf(held.id);
    expect(row).toMatchObject({ width: 1920, height: 1080, media_read_due_at: null });
    expect(row.cover_asset_id).not.toBeNull();
  });

  it("gives an owed film the numbers of a read that missed its cover, and leaves it its own time", async () => {
    const owner = await scope();
    const state = { due: later(), attempts: 2 };
    const held = await given(owner, state);

    await register(owner, { sha256: held.content_hash, ...FILM, mediaRead: "failed" });

    expect(await rowOf(held.id)).toMatchObject({ width: 1920, height: 1080, duration_seconds: "12.500" });
    expect(await stateOf(held.id)).toEqual(state);
  });

  it("leaves an owed row its own time when this read failed too", async () => {
    const owner = await scope();
    const state = { due: later(), attempts: 2 };
    const held = await given(owner, state);

    await register(owner, { sha256: held.content_hash, mediaRead: "failed" });

    expect(await stateOf(held.id)).toEqual(state);
  });

  it("asks again at once for a row given up, when this read failed too", async () => {
    const owner = await scope();
    const held = await given(owner, { due: null, attempts: 5 });

    await register(owner, { sha256: held.content_hash, mediaRead: "failed" });

    const state = await stateOf(held.id);
    expect(state.attempts).toBe(0);
    expect(Math.abs(state.due!.getTime() - Date.now())).toBeLessThan(10_000);
  });

  it("leaves a settled row alone, whatever this read came to", async () => {
    const owner = await scope();
    const held = await given(owner, SETTLED, { width: 10, height: 20, duration: 1 });

    await register(owner, { sha256: held.content_hash, mediaRead: "failed" });
    await register(owner, { sha256: held.content_hash, ...FILM, mediaRead: "read" });

    expect(await rowOf(held.id)).toMatchObject({ width: 10, height: 20, duration_seconds: "1.000", media_read_due_at: null, media_read_attempts: 0 });
  });
});

describe("a hash the studio already holds, before the upload", () => {
  it.each([["owed", (): State => ({ due: later(), attempts: 3 })], ["given up", (): State => ({ due: null, attempts: 5 })]])(
    "asks for the read of an %s row at once, from the first attempt",
    async (_name, state) => {
      const owner = await scope();
      const held = await given(owner, state());

      expect(await checkUploadDedup({ studioId: owner.studioId, contentHash: held.content_hash })).toMatchObject({ assetId: held.id });

      const after = await stateOf(held.id);
      expect(after.attempts).toBe(0);
      expect(Math.abs(after.due!.getTime() - Date.now())).toBeLessThan(10_000);
    },
  );

  it("asks for nothing on a settled row", async () => {
    const owner = await scope();
    const held = await given(owner, SETTLED);

    await checkUploadDedup({ studioId: owner.studioId, contentHash: held.content_hash });

    expect(await stateOf(held.id)).toEqual(SETTLED);
  });
});

/** Claim until nothing is due, so earlier cases' rows are out of the way. */
async function drain(): Promise<void> {
  while ((await coreAssetRepo.claimDueMediaReads(500, DELAYS)).length > 0);
}

describe("claiming what is due", () => {
  it("counts the attempt and sets the next time, the fifth being the last", async () => {
    await drain();
    const held = await given(await scope(), { due: past(), attempts: 0 });

    for (const attempt of [1, 2, 3, 4, 5]) {
      const before = Date.now();
      const due = (await rowOf(held.id)).media_read_due_at!;
      const claimed = await coreAssetRepo.claimDueMediaReads(10, DELAYS);

      expect(claimed).toEqual([{ storageKey: held.storage_key, mimeType: "video/mp4", dueAt: due }]);
      const state = await stateOf(held.id);
      expect(state.attempts).toBe(attempt);
      if (attempt === 5) {
        expect(state.due).toBeNull();
        break;
      }
      // One database clock and one of this process: a second either way.
      expect(Math.abs(state.due!.getTime() - before - DELAYS[attempt]!)).toBeLessThan(5_000);
      await sql`UPDATE studio_assets SET media_read_due_at = ${past()} WHERE id = ${held.id}`;
    }
    expect(await coreAssetRepo.claimDueMediaReads(10, DELAYS)).toEqual([]);
  });

  it("asks once for a key several studios hold, and counts it on every owed row", async () => {
    await drain();
    const first = await given(await scope(), { due: past(), attempts: 1 });
    const second = await given(await scope(), { due: later(), attempts: 1 }, { key: first.storage_key, hash: first.content_hash });
    const settled = await given(await scope(), SETTLED, { key: first.storage_key, hash: first.content_hash });

    expect((await coreAssetRepo.claimDueMediaReads(10, DELAYS)).map((due) => due.storageKey)).toEqual([first.storage_key]);

    expect((await stateOf(first.id)).attempts).toBe(2);
    expect((await stateOf(second.id)).attempts).toBe(2);
    expect(await stateOf(settled.id)).toEqual(SETTLED);
  });

  it("takes the latest due first up to the batch, ahead of rows left waiting for longer, and neither a deleted row nor one not due", async () => {
    await drain();
    const owner = await scope();
    const recent = await given(owner, { due: new Date(Date.now() - 1_000), attempts: 0 });
    const oldest = await given(owner, { due: new Date(Date.now() - 90_000), attempts: 0 });
    const deleted = await given(owner, { due: new Date(Date.now() - 95_000), attempts: 0 });
    await sql`UPDATE studio_assets SET deleted_at = now() WHERE id = ${deleted.id}`;
    await given(owner, { due: later(), attempts: 0 });

    expect((await coreAssetRepo.claimDueMediaReads(1, DELAYS)).map((due) => due.storageKey)).toEqual([recent.storage_key]);
    expect((await coreAssetRepo.claimDueMediaReads(10, DELAYS)).map((due) => due.storageKey)).toEqual([oldest.storage_key]);
  });

  it("passes over a row another claim holds", async () => {
    await drain();
    const held = await given(await scope(), { due: past(), attempts: 0 });
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM studio_assets WHERE id = ${held.id} FOR UPDATE`;
      expect(await coreAssetRepo.claimDueMediaReads(10, DELAYS)).toEqual([]);
    });
    expect(await coreAssetRepo.claimDueMediaReads(10, DELAYS)).toHaveLength(1);
  });
});

describe("a later read's message", () => {
  it("fills every studio's row, files its cover in each, fills the history and tells every Project showing the file", async () => {
    const [one, two] = [await scope(), await scope()];
    const first = await given(one, { due: later(), attempts: 1 });
    const second = await given(two, { due: null, attempts: 5 }, { key: first.storage_key, hash: first.content_hash });
    await sql`INSERT INTO project_asset_refs (project_id, asset_id) VALUES (${one.projectId}, ${first.id})`;
    const archived = await project(one);
    await sql`UPDATE projects SET archived_at = now(), archived_by_user_id = ${one.userId} WHERE id = ${archived}`;
    const deleted = await project(one);
    await sql`UPDATE projects SET deleted_at = now() WHERE id = ${deleted}`;
    const empty = await historyRow(two, first.file_url);
    const filled = await historyRow(one, first.file_url, { projectId: archived, width: 99, thumbnail: "https://cdn.example/kept.png" });
    await historyRow(one, first.file_url, { projectId: deleted });
    const cover = coverFor(first.storage_key);

    await applyMediaRead({ storageKey: first.storage_key, contentType: "video/mp4", media: FILM, cover });

    const coverUrl = (await getStorageAdapter()).publicUrl(cover.storageKey);
    for (const { id } of [first, second]) {
      const row = await rowOf(id);
      expect(row).toMatchObject({ width: 1920, height: 1080, duration_seconds: "12.500", media_read_due_at: null, media_read_attempts: 0 });
      expect((await rowOf(row.cover_asset_id!)).file_url).toBe(coverUrl);
    }
    const [a] = await sql`SELECT media_width, media_height, duration_seconds, thumbnail_url FROM node_history WHERE id = ${empty}`;
    expect(a).toEqual({ media_width: 1920, media_height: 1080, duration_seconds: "12.500", thumbnail_url: coverUrl });
    const [b] = await sql`SELECT media_width, media_height, thumbnail_url FROM node_history WHERE id = ${filled}`;
    expect(b).toEqual({ media_width: 99, media_height: 1080, thumbnail_url: "https://cdn.example/kept.png" });
    const events = await eventsAbout(first.file_url);
    expect(events.map((event) => event.docName).sort()).toEqual([one.projectId, two.projectId, archived].map(projectMetaDocName).sort());
    expect(events[0]!.media).toEqual({ coverUrl, width: 1920, height: 1080, duration: 12.5 });
  });

  it("fills the numbers of a read that missed the cover, and the rows go on owing it", async () => {
    const owner = await scope();
    const [owed, givenUp] = [{ due: later(), attempts: 1 }, { due: null, attempts: 5 }];
    const held = await given(owner, owed);
    const last = await given(await scope(), givenUp, { key: held.storage_key, hash: held.content_hash });
    const history = await historyRow(owner, held.file_url);

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: null, owed: true });

    for (const [id, state] of [[held.id, owed], [last.id, givenUp]] as const) {
      expect(await rowOf(id)).toMatchObject({ width: 1920, height: 1080, duration_seconds: "12.500", cover_asset_id: null });
      expect(await stateOf(id)).toEqual(state);
    }
    const [row] = await sql`SELECT media_width FROM node_history WHERE id = ${history}`;
    expect(row).toEqual({ media_width: 1920 });
    expect((await eventsAbout(held.file_url)).map((event) => event.media)).toEqual([{ coverUrl: null, width: 1920, height: 1080, duration: 12.5 }]);

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: coverFor(held.storage_key) });
    for (const id of [held.id, last.id]) {
      expect(await stateOf(id)).toEqual(SETTLED);
      expect((await rowOf(id)).cover_asset_id).not.toBeNull();
    }
  });

  it("fills the file's cell in every row its node kept of a run, and leaves the other cells", async () => {
    const owner = await scope();
    const held = await given(owner, { due: later(), attempts: 1 });
    const other = "https://cdn.example/other.mp4";
    const done = (content: string, over: object = {}): object =>
      ({ status: "done", result: { content, coverUrl: null, width: null, height: null, duration: null, mimeType: "video/mp4", size: 1, draft: { kept: null }, ...over } });
    const cells = [done(other, { width: 7 }), { status: "failed", reason: "x" }, done(held.file_url, { width: 99 })];
    const node = crypto.randomUUID();
    for (const [place, content] of [[0, other], [2, held.file_url]] as const) {
      await sql`
        INSERT INTO node_history (project_id, node_id, user_id, entry_type, status, content, result_index, metadata)
        VALUES (${owner.projectId}, ${node}, ${owner.userId}, 'generation', 'success', ${content}, ${place},
          ${sql.json({ model: "m", results: cells, resultIndex: place })})`;
    }
    const cover = coverFor(held.storage_key);
    const message = { storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover };

    await applyMediaRead(message);

    const coverUrl = (await getStorageAdapter()).publicUrl(cover.storageKey);
    const rows = await sql`SELECT metadata FROM node_history WHERE node_id = ${node} ORDER BY result_index`;
    const filled = [cells[0], cells[1], done(held.file_url, { width: 99, height: 1080, duration: 12.5, coverUrl })];
    expect(rows.map((row) => row.metadata as unknown)).toEqual([0, 2].map((resultIndex) => ({ model: "m", results: filled, resultIndex })));
  });

  it("fills the file's cell in the one row a node keeps of a whole set, whose content is another result (inner#2467)", async () => {
    const owner = await scope();
    const held = await given(owner, { due: later(), attempts: 1 });
    const cell = (content: string, over: object = {}): object => ({ status: "done", result: { content, coverUrl: null, width: null, height: null, duration: null, ...over } });
    const [first, node] = ["https://cdn.example/first.mp4", crypto.randomUUID()];
    await sql`
      INSERT INTO node_history (project_id, node_id, user_id, entry_type, status, content, metadata)
      VALUES (${owner.projectId}, ${node}, ${owner.userId}, 'generation', 'success', ${first}, ${sql.json({ results: [cell(first), cell(held.file_url)], resultIndex: 0 })})`;
    await sql`INSERT INTO project_asset_refs (project_id, asset_id) VALUES (${owner.projectId}, ${held.id}) ON CONFLICT DO NOTHING`;

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: null });

    const [row] = await sql`SELECT metadata FROM node_history WHERE node_id = ${node}`;
    expect(row!.metadata).toEqual({ results: [cell(first), cell(held.file_url, { width: FILM.width, height: FILM.height, duration: FILM.durationSeconds })], resultIndex: 0 });
  });

  it("settles a file read to hold nothing", async () => {
    const held = await given(await scope(), { due: later(), attempts: 1 });

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: NOTHING, cover: null });

    expect(await rowOf(held.id)).toMatchObject({ width: null, duration_seconds: null, media_read_due_at: null, media_read_attempts: 0 });
  });

  it("keeps the numbers a row has and gives it the cover it lacks", async () => {
    const held = await given(await scope(), { due: later(), attempts: 1 }, { width: 10, height: 20, duration: 1 });

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: coverFor(held.storage_key) });

    const row = await rowOf(held.id);
    expect(row).toMatchObject({ width: 10, height: 20, duration_seconds: "1.000", media_read_due_at: null });
    expect(row.cover_asset_id).not.toBeNull();
  });

  it("fills everything else in when the cover's key was reclaimed", async () => {
    const owner = await scope();
    const held = await given(owner, { due: later(), attempts: 1 });
    const history = await historyRow(owner, held.file_url);
    const cover = coverFor(held.storage_key);
    await reclaim(cover.storageKey);

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover });

    expect(await rowOf(held.id)).toMatchObject({ width: 1920, cover_asset_id: null, media_read_due_at: null, media_read_attempts: 0 });
    const [row] = await sql`SELECT media_width, thumbnail_url FROM node_history WHERE id = ${history}`;
    expect(row).toEqual({ media_width: 1920, thumbnail_url: null });
    expect((await eventsAbout(held.file_url)).map((event) => event.media)).toEqual([{ coverUrl: null, width: 1920, height: 1080, duration: 12.5 }]);
  });

  it("stays owed when the cover could not be linked, and says what refused it", async () => {
    const state = { due: later(), attempts: 1 };
    const held = await given(await scope(), state);
    await whileRefusing("NEW.kind = 'video' AND NEW.cover_asset_id IS NOT NULL", async () => {
      const failed: unknown = await applyMediaRead({
        storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: coverFor(held.storage_key),
      }).catch((err: unknown) => err);
      expect((failed as Error).cause).toMatchObject({ message: "write refused" });
    });
    expect(await stateOf(held.id)).toEqual(state);
  });

  it("changes nothing the second time, and nothing for a key with no live row", async () => {
    const held = await given(await scope(), { due: later(), attempts: 1 });
    const message = { storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: coverFor(held.storage_key) };
    await applyMediaRead(message);
    const once = await rowOf(held.id);

    await applyMediaRead(message);
    await applyMediaRead({ ...message, storageKey: "video/none.mp4" });

    expect(await rowOf(held.id)).toEqual(once);
  });

  it("leaves a row somebody asked for again while the message was applied still owed, so their node is filled too", async () => {
    const held = await given(await scope(), { due: later(), attempts: 1 });
    const publish = vi.spyOn(getStreamRedis(), "xadd").mockImplementationOnce(async () => {
      await coreAssetRepo.askMediaReadNow(held.id);
      return "1-0";
    });
    await historyRow(await scope(), held.file_url);

    await applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: null });
    publish.mockRestore();

    const row = await rowOf(held.id);
    expect(row).toMatchObject({ width: 1920, media_read_attempts: 0 });
    expect(row.media_read_due_at).not.toBeNull();
  });

  it("stays owed when a Project could not be told, so the message is applied again", async () => {
    const owner = await scope();
    const state = { due: later(), attempts: 1 };
    const held = await given(owner, state);
    await historyRow(owner, held.file_url);
    const publish = vi.spyOn(getStreamRedis(), "xadd").mockRejectedValueOnce(new Error("redis down"));

    await expect(applyMediaRead({ storageKey: held.storage_key, contentType: "video/mp4", media: FILM, cover: null })).rejects.toThrow("redis down");
    publish.mockRestore();

    expect(await stateOf(held.id)).toEqual(state);
  });
});

describe("a paste into another studio", () => {
  it.each([
    ["owed", (): State => ({ due: later(), attempts: 2 })],
    ["given up", (): State => ({ due: null, attempts: 5 })],
    ["settled", (): State => SETTLED],
  ])("copies an %s row's state with it", async (_name, state) => {
    const start = state();
    const source = await given(await scope(), start);
    const target = await scope();

    await pasteAssets({ projectId: target.projectId, userId: target.userId, urls: [source.file_url], pairs: [], history: [] });

    const [row] = await sql<Row[]>`SELECT * FROM studio_assets WHERE studio_id = ${target.studioId} AND storage_key = ${source.storage_key}`;
    expect({ due: row!.media_read_due_at, attempts: row!.media_read_attempts }).toEqual(start);
  });

  it("owes a read for a film filed without the cover its source row has", async () => {
    const from = await scope();
    const source = await given(from, SETTLED, { width: 1, height: 1, duration: 1 });
    // Under a key of its own, so the film named alone comes without it.
    const cover = await given(from, SETTLED, { mime: "image/png" });
    await sql`UPDATE studio_assets SET cover_asset_id = ${cover.id} WHERE id = ${source.id}`;
    const target = await scope();

    await pasteAssets({ projectId: target.projectId, userId: target.userId, urls: [source.file_url], pairs: [], history: [] });

    const [row] = await sql<Row[]>`SELECT * FROM studio_assets WHERE studio_id = ${target.studioId} AND storage_key = ${source.storage_key}`;
    expect(row).toMatchObject({ width: 1, media_read_attempts: 0 });
    expect(row!.media_read_due_at).not.toBeNull();
  });
});

describe("migration 0166", () => {
  it("builds the index over the whole node history before it locks the ledger", async () => {
    const [first] = readFileSync(MIGRATION, "utf-8").split("--> statement-breakpoint");
    expect(first).toContain("node_history_content_idx");
    await sql.begin(async (migrating) => {
      await migrating.unsafe(first!);
      await sql.begin(async (reading) => {
        await reading`SET LOCAL lock_timeout = '1s'`;
        await reading`SELECT 1 FROM studio_assets LIMIT 1`;
      });
    });
  });

  it("owes a read to live media without numbers and to films without a cover, and to nothing else", async () => {
    const owner = await scope();
    const rows = {
      film: await given(owner, SETTLED),
      picture: await given(owner, SETTLED, { mime: "image/png" }),
      sound: await given(owner, SETTLED, { mime: "audio/mpeg" }),
      coverless: await given(owner, SETTLED, { width: 1, height: 1, duration: 1 }),
      readPicture: await given(owner, SETTLED, { mime: "image/png", width: 1, height: 1 }),
      readSound: await given(owner, SETTLED, { mime: "audio/mpeg", duration: 1 }),
      document: await given(owner, SETTLED, { mime: "application/pdf" }),
      deleted: await given(owner, SETTLED),
      segment: await given(owner, SETTLED, { width: 1, height: 1, duration: 1 }),
      attachment: await given(owner, SETTLED),
      covered: await given(owner, SETTLED, { width: 1, height: 1, duration: 1 }),
    };
    await sql`UPDATE studio_assets SET deleted_at = now() WHERE id = ${rows.deleted.id}`;
    await sql`UPDATE studio_assets SET cover_asset_id = ${rows.readPicture.id} WHERE id = ${rows.covered.id}`;
    await sql`
      INSERT INTO upload_grants (user_id, studio_id, storage_key, declared_size, expires_at, project_id, derived)
      VALUES (${owner.userId}, ${owner.studioId}, ${rows.segment.storage_key}, 1, now(), ${owner.projectId}, true)`;
    // What the browser sends for a file attached to the Agent chat: a byproduct too, but one with a name.
    await sql`
      INSERT INTO upload_grants (user_id, studio_id, storage_key, declared_size, expires_at, project_id, derived, filename)
      VALUES (${owner.userId}, ${owner.studioId}, ${rows.attachment.storage_key}, 1, now(), ${owner.projectId}, true, 'clip.mp4')`;

    const statement = readFileSync(MIGRATION, "utf-8").split("--> statement-breakpoint").find((part) => /^UPDATE "studio_assets"/m.test(part))!;
    await sql.unsafe(statement);

    const owed = [];
    for (const [name, row] of Object.entries(rows)) if ((await stateOf(row.id)).due !== null) owed.push(name);
    expect(owed.sort()).toEqual(["attachment", "coverless", "film", "picture", "sound"]);
  });
});

// DD 5.7: whatever order the events come in, a number once written stays, a
// row without numbers is owed, given up or read, and at most five reads are
// asked for between two uploads of the file.
describe("any order of events", () => {
  it("keeps the invariants", async () => {
    await drain();
    const event = fc.constantFrom("claim", "read", "hit", "finish-read", "finish-missed");
    await fc.assert(
      fc.asyncProperty(fc.array(event, { minLength: 1, maxLength: 12 }), async (events) => {
        const owner = await scope();
        // A picture, because finishing a film also asks the ingest Worker for its
        // presentation, and no Worker answers here.
        const held = await given(owner, { due: past(), attempts: 0 }, { mime: "image/png" });
        let asked = 0;
        let wasRead = false;
        for (const [at, name] of events.entries()) {
          const before = await rowOf(held.id);
          const numbers = { width: 100 + at, height: 100 + at, durationSeconds: 1 + at };
          if (name === "claim") {
            await sql`UPDATE studio_assets SET media_read_due_at = ${past()} WHERE id = ${held.id} AND media_read_due_at IS NOT NULL`;
            asked += (await coreAssetRepo.claimDueMediaReads(10, DELAYS)).length;
          } else if (name === "read") {
            await applyMediaRead({ storageKey: held.storage_key, contentType: "image/png", media: numbers, cover: null });
            wasRead = true;
          } else if (name === "hit") {
            await checkUploadDedup({ studioId: owner.studioId, contentHash: held.content_hash });
          } else {
            await register(owner, { sha256: held.content_hash, contentType: "image/png", ...(name === "finish-read" ? { ...numbers, mediaRead: "read" } : { mediaRead: "failed" }) });
            if (name === "finish-read") wasRead = true;
          }
          const after = await rowOf(held.id);
          const unread = after.media_read_due_at !== null || after.media_read_attempts > 0;
          if (before.width !== null) expect(after.width).toBe(before.width);
          expect(after.width === null).toBe(!wasRead);
          expect(unread).toBe(!wasRead);
          expect(after.media_read_attempts).toBeLessThanOrEqual(DELAYS.length);
          if (name === "hit" || name === "finish-missed") asked = after.media_read_attempts;
          if (!wasRead) expect(asked).toBeLessThanOrEqual(DELAYS.length);
        }
      }),
      { numRuns: 25 },
    );
  });
});
