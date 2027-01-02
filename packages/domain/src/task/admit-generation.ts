// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Writing a generation's task row and the account activity it starts in one product transaction, under the actor's
 * access lock: a single run, a mini-tool and a 3D generation are admitted through here.
 */

import { accountActivityRepo, generationAdmissionRepo, withActorAdmission } from "@breatic/core";
import type { GenerationSource, TaskEntity } from "@breatic/shared";
import * as taskService from "@domain/task/task.service.js";
import type { TaskKeyRows } from "@domain/provider/run-keys.js";

/** `taskService.create`'s arguments up to the row's id, then the key rows the task runs on (inner#1953). */
type AdmitArgs = [
  userId: string,
  projectId: string | undefined,
  spaceId: string,
  taskType: string,
  mode: "append" | "overwrite",
  params: Record<string, unknown>,
  model?: string,
  source?: GenerationSource,
  id?: string,
  keys?: TaskKeyRows,
  accessVersion?: number,
];

/**
 * Admit a generation and its activity in the same product transaction.
 * Background callers retain taskService.create and never imply a user return.
 * @param args - The already authorized task creation request, and the key rows it runs on; our keys when absent.
 * @returns The newly admitted task.
 * @throws {Error} When either task or activity persistence fails.
 */
export async function admitGeneration(...args: AdmitArgs): Promise<TaskEntity> {
  const [userId, projectId, spaceId, taskType, mode, params, model, source, id, keys, accessVersion = 0] = args;
  return withActorAdmission(userId, async (tx, identity) => {
    await generationAdmissionRepo.assertOpen(tx);
    const task = await taskService.create(userId, projectId, spaceId, taskType, mode, params, model, source, id, tx, keys, identity.accessVersion);
    await accountActivityRepo.recordActivity({ userId, projectId: projectId ?? null, kind: "generation_started" }, tx);
    return task;
  }, accessVersion);
}
