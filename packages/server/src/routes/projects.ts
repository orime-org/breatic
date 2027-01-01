// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Project routes — CRUD, duplicate, and membership-aware reads.
 *
 * v10 schema: ownership lives in `project_members`. Reads / mutations
 * are gated by the `requireRole` middleware (defined in
 * `middleware/role.ts`), which translates "this caller cannot do this"
 * into a 403 — never a 404, to avoid leaking project existence.
 *
 * The legacy `PUT /:id/canvas` snapshot endpoint is gone (v10 spec
 * §13.2): live canvas state lives in Yjs `project-{id}/canvas-{sid}`
 * docs, persisted by the collab service.
 */

import { projectVisitRequestSchema, creditAmountFormatQuerySchema } from "@breatic/shared";

import { Hono } from "hono";
import { frontendOriginFor, validate, getSceneConfig, projectAuthService, AppError, logger, NotFoundError } from "@breatic/core";
import { runOnce } from "@server/middleware/run-once.js";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { z } from "zod";
import { idempotencyKeyHeaderSchema, projectCreateSchema, usageQuerySchema } from "@server/routes/schemas.js";
import { requireAuth } from "@server/middleware/auth.js";
import type { AuthVariables } from "@server/middleware/auth.js";
import { requireRoleOnParam } from "@server/middleware/role.js";
import {
  creditViewService,
  projectMembersService,
  projectService,
  recentService,
} from "@server/modules";
import * as usageService from "@server/modules/usage/usage.service.js";
import * as projectTransferService from "@server/modules/project/projectTransfer.service.js";
import { projectNameSchema, t } from "@breatic/shared";
import type { ProjectDetail, SceneControlsConfig } from "@breatic/shared";

const projects = new Hono<{ Variables: AuthVariables }>();

projects.use(requireAuth);

/**
 * `GET /projects/:id/three-d/config` — scene controls configuration for a Viewer.
 * @returns The configured scene controls, model import budgets, capture and director parameters, the same for every Project.
 */
projects.get(
  "/:id/three-d/config",
  validate("param", z.object({ id: z.string().uuid() })),
  requireRoleOnParam("id", "viewer"),
  (c) => {
    const config = getSceneConfig();
    const limits = config.import;
    const data: SceneControlsConfig = {
      scaleSensitivity: config.scale_sensitivity,
      import: {
        maxInputBytes: limits.max_input_bytes,
        maxExpandedBytes: limits.max_expanded_bytes,
        maxArtifactBytes: limits.max_artifact_bytes,
        maxFiles: limits.max_files,
        maxEntryJsonBytes: limits.max_entry_json_bytes,
        decoderWorkerLimit: limits.decoder_worker_limit,
        maxTextureEdge: limits.max_texture_edge,
        maxTextureBytes: limits.max_texture_bytes,
        maxPictureHeaderBytes: limits.max_picture_header_bytes,
      },
      progressPublishMs: limits.progress_publish_ms,
      capture: {
        longEdgePx: config.capture.long_edge_px,
        minFramePx: config.capture.min_frame_px,
        canvasSyncTimeoutMs: config.capture.canvas_sync_timeout_ms,
      },
      modelScriptTimeoutMs: config.model_script.timeout_ms,
      director: {
        monitorRefreshMs: config.director.monitor_refresh_ms,
        maxLights: config.director.max_lights,
        wheelCommitMs: config.director.wheel_commit_ms,
        shadowMapPx: config.director.shadow_map_px,
        pointShadowMapPx: config.director.point_shadow_map_px,
        shadowGroundReach: config.director.shadow_ground_reach,
        shadowBias: config.director.shadow_bias,
        shadowNormalBias: config.director.shadow_normal_bias,
        pointShadowBias: config.director.point_shadow_bias,
        pointShadowNormalBias: config.director.point_shadow_normal_bias,
      },
    };
    return c.json({ data });
  },
);

/**
 * `POST /projects` — create a new project in the studio named by `studioId`.
 *
 * The service gate checks the caller's role on that studio (admin / maintainer)
 * and inserts the owner row in `project_members` inside the same transaction
 * as the projects insert. `spaceType` is stored on the project; collab seeds
 * the first space of that type on first open (B.2).
 * @returns `201` with `{ data: ProjectEntity & { isFirst } }`; `isFirst` says
 *   this is the first project the caller ever created
 */
