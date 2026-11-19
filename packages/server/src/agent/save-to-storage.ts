// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The agent's save, as one turn runs it (inner#1315; #1532 design 4.6).
 *
 * The same gates the canvas paste of a link goes through, in its order --
 * rate, access, storage -- and then the pull: an ft_ instance on the ingest
 * Worker, waited for on the process inbox, whose `fetch_finished` message is
 * registered here. Each refusal is handed to the tool as the kind it tells the
 * model about. The rate-limit and link refusals are logged here, where the
 * turn's project and user are known; the storage gate logs its own, and an
 * access refusal is not logged.
 */

import { AppError, checkRateLimit, env, getRedis, logger } from "@breatic/core";
import {
  backendUploadService,
  isUserLinkFault,
  SaveRefused,
  settleMeasuredUpload,
  urlIngestFailureLevel,
  type CompletionWaits,
  type MeasuredUpload,
  type SaveToStorage,
  type UploadFinishResult,
} from "@breatic/domain";
import {
  completionMessageSchema,
  readWorkflowInstanceAtIngest,
  restartWorkflowInstanceAtIngest,
  workflowInstanceId,
  type CompletionMessage,
} from "@breatic/shared";
import { awaitRemoteWork, STILL_RUNNING, type WorkAnswer } from "@server/agent/await-remote-work.js";
import { getRateLimit } from "@server/config/rate-limits.js";
import { noteIngestSideEffects } from "@server/modules/asset/ingest-side-effects.js";
import { assertStorageAllowance } from "@server/modules/asset/storageQuota.service.js";
import { assertAccess } from "@server/modules/project/project.service.js";

/** The throttle a link pasted on the canvas counts against, shared with it. */
const THROTTLE = "ingest-url";

/** The status the storage gate refuses with. */
const INSUFFICIENT_STORAGE = 507;

/**
 * Turn a gate's refusal into the kind the tool reads, or leave it as it is.
 * @param err - What the gate threw.
 * @returns The refusal, or the error unchanged when no gate refused.
 * @throws {never} Never.
 */
function asRefusal(err: unknown): unknown {
  if (!(err instanceof AppError)) return err;
  if (err.statusCode === INSUFFICIENT_STORAGE) return new SaveRefused("storage_full");
  if (err.statusCode === 403 || err.statusCode === 404) return new SaveRefused("no_access");
  return err;
}

/** What a saved picture answers the tool. */
type Saved = Awaited<ReturnType<SaveToStorage>>;

/**
 * What a `fetch_finished` message or ft_ output says, as registration takes it.
 * @param message - The parsed message.
 * @param raw - The body as it came, whose report is registered as the Worker wrote it.
 * @returns The conclusion.
 */
function measuredOf(message: CompletionMessage, raw: Record<string, unknown>): MeasuredUpload {
  return {
    storageKey: message.objectId,
    status: message.status === "done" || message.status === "refused" ? message.status : "failed",
    ...(raw.report !== undefined && { report: raw.report as MeasuredUpload["report"] }),
    ...(message.reason !== undefined && { reason: message.reason }),
  };
}

/**
 * The save one turn hands its tool: bound to the project and the user.
 * @param who - The turn's project, user and process inbox.
 * @param who.projectId - The project the picture is charged to.
 * @param who.userId - Who is saving it.
 * @param who.waits - The process inbox the pull's message comes to.
 * @returns The save.
 * @throws {never} Never; the save it returns throws.
 */
