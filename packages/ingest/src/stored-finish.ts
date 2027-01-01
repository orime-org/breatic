// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Finishing stored bytes (inner#2072 design 4.6): assemble the multipart upload,
 * hash what landed, read its type off the bytes and turn a tagged picture
 * upright; and measuring what was finished. The up_ and the ft_ instance's
 * `finish` and `measure` steps both end here, so what the ledger records is
 * computed the same way over the stored object whichever way the bytes
 * arrived.
 */

import {
  agentPictureKeyFor,
  canonicalMediaType,
  hasCoverFrame,
  isUploadableMediaType,
  modelAudioKeyFor,
  peaksKeyFor,
  previewKeyFor,
  TRANSFER_MEDIA_TYPE,
  type IngestFailureCode,
  type IngestMeasurements,
  type HalfWidthRoll,
  type MediaLimits,
  type AgentPictureRead,
  type AgentPictureSpec,
  type ModelAudioRead,
  type ModelAudioSpec,
  type PreviewOutcome,
} from "@breatic/shared";
import type { ObjectHead, ObjectStore, PlatformEnv } from "@ingest/platform/types.js";
import { noted, noteFailure } from "@ingest/error-monitoring.js";
import { readMediaAtEdge, readMediaWith, type MediaReader } from "@ingest/media-read.js";
import { turnUprightIfTagged } from "@ingest/upright-step.js";
import {
  hasPreviewableFrame,
  hasSound,
  mediaNumbersFor,
  type MediaMetadata,
  type ProbeReport,
} from "@ingest/media-metadata.js";
import { typeCorrectedByReport } from "@ingest/stored-media.js";
import { peaksSampleCount } from "@ingest/peaks-step.js";
import { pngSize } from "@ingest/png-size.js";
import { COVER_CONTENT_TYPE, PEAKS_CONTENT_TYPE, PREVIEW_CONTENT_TYPE } from "@ingest/probe-command.js";
import {
  assembleObject,
  hashStoredObject,
  sniffStoredObject,
  storeWholeObject,
  type RecordedPart,
} from "@ingest/stored-object.js";

/** How finishing ended: what was measured, or which refusal it was. */
export type FinishOutcome =
  | { ok: true; measurements: IngestMeasurements }
  | { ok: false; code: IngestFailureCode; message: string; status: number };

/**
 * A refusal, naming which failure it was and the status the old route answered.
 * @param code - Which refusal this is.
 * @param message - What a person reading it sees.
 * @param status - The HTTP status it maps to.
 * @returns The refusal.
 */
export function refusal(code: IngestFailureCode, message: string, status: number): FinishOutcome {
  return { ok: false, code, message, status };
}

/**
 * Assemble, hash and report.
 *
 * Both ways bytes reach R2 end here — the browser sending parts, and this
 * Worker fetching a URL — because everything after the last byte lands is the
 * same for either: what the ledger records is computed over the stored object,
 * so how it got there stops mattering.
 *
 * Whoever created the instance that calls this already checked that our
 * backend asked for it: the shared secret on `POST /uploads/{uploadId}/complete`
 * or `POST /workflows/ft`.
 * @param env - The Worker's bindings.
 * @param upload - What was written.
 * @param upload.storageKey - The key it was written to.
 * @param upload.uploadId - R2's id for the multipart upload, or null for an
 *   empty pulled source, which stands whole.
 * @param upload.contentType - What the ticket signed for these bytes.
 * @param upload.parts - Every part R2 accepted.
 * @param upload.deadlineAt - When the upload's task runs out, which turning a
 *   picture upright is held to, or null when the caller named none.
 * @param upload.limits - What a picture with an EXIF orientation is turned
 *   upright under, or null when the caller named none.
 * @param upload.rollHalfWidth - Store the picture rolled half its width beside
 *   the bytes as received (inner#1696), where an upright copy goes.
 * @returns The hash, size and type, with the numbers only of a picture turned
 *   upright ({@link measureMedia} reads every other's), or why this could not
 *   finish.
 */
