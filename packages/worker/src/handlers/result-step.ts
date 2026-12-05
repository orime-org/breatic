// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { upstreamStepRepo } from "@breatic/domain";

/** The marker a result step of a generation asking for several results carries in its output (inner#2037). */
export const RESULT_STEP = "generationResult";

/**
 * A cell's result step.
 * @param taskId - The task.
 * @param index - The cell, its result step's position.
 * @returns The step, or undefined when the task has none at that place.
 */
export async function cellStep(taskId: string, index: number): Promise<upstreamStepRepo.UpstreamStep | undefined> {
  return (await upstreamStepRepo.listSteps(taskId)).find((step) => step.position === index && step.output.type === RESULT_STEP);
}

/**
 * Whether a cell is past its send: its vendor returned, or it ended.
 * @param step - The cell's result step.
 * @returns True when nothing is left to send for it.
 */
export function cellAnswered(step: Pick<upstreamStepRepo.UpstreamStep, "status" | "output">): boolean {
  return step.status === "done" || step.status === "failed" || (step.output as { runDone?: unknown }).runDone !== undefined;
}
