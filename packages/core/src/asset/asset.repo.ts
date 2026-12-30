// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Asset repository — the studio ledger and permanent Project asset references.
 *
 * A studio_asset is one physical stored object owned by a studio. The
 * `content_hash` is a dedup column only (never part of the URL). Within
 * one studio the same content dedups to a single row (spec
 * 2026-07-04-asset-layer-v1); across studios each owns its own copy.
 * Attribution (which studio a row belongs to) is decided by the caller
 * (asset.service.resolveOwnerStudioId); this repo is attribution-agnostic.
 */

import { and, desc, eq, gt, isNotNull, isNull, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type DbTx } from "@core/db/client.js";
import { inList } from "@core/db/in-list.js";
import { projectAssetRefs, projects, studioAssets } from "@core/db/schema.js";
import { coverKeyFor } from "@core/infra/storage/index.js";
import * as maintenanceRepo from "@core/maintenance/maintenance.repo.js";
import type { MediaNumbers, ProjectAssetReferenceEntity, ProjectRegisteredAsset, StudioAssetEntity } from "@breatic/shared";

/** A retired physical key cannot acquire a new live reference. */
export class StorageKeyRetiredError extends Error {
  /**
   * Construct a typed conflict without exposing object bytes.
   * @param storageKey - The exact retired key.
   * @throws {never} Never.
   */
  constructor(readonly storageKey: string) {
    super("storage_key_retired");
    this.name = "StorageKeyRetiredError";
  }
}

/**
 * Map a Drizzle row to a StudioAssetEntity.
 * @param row - Raw row selected from `studio_assets`.
 * @returns The mapped `StudioAssetEntity`.
 * @throws {never} Never.
 */
