// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The ingest Worker: where the browser's bytes go (#173, design §4).
 *
 * It sits between the browser and R2 because someone has to hash what
 * actually landed. The browser's own claim about the content decides only
 * whether to move bytes at all; what gets written into the ledger has to be
 * computed over the stored object, and computing it here means reading the
 * object back inside Cloudflare's network, where egress is free.
 *
 * It is authorised entirely by what our server signed. The Worker holds no
 * database and asks us nothing: a ticket carries the key, the studio, the part
 * layout and the deadlines, all under one HMAC, so every check it performs is
 * against values the browser cannot alter.
 */

import {
  verifyUploadTicket,
  signSessionToken,
  verifySessionToken,
  reduceMediaType,
  canonicalMediaType,
  isUploadableMediaType,
  hasCoverFrame,
  peaksKeyFor,
  previewKeyFor,
  agentPictureKeyFor,
  agentPictureSpecSchema,
  type AgentPictureSpec,
  type AgentPictureRead,
  INGEST_FAILURE_HEADER,
  type IngestFailureCode,
  type MediaLimits,
  type SessionTokenPayload,
  type PreviewOutcome,
  type UploadTicketPayload,
  TRANSFER_MEDIA_TYPE,
} from "@breatic/shared";
import * as Sentry from "@sentry/cloudflare";
import { fromOurBackend } from "@ingest/backend-secret.js";
import { ackCompletions, pullCompletions, type CompletionsEnv } from "@ingest/completions/routes.js";
import { readPages, type WebReaderEnv } from "@ingest/web-reader-route.js";
import {
  JOB_PATH,
  WEB_ANIMATION_CANCEL_PATH,
  cancelWebAnimationJob,
  readJob,
  submitJob,
  type JobsEnv,
} from "@ingest/jobs/routes.js";
import { WEB_ANIMATION_PREVIEW_PATH, serveWebAnimationPreview } from "@ingest/web-animation-preview.js";
import {
  LONG_MEDIA_JOB_PATH,
  LONG_MEDIA_CANCEL_PATH,
  LONG_MEDIA_PLAN_PATH,
  LONG_MEDIA_PROBE_REPORT_PATH,
  LONG_MEDIA_RUN_PATH,
  LONG_MEDIA_SEGMENT_REGISTERED_PATH,
  LONG_MEDIA_SEGMENTS_PATH,
  applyLongMediaPlan,
  acknowledgeLongMediaSegmentRegistration,
  cancelLongMediaJob,
  readLongMediaJob,
  readLongMediaProbeReport,
  readLongMediaSegments,
  runLongMediaSegments,
  submitLongMediaJob,
  type LongMediaRoutesEnv,
} from "@ingest/jobs/long-media-routes.js";
import {
  monitoringOptions,
  noted,
  noteFailure,
  type MonitoringEnv,
} from "@ingest/error-monitoring.js";
import { readMediaAtEdge, type MediaEnv } from "@ingest/media-read.js";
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
import {
  COVER_CONTENT_TYPE,
  PEAKS_CONTENT_TYPE,
  PREVIEW_CONTENT_TYPE,
} from "@ingest/probe-command.js";
import { partLayoutRefusal, partListRefusal } from "@ingest/part-layout.js";
import { SOURCE_USER_AGENT } from "@ingest/source-request.js";
import {
  assembleObject,
  hashStoredObject,
  sniffStoredObject,
  SourceReadError,
  storeWholeObject,
  writeStreamAsParts,
  type RecordedPart,
} from "@ingest/stored-object.js";

export { ContainerProxy } from "@cloudflare/containers";
export { MediaContainer } from "@ingest/media-container.js";
export { MiniToolContainerStd1, MiniToolContainerStd4 } from "@ingest/jobs/mini-tool-container.js";
export { LongMediaContainer } from "@ingest/jobs/long-media-container.js";
export { LongMediaJobTestObject } from "@ingest/jobs/long-media-container.js";
export { WebReaderContainer } from "@ingest/web-reader-container.js";
export { WebAnimationContainer } from "@ingest/jobs/web-animation-container.js";
export { CompletionOutbox } from "@ingest/completions/completion-outbox.js";

/**
 * `/uploads/{uploadId}/parts/{n}`. The part number is captured as digits so
 * a path that is not a number never reaches the layout check as NaN.
 */
const PART_PATH = /^\/uploads\/([^/]+)\/parts\/(\d+)$/;

/**
 * What a part sends beyond a simple request. The browser preflights on account
 * of these, and will not send the bytes if the answer does not list them.
 */
const ALLOWED_HEADERS = "content-type, x-upload-token";

/**
 * The methods a page uses: it only sends parts. Opening and finishing an
 * upload are called by our services, which no preflight governs (inner#1595).
 */
const ALLOWED_METHODS = "PUT, OPTIONS";

/** `/uploads/{uploadId}/complete`. */
const COMPLETE_PATH = /^\/uploads\/([^/]+)\/complete$/;

/** What wrangler binds into the Worker. */
export interface Env extends MediaEnv, MonitoringEnv, JobsEnv, LongMediaRoutesEnv, WebReaderEnv, CompletionsEnv {
  BUCKET: R2Bucket;
  /** Signs the ticket we verify, and authenticates what we send back. */
  INGEST_SHARED_SECRET: string;
  /** Comma-separated origins the browser may send parts from. */
  ALLOWED_ORIGINS: string;
  /** Opens the provider keys our worker service seals for each task (#1532). */
  PROVIDER_KEY_SEAL_SECRET: string;
}

