// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The "Assign to Agent" entry on a media annotation's card (inner#2413 design 1.4, 3.7): the dialog's card is the
 * Document comment card (`ThreadStoreCard`), and it offers the entry to an Editor or the Owner on an open thread. A
 * Commenter or a Viewer never sees it, nor does anyone on a locked node, whose annotations take no reply, or on a
 * resolved thread.
 *
 * Assumed: the entry's trigger carries `data-testid='annotation-assign'`, as on the Document card.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { bodyFromMentionText, type ProjectRole } from '@breatic/shared';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { AssignPage, assignToScout, seedAgents } from '@web/test-utils/assign-page';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';

const { SRC } = vi.hoisted(() => ({ SRC: 'https://assets.example.test/still.png' }));

vi.mock('@web/data/yjs/manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/manager')>()),
  getDoc: () => new Y.Doc(),
}));
const STORE = vi.hoisted(() => ({}));
vi.mock('@web/spaces/canvas/media-annotation/media-annotation-store', () => ({ useMediaAnnotationStore: () => STORE }));
const THREADS = vi.hoisted((): unknown[] => []);
vi.mock('@web/spaces/document/use-threads', () => ({ useThreads: () => THREADS }));

const { assign } = vi.hoisted(() => ({ assign: vi.fn() }));
vi.mock('@web/features/annotation-assign/assign-to-agent', () => ({ assignToAgent: assign }));
vi.mock('@web/data/use-user-profiles', () => ({ useUserProfiles: () => new Map([['u2', { id: 'u2', name: 'Bo', avatarUrl: null }]]) }));

const node = { id: 'n1', type: 'image', data: { content: SRC, width: 640, height: 360, name: 'still' } } as unknown as CanvasNodeView;

/**
 * One annotation thread on the picture.
 * @param resolved - Whether it is resolved.
 * @returns The thread.
 */
function thread(resolved: boolean): unknown {
  return {
    type: 'thread',
    id: 't1',
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
    resolved,
    metadata: { mediaAnchor: { media: SRC, time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] } },
    comments: [{ type: 'comment', id: 'c1', userId: 'u2', createdAt: new Date(1000), updatedAt: new Date(1000), reactions: [], metadata: undefined, body: bodyFromMentionText('cut here') }],
  };
}

afterEach(() => {
  THREADS.length = 0;
  vi.clearAllMocks();
});

/**
 * Open the dialog on its one annotation, the way the canvas does for a role.
 * @param role - The user's role.
 * @param opts - The node's lock and the thread's state.
 * @param opts.locked - Whether the node is locked.
 * @param opts.resolved - Whether the thread is resolved.
 */
function open(role: ProjectRole, { locked = false, resolved = false }: { locked?: boolean; resolved?: boolean } = {}): void {
  THREADS.push(thread(resolved));
  const shown = { ...node, data: { ...node.data, locked } } as CanvasNodeView;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <TooltipProvider>
        <AssignPage><MediaAnnotationDialog projectId='p1' spaceId='s1' node={shown} myRole={role} viewerId='u1' readOnly={!(role === 'owner' || role === 'editor')} initialThreadId='t1' onClose={() => undefined} /></AssignPage>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('MediaAnnotationDialog — Assign to Agent on the card', () => {
  for (const role of ['editor', 'owner'] as const) {
    it(`is on the open thread's card for an ${role}`, () => {
      open(role);
      expect(screen.getByTestId('media-annotation-card')).toBeInTheDocument();
      expect(screen.getByTestId('annotation-assign')).toBeInTheDocument();
    });
  }

  for (const role of ['commenter', 'viewer'] as const) {
    it(`is not there for a ${role}`, () => {
      open(role);
      expect(screen.getByTestId('media-annotation-card')).toBeInTheDocument();
      expect(screen.queryByTestId('annotation-assign')).toBeNull();
    });
  }

  it('is not there on a locked node, even for an Editor', () => {
    open('editor', { locked: true });
    expect(screen.getByTestId('media-annotation-card')).toBeInTheDocument();
    expect(screen.queryByTestId('annotation-assign')).toBeNull();
  });

  it('is not there on a resolved thread', () => {
    open('editor', { resolved: true });
    expect(screen.getByTestId('media-annotation-card')).toBeInTheDocument();
    expect(screen.queryByTestId('annotation-assign')).toBeNull();
  });

  it('hands the picked Agent the thread: its words, who wrote them, and where on the picture it points', async () => {
    seedAgents();
    open('editor');
    await assignToScout(screen.getByTestId('media-annotation-card'));
    expect(assign).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ projectId: 'p1', conversationId: 'c1' }));
    expect(assign.mock.calls[0][0].chip.data_snapshot).toMatchObject({
      spaceId: 's1',
      target: { surface: 'canvas-media', nodeId: 'n1', threadId: 't1' },
      comments: [{ author: 'Bo', text: 'cut here' }],
      anchor: { time: null, frame: null, pin: { x: 0.5, y: 0.5 }, marks: [] },
      resolved: false,
    });
  });
});
