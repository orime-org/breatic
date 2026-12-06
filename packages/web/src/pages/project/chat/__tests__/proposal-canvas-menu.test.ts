// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The canvases the proposal card offers to place on (inner#2193): the open canvas first and marked, then the
 * Project's other canvases oldest first; the "New canvas" row is the card's own, after these.
 */

import { describe, expect, it } from 'vitest';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { canvasMenuRows } from '@web/pages/project/chat/proposal-canvas-menu';

const SPACES: ProjectSpace[] = [
  { id: 'doc', name: 'Script', type: 'document', createdAt: 1 },
  { id: 'c3', name: 'Covers', type: 'canvas', createdAt: 30 },
  { id: 'c1', name: 'Storyboard', type: 'canvas', createdAt: 10 },
  { id: 'c2', name: 'Voice', type: 'canvas', createdAt: 20 },
];

describe('canvasMenuRows', () => {
  it('puts the open canvas first and marks it, then the others oldest first', () => {
    expect(canvasMenuRows(SPACES, 'c2')).toEqual([
      { id: 'c2', name: 'Voice', current: true },
      { id: 'c1', name: 'Storyboard', current: false },
      { id: 'c3', name: 'Covers', current: false },
    ]);
  });

  it('marks none when the Space in front is not a canvas', () => {
    expect(canvasMenuRows(SPACES, 'doc')).toEqual([
      { id: 'c1', name: 'Storyboard', current: false },
      { id: 'c2', name: 'Voice', current: false },
      { id: 'c3', name: 'Covers', current: false },
    ]);
  });

  it('marks none when no Space is in front', () => {
    expect(canvasMenuRows(SPACES, null).map((row) => row.current)).toEqual([false, false, false]);
  });

  it('lists nothing for a Project without a canvas', () => {
    expect(canvasMenuRows([SPACES[0]!], 'doc')).toEqual([]);
  });
});
