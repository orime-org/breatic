// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { Hono } from "hono";
import { z } from "zod";
import { ConflictError, createQueue, currentConsent, defaultJobOpts, GenerationPausedError, logger, validate } from "@breatic/core";
import { miniToolAnalysisService, type MiniToolAnalysisJob } from "@breatic/domain";
import { MINI_TOOL_ANALYSIS_JOB, miniToolAnalysisRequestSchema } from "@breatic/shared/mini-tools";
import { requireAuth, type AuthVariables } from "@server/middleware/auth.js";
import { rateLimitFor } from "@server/middleware/rate-limit.js";
import { runOnce } from "@server/middleware/run-once.js";
import { idempotencyKeyHeaderSchema } from "@server/routes/schemas.js";
import { explainHoldRefusal, reserveForRunIn } from "@server/modules";
import { startRowedRun } from "@server/modules/task/generation-task.js";

const analyses = new Hono<{ Variables: AuthVariables }>();
const tasksQueue = createQueue("tasks");
analyses.use("*", requireAuth);

/** The tool that asks for each analysis kind, which its host task row names (inner#2048 execution design §12.3). */
const TOOL_OF_KIND = { people: "video.lip-sync", tracked_mask: "video.erase", scene_cuts: "video.split" } as const;

/**
 * Quote an analysis with the admission's own checks, keys and price, writing nothing (inner#2048 execution design §12.4).
 * @param c - Hono context with the request the press would send.
 * @returns `200` with `{ credits, ownKey }`.
 * @throws {AppError} The refusal admission would give the same body.
 */
analyses.post(
  "/quote",
  rateLimitFor("mini_tool_quote", "user"),
  validate("json", miniToolAnalysisRequestSchema),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    try {
      return c.json({ data: await miniToolAnalysisService.quote(body, user.id) }, 200);
    } catch (err) {
      logger.error({ err, ctx: { userId: user.id, projectId: body.projectId, spaceId: body.spaceId, analysisRunId: body.analysisRunId, kind: body.kind } }, "mini_tool_analysis_quote_failed");
      throw err;
    }
  },
);

analyses.post(
  "/",
  rateLimitFor("mini_tool", "user"),
  validate("header", idempotencyKeyHeaderSchema),
  validate("json", miniToolAnalysisRequestSchema),
  runOnce("mini-tool"),
  async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    try {
      const record = await miniToolAnalysisService.accept(body, user.id, async (accepted) => {
        const job: MiniToolAnalysisJob = {
          taskId: body.analysisRunId, userId: user.id, projectId: body.projectId,
          spaceId: body.spaceId, hostNodeId: body.hostNodeId, source: "mini_tool",
          sourceKey: accepted.params.sourceKey, params: accepted.params,
          analyticsConsent: currentConsent(),
        };
        return startRowedRun({
          taskId: job.taskId, projectId: job.projectId, spaceId: job.spaceId,
          nodeIds: [job.hostNodeId], userId: job.userId, action: "mini_tool",
          label: TOOL_OF_KIND[body.kind],
          enqueue: () => tasksQueue.add(MINI_TOOL_ANALYSIS_JOB, job, { ...defaultJobOpts(), jobId: job.taskId }),
          settleFailure: async (reason) => {
            const record = await miniToolAnalysisService.failMiniToolAnalysisAdmission(job.taskId, { code: reason });
            return record.status === "completed" ? "completed" : "failed";
          },
          logTag: "mini_tool_analysis", logContext: { kind: body.kind },
        });
      }, (taskId, credits, tx) => reserveForRunIn(tx, body.projectId, user.id, taskId, credits), c.get("accountIdentity").accessVersion);
      return c.json({ data: record }, 201);
    } catch (thrown) {
      // A paused deployment's refusal is intended and answered as it is (inner#2522).
      if (thrown instanceof GenerationPausedError) throw thrown;
      const err = await explainHoldRefusal(thrown);
      logger.error({
        err,
        ctx: {
          userId: user.id, projectId: body.projectId, spaceId: body.spaceId,
          hostNodeId: body.hostNodeId, analysisRunId: body.analysisRunId, kind: body.kind,
        },
      }, err instanceof ConflictError ? "mini_tool_analysis_identity_conflict" : "mini_tool_analysis_admission_failed");
      throw err;
    }
  },
);

analyses.get("/:id", validate("param", z.object({ id: z.string().uuid() })), async (c) => {
  const record = await miniToolAnalysisService.get(c.req.valid("param").id, c.get("user").id);
  return c.json({ data: record });
});

export { analyses as miniToolAnalysesRoute };
