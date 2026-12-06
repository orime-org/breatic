// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Settling one node's row of a generation (#186, design §3.6).
 *
 * The worker knows which job it is running and which node it just wrote, and
 * that pair names exactly one row: a run writing several nodes opened one on
 * each, all carrying the same job id.
 *
 * Every generation announces its outcome through here, so the recount and the
 * event it publishes are written once. An upload's row settles elsewhere: no
 * job is paired with it, so it is found by storage key instead, by
 * `ingest-report.service.ts` — which settles every upload in the pass that
 * registers it, cover and all.
 */

import type { getStreamRedis } from "@breatic/core";
import type { NodeResultCell, NodeTaskCountsEvent, NodeTaskResult } from "@breatic/shared";
import * as repo from "@domain/node-task/node-task.repo.js";
import * as service from "@domain/node-task/node-task.service.js";
import { emitNodeTaskCounts } from "@domain/canvas-node/node-state-events.js";
import { releaseAfterEnd } from "@domain/task/run-step.service.js";
import type { LogLine } from "@domain/log-line.js";

/**
 * Move one node's row to a terminal state and publish that node's counts.
 *
 * A node this run opened no row on is left alone: a run whose result node the
 * browser creates has no row, and neither does anything that predates this
 * table.
 * @param streamRedis - Redis client for the stream DB.
 * @param docName - Canvas doc the node lives in.
 * @param opts - Which job, which node, and how it went.
 * @param opts.taskId - The job every row of this run points at.
 * @param opts.nodeId - The node just written to.
 * @param opts.outcome - Where the row lands.
 * @param opts.nodeHistoryId - The history row holding the result.
 * @param opts.errorMessage - What the list shows for a failure.
 * @param opts.result - The content fields, on the transition into `done`.
 * @param opts.resultOrigin - Immutable planned media identity, preserved on a landed replay.
 * @param opts.results - Every result of a run that asked for several (inner#2037), in cell order; `result` is the first
 *   that succeeded.
 * @returns The original node verdict after publication, and what releasing the steps waiting on this run could not do,
 *   for the caller to log; null when this run opened no row.
 * @throws {Error} When persistence, recounting or stream publication fails.
 */
export async function settleTaskForNode(
  streamRedis: ReturnType<typeof getStreamRedis>,
  docName: string,
  opts: {
    taskId: string;
    nodeId: string;
    outcome: "done" | "failed" | "expired";
    nodeHistoryId?: string;
    errorMessage?: string;
    result?: NodeTaskResult;
    resultOrigin?: NodeTaskCountsEvent["resultOrigin"];
    results?: NodeResultCell[];
  },
): Promise<{ landed: boolean; releaseFailures: LogLine[] } | null> {
  const row = await repo.findByTaskAndNode(opts.taskId, opts.nodeId);
  if (row === null) return null;

  const settled = await service.settle({
    taskId: row.id,
    outcome: opts.outcome,
    ...(opts.nodeHistoryId !== undefined && {
      nodeHistoryId: opts.nodeHistoryId,
    }),
    ...(opts.errorMessage !== undefined && { errorMessage: opts.errorMessage }),
  });

  const origin: [] | [NonNullable<NodeTaskCountsEvent["resultOrigin"]>] = settled.landed && opts.result !== undefined && opts.resultOrigin !== undefined ? [opts.resultOrigin] : [];
  await emitNodeTaskCounts(
    streamRedis,
    docName,
    opts.nodeId,
    settled.counts,
    // The content rides along whenever the row holds this outcome, including
    // a report repeated because the first one was not heard. A row that
    // settled some OTHER way keeps whatever is on the node: something else
    // finished it, and choosing between the two is not ours to do.
    settled.landed ? opts.result : undefined,
    origin[0],
    settled.landed && opts.result !== undefined ? opts.results : undefined,
  );
  // The worker's fast path for a proposal card's run (inner#2193): the steps waiting on this task are released once
  // every step they wait on has ended. A release that fails, and every end the worker does not settle here, is left to
  // the run-step sweep, so it never fails the settle.
  return { landed: settled.landed, releaseFailures: await releaseAfterEnd(opts.taskId) };
}
