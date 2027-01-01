// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Upload-grant repository (#1826, design §2.2 / §3.2) — the anti-spoof
 * authority that REPLACES the prefix-based `isOwnedKey`.
 *
 * When the ticket endpoint mints a tenant-neutral storage key K, it records one
 * grant (user + owner studio + K + where the bytes land). The report endpoint then
 * re-derives ownership from this ledger instead of from a key prefix: the ingest
 * Worker's report (registration terminal) reaches {@link consumeGrant}, which checks
 * ownership and then runs a single-shot CAS marking the grant consumed
 * (anti-replay), AFTER the studio_assets INSERT.
 *
 * Both server and worker issue grants now (#181: the worker's own bytes reach
 * R2 through the same ingest Worker, so they need the same ledger row), which
 * is why this lives in `@domain` — collab never touches it. The `upload_grants`
 * schema itself is defined centrally in `@breatic/core` (the home of every
 * table's schema), and this is still the only place that reads or writes it.
 */

import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, uploadGrants, type DbTx } from "@breatic/core";
import { poseSceneOf, type PoseScene, type StudioAssetEntity } from "@breatic/shared";

/**
 * The uploads that never become an asset row: `"transfer"`, a request body
 * moved through storage (inner#1006), and `"intermediate"`, a picture a
 * generation makes only to hand to its next call (inner#1696).
 */
const UNFILED_SOURCES = ["transfer", "intermediate"] as const;

/** What a grant says its upload is: an asset source, or one that files no asset row. */
export type GrantAssetSource = StudioAssetEntity["source"] | (typeof UNFILED_SOURCES)[number];

/**
 * Whether an upload never becomes an asset row.
 * @param source - What its grant says it is.
 * @returns True for a transfer and for an intermediate.
 */
export function isUnfiled(source: GrantAssetSource | null): source is (typeof UNFILED_SOURCES)[number] {
  return (UNFILED_SOURCES as readonly (string | null)[]).includes(source);
}

/** The Space type whose document holds an upload's placeholder (inner#1709). */
export type SpaceUploadTarget = "document" | "timeline";

/** The 3D object part a picture upload is for (inner#1693 design 6.3). */
export interface SceneLookTarget {
  objectId: string;
  part: string;
  /** The part's `map` when the upload started, or null for none. */
  startMap: string | null;
}

/**
 * Where an upload's result lands once it registers (inner#2072 design 4.6a):
 * a cover or an avatar is pointed at by its project, studio or conversation
 * (an Agent's avatar, inner#2250), written in the registering transaction.
 * Every other upload lands nowhere beyond its row.
 */
export type UploadLanding =
  | { kind: "project_cover"; projectId: string; userId: string }
  | { kind: "studio_avatar"; studioId: string }
  | { kind: "conversation_avatar"; conversationId: string; userId: string };

/**
 * A row of the upload-grant ledger.
 *
 * The grant is the only thing that survives between signing a ticket and
 * hearing back from the ingest Worker, so it carries everything the report
 * handler will need — and everything the sweep will need if no report ever
 * arrives. The context fields travelled up from the browser when it asked for
 * the ticket and were checked against that user's access before landing here,
 * which is why the report may trust them.
 *
 * There is no content hash on it any more. The hash that names the content is
 * the one the Worker computes over the bytes that really landed; a column
 * holding the client's claim would be a column someone reads by mistake.
 */
export interface UploadGrant {
  id: string;
  userId: string;
  studioId: string;
  storageKey: string;
  declaredSize: number;
  consumedAt: Date | null;
  /** Set when this grant died without its bytes ever becoming an asset. */
  voidedAt: Date | null;
  /** The ledger row the bytes registered as, set with `consumedAt`. */
  assetId: string | null;
  /** Why the grant was voided, set with `voidedAt`. */
  failureReason: string | null;
  /** How long the browser has to start the upload. */
  expiresAt: Date;
  /** Node these bytes land on. Null for an upload with no node, such as a Space placeholder (`spaceUploadId`). */
  nodeId: string | null;
  /** The Space placeholder these bytes land in, by its `uploadId`: a Document body block or a Timeline upload clip. */
  spaceUploadId: string | null;
  /** Which Space type holds that placeholder; null exactly when `spaceUploadId` is. */
  spaceUploadTarget: SpaceUploadTarget | null;
  projectId: string | null;
  spaceId: string | null;
  source: string | null;
  toolName: string | null;
  derived: boolean | null;
  filename: string | null;
  /**
   * What the asset this grant produces is, in the ledger's own values (see
   * `StudioAssetEntity["source"]`), `"transfer"` or `"intermediate"`. Null means an ordinary
   * upload.
   */
  assetSource: GrantAssetSource | null;
  /** The generation whose output these bytes are, when they are one. */
  generationTaskId: string | null;
  /** The 3D object part a picture upload is for, and the picture it held at the start (inner#1693). */
  sceneLook: SceneLookTarget | null;
  /** The figures of a pose image (inner#1827); null for every other upload. */
  pose: PoseScene | null;
  /** Where the result lands once registered; null for an ordinary upload. */
  landing?: UploadLanding | null;
  createdAt: Date;
}

