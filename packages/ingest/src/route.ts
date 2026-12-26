// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The ingest front every platform serves (inner#2181 design 3.1): `route`
 * answers one request on the platform its entry assembled — the Worker's
 * `src/index.ts` on Cloudflare. The upload routes write through the
 * platform's object store, the Workflows routes reach its background tasks,
 * and the completion routes its outboxes.
 *
 * It sits between the browser and the store because someone has to hash what
 * actually landed. The browser's own claim about the content decides only
 * whether to move bytes at all; what gets written into the ledger has to be
 * computed over the stored object.
 *
 * It is authorised entirely by what our server signed. It holds no database
 * of ours and asks us nothing: a ticket carries the key, the studio, the part
 * layout and the deadlines, all under one HMAC, so every check it performs is
 * against values the browser cannot alter.
 */

import {
  verifyUploadTicket,
  workflowInstanceId,
  signSessionToken,
  verifySessionToken,
  peaksKeyFor,
  previewKeyFor,
  agentPictureKeyFor,
  agentPictureSpecSchema,
  completionWaiterSchema,
  halfWidthRollSchema,
  type SessionTokenPayload,
  originMatches,
} from "@breatic/shared";
import { fromOurBackend } from "@ingest/backend-secret.js";
import { ackCompletions, pullCompletions } from "@ingest/completions/routes.js";
import {
  deadlineOf,
  limitsOf,
  peaksOutcome,
  pictureFacts,
  previewOutcome,
  settleAgentPicture,
} from "@ingest/stored-finish.js";
import type { UploadFinishParams } from "@ingest/workflows/upload-finish.js";
import {
  WORKFLOW_TERMINATE_PATH,
  WORKFLOW_STATUS_PATH,
  terminateWorkflowInstance,
  createRefused,
  started,
  isBudget,
  readWorkflowInstance,
  startFetchInstance,
  startMediaMeasureInstance,
} from "@ingest/workflows/routes.js";
import {
  MEDIA_READ_CANCEL_PATH,
  MEDIA_READ_PATH,
  PAGE_READ_CANCEL_PATH,
  PAGE_READ_PATH,
  cancelMediaRead,
  cancelPageRead,
  readMediaRead,
  readPageRead,
  startMediaRead,
  startPageRead,
} from "@ingest/read-request-routes.js";
import {
  JOB_PATH,
  WEB_ANIMATION_CANCEL_PATH,
  cancelWebAnimationJob,
  readJob,
  submitJob,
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
} from "@ingest/jobs/long-media-routes.js";
import { noted, noteFailure } from "@ingest/error-monitoring.js";
import { PlatformBusyError } from "@ingest/platform/types.js";
import { readMediaAtEdge } from "@ingest/media-read.js";
import { videoPresentationRoute } from "@ingest/video-presentation-route.js";
import { mediaNumbersFor } from "@ingest/media-metadata.js";
import { typeCorrectedByReport } from "@ingest/stored-media.js";
import { partLayoutRefusal, partListRefusal } from "@ingest/part-layout.js";
import {
  type RecordedPart,
} from "@ingest/stored-object.js";

import type { Env } from "@ingest/index.js";
import type { BackgroundTasks, ObjectStore, Outbox } from "@ingest/platform/types.js";

/**
 * What a request is served on (inner#2181 design 3.1): each branch's entry
 * assembles one. `env` holds the settings and the bindings the routes not yet
 * on the platform interfaces still read.
 */
export interface IngestPlatform {
  env: Env;
  /** The required settings this deployment lacks, answered as a 500 naming them. */
  missingSettings: readonly string[];
  store: ObjectStore;
  outbox: Outbox;
  tasks: BackgroundTasks;
}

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