export async function finishUpload(
  env: PlatformEnv,
  upload: {
    storageKey: string;
    /** Null for an empty pulled source, written whole with no upload (inner#2181 design 4.3 row 9). */
    uploadId: string | null;
    contentType: string;
    parts: RecordedPart[];
    deadlineAt: number | null;
    limits: MediaLimits | null;
    rollHalfWidth?: HalfWidthRoll;
  },
): Promise<FinishOutcome> {
  const { storageKey, uploadId, parts } = upload;

  const assembled = await (uploadId === null
    ? env.store.head(storageKey).then((stored) => {
      if (stored === null) throw new Error(`the empty object ${storageKey} is missing`);
      return stored.size;
    })
    : assembleObject(env.store, storageKey, uploadId, parts))
    .then((sizeBytes) => ({ sizeBytes }))
    .catch(noted("ingest_assemble_failed", {
      storageKey,
      uploadId,
      parts: parts.length,
    }));
  if (assembled === null) {
    return refusal("assemble_failed", "Could not assemble the object", 502);
  }

  return finishStored(env, { ...upload, sizeBytes: assembled.sizeBytes });
}

/**
 * Finish an object that already stands whole at its key: hash it, read its
 * type off the bytes and turn a tagged picture upright.
 * @param env - The Worker's bindings.
 * @param stored - The object.
 * @param stored.storageKey - Its key.
 * @param stored.contentType - The type it was stored under.
 * @param stored.sizeBytes - Its size.
 * @param stored.deadlineAt - The deadline the upright turn is held to.
 * @param stored.limits - The upright limits.
 * @param stored.rollHalfWidth - How the picture is to be rolled half its width, when it is.
 * @returns What the ledger files about the object, or why this could not finish.
 */
async function finishStored(
  env: PlatformEnv,
  stored: {
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    deadlineAt: number | null;
    limits: MediaLimits | null;
    rollHalfWidth?: HalfWidthRoll;
  },
): Promise<FinishOutcome> {
  const { storageKey, contentType, sizeBytes, deadlineAt } = stored;
  const sha256 = await hashStoredObject(env.store, storageKey).catch(
    noted("ingest_hash_failed", { storageKey }),
  );
  if (sha256 === null) {
    return refusal("assemble_failed", "Could not hash the object", 502);
  }

  // What the object is, read off the object. Every type that got this far is
  // a claim by whoever opened the upload, and this is the one place bytes have
  // been seen — so what the ledger records comes from here (#240).
  //
  // A read that failed says nothing about the bytes, so it leaves the signed
  // type standing rather than turning a stored, hashed upload into a failed
  // one: the object above this line is already the truth, and a moment of R2
  // being unreadable is not the caller's fault.
  // Nothing is asked of an object of no bytes: R2 answers a ranged read of one
  // with an error, which would be logged as the object being unreadable, and a
  // reader asked about zero bytes answers `application/octet-stream` — a name
  // no lane stores, which every caller downstream turns into a failure of its
  // own. What happened is that nothing arrived, and the ledger settles that off
  // the size. So an empty object keeps the type it was opened under.
  const sniffed =
    sizeBytes === 0
      ? null
      : await sniffStoredObject(env.store, storageKey).catch(
          noted("ingest_stored_type_unread", { storageKey, signed: contentType }),
        );
  // One spelling, whether it came off the bytes or off the ticket: a format
  // goes by more than one name (`audio/x-m4a` is what a reader, a browser and
  // an operating system all call an `audio/mp4`), and the ledger records the
  // listed one.
  const storedType = canonicalMediaType(sniffed ?? contentType);
  // Uploadable, or exactly what the ticket named. The second clause is what
  // lets a format nobody uploads through: our own generators sign the type
  // they wrote, so a `three_d` run naming `model/gltf-binary` and bytes that
  // read as one are the same statement twice. A browser's ticket carries a
  // guess off an extension, so the two agreeing there means the guess was
  // right.
  //
  // Refusing here is an answer, not an undoing. The object stands — nothing
  // in this Worker deletes at runtime — and what becomes of one nobody
  // registered belongs to the ledger that granted the key.
  if (
    !isUploadableMediaType(storedType) &&
    storedType !== canonicalMediaType(contentType)
  ) {
    noteFailure("ingest_stored_type_refused", { storageKey, storedType }, undefined, {
      userInput: true,
    });
    return refusal(
      "unsupported_type",
      "The stored bytes are not a kind we take",
      415,
    );
  }
  // The other direction (inner#1006): a transfer ticket takes only our own
  // transfer file, so bytes that are anything else are refused before the
  // upright turn below and before the run's media read.
  if (contentType === TRANSFER_MEDIA_TYPE && storedType !== TRANSFER_MEDIA_TYPE) {
    noteFailure("ingest_stored_type_refused", { storageKey, storedType }, undefined, {
      userInput: true,
    });
    return refusal(
      "unsupported_type",
      "The stored bytes are not a transfer file",
      415,
    );
  }

  // A picture shown at an EXIF orientation is turned upright and answered as
  // its upright copy, beside the bytes as received (inner#1367 §4.2). The hash
  // and the type stay the received bytes'. One that cannot be turned fails the
  // upload: filed as it is, it would be shown sideways.
  const turned = await turnUprightIfTagged(env, {
    storageKey,
    contentType: storedType,
    sizeBytes: sizeBytes,
    deadlineAt,
    limits: stored.limits,
    ...(stored.rollHalfWidth !== undefined && { rollHalfWidth: stored.rollHalfWidth }),
  });
  if (turned.kind === "failed") {
    return refusal("upright_failed", "Could not turn the picture upright", 502);
  }
  if (turned.kind === "upright") {
    if (turned.preview !== null) await storePreview(env, turned.copy.storageKey, turned.preview);
    return { ok: true, measurements: {
      sha256,
      sizeBytes: sizeBytes,
      contentType: storedType,
      width: turned.copy.width,
      height: turned.copy.height,
      durationSeconds: null,
      cover: null,
      upright: turned.copy,
    } };
  }

  // The caller took the permission to finish this key before it asked, and it
  // is the caller that records the outcome — this Worker reaches nothing but
  // its own container and remembers nothing.
  return { ok: true, measurements: {
    sha256,
    sizeBytes: sizeBytes,
    contentType: storedType,
    // Read by the step after this one.
    width: null,
    height: null,
    durationSeconds: null,
    cover: null,
    upright: null,
  } };
}