/**
 * Read consumed grants in immutable-id order for explicit media backfill.
 * @param cursor - The last emitted grant identity, or the first page.
 * @param limit - The configured bounded batch size.
 * @returns Consumed grant provenance after the cursor.
 * @throws {Error} When the database read fails.
 */
export async function scanConsumedMediaGrants(cursor: string | null, limit: number): Promise<UploadGrant[]> {
  const rows = await db.select().from(uploadGrants).where(and(
    isNotNull(uploadGrants.consumedAt), cursor === null ? undefined : gt(uploadGrants.id, cursor),
  )).orderBy(uploadGrants.id).limit(limit);
  return rows.map(toEntity);
}

/**
 * Map a Drizzle row to an {@link UploadGrant}.
 * @param row - Raw row selected from `upload_grants`.
 * @returns The mapped grant.
 */
function toEntity(row: typeof uploadGrants.$inferSelect): UploadGrant {
  return {
    id: row.id,
    userId: row.userId,
    studioId: row.studioId,
    storageKey: row.storageKey,
    declaredSize: row.declaredSize,
    consumedAt: row.consumedAt,
    voidedAt: row.voidedAt,
    assetId: row.assetId,
    failureReason: row.failureReason,
    expiresAt: row.expiresAt,
    nodeId: row.nodeId,
    spaceUploadId: row.spaceUploadId,
    spaceUploadTarget: row.spaceUploadTarget,
    projectId: row.projectId,
    spaceId: row.spaceId,
    source: row.source,
    toolName: row.toolName,
    derived: row.derived,
    filename: row.filename,
    // Read back as the ledger's own values. Only our own code writes
    // this column, and it writes what `register` accepts.
    assetSource: row.assetSource as GrantAssetSource | null,
    generationTaskId: row.generationTaskId,
    sceneLook: row.sceneObjectId !== null && row.scenePart !== null
      ? { objectId: row.sceneObjectId, part: row.scenePart, startMap: row.sceneStartMap }
      : null,
    pose: poseSceneOf(row.pose) ?? null,
    // Only our own ticket code writes this column, with the shape above.
    landing: (row.landing ?? null) as UploadLanding | null,
    createdAt: row.createdAt,
  };
}

/**
 * Record a grant when the ticket endpoint mints a storage key. The
 * `storage_key` UNIQUE guarantees a key is issued at most once, so a duplicate
 * key throws.
 * @param input - The grant fields.
 * @param input.userId - The user who asked for the ticket.
 * @param input.studioId - The server-resolved owner studio.
 * @param input.storageKey - The minted tenant-neutral key K.
 * @param input.declaredSize - Client-declared byte size (UX pre-check only).
 * @param input.expiresAt - When the ticket stops being usable.
 * @param input.context - Where these bytes are going and what started them.
 * @param input.context.nodeId - Node the bytes land on, when there is one.
 * @param input.context.spaceUploadId - The Space placeholder the bytes land in, when there is one.
 * @param input.context.spaceUploadTarget - The Space type holding that placeholder, given with it.
 * @param input.context.projectId - Project that node belongs to.
 * @param input.context.spaceId - The Space holding that node, or the Space holding the placeholder `spaceUploadId` names.
 * @param input.context.source - What started this upload.
 * @param input.context.toolName - Mini-tool that produced the bytes, if any.
 * @param input.context.derived - True when the bytes came out of another asset.
 * @param input.context.filename - Original file name, shown in history.
 * @param input.context.assetSource - What the resulting asset is, when this is
 *   not an ordinary upload.
 * @param input.context.generationTaskId - The generation that produced these
 *   bytes, when one did.
 * @param input.context.sceneLook - The 3D object part a picture upload is for.
 * @param input.context.pose - The figures of a pose image.
 * @param input.context.landing - Where the result lands once registered.
 * @param tx - Optional enclosing upload admission transaction.
 * @returns The persisted grant.
 * @throws {Error} When the storage key was already issued (UNIQUE violation).
 */
