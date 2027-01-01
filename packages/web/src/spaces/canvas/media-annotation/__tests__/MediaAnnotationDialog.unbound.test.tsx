// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2222 A6: a note selected while the presented video is not bound yet pauses and moves the place the player hands
 * over, and the playhead lands on the note's frame once the picture binds.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import type { MediaPlayerVideoSnapshot } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { frameSeek } from '@web/spaces/canvas/media-annotation/media-annotation-list';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

const GRID = { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 };
const { FRAME, SRC } = vi.hoisted(() => ({ FRAME: 120 * 1001 / 30000, SRC: 'https://assets.example.test/clip.mp4' }));

const stub = vi.hoisted(() => ({
  handle: null as unknown as { read: ReturnType<typeof vi.fn>; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; seek: ReturnType<typeof vi.fn>; setVolume: ReturnType<typeof vi.fn>; apply: ReturnType<typeof vi.fn> },
  onVideoBinding: null as ((snapshot: unknown) => void) | null,
}));

vi.mock('@web/data/yjs/manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/manager')>()),
  getDoc: () => new Y.Doc(),
}));
// One store for every render, as the real hook memoizes it.
const STORE = vi.hoisted(() => ({}));
vi.mock('@web/spaces/canvas/media-annotation/media-annotation-store', () => ({ useMediaAnnotationStore: () => STORE }));
// One array for every render, as the real hook keeps while nothing changes.
const THREADS = vi.hoisted(() => [{
  id: 't1', resolved: false, createdAt: new Date(0), updatedAt: new Date(0), deletedAt: undefined, reactions: [],
  metadata: { mediaAnchor: { media: SRC, time: { start: 2, end: 2 }, frame: FRAME, pin: { x: 0.5, y: 0.5 }, marks: [] } },
  comments: [{ id: 'c1', userId: 'u1', createdAt: new Date(0), updatedAt: new Date(0), reactions: [], metadata: {}, body: [{ type: 'paragraph', content: 'logo is late' }] }],
}]);
vi.mock('@web/spaces/document/use-threads', () => ({ useThreads: () => THREADS }));
// One result for every render, as the query keeps it while nothing changes.
const PRESENTATION = vi.hoisted(() => ({ source: { presentation: { display: { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 } } }, failure: null, query: { data: undefined } }));
vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({ useResolvedVideoPresentation: () => PRESENTATION }));
vi.mock('@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer', async () => {
  const ReactModule = await import('react');
  return {
    PresentedMediaPlayer: ReactModule.forwardRef(function Stub(props: { onVideoBinding?: (snapshot: unknown) => void }, ref: React.Ref<unknown>) {
      stub.onVideoBinding = props.onVideoBinding ?? null;
      ReactModule.useImperativeHandle(ref, () => stub.handle, []);
      return null;
    }),
  };
});

const node = { id: 'n1', type: 'video', data: { content: SRC, duration: 10, width: 640, height: 360, name: 'clip' } } as unknown as CanvasNodeView;
const toastWarning = vi.hoisted(() => vi.fn());
vi.mock('@web/lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/lib/toast')>();
  return { ...actual, toast: { ...actual.toast, warning: toastWarning } };
});

afterEach(() => vi.clearAllMocks());

