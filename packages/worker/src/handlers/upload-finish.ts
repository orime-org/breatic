// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Finishing a browser upload (inner#2072 design 4.6). The route took the
 * permission to finish and queued this; the up_ instance assembles, hashes
 * and reads the object, and its completion message registers it.
 */

import type { Job } from "bullmq";
import { env } from "@breatic/core";
import type { UploadFinishJob } from "@breatic/domain";
import { startUploadFinishAtIngest } from "@breatic/shared";

import { runGrantInstance } from "@worker/handlers/grant-instance.js";

/**
 * Run one pickup of a finish.
 * @param job - The queued finish.
 * @param token - The job's lock token.
 * @returns Nothing once the grant is settled.
 * @throws {DelayedError} When the job goes back to sleep.
 * @throws {Error} When the ledger cannot be read or written, so the queue
 *   tries again.
 */
export async function runUploadFinish(job: Job<UploadFinishJob>, token?: string): Promise<void> {
  const { data } = job;
  await runGrantInstance(job, token, {
    storageKey: data.storageKey,
    prefix: "up",
    deadlineAt: data.deadlineAt,
    create: () =>
      startUploadFinishAtIngest(
        env.INGEST_BASE_URL,
        { uploadId: data.uploadId, token: data.token, parts: data.parts },
        env.INGEST_SHARED_SECRET,
        { ...data.run, deadlineAt: data.deadlineAt },
      ),
  });
}
