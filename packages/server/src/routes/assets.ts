// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Assets route — the browser's half of an upload (#173).
 *
 *   1. GET  /assets/upload-config  → the knobs the browser sizes its work by
 *   2. POST /assets/upload-ticket  → a signed ticket, or an instant dedup hit
 *      (POST /assets/ingest-url hands over an address instead of bytes)
 *   3. (the browser sends its parts to the ingest Worker, not to us)
 *   4. POST /assets/uploads/{id}/complete → we finish it and register what landed
 *
 * The bytes never pass through this server. What it owns is the decision to
 * allow an upload, the row that records it, and driving the finish once every
 * part has landed — the Worker asks for a secret the browser does not hold.
 */

import {
  accountActivityRepo,
  validate,
  createQueue,
  defaultJobOpts,
  getStorageConfig,
  getStorageAdapter,
  env,
  logger,
} from "@breatic/core";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  verifySessionToken,
  reduceMediaType,
  isUploadableMediaType,
  isSceneModelMediaType,
  isSceneLookImageMediaType,
  isSceneLookPartKey,
  poseSceneSchema,
  SceneLookMapSchema,
  SceneObjectValuesSchema,
  REQUEST_SHAPE_PARAMS,
  INGEST_NOT_STARTED,
  t,
} from "@breatic/shared";
import {
  MINI_TOOLS,
  miniToolById,
  mostOutputsOf,
} from "@breatic/shared/mini-tools";
import {
  announceSpaceUploadProcessing,
  spaceUploadTargetOf,
  assetService,
  ingestReportService,
  mediaReadService,
  studioAuthService,
  uploadDeadlineByKey,
  uploadFinishService,
  uploadGrantRepo,
  UPLOAD_FINISH_QUEUE,
  type UploadFinishJob,
} from "@breatic/domain";
import {
  issueTransferTicket,
  issueUploadTicket,
  issueUploadTicketBatch,
  transferTicketMaxBytes,
  type TicketOutcome,
} from "@server/modules/asset/upload-ticket.service.js";
import { getRequestBodyMaxBytes } from "@server/config/limits.js";
import { noteIngestSideEffects } from "@server/modules/asset/ingest-side-effects.js";
import { userUrlSchema } from "@breatic/domain";
import { startUrlIngest } from "@server/modules/asset/url-ingest.js";
import { requireAuth } from "@server/middleware/auth.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import { rateLimitFor, rateLimitForAll } from "@server/middleware/rate-limit.js";
import {
  assertStudioStorageAllowance,
  conversationService,
  projectService,
} from "@server/modules";
import { recordProjectActivity } from "@server/modules/activity/projectActivity.service.js";

const assets = new Hono<{ Variables: AuthVariables }>();

/** Finishing a browser upload, which runs as a job (inner#1367 §4.2a). */
const uploadFinishQueue = createQueue(UPLOAD_FINISH_QUEUE);

// ── File kind detection ─────────────────────────────────────────────

// ── Upload config (#1609 slice 2) ───────────────────────────────────

/**
 * `GET /assets/upload-config` — browser upload knobs from
 * `config/storage.yaml` (`upload:` section), plus the batch download's zip
 * size (`download:` section). The frontend fetches this
 * once per session and caches it: the upload size cap (pre-checked on file
 * selection; authoritatively enforced by /upload-ticket), the retry attempts
 * and backoff base for the **ticket request**, and the floor and rate that
 * size a part's stall guard.
 *
 * A part's retry count is deliberately absent: parts go through the shared
 * HTTP transport, which owns how many times each one is delivered, so no knob
 * here can move it.
 *
 * `assetUrlPrefix` is what every stored object's public URL starts with. A
 * document body keeps a pasted media block only when its address is one of
 * ours (inner#1127 A18), and this side is the one that knows the bucket's
 * public base.
 */
