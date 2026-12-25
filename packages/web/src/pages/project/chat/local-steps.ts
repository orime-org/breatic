// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a local Agent's program does with its own tools, as a reply keeps it
 * (inner#2487): a tool call named by its kind, so no tool of ours is taken
 * for one of them.
 */

import type { LocalToolKind } from '@breatic/shared';

const PREFIX = 'local_';

/** Every kind, so one a later client sends is told apart from ours. */
const KINDS: Readonly<Record<LocalToolKind, true>> = { command: true, write: true, read: true, web: true, plan: true, other: true };

/**
 * The name a step is kept under.
 * @param kind - What the program does.
 * @returns The name.
 */
export function localStepName(kind: LocalToolKind): string {
  return PREFIX + kind;
}

/**
 * What a kept step does.
 * @param name - The name a tool call is kept under.
 * @returns Its kind, or null when it is no step of a program's own.
 */
export function localStepKind(name: string): LocalToolKind | null {
  const kind = name.startsWith(PREFIX) ? name.slice(PREFIX.length) : '';
  return kind in KINDS ? (kind as LocalToolKind) : null;
}

/** Where a change a local Agent made is, as the reply keeps it: the Space, and the nodes when it is on a canvas. */
export interface LandedStep {
  spaceId: string;
  nodeIds?: string[];
}
