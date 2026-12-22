// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Read stored files again whose size, length or cover no read has found yet
 * (inner#2379).
 *
 * One round claims what is due, which already sets when each is read next, and
 * asks the ingest Worker for each read. What a read finds comes back as an
 * `asset_media` completion message, so nothing here waits for it; a read the
 * Worker could not take, or that found nothing out, is left to its next time.
 */

import { assetRepo, coverKeyFor, env, getNodeTaskConfig, getWorkerConfig, logger } from "@breatic/core";
import { startMediaMeasureAtIngest } from "@breatic/shared";

/**
 * One round of the sweep.
 * @returns Once every claimed read was asked for.
 * @throws {Error} When the due rows cannot be claimed.
 */
export async function sweepMediaReads(): Promise<void> {
  const { batch_size, retry_delays_ms } = getWorkerConfig().media_read_sweep;
  for (const { storageKey, mimeType, dueAt } of await assetRepo.claimDueMediaReads(batch_size, retry_delays_ms)) {
    try {
      await startMediaMeasureAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
        storageKey,
        contentType: mimeType,
        ...(mimeType.startsWith("video/") && { coverKey: coverKeyFor(storageKey) }),
        dueAt: dueAt.getTime(),
        budgetMs: getNodeTaskConfig().default_budget_ms,
      });
    } catch (err) {
      logger.error({ err, key: storageKey }, "media_read_start_failed");
    }
  }
}