export function saveToStorageFor({ projectId, userId, waits }: { projectId: string; userId: string; waits: CompletionWaits }): SaveToStorage {
  return async (url, signal) => {
    const { max, windowSeconds } = getRateLimit(THROTTLE);
    const verdict = await checkRateLimit(getRedis(), [{ key: `${THROTTLE}:${userId}`, max, windowSeconds }]);
    if (!verdict.allowed) {
      logger.warn({ action: THROTTLE, key: userId }, "rate_limit_hit");
      throw new SaveRefused("rate_limited");
    }
    try {
      await assertAccess(projectId, userId, "editor");
      await assertStorageAllowance(projectId, "upload");
    } catch (err) {
      // The storage gate logs its own refusal, and an access refusal is the
      // user's standing rather than a fault. Anything else is a fault on
      // our side, logged where the turn's project and user are known.
      const refusal = asRefusal(err);
      if (!(refusal instanceof SaveRefused)) logger.error({ err, projectId, userId, url }, "agent_save_gate_failed");
      throw refusal;
    }

    const wait = waits.register(`link:${crypto.randomUUID()}`);
    let started: { storageKey: string; deadlineAt: number };
    try {
      started = await backendUploadService.startUserLinkFetch(url, { projectId, actingUserId: userId }, wait.waiter);
    } catch (err) {
      wait.close();
      // A save the turn stopped is no failure.
      if (signal?.aborted !== true) logger.error({ err, projectId, userId, url }, "agent_save_failed");
      throw err;
    }
    const { storageKey, deadlineAt } = started;
    const instanceId = await workflowInstanceId("ft", storageKey);

    /**
     * Register what the pull concluded and answer the tool.
     * @param measured - The conclusion.
     * @returns The saved picture.
     */
    const register = async (measured: MeasuredUpload): Promise<Saved> => {
      const result: UploadFinishResult = await settleMeasuredUpload(measured);
      noteIngestSideEffects(storageKey, result.outcome);
      const { outcome } = result;
      if (outcome.status === "registered" || outcome.status === "already_registered") {
        return { url: outcome.fileUrl, mimeType: outcome.mimeType ?? "", width: outcome.width, height: outcome.height };
      }
      const reason = result.refused?.reason ?? (outcome.status === "rejected" ? outcome.reason : outcome.status);
      // Only a refusal of the user's own link is the link's to answer for;
      // one on our side is a fault, told to the model as one.
      const reported = result.refused?.contentType;
      logger[urlIngestFailureLevel(reason)](
        { projectId, userId, url, reason, ...(reported !== undefined && { reported }) },
        "agent_save_failed",
      );
      if (isUserLinkFault(reason)) throw new SaveRefused("link", reason);
      throw new Error(`The link could not be saved: ${reason}`);
    };

    /**
     * Check ft_ once: a missing instance is created again, an errored one restarted.
     * @returns The saved picture, or that the pull runs on.
     */
    const check = async (): Promise<WorkAnswer<Saved>> => {
      const reading = await readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
      if (!reading.found) {
        await backendUploadService.recreateUserLinkFetch(storageKey, url, wait.waiter, deadlineAt);
        return STILL_RUNNING;
      }
      if (reading.status === "complete") {
        const message = completionMessageSchema.safeParse(reading.output);
        if (!message.success) throw new Error(`ft_ ${instanceId} completed with an unreadable output`);
        return register(measuredOf(message.data, reading.output as Record<string, unknown>));
      }
      if (reading.status === "errored" || reading.status === "terminated") {
        await restartWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
      }
      return STILL_RUNNING;
    };

    try {
      return await awaitRemoteWork<Saved>({
        wait,
        deadlineAt,
        onMessage: async (message, raw) => (message.status === "progress" ? STILL_RUNNING : register(measuredOf(message, raw))),
        check,
        onStop: () => backendUploadService.abortUserLinkFetch(storageKey),
        ...(signal !== undefined && { signal }),
      });
    } catch (err) {
      if (signal?.aborted === true || err instanceof SaveRefused) throw err;
      // Past the deadline, or a fault: the grant is voided and the pull ended.
      logger.error({ err, projectId, userId, url, storageKey }, "agent_save_failed");
      await backendUploadService.abortUserLinkFetch(storageKey).catch((abortErr: unknown) => {
        logger.error({ err: abortErr, storageKey }, "agent_save_abort_failed");
      });
      throw err;
    }
  };
}
