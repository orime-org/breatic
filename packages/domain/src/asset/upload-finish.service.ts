// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Finishing a browser upload (inner#1367 §4.2a).
 *
 * The route takes the permission to finish and queues this; the browser hears
 * 202 and learns the ending from the `upload:ended` message collab relays to
 * the uploader (the Studio page from its one poll). Finishing runs as a
 * job because it lasts as long as the Worker takes to assemble, hash and read
 * the object, which is bounded by the upload's two hours and nothing shorter.
 */

import { publishUploadEnded } from "@breatic/core";
import {
  INGEST_TYPE_NOT_REPORTED,
  TRANSFER_MEDIA_TYPE,
  type IngestMeasurements,
  type MediaNumbers,
  type PartReceipt,
  type StorageReport,
} from "@breatic/shared";
import * as ingestReportService from "@domain/asset/ingest-report.service.js";
import type { IngestReportOutcome } from "@domain/asset/ingest-report.service.js";
import * as mediaReadService from "@domain/asset/media-read.service.js";
import { findLiveById } from "@domain/asset/asset.repo.js";
import { applyMediaRead } from "@domain/asset/media-read-fill.service.js";
import { storedTypeOf } from "@domain/asset/user-source.js";
import { instanceRunFor, type InstanceRun } from "@domain/asset/asset.service.js";
import { settledUploadStatus } from "@domain/asset/upload-status.service.js";
import {
  completeUnfiledGrant,
  findGrantByKey,
  isUnfiled,
  type GrantAssetSource,
} from "@domain/asset/upload-grant.repo.js";

/** The queue finishing jobs run on. */
export const UPLOAD_FINISH_QUEUE = "upload-finish";

/** What the route queues for one upload, all of it read off the signed token. */
export interface UploadFinishJob {
  storageKey: string;
  uploadId: string;
  /** The session token, which the Worker checks again before it assembles. */
  token: string;
  parts: PartReceipt[];
  /** When the upload's task runs out, in epoch ms. */
  deadlineAt: number;
  /** What the up_ instance is handed besides the deadline. */
  run: UploadFinishRun;
}

/** What creating the up_ instance names besides the parts and the deadline. */
export type UploadFinishRun = InstanceRun & { deferMediaRead: boolean };

/**
 * What the up_ instance of one upload is handed (inner#2072 design 4.6): the run
 * every instance names, and whether the media read waits for a second
 * message.
 * @param storageKey - The object's key.
 * @param assetSource - What the grant says the upload is.
 * @returns The run.
 */
export function uploadFinishRun(storageKey: string, assetSource: GrantAssetSource | null): UploadFinishRun {
  // An upload filed as no asset has no media to read, so its finish reads nothing and nothing waits for a second message.
  const deferMediaRead = !isUnfiled(assetSource) && !mediaReadService.readsMediaAtFinish(assetSource);
  return { ...instanceRunFor(storageKey), deferMediaRead };
}

/** How one finish ended, for the job to log. */
export interface UploadFinishResult {
  /** What registration, or the abort that settled the grant, answered. */
  outcome: IngestReportOutcome;
  /** Set when the upload was settled as aborted, with the reason recorded. */
  refused?: {
    reason: string;
    /** The error the Worker call ended in, when it ended in one. */
    cause?: unknown;
    /** The type the bytes turned out to be, when that was the refusal. */
    contentType?: string;
  };
}

/**
 * Settle the grant and the task row as aborted.
 * @param storageKey - The upload's key.
 * @param reason - What the grant and the row record.
 * @param extra - The cause or the refused type, for the log.
 * @param extra.cause - The error the Worker call ended in.
 * @param extra.contentType - The type the bytes turned out to be.
 * @returns The committed result, naming a refusal only when it did not recover success.
 * @throws {Error} When the committed terminal cannot be recovered or published.
 */
async function refuse(
  storageKey: string,
  reason: string,
  extra: { cause?: unknown; contentType?: string } = {},
): Promise<UploadFinishResult> {
  const outcome = await ingestReportService.applyIngestReport({
    storageKey,
    outcome: "aborted",
    reason,
  });
  if (outcome.status === "registered" || outcome.status === "already_registered") return { outcome };
  return { outcome, refused: { reason, ...extra } };
}

/**
 * Settle a transfer upload (inner#1006) once the Worker has stored it: no
 * asset row, no media read, no activity. The grant is marked complete so the
 * request it carries may be referenced once, and its uploader is told how it
 * ended (#1580).
 * @param storageKey - The transfer's key.
 * @param answered - What the Worker measured over the stored object.
 * @returns How it ended.
 * @throws {Error} When the ledger cannot be read or written, or the uploader cannot be told.
 */
