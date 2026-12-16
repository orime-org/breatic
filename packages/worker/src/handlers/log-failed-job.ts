// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { Job } from "bullmq";
import { logger } from "@breatic/core";
import { gradeFailure } from "@breatic/domain";

/**
 * Log a queue job that failed, with its attempt counters, so a retry in progress reads apart from a terminal failure
 * (#1628). A failure its handler already logged, or one that is
 * not ours to mend (the content, the user's input or key, an upstream, the deadline), is a warning (inner#2417).
 * @param job - The job, when the queue still has it.
 * @param err - What it failed with.
 * @param event - The log event.
 */
export function logFailedJob(job: Job | undefined, err: unknown, event: "job_failed" | "provider_sync_job_failed"): void {
  const { level, ...why } = gradeFailure(err);
  const { taskId } = (job?.data ?? {}) as { taskId?: string };
  logger[level]({ err, ...why, jobId: job?.id, taskId, attemptsMade: job?.attemptsMade, attemptsAllowed: job?.opts?.attempts }, event);
}