export async function issueGrant(input: {
  userId: string;
  studioId: string;
  storageKey: string;
  declaredSize: number;
  expiresAt: Date;
  context: {
    nodeId?: string | null;
    spaceUploadId?: string | null;
    spaceUploadTarget?: SpaceUploadTarget | null;
    projectId?: string | null;
    spaceId?: string | null;
    source?: string | null;
    toolName?: string | null;
    derived?: boolean | null;
    filename?: string | null;
    assetSource?: GrantAssetSource | null;
    generationTaskId?: string | null;
    sceneLook?: SceneLookTarget | null;
    pose?: PoseScene | null;
    landing?: UploadLanding | null;
  };
}, tx?: DbTx): Promise<UploadGrant> {
  const rows = await (tx ?? db)
    .insert(uploadGrants)
    .values({
      userId: input.userId,
      studioId: input.studioId,
      storageKey: input.storageKey,
      declaredSize: input.declaredSize,
      expiresAt: input.expiresAt,
      nodeId: input.context.nodeId ?? null,
      spaceUploadId: input.context.spaceUploadId ?? null,
      spaceUploadTarget: input.context.spaceUploadTarget ?? null,
      projectId: input.context.projectId ?? null,
      spaceId: input.context.spaceId ?? null,
      source: input.context.source ?? null,
      toolName: input.context.toolName ?? null,
      derived: input.context.derived ?? null,
      filename: input.context.filename ?? null,
      assetSource: input.context.assetSource ?? null,
      generationTaskId: input.context.generationTaskId ?? null,
      sceneObjectId: input.context.sceneLook?.objectId ?? null,
      scenePart: input.context.sceneLook?.part ?? null,
      sceneStartMap: input.context.sceneLook?.startMap ?? null,
      pose: input.context.pose ?? null,
      landing: input.context.landing ?? null,
    })
    .returning();
  return toEntity(rows[0]!);
}

/** Why a key may not be finished right now. */
export type FinalizeRefusal = "no_grant" | "in_flight" | "already_registered";

/**
 * The answer to "may this upload finish on this key".
 *
 * A granted claim carries what the grant says the upload is, because the
 * finish that follows decides off it whether to read the media now (#299).
 */
export type FinalizeClaim =
  | ({ granted: true; assetSource: GrantAssetSource | null } & Pick<UploadGrant, "projectId" | "spaceId" | "spaceUploadId" | "spaceUploadTarget">)
  | { granted: false; reason: FinalizeRefusal };

/**
 * Claim the exclusive permission to finish one upload on a key (#186, §6.4).
 *
 * What it stops is a replay of a ticket still inside its window. Measured on
 * real workerd: completing the same multipart upload twice throws, but opening
 * a NEW upload on a key already registered and completing that one silently
 * overwrites the object — and because dedup points other members of the studio
 * at that same key, the bytes they see are the ones written over.
 *
 * The upload id is what separates the two. A replay has to open its own
 * multipart upload, so it brings an id nobody recorded; a retry of the same
 * delivery brings the id the browser already holds, which is why three
 * deliveries of one report all get through.
 *
 * Registration does not end an upload's own claim on its key. The browser may
 * not have heard the answer, and its retry brings the same uploadId — for
 * which R2 refuses a second complete rather than writing anything, and the
 * repeated report is answered out of the ledger. Letting that one through is
 * how the retry finishes with the URL that was actually registered instead of
 * one this table would have to guess; dedup means the registered URL can name
 * an object under an entirely different key.
 *
 * One atomic CAS decides it: the row is updated only while the grant is not
 * voided and the key is either unclaimed or claimed by this very upload.
 * Concurrent askers see exactly one winner, the same way {@link consumeGrant}
 * does.
 * @param params - The key and the upload asking to finish on it.
 * @param params.storageKey - The key being finished.
 * @param params.uploadId - The multipart upload the caller holds.
 * @returns Granted, or the reason it was refused.
 */
