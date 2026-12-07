// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { act, fireEvent } from '@testing-library/react';

import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import type * as React from 'react';

import type * as canvasSpace from '@web/data/yjs/canvas-space';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';

/** The canvas nodes `useCanvasSpace` hands back. */
export type Nodes = ReturnType<typeof canvasSpace.useCanvasSpace>['nodes'];

/**
 * Builds the shape `useCanvasSpace` returns.
 *
 * The default is a remote write; a spec that means "this client did it"
 * passes true.
 * @param nodes - The canvas nodes to mirror.
 * @param lastWriteWasLocal - Whether this client made the latest write.
 * @returns The mocked space value.
 */
export function mockSpace(
  nodes: Nodes,
  lastWriteWasLocal = false,
): ReturnType<typeof canvasSpace.useCanvasSpace> {
  return {
    nodes,
    edges: [],
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    deletedByPeer: () => false,
    getLastWriteWasLocal: () => lastWriteWasLocal,
  };
}

/**
 * Mounts the canvas and hands back a re-render that makes it re-read the
 * mocked space, which is how a write to the document reaches this component.
 *
 * A re-render, not a remount, so local state inside `CanvasSpaceInner`
 * survives it.
 * @param readOnly - Read on every render, so a re-render can take the user's
 *   editing rights away.
 * @returns A re-render callback.
 */
export function renderSpace(readOnly: () => boolean = () => false): () => void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // A fresh element each time: passing the same element object back to
  // rerender lets React bail out of the whole subtree, so the component would
  // never re-read the mocked space.
  const tree = (): React.ReactElement => (
    <QueryClientProvider client={client}>
      <CanvasSpace projectId='p' spaceId='s' readOnly={readOnly()} />
    </QueryClientProvider>
  );
  const r = renderWithTooltips(tree());
  return () => {
    act(() => r.rerender(tree()));
  };
}

/**
 * Clicks a node element by id.
 * @param id - The node id.
 * @returns Nothing.
 */
export function clickNode(id: string): void {
  act(() => {
    fireEvent.click(
      document.querySelector(`.react-flow__node[data-id="${id}"]`)!,
    );
  });
}

/**
 * An idle image node at a given x, with optional data overrides.
 * @param id - The node id.
 * @param x - The x position.
 * @param over - Data fields to override.
 * @returns The node.
 */
export function image(id: string, x: number, over = {}): Nodes[number] {
  return {
    id,
    type: 'image',
    position: { x, y: 0 },
    data: { content: `${id}.png`, handling: false, ...over },
  } as Nodes[number];
}