/**
 * The task deadline one run is held to, or null when the request carried none
 * usable.
 *
 * It travels on the request because this Worker reads no configuration of its
 * own and decides no time of its own (inner#1367). A request without one is
 * refused with 400: a run with no bound would hold a stored, hashed upload open
 * for as long as the container took.
 * @param sent - What the request carried.
 * @returns The deadline in epoch ms, or null when none usable arrived.
 */
export function deadlineOf(sent: unknown): number | null {
  return typeof sent === "number" && Number.isFinite(sent) && sent > 0 ? sent : null;
}

/**
 * What the caller named to turn a picture upright under, or null when it named
 * none usable. Read rather than trusted: only our backend sends it, and a
 * value nothing can encode with is the same as none.
 * @param sent - What the request carried.
 * @returns The limits, or null.
 */
export function limitsOf(sent: unknown): MediaLimits | null {
  if (typeof sent !== "object" || sent === null) return null;
  const { uprightJpegQuality: quality, uprightMaxBytes: maxBytes } = sent as Partial<
    Record<keyof MediaLimits, unknown>
  >;
  if (typeof quality !== "number" || !Number.isInteger(quality) || quality < 1 || quality > 100) return null;
  if (typeof maxBytes !== "number" || !Number.isInteger(maxBytes) || maxBytes < 1) return null;
  return { uprightJpegQuality: quality, uprightMaxBytes: maxBytes };
}

/**
 * Whether a stored object of this type gets a preview: a picture of its own,
 * a video of the cover cut from it.
 * @param contentType - What the stored bytes read as.
 * @param coverKey - Where a cover goes, when the caller asked for one.
 * @returns Whether to ask the container for a preview.
 */
function wantsPreview(contentType: string, coverKey: string | undefined): boolean {
  if (contentType.startsWith("image/")) return true;
  return coverKey !== undefined && hasCoverFrame(contentType);
}

/**
 * Store a preview the container cut beside what it was cut from.
 *
 * Failing to store one is not the upload's failure: the page shows the
 * original when no preview answers (inner#1320).
 * @param env - The Worker's bindings.
 * @param sourceKey - The key of the picture or cover it was cut from.
 * @param bytes - The WebP.
 * @returns Whether it was stored.
 */
