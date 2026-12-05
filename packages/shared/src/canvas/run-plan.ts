// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's run (inner#2193): every generation on the placed group, sent to the server at once. A step whose
 * request takes another step's result carries `{ $fromNode: <node id> }` where that result's address goes, and the
 * server fills it in once that step has produced one. Checked here because the browser that builds a run and the
 * server that takes it must agree on what a run is.
 */

import { z } from "zod";

import { fromNodeIdsOf } from "@shared/canvas/from-node.js";
import { taskRequestSchema } from "@shared/schemas/api.js";

export { FROM_NODE_KEY, fromNodeIdsOf, isFromNode, mapParamValues, type FromNode } from "@shared/canvas/from-node.js";

/** The `tasks` queue job that releases a run step whose upstream steps have all ended; domain adds it, the worker takes it. */
export const RUN_STEP_JOB = "run-step";

/**
 * Whether the steps' waits form a ring: a step that waits, through any number of others, on itself.
 * @param waits - Each node's upstream nodes.
 * @returns Whether a ring exists.
 */
function hasRing(waits: ReadonlyMap<string, readonly string[]>): boolean {
  const done = new Set<string>();
  const onPath = new Set<string>();
  /**
   * Whether a ring passes through a node, walking its upstream nodes depth first.
   * @param node - The node.
   * @returns Whether a ring was found from it.
   */
  const visit = (node: string): boolean => {
    if (onPath.has(node)) return true;
    if (done.has(node)) return false;
    onPath.add(node);
    const ring = (waits.get(node) ?? []).some(visit);
    onPath.delete(node);
    done.add(node);
    return ring;
  };
  return [...waits.keys()].some(visit);
}

const runStepSchema = z.object({
  /** The node's index in the proposal. */
  step: z.number().int().min(0).max(999),
  node_id: z.string().uuid(),
  /** What `POST /canvas/tasks` takes for this node, with placeholders where another step's result goes. */
  request: taskRequestSchema,
});

export const canvasRunCreateSchema = z
  .object({
    project_id: z.string().uuid(),
    space_id: z.string().uuid(),
    steps: z.array(runStepSchema).min(1).max(200),
  })
  .superRefine((run, ctx) => {
    const nodes = new Set<string>();
    const indexes = new Set<number>();
    const waits = new Map<string, string[]>();
    run.steps.forEach((step, i) => {
      if (nodes.has(step.node_id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "two steps write to one node", path: ["steps", i, "node_id"] });
      if (indexes.has(step.step)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "two steps share one proposal index", path: ["steps", i, "step"] });
      nodes.add(step.node_id);
      indexes.add(step.step);
      if (step.request.target_node_id !== step.node_id || step.request.mode !== "overwrite") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a step writes over its own node", path: ["steps", i, "request"] });
      }
      if (step.request.project_id !== run.project_id || step.request.space_id !== run.space_id) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a step runs in the run's Project and Space", path: ["steps", i, "request"] });
      }
      waits.set(step.node_id, fromNodeIdsOf(step.request.params));
    });
    run.steps.forEach((step, i) => {
      if ((waits.get(step.node_id) ?? []).some((upstream) => !nodes.has(upstream))) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a placeholder names a node outside the run", path: ["steps", i, "request", "params"] });
      }
    });
    if (hasRing(waits)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "the steps wait on each other in a ring", path: ["steps"] });
  });
export type CanvasRunCreateInput = z.infer<typeof canvasRunCreateSchema>;
