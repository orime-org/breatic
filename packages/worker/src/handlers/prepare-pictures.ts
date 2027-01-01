// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A run's pictures in a form its model takes (inner#2134).
 *
 * A picture over its model's limits on format, size or frame is made into a JPEG within them by the ingest Worker,
 * beside the original, before the run is opened. Nothing of it is kept here: the Worker's request record says where
 * each one stands, so a pickup asks for those not asked for yet, sleeps while any is being made, and goes on once all
 * are there. A JPEG still too large a file, or one that could not be made, is asked for smaller; a picture no smaller
 * one is worth making of is sent as it is, for the upstream to judge.
 */

import { env, getStorageAdapter, getWorkerConfig, logger } from "@breatic/core";
import { sourceFactsOf } from "@breatic/domain";
import {
  agentPictureKeyFor,
  limitsOf,
  mediaReadResultOf,
  nextLongEdge,
  pictureLongEdge,
  readMediaReadAtIngest,
  startMediaReadAtIngest,
  UploadHttpError,
  type CompletionWaiter,
  type MediaFacts,
  type MediaParam,
} from "@breatic/shared";

import { resumeAtFor } from "@worker/handlers/final-check.js";
import { StillRunning } from "@worker/handlers/still-running.js";

/** The run whose pictures are prepared. */
export interface PicturesRun {
  taskId: string;
  /** The task's deadline, in epoch milliseconds. */
  deadlineAt: number;
  /** The task's job, which each picture's message wakes. */
  waiter: CompletionWaiter;
}

/** Where a JPEG asked for stands: being made, its size once made, or why there is none. */
type Standing = "running" | "failed" | "none" | { sizeBytes: number };

/**
 * Where the JPEG of a picture at one size stands, asked for when it was not yet.
 * @param run - The run.
 * @param source - The picture's object and media type.
 * @param source.storageKey - Its key.
 * @param source.contentType - Its media type.
 * @param longEdge - The longest side to make it at.
 * @returns Where it stands, and its key.
 * @throws {Error} When the Worker does not answer.
 */
async function jpegAt(run: PicturesRun, source: { storageKey: string; contentType: string }, longEdge: number): Promise<{ key: string; standing: Standing }> {
  const agentPicture = { version: 1 as const, longEdge, quality: 90 };
  const key = agentPictureKeyFor(source.storageKey, agentPicture);
  const requestId = `${run.taskId}:${key}`;
  const record = await readMediaReadAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { storageKey: source.storageKey, requestId }).catch((err: unknown) => {
    if (err instanceof UploadHttpError && err.status === 404) return null;
    throw err;
  });
  if (record === null) {
    await startMediaReadAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
      ...source,
      agentPicture,
      requestId,
      deadlineAt: run.deadlineAt,
      waiter: run.waiter,
      retentionMs: getWorkerConfig().request_retention_ms,
    });
    return { key, standing: "running" };
  }
  if (record.state === "running") return { key, standing: "running" };
  const made = record.state === "done" ? mediaReadResultOf(record).agentPicture : undefined;
  if (made === undefined) return { key, standing: "failed" };
  return { key, standing: made.outcome === "generated" || made.outcome === "existing" ? { sizeBytes: made.sizeBytes } : made.outcome };
}

/**
 * The address one picture is sent by.
 * @param run - The run.
 * @param url - The picture.
 * @param limits - The limits that hold for it.
 * @param facts - What is known of it.
 * @returns Its own address, its JPEG's, or null while that is being made.
 * @throws {Error} When the storage configuration cannot be read.
 */
async function addressFor(run: PicturesRun, url: string, limits: MediaParam, facts: MediaFacts): Promise<string | null> {
  const storage = await getStorageAdapter();
  const storageKey = storage.keyFromUrl(url);
  const contentType = facts.mimeType;
  if (storageKey === null || contentType == null) return url;
  let edge = pictureLongEdge(limits, facts);
  if (edge === null) return url;
  const ctx = { taskId: run.taskId, storageKey };
  try {
    while (edge !== null) {
      const { key, standing } = await jpegAt(run, { storageKey, contentType }, edge);
      if (standing === "running") return null;
      if (standing === "none") break;
      if (standing !== "failed" && (limits.max_bytes === undefined || standing.sizeBytes <= limits.max_bytes)) return storage.publicUrl(key);
      edge = nextLongEdge(limits, facts, edge);
    }
    logger.error({ ctx }, "model_picture_not_made");
  } catch (err) {
    logger.error({ err, ctx }, "model_picture_not_made");
  }
  return url;
}

/**
 * A run's params with every picture its model does not take as it is replaced by a JPEG it takes.
 * @param params - The run's params, as they are to be sent.
 * @param declared - The model's param declarations.
 * @param run - The run.
 * @returns The params.
 * @throws {StillRunning} While a picture is being made.
 * @throws {Error} When the ledger or the storage configuration cannot be read.
 */
export async function preparedPictures(
  params: Readonly<Record<string, unknown>>,
  declared: Readonly<Record<string, MediaParam>>,
  run: PicturesRun,
): Promise<Record<string, unknown>> {
  const pictures = Object.fromEntries(Object.entries(params).filter(([field]) => declared[field]?.accepts === "image"));
  if (Object.keys(pictures).length === 0) return { ...params };
  const facts = await sourceFactsOf(pictures);
  let waiting = false;
  /**
   * What one entry of a picture param is sent as.
   * @param entry - The entry.
   * @param limits - The limits that hold for it.
   * @returns The address to send, or the entry as it is.
   */
  const sent = async (entry: unknown, limits: MediaParam): Promise<unknown> => {
    const known = typeof entry === "string" ? facts[entry] : undefined;
    if (known === undefined) return entry;
    const address = await addressFor(run, entry as string, limits, known);
    waiting ||= address === null;
    return address;
  };
  const prepared = await Promise.all(Object.entries(pictures).map(async ([field, value]) => {
    const limits = limitsOf(declared[field]!, declared);
    return [field, Array.isArray(value) ? await Promise.all(value.map((entry) => sent(entry, limits))) : await sent(value, limits)];
  }));
  if (waiting) throw new StillRunning(resumeAtFor(run.deadlineAt, Date.now()));
  return { ...params, ...Object.fromEntries(prepared) };
}