assets.get("/upload-config", requireAuth, async (c) => {
  const { upload, download } = getStorageConfig();
  const store = await getStorageAdapter();
  return c.json({
    data: {
      maxUploadBytes: upload.max_upload_bytes,
      clientMaxAttempts: upload.client_max_attempts,
      clientRetryBaseDelayMs: upload.client_retry_base_delay_ms,
      uploadIdleTimeoutMs: upload.upload_idle_timeout_seconds * 1000,
      assetUrlPrefix: store.publicUrl(""),
      // The largest body a route reads (inner#1006); past it the browser
      // moves the body through a transfer upload, on the routes that take one.
      maxRequestBodyBytes: getRequestBodyMaxBytes(),
      // The most bytes one zip of a batch download holds (inner#2226).
      archivePartBytes: download.archive_part_bytes,
    },
  });
});

// ── Upload ticket (#173) ────────────────────────────────────────────

/** sha256 hex — the only hash shape the dedup ledger stores. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Normalize the declaration before its upload context selects a media gate. */
const declaredContentTypeSchema = z.string().min(1).max(100).transform(reduceMediaType);

const uploadTicketFields = z.object({
  filename: z
    .string()
    .min(1)
    .max(255)
    // The extension is spliced into the storage key, so a "/" or "\\" could
    // inject a path segment. Unicode letters,
    // spaces and punctuation stay allowed — this is a global product.
    // eslint-disable-next-line no-control-regex -- rejecting control chars IS the intent
    .regex(/^[^/\\\x00-\x1f\x7f]+$/, "filename contains an unsafe character"),
  // A preflight, not the answer. What the ledger records is read off the
  // stored bytes at the edge; this only decides whether to move any, out of
  // the one thing available before a byte moves — what the caller says it is
  // (#240).
  //
  // Judged against the shared list rather than the family, because the family
  // is not the question: `image/svg+xml` is an image by family and a script by
  // content, and `image/gif` is an image nothing downstream reads. The list
  // also knows the other names one format goes by, so an `.m4a` announced as
  // `audio/x-m4a` is the same answer as one announced as `audio/mp4`.
  //
  // Reduced to one essence first, through the shared reduction every lane an
  // outside type arrives on reads. A rule about what a browser does with a
  // comma-carrying header holds wherever such a header can arrive, and two
  // hand-written copies of it hold only where somebody remembered.
  content_type: declaredContentTypeSchema
    .refine(isUploadableMediaType, "content_type is not an uploadable kind"),
  /** Declared byte size — the authoritative upload-cap gate input. */
  size: z.coerce.number().int().positive(),
  /**
   * Client-computed content hash — REQUIRED ("no hash, no upload"). Here it
   * only answers the dedup question; it is NOT recorded on the grant, because
   * the hash that names the content is the one the Worker computes over the
   * bytes that really landed.
   */
  client_hash: z.string().regex(SHA256_HEX),
  /** Where the bytes land. Absent for an upload with no node, such as a Space placeholder (`upload_id`). */
  node_id: z.string().uuid().optional(),
  space_id: z.string().uuid().optional(),
  /**
   * The Space placeholder the bytes land in, by its `uploadId`: a Document body block (breatic#1574) or a Timeline
   * upload clip (inner#1709). It names `space_id` and no node, and comes with `upload_target`.
   */
  upload_id: z.string().uuid().optional(),
  /** Which Space type holds the `upload_id` placeholder; the page that started the upload names it. */
  upload_target: z.enum(["document", "timeline"]).optional(),
  /** The name a 3D model is imported under, shown on its task row (inner#1690). */
  label: SceneObjectValuesSchema.shape.name.optional(),
  /** The 3D object a part picture is for (inner#1693 design 6.3). */
  object_id: z.string().uuid().optional(),
  /** The part of that object the picture is for. */
  part: z.string().refine(isSceneLookPartKey, "part is not a part key").optional(),
  /** The picture the part held when the upload started, or null for none. */
  start_map: SceneLookMapSchema.nullable().optional(),
  /**
   * What started this upload. Only the mini-tool value is ever sent, and it
   * decides how the ledger files what is stored — a column the offline reclaim
   * job reads — so nothing else is admitted.
   */
  source: z.enum(["mini_tool"]).optional(),
  /** The browser tool whose export this is; present exactly when `source` is. */
  tool_name: z
    .string()
    .refine((id) => {
      const tool = miniToolById(id);
      return tool?.run.kind === "browser" && tool.retired !== true;
    })
    .optional(),
  derived: z.boolean().optional(),
  /** The figures a pose image was drawn from, on a node's picture upload (inner#1827). */
  pose: poseSceneSchema.optional(),
});