describe('MediaAnnotationDialog before its picture is bound', () => {
  it('pauses and seeks through the player on select, and seeks it again once the picture binds', () => {
    stub.handle = { read: vi.fn(() => ({ time: 0, playing: true, muted: false, volume: 1 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() };
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={node} myRole='editor' viewerId='u1' readOnly={false} onClose={() => undefined} /></TooltipProvider></QueryClientProvider>);
    fireEvent.click(screen.getByTestId('media-annotation-item-t1'));
    // The dialog only commands the player; the player holds the place for the element it binds next (design 4.1).
    expect(stub.handle.pause).toHaveBeenCalled();
    expect(stub.handle.seek).toHaveBeenLastCalledWith(frameSeek(FRAME, GRID, 0));
    stub.handle.seek.mockClear();
    const element = document.createElement('video');
    const binding = { element, seek: vi.fn(), pause: vi.fn(), play: vi.fn(() => Promise.resolve()), getPresentedFrame: () => null, getSeekEpoch: () => 0 };
    act(() => stub.onVideoBinding?.({ status: 'ready', error: null, binding } as unknown as MediaPlayerVideoSnapshot));
    expect(stub.handle.seek).toHaveBeenLastCalledWith(frameSeek(FRAME, GRID, 0));
    expect(binding.seek).not.toHaveBeenCalled();
  });
});

// inner#2222 DD §7.1 writing: the strip shows the point being written, which I fixes where the playhead was.
describe('MediaAnnotationDialog writing a point', () => {
  it('draws the point set with I on the strip', () => {
    stub.handle = { read: vi.fn(() => ({ time: 0, playing: false, muted: false, volume: 1 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() };
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={node} myRole='editor' viewerId='u1' readOnly={false} onClose={() => undefined} /></TooltipProvider></QueryClientProvider>);
    expect(screen.queryByTestId('media-annotation-draft-mark')).toBeNull();
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
    const mark = screen.getByTestId('media-annotation-draft-mark');
    expect(screen.getByTestId('video-playback-track')).toContainElement(mark);
    expect(mark.style.left).toBe('0%');
  });
});

// inner#2222 DD §7.1 drop: a lock freezes every change to the node (node-gate.ts), so the dialog turns read-only and the draft goes
// without a question.
describe('MediaAnnotationDialog on a node that gets locked', () => {
  it('drops the point being written without asking and stops taking new ones', () => {
    stub.handle = { read: vi.fn(() => ({ time: 0, playing: false, muted: false, volume: 1 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() };
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    /**
     * The dialog over the node, locked or not.
     * @param locked - Whether the node is locked.
     * @returns The element.
     */
    const dialog = (locked: boolean): React.JSX.Element => <QueryClientProvider client={client}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={{ ...node, data: { ...node.data, locked } } as CanvasNodeView} myRole='editor' viewerId='u1' readOnly={false} onClose={() => undefined} /></TooltipProvider></QueryClientProvider>;
    const view = render(dialog(false));
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
    expect(screen.getByTestId('media-annotation-draft-mark')).toBeTruthy();
    view.rerender(dialog(true));
    expect(screen.queryByTestId('media-annotation-draft-mark')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
    expect(screen.queryByTestId('media-annotation-draft-mark')).toBeNull();
  });
  it.each([
    ['cancelling the words', false, (): void => { fireEvent.keyDown(screen.getByTestId('doc-comment-media-annotation-input'), { key: 'Escape' }); }],
    ['closing the dialog', true, (): void => { fireEvent.keyDown(document.body, { key: 'Escape' }); }],
  ])('takes back the discard question asked while %s, and closes the dialog when that was the ask', (_name, closes, ask) => {
    stub.handle = { read: vi.fn(() => ({ time: 0, playing: false, muted: false, volume: 1 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() };
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    const onClose = vi.fn();
    /**
     * The dialog over the node, locked or not.
     * @param locked - Whether the node is locked.
     * @returns The element.
     */
    const dialog = (locked: boolean): React.JSX.Element => <QueryClientProvider client={client}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={{ ...node, data: { ...node.data, locked } } as CanvasNodeView} myRole='editor' viewerId='u1' readOnly={false} onClose={onClose} /></TooltipProvider></QueryClientProvider>;
    const view = render(dialog(false));
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
    fillMentionBox(screen.getByTestId('doc-comment-media-annotation-input'), 'too dark');
    ask();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    view.rerender(dialog(true));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(closes ? 1 : 0);
  });
});

// inner#1040: what closes over the text being written hands the caret back to it.
describe('MediaAnnotationDialog asking whether to discard the words being written', () => {
  it.each([
    ['Escape in the box', (): void => { fireEvent.keyDown(screen.getByTestId('doc-comment-media-annotation-input'), { key: 'Escape' }); }],
    ['the close button', (): void => { const close = within(screen.getByTestId('media-annotation-dialog')).getByRole('button', { name: 'Close' }); close.focus(); fireEvent.click(close); }],
  ])('puts the user back in the box on Keep writing, asked by %s', async (_name, ask) => {
    write('too dark');
    ask();
    fireEvent.click(screen.getByRole('button', { name: 'Keep writing' }));
    const box = screen.getByTestId('doc-comment-media-annotation-input');
    await waitFor(() => expect(box).toHaveFocus());
    expect(mentionBoxText(box)).toBe('too dark');
  });

  it('leaves the box alone once the words are discarded', async () => {
    write('too dark');
    fireEvent.keyDown(screen.getByTestId('doc-comment-media-annotation-input'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('media-annotation-discard'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.getByTestId('doc-comment-media-annotation-input')).not.toHaveFocus();
  });

  /**
   * Opens the dialog and writes a note in it.
   * @param words - The note.
   */
  function write(words: string): void {
    stub.handle = { read: vi.fn(() => ({ time: 0, playing: false, muted: false, volume: 1 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() };
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={node} myRole='editor' viewerId='u1' readOnly={false} onClose={() => undefined} /></TooltipProvider></QueryClientProvider>);
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'i' });
    const box = screen.getByTestId('doc-comment-media-annotation-input');
    fillMentionBox(box, words);
    act(() => box.focus());
  }
});

// inner#2342: opened from a bell notice on a thread the list does not hold.
describe('MediaAnnotationDialog opened on a thread it does not list', () => {
  /**
   * Opens the dialog on one thread of a node.
   * @param content - What the node shows.
   * @param threadId - The thread asked for.
   * @param readOnly - Whether the user only reads.
   * @returns Nothing.
   */
  function openOn(content: string, threadId: string, readOnly = false): void {
    stub.handle = { read: vi.fn(() => ({ time: 0, playing: false, muted: false, volume: 1 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() };
    const shown = { ...node, data: { ...node.data, content } } as unknown as CanvasNodeView;
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={shown} myRole={readOnly ? 'viewer' : 'editor'} viewerId='u1' readOnly={readOnly} initialThreadId={threadId} onClose={() => undefined} /></TooltipProvider></QueryClientProvider>);
  }

  it('says a thread on media the node no longer shows is on an earlier version', () => {
    openOn('https://assets.example.test/clip-v2.mp4', 't1');
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith('This annotation is on an earlier version. Restore it from History to see it');
  });

  it('tells a viewer, who cannot restore, only where the thread is', () => {
    openOn('https://assets.example.test/clip-v2.mp4', 't1', true);
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith('This annotation is on an earlier version');
  });

  it('says a thread that is not there was deleted', () => {
    openOn(SRC, 'gone');
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(String(toastWarning.mock.calls[0]?.[0])).toMatch(/deleted|threadGone/i);
  });
});