projects.post(
  "/",
  rateLimitFor("project-create", "user"),
  validate("header", idempotencyKeyHeaderSchema),
  validate("json", projectCreateSchema),
  runOnce("project"),
  async (c) => {
  const user = c.get("user");
  const { studioId, name, slug, spaceType, description } = c.req.valid("json");
  const project = await projectService.create(
    user.id,
    studioId,
    name,
    slug,
    spaceType,
    description,
  );
  return c.json({ data: project }, 201);
});

/** Transfer-owner request body (#1611). */
const transferOwnerSchema = z.object({ toUserId: z.string().uuid() });

/**
 * `POST /projects/:id/transfer-owner` — the project owner asks a non-guest
 * studio member to take over as owner (step 1 of the two-step handshake, #1611).
 * Owner-gated; drops an actionable `project.transfer_request` notification
 * (confirm/cancel, expiring with the decision window) in the recipient's
 * inbox. No role change yet — that lands when the recipient confirms via the
 * notification action endpoint.
 * @returns `201` with `{ data: { ok: true } }`; `403` not the owner / personal
 *   studio, `404` project / recipient not found, `422` recipient is the owner
 *   or a guest
 */
projects.post(
  "/:id/transfer-owner",
  requireRoleOnParam("id", "owner"),
  validate("json", transferOwnerSchema),
  async (c) => {
    const user = c.get("user");
    const id = c.req.param("id");
    const { toUserId } = c.req.valid("json");
    // The service sends the best-effort transfer email itself (needs the recipient
    // + profile repos); the route only forwards the request Origin for the link.
    await projectTransferService.requestProjectTransfer(
      id,
      user.id,
      toUserId,
      await frontendOriginFor(c.req.header("Origin")),
    );
    return c.json({ data: { ok: true } }, 201);
  },
);

/**
 * `GET /projects/:id/transfer` — the project's outstanding ownership offer, or
 * null.
 *
 * Owner-gated because it is the owner's own "transfer pending · withdraw"
 * surface; the recipient sees the same offer in their bell.
 * @returns `200` with `{ data: { id, fromUserId, toUserId, expiresAt } | null }`
 */
projects.get(
  "/:id/transfer",
  validate("param", z.object({ id: z.string().uuid() })),
  requireRoleOnParam("id", "owner"),
  async (c) => {
    const live = await projectTransferService.findLiveProjectTransfer(
      c.req.param("id"),
    );
    return c.json({
      data: live ? { ...live, expiresAt: live.expiresAt.toISOString() } : null,
    });
  },
);

/**
 * `DELETE /projects/:id/transfer/:transferId` — the CURRENT owner withdraws an
 * outstanding offer, freeing the project's slot at once.
 *
 * Withdrawal belongs to whoever owns the project now, not to whoever sent the
 * offer: after a transfer the former owner is gone, and a second unanswered
 * offer would block ownership for a week with the only key held by someone who
 * has left. The service matches the offer against this project, so an id from
 * elsewhere answers 404.
 * @returns `200` with `{ data: { ok: true } }`; `404` no live offer matches
 */
projects.delete(
  "/:id/transfer/:transferId",
  // Registered BEFORE the role middleware, so a malformed `:id` or
  // `:transferId` is answered as a malformed request before any lookup.
  validate(
    "param",
    z.object({ id: z.string().uuid(), transferId: z.string().uuid() }),
  ),
  requireRoleOnParam("id", "owner"),
  async (c) => {
    await projectTransferService.withdrawProjectTransfer(
      c.req.param("transferId"),
      c.req.param("id"),
      c.get("user").id,
    );
    return c.json({ data: { ok: true } });
  },
);

/**
 * `DELETE /projects/:id/membership` — leave a project of one's own accord.
 * Any member may call it; the owner is refused until they hand the project
 * over, and an archived project keeps its members.
 *
 * The path is `/membership` because `/members/:userId` is the owner's
 * removal route, and its owner gate would turn away exactly the members this
 * route is for.
 * @returns `200` with `{ data: { ok: true } }`; `403` not a member, `409` the
 *   owner or an archived project
 */