/**
 * Where the bytes land: a project, or — for its avatar — a studio, which is
 * the only thing a studio uploads on its own account. A model purpose selects
 * complete model containers. Picture purposes retain their ledger provenance;
 * the subsequent assignment determines which picture is a cover or avatar.
 */
const uploadTicketSchema = z
  .union([
    uploadTicketFields.extend({
      project_id: z.string().uuid(),
      studio_id: z.never().optional(),
      purpose: z.enum(["project_cover", "scene_model", "scene_look"]).optional(),
      // The purpose decides which kinds a project upload takes; superRefine below is that gate.
      content_type: declaredContentTypeSchema,
    }),
    uploadTicketFields.extend({
      studio_id: z.string().uuid(),
      project_id: z.never().optional(),
      purpose: z.literal("studio_avatar"),
      node_id: z.never().optional(),
      space_id: z.never().optional(),
      upload_id: z.never().optional(),
      upload_target: z.never().optional(),
      label: z.never().optional(),
      object_id: z.never().optional(),
      part: z.never().optional(),
      start_map: z.never().optional(),
    }),
    // An Agent's avatar (inner#2250): filed under the studio that owns the
    // conversation's project, like a studio avatar, and in no project's media.
    uploadTicketFields.extend({
      conversation_id: z.string().uuid(),
      project_id: z.never().optional(),
      studio_id: z.never().optional(),
      purpose: z.literal("conversation_avatar"),
      node_id: z.never().optional(),
      space_id: z.never().optional(),
      upload_id: z.never().optional(),
      upload_target: z.never().optional(),
      label: z.never().optional(),
      object_id: z.never().optional(),
      part: z.never().optional(),
      start_map: z.never().optional(),
    }),
  ])
  // The purpose selects the format gate and whether node metadata is meaningful.
  .superRefine((body, ctx) => {
    // A browser tool's export names the tool its row is shown under.
    if ((body.source === undefined) !== (body.tool_name === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tool_name"],
        message: "a mini-tool upload names its tool, and only a mini-tool upload does",
      });
    }
    // Only a picture the user made for a node is drawn from figures.
    if (body.pose !== undefined && (body.node_id === undefined || body.purpose !== undefined || body.source !== undefined || !body.content_type.startsWith("image/"))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["pose"], message: "only a node's picture upload carries a pose", params: REQUEST_SHAPE_PARAMS });
    }
    // A Space placeholder names the Space type that holds it, and only a placeholder names one.
    if ((body.upload_id === undefined) !== (body.upload_target === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["upload_target"], message: "a Space placeholder upload names its upload id and Space type together", params: REQUEST_SHAPE_PARAMS });
    }
    // A Space placeholder is the one place such an upload lands: its Space, and no node or purpose.
    if (body.upload_id !== undefined && (body.space_id === undefined || body.node_id !== undefined || body.purpose !== undefined || body.source !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["upload_id"], message: "a Space placeholder upload names its Space and nothing else to land on", params: REQUEST_SHAPE_PARAMS });
    }
    if (body.purpose === "scene_look") {
      if (!isSceneLookImageMediaType(body.content_type)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content_type"], message: "a part picture is a PNG, JPEG or WebP picture" });
      }
      // Collab writes the stored picture onto this part of this object, judged
      // against the picture the part held when the upload started.
      if (body.space_id === undefined || body.object_id === undefined || body.part === undefined || body.start_map === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["purpose"], message: "a part picture upload names its Space, object, part and starting picture", params: REQUEST_SHAPE_PARAMS });
      }
      if (body.node_id !== undefined || body.label !== undefined || body.source !== undefined || body.tool_name !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["purpose"], message: "a part picture upload carries no node, model name or mini-tool context", params: REQUEST_SHAPE_PARAMS });
      }
      return;
    }
    if (body.object_id !== undefined || body.part !== undefined || body.start_map !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["purpose"], message: "only a part picture upload names a part", params: REQUEST_SHAPE_PARAMS });
    }
    if (body.purpose === "scene_model") {
      if (!isSceneModelMediaType(body.content_type)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content_type"], message: "a scene model requires a complete model container" });
      }
      // A model lands on its 3D Space's task list under the name the user
      // gave it, never on a node (inner#1690).
      if (body.space_id === undefined || body.label === undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["purpose"], message: "a scene model upload names its Space and the model", params: REQUEST_SHAPE_PARAMS });
      }
      if (body.node_id !== undefined || body.source !== undefined || body.tool_name !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["purpose"], message: "a scene model upload carries no node or mini-tool context", params: REQUEST_SHAPE_PARAMS });
      }
      return;
    }
    if (body.label !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["label"], message: "only a scene model upload carries a label", params: REQUEST_SHAPE_PARAMS });
    }
    if (!isUploadableMediaType(body.content_type)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content_type"], message: "content_type is not an uploadable kind" });
    }
    if (body.purpose === undefined) return;
    if (!mediaReadService.purposeAccepts(body.content_type)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["content_type"],
        message: "a purpose takes a picture only",
      });
    }
    if (body.node_id !== undefined || body.space_id !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["node_id"],
        message: "a picture uploaded for a purpose lands on no node",
      });
    }
  });

