// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Fetching an address somebody handed the backend (task #207; inner#2072 design
 * 4.6). The route checked who was asking, opened the grant and, when it named
 * a node, the task row on it, and queued this. The ft_ instance pulls the
 * address into R2, and its completion message registers it.
 *
 * It has its own queue rather than a branch inside `runTask`, because that one
 * runs a generation: after the branch it records a provider result, bills the
 * studio and writes a generation activity row, unconditionally. None of those
 * belong to somebody pasting a link.
 */

import type { Job } from "bullmq";
import { env, getStorageConfig, logger } from "@breatic/core";
import { TYPE_UNKNOWN, uploadDeadlineByKey, uploadTicketService, type InstanceRun } from "@breatic/domain";
import { INGEST_NOT_STARTED, startFetchAtIngest } from "@breatic/shared";

import { abortIngest } from "@worker/handlers/abort-ingest.js";
import { runGrantInstance } from "@worker/handlers/grant-instance.js";

/** What the route queued for one submitted address. */
export interface UrlIngestJobData {
  /** The key the grant was opened on, which the task row carries too. */
  storageKey: string;
  /** The studio the bytes are charged to. */
  studioId: string;
  /** Where the bytes are now. */
  url: string;
  /** Who submitted it. */
  userId: string;
  /** The project the result lands in. */
  projectId: string;
  /** The space the result lands on. */
  spaceId: string;
  /** The node the result goes to; absent for a document body's block. */
  nodeId?: string;
  /** What the ft_ instance is handed besides the ticket, the address and the deadline. */
  run: InstanceRun;
}

/**
 * Run one pickup of a link fetch. A ticket that cannot be signed settles the
 * upload as not started.
 * @param job - The queued submission.
 * @param token - The job's lock token.
 * @returns Nothing once the grant is settled.
 * @throws {DelayedError} When the job goes back to sleep.
 * @throws {Error} When the ledger cannot be read or written, so the queue
 *   tries again.
 */
export async function runUrlIngest(job: Job<UrlIngestJobData>, token?: string): Promise<void> {
  const { storageKey, studioId, url, userId, projectId, nodeId, run } = job.data;
  // The end of the row the route opened on the node (inner#1367).
  const deadlineAt = await uploadDeadlineByKey(storageKey);

  /**
   * Sign the ticket and create the ft_ instance.
   * @returns False when the ticket could not be signed and the upload was settled.
   */
  const create = async (): Promise<boolean> => {
    const { upload, ingest } = getStorageConfig();
    let ticket: string;
    try {
      ({ ticket } = await uploadTicketService.signTicketFor({
        storageKey,
        studioId,
        userId,
        // A link says nothing about its length, so what is declared is the
        // ceiling the transfer may reach. The Worker holds it to that.
        declaredSize: upload.max_upload_bytes,
        contentType: TYPE_UNKNOWN,
        typeFromSource: true,
        expiresAt: Date.now() + ingest.ticket_expires_seconds * 1000,
        deadlineAt,
      }));
    } catch (err) {
      logger.error({ err, key: storageKey, projectId, nodeId }, "url_ingest_ticket_failed");
      await abortIngest(storageKey, INGEST_NOT_STARTED);
      return false;
    }
    await startFetchAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
      ...run,
      storageKey,
      ticket,
      url,
      deadlineAt,
    });
    return true;
  };

  await runGrantInstance(job, token, { storageKey, prefix: "ft", deadlineAt, create });
}
