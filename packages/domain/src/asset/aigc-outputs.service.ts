// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The output grants of an AIGC run (#1532 design 4.7): opened once the
 * vendor has returned, one per output the task writes and in output order, so
 * the ft_ or up_ instance that stores output i writes it into grant i and our
 * side registers each against its grant. Filed as the task's generation and
 * announced by the worker, like every backend upload (`derived`).
 */

import { coverKeyFor, getStorageConfig } from "@breatic/core";
import type { MiniToolJobOutput } from "@breatic/shared";

import { issueUploadGrant } from "@domain/asset/upload-grant.service.js";

/** One output a run writes: the node type it lands on and what it is stored as. */
export interface AigcOutputKind {
  taskType: string;
  ext: string;
  contentType: string;
}

/**
 * Open the grants of one AIGC run.
 * @param params - The run.
 * @param params.projectId - The project that owns the outputs.
 * @param params.actingUserId - Who started the run.
 * @param params.taskId - The task, which the grants are filed under.
 * @param params.deadlineAt - The task's deadline, which the grants last until.
 * @param params.outputs - One entry per output, in output order.
 * @returns One grant per output, in the same order; a video's names its cover key.
 */
export async function openAigcOutputs(params: {
  projectId: string;
  actingUserId: string;
  taskId: string;
  deadlineAt: number;
  outputs: readonly AigcOutputKind[];
}): Promise<MiniToolJobOutput[]> {
  const { upload } = getStorageConfig();
  const opened: MiniToolJobOutput[] = [];
  for (const output of params.outputs) {
    const { key } = await issueUploadGrant({
      projectId: params.projectId,
      actingUserId: params.actingUserId,
      declaredSize: upload.max_upload_bytes,
      taskType: output.taskType,
      ext: output.ext,
      expiresAt: new Date(params.deadlineAt),
      context: { assetSource: "ai", generationTaskId: params.taskId, derived: true },
    });
    opened.push({
      storageKey: key,
      contentType: output.contentType,
      ...(output.taskType === "video" && { coverKey: coverKeyFor(key) }),
    });
  }
  return opened;
}