export async function storePreview(
  env: PlatformEnv,
  sourceKey: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const previewKey = previewKeyFor(sourceKey);
  const stored = await env.store.put(previewKey, bytes, { contentType: PREVIEW_CONTENT_TYPE }).catch(noted("ingest_preview_store_failed", { previewKey }));
  return stored !== null;
}

/**
 * Store an audio object's peaks beside it (inner#1305 §4.4).
 * @param env - The Worker's bindings.
 * @param audioKey - The key of the audio they were read from.
 * @param bytes - The peaks file.
 * @returns Whether they landed.
 */
export async function storePeaks(env: PlatformEnv, audioKey: string, bytes: Uint8Array): Promise<boolean> {
  const peaksKey = peaksKeyFor(audioKey);
  const stored = await env.store.put(peaksKey, bytes, { contentType: PEAKS_CONTENT_TYPE }).catch(noted("ingest_peaks_store_failed", { peaksKey }));
  return stored !== null;
}

/** What one finish answers about the media it stored. */
export interface MediaAnswer {
  media: MediaMetadata;
  cover: StoredCover | null;
  /** Set when the last try missed the cover, which is then still owed. */
  coverMissed?: true;
  /**
   * The type to register. It leaves here rather than being settled before the
   * run, because the one thing the bytes cannot say is whether a container
   * holding film is holding any.
   */
  contentType: string;
}

/** A cover as the ledger files it. */
interface StoredCover {
  storageKey: string;
  sha256: string;
  sizeBytes: number;
  contentType: string;
  /**
   * The frame's own pixel size. The cut is capped on both edges, so a 4K
   * video's cover is smaller than the video — and the row that states these is
   * about the frame, not about what it was cut from.
   */
  width: number | null;
  height: number | null;
}

/**
 * Measure the stored object, cutting a cover when one was asked for.
 *
 * A finish is replay-safe and does get re-delivered. Every delivery of one
 * names the same cover key, so a frame standing there was cut by an earlier
 * delivery of this very request — and answering out of it is what keeps the
 * container from running a second time over bytes it has already read.
 * @param env - The Worker's bindings.
 * @param about - The stored object and where its cover goes.
 * @param about.storageKey - The object to read.
 * @param about.contentType - What the stored bytes read as.
 * @param about.coverKey - Where a cut frame goes, when one was asked for.
 * @param about.deadlineAt - When the task runs out.
 * @param about.lastTry - Whether nobody tries again after this one: a missed
 *   cover then leaves the numbers to be filed without it.
 * @returns The numbers and the cover, each absent when the file holds none.
 * @throws {Error} When the container did not answer, or, before the last try,
 *   when the system ended the cover cut or the cover could not be stored. None
 *   says anything about the file, so the step that measures tries again
 *   (inner#2379).
 */
export async function measureMedia(
  env: PlatformEnv,
  about: {
    storageKey: string;
    contentType: string;
    coverKey?: string;
    deadlineAt: number;
    lastTry?: boolean;
  },
): Promise<MediaAnswer> {
  // Asked unconditionally, and judged by what comes back. A delivery that
  // could not read the bytes falls back to the signed type, so deciding from
  // the type whether to even look is what makes a re-delivery's account differ
  // from the first one's. What stands there carries its own account of what
  // this upload is, and that is what says whether it is a frame at all.
  const { coverKey } = about;
  if (coverKey !== undefined) {
    const standing = await readStandingCover(env, coverKey);
    if (standing !== null && hasCoverFrame(standing.contentType)) return standing;
  }

  const read = await readMediaAtEdge(env, {
    storageKey: about.storageKey,
    contentType: about.contentType,
    // What the bytes read as decides whether to ask for a frame at all: a
    // still picture has none, and running the container for one costs a run.
    wantCover: coverKey !== undefined && hasCoverFrame(about.contentType),
    wantPreview: wantsPreview(about.contentType, coverKey),
    deadlineAt: about.deadlineAt,
  });
  if (!read.answered) throw new Error(`media_read_missed: ${read.missed ?? "unread"}`);
  const contentType = typeCorrectedByReport(about.contentType, read.report);
  const media = mediaNumbersFor(contentType, read.report);
  let cover: StoredCover | null = null;
  let coverMissed = read.coverMissed;
  try {
    if (coverMissed) throw new Error("media_read_missed: cover");
    if (coverKey !== undefined && read.cover !== null) {
      cover = await settleCover(env, coverKey, read.cover, media, contentType);
    }
  } catch (err) {
    if (about.lastTry !== true) throw err;
    noteFailure("ingest_cover_missed", { storageKey: about.storageKey, coverKey }, err);
    coverMissed = true;
  }
  if (read.preview !== null) {
    // A video's preview is cut from its cover and named after it.
    await storePreview(
      env,
      read.cover !== null && coverKey !== undefined ? coverKey : about.storageKey,
      read.preview,
    );
  }
  return { media, cover, contentType, ...(coverMissed && { coverMissed }) };
}