/** The browser tools whose results land in a group: the only ones that upload many files at once. */
const GROUPED_TOOLS = MINI_TOOLS.filter((spec) => spec.run.kind === "browser" && spec.groupOutputs === true);

/**
 * One browser tool's export of many files, each onto its own node of one
 * Space (inner#1303 §7). A cover or an avatar is one file and uses the single
 * form, so neither `studio_id` nor `purpose` is taken here.
 */
const uploadTicketBatchSchema = z
  .strictObject({
    project_id: z.string().uuid(),
    space_id: z.string().uuid(),
    source: z.literal("mini_tool"),
    tool_name: z.string().refine((id) => GROUPED_TOOLS.some((spec) => spec.id === id)),
    items: z
      .array(
        z.strictObject({
          filename: uploadTicketFields.shape.filename,
          content_type: uploadTicketFields.shape.content_type,
          size: uploadTicketFields.shape.size,
          client_hash: uploadTicketFields.shape.client_hash,
          node_id: z.string().uuid(),
        }),
      )
      .min(1)
      .max(Math.max(...GROUPED_TOOLS.map(mostOutputsOf))),
  })
  .superRefine((body, ctx) => {
    if (new Set(body.items.map((item) => item.node_id)).size !== body.items.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["items"], message: "each file lands on its own node" });
    }
  });

/**
 * The wire shape of an opened upload, a dedup hit or an upload that did not
 * open.
 * @param outcome - The answer, other than a refusal.
 * @returns What the browser reads.
 */
function ticketBody(outcome: Exclude<TicketOutcome, { kind: "refused" }>): Record<string, unknown> {
  if (outcome.kind === "openFailed") {
    // The grant and the row are already settled; the row is what the node
    // shows failed, and the browser keeps the File under it for a retry.
    return { openFailed: { reason: outcome.reason }, taskId: outcome.taskId };
  }
  return outcome.kind === "alreadyExists"
    ? {
        alreadyExists: true,
        // The row a cover or an avatar is then pointed at.
        assetId: outcome.assetId,
        // A 3D model's task row, opened already done (inner#1690).
        ...(outcome.taskId !== undefined && { taskId: outcome.taskId }),
        fileUrl: outcome.fileUrl,
        kind: outcome.assetKind,
        // The picture's size, read off it when it was stored (inner#1367).
        width: outcome.width,
        height: outcome.height,
        coverUrl: outcome.coverUrl,
        durationSeconds: outcome.durationSeconds,
        mimeType: outcome.mimeType,
        sizeBytes: outcome.sizeBytes,
      }
    : {
        uploadId: outcome.uploadId,
        token: outcome.token,
        storageKey: outcome.storageKey,
        uploadUrl: outcome.uploadUrl,
        kind: outcome.assetKind,
        partSize: outcome.partSize,
        totalParts: outcome.totalParts,
        // Which task row this upload is. The browser keys a failed upload's
        // File by it, so two uploads onto one node each keep their own (#186
        // §3.7.2). Absent on an upload with no node.
        taskId: outcome.taskId,
      };
}

