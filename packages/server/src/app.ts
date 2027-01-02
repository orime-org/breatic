// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Hono application factory.
 *
 * Registers middleware and routes. This module is separated from
 * the HTTP server (`index.ts`) to enable testing with Hono's
 * built-in test client.
 */

import { Hono } from "hono";
import { corsMiddleware } from "@server/middleware/cors.js";
import { localeMiddleware } from "@server/middleware/i18n.js";
import { analyticsConsentMiddleware } from "@server/middleware/analytics-consent.js";
import { requestRegionMiddleware } from "@server/middleware/request-region.js";
import { loggerMiddleware } from "@server/middleware/logger.js";
import { metricsMiddleware } from "@server/infra/metrics.js";
import { requestBodyLimit } from "@server/middleware/request-body-limit.js";
import { errorHandler } from "@server/middleware/error-handler.js";
import { authRoute } from "@server/routes/auth.js";
import { chatRoute } from "@server/routes/chat.js";
import { localAgentRoute } from "@server/routes/local-agent.js";
import { canvasRoute } from "@server/routes/canvas.js";
import { documentsRoute } from "@server/routes/documents.js";
import { miniToolsRoute } from "@server/routes/mini-tools.js";
import { miniToolAnalysesRoute } from "@server/routes/mini-tool-analyses.js";
import { projectsRoute } from "@server/routes/projects.js";
import { projectJoinRequestsRoute } from "@server/routes/project-join-requests.js";
import { tasksRoute } from "@server/routes/tasks.js";
import { paymentRoute } from "@server/routes/payment.js";
import creditsRoute from "@server/routes/credits.js";
import { textToolsRoute } from "@server/routes/text-tools.js";
import { modelsRoute } from "@server/routes/models.js";
import { assetsRoute } from "@server/routes/assets.js";
import { videoPresentationRoute } from "@server/routes/video-presentation.js";
import { accountRoute } from "@server/routes/account.js";
import { byokRoute, keyPlanRoute } from "@server/routes/byok.js";
import { subscriptionRoute } from "@server/routes/subscription.js";
import { referralRoute } from "@server/routes/referral.js";
import { activitiesRoute } from "@server/routes/activities.js";
import { projectAssetsRoute } from "@server/routes/project-assets.js";
import { threeDTasksRoute } from "@server/routes/three-d-tasks.js";
import { timelineRoute } from "@server/routes/timeline.js";
import { membersRoute } from "@server/routes/members.js";
import { usersRoute } from "@server/routes/users.js";
import { studiosRoute, studioRoute } from "@server/routes/studios.js";
import { studioPageRoute } from "@server/routes/studio-page.js";
import { tierLimitsRoute } from "@server/routes/tier-limits.js";
import { decisionsRoute } from "@server/routes/decisions.js";
import { projectInvitesRoute } from "@server/routes/project-invitations.js";
import { notificationsRoute } from "@server/routes/notifications.js";
import {
  projectRoleUpgradeRequestsRoute,
  roleUpgradeRequestWithdrawRoute,
} from "@server/routes/role-upgrade-requests.js";
import { annotationNoticesRoute } from "@server/routes/annotation-notices.js";

/**
 * Create and configure the Hono application.
 * @returns Configured Hono app instance
 */
export function createApp(): Hono {
  const app = new Hono();

  // ── Middleware ─────────────────────────────────
  app.use("*", corsMiddleware);
  // Locale must wrap BEFORE the route handlers so service-layer
  // `t("server.…")` calls inside them see the per-request locale.
  // It also runs before `onError` so error responses honour the
  // caller's language.
  app.use("*", localeMiddleware);
  // Consent wraps the handlers for the same reason: services that send
  // analytics events read it from the request context.
  app.use("*", analyticsConsentMiddleware);
  // Admission refuses relaxed moderation pressed from mainland China (inner#2429).
  app.use("*", requestRegionMiddleware);
  app.use("*", loggerMiddleware);
  app.use("*", metricsMiddleware);
  // Before every route, signed-in or not: a body past the limit is refused
  // before anything reads it (inner#1006). After locale for the refusal's
  // language, after the logger so a refusal still has its request line.
  app.use("*", requestBodyLimit);
  app.onError(errorHandler);

  // ── Routes ────────────────────────────────────
  // Health is exposed on a separate http server (port 3001 /healthz)
  // started in `index.ts`, not on the hono main port, so probe
  // traffic stays isolated and LB per-port failure semantics stay
  // clean. See `packages/server/src/index.ts` `startHealthServer`.
  app.route("/api/v1/auth", authRoute);
  app.route("/api/v1/chat", chatRoute);
  app.route("/api/v1/local-agent", localAgentRoute);
  app.route("/api/v1/canvas", canvasRoute);
  app.route("/api/v1/mini-tools/analyses", miniToolAnalysesRoute);
  app.route("/api/v1/documents", documentsRoute);
  app.route("/api/v1/mini-tools", miniToolsRoute);
  app.route("/api/v1/mini-tools/text", textToolsRoute);
  app.route("/api/v1/projects", projectsRoute);
  app.route("/api/v1/projects/:projectId/assets/video-presentation", videoPresentationRoute);
  app.route("/api/v1/projects/:pid/members", membersRoute);
  app.route("/api/v1/projects/:pid/invitations", projectInvitesRoute);
  app.route("/api/v1/projects/:pid/join-requests", projectJoinRequestsRoute);
  app.route("/api/v1/users/me/notifications", notificationsRoute);
  app.route(
    "/api/v1/projects/:pid/role-upgrade-requests",
    projectRoleUpgradeRequestsRoute,
  );
  app.route(
    "/api/v1/role-upgrade-requests",
    roleUpgradeRequestWithdrawRoute,
  );
  app.route("/api/v1/projects/:pid/annotation-notices", annotationNoticesRoute);
  // Spaces route removed 2026-05-23 (ADR yjs-collab-only-write-authz):
  // Space lifecycle (create / delete / lock / restore) now routes via
  // collab stateless RPC; the server no longer owns the write path.
  app.route("/api/v1/users", usersRoute);
  app.route("/api/v1/decisions", decisionsRoute);
  app.route("/api/v1/studios", studiosRoute);
  app.route("/api/v1/studio", studioRoute);
  app.route("/api/v1/studio-page", studioPageRoute);
  app.route("/api/v1/tier-limits", tierLimitsRoute);
  app.route("/api/v1/tasks", tasksRoute);
  app.route("/api/v1/payment", paymentRoute);
  app.route("/api/v1/credits", creditsRoute);
  app.route("/api/v1/models", modelsRoute);
  app.route("/api/v1/assets", assetsRoute);
  app.route("/api/v1/account/subscription", subscriptionRoute);
  app.route("/api/v1/account/referral", referralRoute);
  app.route("/api/v1/account/byok", byokRoute);
  app.route("/api/v1/account", accountRoute);
  app.route("/api/v1/projects", activitiesRoute);
  app.route("/api/v1/projects", projectAssetsRoute);
  app.route("/api/v1/projects", threeDTasksRoute);
  app.route("/api/v1/projects", keyPlanRoute);
  app.route("/api/v1/timeline", timelineRoute);

  return app;
}