/**
 * What an earlier delivery of this finish left at the cover's key.
 *
 * Everything the first delivery settled rides on the object, because nothing
 * else here remembers it: the Worker keeps no state between requests, and a
 * re-delivery has to give the same account — the caller may never have
 * recorded the first one. The type rides along with the numbers so that one
 * read answers the whole of what was settled, rather than half of it here and
 * half derived again below.
 * @param env - The Worker's bindings.
 * @param coverKey - Where a frame for this upload goes.
 * @returns The earlier answer, or null when no frame stands there.
 */
async function readStandingCover(
  env: PlatformEnv,
  coverKey: string,
): Promise<MediaAnswer | null> {
  const head = await env.store.head(coverKey).catch(
    noted("ingest_cover_head_failed", { coverKey }),
  );
  if (head === null) return null;
  const sha256 = await hashStoredObject(env.store, coverKey).catch(
    noted("ingest_cover_rehash_failed", { coverKey }),
  );
  if (sha256 === null) return null;
  const stored = head.customMetadata ?? {};
  // Written lowercase since some stores read keys back lowercased (inner#2181 design
  // 4.3 row 4); a cover written before then carries the old spelling.
  /**
   * One value off the cover, under its lowercase key or else the old spelling.
   * @param name - The key as first spelled.
   * @returns The value, or undefined.
   */
  const written = (name: string): string | undefined => stored[name.toLowerCase()] ?? stored[name];
  return {
    media: {
      width: numberOrNull(written("width")),
      height: numberOrNull(written("height")),
      durationSeconds: numberOrNull(written("durationSeconds")),
    },
    cover: {
      storageKey: coverKey,
      sha256,
      sizeBytes: head.size,
      contentType: COVER_CONTENT_TYPE,
      width: numberOrNull(written("coverWidth")),
      height: numberOrNull(written("coverHeight")),
    },
    contentType: written("sourceType") ?? "application/octet-stream",
  };
}

/**
 * Read one number back off a stored object.
 * @param written - What was put there, when anything was.
 * @returns The number, or null when there is none to read.
 */
function numberOrNull(written: string | undefined): number | null {
  if (written === undefined) return null;
  const value = Number(written);
  return Number.isFinite(value) ? value : null;
}

/**
 * Store the frame the container cut, and measure it.
 *
 * A cover is its own asset with its own row, so it carries its own hash and
 * size.
 * The numbers ride along on the object. A re-delivery of this finish reads
 * them back off it, which is how it answers what this run answered without
 * running the container again.
 * @param env - The Worker's bindings.
 * @param coverKey - The key the caller derived for it.
 * @param bytes - The frame.
 * @param media - What the same container run measured.
 * @param contentType - What this upload settled as, which a re-delivery reads
 *   back off the frame.
 * @returns What was stored.
 * @throws {Error} When it could not be stored.
 */
async function settleCover(
  env: PlatformEnv,
  coverKey: string,
  bytes: Uint8Array,
  media: MediaMetadata,
  contentType: string,
): Promise<StoredCover> {
  const frame = pngSize(bytes);
  const stored = await storeWholeObject(
    env.store,
    coverKey,
    bytes,
    COVER_CONTENT_TYPE,
    {
      ...numbersToWrite({
        ...media,
        coverWidth: frame?.width ?? null,
        coverHeight: frame?.height ?? null,
      }),
      // What this upload was settled as, so the standing answer a re-delivery
      // reads is the whole of it rather than numbers with a type derived
      // alongside them.
      sourcetype: contentType,
    },
  );
  return {
    storageKey: coverKey,
    contentType: COVER_CONTENT_TYPE,
    ...stored,
    width: frame?.width ?? null,
    height: frame?.height ?? null,
  };
}

