// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2222: a media node with open annotations on what it shows carries a mark with their count, which opens them;
 * with none open it carries nothing, the node menu being the way in.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { MediaAnnotationBadge } from '@web/spaces/canvas/media-annotation/MediaAnnotationBadge';
import { NodeIdContext } from '@web/spaces/canvas/nodes/_shared/node-id-context';

const held = vi.hoisted(() => ({ doc: null as unknown as Y.Doc, open: vi.fn() }));
vi.mock('@web/data/yjs/manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/manager')>()),
  getDoc: () => held.doc,
}));
vi.mock('@web/spaces/canvas/canvas-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/spaces/canvas/canvas-context')>()),
  useCanvasContext: () => ({ projectId: 'p1', spaceId: 's1' }),
  useCanvasSession: (select: (s: { setMediaAnnotationNode: (id: string | null) => void }) => unknown) => select({ setMediaAnnotationNode: held.open }),
}));

const PICTURE = 'https://assets.example.test/still.png';

/**
 * A thread as the store keeps it.
 * @param id - Its id.
 * @param media - What it is on.
 * @param resolved - Whether it is resolved.
 * @returns The thread.
 */
function thread(id: string, media: string, resolved = false): Record<string, unknown> {
  return {
    id, resolved, createdAt: 0, reactions: [],
    metadata: { mediaAnchor: { media, time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] } },
    comments: [{ id: `${id}-c`, userId: 'u1', createdAt: 0, reactions: [], metadata: {}, body: [{ type: 'paragraph', content: 'words' }] }],
  };
}

/**
 * A canvas document with one picture node and its thread map.
 * @returns The thread map.
 */
function seed(): Y.Map<unknown> {
  held.doc = new Y.Doc();
  const node = new Y.Map<unknown>();
  const data = new Y.Map<unknown>();
  const threads = new Y.Map<unknown>();
  held.doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).set('n1', node);
  node.set('data', data);
  data.set(MEDIA_ANNOTATION_THREADS_KEY, threads);
  return threads;
}

/** Render the mark on the picture node. */
function show(): void {
  render(<TooltipProvider><NodeIdContext.Provider value='n1'><MediaAnnotationBadge kind='image' content={PICTURE} /></NodeIdContext.Provider></TooltipProvider>);
}

afterEach(() => vi.clearAllMocks());

describe('MediaAnnotationBadge', () => {
  it('shows nothing while no note on the picture is open', () => {
    const threads = seed();
    threads.set('t1', thread('t1', PICTURE, true));
    threads.set('t2', thread('t2', 'https://assets.example.test/other.png'));
    show();
    expect(screen.queryByTestId('media-annotation-badge')).toBeNull();
  });

  it('counts the open notes on what the node shows, and follows them', () => {
    const threads = seed();
    threads.set('t1', thread('t1', PICTURE));
    threads.set('t2', thread('t2', PICTURE));
    threads.set('t3', thread('t3', PICTURE, true));
    show();
    expect(screen.getByTestId('media-annotation-badge').textContent).toBe('2');
    act(() => threads.set('t1', thread('t1', PICTURE, true)));
    expect(screen.getByTestId('media-annotation-badge').textContent).toBe('1');
    act(() => threads.set('t2', thread('t2', PICTURE, true)));
    expect(screen.queryByTestId('media-annotation-badge')).toBeNull();
  });

  it('opens the node\'s annotations when pressed', () => {
    seed().set('t1', thread('t1', PICTURE));
    show();
    fireEvent.click(screen.getByTestId('media-annotation-badge'));
    expect(held.open).toHaveBeenCalledWith('n1');
  });
});