/**
 * The settings this Worker cannot run without, each filled in by hand: the
 * vars and the bucket binding from `wrangler.toml` (copied from its template),
 * the secret from `.dev.vars` locally and `wrangler secret put` on a
 * deployment.
 *
 * The binding is in here for the same reason the vars are: a binding whose
 * name was typed differently in `wrangler.toml` than the code expects arrives
 * as nothing at all, and reading it throws somewhere far from the file that
 * has the typo.
 */
const REQUIRED_SETTINGS = [
  "INGEST_SHARED_SECRET",
  "ALLOWED_ORIGINS",
  "BUCKET",
  "MEDIA",
  "MINI_TOOL_STD1",
  "MINI_TOOL_STD4",
  "LONG_MEDIA",
  "WEB_READER",
  "COMPLETIONS",
  "PROVIDER_KEY_SEAL_SECRET",
] as const;

/**
 * Which required settings this deployment is missing.
 *
 * An empty string counts as missing: a name present with nothing after the
 * equals sign is the same mistake as a name that was never added, and reading
 * it as configured turns it into a puzzle further down.
 * @param env - The bound resources and configuration.
 * @returns The names of the settings that have no value.
 */
function missingSettings(env: Env): string[] {
  return REQUIRED_SETTINGS.filter((name) => !env[name]);
}

/**
 * Issue the token the next request carries.
 *
 * It expires at the upload's deadline, carried forward from whatever was
 * presented — the ticket's on the first one, the previous token's expiry on
 * every re-issue (inner#1367): the upload is bounded by its task's deadline,
 * which our server decided, and by nothing held here.
 * @param grant - What the ticket or the presented token signed.
 * @param expiresAt - The upload's deadline, in epoch ms.
 * @param uploadId - R2's id for the multipart upload.
 * @param secret - The shared secret.
 * @returns The signed token.
 */
async function issueToken(
  grant: {
    storageKey: string;
    contentType: string;
    partSize: number;
    totalParts: number;
  },
  expiresAt: number,
  uploadId: string,
  secret: string,
): Promise<string> {
  return signSessionToken(
    {
      storageKey: grant.storageKey,
      uploadId,
      contentType: grant.contentType,
      expiresAt,
      partSize: grant.partSize,
      totalParts: grant.totalParts,
    },
    secret,
  );
}

/** The label a valid ticket arriving without our secret is reported under. */
const OPEN_WITHOUT_SECRET = "ingest_open_without_secret";

/**
 * Open an upload: verify the ticket, ask R2 for a multipart upload, and hand
 * back what the uploader has to hold on to.
 *
 * Only our services call this, and the shared secret is the permission to
 * open: our server opens each ticket's upload once and hands the browser the
 * upload id and first token, never the ticket (inner#1595). A ticket that
 * verifies but arrives without the secret can only have leaked from our side,
 * so it is reported with the key, user and studio it names.
 *
 * Nothing is recorded on this side. What one upload needs remembered is its
 * upload id and the parts that landed, and the browser carries both back with
 * every request — which is how Cloudflare's own multipart example works:
 * "the state of the multipart upload is tracked in the client application
 * which sends requests to the Worker".
 * @param request - Our service's request, carrying the ticket and the secret
 *   in headers.
 * @param env - The Worker's bindings.
 * @returns The upload id and the first token, or 401 without the secret or
 *   when the ticket does not verify.
 */
async function startUpload(request: Request, env: Env): Promise<Response> {
  const ticket = request.headers.get("x-upload-ticket");
  const verified =
    ticket === null
      ? null
      : await verifyUploadTicket(ticket, env.INGEST_SHARED_SECRET, Date.now());

  if (!fromOurBackend(request, env)) {
    if (verified?.ok === true) {
      const { storageKey, userId, studioId } = verified.payload;
      // Each refusal is its own record, one request apart: Cloudflare's ray id
      // ties it to the request log, and local workerd sends none.
      const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
      noteFailure(
        OPEN_WITHOUT_SECRET,
        { storageKey, userId, studioId, requestId },
        undefined,
        {
          perOccurrence: {
            message: `${OPEN_WITHOUT_SECRET} ${storageKey} ${requestId}`,
            fingerprint: [OPEN_WITHOUT_SECRET],
          },
        },
      );
    }
    return new Response("Unauthorized", { status: 401 });
  }
  if (verified === null || !verified.ok) {
    return new Response("Unauthorized", { status: 401 });
  }

  const created = await env.BUCKET.createMultipartUpload(
    verified.payload.storageKey,
    // Set now rather than at completion: R2 takes the object's metadata from
    // the upload it was created under, and without it a public read answers
    // application/octet-stream whatever the file actually is.
    { httpMetadata: { contentType: verified.payload.contentType } },
  );

  return Response.json({
    uploadId: created.uploadId,
    token: await issueToken(
      verified.payload,
      verified.payload.deadlineAt,
      created.uploadId,
      env.INGEST_SHARED_SECRET,
    ),
  });
}

/**
 * The session this request may write into, or null when it may write into none.
 *
 * One place decides it for both endpoints that take bytes. The upload id is
 * inside the signature as well as in the path, so a token names the one upload
 * it opened rather than any upload at all.
 * @param request - The incoming request.
 * @param env - The bound resources and configuration.
 * @param uploadId - The upload named in the path.
 * @returns The verified session, or null when this caller may not write here.
 */