/**
 * The measured numbers as an object's metadata holds them.
 *
 * Only what was measured is written: a key absent reads back as no such
 * number, which is what it is. The frame's own size rides here with the
 * video's, because a re-delivery answers out of this object and has to give
 * the same account of both. Keys are lowercase, the one spelling every store keeps
 * (inner#2181 design 4.3 row 4).
 * @param numbers - What the container measured, and the frame it cut.
 * @returns The pairs to store.
 */
function numbersToWrite(numbers: Record<string, number | null>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(numbers)
      .filter(([, value]) => value !== null)
      .map(([name, value]) => [name.toLowerCase(), String(value)]),
  );
}

/**
 * Settle the peaks a read was asked for (inner#1305 §4.4).
 * @param env - The Worker's bindings.
 * @param storageKey - The audio object they were read from.
 * @param standing - Whether they already stood.
 * @param read - What the container answered.
 * @param read.answered - Whether a container answered at all.
 * @param read.report - What ffprobe found.
 * @param read.peaks - The peaks it read, when it read them.
 * @returns What became of them: `none` for an object read as not audio with
 *   a length (no sound, a picture of its own, no length, or nothing to read at
 *   all), `failed` for audio with a length that came back without peaks, which
 *   the pk_ instance's step tries again.
 */
export async function peaksOutcome(
  env: PlatformEnv,
  storageKey: string,
  standing: boolean,
  read: { answered: boolean; report: ProbeReport; peaks: Uint8Array | null },
): Promise<PreviewOutcome> {
  if (standing) return "existing";
  if (!read.answered) return "failed";
  if (read.peaks === null) {
    return peaksSampleCount({ wantPeaks: true, report: read.report }) !== null ? "failed" : "none";
  }
  return (await storePeaks(env, storageKey, read.peaks)) ? "generated" : "failed";
}

/**
 * Settle a preview a read was asked for.
 * @param env - The Worker's bindings.
 * @param storageKey - The object it was cut from.
 * @param standing - Whether one already stood.
 * @param read - What the container answered.
 * @param read.answered - Whether a container answered at all.
 * @param read.report - What ffprobe found.
 * @param read.preview - The preview it cut, when it cut one.
 * @returns What became of it: `none` for a picture read as having no frame to
 *   cut from, a damaged one included, `failed` for one that had a frame and
 *   came back without a preview.
 */
export async function previewOutcome(
  env: PlatformEnv,
  storageKey: string,
  standing: boolean,
  read: { answered: boolean; report: ProbeReport; preview: Uint8Array | null },
): Promise<PreviewOutcome> {
  if (standing) return "existing";
  if (!read.answered) return "failed";
  if (read.preview === null) {
    return hasPreviewableFrame(read.report) ? "failed" : "none";
  }
  return (await storePreview(env, storageKey, read.preview)) ? "generated" : "failed";
}

/** What became of a copy of a stored object made for a model. */
type CopyRead<T extends string> = { outcome: "generated" | "existing"; sizeBytes: number; mediaType: T } | { outcome: "none" | "failed" };

/**
 * Read measured facts from an existing immutable derived copy.
 * @param object - The stored object's head.
 * @param outcome - Whether this request created it or found it.
 * @param mediaType - What the copy is stored as.
 * @returns Valid facts, or a failed preparation.
 * @throws {never} Never.
 */
function copyFacts<T extends string>(object: ObjectHead | null, outcome: "generated" | "existing", mediaType: T): CopyRead<T> {
  return object !== null && object.size > 0 && object.contentType === mediaType
    ? { outcome, sizeBytes: object.size, mediaType }
    : { outcome: "failed" };
}

/**
 * Create a copy once and reread the winner's facts after concurrent creation.
 * @param store - The platform's object store.
 * @param copy - The copy.
 * @param copy.key - Where it is stored.
 * @param copy.bytes - Its bytes.
 * @param copy.mediaType - What it is stored as.
 * @returns The stored object's measured facts or failure outcome.
 * @throws {never} Storage failures are reported at this application boundary.
 */