export async function claimFinalize(params: {
  storageKey: string;
  uploadId: string;
}): Promise<FinalizeClaim> {
  const won = await db
    .update(uploadGrants)
    .set({ finalizingUploadId: params.uploadId })
    .where(
      and(
        eq(uploadGrants.storageKey, params.storageKey),
        isNull(uploadGrants.voidedAt),
        or(
          isNull(uploadGrants.finalizingUploadId),
          eq(uploadGrants.finalizingUploadId, params.uploadId),
        ),
      ),
    )
    .returning({
      assetSource: uploadGrants.assetSource,
      projectId: uploadGrants.projectId,
      spaceId: uploadGrants.spaceId,
      spaceUploadId: uploadGrants.spaceUploadId,
      spaceUploadTarget: uploadGrants.spaceUploadTarget,
    });
  if (won.length === 1) {
    const row = won[0]!;
    return {
      granted: true,
      assetSource: (row.assetSource ?? null) as GrantAssetSource | null,
      projectId: row.projectId,
      spaceId: row.spaceId,
      spaceUploadId: row.spaceUploadId,
      spaceUploadTarget: row.spaceUploadTarget,
    };
  }

  // Losing the CAS says only "not you". Which of the three reasons it was
  // decides what the Worker tells the browser, so the row is read back.
  const grant = await findGrantByKey(params.storageKey);
  if (grant === null || grant.voidedAt !== null) {
    return { granted: false, reason: "no_grant" };
  }
  if (grant.consumedAt !== null) {
    return { granted: false, reason: "already_registered" };
  }
  return { granted: false, reason: "in_flight" };
}

/**
 * Single-shot consume (anti-replay) — the ingest report's registration terminal. An
 * atomic CAS marks the grant consumed only if it is issued to this user and
 * still unconsumed; concurrent callers on one key see EXACTLY ONE win (PG row
 * lock re-evaluates the `consumed_at IS NULL` predicate). A replay, a foreign
 * user, or a forged key returns false. Ownership is user-only: the studio is
 * recorded on the grant, not a query condition.
 * @param params - The ownership claim.
 * @param params.storageKey - The key being registered.
 * @param params.userId - The authenticated caller.
 * @param params.assetId - The ledger row the bytes registered as.
 * @param tx - The transaction holding this grant's terminal lock.
 * @returns True when this call consumed the grant; false otherwise.
 * @throws {Error} When the database write fails.
 */
export async function consumeGrant(params: {
  storageKey: string;
  userId: string;
  assetId: string;
}, tx?: DbTx): Promise<boolean> {
  const rows = await (tx ?? db)
    .update(uploadGrants)
    .set({ consumedAt: sql`now()`, assetId: params.assetId })
    .where(
      and(
        eq(uploadGrants.storageKey, params.storageKey),
        eq(uploadGrants.userId, params.userId),
        isNull(uploadGrants.consumedAt),
        isNull(uploadGrants.voidedAt),
      ),
    )
    .returning({ id: uploadGrants.id });
  return rows.length > 0;
}

/**
 * Mark a transfer's (inner#1006) or an intermediate's (inner#1696) grant
 * complete: its bytes are stored and may be referenced, and no asset row
 * stands behind it, so `asset_id` stays null.
 *
 * Safe to run again: a grant already complete keeps its first `consumed_at`
 * and still answers true, so a rerun of the finish job changes nothing. A
 * voided grant, or one whose upload is filed as an asset, is left alone.
 * @param storageKey - The upload's key.
 * @returns True when the grant is complete after this call; false when it is
 *   voided, filed as an asset, or not there.
 */
export async function completeUnfiledGrant(storageKey: string): Promise<boolean> {
  const rows = await db
    .update(uploadGrants)
    .set({ consumedAt: sql`coalesce(${uploadGrants.consumedAt}, now())` })
    .where(
      and(
        eq(uploadGrants.storageKey, storageKey),
        inArray(uploadGrants.assetSource, UNFILED_SOURCES),
        isNull(uploadGrants.voidedAt),
      ),
    )
    .returning({ id: uploadGrants.id });
  return rows.length > 0;
}