/** An address with no node behind it: a document body's pending block. */
const ingestUrlSchema = z.object({
  url: userUrlSchema,
  project_id: z.string().uuid(),
  space_id: z.string().uuid(),
  /** The Document body block the fetched bytes land in, by its `uploadId` (breatic#1574). */
  upload_id: z.string().uuid(),
});

/**
 * `POST /assets/ingest-url` — fetch an address into a Document body block
 * (inner#1351 + inner#1390). The canvas lane's gates and job; the server
 * announces the ending to the block `upload_id` names and collab writes it
 * (breatic#1574).
 */
assets.post(
  "/ingest-url",
  requireAuth,
  // One window with the canvas lane: both start fetches through our Worker.
  rateLimitFor("ingest-url", "user"),
  validate("json", ingestUrlSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const { key } = await startUrlIngest({
      url: body.url,
      projectId: body.project_id,
      spaceId: body.space_id,
      documentUploadId: body.upload_id,
      userId: user.id,
      accountIdentity: c.get("accountIdentity"),
    });
    return c.json({ data: { storage_key: key } }, 201);
  },
);

/**
 * `POST /assets/upload-ticket` — opens the upload the browser sends its parts
 * to (design §4.1, inner#1595).
 *
 * It runs the whole gate — project access, the upload cap, the dedup pass, the
 * storage allowance — and then leaves behind the one row that survives until
 * the Worker reports back. The context the browser declares is
 * checked against this user's access before it lands on that row, so from the
 * report's point of view it is ours rather than the client's: the Worker knows
 * only what the ticket told it, and cannot be asked to prove any of it.
 */
assets.post(
  "/upload-ticket",
  requireAuth,
  rateLimitFor("upload-ticket", "user"),
  validate("json", z.union([uploadTicketSchema, uploadTicketBatchSchema])),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");

    // A batch answers every file in order, each an opened upload, a hit, a
    // refusal or an upload that did not open.
    if ("items" in body) {
      await projectService.assertAccess(body.project_id, user.id, "editor");
      const studioId = await assetService.resolveOwnerStudioId(body.project_id);
      const outcomes = await issueUploadTicketBatch(
        { userId: user.id, studioId, projectId: body.project_id, accountIdentity: c.get("accountIdentity") },
        { spaceId: body.space_id, toolName: body.tool_name },
        body.items,
      );
      return c.json({
        data: {
          items: outcomes.map((outcome) =>
            outcome.kind === "refused"
              ? { refused: { reason: outcome.reason, ...(outcome.reason === "storage" ? { full: outcome.full } : {}) } }
              : ticketBody(outcome),
          ),
        },
      });
    }

    // Upload is a write — edit-or-above can ask for a ticket. A project's
    // cover follows the cover rule (the studio admin may set it without being
    // on the project); a studio's own picture is its admin's to change; an
    // Agent's picture is its owner's, while they may still edit its project.
    let studioId: string;
    if (body.purpose === "conversation_avatar") {
      const projectId = await conversationService.avatarUploadProject(body.conversation_id, user.id);
      studioId = await assetService.resolveOwnerStudioId(projectId);
    } else if (body.project_id !== undefined) {
      if (body.purpose === "project_cover") await projectService.assertMayManage(body.project_id, user.id);
      else await projectService.assertAccess(body.project_id, user.id, "editor");
      studioId = await assetService.resolveOwnerStudioId(body.project_id);
    } else {
      await studioAuthService.assertStudioRole(user.id, body.studio_id, "admin");
      studioId = body.studio_id;
    }

    const outcome = await issueUploadTicket(
      { userId: user.id, studioId, projectId: body.project_id, accountIdentity: c.get("accountIdentity") },
      body,
      async () => {
        await assertStudioStorageAllowance(studioId, "upload", user.id);
        return null;
      },
    );
    if (outcome.kind === "refused") {
      return c.json({ error: { message: t("server.error.upload_too_large") } }, 413);
    }
    // An upload that did not open is still an answered request: the grant and
    // row were written and settled, and a retry asks for a new one.
    return c.json({ data: ticketBody(outcome) }, outcome.kind === "ticket" ? 201 : 200);
  },
);

