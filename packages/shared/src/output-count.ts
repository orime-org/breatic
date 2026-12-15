// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

// Kept apart from types/canvas-node.ts: the main entry reads these values at runtime, and the build chunk that
// module lands in also carries yjs, which would then reach every page's first download (verify-chunks).

/**
 * How many results one image, video, music or sound-effect generation may ask for (inner#2037).
 * Each result is one model request inside the same task.
 */
export const OUTPUT_COUNTS = [1, 2, 4] as const;

/**
 * The task types (a model's modality) whose run may ask for more than one of {@link OUTPUT_COUNTS} (inner#2037):
 * pictures, videos, and music and sound effects (`audio`). Speech and voice cloning (`tts`) make one result a run.
 */
export const OUTPUT_COUNT_TASK_TYPES: readonly string[] = ['image', 'video', 'audio'];

/** One of {@link OUTPUT_COUNTS}. */
export type OutputCount = (typeof OUTPUT_COUNTS)[number];

/** The counts a model's run may ask for, the count a node starts at, and how many results one model request makes. */
export interface ModelOutputCounts {
  readonly counts: readonly OutputCount[];
  readonly initial: OutputCount;
  readonly perRun: number;
}

/**
 * A model's own result counts (inner#2370): a model whose one request makes several results (Suno's two songs, its
 * catalog `outputs_per_run`) offers only multiples of that, from one request's worth; every other model offers them all from one.
 * @param perRun - How many results one request of the model makes; absent for one.
 * @returns The counts on offer, the starting count and the results per request.
 */
export function outputCountsFor(perRun: number | undefined): ModelOutputCounts {
  const per = perRun ?? 1;
  const counts = OUTPUT_COUNTS.filter((count) => count % per === 0);
  return { counts, initial: counts[0] ?? 1, perRun: per };
}

/**
 * The count a run asks for: the one held when the model offers it, else the model's starting count.
 * @param held - What a node or a request holds.
 * @param perRun - How many results one request of the model makes; absent for one.
 * @returns The count.
 */
export function outputCountFor(held: unknown, perRun: number | undefined): OutputCount {
  const { counts, initial } = outputCountsFor(perRun);
  return counts.find((count) => count === held) ?? initial;
}

/**
 * How many model requests a run of this count sends.
 * @param count - The results the run asks for.
 * @param perRun - How many results one request of the model makes; absent for one.
 * @returns The requests.
 */
export function requestsFor(count: number, perRun: number | undefined): number {
  return Math.ceil(count / (perRun ?? 1));
}
