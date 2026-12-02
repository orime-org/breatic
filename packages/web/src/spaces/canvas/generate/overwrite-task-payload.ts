// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The envelope every canvas Generate shares, whatever it generates.
 *
 * Generate modifies the node itself, so the task runs in `overwrite` mode
 * against `target_node_id`. A node carries several tasks at once (#186), so an
 * overwrite claims nothing: the later result wins on the node and every task
 * keeps its own on its row. This envelope reads identically for every
 * modality — hence one implementation rather than one per panel. What each
 * modality puts in `params` is its own business and stays in its own builder.
 */

import { paramsForMode, type ParamDescriptor, type TaskCreateInput } from '@breatic/shared';

/** Inputs for {@link buildOverwriteTaskPayload}. */
export interface OverwriteTaskInput {
  /** Which worker pipeline runs this (`image` / `video` / …). */
  taskType: string;
  /** Node being generated (the overwrite target). */
  nodeId: string;
  projectId: string;
  spaceId: string;
  /** Selected model id. */
  model: string;
  /** The fully assembled request params, prompt and sources included. */
  params: Record<string, unknown>;
  /** How many results the run asks for (inner#2037); one when absent. */
  outputCount?: number;
  /**
   * The mode the run is in and the model's declared params. Params are
   * stored per model across modes, so one declared only for other modes is
   * left behind here, for every panel at once.
   */
  generation: { mode: string; declared: Readonly<Record<string, ParamDescriptor>> };
}

/**
 * Wraps already-assembled params in the overwrite task envelope.
 * @param input - Task type, node, project/space, model, params and the mode they run in.
 * @returns The `POST /canvas/tasks` request body.
 */
export function buildOverwriteTaskPayload(
  input: OverwriteTaskInput,
): TaskCreateInput {
  return {
    task_type: input.taskType,
    model: input.model,
    params: paramsForMode(input.params, input.generation.declared, input.generation.mode),
    node_ids: [input.nodeId],
    project_id: input.projectId,
    space_id: input.spaceId,
    source: 'task',
    target_node_id: input.nodeId,
    mode: 'overwrite',
    // A run of several results says so beside the task type (inner#2037); a run of one sends nothing extra.
    ...(input.outputCount !== undefined && input.outputCount !== 1 && { output_count: input.outputCount }),
  };
}