/**
 * Read a grant by its key alone, whatever state it is in.
 *
 * The report path needs the row in any state: a Durable Object retries until
 * we answer, so the second delivery of a report arrives against a grant this
 * server already consumed. Seeing that row is what lets the retry be answered
 * instead of refused.
 *
 * There is no user to check against here. The caller is the ingest Worker,
 * which proves nothing but that it holds the shared secret — every fact about
 * who this upload belongs to comes off the row itself.
 * @param storageKey - The key the report names.
 * @param tx - An enclosing business transaction.
 * @returns The grant, or null when no such key was ever issued.
 * @throws {Error} When the database read fails.
 */
export async function findGrantByKey(
  storageKey: string,
  tx?: DbTx,
): Promise<UploadGrant | null> {
  const rows = await (tx ?? db)
    .select()
    .from(uploadGrants)
    .where(eq(uploadGrants.storageKey, storageKey))
    .limit(1);
  return rows[0] ? toEntity(rows[0]) : null;
}

/**
 * Lock the immutable grant identity before choosing or replaying its terminal.
 * @param storageKey - The unique key issued with the grant.
 * @param tx - The transaction that will commit the terminal decision.
 * @returns The current grant after any earlier writer commits.
 * @throws {Error} When the row lock or database read fails.
 */
export async function lockGrantByKey(storageKey: string, tx: DbTx): Promise<UploadGrant | null> {
  const [row] = await tx.select().from(uploadGrants)
    .where(eq(uploadGrants.storageKey, storageKey))
    .for("update")
    .limit(1);
  return row === undefined ? null : toEntity(row);
}

/**
 * The grants among `storageKeys` that were issued to `userId`.
 *
 * Ownership is the query condition, so a key issued to someone else reads the
 * same as one never issued: absent.
 * @param userId - Who is asking.
 * @param storageKeys - The keys asked about.
 * @returns The caller's grants among them, in no particular order.
 */
export async function findOwnGrants(
  userId: string,
  storageKeys: readonly string[],
): Promise<UploadGrant[]> {
  if (storageKeys.length === 0) return [];
  const rows = await db
    .select()
    .from(uploadGrants)
    .where(
      and(eq(uploadGrants.userId, userId), inArray(uploadGrants.storageKey, [...storageKeys])),
    );
  return rows.map(toEntity);
}

/**
 * Mark a grant as died-without-an-asset: the upload was aborted, or what
 * arrived was refused. Single-shot like {@link consumeGrant} — a grant that
 * already reached either terminal state stays where it is, so a late abort
 * cannot undo a registration that succeeded.
 *
 * The object may well exist in storage at this point. Nothing here deletes it;
 * this row is what tells the operations-side cleanup that it has no owner.
 * @param storageKey - The key being written off.
 * @param reason - Why, as the upload status query will answer it.
 * @param tx - The transaction holding this grant's terminal lock.
 * @returns True when this call voided the grant; false when it was already
 *   consumed or already voided.
 * @throws {Error} When the database write fails.
 */
export async function voidGrant(storageKey: string, reason: string, tx?: DbTx): Promise<boolean> {
  const rows = await (tx ?? db)
    .update(uploadGrants)
    .set({ voidedAt: sql`now()`, failureReason: reason })
    .where(
      and(
        eq(uploadGrants.storageKey, storageKey),
        isNull(uploadGrants.consumedAt),
        isNull(uploadGrants.voidedAt),
      ),
    )
    .returning({ id: uploadGrants.id });
  return rows.length > 0;
}

/**
 * Void every grant a run issued that nothing consumed yet, as the run ends (frames-split §7.19): a write still in flight
 * then reports to a voided grant and is never registered, and its object is the offline reclaim's.
 * @param taskId - The run, the grants' `generation_task_id`.
 * @param reason - Why, as the upload status query will answer it.
 * @param tx - The run's terminal transaction.
 * @returns How many grants this call voided.
 * @throws {Error} When the database write fails.
 */
export async function voidTaskGrants(taskId: string, reason: string, tx: DbTx): Promise<number> {
  const rows = await tx
    .update(uploadGrants)
    .set({ voidedAt: sql`now()`, failureReason: reason })
    .where(and(eq(uploadGrants.generationTaskId, taskId), isNull(uploadGrants.consumedAt), isNull(uploadGrants.voidedAt)))
    .returning({ id: uploadGrants.id });
  return rows.length;
}
