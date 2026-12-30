// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a deployment calls to pause new generation, see what is still running and resume (inner#2522). The pause
 * itself is core's `generationAdmissionRepo`; the counts come from the repositories that own their tables and from
 * the account consumer registry, and carry no ids, users or content.
 */
import { countAccountConsumers, generationAdmissionRepo, type PauseAnswer, type ResumeAnswer } from "@breatic/core";
import { countOpenTasks } from "@domain/task/task.repo.js";
import { countOpen as countOpenTimelineExecutions } from "@domain/timeline/timeline-execution.repo.js";
import { countOpenOperations } from "@domain/understand/operation.repo.js";

/** The work still running, as aggregate counts. */
export interface GenerationAdmissionCounts {
  openTasks: number;
  openTimelineExecutions: number;
  openLongMediaOperations: number;
  activeAgentRuns: number;
  activeTextToolRuns: number;
}

/** Whether new generation is paused, since when and by whom, and what still runs. */
export interface GenerationAdmissionStatus {
  paused: boolean;
  pausedAt: string | null;
  pausedBy: string | null;
  pausedSeconds: number | null;
  counts: GenerationAdmissionCounts;
  /** Every count is zero. */
  idle: boolean;
}

/**
 * Pause new generation.
 * @param operator - Who pauses.
 * @returns The open pause and whether it was already open.
 * @throws {ValidationError} When the operator name is not 1–128 visible characters.
 * @throws {Error} When the pause cannot be written.
 */
export async function pause(operator: string): Promise<PauseAnswer> {
  return generationAdmissionRepo.pause(operator);
}

/**
 * Resume new generation.
 * @param operator - Who resumes.
 * @returns When and by whom the pause closed, or that none was open.
 * @throws {ValidationError} When the operator name is not 1–128 visible characters.
 * @throws {Error} When the resume cannot be written.
 */
export async function resume(operator: string): Promise<ResumeAnswer> {
  return generationAdmissionRepo.resume(operator);
}

/**
 * Read the pause and the work still running; read after a pause returns, it counts every run admitted before it.
 * @returns The status.
 * @throws {Error} When the database or the consumer registry cannot be read.
 */
export async function status(): Promise<GenerationAdmissionStatus> {
  const [open, openTasks, openTimelineExecutions, openLongMediaOperations, consumers] = await Promise.all([
    generationAdmissionRepo.readPause(),
    countOpenTasks(),
    countOpenTimelineExecutions(),
    countOpenOperations(),
    countAccountConsumers(["agent", "agent-admission", "text"]),
  ]);
  const counts: GenerationAdmissionCounts = {
    openTasks,
    openTimelineExecutions,
    openLongMediaOperations,
    activeAgentRuns: (consumers.agent ?? 0) + (consumers["agent-admission"] ?? 0),
    activeTextToolRuns: consumers.text ?? 0,
  };
  return {
    paused: open !== null,
    pausedAt: open === null ? null : open.pausedAt.toISOString(),
    pausedBy: open?.pausedBy ?? null,
    pausedSeconds: open === null ? null : Math.max(0, Math.floor((Date.now() - open.pausedAt.getTime()) / 1000)),
    counts,
    idle: Object.values(counts).every((n) => n === 0),
  };
}
