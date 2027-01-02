// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A run's pictures and audio in a form its model takes (inner#2134).
 *
 * A picture over its model's limits on format, size or frame is made into a JPEG within them, and an audio over those on
 * format or size into an MP3, by the ingest Worker, beside the original, before the run is opened. Nothing of it is kept
 * here: the Worker's request record says where each one stands, so a pickup asks for those not asked for yet, sleeps
 * while any is being made, and goes on once all are there. A copy still too large a file, or one that could not be made,
 * is asked for smaller; a file no smaller one is worth making of is sent as it is, for the upstream to judge.
 */

import { env, getStorageAdapter, getWorkerConfig, logger } from "@breatic/core";
import { sourceFactsOf } from "@breatic/domain";
import {
  agentPictureKeyFor,
  audioBitrates,
  limitsOf,
  mediaReadResultOf,
  modelAudioKeyFor,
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

/** The run whose files are prepared. */
export interface FilesRun {
  taskId: string;
  /** The task's deadline, in epoch milliseconds. */
  deadlineAt: number;
  /** The task's job, which each copy's message wakes. */
  waiter: CompletionWaiter;
}

/** What a media read is asked to make of a file. */
type Asked = Pick<Parameters<typeof startMediaReadAtIngest>[2], "agentPicture" | "modelAudio">;

/** Where a copy asked for stands: being made, its size once made, or why there is none. */
type Standing = "running" | "failed" | "none" | { sizeBytes: number };

/**
 * The copies of a file its model does not take as it is that are worth making, best first: JPEGs of a picture, each
 * smaller than the one before, or MP3s of an audio, each at a lower bitrate.
 * @param storageKey - The file's key.
 * @param limits - The limits that hold for it.
 * @param facts - What is known of it.
 * @yields {{ key: string; asked: Asked }} A copy's key and what makes it.
 */
function* copiesOf(storageKey: string, limits: MediaParam, facts: MediaFacts): Generator<{ key: string; asked: Asked }> {
  for (let edge = pictureLongEdge(limits, facts); edge !== null; edge = nextLongEdge(limits, facts, edge)) {
    const agentPicture = { version: 1 as const, longEdge: edge, quality: 90 };
    yield { key: agentPictureKeyFor(storageKey, agentPicture), asked: { agentPicture } };
  }
  for (const kbps of audioBitrates(limits, facts)) {
    const modelAudio = { version: 1 as const, kbps };
    yield { key: modelAudioKeyFor(storageKey, modelAudio), asked: { modelAudio } };
  }
}

/**
 * Where one copy stands, asked for when it was not yet.
 * @param run - The run.
 * @param source - The object it is made of and its media type.
 * @param source.storageKey - Its key.
 * @param source.contentType - Its media type.
 * @param copy - The copy.
 * @param copy.key - Its key.
 * @param copy.asked - What makes it.
 * @returns Where it stands.
 * @throws {Error} When the Worker does not answer.
 */
async function standingOf(run: FilesRun, source: { storageKey: string; contentType: string }, copy: { key: string; asked: Asked }): Promise<Standing> {
  const requestId = `${run.taskId}:${copy.key}`;
  const record = await readMediaReadAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, { storageKey: source.storageKey, requestId }).catch((err: unknown) => {
    if (err instanceof UploadHttpError && err.status === 404) return null;
    throw err;
  });
  if (record === null) {
    await startMediaReadAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
      ...source,
      ...copy.asked,
      requestId,
      deadlineAt: run.deadlineAt,
      waiter: run.waiter,
      retentionMs: getWorkerConfig().request_retention_ms,
    });
    return "running";
  }
  if (record.state === "running") return "running";
  if (record.state !== "done") return "failed";
  const read = mediaReadResultOf(record);
  const made = read.agentPicture ?? read.modelAudio;
  if (made === undefined) return "failed";
  return made.outcome === "generated" || made.outcome === "existing" ? { sizeBytes: made.sizeBytes } : made.outcome;
}

/**
 * The address one file is sent by.
 * @param run - The run.
 * @param url - The file.
 * @param limits - The limits that hold for it.
 * @param facts - What is known of it.
 * @returns Its own address, its copy's, or null while that is being made.
 * @throws {Error} When the storage configuration cannot be read.
 */
async function addressFor(run: FilesRun, url: string, limits: MediaParam, facts: MediaFacts): Promise<string | null> {
  const storage = await getStorageAdapter();
  const storageKey = storage.keyFromUrl(url);
  const contentType = facts.mimeType;
  if (storageKey === null || contentType == null) return url;
  const ctx = { taskId: run.taskId, storageKey };
  let tried = false;
  try {
    for (const copy of copiesOf(storageKey, limits, facts)) {
      tried = true;
      const standing = await standingOf(run, { storageKey, contentType }, copy);
      if (standing === "running") return null;
      if (standing === "none") break;
      if (standing !== "failed" && (limits.max_bytes === undefined || standing.sizeBytes <= limits.max_bytes)) return storage.publicUrl(copy.key);
    }
    if (tried) logger.error({ ctx }, "model_file_copy_not_made");
  } catch (err) {
    logger.error({ err, ctx }, "model_file_copy_not_made");
  }
  return url;
}

/**
 * A run's params with every picture and audio its model does not take as it is replaced by a copy it takes.
 * @param params - The run's params, as they are to be sent.
 * @param declared - The model's param declarations.
 * @param run - The run.
 * @returns The params.
 * @throws {StillRunning} While a copy is being made.
 * @throws {Error} When the ledger or the storage configuration cannot be read.
 */
export async function preparedFiles(
  params: Readonly<Record<string, unknown>>,
  declared: Readonly<Record<string, MediaParam>>,
  run: FilesRun,
): Promise<Record<string, unknown>> {
  const files = Object.fromEntries(Object.entries(params).filter(([field]) => declared[field]?.accepts === "image" || declared[field]?.accepts === "audio"));
  if (Object.keys(files).length === 0) return { ...params };
  const facts = await sourceFactsOf(files);
  let waiting = false;
  /**
   * What one entry of a file param is sent as.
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
  const prepared = await Promise.all(Object.entries(files).map(async ([field, value]) => {
    const limits = limitsOf(declared[field]!, declared);
    return [field, Array.isArray(value) ? await Promise.all(value.map((entry) => sent(entry, limits))) : await sent(value, limits)];
  }));
  if (waiting) throw new StillRunning(resumeAtFor(run.deadlineAt, Date.now()));
  return { ...params, ...Object.fromEntries(prepared) };
}