/**
 * Issue the token the next request carries.
 *
 * It expires at the upload's deadline, carried forward from whatever was
 * presented — the ticket's on the first one, the previous token's expiry on
 * every re-issue (inner#1367): the upload is bounded by its task's deadline,
 * which our server decided, and by nothing held here.
 * @param grant - What the ticket or the presented token signed.
 * @param expiresAt - The upload's deadline, in epoch ms.
 * @param uploadId - The store's id for the multipart upload.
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
 * Open an upload: verify the ticket, ask the store for a multipart upload, and hand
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
async function startUpload(request: Request, env: Env, store: ObjectStore): Promise<Response> {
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

  const created = await store.createMultipart(
    verified.payload.storageKey,
    // Set now rather than at completion: the store takes the object's metadata
    // from the upload it was created under, and without it a public read
    // answers application/octet-stream whatever the file actually is.
    { contentType: verified.payload.contentType },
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
 * Write one part to the store and hand its receipt back.
 *
 * The layout is judged here, before the write: this is the last point at which
 * a part outside what the ticket signed can still be stopped from costing
 * anything. What comes back is the line the browser has to keep — the part
 * number and the store's etag for it — because finishing needs the whole list and
 * nothing here is holding one.
 * @param request - The browser's request, carrying the token and the bytes.
 * @param env - The Worker's bindings.
 * @param store - The object store.
 * @param uploadId - The upload from the path.
 * @returns The part's receipt and a fresh token, or why the part was refused.
 */
async function uploadPart(
  request: Request,
  env: Env,
  store: ObjectStore,
  uploadId: string,
  partNumber: number,
): Promise<Response> {
  const session = await authorizedSession(request, env, uploadId);
  if (session === null) return new Response("Unauthorized", { status: 401 });

  // The sender is where these bytes come from (a browser, through
  // sendBytesToIngest), so a body that fails to arrive is the sender's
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
  const written = await store
    .uploadPart(session.storageKey, uploadId, partNumber, new Uint8Array(body))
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
  /** The task budget the reads after the first message are held to from their own start (inner#1367). */
  budgetMs?: unknown;
  /** What a picture with an EXIF orientation is turned upright under. */
  limits?: unknown;
  /**
   * True for a cover or an avatar (#299): the up_ instance writes its first
   * message without the media numbers, then reads them and writes them in a
   * second `upload_media` message.
   */
  deferMediaRead?: boolean;
  /** How long the outbox keeps the instance's messages unacknowledged. */
  retentionMs?: number;
  /** The queue job a model run's output wakes (inner#2072 design 4.7); absent for a browser upload. */
  waiter?: unknown;
  /** How to store the picture rolled half its width (inner#1696). */
  rollHalfWidth?: unknown;
}

/**
 * Finish the upload: check the list against the session, then create the up_
 * instance that assembles, hashes and measures it (inner#2072 design 4.6).
 *
 * The list comes back from the browser, so it is judged against the layout
 * this Worker's own token signed — every part inside the bound, and as many of
 * them as the ticket said there would be. A short list is a refusal rather
 * than an outcome: the upload is still open and sending the missing part
 * finishes it.
 *
 * The permission is taken before the store is touched, because what it stops is a
 * write: a replayed ticket opening a second multipart upload over a key the
 * ledger already describes.
 * @param request - Our service's request, carrying the shared secret, the
 *   token and the parts.
 * @param env - The Worker's bindings.
 * @param uploadId - The upload from the path.
 * @returns 202 `{ instanceId }` once the up_ instance exists; 400 or 409 for a
 *   bad part list or a missing deadline or budget, 401 without the secret or token, 429
 *   or 503 when the platform refused the create.
 */
async function completeUpload(
  request: Request,
  env: Env,
  tasks: BackgroundTasks,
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

  const deadlineAt = deadlineOf(body.deadlineAt);
  if (deadlineAt === null) return new Response("deadlineAt is required", { status: 400 });
  if (!isBudget(body.budgetMs)) return new Response("budgetMs is required", { status: 400 });
  const waiter = body.waiter === undefined ? undefined : completionWaiterSchema.safeParse(body.waiter);
  if (waiter !== undefined && !waiter.success) return new Response("Bad waiter", { status: 400 });
  const rollHalfWidth = body.rollHalfWidth === undefined ? undefined : halfWidthRollSchema.safeParse(body.rollHalfWidth);
  if (rollHalfWidth !== undefined && !rollHalfWidth.success) return new Response("Bad rollHalfWidth", { status: 400 });
  const params: UploadFinishParams = {
    storageKey: session.storageKey,
    uploadId,
    contentType: session.contentType,
    parts,
    deadlineAt,
    budgetMs: body.budgetMs,
    limits: limitsOf(body.limits),
    deferMediaRead: body.deferMediaRead === true,
    ...(typeof body.coverKey === "string" && { coverKey: body.coverKey }),
    ...(typeof body.retentionMs === "number" && { retentionMs: body.retentionMs }),
    ...(waiter?.success === true && { waiter: waiter.data }),
    ...(rollHalfWidth?.success === true && { rollHalfWidth: rollHalfWidth.data }),
  };
  const instanceId = await workflowInstanceId("up", session.storageKey);
  try {
    await tasks.create(instanceId, "up", params);
  } catch (err) {
    return createRefused(err, { storageKey: session.storageKey, instanceId });
  }
  // The object is assembled by the instance; its result comes back to our
  // services as a completion message.
  return started(instanceId, rollHalfWidth !== undefined);
}



