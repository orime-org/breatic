// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The queues this process runs a worker for, and the schedulers of queues it
 * no longer runs. Kept apart from the entry so it can be read without starting
 * the worker.
 */

import { ADS_CONVERSION_QUEUE, MINI_TOOL_SETTLEMENT_QUEUE, createQueue } from "@breatic/core";
import { MAIL_QUEUE, TIMELINE_QUEUE, UPLOAD_FINISH_QUEUE, USAGE_LOOKUP_QUEUE, VIDEO_PRESENTATION_QUEUE } from "@breatic/domain";

import { ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE } from "@worker/handlers/enterprise-renewal-stop-sweep.js";
import { PROVIDER_SYNC_QUEUE } from "@worker/handlers/provider-sync-wait.js";

/** Queue holding the recurring sweep of Timeline executions that have not ended (inner#1711). */
export const TIMELINE_SWEEP_QUEUE = "timeline-sweep";

/** Queue holding the recurring sweep of charge requests still pending (inner#1617). */
export const CREDIT_CHARGE_SWEEP_QUEUE = "credit-charge-sweep";

/** Queue holding the recurring sweep of stored objects whose media is to be read again (inner#2379). */
export const MEDIA_READ_SWEEP_QUEUE = "media-read-sweep";

/** Queue holding the daily resend of bought lots to the billing service's mirror (inner#1993 §5.4). */
export const COMMERCE_LOT_MIRROR_QUEUE = "commerce-lot-mirror";

/** Queue holding the recurring sweep of tasks waiting for a running slot whose job may be lost (inner#1968). */
export const SLOT_WAIT_SWEEP_QUEUE = "slot-wait-sweep";

/** Queue holding the recurring sweep of planned video tool runs whose job may be lost (frames-split §7.19). */
export const PLANNED_RUN_SWEEP_QUEUE = "planned-run-sweep";

/** Queue holding the recurring sweep of proposal card run steps whose upstream steps have all ended (inner#2193). */
export const RUN_STEP_SWEEP_QUEUE = "run-step-sweep";

/** Every BullMQ queue this process runs a worker for. */
export const WORKER_QUEUES: readonly string[] = [
  "tasks",
  PROVIDER_SYNC_QUEUE,
  "url-ingest",
  UPLOAD_FINISH_QUEUE,
  USAGE_LOOKUP_QUEUE,
  VIDEO_PRESENTATION_QUEUE,
  MAIL_QUEUE,
  ADS_CONVERSION_QUEUE,
  MINI_TOOL_SETTLEMENT_QUEUE,
  TIMELINE_QUEUE,
  TIMELINE_SWEEP_QUEUE,
  CREDIT_CHARGE_SWEEP_QUEUE,
  MEDIA_READ_SWEEP_QUEUE,
  COMMERCE_LOT_MIRROR_QUEUE,
  ENTERPRISE_RENEWAL_STOP_SWEEP_QUEUE,
  SLOT_WAIT_SWEEP_QUEUE,
  PLANNED_RUN_SWEEP_QUEUE,
  RUN_STEP_SWEEP_QUEUE,
];

/**
 * The repeating schedulers of queues this process no longer runs, removed
 * once at startup so Redis stops adding their jobs: the long-media dispatch
 * sweep, which completion messages replaced (inner#2072 design 4.11).
 */
const RETIRED_SCHEDULERS: readonly { queue: string; scheduler: string }[] = [
  { queue: "long-media-dispatch", scheduler: "long-media-dispatch-sweep" },
];

/**
 * Remove the retired schedulers.
 * @returns Nothing, once each is removed.
 * @throws {Error} When Redis cannot be reached; startup goes on and tries again next time.
 */
export async function removeRetiredSchedulers(): Promise<void> {
  for (const { queue, scheduler } of RETIRED_SCHEDULERS) {
    await createQueue(queue).removeJobScheduler(scheduler);
  }
}