async function authorizedSession(
  request: Request,
  env: Env,
  uploadId: string,
): Promise<SessionTokenPayload | null> {
  const token = request.headers.get("x-upload-token");
  if (token === null) return null;
  const session = await verifySessionToken(
    token,
    env.INGEST_SHARED_SECRET,
    Date.now(),
  );
  return session !== null && session.uploadId === uploadId ? session : null;
}

/**
 * Write one part to R2 and hand its receipt back.
 *
 * The layout is judged here, before the write: this is the last point at which
 * a part outside what the ticket signed can still be stopped from costing
 * anything. What comes back is the line the browser has to keep — the part
 * number and R2's etag for it — because finishing needs the whole list and
 * nothing here is holding one.
 * @param request - The browser's request, carrying the token and the bytes.
 * @param env - The Worker's bindings.
 * @param uploadId - The upload from the path.
 * @returns The part's receipt and a fresh token, or why the part was refused.
 */
async function uploadPart(
  request: Request,
  env: Env,
  uploadId: string,
  partNumber: number,
): Promise<Response> {
  const session = await authorizedSession(request, env, uploadId);
  if (session === null) return new Response("Unauthorized", { status: 401 });

  // The sender is where these bytes come from (a browser, or our own backend
  // through sendBytesToIngest), so a body that fails to arrive is the sender's
  // connection dropping, and the sender sees that failure itself.
  const body = await request
    .arrayBuffer()
    .catch(noted("ingest_part_read_failed", { uploadId, partNumber }, { userInput: true }));
  if (body === null) return new Response("Could not read this part", { status: 400 });

  // Judged before the write, because this is the last moment it can stop one.
  // R2 takes part numbers far past the layout and any length its own floor
  // allows, so a part refused after the write is a part already written and
  // already paid for — and the layout is what bounds an upload to the bytes
  // its ticket authorised. The token carries it, signed, so holding that
  // bound here costs no lookup and the browser cannot widen it.
  const refusal = partLayoutRefusal(partNumber, body.byteLength, session);
  if (refusal !== null) return new Response(refusal, { status: 400 });

  // R2 throws for a part it will not take, and nothing here can tell the
  // reasons apart: the upload was assembled already, it was aborted, or the
  // call failed on its way out. Cloudflare asks for error handling around
  // every multipart operation without giving anything to distinguish these by,
  // so this answers the one thing that is true of all of them — the part did
  // not land, and asking again is worth trying. A 4xx would settle it for the
  // caller's transport, and the third reason is the common one.
  const written = await env.BUCKET.resumeMultipartUpload(
    session.storageKey,
    uploadId,
  )
    .uploadPart(partNumber, body)
    .catch(noted("ingest_part_write_failed", {
      storageKey: session.storageKey,
      uploadId,
      partNumber,
    }));
  if (written === null) {
    return new Response("Could not store this part", { status: 502 });
  }

  return Response.json({
    partNumber,
    etag: written.etag,
    token: await issueToken(session, session.expiresAt, uploadId, env.INGEST_SHARED_SECRET),
  });
}

/** What the browser hands back to finish an upload. */
interface FinishBody {
  parts?: RecordedPart[];
  /** Where a cut frame goes, present only when the caller wants one. */
  coverKey?: string;
  /** When the upload's task runs out, in epoch ms (inner#1367). */
  deadlineAt?: number;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits?: unknown;
  /**
   * True when the caller reads the media numbers after this upload returns
   * (#299: covers and avatars). Its own field: a finish whose deadline is
   * missing is a caller's mistake and is written down, this one is not.
   */
  deferMediaRead?: boolean;
}

/**
 * Refuse, naming which failure this was.
 *
 * The status is what HTTP requires; the name is what the caller settles a task
 * row on. Four of these answer 502, and reporting a storage failure of ours as
 * the source being unreachable is a false statement about somebody else.
 * @param code - Which refusal this is.
 * @param message - What a person reading the response sees.
 * @param status - The HTTP status.
 * @returns The answer.
 */
function refused(
  code: IngestFailureCode,
  message: string,
  status: number,
): Response {
  return new Response(message, {
    status,
    headers: { [INGEST_FAILURE_HEADER]: code },
  });
}

/**
 * Finish the upload: check the list, take the permission, assemble, hash and
 * report.
 *
 * The list comes back from the browser, so it is judged against the layout
 * this Worker's own token signed — every part inside the bound, and as many of
 * them as the ticket said there would be. A short list is a refusal rather
 * than an outcome: the upload is still open and sending the missing part
 * finishes it.
 *
 * The permission is taken before R2 is touched, because what it stops is a
 * write: a replayed ticket opening a second multipart upload over a key the
 * ledger already describes.
 * @param request - Our service's request, carrying the shared secret, the
 *   token and the parts.
 * @param env - The Worker's bindings.
 * @param uploadId - The upload from the path.
 * @returns The outcome, or why it was refused.
 */