async function finishTransfer(
  storageKey: string,
  answered: IngestMeasurements,
): Promise<UploadFinishResult> {
  if (answered.contentType !== TRANSFER_MEDIA_TYPE) {
    return refuse(storageKey, "unsupported_type");
  }
  // The grant cannot be missing here, since finishing claimed it; read as
  // nothing declared, a missing one ends where registration's own check does.
  const declared = (await findGrantByKey(storageKey))?.declaredSize ?? 0;
  if (answered.sizeBytes > declared) return refuse(storageKey, "too_large");
  // False only for a grant voided first, whose ending stands.
  const completed = await completeUnfiledGrant(storageKey);
  const grant = await findGrantByKey(storageKey);
  if (grant !== null) await publishUploadEnded(grant.userId, settledUploadStatus(grant, null));
  return { outcome: { status: completed ? "transferred" : "stale" } };
}

/**
 * Settle a picture a generation makes only for its next call (inner#1696): no
 * asset row and nobody to tell, since the job it wakes reads the grant. That
 * call is given the turned copy, so a report naming none is a failure.
 * @param storageKey - The picture's key.
 * @param report - What the Worker measured over the stored object.
 * @returns How it ended.
 * @throws {Error} When the ledger cannot be written.
 */
async function finishIntermediate(storageKey: string, report: IngestMeasurements): Promise<UploadFinishResult> {
  if (report.upright == null) return refuse(storageKey, "upright_failed");
  // False only for a grant voided first, whose ending stands.
  return { outcome: { status: (await completeUnfiledGrant(storageKey)) ? "transferred" : "stale" } };
}

/** What one completion message says about an upload or a pulled link (inner#2072 design 4.2). */
export interface MeasuredUpload {
  storageKey: string;
  /** `done` with the Worker's report; `refused` or `failed` with the reason. */
  status: "done" | "refused" | "failed";
  report?: IngestMeasurements & Pick<StorageReport, "storageKey" | "mediaRead">;
  reason?: string;
  /** The numbers a deferred media read found (an avatar's or a cover's second message). */
  media?: MediaNumbers;
  /**
   * Whether the object was pulled from a link: its ticket carried a placeholder
   * type, so the type the Worker reports is the only one there is.
   */
  fromLink?: boolean;
}

/**
 * Register what the ingest Worker measured, or void the grant for why it did
 * not (inner#2072 design 4.2). Every completion message of an upload or a pulled
 * link ends here, from the worker service's pull loop, the upload-finish and
 * url-ingest tasks' final checks, and an Agent turn's saved link: registering
 * is idempotent by storage key, so a message delivered twice, or read again
 * from the instance's output, registers once. A media-info message registers
 * first, then fills the numbers onto the row the upload resolved to.
 * @param measured - The message's conclusion.
 * @returns How the upload ended.
 * @throws {Error} When the ledger cannot be read or written.
 */
export async function settleMeasuredUpload(measured: MeasuredUpload): Promise<UploadFinishResult> {
  const grant = await findGrantByKey(measured.storageKey);
  return registerMeasured(measured, grant?.assetSource ?? null);
}

/**
 * Register one completion message, or void the grant for why it did not.
 * @param measured - The message's conclusion.
 * @param assetSource - What the grant says the upload is.
 * @returns How the upload ended.
 * @throws {Error} When the ledger cannot be read or written.
 */
async function registerMeasured(measured: MeasuredUpload, assetSource: GrantAssetSource | null): Promise<UploadFinishResult> {
  const { storageKey } = measured;
  if (measured.status !== "done" || measured.report === undefined) {
    return refuse(storageKey, measured.reason ?? "aborted");
  }
  const report = measured.report;
  if (assetSource === "transfer") return finishTransfer(storageKey, report);
  if (assetSource === "intermediate") return finishIntermediate(storageKey, report);

  // A link's ticket names a placeholder, so only a type a node can hold is
  // registered for it: a Worker that answered with the placeholder, or with
  // any other kind, is refused here. An upload's type is the one its ticket
  // declared, which the Worker already held the stored bytes to; so is a model
  // run's pulled output, whose ticket declared its type (design 4.7).
  const storedType = measured.fromLink === true && assetSource !== "ai" ? storedTypeOf(report.contentType) : report.contentType;
  if (storedType === null) return refuse(storageKey, INGEST_TYPE_NOT_REPORTED, { contentType: report.contentType });

  // The ticket named a picture; this is what the bytes that landed are. A
  // cover or an avatar that turns out to be anything else is refused the way
  // a format we do not take is, before a row is written for it.
  if (!mediaReadService.storedTypeAccepted(assetSource, storedType)) {
    return refuse(storageKey, "unsupported_type", { contentType: storedType });
  }

  const outcome = await ingestReportService.applyIngestReport({ ...report, contentType: storedType, outcome: "completed" });
  if (measured.media !== undefined && (outcome.status === "registered" || outcome.status === "already_registered")) {
    // The row may be one the studio already held these bytes under, under its own key.
    const row = await findLiveById(outcome.assetId);
    if (row !== null) await applyMediaRead({ storageKey: row.storageKey, contentType: storedType, media: measured.media, cover: null });
  }
  return { outcome };
}