async function storeCopy<T extends string>(store: ObjectStore, copy: { key: string; bytes: Uint8Array; mediaType: T }): Promise<CopyRead<T>> {
  try {
    const created = await store.putIf(copy.key, copy.bytes, { ifAbsent: true }, { contentType: copy.mediaType });
    return copyFacts(await store.head(copy.key), created === null ? "existing" : "generated", copy.mediaType);
  } catch (err) {
    noteFailure("ingest_model_copy_write_failed", { key: copy.key, err: err instanceof Error ? err.message : String(err) });
    return { outcome: "failed" };
  }
}

/**
 * Read measured facts from an existing Agent JPEG.
 * @param object - The stored object's head.
 * @returns Valid JPEG facts, or a failed preparation.
 * @throws {never} Never.
 */
export function pictureFacts(object: ObjectHead | null): AgentPictureRead {
  return copyFacts(object, "existing", "image/jpeg");
}

/**
 * Settle an Agent JPEG a read was asked for.
 * @param store - The platform's object store.
 * @param storageKey - Registered canonical source key.
 * @param spec - Requested versioned encoding specification.
 * @param standing - Object present before the container ran.
 * @param read - Container result.
 * @returns The stored object's measured facts or failure outcome.
 * @throws {never} Never.
 */
export async function settleAgentPicture(
  store: ObjectStore,
  storageKey: string,
  spec: AgentPictureSpec,
  standing: ObjectHead | null,
  read: { agentPicture: Uint8Array | null; answered: boolean; report: ProbeReport },
): Promise<AgentPictureRead> {
  if (standing !== null) return pictureFacts(standing);
  if (read.agentPicture === null) return { outcome: read.answered && !hasPreviewableFrame(read.report) ? "none" : "failed" };
  return storeCopy(store, { key: agentPictureKeyFor(storageKey, spec), bytes: read.agentPicture, mediaType: "image/jpeg" });
}

/**
 * A read request of one stored object (inner#2072 design 4.5): its numbers, and the static JPEG of a picture or the
 * MP3 of an audio (inner#2134) the request asks for, created once and never overwritten.
 * It runs inside the object's MediaContainer, through the object itself.
 * @param store - The platform's object store.
 * @param reader - The media object.
 * @param about - What to read.
 * @param about.storageKey - Its key.
 * @param about.contentType - The type the ledger recorded off its bytes.
 * @param about.deadlineAt - The deadline of the turn or the task.
 * @param about.agentPicture - The JPEG wanted, when one is.
 * @param about.modelAudio - The MP3 wanted, when one is.
 * @returns The numbers and the copy's facts.
 */
export async function readForAgent(
  store: ObjectStore,
  reader: MediaReader,
  about: { storageKey: string; contentType: string; deadlineAt: number; agentPicture?: AgentPictureSpec; modelAudio?: ModelAudioSpec },
): Promise<MediaMetadata & { agentPicture?: AgentPictureRead; modelAudio?: ModelAudioRead }> {
  const { storageKey, contentType, deadlineAt, agentPicture, modelAudio } = about;
  const nothing = { width: null, height: null, durationSeconds: null };
  const standing = agentPicture === undefined ? null : await store.head(agentPictureKeyFor(storageKey, agentPicture));
  if (standing !== null) return { ...nothing, agentPicture: pictureFacts(standing) };
  const audioKey = modelAudio === undefined ? undefined : modelAudioKeyFor(storageKey, modelAudio);
  const audioStanding = audioKey === undefined ? null : await store.head(audioKey);
  if (audioStanding !== null) return { ...nothing, modelAudio: copyFacts(audioStanding, "existing", "audio/mpeg") };
  const read = await readMediaWith(reader, {
    storageKey,
    contentType,
    wantCover: false,
    deadlineAt,
    ...(agentPicture !== undefined && { agentPicture }),
    ...(modelAudio !== undefined && { modelAudio }),
  });
  const numbers = mediaNumbersFor(typeCorrectedByReport(contentType, read.report), read.report);
  return {
    ...numbers,
    ...(agentPicture !== undefined && { agentPicture: await settleAgentPicture(store, storageKey, agentPicture, null, read) }),
    ...(audioKey !== undefined && {
      modelAudio: read.modelAudio === null
        ? { outcome: read.answered && !hasSound(read.report) ? "none" as const : "failed" as const }
        : await storeCopy(store, { key: audioKey, bytes: read.modelAudio, mediaType: "audio/mpeg" }),
    }),
  };
}