async function completeUpload(
  request: Request,
  env: Env,
  uploadId: string,
): Promise<Response> {
  // The secret, not the token, is what says our backend is the one finishing
  // this. Every part's answer hands the browser a fresh token, so a page holds
  // everything the signature check asks for — and finishing an upload is the
  // one step whose permission lives in our ledger rather than in the token.
  if (!fromOurBackend(request, env)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const session = await authorizedSession(request, env, uploadId);
  if (session === null) return new Response("Unauthorized", { status: 401 });

  const body = (await request.json<FinishBody>().catch(() => null)) ?? {};
  const parts = body.parts ?? [];
  const refusal = partListRefusal(parts, session);
  if (refusal !== null) return new Response(refusal, { status: 400 });
  if (parts.length !== session.totalParts) {
    return new Response(
      `Cannot finish with ${parts.length} of ${session.totalParts} parts`,
      { status: 409 },
    );
  }

  return finishUpload(env, {
    storageKey: session.storageKey,
    uploadId,
    contentType: session.contentType,
    parts,
    deadlineAt: deadlineOf(body.deadlineAt),
    limits: limitsOf(body.limits),
    deferMediaRead: body.deferMediaRead === true,
    ...(typeof body.coverKey === "string" && { coverKey: body.coverKey }),
  });
}

/**
 * Take the permission, assemble, hash and report.
 *
 * Both ways bytes reach R2 end here — the browser sending parts, and this
 * Worker fetching a URL — because everything after the last byte lands is the
 * same for either: what the ledger records is computed over the stored object,
 * so how it got there stops mattering.
 *
 * The permission is taken before R2 is touched, because what it stops is a
 * write: a replayed ticket opening a second multipart upload over a key the
 * ledger already describes.
 * @param env - The Worker's bindings.
 * @param upload - What was written.
 * @param upload.storageKey - The key it was written to.
 * @param upload.uploadId - R2's id for the multipart upload.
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
 * @returns What the server registered, or why this could not finish.
 */
async function finishUpload(
  env: Env,
  upload: {
    storageKey: string;
    uploadId: string;
    contentType: string;
    parts: RecordedPart[];
    coverKey?: string;
    deadlineAt: number | null;
    limits: MediaLimits | null;
    deferMediaRead?: boolean;
  },
): Promise<Response> {
  const { storageKey, uploadId, contentType, parts, deadlineAt } = upload;

  const assembled = await assembleObject(env.BUCKET, storageKey, uploadId, parts)
    .then((sizeBytes) => ({ sizeBytes }))
    .catch(noted("ingest_assemble_failed", {
      storageKey,
      uploadId,
      parts: parts.length,
    }));
  if (assembled === null) {
    return refused("assemble_failed", "Could not assemble the object", 502);
  }

  const sha256 = await hashStoredObject(env.BUCKET, storageKey).catch(
    noted("ingest_hash_failed", { storageKey }),
  );
  if (sha256 === null) {
    return refused("assemble_failed", "Could not hash the object", 502);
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
    assembled.sizeBytes === 0
      ? null
      : await sniffStoredObject(env.BUCKET, storageKey).catch(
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
    return refused(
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
    return refused(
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
    sizeBytes: assembled.sizeBytes,
    deadlineAt,
    limits: upload.limits,
  });
  if (turned.kind === "failed") {
    return refused("upright_failed", "Could not turn the picture upright", 502);
  }
  if (turned.kind === "upright") {
    if (turned.preview !== null) await storePreview(env, turned.copy.storageKey, turned.preview);
    return Response.json({
      sha256,
      sizeBytes: assembled.sizeBytes,
      contentType: storedType,
      width: turned.copy.width,
      height: turned.copy.height,
      durationSeconds: null,
      cover: null,
      upright: turned.copy,
    });
  }

  // Read after the object stands, and never allowed to unmake it. The three
  // above are what the ledger keys on, charges for and serves; what follows
  // decides whether a node shows a resolution and a poster, so a container
  // that could not answer leaves a stored, hashed object alone.
  // One guard over the whole read rather than one per call inside it: what
  // this step decides is whether a node shows a resolution and a poster, so
  // every way it can go wrong has the same answer, and a way added later is
  // covered without being found first.
  const measured = upload.deferMediaRead === true
    ? { media: NO_MEASUREMENT, cover: null, contentType: storedType }
    : (await measureMedia(env, {
      storageKey,
      contentType: storedType,
      deadlineAt,
      ...(upload.coverKey !== undefined && { coverKey: upload.coverKey }),
    }).catch(noted("ingest_media_measure_failed", { storageKey }))) ??
    { media: NO_MEASUREMENT, cover: null, contentType: storedType };

  // The caller took the permission to finish this key before it asked, and it
  // is the caller that records the outcome — this Worker reaches nothing but
  // its own container and remembers nothing.
  return Response.json({
    sha256,
    sizeBytes: assembled.sizeBytes,
    contentType: measured.contentType,
    ...measured.media,
    cover: measured.cover,
    upright: null,
  });
}

/**
 * The task deadline one run is held to, or nothing when the caller named none.
 *
 * It travels on the request because this Worker reads no configuration of its
 * own and decides no time of its own (inner#1367). A body that names none gets
 * no container run at all: a run with no bound would hold a stored, hashed
 * upload open for as long as the container took.
 * @param sent - What the request carried.
 * @returns The deadline in epoch ms, or null when none usable arrived.
 */
function deadlineOf(sent: unknown): number | null {
  return typeof sent === "number" && Number.isFinite(sent) && sent > 0 ? sent : null;
}

/**
 * What the caller named to turn a picture upright under, or null when it named
 * none usable. Read rather than trusted: only our backend sends it, and a
 * value nothing can encode with is the same as none.
 * @param sent - What the request carried.
 * @returns The limits, or null.
 */
function limitsOf(sent: unknown): MediaLimits | null {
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
async function storePreview(
  env: Env,
  sourceKey: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const previewKey = previewKeyFor(sourceKey);
  const stored = await env.BUCKET.put(previewKey, bytes, {
    httpMetadata: { contentType: PREVIEW_CONTENT_TYPE },
  }).catch(noted("ingest_preview_store_failed", { previewKey }));
  return stored !== null;
}

/**
 * Store an audio object's peaks beside it (inner#1305 §4.4).
 * @param env - The Worker's bindings.
 * @param audioKey - The key of the audio they were read from.
 * @param bytes - The peaks file.
 * @returns Whether they landed.
 */
async function storePeaks(env: Env, audioKey: string, bytes: Uint8Array): Promise<boolean> {
  const peaksKey = peaksKeyFor(audioKey);
  const stored = await env.BUCKET.put(peaksKey, bytes, {
    httpMetadata: { contentType: PEAKS_CONTENT_TYPE },
  }).catch(noted("ingest_peaks_store_failed", { peaksKey }));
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
const NO_MEASUREMENT: MediaMetadata = {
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
async function measureMedia(
  env: Env,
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
  env: Env,
  coverKey: string,
): Promise<MediaAnswer | null> {
  const head = await env.BUCKET.head(coverKey).catch(
    noted("ingest_cover_head_failed", { coverKey }),
  );
  if (head === null) return null;
  const sha256 = await hashStoredObject(env.BUCKET, coverKey).catch(
    noted("ingest_cover_rehash_failed", { coverKey }),
  );
  if (sha256 === null) return null;
  const written = head.customMetadata ?? {};
  return {
    media: {
      width: numberOrNull(written["width"]),
      height: numberOrNull(written["height"]),
      durationSeconds: numberOrNull(written["durationSeconds"]),
    },
    cover: {
      storageKey: coverKey,
      sha256,
      sizeBytes: head.size,
      contentType: COVER_CONTENT_TYPE,
      width: numberOrNull(written["coverWidth"]),
      height: numberOrNull(written["coverHeight"]),
    },
    contentType: written["sourceType"] ?? "application/octet-stream",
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
  env: Env,
  coverKey: string,
  bytes: Uint8Array,
  media: MediaMetadata,
  contentType: string,
): Promise<StoredCover | null> {
  const frame = pngSize(bytes);
  const stored = await storeWholeObject(
    env.BUCKET,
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
      sourceType: contentType,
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
 * the same account of both.
 * @param numbers - What the container measured, and the frame it cut.
 * @returns The pairs to store.
 */
function numbersToWrite(numbers: Record<string, number | null>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(numbers)
      .filter(([, value]) => value !== null)
      .map(([name, value]) => [name, String(value)]),
  );
}

/** What the backend hands us to fetch. */
interface FetchBody {
  url?: string;
  /** Where a cut frame goes, present only when the caller wants one. */
  coverKey?: string;
  /**
   * When the task this transfer serves runs out, in epoch ms (inner#1367).
   * The transfer and the container that reads the result are both held to it.
   */
  deadlineAt?: number;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits?: unknown;
}

/**
 * What this object will be stored and served as, or null when it may not be
 * stored at all.
 *
 * A ticket that asks for the source's own type is one a caller opened with
 * nothing but an address: it had no bytes to declare a type from, so the type
 * on the ticket is a placeholder and only the source's answer is truthful.
 * Every other ticket keeps what it signed — a task type's output is decided
 * before a byte moves, and the key's extension comes from the same place.
 *
 * It returns the type rather than judging in place so that the refusal cannot
 * drift past the write: `createMultipartUpload` needs this value, and the only
 * way to hold it is to have handled the null.
 * @param ticket - The verified ticket.
 * @param upstream - The source's response, headers already in.
 * @returns The type to store under, or null to refuse the transfer.
 */
function storedTypeFor(
  ticket: UploadTicketPayload,
  upstream: Response,
): string | null {
  if (ticket.typeFromSource !== true) return ticket.contentType;
  const declared = reduceMediaType(upstream.headers.get("content-type"));
  return isUploadableMediaType(declared) ? declared : null;
}

/**
 * Fetch a URL straight into R2 (#181, lane ③).
 *
 * An AIGC provider hands back a link that expires, and the bytes behind it
 * never need to touch our servers: pulling them here keeps them inside
 * Cloudflare's network, where the wait costs no CPU time and the egress is
 * free. Waiting is nearly all this does.
 *
 * It takes the shared secret as well as a ticket: it makes the Worker fetch
 * whatever address the body names, and like opening an upload it is ours
 * alone to ask for. The secret is what only our own backend has.
 * @param request - The backend's request, carrying the ticket and the URL.
 * @param env - The Worker's bindings.
 * @returns What the server registered, or why the transfer did not finish.
 */
async function fetchIntoUpload(request: Request, env: Env): Promise<Response> {
  if (!fromOurBackend(request, env)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const ticket = request.headers.get("x-upload-ticket");
  if (ticket === null) return new Response("Unauthorized", { status: 401 });
  const verified = await verifyUploadTicket(
    ticket,
    env.INGEST_SHARED_SECRET,
    Date.now(),
  );
  if (!verified.ok) return new Response("Unauthorized", { status: 401 });
  const { storageKey, partSize, totalParts } = verified.payload;
  // A link the user handed us rather than one a provider answered with. Its
  // failures are the user's to act on and are logged without being reported.
  const fromUser = { userInput: verified.payload.typeFromSource === true };

  const body = await request.json<FetchBody>().catch(() => null);
  const source = body?.url;
  if (typeof source !== "string" || !source.startsWith("https://")) {
    return new Response("A https source url is required", { status: 400 });
  }

  const upstream = await fetch(source, { headers: { "user-agent": SOURCE_USER_AGENT } }).catch(
    noted("ingest_source_unreachable", { storageKey }, fromUser),
  );
  if (upstream === null || !upstream.ok || upstream.body === null) {
    if (upstream !== null && !upstream.ok) {
      noteFailure(
        "ingest_source_refused",
        { storageKey, status: upstream.status },
        undefined,
        fromUser,
      );
    }
    // Nothing was written. The caller drove this transfer, so it is the caller
    // that voids the grant and settles the task on this answer.
    return refused("source_unreachable", "Could not read the source", 502);
  }

  const storedType = storedTypeFor(verified.payload, upstream);
  if (storedType === null) {
    noteFailure(
      "ingest_source_type_refused",
      { storageKey, declared: upstream.headers.get("content-type") },
      undefined,
      fromUser,
    );
    return refused("unsupported_type", "The source is not an uploadable kind", 415);
  }

  const created = await env.BUCKET.createMultipartUpload(storageKey, {
    httpMetadata: { contentType: storedType },
  }).catch(noted("ingest_source_open_failed", { storageKey }));
  if (created === null) {
    return refused("store_failed", "Could not store the source", 502);
  }
  const written = await writeStreamAsParts(
    env.BUCKET,
    storageKey,
    created.uploadId,
    upstream.body,
    partSize,
    totalParts,
  ).catch((err: unknown) => {
    if (err instanceof SourceReadError) {
      noteFailure("ingest_source_read_failed", { storageKey }, err.cause, fromUser);
      return "source_failed" as const;
    }
    noteFailure("ingest_source_write_failed", { storageKey }, err);
    return null;
  });
  if (written === "source_failed") {
    return refused("source_unreachable", "Could not read the source", 502);
  }
  if (written === null || written === "over_cap") {
    return written === "over_cap"
      ? refused("over_cap", "The source is larger than this ticket allows", 413)
      : refused("store_failed", "Could not store the source", 502);
  }

  return finishUpload(env, {
    storageKey,
    uploadId: created.uploadId,
    contentType: storedType,
    parts: written,
    deadlineAt: deadlineOf(body?.deadlineAt),
    limits: limitsOf(body?.limits),
    ...(typeof body?.coverKey === "string" && { coverKey: body.coverKey }),
  });
}

/** What our worker hands us to read an object already in storage. */
interface MediaReadBody {
  agentPicture?: unknown;
  storageKey?: unknown;
  contentType?: unknown;
  /** When the job asking runs out, in epoch ms (inner#1367). */
  deadlineAt?: unknown;
  wantPreview?: unknown;
  /** Whether to read an audio object's peaks when none stand (inner#1305). */
  wantPeaks?: unknown;
}

/**
 * Read the media numbers of an object already in storage (#299).
 *
 * A project cover or a studio avatar is finished without a read, and our
 * worker asks for one once the upload has returned. The object itself is left
 * as it stands; requested previews, audio peaks and model-readable JPEGs are
 * written beside it, and the caller files the numbers on the ledger row.
 *
 * It takes the shared secret, because the key it names may be any key in the
 * bucket and a read may start a container. Existing peaks-only or JPEG-only
 * requests can return without one. The type comes from the caller —
 * the one the ledger recorded off the stored bytes — because the object's own
 * header is what the ticket signed, which may be a guess.
 * @param request - The backend's request.
 * @param env - The Worker's bindings.
 * @returns The three numbers, each one this run could not read as null, and
 *   requested preview, peaks and JPEG outcomes, including stored JPEG facts.
 */
async function readStoredMedia(request: Request, env: Env): Promise<Response> {
  if (!fromOurBackend(request, env)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const body = await request.json<MediaReadBody>().catch(() => null);
  const storageKey = body?.storageKey;
  const contentType = body?.contentType;
  const deadlineAt = deadlineOf(body?.deadlineAt);
  if (
    typeof storageKey !== "string" ||
    storageKey.length === 0 ||
    typeof contentType !== "string" ||
    contentType.length === 0 ||
    deadlineAt === null
  ) {
    return new Response("storageKey, contentType and deadlineAt are required", {
      status: 400,
    });
  }

  const stored = await env.BUCKET.head(storageKey);
  if (stored === null) return new Response("Not found", { status: 404 });

  const pictureSpec = body?.agentPicture === undefined ? undefined : agentPictureSpecSchema.safeParse(body.agentPicture);
  if (pictureSpec !== undefined && !pictureSpec.success) {
    return new Response("Invalid agentPicture specification", { status: 400 });
  }
  const agentPicture = pictureSpec?.success === true ? pictureSpec.data : undefined;
  const pictureStanding = agentPicture === undefined
    ? null
    : await env.BUCKET.head(agentPictureKeyFor(storageKey, agentPicture));

  const askedForPreview = body?.wantPreview === true;
  const askedForPeaks = body?.wantPeaks === true;
  // A preview or peaks standing there are left as they are; the numbers are
  // read either way, except for a read of peaks alone: its callers (the peaks
  // job and the backfill) read only the outcome, so standing peaks start no
  // container.
  const standing =
    askedForPreview && (await env.BUCKET.head(previewKeyFor(storageKey))) !== null;
  const peaksStanding =
    askedForPeaks && (await env.BUCKET.head(peaksKeyFor(storageKey))) !== null;
  if (peaksStanding && !askedForPreview && agentPicture === undefined) {
    return Response.json({ width: null, height: null, durationSeconds: null, peaks: "existing" });
  }
  if (agentPicture !== undefined && pictureStanding !== null && !askedForPreview && !askedForPeaks) {
    return Response.json({ width: null, height: null, durationSeconds: null,
      agentPicture: pictureFacts(pictureStanding, "existing") });
  }
  const read = await readMediaAtEdge(env, {
    storageKey,
    contentType,
    wantCover: false,
    wantPreview: askedForPreview && !standing,
    wantPeaks: askedForPeaks && !peaksStanding,
    ...(agentPicture !== undefined && pictureStanding === null && { agentPicture }),
    deadlineAt,
  });
  const numbers = mediaNumbersFor(
    typeCorrectedByReport(contentType, read.report),
    read.report,
  );
  return Response.json({
    ...numbers,
    ...(askedForPreview && { preview: await previewOutcome(env, storageKey, standing, read) }),
    ...(askedForPeaks && { peaks: await peaksOutcome(env, storageKey, peaksStanding, read) }),
    ...(agentPicture !== undefined && { agentPicture: await settleAgentPicture(env, storageKey, agentPicture, pictureStanding, read) }),
  });
}

/**
 * Read measured facts from an existing immutable derived JPEG.
 * @param object - R2's actual object metadata.
 * @param outcome - Whether this request created it or found it.
 * @returns Valid JPEG facts, or a failed preparation.
 * @throws {never} Never.
 */
function pictureFacts(object: R2Object | null, outcome: "generated" | "existing"): AgentPictureRead {
  return object !== null && object.size > 0 && object.httpMetadata?.contentType === "image/jpeg"
    ? { outcome, sizeBytes: object.size, mediaType: "image/jpeg" }
    : { outcome: "failed" };
}

/**
 * Create a JPEG once and reread the winner's facts after concurrent creation.
 * @param env - Worker storage bindings.
 * @param storageKey - Registered canonical source key.
 * @param spec - Requested versioned encoding specification.
 * @param standing - Object present before the container ran.
 * @param read - Container result.
 * @returns The stored object's measured facts or failure outcome.
 * @throws {never} Storage failures are reported at this application boundary.
 */
async function settleAgentPicture(
  env: Env,
  storageKey: string,
  spec: AgentPictureSpec,
  standing: R2Object | null,
  read: { agentPicture: Uint8Array | null; answered: boolean; report: ProbeReport },
): Promise<AgentPictureRead> {
  if (standing !== null) return pictureFacts(standing, "existing");
  if (read.agentPicture === null) {
    return { outcome: read.answered && !foundNothing(read.report) && !hasPreviewableFrame(read.report) ? "none" : "failed" };
  }
  const key = agentPictureKeyFor(storageKey, spec);
  try {
    const created = await env.BUCKET.put(key, read.agentPicture, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "image/jpeg" },
    });
    return pictureFacts(await env.BUCKET.head(key), created === null ? "existing" : "generated");
  } catch (err) {
    noteFailure("ingest_agent_picture_write_failed", { storageKey, err: err instanceof Error ? err.message : String(err) });
    return { outcome: "failed" };
  }
}

/**
 * Whether a read found no stream at all: what ffprobe answers when it could
 * not read the object, which says nothing about what the object holds.
 * @param report - What the container answered.
 * @returns True for an empty report.
 */
function foundNothing(report: ProbeReport): boolean {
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
 *   nothing, so the job tries again.
 */
async function peaksOutcome(
  env: Env,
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
async function previewOutcome(
  env: Env,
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

/**
 * The origin to echo back, or null when the caller is not one we serve.
 *
 * Echoed rather than answered with `*`, because `*` and a specific origin are
 * not interchangeable to a browser: the wildcard is refused outright once a
 * request carries credentials, and a page that has to re-check its own origin
 * against a wildcard cannot.
 * @param request - The incoming request.
 * @param env - The Worker's bindings.
 * @returns The allowed origin, or null.
 */
function allowedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get("origin");
  if (origin === null) return null;
  // Absent when that is the very setting missing; nothing is then allowed.
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim());
  return allowed.includes(origin) ? origin : null;
}

/**
 * Put the cross-origin headers on a response.
 *
 * `Vary: Origin` on every answer, allowed or not: caches key on it, and a
 * preflight answered from another origin's cached response is how a page that
 * should have been refused gets in.
 * @param response - What the route produced.
 * @param origin - The allowed origin, or null.
 * @returns The response with its headers set.
 */
function withCors(response: Response, origin: string | null): Response {
  const headers = new Headers(response.headers);
  headers.append("Vary", "Origin");
  if (origin !== null) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default Sentry.withSentry((env: Env) => monitoringOptions(env), {
  /**
   * Route one request.
   * @param request - The incoming request.
   * @param env - The bound resources and configuration.
   * @param ctx - The execution context, for work that outlives the response.
   * @returns The response.
   */
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = allowedOrigin(request, env);

    // Answered before the configuration is judged. A refused preflight is a
    // CORS error in the browser, which says nothing about what is wrong here;
    // an allowed one lets the request through to the 500 below, which names it.
    if (request.method === "OPTIONS") {
      const preflight = new Response(null, { status: 204 });
      if (origin !== null) {
        preflight.headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
        preflight.headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
        preflight.headers.set("Access-Control-Max-Age", "86400");
      }
      return withCors(preflight, origin);
    }

    // Before anything reads a binding. Every one of these comes from a file
    // somebody fills in by hand, so a missing one is ordinary — and saying
    // which one is the difference between a one-line fix and a hunt through a
    // stack trace. It goes out through the same headers as any other answer,
    // because a cross-origin caller cannot read a response without them.
    const missing = missingSettings(env);
    if (missing.length > 0) {
      return withCors(
        new Response(
          `This Worker is missing configuration: ${missing.join(", ")}. ` +
            "See packages/ingest/README.md.",
          { status: 500 },
        ),
        origin,
      );
    }

    return withCors(await answer(request, env, ctx), origin);
  },
} satisfies ExportedHandler<Env>);

/**
 * Run the route and turn anything it throws into an answer.
 *
 * An escaping exception is answered by the runtime, whose 500 carries none of
 * the headers added above — and a cross-origin caller cannot read a response
 * without them, so the browser reports a network failure and the status saying
 * this was ours to fix never arrives.
 * @param request - The incoming request.
 * @param env - The bound resources and configuration.
 * @param ctx - The execution context, for work that outlives the response.
 * @returns The endpoint's response, or a 500.
 */
async function answer(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  try {
    return await route(request, env, ctx);
  } catch (err) {
    // Written here because catching it is what takes it off Cloudflare's own
    // error reporting: what that shows is the exceptions nobody handled. A 500
    // with nothing behind it is all anyone would have to go on otherwise.
    noteFailure(
      "ingest_request_failed",
      { path: new URL(request.url).pathname, method: request.method },
      err,
    );
    return new Response("Internal error", { status: 500 });
  }
}

/**
 * Match one request to its endpoint.
 * @param request - The incoming request.
 * @param env - The bound resources and configuration.
 * @param ctx - The execution context, for work that outlives the response.
 * @returns The endpoint's response.
 */
async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (request.method === "POST" && pathname === "/uploads") {
    return startUpload(request, env);
  }

  if (request.method === "POST" && pathname === "/fetch") {
    return fetchIntoUpload(request, env);
  }

  if (request.method === "POST" && pathname === "/completions/pull") {
    return pullCompletions(request, env);
  }

  if (request.method === "POST" && pathname === "/completions/ack") {
    return ackCompletions(request, env);
  }

  if (request.method === "POST" && pathname === "/media") {
    return readStoredMedia(request, env);
  }

  if (request.method === "POST" && pathname === "/jobs") {
    return submitJob(request, env);
  }

  if (request.method === "POST" && pathname === "/read-pages") {
    return readPages(request, env, ctx);
  }

  if (request.method === "POST" && pathname === "/long-media/jobs") {
    return submitLongMediaJob(request, env);
  }

  const longMediaJob = LONG_MEDIA_JOB_PATH.exec(pathname);
  if (request.method === "GET" && longMediaJob) {
    return readLongMediaJob(request, env, longMediaJob[1] ?? "");
  }

  const longMediaCancel = LONG_MEDIA_CANCEL_PATH.exec(pathname);
  if (request.method === "POST" && longMediaCancel) {
    return cancelLongMediaJob(request, env, longMediaCancel[1] ?? "");
  }

  const longMediaProbeReport = LONG_MEDIA_PROBE_REPORT_PATH.exec(pathname);
  if (request.method === "GET" && longMediaProbeReport) {
    return readLongMediaProbeReport(request, env, longMediaProbeReport[1] ?? "");
  }

  const longMediaSegments = LONG_MEDIA_SEGMENTS_PATH.exec(pathname);
  if (request.method === "GET" && longMediaSegments) {
    return readLongMediaSegments(request, env, longMediaSegments[1] ?? "");
  }

  const longMediaPlan = LONG_MEDIA_PLAN_PATH.exec(pathname);
  if (request.method === "PUT" && longMediaPlan) {
    return applyLongMediaPlan(request, env, longMediaPlan[1] ?? "");
  }

  const longMediaRun = LONG_MEDIA_RUN_PATH.exec(pathname);
  if (request.method === "POST" && longMediaRun) {
    return runLongMediaSegments(request, env, longMediaRun[1] ?? "");
  }

  const longMediaSegmentRegistered = LONG_MEDIA_SEGMENT_REGISTERED_PATH.exec(pathname);
  if (request.method === "POST" && longMediaSegmentRegistered) {
    return acknowledgeLongMediaSegmentRegistration(
      request, env, longMediaSegmentRegistered[1] ?? "", longMediaSegmentRegistered[2] ?? "",
    );
  }

  const job = JOB_PATH.exec(pathname);
  if (request.method === "GET" && job) {
    return readJob(request, env, job[1] ?? "", job[2] ?? "");
  }

  const webAnimationCancel = WEB_ANIMATION_CANCEL_PATH.exec(pathname);
  if (request.method === "POST" && webAnimationCancel) {
    return cancelWebAnimationJob(request, env, webAnimationCancel[1] ?? "");
  }

  const preview = WEB_ANIMATION_PREVIEW_PATH.exec(pathname);
  if (request.method === "GET" && preview) {
    return serveWebAnimationPreview(request, env.BUCKET, env.INGEST_SHARED_SECRET, preview[1] ?? "");
  }

  const part = PART_PATH.exec(pathname);
  if (request.method === "PUT" && part) {
    return uploadPart(request, env, part[1] ?? "", Number(part[2]));
  }

  const finish = COMPLETE_PATH.exec(pathname);
  if (request.method === "POST" && finish) {
    return completeUpload(request, env, finish[1] ?? "");
  }

  return new Response("Not found", { status: 404 });
}
