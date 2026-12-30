// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A proposal card's run stores, on every step, whether the press came from mainland China (inner#2429 design 3.3),
 * beside the press's analytics consent: a step released later is admitted in the worker, outside the request, and is
 * judged by the region of the press that started it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  inMainland: vi.fn(),
  createTask: vi.fn(),
  open: vi.fn(),
  admitGenerationRun: vi.fn(),
}));

vi.mock("@breatic/core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The pause has its own integration tests (inner#2522); here nothing is paused.
  generationAdmissionRepo: { assertOpen: async () => {}, assertOpenNow: async () => {} },
  requestInMainlandChina: h.inMainland,
  currentConsent: () => ({ analytics: true, ads: false }),
  projectAuthService: { loadProjectRole: async () => "editor" },
  withActorAdmission: async (userId: string, callback: (tx: unknown, identity: unknown) => Promise<unknown>, version = 0) =>
    callback({}, { userId, accessVersion: version }),
  getNodeTaskConfig: () => ({ default_budget_ms: 7_200_000 }),
  getWorkerConfig: () => ({ job_attempts: 3 }),
}));
vi.mock("@domain/task/task.repo.js", () => ({ createTask: h.createTask, listWaitingOn: async () => [] }));
vi.mock("@domain/node-task/node-task.service.js", () => ({ open: h.open }));
vi.mock("@domain/node-task/node-task.repo.js", () => ({ markWaiting: async () => [], countsFor: async () => ({}), upstreamEnds: async () => [] }));
vi.mock("@domain/task/generation-rows.js", () => ({ publishCountsKeepingFailures: async () => undefined }));
vi.mock("@domain/task/running-slot.service.js", () => ({ failTask: vi.fn() }));
vi.mock("@domain/task/generation-admission.service.js", () => ({ admitGenerationRun: h.admitGenerationRun, refusedAfterError: vi.fn() }));
vi.mock("@domain/task/tasks-queue.js", () => ({ RUN_STEP_JOB: "run-step", runStepJobId: (id: string) => `run-step-${id}`, tasksQueue: () => ({ add: vi.fn() }) }));

import type { CanvasRunCreateInput } from "@breatic/shared";
import { startRun } from "@domain/task/run-step.service.js";

const PID = "11111111-1111-4111-8111-111111111111";
const SID = "22222222-2222-4222-9222-222222222222";
const A = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const B = "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12";

/** A card of two steps: B takes A's result, so it is released later. */
const RUN = {
  project_id: PID,
  space_id: SID,
  steps: [
    { step: 0, node_id: A, request: { project_id: PID, space_id: SID, task_type: "image", mode: "overwrite", target_node_id: A, model: "m", source: "task", params: { prompt: "a fox", relaxed_moderation: true } } },
    { step: 1, node_id: B, request: { project_id: PID, space_id: SID, task_type: "image", mode: "overwrite", target_node_id: B, model: "m", source: "task", params: { prompt: "night", images: [{ $fromNode: A }] } } },
  ],
} as unknown as CanvasRunCreateInput;

beforeEach(() => {
  vi.clearAllMocks();
  h.createTask.mockResolvedValue(undefined);
  h.open.mockResolvedValue({ id: "row", counts: {} });
  h.admitGenerationRun.mockResolvedValue({ outcome: "admitted", failures: [] });
});

describe("storing the press's region on a card's steps", () => {
  it.each([true, false])("writes pressedInMainland %s on every step, beside the consent", async (inMainland) => {
    h.inMainland.mockReturnValue(inMainland);
    await startRun({ userId: "user-1", accessVersion: 3, run: RUN });
    const stored = h.createTask.mock.calls.map(([data]) => (data as { params: Record<string, unknown> }).params);
    expect(stored).toHaveLength(2);
    for (const params of stored) {
      expect(params.pressedInMainland).toBe(inMainland);
      expect(params.analyticsConsent).toEqual({ analytics: true, ads: false });
    }
  });
});
