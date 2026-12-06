// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { canvasesOldestFirst } from '@web/spaces/canvas/place-on-canvas';

/** One canvas the proposal card offers to place on. */
export interface CanvasMenuRow {
  id: string;
  name: string;
  /** The canvas in front, listed first. */
  current: boolean;
}

/**
 * The canvases a proposal card offers (inner#2193): the open canvas first and marked, then the Project's other
 * canvases oldest first.
 * @param spaces - The Project's Spaces.
 * @param activeSpaceId - The Space in front, if any.
 * @returns The rows, in order.
 * @throws {never} Never.
 */
export function canvasMenuRows(spaces: readonly ProjectSpace[], activeSpaceId: string | null): CanvasMenuRow[] {
  const canvases = canvasesOldestFirst(spaces);
  const current = canvases.find((space) => space.id === activeSpaceId);
  return [
    ...(current === undefined ? [] : [{ id: current.id, name: current.name, current: true }]),
    ...canvases.filter((space) => space !== current).map((space) => ({ id: space.id, name: space.name, current: false })),
  ];
}
