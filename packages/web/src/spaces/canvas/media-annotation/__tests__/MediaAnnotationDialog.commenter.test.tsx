// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7: a media node's annotation dialog lets a Commenter write, though their canvas is read-only to
 * them; a lock still freezes the node's annotations for everyone, and a Viewer still only reads.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { ProjectRole } from '@breatic/shared';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';

const { SRC } = vi.hoisted(() => ({ SRC: 'https://assets.example.test/clip.mp4' }));

vi.mock('@web/data/yjs/manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/manager')>()),
  getDoc: () => new Y.Doc(),
}));
const STORE = vi.hoisted(() => ({}));
vi.mock('@web/spaces/canvas/media-annotation/media-annotation-store', () => ({ useMediaAnnotationStore: () => STORE }));
const THREADS = vi.hoisted((): unknown[] => []);
vi.mock('@web/spaces/document/use-threads', () => ({ useThreads: () => THREADS }));
const PRESENTATION = vi.hoisted(() => ({ source: { presentation: { display: { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 } } }, failure: null, query: { data: undefined } }));
vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({ useResolvedVideoPresentation: () => PRESENTATION }));
const handle = vi.hoisted(() => ({ read: () => ({ time: 0, playing: false, muted: false, volume: 1 }), play: (): void => undefined, pause: (): void => undefined, seek: (): void => undefined, setVolume: (): void => undefined, apply: (): void => undefined }));
vi.mock('@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer', async () => {
  const ReactModule = await import('react');
  return {
    PresentedMediaPlayer: ReactModule.forwardRef(function Stub(_props: unknown, ref: React.Ref<unknown>) {
      ReactModule.useImperativeHandle(ref, () => handle, []);
      return null;
    }),
  };
});

const node = { id: 'n1', type: 'video', data: { content: SRC, duration: 10, width: 640, height: 360, name: 'clip' } } as unknown as CanvasNodeView;

afterEach(() => vi.clearAllMocks());

/**
 * Open the dialog the way the canvas does for a role: read-only content for anyone below Editor.
 * @param role - The user's role.
 * @param locked - Whether the node is locked.
 */
function open(role: ProjectRole, locked = false): void {
  const shown = { ...node, data: { ...node.data, locked } } as CanvasNodeView;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <TooltipProvider>
        <MediaAnnotationDialog projectId='p1' spaceId='s1' node={shown} myRole={role} viewerId='u1' readOnly={!(role === 'owner' || role === 'editor')} onClose={() => undefined} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * Press I, which sets the point a new annotation is written at.
 * @returns Whether a point is being written.
 */
function startsAPoint(): boolean {
  fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
  return screen.queryByTestId('media-annotation-draft-mark') !== null;
}

describe('MediaAnnotationDialog by role (inner#2291)', () => {
  it('lets a Commenter start writing an annotation', () => {
    open('commenter');
    expect(startsAPoint()).toBe(true);
  });

  it('still refuses a Commenter on a locked node', () => {
    open('commenter', true);
    expect(startsAPoint()).toBe(false);
  });

  it('still refuses a Viewer', () => {
    open('viewer');
    expect(startsAPoint()).toBe(false);
  });

  it('lets an Editor write, as today', () => {
    open('editor');
    expect(startsAPoint()).toBe(true);
  });
});