// ── Transfer ticket (inner#1006) ────────────────────────────────────

/**
 * What the browser sends for a transfer ticket: the project the request is
 * for and the transfer file's whole size. Anything else it sends is ignored;
 * the type, the file name and the key are the server's.
 */
const transferTicketSchema = z.object({
  project_id: z.string().uuid(),
  size: z
    .number()
    .int()
    .positive()
    .refine((size) => size <= transferTicketMaxBytes(), "size is over the transfer cap"),
});

/**
 * `POST /assets/transfer-ticket` — the ticket for a request body too large
 * for the API (inner#1006): the browser writes it as a transfer file, sends
 * it to the ingest Worker like any upload, and then hands the route that
 * body was for a reference instead. Its own rate limit, so moving a big paste
 * never eats the media-upload allowance; the same editor check as the three
 * routes that take a reference.
 */
assets.post(
  "/transfer-ticket",
  requireAuth,
  rateLimitFor("transfer-ticket", "user"),
  validate("json", transferTicketSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    await projectService.assertAccess(body.project_id, user.id, "editor");
    const studioId = await assetService.resolveOwnerStudioId(body.project_id);
    const ticket = await issueTransferTicket({ userId: user.id, studioId, projectId: body.project_id, accountIdentity: c.get("accountIdentity") }, body.size);
    return c.json({ data: ticketBody(ticket) }, 201);
  },
);

// ── Finishing an upload (#206) ──────────────────────────────────────

/** The upload a token was signed for, as the Worker signed it. */
type UploadSession = NonNullable<Awaited<ReturnType<typeof verifySessionToken>>>;

/**
 * Admit a request whose upload token was signed for the upload in its path,
 * and hand the signed session on. This continues the original accepted work;
 * a subsequently ended login cannot enlarge or revoke its signed scope.
 * The limiter counts the original grant's user, independently of any cookie.
 */
const requireUploadSession = createMiddleware<{ Variables: { uploadSession: UploadSession; user: { id: string } } }>(async (c, next) => {
  const session = await verifySessionToken(c.req.header("x-upload-token") ?? "", env.INGEST_SHARED_SECRET, Date.now());
  if (session === null || session.uploadId !== c.req.param("uploadId")) {
    return c.json({ error: { code: 401, message: t("server.auth.not_authenticated") } }, 401);
  }
  const grant = await uploadGrantRepo.findGrantByKey(session.storageKey);
  if (grant === null || grant.voidedAt !== null) {
    return c.json({ error: { message: t("server.error.not_found") } }, 404);
  }
  // Only the limiter's principal is needed; this credential grants no profile
  // access and cannot open a new upload or change its original destination.
  c.set("user", { id: grant.userId });
  c.set("uploadSession", session);
  await next();
});

/**
 * `POST /assets/uploads/{uploadId}/complete` — the browser handing back what
 * it holds, so this server can finish the upload for it (design §3.1).
 *
 * The browser cannot finish one itself: the Worker asks for the shared secret,
 * which only our own servers hold. What it hands over is the upload id, the
 * token every part's answer gave it, and R2's receipt for each part — the
 * whole of what one upload needs remembered, since the Worker remembers
 * nothing between requests.
 *
 * The key is never in the body. Everything past this point is indexed by it
 * and decides consequences off the grant row rather than off who is asking, so
 * it is read out of the signature the Worker put on that token.
 */
