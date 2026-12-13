// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, a guard: of what is open when the right to edit is lost, a media node's annotation dialog
 * stays, so a user whose role goes down to Commenter goes on reading and writing in it.
 */
import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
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

afterEach(() => vi.restoreAllMocks());

describe('MediaAnnotationDialog once the right to edit is lost (inner#2291)', () => {
  it('guard: stays open with the annotation being written, is not asked to close, and says nothing', () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const tree = (mayEdit: boolean): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EditRightProvider value={mayEdit}>
            <MediaAnnotationDialog projectId='p1' spaceId='s1' node={node} myRole={mayEdit ? 'editor' : 'commenter'} viewerId='u1' readOnly={!mayEdit} onClose={onClose} />
          </EditRightProvider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(true));
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
    expect(screen.getByTestId('media-annotation-draft-mark')).toBeInTheDocument();
    rerender(tree(false));
    expect(screen.getByTestId('media-annotation-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('media-annotation-draft-mark')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });
});
