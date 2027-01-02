// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The agent's save, as one turn runs it (inner#1315; inner#2072 design 4.6).
 *
 * The address is checked first, then the gates the canvas paste of a link goes
 * through -- rate, access, storage -- and then comes the pull: an ft_ instance
 * on the ingest Worker, waited for on the process inbox, whose
 * `fetch_finished` message is registered here. Each refusal is handed to the tool as the kind it tells the
 * model about. The address, rate-limit and link refusals are logged here, where the
 * turn's project and user are known; the storage gate logs its own, and an
 * access refusal is not logged.
 */

import { AccountAccessError, AppError, checkRateLimit, env, getRedis, logger, type AccountIdentity } from "@breatic/core";
import {
  backendUploadService,
  INSUFFICIENT_STORAGE,
  isUserLinkFault,
  measuredFromMessage,
  SaveRefused,
  settleMeasuredUpload,
  urlIngestFailureLevel,
  userUrlSchema,
  type CompletionWait,
  type CompletionWaits,
  type MeasuredUpload,
  type SaveToStorage,
  type UploadFinishResult,
} from "@breatic/domain";
import {
  completionMessageSchema,
  readWorkflowInstanceAtIngest,
  workflowInstanceId,
  type WorkflowInstanceReading,
} from "@breatic/shared";
import { awaitRemoteWork, startWaiting, STILL_RUNNING, type WorkAnswer } from "@server/agent/await-remote-work.js";
import { getRateLimit } from "@server/config/rate-limits.js";
import { noteIngestSideEffects } from "@server/modules/asset/ingest-side-effects.js";
import { assertStorageAllowance } from "@server/modules/asset/storageQuota.service.js";
import { assertAccess } from "@server/modules/project/project.service.js";
import { awaitAcceptedUpload, trackUploadAdmission } from "@server/agent/accepted-upload.js";

/** The throttle a link pasted on the canvas counts against, shared with it. */
const THROTTLE = "ingest-url";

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
 * The save one turn hands its tool: bound to the project and the user.
 * @param who - The turn's project, user and process inbox.
 * @param who.projectId - The project the picture is charged to.
 * @param who.userId - Who is saving it.
 * @param who.waits - The process inbox the pull's message comes to.
 * @param who.onAccepted - Records the original grant on its current tool call.
 * @param who.accountIdentity - The turn's original identity, never reread as a new epoch.
 * @returns The save.
 * @throws {never} Never; the save it returns throws.
 */
export function saveToStorageFor({ projectId, userId, waits, onAccepted, accountIdentity }: { projectId: string; userId: string; waits: CompletionWaits; accountIdentity?: AccountIdentity; onAccepted?: (upload: { uploadId: string; deadlineAt: number; toolCallId?: string }) => void }): SaveToStorage {
  return async (url, signal, call) => {
    if (accountIdentity?.userId !== userId || accountIdentity.accessVersion === undefined) throw new AccountAccessError("session_ended");
    if (!userUrlSchema.safeParse(url).success) {
      logger.warn({ projectId, userId, url, reason: "address" }, "agent_save_failed");
      throw new SaveRefused("address");
    }
    const { max, windowSeconds } = getRateLimit(THROTTLE);
    const verdict = await checkRateLimit(getRedis(), [{ key: `${THROTTLE}:${userId}`, max, windowSeconds }]);
    if (!verdict.allowed) {
      logger.warn({ action: THROTTLE, key: userId }, "rate_limit_hit");
      throw new SaveRefused("rate_limited");
    }
    try {
      await assertAccess(projectId, userId, "editor");
      await assertStorageAllowance(projectId, "upload", userId);
    } catch (err) {
      // The storage gate logs its own refusal, and an access refusal is the
      // user's standing rather than a fault. Anything else is a fault on
      // our side, logged where the turn's project and user are known.
      const refusal = asRefusal(err);
      if (!(refusal instanceof SaveRefused)) logger.error({ err, projectId, userId, url }, "agent_save_gate_failed");
      throw refusal;
    }

    let wait: CompletionWait;
    let started: Awaited<ReturnType<typeof backendUploadService.acceptUserLinkFetch>>;
    const admission = trackUploadAdmission({ projectId, userId }, () => startWaiting(waits, `link:${crypto.randomUUID()}`, () =>
      backendUploadService.acceptUserLinkFetch(url, { projectId, actingUserId: userId, accountIdentity }),
    ));
    try {
      ({ wait, started } = await admission.result);
    } catch (err) {
      admission.handOff();
      // A save the turn stopped is no failure.
      if (signal?.aborted !== true) logger.error({ err, projectId, userId, url }, "agent_save_failed");
      throw err;
    }
    const { storageKey, deadlineAt } = started;
    const instanceId = workflowInstanceId("ft", storageKey);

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
     * Decide on ft_'s status: a missing instance is created again, a complete
     * one registered, and an errored one fails the save, which is never
     * restarted; the turn reports the failure and the user asks again.
     * @param reading - What the status route answered.
     * @returns The saved picture, or that the pull runs on.
     * @throws {SaveRefused} When the link was refused.
     * @throws {Error} When the instance errored.
     */
    const decide = async (reading: WorkflowInstanceReading): Promise<WorkAnswer<Saved>> => {
      if (!reading.found) {
        await backendUploadService.recreateUserLinkFetch(storageKey, url, wait.waiter, deadlineAt);
        return STILL_RUNNING;
      }
      if (reading.status === "complete") {
        const message = completionMessageSchema.safeParse(reading.output);
        if (!message.success) throw new Error(`ft_ ${await instanceId} completed with an unreadable output`);
        return register(measuredFromMessage(message.data));
      }
      if (reading.status === "errored") throw new Error(`ft_ ${await instanceId} errored`);
      return STILL_RUNNING;
    };

    const answer = awaitAcceptedUpload({ projectId, userId, uploadId: storageKey, deadlineAt }, signal, async (uploadSignal) => {
      let waiting = false;
      try {
        await backendUploadService.startAcceptedUserLinkFetch(started, url, wait.waiter);
        waiting = true;
        return await awaitRemoteWork<Saved, WorkflowInstanceReading>({
          wait,
          deadlineAt,
          onMessage: async (message) => (message.status === "progress" ? STILL_RUNNING : register(measuredFromMessage(message))),
          read: async () => readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, await instanceId),
          decide,
          onStop: () => backendUploadService.abortUserLinkFetch(storageKey),
          signal: uploadSignal,
        });
      } catch (err) {
        if (uploadSignal.aborted) {
          if (!waiting) await backendUploadService.abortUserLinkFetch(storageKey).catch((stopErr: unknown) => {
            logger.warn({ err: stopErr }, "remote_work_stop_failed");
          });
          throw err;
        }
        if (err instanceof SaveRefused) throw err;
        // Past the original deadline, or a fault: void the grant and end its pull.
        logger.error({ err, projectId, userId, url, storageKey }, "agent_save_failed");
        await backendUploadService.abortUserLinkFetch(storageKey).catch((abortErr: unknown) => {
          logger.error({ err: abortErr, storageKey }, "agent_save_abort_failed");
        });
        throw err;
      } finally {
        if (!waiting) wait.close();
      }
    });
    admission.handOff();
    onAccepted?.({ uploadId: storageKey, deadlineAt, ...(call?.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }) });
    return answer;
  };
}
