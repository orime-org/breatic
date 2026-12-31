// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a deployment calls to pause new generation, see what is still running and resume (inner#2522). The pause
 * itself is core's `generationAdmissionRepo`; the counts come from the repositories that own their tables and from
 * the account consumer registry, and carry no ids, users or content.
 */
import { ACCOUNT_CONSUMER_KIND, countAccountConsumers, generationAdmissionRepo, listChatAwaitingReads, publishChatAwaitingRead, type PauseAnswer, type ResumeAnswer } from "@breatic/core";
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

/** What a resume came to, and how many Agent turns paused at a read were told again. */
export interface ResumeWithReads extends ResumeAnswer {
  /** Waiting reads announced again after the pause closed. */
  announcedReads: number;
  /** Waiting reads whose announcement could not be sent, or null when they could not be listed; their pages answer at their next opening. */
  unannouncedReads: number | null;
  /** The first failure behind `unannouncedReads`, for the caller to log; absent when every announcement went out. */
  announceError?: unknown;
}

/**
 * Resume new generation, then announce again every Agent turn paused at a read: a page that answered one while
 * paused let it go, and answers once it hears of it (design 3.4). Nothing is announced when no pause was open.
 * @param operator - Who resumes.
 * @returns When and by whom the pause closed, or that none was open, with what was announced.
 * @throws {ValidationError} When the operator name is not 1–128 visible characters.
 * @throws {Error} When the resume cannot be written.
 */
export async function resume(operator: string): Promise<ResumeWithReads> {
  const answer = await generationAdmissionRepo.resume(operator);
  if (!answer.wasPaused) return { ...answer, announcedReads: 0, unannouncedReads: 0 };
  // The pause is already lifted: a failure to announce is reported, not thrown, so the resume is not taken for failed.
  let waiting: Awaited<ReturnType<typeof listChatAwaitingReads>>;
  try { waiting = await listChatAwaitingReads(); } catch (announceError) {
    return { ...answer, announcedReads: 0, unannouncedReads: null, announceError };
  }
  const sent = await Promise.allSettled(waiting.map((read) => publishChatAwaitingRead(read)));
  const announcedReads = sent.filter((result) => result.status === "fulfilled").length;
  const failed = sent.find((result): result is PromiseRejectedResult => result.status === "rejected");
  return { ...answer, announcedReads, unannouncedReads: sent.length - announcedReads, ...(failed ? { announceError: failed.reason as unknown } : {}) };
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
    countAccountConsumers(Object.values(ACCOUNT_CONSUMER_KIND)),
  ]);
  const counts: GenerationAdmissionCounts = {
    openTasks,
    openTimelineExecutions,
    openLongMediaOperations,
    activeAgentRuns: (consumers[ACCOUNT_CONSUMER_KIND.agent] ?? 0) + (consumers[ACCOUNT_CONSUMER_KIND.agentAdmission] ?? 0),
    activeTextToolRuns: consumers[ACCOUNT_CONSUMER_KIND.text] ?? 0,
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