projects.delete("/:id/membership", requireRoleOnParam("id", "viewer"), async (c) => {
  await projectMembersService.leave(c.req.param("id"), c.get("user").id);
  return c.json({ data: { ok: true } });
});

/**
 * `GET /projects/:id` — read a project plus the caller's role (the
 * project-open path).
 *
 * NOT behind `requireRoleOnParam`: `projectService.loadForViewer` tells a
 * studio member who is not on the project (`403`, answered by the client with
 * the join dialog) apart from everyone else without access (`404`, never
 * leaking project existence). v10 §7.2.6.
 * @returns `200` with `{ data: ProjectDetail }`
 */
projects.get("/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  // A malformed resource key cannot identify a project; never send it to a UUID column.
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError(t("server.error.not_found"));
  const { project, studioSlug, myRole, canManageMeta, canRestore, canLeave, canViewUsage } = await projectService.loadForViewer(id, user.id);
  const detail: ProjectDetail = {
    id: project.id,
    studioId: project.studioId,
    studioSlug,
    createdByUserId: project.createdByUserId,
    name: project.name,
    description: project.description,
    thumbnailUrl: project.thumbnailUrl,
    myRole,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    deletedAt: project.deletedAt,
    archivedAt: project.archivedAt,
    canManageMeta,
    canRestore,
    canLeave,
    canViewUsage,
    copying: project.copying,
  };
  return c.json({ data: detail });
});

/**
 * `GET /projects/:id/credits` — what the studio owning this project can
 * spend, for the top bar.
 *
 * Its own endpoint, and its own gate. The studio's credits page is the
 * admin's alone, while this figure is shown to everyone working in the
 * project: they spend this pool when they generate, so they get to see how
 * much of it is left. Below zero when the studio owes.
 *
 * Separate from `GET /:id` because the two change at different rates — this
 * moves with every generation, the project's name and role do not — so the
 * client refreshes it without refetching the project.
 * @returns `200` with `{ data: { spendable, held, available } }`; `404` when the
 *   caller cannot reach this project, which never leaks its existence
 */
projects.get("/:id/credits", validate("query", creditAmountFormatQuerySchema), async (c) => {
  const user = c.get("user");
  const projectId = c.req.param("id");
  await projectService.assertAccess(projectId, user.id);
  return c.json({ data: await creditViewService.getProjectCredits(projectId) });
});

/**
 * The project whose usage is asked for.
 * @param id - The id in the path, which may be anything.
 * @param userId - Who asks.
 * @returns The project.
 * @throws {NotFoundError} When there is no such project, or they cannot see it.
 * @throws {ForbiddenError} When they can see it but not what it used.
 */
async function projectWithUsage(id: string, userId: string): ReturnType<typeof projectService.assertMayViewUsage> {
  if (!z.string().uuid().safeParse(id).success) throw new NotFoundError(t("server.error.not_found"));
  return projectService.assertMayViewUsage(id, userId);
}

/**
 * `GET /projects/:id/usage/storage` — what this project stores. For the
 * studio's admin and the project's owner, archived or not.
 * @returns `200` with `{ data: ProjectStorageView }`; `403` for anyone else who
 *   can see it exists, `404` for everyone who cannot
 */
projects.get("/:id/usage/storage", async (c) => {
  const project = await projectWithUsage(c.req.param("id"), c.get("user").id);
  return c.json({ data: await usageService.getProjectStorage(project.id) });
});

/**
 * `GET /projects/:id/usage/credits` — what this project consumed over a range,
 * in all and per person, for the same people.
 * @returns `200` with `{ data: ProjectCreditUsageView }`; `403` and `404` as
 *   its storage, `422` for a range not offered
 */
projects.get("/:id/usage/credits", validate("query", usageQuerySchema), async (c) => {
  const project = await projectWithUsage(c.req.param("id"), c.get("user").id);
  const { range, time_zone: timeZone } = c.req.valid("query");
  return c.json({ data: await usageService.getProjectCreditUsage(project, range, timeZone) });
});

