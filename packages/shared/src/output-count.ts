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