/** What a backfill script hands us to read an object already in storage. */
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
 * The backfill scripts (`scripts/backfill-peaks.ts`,
 * `scripts/backfill-previews.ts`) ask for one for objects stored before their
 * numbers, previews or peaks were read at upload. The object itself is left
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
 * @param store - The platform's object store.
 * @returns The three numbers, each one this run could not read as null, and
 *   requested preview, peaks and JPEG outcomes, including stored JPEG facts.
 */
async function readStoredMedia(request: Request, env: Env, store: ObjectStore): Promise<Response> {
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

  const stored = await store.head(storageKey);
  if (stored === null) return new Response("Not found", { status: 404 });
  const run = { ...env, store };

  const pictureSpec = body?.agentPicture === undefined ? undefined : agentPictureSpecSchema.safeParse(body.agentPicture);
  if (pictureSpec !== undefined && !pictureSpec.success) {
    return new Response("Invalid agentPicture specification", { status: 400 });
  }
  const agentPicture = pictureSpec?.success === true ? pictureSpec.data : undefined;
  const pictureStanding = agentPicture === undefined
    ? null
    : await store.head(agentPictureKeyFor(storageKey, agentPicture));

  const askedForPreview = body?.wantPreview === true;
  const askedForPeaks = body?.wantPeaks === true;
  // A preview or peaks standing there are left as they are; the numbers are
  // read either way, except for a read of peaks alone: its caller (the peaks
  // backfill) reads only the outcome, so standing peaks start no container.
  const standing =
    askedForPreview && (await store.head(previewKeyFor(storageKey))) !== null;
  const peaksStanding =
    askedForPeaks && (await store.head(peaksKeyFor(storageKey))) !== null;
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
    ...(askedForPreview && { preview: await previewOutcome(run, storageKey, standing, read) }),
    ...(askedForPeaks && { peaks: await peaksOutcome(run, storageKey, peaksStanding, read) }),
    ...(agentPicture !== undefined && { agentPicture: await settleAgentPicture(store, storageKey, agentPicture, pictureStanding, read) }),
  });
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
  // An entry may be `https://*.<domain>`, admitting one label below it: every
  // influencer site is let in at once, since parts are authorised by ticket.
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim());
  return originMatches(origin, allowed) ? origin : null;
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

/**
 * Serve one request on a platform: the preflight, the missing-settings answer,
 * the endpoint, and the cross-origin headers on every answer.
 * @param request - The incoming request.
 * @param platform - The platform the request is served on.
 * @returns The response.
 */
export async function route(request: Request, platform: IngestPlatform): Promise<Response> {
  const origin = allowedOrigin(request, platform.env);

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
  const missing = platform.missingSettings;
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

  return withCors(await answer(request, platform), origin);
}

/**
 * Run the route and turn anything it throws into an answer.
 *
 * An escaping exception is answered by the runtime, whose 500 carries none of
 * the headers added above — and a cross-origin caller cannot read a response
 * without them, so the browser reports a network failure and the status saying
 * this was ours to fix never arrives.
 * @param request - The incoming request.
 * @param platform - The platform the request is served on.
 * @returns The endpoint's response, a 503 for state held past the retries, or a 500.
 */