/**
 * `POST /projects/:id/opened` confirms this account's Project entry receipt.
 *
 * First admission checks current viewer access in the service and records the
 * activity and Recent timestamp together. A stable visit UUID returns its
 * original account/Project receipt on replay, preserving the Recent order.
 * @returns `200` with `ok` and the original visit receipt; `404` when first
 *   admission cannot access the Project.
 */
projects.post("/:id/opened", validate("json", projectVisitRequestSchema), async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const { visit_id } = c.req.valid("json");
  try {
    const receipt = await recentService.recordOpen(id, user.id, visit_id);
    return c.json({ data: { ok: true as const, ...receipt } });
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err: err instanceof Error && err.cause instanceof Error ? err.cause : err,
      ctx: { operation: "record_project_visit", userId: user.id, projectId: id, visitId: visit_id } }, "Project visit admission failed");
    throw err;
  }
});

/**
 * `GET /projects/:id/opened/:visitId` — look up this account's original visit.
 * @returns A minimal recorded receipt or an unconfirmed binding, never Project data.
 * @throws {ValidationError} When either route identity is malformed.
 */
projects.get("/:id/opened/:visitId", validate("param", z.object({ id: z.uuid(), visitId: z.uuid() })), async (c) => {
  const { id, visitId } = c.req.valid("param");
  return c.json({ data: await recentService.lookupOpen(id, c.get("user").id, visitId) });
});

/**
 * `POST /projects/:id/archive` — archive a project.
 *
 * Studio admin only, whether or not they are on the project, so the gate is in
 * the service (it reads the studio role), not `requireRoleOnParam`.
 * @returns `200` with `{ data: { ok: true } }`
 */
projects.post(
  "/:id/archive",
  validate("param", z.object({ id: z.string().uuid() })),
  async (c) => {
    await projectService.archive(c.req.valid("param").id, c.get("user").id);
    return c.json({ data: { ok: true } });
  },
);

/**
 * `POST /projects/:id/restore` — restore an archived project.
 *
 * Studio admin only; see `/archive`.
 * @returns `200` with `{ data: { ok: true } }`
 */
projects.post(
  "/:id/restore",
  validate("param", z.object({ id: z.string().uuid() })),
  async (c) => {
    await projectService.restore(c.req.valid("param").id, c.get("user").id);
    return c.json({ data: { ok: true } });
  },
);

/** Body schema for `PATCH /projects/:id` — any subset of the mutable fields. */
const projectUpdateSchema = z
  .object({
    name: projectNameSchema.optional(),
    description: z.string().max(2000).nullable().optional(),
  })
  .refine(
    (v) => Object.keys(v).length > 0,
    { message: "At least one field must be provided" },
  );

/**
 * `PATCH /projects/:id` — partial update of name / description.
 *
 * PATCH semantic = client sends only fields to change (per the
 * access-permission design D1; aligns with `members.patch` precedent).
 * Gated in the service by `assertMayManage`: the studio's admin or the
 * project's owner; refused on an archived project.
 * @returns `200` with `{ data: ProjectEntity }`
 */
projects.patch(
  "/:id",
  validate("param", z.object({ id: z.string().uuid() })),
  validate("json", projectUpdateSchema),
  async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const updated = await projectService.update(id, user.id, {
      name: body.name,
      description: body.description,
    });
    return c.json({ data: updated });
  },
);

/**
 * `POST /projects/:id/duplicate` — fork a project into a new one.
 *
 * Gated in the service by `assertMayManage`: the studio's admin or the
 * project's owner, and the project must be live. The duplicate's only member is the caller, as
 * its owner; the source's members are not copied.
 * @returns `201` with `{ data: ProjectEntity }` — the NEW project
 */
projects.post(
  "/:id/duplicate",
  validate("param", z.object({ id: z.string().uuid() })),
  async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const copy = await projectService.duplicate(id, user.id);
    return c.json({ data: copy }, 201);
  },
);


// `projectAuthService` and `NotFoundError` / `t` are imported above
// because future route additions on this surface will use them; if
// nothing references them after a refactor, remove during cleanup.
void projectAuthService;
void NotFoundError;
void t;

export { projects as projectsRoute };
