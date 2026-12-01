// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The task rows a generation leaves on the nodes it will write to (#186), and ending a run that failed before its job
 * was queued.
 *
 * A generation and a mini-tool reach this the same way: the caller named the nodes its result lands on, and each of
 * those gets a row of its own carrying the shared job id. That is what lets a node show several tasks at once, and
 * what lets the worker settle exactly the row for the node it just wrote. The budget comes from configuration and from
 * nowhere else: a deadline is the sole basis on which a task is judged dead.
 *
 * Nothing here logs: what did not go out is handed back for the application to log.
 */

import { AppError, getNodeTaskConfig, getStreamRedis } from "@breatic/core";
import { canvasSpaceDocName, t, type NodeTaskAction, type TaskFailureReason } from "@breatic/shared";
import * as nodeTaskService from "@domain/node-task/node-task.service.js";
import { withPendingTask } from "@domain/task/running-slot.service.js";
import * as creditHoldService from "@domain/credit/creditHold.service.js";
import * as taskService from "@domain/task/task.service.js";
import { emitNodeTaskCounts } from "@domain/canvas-node/node-state-events.js";
import type { NodeTaskCounts } from "@domain/node-task/node-task.repo.js";

/** One row a request opened, for a caller that may have to settle it. */
export interface OpenedTaskRow {
  /** The node the row sits on. */
  nodeId: string;
  /** The row itself, which is what `settle` names. */
  rowId: string;
}

/** A row that could not be opened: the run is refused with 503, and the cause is kept for the application's log. */
export class RowOpenFailed extends AppError {
  /**
   * Carry the node and the cause.
   * @param nodeId - The node whose row could not be opened.
   * @param cause - What opening it threw.
   */
  constructor(readonly nodeId: string, readonly cause: unknown) {
    // Named as the AppError it answers as: to the user this is the same refusal any could-not-start is.
    super(503, t("canvas.task.couldNotStart"));
  }
}

/**
 * Publish a node's counts, keeping a failure for the caller to log: the request that moved them already holds its
 * answer, and whoever missed this event sees the numbers when they next open the node's list.
 * @param docName - Canvas doc the node lives in.
 * @param nodeId - The node.
 * @param counts - Its counts.
 * @param failures - Where a failure goes.
 */
export async function publishCountsKeepingFailures(docName: string, nodeId: string, counts: NodeTaskCounts, failures: unknown[]): Promise<void> {
  try {
    await emitNodeTaskCounts(getStreamRedis(), docName, nodeId, counts, undefined);
  } catch (err) {
    failures.push(err);
  }
}

/**
 * Open one running row per target node and publish each node's counts, before the job is queued. The row is the only
 * path a result takes back to its node, so a run whose row cannot be opened is refused before anything is charged.
 * @param opts - Where the run writes, who started it, and what it is.
 * @param opts.projectId - Owning project.
 * @param opts.spaceId - The space, so an event can name the document.
 * @param opts.nodeIds - The nodes this run will write to.
 * @param opts.startedByUserId - Who started it.
 * @param opts.taskId - The job every row points at.
 * @param opts.action - What the rows' first line names.
 * @param opts.label - What the user reads in the list: the model or tool id.
 * @returns The rows opened, and the count events that did not go out.
 * @throws {RowOpenFailed} 503 when a row cannot be opened.
 */
export async function openGenerationRows(opts: {
  projectId: string;
  spaceId: string;
  nodeIds: string[];
  startedByUserId: string;
  taskId: string;
  action: Exclude<NodeTaskAction, "upload">;
  label: string;
}): Promise<{ rows: OpenedTaskRow[]; publishFailures: unknown[] }> {
  const budgetMs = getNodeTaskConfig().default_budget_ms;
  const docName = canvasSpaceDocName(opts.projectId, opts.spaceId);
  const opened = await withPendingTask(opts.taskId, async () => {
    const rows: Array<OpenedTaskRow & { counts: NodeTaskCounts }> = [];
    for (const nodeId of opts.nodeIds) {
      try {
        const row = await nodeTaskService.open({
          projectId: opts.projectId, spaceId: opts.spaceId, nodeId, kind: "generation", action: opts.action,
          startedByUserId: opts.startedByUserId, budgetMs, label: opts.label, taskId: opts.taskId,
        });
        rows.push({ nodeId, rowId: row.id, counts: row.counts });
      } catch (err) {
        throw new RowOpenFailed(nodeId, err);
      }
    }
    return rows;
  });
  const publishFailures: unknown[] = [];
  if (opened === null) return { rows: [], publishFailures };
  for (const row of opened) await publishCountsKeepingFailures(docName, row.nodeId, row.counts, publishFailures);
  return { rows: opened.map(({ nodeId, rowId }) => ({ nodeId, rowId })), publishFailures };
}

/**
 * Settle rows a request opened as failed, for a run that then failed before its job was queued: a row left running
 * would count a run that is not happening.
 * @param projectId - Owning project.
 * @param spaceId - The space, so an event can name the document.
 * @param rows - What `openGenerationRows` opened.
 * @param reason - The stored failure code the user is told in their own language.
 * @returns The count events that did not go out.
 * @throws {Error} When a row cannot be settled.
 */
export async function failOpenedRows(projectId: string, spaceId: string, rows: readonly OpenedTaskRow[], reason: TaskFailureReason): Promise<unknown[]> {
  const docName = canvasSpaceDocName(projectId, spaceId);
  const failures: unknown[] = [];
  for (const row of rows) {
    const settled = await nodeTaskService.settle({ taskId: row.rowId, outcome: "failed", errorMessage: reason });
    await publishCountsKeepingFailures(docName, row.nodeId, settled.counts, failures);
  }
  return failures;
}

/**
 * End a run that failed before its job was queued: release its hold, fail its task, then settle its own rows. Each
 * step runs whatever the others did, so neither account of the run takes the other down: a task left `pending` is one
 * no worker picks up, and a row left `running` counts a run that is not happening.
 * @param taskId - The run.
 * @param reason - Why the task failed.
 * @param settleRows - Settles the run's own rows, answering what did not go out.
 * @returns Every failure along the way, for the caller to log.
 * @throws {never} Each failure is handed back.
 */
export async function settleUnqueuedRun(taskId: string, reason: TaskFailureReason, settleRows: () => Promise<unknown>): Promise<unknown[]> {
  const failures: unknown[] = [];
  for (const settle of [
    // A refused admission held nothing, and releasing it does nothing.
    (): Promise<unknown> => creditHoldService.releaseHold(taskId),
    (): Promise<unknown> => taskService.markFailed(taskId, reason),
    settleRows,
  ]) {
    try {
      const more = await settle();
      if (Array.isArray(more)) failures.push(...(more as unknown[]));
    } catch (err) {
      failures.push(err);
    }
  }
  return failures;
}
