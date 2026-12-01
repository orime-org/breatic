// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from "vitest";

import { canvasRunCreateSchema, fromNodeIdsOf } from "@shared/canvas/run-plan.js";
import { taskCreateSchema } from "@shared/schemas/api.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SPACE = "22222222-2222-4222-8222-222222222222";
const CONVERSATION = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

/**
 * One step's request, as the browser builds it for a node.
 * @param nodeId - The node it writes to.
 * @param params - Its params.
 * @returns The request body.
 */
function request(nodeId: string, params: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_type: "image",
    model: "some-model",
    params: { prompt: "a picture", ...params },
    node_ids: [nodeId],
    project_id: PROJECT,
    space_id: SPACE,
    target_node_id: nodeId,
    mode: "overwrite",
  };
}

/**
 * A run body around some steps.
 * @param steps - The steps.
 * @returns The body.
 */
function run(steps: unknown[]): Record<string, unknown> {
  return { conversation_id: CONVERSATION, tool_call_id: "call_1", project_id: PROJECT, space_id: SPACE, steps };
}

describe("fromNodeIdsOf", () => {
  it("finds every upstream a step's params name, in a list or as a single value", () => {
    const params = { prompt: "x", images: ["https://cdn/x.png", { $fromNode: A }], audio: { $fromNode: B } };
    expect(fromNodeIdsOf(params)).toEqual([A, B]);
  });

  it("names an upstream once however often it is used", () => {
    expect(fromNodeIdsOf({ images: [{ $fromNode: A }], first_frame: { $fromNode: A } })).toEqual([A]);
  });

  it("finds none in params that only carry addresses", () => {
    expect(fromNodeIdsOf({ prompt: "x", images: ["https://cdn/x.png"] })).toEqual([]);
  });
});

describe("canvasRunCreateSchema", () => {
  it("takes a chain whose placeholders name steps of the same run", () => {
    const body = run([
      { step: 0, node_id: A, request: request(A) },
      { step: 1, node_id: B, request: request(B, { images: [{ $fromNode: A }] }) },
    ]);
    const parsed = canvasRunCreateSchema.parse(body);
    expect(parsed.steps.map((s) => s.node_id)).toEqual([A, B]);
    expect(parsed.steps[1]?.request.params.images).toEqual([{ $fromNode: A }]);
  });

  it("refuses a placeholder naming a node outside the run", () => {
    const body = run([{ step: 0, node_id: B, request: request(B, { images: [{ $fromNode: C }] }) }]);
    expect(canvasRunCreateSchema.safeParse(body).success).toBe(false);
  });

  it("refuses a run whose steps wait on each other in a ring", () => {
    const body = run([
      { step: 0, node_id: A, request: request(A, { images: [{ $fromNode: B }] }) },
      { step: 1, node_id: B, request: request(B, { images: [{ $fromNode: A }] }) },
    ]);
    expect(canvasRunCreateSchema.safeParse(body).success).toBe(false);
  });

  it("refuses a step that waits on itself", () => {
    const body = run([{ step: 0, node_id: A, request: request(A, { images: [{ $fromNode: A }] }) }]);
    expect(canvasRunCreateSchema.safeParse(body).success).toBe(false);
  });

  it("refuses two steps on one node, and two steps with one proposal index", () => {
    const sameNode = run([
      { step: 0, node_id: A, request: request(A) },
      { step: 1, node_id: A, request: request(A) },
    ]);
    const sameStep = run([
      { step: 0, node_id: A, request: request(A) },
      { step: 0, node_id: B, request: request(B) },
    ]);
    expect(canvasRunCreateSchema.safeParse(sameNode).success).toBe(false);
    expect(canvasRunCreateSchema.safeParse(sameStep).success).toBe(false);
  });

  it("refuses a step whose request writes to another node than the step names", () => {
    const body = run([{ step: 0, node_id: A, request: request(B) }]);
    expect(canvasRunCreateSchema.safeParse(body).success).toBe(false);
  });

  it("refuses a step whose request targets another Space or Project than the run", () => {
    const otherSpace = run([{ step: 0, node_id: A, request: { ...request(A), space_id: "44444444-4444-4444-8444-444444444444" } }]);
    expect(canvasRunCreateSchema.safeParse(otherSpace).success).toBe(false);
  });

  it("refuses an empty run", () => {
    expect(canvasRunCreateSchema.safeParse(run([])).success).toBe(false);
  });
});

describe("taskCreateSchema and placeholders", () => {
  it("refuses a single run whose params carry a placeholder: only a run's steps may wait on another node", () => {
    expect(taskCreateSchema.safeParse(request(A, { images: [{ $fromNode: B }] })).success).toBe(false);
  });
});
