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
import type { ProjectAssetReferenceEntity, ProjectRegisteredAsset, StudioAssetEntity } from "@breatic/shared";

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
  const rows = await db
    .select()
    .from(studioAssets)
    .where(
      and(
        eq(studioAssets.studioId, studioId),
        eq(studioAssets.contentHash, contentHash),
        isNull(studioAssets.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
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
    .where(and(eq(studioAssets.studioId, studioId), inList(studioAssets.contentHash, "text", contentHashes), isNull(studioAssets.deletedAt)));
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
 *
 * What an address in our storage names: a key, and the ledger row registered
 * under it. An agent's proposal hands material over by address (inner#1315),
 * so this is how the check learns whether the address is this studio's and
 * what it holds.
 * @param studioId - The studio the row must belong to.
 * @param storageKey - The object's storage key.
 * @param tx - An enclosing business transaction, when supplied.
 * @returns The `StudioAssetEntity`, or null when no live row of that studio
 *   has the key.
 * @throws {Error} When the database query fails.
 */
export async function findLiveByKeyInStudio(
  studioId: string,
  storageKey: string,
  tx?: DbTx,
): Promise<StudioAssetEntity | null> {
  const rows = await (tx ?? db)
    .select()
    .from(studioAssets)
    .where(
      and(
        eq(studioAssets.storageKey, storageKey),
        eq(studioAssets.studioId, studioId),
        isNull(studioAssets.deletedAt),
      ),
    )
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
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
    .where(and(eq(studioAssets.studioId, studioId), inList(studioAssets.storageKey, "text", storageKeys), isNull(studioAssets.deletedAt)));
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

/**
 * Write the media numbers read after a row was registered (#299).
 *
 * Only a live row with none of the three is written: one that has any of them
 * was measured at finish, or by an earlier delivery of this same job, and that
 * reading stands.
 * @param assetId - The row's id.
 * @param numbers - What the media container read.
 * @param numbers.width - Pixel width, or null.
 * @param numbers.height - Pixel height, or null.
 * @param numbers.durationSeconds - Running time, or null.
 * @returns True when the row was written.
 * @throws {Error} When the database query fails.
 */
export async function fillMediaNumbers(
  assetId: string,
  numbers: {
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
  },
): Promise<boolean> {
  const written = await db
    .update(studioAssets)
    .set(numbers)
    .where(
      and(
        eq(studioAssets.id, assetId),
        isNull(studioAssets.width),
        isNull(studioAssets.height),
        isNull(studioAssets.durationSeconds),
        isNull(studioAssets.deletedAt),
      ),
    )
    .returning({ id: studioAssets.id });
  return written.length === 1;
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
      })))
      .onConflictDoNothing({
        target: [studioAssets.studioId, studioAssets.contentHash],
        where: sql`deleted_at IS NULL`,
      })
      .returning();
    const written = new Map(inserted.map((row) => [row.contentHash, toEntity(row)]));
    const rest = inputs.filter((input) => !written.has(input.contentHash)).map((input) => input.contentHash);
    const standing = rest.length === 0 ? written : await findByStudioAndHashes(studioId, rest, tx);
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
 * Point a video row at the cover extracted for it (#173).
 *
 * Written after the cover is registered rather than alongside the video,
 * because the cover row does not exist when the video's row is written: both
 * come out of the same report, and the cover has to be filed before anything
 * can point at it. A column left null reads as "no cover" — the same state an
 * extraction failure leaves, and the same Film icon.
 *
 * Idempotent: a replayed report reaches a cover key derived from the video's
 * own key, so the edge answers the object it already holds and the dedup
 * resolves to the same cover row, which writes the same id again.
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
  if (asset.kind !== "video") return null;
  const cover = alias(studioAssets, "cover");
  const rows = await (tx ?? db)
    .select({ cover })
    .from(studioAssets)
    .innerJoin(cover, eq(cover.id, studioAssets.coverAssetId))
    .where(and(eq(studioAssets.id, asset.id), isNull(cover.deletedAt), eq(cover.studioId, studioAssets.studioId)))
    .limit(1);
  return rows[0] ? toEntity(rows[0].cover) : null;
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

/**
 * The addresses of several videos' live covers, each as {@link findCoverUrlOf} reads one.
 * @param assets - The assets' ids and kinds.
 * @returns Per video that has a live cover in its own Studio, by its id, the cover's address.
 * @throws {Error} When the database query fails.
 */
export async function findCoverUrlsOf(assets: readonly { id: string; kind: string }[]): Promise<Map<string, string>> {
  const videos = assets.filter((asset) => asset.kind === "video").map((asset) => asset.id);
  if (videos.length === 0) return new Map();
  const cover = alias(studioAssets, "cover");
  const rows = await db
    .select({ id: studioAssets.id, url: cover.fileUrl })
    .from(studioAssets)
    .innerJoin(cover, eq(cover.id, studioAssets.coverAssetId))
    .where(and(inList(studioAssets.id, "uuid", videos), isNull(cover.deletedAt), eq(cover.studioId, studioAssets.studioId)));
  return new Map(rows.map((row) => [row.id, row.url]));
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
): Promise<Map<string, { asset: StudioAssetEntity; cover: StudioAssetEntity | null }>> {
  const found = new Map<string, { asset: StudioAssetEntity; cover: StudioAssetEntity | null }>();
  if (keys.length === 0) return found;
  const unique = [...new Set(keys)];
  // Rows under one key describe the same bytes, so one per key is enough.
  const rows = await db
    .selectDistinctOn([studioAssets.storageKey])
    .from(studioAssets)
    .where(and(inList(studioAssets.storageKey, "text", unique), isNull(studioAssets.deletedAt)))
    .orderBy(studioAssets.storageKey);
  for (const row of rows) found.set(row.storageKey, { asset: toEntity(row), cover: null });
  const cover = alias(studioAssets, "cover");
  const covers = await db
    .select({ videoKey: studioAssets.storageKey, cover })
    .from(studioAssets)
    .innerJoin(cover, eq(cover.id, studioAssets.coverAssetId))
    .where(
      and(
        inList(studioAssets.storageKey, "text", unique),
        eq(studioAssets.kind, "video"),
        isNull(studioAssets.deletedAt),
        inList(cover.storageKey, "text", unique.map(coverKeyFor)),
        isNull(cover.deletedAt),
      ),
    );
  for (const { videoKey, cover: row } of covers) {
    const entry = found.get(videoKey);
    if (entry !== undefined && entry.cover === null && row.storageKey === coverKeyFor(videoKey)) entry.cover = toEntity(row);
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
    .where(and(eq(studioAssets.studioId, studioId), inList(studioAssets.id, "uuid", assetIds), isNull(studioAssets.deletedAt)));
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
  const rows = await db.selectDistinct({ id: projectAssetRefs.projectId }).from(projectAssetRefs)
    .innerJoin(studioAssets, eq(studioAssets.id, projectAssetRefs.assetId))
    .innerJoin(projects, eq(projects.id, projectAssetRefs.projectId))
    .where(and(
      eq(studioAssets.storageKey, storageKey), isNull(studioAssets.deletedAt), isNull(projectAssetRefs.deletedAt),
      isNull(projects.deletedAt), isNull(projects.archivedAt),
    ));
  return rows.map((row) => row.id);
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
      eq(projectAssetRefs.projectId, projectId), inList(projectAssetRefs.assetId, "uuid", Object.keys(names)),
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
    .where(and(eq(projectAssetRefs.projectId, projectId), inList(projectAssetRefs.assetId, "uuid", assetIds), isNull(projectAssetRefs.deletedAt)))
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