async function answer(request: Request, platform: IngestPlatform): Promise<Response> {
  try {
    return await dispatch(request, platform);
  } catch (err) {
    // Written here because catching it is what takes it off Cloudflare's own
    // error reporting: what that shows is the exceptions nobody handled. A 500
    // with nothing behind it is all anyone would have to go on otherwise.
    noteFailure(
      "ingest_request_failed",
      { path: new URL(request.url).pathname, method: request.method },
      err,
    );
    // State another request held past the retries is a busy answer the caller sends again (design 4.9).
    return err instanceof PlatformBusyError ? new Response("Busy", { status: 503 }) : new Response("Internal error", { status: 500 });
  }
}

/**
 * Match one request to its endpoint.
 * @param request - The incoming request.
 * @param platform - The platform the request is served on.
 * @returns The endpoint's response.
 */
async function dispatch(request: Request, platform: IngestPlatform): Promise<Response> {
  const { env } = platform;
  const { pathname } = new URL(request.url);

  if (request.method === "POST" && pathname === "/uploads") {
    return startUpload(request, env, platform.store);
  }

  if (request.method === "POST" && pathname === "/workflows/ft") {
    return startFetchInstance(request, env, platform.tasks, limitsOf);
  }

  if (request.method === "POST" && pathname === "/media-measures") {
    return startMediaMeasureInstance(request, env, platform.tasks);
  }

  const workflowStatus = WORKFLOW_STATUS_PATH.exec(pathname);
  if (request.method === "GET" && workflowStatus) {
    return readWorkflowInstance(request, env, platform.tasks, workflowStatus[1] ?? "");
  }

  const workflowTerminate = WORKFLOW_TERMINATE_PATH.exec(pathname);
  if (request.method === "POST" && workflowTerminate) {
    return terminateWorkflowInstance(request, env, platform.tasks, workflowTerminate[1] ?? "");
  }

  if (request.method === "POST" && pathname === "/completions/pull") {
    return pullCompletions(request, env, platform.outbox);
  }

  if (request.method === "POST" && pathname === "/completions/ack") {
    return ackCompletions(request, env, platform.outbox);
  }

  if (request.method === "POST" && pathname === "/media") {
    return readStoredMedia(request, env, platform.store);
  }
  if (request.method === 'POST' && pathname === '/video-presentation') return videoPresentationRoute(request, env, platform.store);

  if (request.method === "POST" && pathname === "/jobs") {
    return submitJob(request, env);
  }

  if (request.method === "POST" && pathname === "/page-reads") {
    return startPageRead(request, env);
  }

  const pageRead = PAGE_READ_PATH.exec(pathname);
  if (request.method === "GET" && pageRead) {
    return readPageRead(request, env, pageRead[1] ?? "");
  }

  const pageReadCancel = PAGE_READ_CANCEL_PATH.exec(pathname);
  if (request.method === "POST" && pageReadCancel) {
    return cancelPageRead(request, env, pageReadCancel[1] ?? "");
  }

  if (request.method === "POST" && pathname === "/media-reads") {
    return startMediaRead(request, env);
  }

  const mediaRead = MEDIA_READ_PATH.exec(pathname);
  if (request.method === "GET" && mediaRead) {
    return readMediaRead(request, env, mediaRead[1] ?? "");
  }

  const mediaReadCancel = MEDIA_READ_CANCEL_PATH.exec(pathname);
  if (request.method === "POST" && mediaReadCancel) {
    return cancelMediaRead(request, env, mediaReadCancel[1] ?? "");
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
    return cancelWebAnimationJob(request, env, webAnimationCancel[1] ?? "", webAnimationCancel[2] ?? "");
  }

  const preview = WEB_ANIMATION_PREVIEW_PATH.exec(pathname);
  if (request.method === "GET" && preview) {
    return serveWebAnimationPreview(request, platform.store, env.INGEST_SHARED_SECRET, preview[1] ?? "");
  }

  const part = PART_PATH.exec(pathname);
  if (request.method === "PUT" && part) {
    return uploadPart(request, env, platform.store, part[1] ?? "", Number(part[2]));
  }

  const finish = COMPLETE_PATH.exec(pathname);
  if (request.method === "POST" && finish) {
    return completeUpload(request, env, platform.tasks, finish[1] ?? "");
  }

  return new Response("Not found", { status: 404 });
}
