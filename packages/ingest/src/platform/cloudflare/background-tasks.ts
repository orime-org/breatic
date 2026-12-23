// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Background tasks on Cloudflare (inner#2181 design 4.6): the four Workflows
 * `up_`, `ft_`, `pk_` and `md_`, each instance under the id
 * `workflowInstanceId` computes.
 */

import { noteFailure } from "@ingest/error-monitoring.js";
import type { BackgroundTaskKind, BackgroundTasks, BackgroundTaskStatus } from "@ingest/platform/types.js";
import { createInstance, ENDED, notFound, TaskNotEndedError } from "@ingest/workflows/steps.js";

/** An instance as these tasks use it. */
interface InstanceHandle {
  status(): Promise<{ status: string; output?: unknown }>;
  terminate(): Promise<void>;
}

/** A Workflow binding as these tasks use it. */
interface WorkflowHandle {
  get(id: string): Promise<InstanceHandle>;
  createBatch(batch: { id: string; params: unknown }[]): Promise<unknown>;
}

/** The four Workflows bindings. */
export interface BackgroundTasksEnv {
  UPLOAD_FINISH_WORKFLOW: unknown;
  FETCH_WORKFLOW: unknown;
  PEAKS_WORKFLOW: unknown;
  MEDIA_MEASURE_WORKFLOW: unknown;
}

/**
 * Background tasks over the Workflows bindings.
 * @param env - The bindings.
 * @returns The tasks.
 */
export function cloudflareBackgroundTasks(env: BackgroundTasksEnv): BackgroundTasks {
  /**
   * The Workflow a kind runs on.
   * @param kind - The kind, which an id starts with.
   * @returns Its binding.
   */
  const workflowFor = (kind: BackgroundTaskKind): WorkflowHandle => {
    const bindings: Record<BackgroundTaskKind, unknown> = {
      up: env.UPLOAD_FINISH_WORKFLOW,
      ft: env.FETCH_WORKFLOW,
      pk: env.PEAKS_WORKFLOW,
      md: env.MEDIA_MEASURE_WORKFLOW,
    };
    return bindings[kind] as WorkflowHandle;
  };

  /**
   * Look an instance up, or null when it does not exist. Any other failure of
   * the lookup is thrown, so the route fails and the caller, once the
   * transport's sends are spent, settles the work as failed (design 4.4).
   * @param id - The instance id.
   * @returns The instance, or null.
   * @throws {Error} When the platform could not answer the lookup.
   */
  const instanceOrNull = async (id: string): Promise<InstanceHandle | null> => {
    try {
      return await workflowFor(id.slice(0, 2) as BackgroundTaskKind).get(id);
    } catch (err) {
      if (notFound(err)) return null;
      throw err;
    }
  };

  return {
    async create(id: string, kind: BackgroundTaskKind, params: unknown): Promise<void> {
      await createInstance(workflowFor(kind), id, params);
    },

    async status(id: string): Promise<BackgroundTaskStatus | null> {
      const instance = await instanceOrNull(id);
      if (instance === null) return null;
      const { status, output } = await instance.status();
      return status === "complete" ? { status, output } : { status };
    },

    async terminate(id: string): Promise<void> {
      const instance = await instanceOrNull(id);
      if (instance === null) return;
      try {
        await instance.terminate();
      } catch (err) {
        // The platform refuses to terminate an instance that already ended;
        // for the caller that is the outcome it asked for.
        const { status } = await instance.status();
        if (!ENDED.has(status)) {
          noteFailure("ingest_workflow_terminate_failed", { id, status }, err);
          throw new TaskNotEndedError(id, status, err);
        }
      }
    },
  };
}
