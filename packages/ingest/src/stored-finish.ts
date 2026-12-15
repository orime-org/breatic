// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Finishing stored bytes (inner#2072 design 4.6): assemble the multipart upload,
 * hash what landed, read its type off the bytes, turn a tagged picture
 * upright, and measure it. The up_ instance's `finish` step and the ft_
 * instance's `finish` step both end here, so what the ledger records is
 * computed the same way over the stored object whichever way the bytes
 * arrived.
 */

import {
  agentPictureKeyFor,
  canonicalMediaType,
  hasCoverFrame,
  isUploadableMediaType,
  peaksKeyFor,
  previewKeyFor,
  TRANSFER_MEDIA_TYPE,
  type IngestFailureCode,
  type IngestMeasurements,
  type MediaLimits,
  type AgentPictureRead,
  type AgentPictureSpec,
  type PreviewOutcome,
} from "@breatic/shared";
import type { ObjectHead, ObjectStore, PlatformEnv } from "@ingest/platform/types.js";
import { noted, noteFailure } from "@ingest/error-monitoring.js";
import { readMediaAtEdge, readMediaWith, type MediaReader } from "@ingest/media-read.js";
import { turnUprightIfTagged } from "@ingest/upright-step.js";
import {
  hasPreviewableFrame,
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
 *   empty pulled source, which stands whole and is only measured.
 * @param upload.contentType - What the ticket signed for these bytes.
 * @param upload.parts - Every part R2 accepted.
 * @param upload.coverKey - Where to write a cut frame, when the caller wants
 *   one. Derived by the caller from the object's own key; whether the medium
 *   has a frame worth showing is judged here, off the type the object was
 *   stored under, because the lane that takes an address does not know that
 *   type until the transfer has already happened.
 * @param upload.deadlineAt - When the upload's task runs out, which every
 *   container run is held to, or null when the caller named none.
 * @param upload.limits - What a picture with an EXIF orientation is turned
 *   upright under, or null when the caller named none.
 * @param upload.deferMediaRead - True when the caller reads the numbers later,
 *   so no container is started here. A picture that has to be turned upright
 *   is turned all the same.
 * @returns What was measured, or why this could not finish.
 */
export async function finishUpload(
  env: PlatformEnv,
  upload: {
    storageKey: string;
    /** Null for an empty pulled source, written whole with no upload (inner#2181 design 4.3 row 9). */
    uploadId: string | null;
    contentType: string;
    parts: RecordedPart[];
    coverKey?: string;
    deadlineAt: number | null;
    limits: MediaLimits | null;
    deferMediaRead?: boolean;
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
 * type off the bytes, turn a tagged picture upright, and measure it. An
 * upload's or a pulled link's multipart object reaches this once assembled;
 * an AIGC output once written.
 * @param env - The Worker's bindings.
 * @param stored - The object.
 * @param stored.storageKey - Its key.
 * @param stored.contentType - The type it was stored under.
 * @param stored.sizeBytes - Its size.
 * @param stored.coverKey - Where to write a cut frame, when wanted.
 * @param stored.deadlineAt - The deadline every container run is held to.
 * @param stored.limits - The upright limits.
 * @param stored.deferMediaRead - True when the numbers are read later.
 * @returns What was measured, or why this could not finish.
 */
export async function finishStored(
  env: PlatformEnv,
  stored: {
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    coverKey?: string;
    deadlineAt: number | null;
    limits: MediaLimits | null;
    deferMediaRead?: boolean;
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
  // transfer file, so bytes that are anything else never reach the upright
  // turn or a media read below.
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

  // Read after the object stands, and never allowed to unmake it. The three
  // above are what the ledger keys on, charges for and serves; what follows
  // decides whether a node shows a resolution and a poster, so a container
  // that could not answer leaves a stored, hashed object alone.
  // One guard over the whole read rather than one per call inside it: what
  // this step decides is whether a node shows a resolution and a poster, so
  // every way it can go wrong has the same answer, and a way added later is
  // covered without being found first.
  const measured = stored.deferMediaRead === true
    ? { media: NO_MEASUREMENT, cover: null, contentType: storedType }
    : (await measureMedia(env, {
      storageKey,
      contentType: storedType,
      deadlineAt,
      ...(stored.coverKey !== undefined && { coverKey: stored.coverKey }),
    }).catch(noted("ingest_media_measure_failed", { storageKey }))) ??
    { media: NO_MEASUREMENT, cover: null, contentType: storedType };

  // The caller took the permission to finish this key before it asked, and it
  // is the caller that records the outcome — this Worker reaches nothing but
  // its own container and remembers nothing.
  return { ok: true, measurements: {
    sha256,
    sizeBytes: sizeBytes,
    contentType: measured.contentType,
    ...measured.media,
    cover: measured.cover,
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
interface MediaAnswer {
  media: MediaMetadata;
  cover: StoredCover | null;
  /**
   * The type to register. It leaves here rather than being settled before the
   * run, because the one thing the bytes cannot say is whether a container
   * holding film is holding any.
   */
  contentType: string;
}

/** What a medium with no numbers to read answers with. */
export const NO_MEASUREMENT: MediaMetadata = {
  width: null,
  height: null,
  durationSeconds: null,
};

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
 * @param about.deadlineAt - When the task runs out, or null when unnamed.
 * @returns The numbers and the cover, each absent when there is none.
 */
export async function measureMedia(
  env: PlatformEnv,
  about: {
    storageKey: string;
    contentType: string;
    coverKey?: string;
    deadlineAt: number | null;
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

  // No deadline named, no run: the request that starts one carries the
  // instant it is held to, so a body without it is a caller that cannot be
  // waited on.
  if (about.deadlineAt === null) {
    noteFailure("ingest_media_deadline_missing", { storageKey: about.storageKey });
    return { media: NO_MEASUREMENT, cover: null, contentType: about.contentType };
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
  const contentType = typeCorrectedByReport(about.contentType, read.report);
  const media = mediaNumbersFor(contentType, read.report);
  const cover =
    coverKey === undefined || read.cover === null
      ? null
      : await settleCover(env, coverKey, read.cover, media, contentType);
  if (read.preview !== null) {
    // A video's preview is cut from its cover and named after it.
    await storePreview(
      env,
      read.cover !== null && coverKey !== undefined ? coverKey : about.storageKey,
      read.preview,
    );
  }
  return { media, cover, contentType };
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
 * size. Failing to store one is not the upload's failure: the video stands and
 * is shown without a poster.
 * The numbers ride along on the object. A re-delivery of this finish reads
 * them back off it, which is how it answers what this run answered without
 * running the container again.
 * @param env - The Worker's bindings.
 * @param coverKey - The key the caller derived for it.
 * @param bytes - The frame.
 * @param media - What the same container run measured.
 * @param contentType - What this upload settled as, which a re-delivery reads
 *   back off the frame.
 * @returns What was stored, or null when it could not be.
 */
async function settleCover(
  env: PlatformEnv,
  coverKey: string,
  bytes: Uint8Array,
  media: MediaMetadata,
  contentType: string,
): Promise<StoredCover | null> {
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
  ).catch(noted("ingest_cover_store_failed", { coverKey }));
  if (stored === null) return null;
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
 * Whether a read found no stream at all: what ffprobe answers when it could
 * not read the object, which says nothing about what the object holds.
 * @param report - What the container answered.
 * @returns True for an empty report.
 */
export function foundNothing(report: ProbeReport): boolean {
  return report.streams.length === 0;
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
 *   a length (no sound, a picture of its own, or no length), `failed` for audio
 *   with a length that came back without peaks and for a read that found
 *   nothing, which the pk_ instance's step tries again.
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
    return foundNothing(read.report) || peaksSampleCount({ wantPeaks: true, report: read.report }) !== null
      ? "failed"
      : "none";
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
 * @returns What became of it: `none` only for a picture read as having no
 *   frame to cut from, `failed` for one that had a frame and came back without
 *   a preview and for a read that found nothing.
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
    return foundNothing(read.report) || hasPreviewableFrame(read.report) ? "failed" : "none";
  }
  return (await storePreview(env, storageKey, read.preview)) ? "generated" : "failed";
}

/** What a deferred media read found: the numbers, and what became of the preview. */
export interface DeferredMediaRead {
  media: MediaMetadata;
  preview: PreviewOutcome | null;
}

/**
 * Read the numbers of an avatar or a cover finished without them (#299), and
 * cut a picture's display preview while the container is up.
 * @param env - The Worker's bindings.
 * @param about - The stored object.
 * @param about.storageKey - Its key.
 * @param about.contentType - The type the finish read off its bytes.
 * @param about.deadlineAt - When the upload's task runs out.
 * @returns The numbers, each one the read could not answer as null.
 */
export async function readDeferredMedia(
  env: PlatformEnv,
  about: { storageKey: string; contentType: string; deadlineAt: number },
): Promise<DeferredMediaRead> {
  const askedForPreview = about.contentType.startsWith("image/");
  const standing = askedForPreview && (await env.store.head(previewKeyFor(about.storageKey))) !== null;
  const read = await readMediaAtEdge(env, {
    storageKey: about.storageKey,
    contentType: about.contentType,
    wantCover: false,
    wantPreview: askedForPreview && !standing,
    wantPeaks: false,
    deadlineAt: about.deadlineAt,
  });
  const media = mediaNumbersFor(typeCorrectedByReport(about.contentType, read.report), read.report);
  const preview = askedForPreview ? await previewOutcome(env, about.storageKey, standing, read) : null;
  return { media, preview };
}

/**
 * Read measured facts from an existing immutable derived JPEG.
 * @param object - The stored object's head.
 * @param outcome - Whether this request created it or found it.
 * @returns Valid JPEG facts, or a failed preparation.
 * @throws {never} Never.
 */
export function pictureFacts(object: ObjectHead | null, outcome: "generated" | "existing"): AgentPictureRead {
  return object !== null && object.size > 0 && object.contentType === "image/jpeg"
    ? { outcome, sizeBytes: object.size, mediaType: "image/jpeg" }
    : { outcome: "failed" };
}

/**
 * Create a JPEG once and reread the winner's facts after concurrent creation.
 * @param store - The platform's object store.
 * @param storageKey - Registered canonical source key.
 * @param spec - Requested versioned encoding specification.
 * @param standing - Object present before the container ran.
 * @param read - Container result.
 * @returns The stored object's measured facts or failure outcome.
 * @throws {never} Storage failures are reported at this application boundary.
 */
export async function settleAgentPicture(
  store: ObjectStore,
  storageKey: string,
  spec: AgentPictureSpec,
  standing: ObjectHead | null,
  read: { agentPicture: Uint8Array | null; answered: boolean; report: ProbeReport },
): Promise<AgentPictureRead> {
  if (standing !== null) return pictureFacts(standing, "existing");
  if (read.agentPicture === null) {
    return { outcome: read.answered && !foundNothing(read.report) && !hasPreviewableFrame(read.report) ? "none" : "failed" };
  }
  const key = agentPictureKeyFor(storageKey, spec);
  try {
    const created = await store.putIf(key, read.agentPicture, { ifAbsent: true }, { contentType: "image/jpeg" });
    return pictureFacts(await store.head(key), created === null ? "existing" : "generated");
  } catch (err) {
    noteFailure("ingest_agent_picture_write_failed", { storageKey, err: err instanceof Error ? err.message : String(err) });
    return { outcome: "failed" };
  }
}

/**
 * An Agent read of one stored object (inner#2072 design 4.5): its numbers, and the
 * static JPEG a picture request asks for, created once and never overwritten.
 * It runs inside the object's MediaContainer, through the object itself.
 * @param store - The platform's object store.
 * @param reader - The media object.
 * @param about - What to read.
 * @param about.storageKey - Its key.
 * @param about.contentType - The type the ledger recorded off its bytes.
 * @param about.deadlineAt - The turn's deadline.
 * @param about.agentPicture - The JPEG wanted, when one is.
 * @returns The numbers and the JPEG's facts.
 */
export async function readForAgent(
  store: ObjectStore,
  reader: MediaReader,
  about: { storageKey: string; contentType: string; deadlineAt: number; agentPicture?: AgentPictureSpec },
): Promise<MediaMetadata & { agentPicture?: AgentPictureRead }> {
  const { storageKey, contentType, deadlineAt, agentPicture } = about;
  const standing = agentPicture === undefined ? null : await store.head(agentPictureKeyFor(storageKey, agentPicture));
  if (agentPicture !== undefined && standing !== null) {
    return { width: null, height: null, durationSeconds: null, agentPicture: pictureFacts(standing, "existing") };
  }
  const read = await readMediaWith(reader, {
    storageKey,
    contentType,
    wantCover: false,
    deadlineAt,
    ...(agentPicture !== undefined && { agentPicture }),
  });
  const numbers = mediaNumbersFor(typeCorrectedByReport(contentType, read.report), read.report);
  return {
    ...numbers,
    ...(agentPicture !== undefined && { agentPicture: await settleAgentPicture(store, storageKey, agentPicture, standing, read) }),
  };
}