assets.post(
  "/uploads/:uploadId/complete",
  requireUploadSession,
  rateLimitForAll([{ action: "upload-complete", keyBy: { userAndParam: "uploadId" } }, { action: "upload-complete-user", keyBy: "user" }]),
  validate(
    "json",
    z.object({
      parts: z
        .array(
          z.object({
            partNumber: z.number().int().positive(),
            etag: z.string().min(1).max(200),
          }),
        )
        .min(1),
    }),
  ),
  async (c) => {
    const session = c.get("uploadSession");
    const { storageKey, uploadId } = session;

    // How many parts this upload has is signed into the token, so a list of
    // the wrong length is answered here rather than after a round trip. The
    // Worker judges the list again on its own account.
    const parts = c.req.valid("json").parts;
    if (parts.length !== session.totalParts) {
      return c.json(
        { error: { message: t("server.error.validation") } },
        400,
      );
    }

    // Before the Worker is asked to assemble, because what this stops is a
    // write: a ticket still inside its window opening a second upload over a
    // key the ledger already describes, and completing that one overwrites the
    // object other members of the studio are pointed at by dedup.
    const claim = await ingestReportService.claimFinalize({
      storageKey,
      uploadId,
    });
    if (!claim.granted) {
      logger.info({ key: storageKey, reason: claim.reason }, "upload_finalize_refused");
      return claim.reason === "no_grant"
        ? c.json({ error: { message: t("server.error.not_found") } }, 404)
        : c.json({ error: { message: t("server.error.conflict") } }, 409);
    }

    // Finishing lasts as long as the Worker takes, bounded by the upload's two
    // hours, so it runs as a job and the browser learns the ending from the
    // `upload:ended` message (the Studio page from its one poll; inner#1367
    // §4.2a, #1580), or, for a Document body block, from
    // collab writing it into the block (breatic#1574). The key is the job id: a browser that
    // did not hear 202 sends this again, and a job with that id already queued
    // or kept takes no second one.
    try {
      await uploadFinishQueue.add(
        "finish",
        {
          storageKey,
          uploadId,
          token: c.req.header("x-upload-token") ?? "",
          parts,
          deadlineAt: await uploadDeadlineByKey(storageKey),
          run: uploadFinishService.uploadFinishRun(storageKey, claim.assetSource),
        } satisfies UploadFinishJob,
        { ...defaultJobOpts(), jobId: storageKey },
      );
    } catch (err) {
      logger.error({ err, key: storageKey }, "upload_finish_enqueue_failed");
      noteIngestSideEffects(
        storageKey,
        await ingestReportService.applyIngestReport({
          storageKey,
          outcome: "aborted",
          reason: INGEST_NOT_STARTED,
        }),
      );
      return c.json({ error: { message: t("server.error.internal") } }, 502);
    }
    // A Space placeholder shows every member the wait; its ending arrives with the finish, so losing this only costs
    // that display (breatic#1574, inner#1709).
    const spaceTarget = spaceUploadTargetOf(claim);
    try {
      if (spaceTarget !== null) await announceSpaceUploadProcessing(spaceTarget);
    } catch (err) {
      logger.error({ err, key: storageKey }, "space_upload_processing_publish_failed");
    }
    return c.json({ data: { storageKey } }, 202);
  },
);

const deletedSchema = z.object({
  project_id: z.string().uuid(),
  entries: z
    .array(
      z.object({
        // Capped so a flood loop cannot bloat the append-only feed
        // table with multi-KB payloads (2048 comfortably fits any
        // real asset URL).
        file_url: z.string().url().max(2048),
        kind: z.string().min(1).max(32),
        node_id: z.string().min(1).max(128).optional(),
        space_id: z.string().uuid().optional(),
      }),
    )
    .min(1)
    .max(100),
});

assets.post(
  "/deleted",
  requireAuth,
  rateLimitFor("asset-report", "user"),
  validate("json", deletedSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");

    await projectService.assertAccess(body.project_id, user.id, "editor");

    await accountActivityRepo.recordActivity({ userId: user.id, projectId: body.project_id, kind: "project_action" });

    // Report-only (no verification): deleting a node is a client-side
    // Yjs operation the collab write-authz already gates; this records
    // the audit trail. Batch = one report per multi-node delete.
    for (const entry of body.entries) {
      await recordProjectActivity({
        projectId: body.project_id,
        actorUserId: user.id,
        type: "asset:deleted",
        spaceId: entry.space_id ?? null,
        nodeId: entry.node_id ?? null,
        payload: { fileUrl: entry.file_url, kind: entry.kind },
      });
    }

    return c.json({ data: { ok: true, recorded: body.entries.length } });
  },
);

export { assets as assetsRoute };