function toEntity(row: typeof studioAssets.$inferSelect): StudioAssetEntity {
  return {
    id: row.id,
    studioId: row.studioId,
    contentHash: row.contentHash,
    storageKey: row.storageKey,
    fileUrl: row.fileUrl,
    sizeBytes: row.sizeBytes,
    mimeType: row.mimeType,
    kind: row.kind as StudioAssetEntity["kind"],
    source: row.source as StudioAssetEntity["source"],
    producedByUserId: row.producedByUserId,
    generationTaskId: row.generationTaskId,
    width: row.width,
    height: row.height,
    durationSeconds: row.durationSeconds,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

/** Fields required to register a physical asset row. */
export interface RegisterAssetInput {
  studioId: string;
  /** Who first brought this content in — see StudioAssetEntity. */
  producedByUserId: string;
  contentHash: string;
  storageKey: string;
  fileUrl: string;
  sizeBytes: number;
  mimeType: string;
  kind: StudioAssetEntity["kind"];
  source: StudioAssetEntity["source"];
  generationTaskId?: string;
  /** What the media container read; null for anything it had no number for. */
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  /**
   * The cover this row points at, set on the insert so a video is never
   * readable without the frame that was cut for it (#187).
   */
  coverAssetId?: string | null;
  /** Whether its media is still to be read; absent when no read is owed. */
  mediaRead?: MediaReadState;
}

/**
 * Scan live registered assets carrying a generation-task provenance identity.
 * @param cursor - The last emitted asset identity, or the first page.
 * @param limit - The configured bounded batch size.
 * @returns Canonical ledger rows in immutable-id order.
 * @throws {Error} When the database read fails.
 */
export async function scanGenerationMediaAssets(cursor: string | null, limit: number): Promise<StudioAssetEntity[]> {
  const rows = await db.select().from(studioAssets).where(and(
    isNotNull(studioAssets.generationTaskId), isNull(studioAssets.deletedAt), cursor === null ? undefined : gt(studioAssets.id, cursor),
  )).orderBy(studioAssets.id).limit(limit);
  return rows.map(toEntity);
}

/**
 * The live asset owned by a studio with a given content hash, or null.
 * @param studioId - Owner studio.
 * @param contentHash - sha256 hex of the content.
 * @returns The `StudioAssetEntity`, or null when none exists.
 * @throws {Error} When the database query fails.
 */
export async function findByStudioAndHash(
  studioId: string,
  contentHash: string,
): Promise<StudioAssetEntity | null> {
  return (await findByStudioAndHashes(studioId, [contentHash])).get(contentHash) ?? null;
}

/**
 * The live assets owned by a studio with these content hashes.
 * @param studioId - Owner studio.
 * @param contentHashes - sha256 hex of each content.
 * @param tx - An enclosing transaction, when the caller holds one.
 * @returns Per hash the studio holds, its row.
 * @throws {Error} When the database query fails.
 */
export async function findByStudioAndHashes(studioId: string, contentHashes: readonly string[], tx?: DbTx): Promise<Map<string, StudioAssetEntity>> {
  if (contentHashes.length === 0) return new Map();
  const rows = await (tx ?? db).select().from(studioAssets)
    .where(and(eq(studioAssets.studioId, studioId), inList(studioAssets.contentHash, contentHashes), isNull(studioAssets.deletedAt)));
  return new Map(rows.map((row) => [row.contentHash, toEntity(row)]));
}

/**
 * A live asset row by id, only when it belongs to `studioId`.
 * @param studioId - The studio the row must belong to.
 * @param assetId - The row's id.
 * @param tx - An enclosing business transaction, when supplied.
 * @returns The `StudioAssetEntity`, or null when there is no live row with
 *   that id in that studio.
 * @throws {Error} When the database query fails.
 */
export async function findLiveInStudio(
  studioId: string,
  assetId: string,
  tx?: DbTx,
): Promise<StudioAssetEntity | null> {
  const rows = await (tx ?? db)
    .select()
    .from(studioAssets)
    .where(
      and(
        eq(studioAssets.id, assetId),
        eq(studioAssets.studioId, studioId),
        isNull(studioAssets.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
}

/**
 * A live asset row by its storage key, only when it belongs to `studioId`.
 * @param studioId - The studio the row must belong to.
 * @param storageKey - The object's storage key.
 * @returns The `StudioAssetEntity`, or null when no live row of that studio
 *   has the key.
 * @throws {Error} When the database query fails.
 */
export async function findLiveByKeyInStudio(
  studioId: string,
  storageKey: string,
): Promise<StudioAssetEntity | null> {
  return (await findLiveByKeysInStudio(studioId, [storageKey])).get(storageKey) ?? null;
}

/**
 * The live rows of a studio stored under these keys.
 * @param studioId - The studio the rows must belong to.
 * @param storageKeys - The objects' storage keys.
 * @returns Per key the studio has a live row under, that row.
 * @throws {Error} When the database query fails.
 */
export async function findLiveByKeysInStudio(studioId: string, storageKeys: readonly string[]): Promise<Map<string, StudioAssetEntity>> {
  if (storageKeys.length === 0) return new Map();
  const rows = await db.select().from(studioAssets)
    .where(and(eq(studioAssets.studioId, studioId), inList(studioAssets.storageKey, storageKeys), isNull(studioAssets.deletedAt)));
  return new Map(rows.map((row) => [row.storageKey, toEntity(row)]));
}

/**
 * An asset row by id, deleted or not.
 * @param assetId - The row's id.
 * @param tx - An enclosing transaction, when the caller holds one.
 * @returns The `StudioAssetEntity`, or null when no row has that id.
 * @throws {Error} When the database query fails.
 */
export async function findById(assetId: string, tx?: DbTx): Promise<StudioAssetEntity | null> {
  const rows = await (tx ?? db)
    .select()
    .from(studioAssets)
    .where(eq(studioAssets.id, assetId))
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
}

/** When a row's media is to be read again, and how many reads were asked for (inner#2379). */
export interface MediaReadState {
  /** Null when no read is owed. */
  dueAt: Date | null;
  attempts: number;
}

/** A row no read of whose media succeeded: it owes one, or used all of them. */
const unread = and(isNull(studioAssets.deletedAt), or(isNotNull(studioAssets.mediaReadDueAt), gt(studioAssets.mediaReadAttempts, 0)));

/** One stored object whose media is to be read now. */
export interface DueMediaRead {
  storageKey: string;
  mimeType: string;
  /** The due time the read was claimed at; with the key it names the read. */
  dueAt: Date;
}

/**
 * Claim the objects whose media read is due, latest due first, so a file
 * somebody just brought in goes ahead of any backlog. The claim
 * counts the read and sets the time of the next one on every live row of the
 * object that owes it, before anybody is asked to read, so a process that
 * dies in between loses no more than this read. The last read leaves no next.
 * @param limit - Rows to take at most.
 * @param retryDelaysMs - The wait before each read; its length is how many a row gets.
 * @returns One entry per object.
 * @throws {Error} When the database query fails.
 */
export async function claimDueMediaReads(limit: number, retryDelaysMs: readonly number[]): Promise<DueMediaRead[]> {
  // PostgreSQL arrays count from 1 and answer NULL past their end: after the
  // nth read the next wait is element n + 1, and after the last one none.
  const delays = sql`ARRAY[${sql.join(retryDelaysMs.map((delay) => sql`${delay}::bigint`), sql`, `)}]`;
  const rows = await db.execute<{ storage_key: string; mime_type: string; due_at: string }>(sql`
    WITH due AS (
      SELECT storage_key, media_read_due_at FROM ${studioAssets}
      WHERE media_read_due_at <= now() AND deleted_at IS NULL
      ORDER BY media_read_due_at DESC LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ), objects AS (
      SELECT storage_key, min(media_read_due_at) AS due_at FROM due GROUP BY storage_key
    ), claimed AS (
      UPDATE ${studioAssets} AS a
      SET media_read_attempts = a.media_read_attempts + 1,
          media_read_due_at = now() + (${delays})[a.media_read_attempts + 2] * interval '1 millisecond'
      FROM objects
      WHERE a.storage_key = objects.storage_key AND a.media_read_due_at IS NOT NULL AND a.deleted_at IS NULL
      RETURNING a.storage_key, a.mime_type, objects.due_at
    )
    SELECT DISTINCT ON (due_at, storage_key) storage_key, mime_type, due_at FROM claimed ORDER BY due_at, storage_key
  `);
  return rows.map((row) => ({ storageKey: row.storage_key, mimeType: row.mime_type, dueAt: new Date(row.due_at) }));
}

/**
 * Have a row's media read at the next sweep, counting from the first read
 * again: somebody brought the same bytes in and has nothing to show them
 * with. A row whose media was read is left alone.
 * @param assetId - The row's id.
 * @param only - `given_up` leaves a row that still owes a read its own time.
 * @returns Nothing, once written.
 * @throws {Error} When the database query fails.
 */
export async function askMediaReadNow(assetId: string, only?: "given_up"): Promise<void> {
  await db
    .update(studioAssets)
    .set({ mediaReadDueAt: sql`now()`, mediaReadAttempts: 0 })
    .where(and(eq(studioAssets.id, assetId), unread, only === undefined ? undefined : isNull(studioAssets.mediaReadDueAt)));
}

/** A row waiting for its media, and the state {@link settleMediaRead} expects to still find. */
export interface UnreadAsset {
  asset: StudioAssetEntity;
  seen: { dueAt: string | null; attempts: number };
}

/**
 * Write what a read found onto every live row of an object that waits for it,
 * and say which those are. A number a row already has stands. A file sent as
 * video that holds only sound becomes audio, as registration files one.
 *
 * The rows still count as waiting afterwards: {@link settleMediaRead} ends
 * that, once everything else the read owes is done.
 * @param storageKey - The object's key.
 * @param read - What the read found.
 * @param read.contentType - The type the object is.
 * @param read.kind - The kind the ledger files that type under.
 * @param read.media - The numbers, each null when the file has none.
 * @returns The rows, as written.
 * @throws {Error} When the database query fails.
 */
export async function fillUnreadMedia(
  storageKey: string,
  read: { contentType: string; kind: StudioAssetEntity["kind"]; media: MediaNumbers },
): Promise<UnreadAsset[]> {
  const rows = await db
    .update(studioAssets)
    .set({
      width: sql`COALESCE(${studioAssets.width}, ${read.media.width}::integer)`,
      height: sql`COALESCE(${studioAssets.height}, ${read.media.height}::integer)`,
      durationSeconds: sql`COALESCE(${studioAssets.durationSeconds}, ${read.media.durationSeconds}::numeric)`,
      ...(read.kind === "audio" && {
        mimeType: sql`CASE WHEN ${studioAssets.kind} = 'video' THEN ${read.contentType} ELSE ${studioAssets.mimeType} END`,
        kind: read.kind,
      }),
    })
    .where(and(eq(studioAssets.storageKey, storageKey), unread))
    .returning({ row: studioAssets, dueAt: sql<string | null>`${studioAssets.mediaReadDueAt}::text` });
  return rows.map(({ row, dueAt }) => ({ asset: toEntity(row), seen: { dueAt, attempts: row.mediaReadAttempts } }));
}

/**
 * Record that a row's media was read. A row asked for again since the read's
 * result began to be applied stays owed: whoever asked may hold a node this
 * application did not reach.
 * @param unreadAsset - The row, as {@link fillUnreadMedia} gave it.
 * @returns Nothing, once written.
 * @throws {Error} When the database query fails.
 */
export async function settleMediaRead(unreadAsset: UnreadAsset): Promise<void> {
  const { asset, seen } = unreadAsset;
  await db
    .update(studioAssets)
    .set({ mediaReadDueAt: null, mediaReadAttempts: 0 })
    .where(and(
      eq(studioAssets.id, asset.id),
      eq(studioAssets.mediaReadAttempts, seen.attempts),
      // As text, which keeps the microseconds a Date drops.
      sql`${studioAssets.mediaReadDueAt}::text IS NOT DISTINCT FROM ${seen.dueAt}::text`,
    ));
}

/**
 * A live asset row stored under a key, from any studio. Storage keys are
 * tenant-neutral, so every row under one key describes the same bytes.
 * @param storageKey - The object's storage key.
 * @param tx - Optional shared key transaction.
 * @returns One such row, or null when no live asset is stored under it.
 * @throws {Error} When the database query fails.
 */
export async function findLiveByStorageKey(storageKey: string, tx?: DbTx): Promise<StudioAssetEntity | null> {
  const [row] = await (tx ?? db)
    .select()
    .from(studioAssets)
    .where(and(eq(studioAssets.storageKey, storageKey), isNull(studioAssets.deletedAt)))
    .limit(1);
  return row ? toEntity(row) : null;
}

/**
 * Every live asset row stored under a key, from any studio: studios that
 * uploaded the same bytes each hold a row over the one object.
 * @param storageKey - The object's storage key.
 * @returns The rows, empty when none is live.
 * @throws {Error} When the database query fails.
 */
export async function listLiveByStorageKey(storageKey: string): Promise<StudioAssetEntity[]> {
  const rows = await db
    .select()
    .from(studioAssets)
    .where(and(eq(studioAssets.storageKey, storageKey), isNull(studioAssets.deletedAt)));
  return rows.map(toEntity);
}

/**
 * Register a physical asset with WITHIN-STUDIO dedup. If the studio
 * already has a live asset with this content hash, nothing new is stored
 * and the existing row is returned (`deduped: true`); otherwise the new
 * row is inserted (`deduped: false`). Concurrency-safe: the insert uses
 * `ON CONFLICT DO NOTHING` on the `(studio_id, content_hash)` partial
 * unique (WHERE deleted_at IS NULL), so two racing callers converge on
 * one row.
 * @param input - The asset fields (studioId is the resolved owner).
 * @returns The asset entity plus whether it was a dedup hit.
 * @throws {StorageKeyRetiredError} When the input key is retired without a live canonical alternative.
 * @throws {Error} If the insert conflicts but no existing row is found
 *   (should be impossible - indicates index/predicate drift).
 */
export async function registerWithDedup(
  input: RegisterAssetInput,
): Promise<{ asset: StudioAssetEntity; deduped: boolean }> {
  const { studioId, ...asset } = input;
  return (await registerBatch(studioId, [asset]))[0]!;
}

/** Each registration holds an advisory lock to the end of its transaction, and PostgreSQL's lock table is shared by every connection. */
const REGISTRATIONS_PER_TRANSACTION = 500;

/**
 * Register many assets of one studio, each as {@link registerWithDedup} does. Every {@link REGISTRATIONS_PER_TRANSACTION}
 * are one transaction, so a failure leaves the batches before it registered and nothing of its own.
 * @param studioId - The owning studio.
 * @param inputs - The assets' fields; two of the same content resolve to one row.
 * @returns Per input, in order, its row and whether the studio held that content before.
 * @throws {StorageKeyRetiredError} When a key is retired without a live canonical alternative.
 * @throws {Error} When a database statement fails.
 */
export async function registerManyWithDedup(
  studioId: string,
  inputs: readonly Omit<RegisterAssetInput, "studioId">[],
): Promise<Array<{ asset: StudioAssetEntity; deduped: boolean }>> {
  const registered: Array<{ asset: StudioAssetEntity; deduped: boolean }> = [];
  for (let at = 0; at < inputs.length; at += REGISTRATIONS_PER_TRANSACTION) {
    registered.push(...await registerBatch(studioId, inputs.slice(at, at + REGISTRATIONS_PER_TRANSACTION)));
  }
  return registered;
}

/**
 * Register one transaction's worth of assets.
 * @param studioId - The owning studio.
 * @param inputs - The assets' fields.
 * @returns Per input, its row and whether the studio held that content before.
 * @throws {StorageKeyRetiredError} When a key is retired without a live canonical alternative.
 * @throws {Error} When a statement fails, or an insert conflicts and no row holds that content.
 */
async function registerBatch(
  studioId: string,
  inputs: readonly Omit<RegisterAssetInput, "studioId">[],
): Promise<Array<{ asset: StudioAssetEntity; deduped: boolean }>> {
  return db.transaction(async (tx) => {
    const keys = inputs.map((input) => input.storageKey);
    await maintenanceRepo.lockKeys(keys, tx);
    const retired = await maintenanceRepo.findRetiredKeys(keys, tx);
    const usable = inputs.filter((input) => !retired.has(input.storageKey));
    const inserted = usable.length === 0 ? [] : await tx
      .insert(studioAssets)
      .values(usable.map((input) => ({
        studioId,
        // Only lands on an INSERT. A dedup hit takes the onConflictDoNothing
        // path and returns the EXISTING row, so the first producer is kept —
        // see StudioAssetEntity.producedByUserId.
        producedByUserId: input.producedByUserId,
        contentHash: input.contentHash,
        storageKey: input.storageKey,
        fileUrl: input.fileUrl,
        sizeBytes: input.sizeBytes,
        mimeType: input.mimeType,
        kind: input.kind,
        source: input.source,
        generationTaskId: input.generationTaskId ?? null,
        width: input.width ?? null,
        height: input.height ?? null,
        durationSeconds: input.durationSeconds ?? null,
        coverAssetId: input.coverAssetId ?? null,
        mediaReadDueAt: input.mediaRead?.dueAt ?? null,
        mediaReadAttempts: input.mediaRead?.attempts ?? 0,
      })))
      .onConflictDoNothing({
        target: [studioAssets.studioId, studioAssets.contentHash],
        where: sql`deleted_at IS NULL`,
      })
      .returning();
    const written = new Map(inserted.map((row) => [row.contentHash, toEntity(row)]));
    const rest = inputs.filter((input) => !written.has(input.contentHash)).map((input) => input.contentHash);
    const standing = await findByStudioAndHashes(studioId, rest, tx);
    return inputs.map((input) => {
      const own = written.get(input.contentHash);
      const asset = own ?? standing.get(input.contentHash);
      if (retired.has(input.storageKey) && (asset === undefined || asset.storageKey === input.storageKey)) {
        throw new StorageKeyRetiredError(input.storageKey);
      }
      if (asset === undefined) {
        throw new Error(
          "studio_assets dedup conflict but no existing row (index/predicate drift)",
        );
      }
      return { asset, deduped: own === undefined };
    });
  });
}

/**
 * Point a video row that stands without a cover at one filed since (#173): the
 * cover another upload of the same bytes cut, or the one a later media read
 * found (inner#2379). A video registered with its cover carries it from the
 * insert. A column left null reads as "no cover" and shows the Film icon.
 *
 * Idempotent: a replayed message or report reaches a cover key derived from
 * the video's own key, and the dedup resolves to the same cover row, which
 * writes the same id again.
 * @param videoAssetId - The video row to annotate.
 * @param coverAssetId - The registered cover's row id.
 * @throws {Error} When the database query fails.
 */
export async function setCoverAsset(
  videoAssetId: string,
  coverAssetId: string,
): Promise<void> {
  await db
    .update(studioAssets)
    .set({ coverAssetId })
    .where(
      and(eq(studioAssets.id, videoAssetId), isNull(studioAssets.deletedAt)),
    );
}

/**
 * A video's live cover row in its own Studio, as every entry hands a video's media facts out; null for anything that
 * is not a video or has no such cover. A mini-tool output carries the whole row (its id, hash and size).
 * @param asset - The asset's id and kind.
 * @param asset.id - Its id.
 * @param asset.kind - Its kind; only a video has a cover.
 * @param tx - An enclosing transaction, when the caller holds one.
 * @returns The cover's `StudioAssetEntity`, or null.
 * @throws {Error} When the database query fails.
 */
export async function findCoverOf(asset: { id: string; kind: string }, tx?: DbTx): Promise<StudioAssetEntity | null> {
  return (await findCoversOf([asset], tx)).get(asset.id) ?? null;
}

/**
 * The address of a video's live cover in its own Studio; null for anything that is not a video or has no such cover.
 * @param asset - The asset's id and kind.
 * @param asset.id - Its id.
 * @param asset.kind - Its kind; only a video has a cover.
 * @returns The cover's address, or null.
 * @throws {Error} When the database query fails.
 */
export async function findCoverUrlOf(asset: { id: string; kind: string }): Promise<string | null> {
  return (await findCoverOf(asset))?.fileUrl ?? null;
}

/** A ledger row together with whether its media is still to be read. */
export type AssetWithMediaRead = StudioAssetEntity & { mediaRead: MediaReadState };

/**
 * Map a row to an {@link AssetWithMediaRead}.
 * @param row - Raw row selected from `studio_assets`.
 * @returns The entity and its media read state, of one read.
 */
function toAssetWithMediaRead(row: typeof studioAssets.$inferSelect): AssetWithMediaRead {
  return { ...toEntity(row), mediaRead: { dueAt: row.mediaReadDueAt, attempts: row.mediaReadAttempts } };
}

/**
 * Several videos' live cover rows, each as {@link findCoverOf} reads one.
 * @param assets - The assets' ids and kinds.
 * @param tx - An enclosing transaction, when the caller holds one.
 * @returns Per video that has a live cover in its own Studio, by its id, the cover's row.
 * @throws {Error} When the database query fails.
 */
export async function findCoversOf(assets: readonly { id: string; kind: string }[], tx?: DbTx): Promise<Map<string, StudioAssetEntity>> {
  const videos = assets.filter((asset) => asset.kind === "video").map((asset) => asset.id);
  if (videos.length === 0) return new Map();
  const cover = alias(studioAssets, "cover");
  const rows = await (tx ?? db)
    .select({ id: studioAssets.id, cover })
    .from(studioAssets)
    .innerJoin(cover, eq(cover.id, studioAssets.coverAssetId))
    .where(and(inList(studioAssets.id, videos), isNull(cover.deletedAt), eq(cover.studioId, studioAssets.studioId)));
  return new Map(rows.map((row) => [row.id, toEntity(row.cover)]));
}

/**
 * One live row for each storage key, and the cover row under each key that
 * names a video, in two queries.
 * @param keys - The storage keys.
 * @returns Per key found, its live row and cover row.
 * @throws {Error} When the database query fails.
 */
export async function findByStorageKeys(
  keys: readonly string[],
): Promise<Map<string, { asset: AssetWithMediaRead; cover: AssetWithMediaRead | null }>> {
  const found = new Map<string, { asset: AssetWithMediaRead; cover: AssetWithMediaRead | null }>();
  if (keys.length === 0) return found;
  const unique = [...new Set(keys)];
  // Rows under one key describe the same bytes, so one per key is enough.
  const rows = await db
    .selectDistinctOn([studioAssets.storageKey])
    .from(studioAssets)
    .where(and(inList(studioAssets.storageKey, unique), isNull(studioAssets.deletedAt)))
    .orderBy(studioAssets.storageKey);
  for (const row of rows) found.set(row.storageKey, { asset: toAssetWithMediaRead(row), cover: null });
  const cover = alias(studioAssets, "cover");
  const covers = await db
    .select({ videoKey: studioAssets.storageKey, cover })
    .from(studioAssets)
    .innerJoin(cover, eq(cover.id, studioAssets.coverAssetId))
    .where(
      and(
        inList(studioAssets.storageKey, unique),
        eq(studioAssets.kind, "video"),
        isNull(studioAssets.deletedAt),
        inList(cover.storageKey, unique.map(coverKeyFor)),
        isNull(cover.deletedAt),
      ),
    );
  for (const { videoKey, cover: row } of covers) {
    const entry = found.get(videoKey);
    if (entry !== undefined && entry.cover === null && row.storageKey === coverKeyFor(videoKey)) entry.cover = toAssetWithMediaRead(row);
  }
  return found;
}

/**
 * Total live storage a studio uses, in bytes (sum of its assets' sizes).
 * @param studioId - Studio to sum.
 * @returns The byte total (0 when the studio owns no live assets).
 * @throws {Error} When the database query fails.
 */
export async function usageByStudio(studioId: string): Promise<number> {
  const rows = await db
    .select({
      total: sql<string>`COALESCE(SUM(${studioAssets.sizeBytes}), 0)`,
    })
    .from(studioAssets)
    .where(
      and(eq(studioAssets.studioId, studioId), isNull(studioAssets.deletedAt)),
    );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Total live storage a SET of studios uses, in bytes (raw SUM, no
 * cross-studio dedup). Backs the account-level roll-up (#1826 §5.3):
 * an account's usage is the sum over its personal ∪ administered team
 * studios. Since dedup is per-studio, identical content in two of the
 * given studios is two physical rows and is counted twice — this is the
 * intended raw-sum semantics.
 * @param studioIds - Studios to sum (empty → 0, no query issued).
 * @returns The byte total across all given studios' live assets.
 * @throws {Error} When the database query fails.
 */
export async function usageByStudios(studioIds: string[]): Promise<number> {
  if (studioIds.length === 0) return 0;
  const rows = await db
    .select({
      total: sql<string>`COALESCE(SUM(${studioAssets.sizeBytes}), 0)`,
    })
    .from(studioAssets)
    .where(
      and(inArray(studioAssets.studioId, studioIds), isNull(studioAssets.deletedAt)),
    );
  return Number(rows[0]?.total ?? 0);
}

/**
 * The files projects use, each once per project: their media, and the covers
 * of the videos among it, which have no reference of their own.
 * @param scope - Which projects, as a condition on `p`.
 * @returns A subquery of `project_id` and `asset_id`.
 */
function filesInProjects(scope: SQL): SQL {
  const refs = sql`${projectAssetRefs} ref JOIN ${projects} p ON p.id = ref.project_id JOIN ${studioAssets} file ON file.id = ref.asset_id
    WHERE ref.deleted_at IS NULL AND file.deleted_at IS NULL AND ${scope}`;
  return sql`(SELECT ref.project_id, ref.asset_id FROM ${refs}
    UNION SELECT ref.project_id, file.cover_asset_id FROM ${refs} AND file.cover_asset_id IS NOT NULL)`;
}

/**
 * What the files of each project weigh. A file two projects use counts in both.
 * @param scope - All of a studio's projects, or one of them.
 * @param scope.studioId - The studio, when it is all of its.
 * @param scope.projectId - The project, when it is one.
 * @returns The bytes of every project that uses any file.
 * @throws {Error} When the database query fails.
 */
export async function usageByProject(scope: { studioId: string } | { projectId: string }): Promise<Map<string, number>> {
  const used = filesInProjects("studioId" in scope ? sql`p.studio_id = ${scope.studioId}` : sql`p.id = ${scope.projectId}`);
  const rows = await db.execute<{ project_id: string; total: string }>(sql`
    SELECT used.project_id, SUM(file.size_bytes)::text AS total
    FROM ${used} used JOIN ${studioAssets} file ON file.id = used.asset_id AND file.deleted_at IS NULL
    GROUP BY used.project_id`);
  return new Map(rows.map((row) => [row.project_id, Number(row.total)]));
}

/**
 * What a studio's files that no project uses weigh: its picture, media removed from every project.
 * @param studioId - The studio.
 * @returns The bytes.
 * @throws {Error} When the database query fails.
 */
export async function usageOutsideProjects(studioId: string): Promise<number> {
  const rows = await db.execute<{ total: string }>(sql`
    SELECT COALESCE(SUM(file.size_bytes), 0)::text AS total
    FROM ${studioAssets} file
    WHERE file.studio_id = ${studioId} AND file.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM ${filesInProjects(sql`p.studio_id = ${studioId}`)} used WHERE used.asset_id = file.id)`);
  return Number(rows[0]?.total ?? 0);
}

/**
 * Read any global live reference to an exact key using the caller's optional transaction.
 * @param key - Exact candidate key.
 * @param tx - Optional caller transaction.
 * @returns Whether any studio currently references this key.
 * @throws {Error} When the database query fails.
 */
export async function hasLiveStorageKey(key: string, tx?: DbTx): Promise<boolean> {
  const rows = await (tx ?? db).select({ id: studioAssets.id }).from(studioAssets)
    .where(and(eq(studioAssets.storageKey, key), isNull(studioAssets.deletedAt))).limit(1);
  return rows.length > 0;
}

/**
 * Read a live canonical winner by immutable ledger identity.
 * @param id - Grant's completed canonical asset.
 * @param tx - Optional caller transaction.
 * @returns Canonical live asset or null.
 * @throws {Error} When the database query fails.
 */
export async function findLiveById(id: string, tx?: DbTx): Promise<StudioAssetEntity | null> {
  const [row] = await (tx ?? db).select().from(studioAssets)
    .where(and(eq(studioAssets.id, id), isNull(studioAssets.deletedAt))).limit(1);
  return row ? toEntity(row) : null;
}

/** A keyset boundary retaining PostgreSQL timestamp precision. */
export interface ProjectAssetCursor { createdAt: string; id: string }

/** A scoped read from the one canonical registered-media projection. */
export interface ProjectMediaQuery {
  projectId: string;
  studioId: string;
  assetId?: string;
  /** The kind a list reads; a read by `assetId` ignores it. Defaults to video. */
  kind?: "image" | "video" | "audio";
  cursor?: ProjectAssetCursor;
  limit: number;
}

/** A canonical API projection alongside its full-precision page boundary. */
export interface ProjectMediaRow { media: ProjectRegisteredAsset; cursorAt: string }

/**
 * Read a batch of live registered identities in one Studio.
 * @param studioId - The Project's actual owning Studio.
 * @param assetIds - The unique identities to validate together.
 * @param tx - An enclosing business transaction, when supplied.
 * @returns The canonical live ledger records.
 * @throws {Error} When the database query fails.
 */
export async function findLiveManyInStudio(studioId: string, assetIds: readonly string[], tx?: DbTx): Promise<StudioAssetEntity[]> {
  if (assetIds.length === 0) return [];
  const rows = await (tx ?? db).select().from(studioAssets)
    .where(and(eq(studioAssets.studioId, studioId), inList(studioAssets.id, assetIds), isNull(studioAssets.deletedAt)));
  return rows.map(toEntity);
}

/**
 * Resolve declared identities in bulk so the service can classify their scope.
 * @param assetIds - Valid UUID identities explicitly stored as media sources.
 * @param storageKeys - Keys resolved by the existing storage URL classifier.
 * @param tx - An enclosing business transaction, when supplied.
 * @returns Live canonical ledger rows, including foreign rows for classification only.
 * @throws {Error} When the database read fails.
 */
export async function findLiveMediaIdentities(assetIds: readonly string[], storageKeys: readonly string[], tx?: DbTx): Promise<StudioAssetEntity[]> {
  if (assetIds.length === 0 && storageKeys.length === 0) return [];
  const rows = await (tx ?? db).select().from(studioAssets).where(and(
    isNull(studioAssets.deletedAt),
    or(
      assetIds.length === 0 ? undefined : inArray(studioAssets.id, [...assetIds]),
      storageKeys.length === 0 ? undefined : inArray(studioAssets.storageKey, [...storageKeys]),
    ),
  ));
  return rows.map(toEntity);
}

/**
 * Map a physical association row without exporting Drizzle-inferred types.
 * @param row - The stored association row.
 * @returns The handwritten Project reference entity.
 * @throws {never} Never.
 */
function toReferenceEntity(row: typeof projectAssetRefs.$inferSelect): ProjectAssetReferenceEntity {
  return {
    id: row.id, projectId: row.projectId, assetId: row.assetId, displayName: row.displayName,
    createdAt: row.createdAt, updatedAt: row.updatedAt, deletedAt: row.deletedAt,
  };
}

/**
 * Read copyable live references through the canonical owning ledger.
 * @param projectId - The authorized source Project.
 * @param studioId - Its current live owning Studio.
 * @param tx - The caller's Project-copy transaction.
 * @returns Only live source references to live assets in that Studio.
 * @throws {Error} When the database read fails.
 */
export async function readLiveProjectReferences(projectId: string, studioId: string, tx: DbTx): Promise<ProjectAssetReferenceEntity[]> {
  const rows = await tx.select({ reference: projectAssetRefs }).from(projectAssetRefs)
    .innerJoin(studioAssets, eq(studioAssets.id, projectAssetRefs.assetId))
    .where(and(
      eq(projectAssetRefs.projectId, projectId), isNull(projectAssetRefs.deletedAt),
      eq(studioAssets.studioId, studioId), isNull(studioAssets.deletedAt),
    )).orderBy(projectAssetRefs.assetId);
  return rows.map((row) => toReferenceEntity(row.reference));
}

/**
 * The live Projects holding a live reference to any live asset row stored under a key, whatever their Studio (frames-split
 * §7.20): work derived from the stored bytes (a video's presentation, an audio's peaks) is shared by every row under the
 * key, and a paste into another Studio files a row of its own under the same key. A Project counts as live when it is
 * neither archived nor deleted, as `countLiveProjectsInStudio` counts it.
 * @param storageKey - The stored bytes' key.
 * @returns The Projects' ids, in no particular order.
 * @throws {Error} When the database read fails.
 */
export async function listProjectsReferencingStorageKey(storageKey: string): Promise<string[]> {
  return (await listProjectsKeepingStorageKey(storageKey)).filter((project) => project.archivedAt === null).map((project) => project.id);
}

/**
 * Every Project not deleted that holds a live reference to a live row stored
 * under a key, whatever its Studio. An archived one counts: what a late media
 * read fills in is there when it is restored (inner#2379).
 * @param storageKey - The stored bytes' key.
 * @returns Each Project, its Studio and when it was archived, in no particular order.
 * @throws {Error} When the database read fails.
 */
export async function listProjectsKeepingStorageKey(storageKey: string): Promise<Array<{ id: string; studioId: string; archivedAt: Date | null }>> {
  return db.selectDistinct({ id: projects.id, studioId: projects.studioId, archivedAt: projects.archivedAt }).from(projectAssetRefs)
    .innerJoin(studioAssets, eq(studioAssets.id, projectAssetRefs.assetId))
    .innerJoin(projects, eq(projects.id, projectAssetRefs.projectId))
    .where(and(
      eq(studioAssets.storageKey, storageKey), isNull(studioAssets.deletedAt), isNull(projectAssetRefs.deletedAt), isNull(projects.deletedAt),
    ));
}

/**
 * Ensure a previously validated batch in the caller's business transaction.
 * @param projectId - The Project accepting use of the assets.
 * @param assetIds - Canonical, unique asset ids in stable order.
 * @param displayNames - Verified original names, when known.
 * @param tx - The transaction containing validation and association writes.
 * @returns The live durable relationships in asset-id order.
 * @throws {Error} When the database insert or read fails.
 */
export async function ensureProjectReferences(
  projectId: string,
  assetIds: readonly string[],
  displayNames: Readonly<Record<string, string>>,
  tx: DbTx,
): Promise<ProjectAssetReferenceEntity[]> {
  return (await ensureProjectReferencesDetailed(projectId, assetIds, displayNames, tx)).references;
}

/** Canonical relationships and the identities inserted by this SQL statement. */
export interface ProjectReferenceAcceptance {
  references: ProjectAssetReferenceEntity[];
  insertedAssetIds: string[];
}

/** Rows of one association insert: each binds several parameters, and a statement takes at most 65,535. */
const REFERENCES_PER_INSERT = 5000;

/**
 * Ensure a validated batch and distinguish actual inserts from existing rows.
 * @param projectId - The Project accepting the assets.
 * @param assetIds - Canonical, unique asset identities in stable order.
 * @param displayNames - Verified original names, when known.
 * @param tx - The transaction containing validation and association writes.
 * @returns Live relationships and identities returned by PostgreSQL's insert.
 * @throws {Error} When the database insert or read fails.
 */
export async function ensureProjectReferencesDetailed(
  projectId: string,
  assetIds: readonly string[],
  displayNames: Readonly<Record<string, string>>,
  tx: DbTx,
): Promise<ProjectReferenceAcceptance> {
  if (assetIds.length === 0) return { references: [], insertedAssetIds: [] };
  const inserted: { assetId: string }[] = [];
  for (let at = 0; at < assetIds.length; at += REFERENCES_PER_INSERT) {
    inserted.push(...await tx.insert(projectAssetRefs).values(assetIds.slice(at, at + REFERENCES_PER_INSERT).map((assetId) => ({
      projectId, assetId, displayName: displayNames[assetId] || null,
    }))).onConflictDoNothing({
      target: [projectAssetRefs.projectId, projectAssetRefs.assetId],
      where: sql`deleted_at IS NULL`,
    }).returning({ assetId: projectAssetRefs.assetId }));
  }
  // A Space can accept a URL before an upload supplies its first verified name.
  const names = Object.fromEntries(assetIds.flatMap((assetId) => (displayNames[assetId] ? [[assetId, displayNames[assetId]]] : [])));
  if (Object.keys(names).length > 0) {
    await tx.update(projectAssetRefs).set({
      displayName: sql`${JSON.stringify(names)}::text::jsonb ->> ${projectAssetRefs.assetId}::text`, updatedAt: sql`${projectAssetRefs.updatedAt}`,
    }).where(and(
      eq(projectAssetRefs.projectId, projectId), inList(projectAssetRefs.assetId, Object.keys(names)),
      isNull(projectAssetRefs.deletedAt), isNull(projectAssetRefs.displayName),
    ));
  }
  return {
    references: await findLiveProjectReferences(projectId, assetIds, tx),
    insertedAssetIds: inserted.map((row) => row.assetId).sort(),
  };
}

/**
 * Read existing live relationships for a bounded canonical asset batch.
 * @param projectId - The Project whose relationships are inspected.
 * @param assetIds - The resolved identities belonging to this Project's Studio.
 * @param tx - The transaction providing the inspection snapshot.
 * @returns Only this batch's live relationships in asset-id order.
 * @throws {Error} When the database read fails.
 */
export async function findLiveProjectReferences(projectId: string, assetIds: readonly string[], tx: DbTx): Promise<ProjectAssetReferenceEntity[]> {
  if (assetIds.length === 0) return [];
  const rows = await tx.select().from(projectAssetRefs)
    .where(and(eq(projectAssetRefs.projectId, projectId), inList(projectAssetRefs.assetId, assetIds), isNull(projectAssetRefs.deletedAt)))
    .orderBy(projectAssetRefs.assetId);
  return rows.map(toReferenceEntity);
}

/**
 * Resolve lists and individual assets with one live Project-media projection.
 * @param input - The owning scope, optional asset identity and page boundary.
 * @param tx - An enclosing business transaction, when supplied.
 * @returns Canonical media with PostgreSQL-precision cursor instants.
 * @throws {Error} When the database query fails.
 */
export async function readProjectMedia(input: ProjectMediaQuery, tx?: DbTx): Promise<ProjectMediaRow[]> {
  const cover = alias(studioAssets, "project_asset_cover");
  const conditions = [
    eq(projectAssetRefs.projectId, input.projectId),
    eq(studioAssets.studioId, input.studioId),
    isNull(projectAssetRefs.deletedAt),
    isNull(studioAssets.deletedAt),
    // A video's cover is shown with its video, never as media of its own (inner#2171 design §5.7).
    ne(studioAssets.source, "cover"),
  ];
  if (input.assetId !== undefined) conditions.push(eq(studioAssets.id, input.assetId));
  else conditions.push(eq(studioAssets.kind, input.kind ?? "video"));
  if (input.cursor !== undefined) {
    conditions.push(sql`(${projectAssetRefs.createdAt}, ${projectAssetRefs.id}) < (${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::uuid)`);
  }
  const rows = await (tx ?? db).select({
    reference: projectAssetRefs,
    asset: studioAssets,
    coverUrl: cover.fileUrl,
    cursorAt: sql<string>`${projectAssetRefs.createdAt}::text`,
  }).from(projectAssetRefs)
    .innerJoin(studioAssets, eq(studioAssets.id, projectAssetRefs.assetId))
    .leftJoin(cover, and(eq(cover.id, studioAssets.coverAssetId), eq(cover.studioId, studioAssets.studioId), isNull(cover.deletedAt)))
    .where(and(...conditions))
    .orderBy(desc(projectAssetRefs.createdAt), desc(projectAssetRefs.id))
    .limit(input.limit);
  return rows.map(({ reference, asset, coverUrl, cursorAt }) => ({
    media: {
      assetId: asset.id, projectReferenceId: reference.id, displayName: reference.displayName,
      kind: asset.kind as StudioAssetEntity["kind"], fileUrl: asset.fileUrl, coverUrl,
      width: asset.width, height: asset.height, durationSeconds: asset.durationSeconds,
      mimeType: asset.mimeType, sizeBytes: asset.sizeBytes,
    },
    cursorAt,
  }));
}

/**
 * Compose the reclaim queue's atomic live-ledger exclusion from its owner.
 * @param storageKey - The key proposed for offline reclaim.
 * @returns The SQL existence predicate to include in the reclaim insert.
 * @throws {never} Never.
 */
export function liveAssetExistsForStorageKey(storageKey: string): SQL {
  return sql`EXISTS (SELECT 1 FROM ${studioAssets} WHERE ${studioAssets.storageKey} = ${storageKey} AND ${studioAssets.deletedAt} IS NULL)`;
}
