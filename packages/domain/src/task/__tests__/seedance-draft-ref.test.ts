// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The one reader of a Seedance 2.5 draft's gateway reference (inner#2410 design 5.3): the server's admission of a
 * final and the worker's run of it read the same `draftRefOf`. A draft of several results keeps each result's
 * reference on that result's step (`task_upstream_steps`, position = result index, output type `generationResult`);
 * a draft of one keeps it on the task row (`tasks.result.draftRef`), which only result 0 can name.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getTaskById: vi.fn(), listSteps: vi.fn() }));

vi.mock("@domain/task/task.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), getTaskById: h.getTaskById }));
vi.mock("@domain/task/upstreamStep.repo.js", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), listSteps: h.listSteps }));

const mod = await import("@domain/task/seedance-draft.js");
const domain = await import("@domain/index.js");

const TASK = "33333333-3333-4333-8333-333333333333";
const REF_0 = "orf_00000000000000000000000000000000";
const REF_1 = "orf_11111111111111111111111111111111";
const ROW_REF = "orf_rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr";

/** The reader, as the module exports it. */
type DraftRefOf = (taskId: string, resultIndex: number) => Promise<string | undefined>;

/**
 * The exported reader.
 * @returns It.
 */
function draftRefOf(): DraftRefOf {
  const fn = (mod as Record<string, unknown>).draftRefOf;
  expect(typeof fn, "draftRefOf is exported from seedance-draft.ts").toBe("function");
  return fn as DraftRefOf;
}

/**
 * A result step.
 * @param position - Its result index.
 * @param output - Its output.
 * @returns The step.
 */
function step(position: number, output: Record<string, unknown>): Record<string, unknown> {
  return { id: `s${position}`, taskId: TASK, position, kind: "generate", itemIndex: null, status: "done", predictionId: null, output };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getTaskById.mockResolvedValue({ id: TASK, status: "completed", result: { draftRef: ROW_REF } });
  h.listSteps.mockResolvedValue([]);
});

describe("draftRefOf", () => {
  it("reads the reference on the result step at that index", async () => {
    h.listSteps.mockResolvedValue([step(0, { type: "generationResult", draftRef: REF_0 }), step(1, { type: "generationResult", draftRef: REF_1 })]);
    expect(await draftRefOf()(TASK, 1)).toBe(REF_1);
    expect(await draftRefOf()(TASK, 0)).toBe(REF_0);
  });

  it("ignores a step at that index that is no result step, and falls back to the task row for result 0", async () => {
    h.listSteps.mockResolvedValue([step(0, { type: "modelCall", draftRef: REF_0 })]);
    expect(await draftRefOf()(TASK, 0)).toBe(ROW_REF);
  });

  it("reads the task row's reference for result 0 of a draft with no result steps", async () => {
    expect(await draftRefOf()(TASK, 0)).toBe(ROW_REF);
  });

  it("answers undefined for any other result of a draft with no result steps", async () => {
    expect(await draftRefOf()(TASK, 1)).toBeUndefined();
  });

  it("answers undefined for a result step that holds no reference, never the task row's", async () => {
    h.listSteps.mockResolvedValue([step(0, { type: "generationResult", error: "nsfw" })]);
    expect(await draftRefOf()(TASK, 0)).toBeUndefined();
  });

  it("answers undefined for a task that is gone or holds no reference", async () => {
    h.getTaskById.mockResolvedValue(null);
    expect(await draftRefOf()(TASK, 0)).toBeUndefined();
    h.getTaskById.mockResolvedValue({ id: TASK, status: "completed", result: { outputs: [] } });
    expect(await draftRefOf()(TASK, 0)).toBeUndefined();
  });
});

describe("the module's and the package's exports", () => {
  it("exports RESULT_STEP as the result steps' marker", () => {
    expect((mod as Record<string, unknown>).RESULT_STEP).toBe("generationResult");
  });

  it("hands draftRefOf, RESULT_STEP and storedClipSeconds out from the package entry, the same references", () => {
    const entry = domain as Record<string, unknown>;
    const own = mod as Record<string, unknown>;
    expect(typeof entry.draftRefOf).toBe("function");
    expect(entry.draftRefOf).toBe(own.draftRefOf);
    expect(entry.RESULT_STEP).toBe("generationResult");
    expect(entry.storedClipSeconds).toBe(own.storedClipSeconds);
  });
});
