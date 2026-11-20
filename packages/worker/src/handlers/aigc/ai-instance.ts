// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The worker service's calls on a task's ai_ Workflows instance (#1532 design
 * 4.6, 4.7, state table 5.4 F3): create it, read its status, restart it from
 * provider's restart step, terminate it. Each is one keyed call on the ingest
 * Worker; none waits for the run.
 */

import { env, getWorkerConfig } from "@breatic/core";
import {
  readWorkflowInstanceAtIngest,
  restartWorkflowInstanceAtIngest,
  startAigcAtIngest,
  terminateWorkflowInstanceAtIngest,
  type CompletionWaiter,
  type MiniToolJobOutput,
} from "@breatic/shared";

/** What an ai_ instance is created with. */
export interface AiInstanceStart {
  /** `ai_` + SHA-256(taskId); the ingest Worker computes the same id from the task id. */
  instanceId: string;
  taskId: string;
  /** The task's queue job, which the instance's messages wake. */
  waiter: CompletionWaiter;
  /** provider's launch spec, which holds no plain key. */
  spec: unknown;
  /** The candidate upstreams' keys, sealed for the instance. */
  sealedKeys: string;
  /** One grant per output the task writes, in output order. */
  grants: MiniToolJobOutput[];
  /** The task's deadline, epoch ms. */
  deadlineAt: number;
}

/** An instance's state as a task reads it: null when it does not exist. */
export type AiInstanceReading = { status: string; output?: unknown } | null;

/**
 * Create the task's instance; a second create under the same id meets the first.
 * @param start - The run.
 * @returns Nothing, once the instance exists.
 * @throws {UploadHttpError} When the platform refused the create (a rate limit, a passing failure).
 */
export async function createAiInstance(start: AiInstanceStart): Promise<void> {
  const { instanceId: _computed, ...run } = start;
  await startAigcAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, {
    ...run,
    retentionMs: getWorkerConfig().completion_retention_ms,
  });
}

/**
 * Read an instance's status; a complete one carries its last message body as `output`.
 * @param instanceId - The instance.
 * @returns Its state, or null when it does not exist.
 * @throws {UploadHttpError} When the route failed.
 */
export async function readAiInstance(instanceId: string): Promise<AiInstanceReading> {
  const reading = await readWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
  if (!reading.found) return null;
  return { status: reading.status, ...(reading.output !== undefined && { output: reading.output }) };
}

/**
 * Restart an errored instance from provider's restart step; any other state is left alone.
 * @param instanceId - The instance.
 * @returns Whether it was restarted.
 * @throws {UploadHttpError} When the route failed other than with 409.
 */
export async function restartAiInstance(instanceId: string): Promise<boolean> {
  return restartWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
}

/**
 * Terminate an instance; one that already ended counts as terminated.
 * @param instanceId - The instance.
 * @returns Nothing.
 * @throws {UploadHttpError} When the route failed.
 */
export async function terminateAiInstance(instanceId: string): Promise<void> {
  await terminateWorkflowInstanceAtIngest(env.INGEST_BASE_URL, env.INGEST_SHARED_SECRET, instanceId);
}
