// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's new-note box while collab answers (inner#2291 A13, design 7.1; inner#2222 DD §7.1, §7.2 and §7.4;
 * demo `2026-12-10-2291-annotation-sending`). A sent note leaves the box at once and the draft goes back to idle, so
 * the next note can be written straight away; the sent one waits at the end of the list as "sending", unnumbered,
 * until collab answers. Landed, it goes, and the written thread is selected only when, from send to landing, nothing
 * was selected, the playhead did not move and no new note was started; otherwise selection and playhead stay as they
 * are. Refused or unanswered, it stays as "failed" with Retry and Discard, said once; a retry resends under the first
 * request id unless collab refused it.
 *
 * The entry is `annotation-send-entry` (`data-status` `sending` or `failed`), its buttons `annotation-send-retry` and
 * `annotation-send-discard`, as on every box the send queue serves.
 */
import * as React from 'react';
import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY, setLocale, t, type MediaAnnotationAnchor } from '@breatic/shared';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import type { MediaPlaybackState } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { FakeRpcProvider, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';
import { timeLabel } from '@web/spaces/canvas/media-annotation/MediaAnnotationList';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';

const { SRC, FRAME } = vi.hoisted(() => ({ SRC: 'https://assets.example.test/clip.mp4', FRAME: 120 * 1001 / 30000 }));
const PROJECT = '11111111-1111-4111-8111-111111111111';
const SPACE = '22222222-2222-4222-8222-222222222222';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast, muteToasts: vi.fn(), _unmuteToastsForTests: vi.fn() }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));
const PRESENTATION = vi.hoisted(() => ({ source: { presentation: { display: { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 } } }, failure: null, query: { data: undefined } }));
vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({ useResolvedVideoPresentation: () => PRESENTATION }));
const stub = vi.hoisted(() => ({ onPlayback: null as ((state: unknown) => void) | null, onVideoBinding: null as ((snapshot: unknown) => void) | null }));
const handle = vi.hoisted(() => ({ read: () => ({ time: 0, playing: false, muted: false, volume: 1 }), play: (): void => undefined, pause: (): void => undefined, seek: (): void => undefined, setVolume: (): void => undefined, apply: (): void => undefined }));
vi.mock('@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer', async () => {
  const ReactModule = await import('react');
  return {
    // Lays the dialog's picture over it as the real player does, so pins can be placed once a binding is reported.
    PresentedMediaPlayer: ReactModule.forwardRef(function Stub(
      props: { onPlayback?: (state: unknown) => void; onVideoBinding?: (snapshot: unknown) => void; children?: React.ReactNode },
      ref: React.Ref<unknown>,
    ) {
      stub.onPlayback = props.onPlayback ?? null;
      stub.onVideoBinding = props.onVideoBinding ?? null;
      ReactModule.useImperativeHandle(ref, () => handle, []);
      return ReactModule.createElement('div', { className: 'relative' }, props.children);
    }),
  };
});

const node = { id: 'n1', type: 'video', data: { content: SRC, duration: 10, width: 640, height: 360, name: 'clip' } } as unknown as CanvasNodeView;
const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
let provider: FakeRpcProvider;
let seeded: YjsThreadStore;
let T1 = '';

/**
 * Write a thread on the clip into the node's thread map, as collab writes one.
 * @param text - Its words.
 * @param time - Where it is on the clip, in seconds.
 * @returns Its id.
 */
async function writeThread(text: string, time: number): Promise<string> {
  return writeAnchored(text, { media: SRC, time: { start: time, end: time }, frame: null, pin: null, marks: [] });
}

/**
 * Write a thread into the node's thread map where it points, as collab writes one.
 * @param text - Its words.
 * @param anchor - Where it points.
 * @returns Its id.
 */
async function writeAnchored(text: string, anchor: MediaAnnotationAnchor): Promise<string> {
  const created = await seeded.createThread({ initialComment: { body: asCommentBody(text) as never }, metadata: { mediaAnchor: anchor } });
  return created.id;
}

/**
 * The dialog for an Editor.
 * @returns The element.
 */
const dialog = (): React.JSX.Element => (
  <QueryClientProvider client={client}>
    <TooltipProvider>
      <MediaAnnotationDialog projectId={PROJECT} spaceId={SPACE} node={node} myRole='editor' viewerId='u1' readOnly={false} onClose={() => undefined} />
    </TooltipProvider>
  </QueryClientProvider>
);

beforeEach(async () => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
  // The canvas document holds the video node and its thread map, with one note somebody wrote.
  const doc = getDoc(docName.canvasSpace(PROJECT, SPACE));
  const entry = new Y.Map<unknown>();
  doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).set('n1', entry);
  entry.set('id', 'n1');
  entry.set('type', 'video');
  const data = new Y.Map<unknown>();
  entry.set('data', data);
  const map = new Y.Map<unknown>();
  data.set(MEDIA_ANNOTATION_THREADS_KEY, map);
  seeded = new YjsThreadStore('u-them', map, new DefaultThreadStoreAuth('u-them', 'editor'));
  T1 = await writeThread('logo is late', 2);
  render(dialog());
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  _resetForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** The new-note box. */
const box = (): HTMLElement => screen.getByTestId('doc-comment-media-annotation-input');

/**
 * Write a note and send it.
 * @param text - The note.
 */
function sendNote(text: string): void {
  fireEvent.pointerDown(box());
  fillMentionBox(box(), text);
  fireEvent.click(screen.getByTestId('doc-comment-media-annotation-save'));
}

/**
 * The sending and failed entries, in order.
 * @returns Their status and words.
 */
function entries(): Array<{ status: string | null; text: string }> {
  return screen.queryAllByTestId('annotation-send-entry').map((el) => ({ status: el.getAttribute('data-status'), text: el.textContent ?? '' }));
}

/**
 * Collab writes the note where it was sent to point (the document update first, as collab broadcasts before it
 * answers), then answers.
 * @param request - The note's request.
 * @returns The thread collab made.
 */
async function lands(request: SentRequest): Promise<string> {
  const { mediaAnchor } = (request.payload as { threadMetadata: { mediaAnchor: MediaAnnotationAnchor } }).threadMetadata;
  let threadId = '';
  await act(async () => {
    threadId = await writeAnchored('next to the logo', mediaAnchor);
  });
  await act(async () => {
    provider.answer(request, { ok: true, result: { threadId } });
    await Promise.resolve();
  });
  return threadId;
}

/**
 * Whether a listed thread is the selected one.
 * @param id - The thread.
 * @returns Whether its row is marked current.
 */
const selected = (id: string): boolean => screen.getByTestId(`media-annotation-item-${id}`).getAttribute('aria-current') === 'true';

describe('a new media note while collab answers (A13)', () => {
  it('empties the box at once and shows the note as sending, unnumbered, at the end of the list', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:thread:create');
    expect(mentionBoxText(box())).toBe('');
    expect(entries()).toEqual([expect.objectContaining({ status: 'sending' })]);
    expect(entries()[0]!.text).toContain('next to the logo');
    const sending = screen.getByTestId('annotation-send-entry');
    expect(screen.getByTestId(`media-annotation-item-${T1}`).compareDocumentPosition(sending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sending.compareDocumentPosition(screen.getByTestId('media-annotation-write')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Numbers belong to written notes: the sending one carries none.
    expect(sending.textContent).not.toMatch(/^\s*2/);
  });

  it('keeps the next note typed while the first is unanswered, and after it lands', async () => {
    sendNote('next to the logo');
    const first = await provider.waitForOnlyRequest();
    fireEvent.pointerDown(box());
    fillMentionBox(box(), 'and brighter');
    expect(mentionBoxText(box())).toBe('and brighter');
    await lands(first);
    expect(entries()).toEqual([]);
    expect(mentionBoxText(box())).toBe('and brighter');
  });

  it('sends its notices once, when it lands, on the thread collab made', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    expect(notify).not.toHaveBeenCalled();
    const written = await lands(request);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1]).toEqual({ surface: 'canvas-media', nodeId: 'n1', threadId: written });
  });

  it('marks it failed in place with Retry and Discard when collab refuses it, and says so once', async () => {
    sendNote('next to the logo');
    await act(async () => {
      provider.answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } });
      await Promise.resolve();
    });
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(screen.getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(screen.getByTestId('annotation-send-discard')).toBeInTheDocument();
    expect(toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1);
  });

  it('retries an unanswered note under the same request id', async () => {
    vi.useFakeTimers();
    sendNote('next to the logo');
    const first = await provider.waitForOnlyRequest();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('discards a failed note without asking', async () => {
    sendNote('next to the logo');
    await act(async () => {
      provider.answer(await provider.waitForOnlyRequest(), { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } });
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(entries()).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(provider.annotationRequests()).toHaveLength(1);
  });
});

// inner#2222 DD §7.2, the column "the queued note was written".
describe('what is selected when a sent media note lands', () => {
  it('selects it when nothing was selected, the playhead stayed and no new note was started', async () => {
    sendNote('next to the logo');
    const written = await lands(await provider.waitForOnlyRequest());
    expect(selected(written)).toBe(true);
  });

  it('keeps the note the user selected meanwhile', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    fireEvent.click(screen.getByTestId(`media-annotation-item-${T1}`));
    const written = await lands(request);
    expect(selected(T1)).toBe(true);
    expect(selected(written)).toBe(false);
  });

  it('selects nothing when the playhead moved meanwhile', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    fireEvent.keyDown(screen.getByTestId('media-annotation-dialog'), { key: 'ArrowRight' });
    const moved: MediaPlaybackState = { time: FRAME, playing: false, muted: false, volume: 1, duration: 10, clock: { element: null, read: () => FRAME } };
    act(() => stub.onPlayback?.(moved));
    const written = await lands(request);
    expect(selected(written)).toBe(false);
    expect(selected(T1)).toBe(false);
  });

  it('selects nothing when a new note was started meanwhile', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    fireEvent.pointerDown(box());
    fillMentionBox(box(), 'and brighter');
    const written = await lands(request);
    expect(selected(written)).toBe(false);
  });
});

// inner#2291 design 7.1, "written": the dialog open when the note lands applies the rule, though another one sent it.
/** Lets the picture take pins: the presented video plays, and its picture has a size. */
function pictureTakesPins(): void {
  act(() => stub.onVideoBinding?.({ status: 'ready', binding: {}, error: null }));
  fireEvent.click(screen.getByTestId('media-annotation-tool-pin'));
  vi.spyOn(screen.getByTestId('media-annotation-picture'), 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}) } as DOMRect);
}

describe('what is selected when a sent media note lands after the dialog was closed and opened again', () => {
  /** Close the dialog and open it again on the same node. */
  function reopen(): void {
    cleanup();
    render(dialog());
  }

  it('selects it when nothing was selected, the playhead stood at its time and no new note was started', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    expect(request.payload).toMatchObject({ threadMetadata: { mediaAnchor: { time: { start: 0, end: 0 } } } });
    reopen();
    expect(entries()).toMatchObject([{ status: 'sending' }]);
    const written = await lands(request);
    expect(selected(written)).toBe(true);
  });

  // The grid is known (PRESENTATION), the pin is on frame 0 and the dialog opened again starts on frame 0: the
  // playhead is at its frame (inner#2222 DD 7.2), though not at the middle of the frame a selection would seek.
  it('selects a pinned note on the first frame when the dialog opened again stands on that frame', async () => {
    pictureTakesPins();
    fireEvent.pointerDown(screen.getByTestId('media-annotation-pin-target'), { button: 0, clientX: 100, clientY: 50 });
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    expect(request.payload).toMatchObject({ threadMetadata: { mediaAnchor: { frame: 0, pin: { x: 0.5, y: 0.5 } } } });
    reopen();
    const written = await lands(request);
    expect(selected(written)).toBe(true);
  });

  /** The playhead at 5 seconds, as the player reports it. */
  const at5: MediaPlaybackState = { time: 5, playing: false, muted: false, volume: 1, duration: 10, clock: { element: null, read: () => 5 } };

  // The dialog opened again starts at the beginning: the playhead is not at the note sent at 5 seconds, and selecting
  // it without seeking would show a selected note away from its frame (inner#2222 DD 7.2, `selected`).
  it('selects nothing when the playhead of the dialog opened again does not stand at its time', async () => {
    act(() => stub.onPlayback?.(at5));
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    expect(request.payload).toMatchObject({ threadMetadata: { mediaAnchor: { time: { start: 5, end: 5 } } } });
    reopen();
    const written = await lands(request);
    expect(selected(written)).toBe(false);
    expect(selected(T1)).toBe(false);
  });

  it('selects nothing when the playhead was moved to its time in the dialog opened again', async () => {
    act(() => stub.onPlayback?.(at5));
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    reopen();
    act(() => stub.onPlayback?.(at5));
    const written = await lands(request);
    expect(selected(written)).toBe(false);
  });

  it('selects nothing when a new note was started in the dialog opened again', async () => {
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    reopen();
    fireEvent.pointerDown(box());
    fillMentionBox(box(), 'and brighter');
    const written = await lands(request);
    expect(selected(written)).toBe(false);
    expect(mentionBoxText(box())).toBe('and brighter');
  });
});

// A sent note's row carries what a written row carries: where it points and whether it has a pin or a drawing
// (`Item` in MediaAnnotationList.tsx).
describe('the row of a sent media note says where it points (A13)', () => {
  it('shows the time of a pinned note and Pinned while it is sending, and still when it failed', async () => {
    pictureTakesPins();
    fireEvent.pointerDown(screen.getByTestId('media-annotation-pin-target'), { button: 0, clientX: 100, clientY: 50 });
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    const anchor = (request.payload as { threadMetadata: { mediaAnchor: { pin: unknown; time: { start: number; end: number } | null } } }).threadMetadata.mediaAnchor;
    expect(anchor.pin).toEqual({ x: 0.5, y: 0.5 });
    const sending = entries()[0]!.text;
    expect(sending).toContain(timeLabel(anchor.time)!);
    expect(sending).toContain('Pinned');
    expect(sending).not.toContain('Drawn on picture');
    await act(async () => {
      provider.answer(request, { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } });
      await Promise.resolve();
    });
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(entries()[0]!.text).toContain('Pinned');
  });

  it('keeps the time and the pin in one piece each in Arabic (inner#2466)', async () => {
    act(() => { setLocale('ar'); });
    pictureTakesPins();
    fireEvent.pointerDown(screen.getByTestId('media-annotation-pin-target'), { button: 0, clientX: 100, clientY: 50 });
    sendNote('next to the logo');
    await provider.waitForOnlyRequest();
    expect(pulledApart(screen.getByTestId('annotation-send-entry'), [timeLabel({ start: 0, end: 0 })!, t('canvas.mediaAnnotation.hasPin')])).toEqual([]);
  });

  it('says nothing of a pin or a drawing on a note that has neither', async () => {
    sendNote('next to the logo');
    await provider.waitForOnlyRequest();
    expect(entries()[0]!.text).not.toContain('Pinned');
    expect(entries()[0]!.text).not.toContain('Drawn on picture');
  });
});

// While a note waits for collab the list is not empty, so it does not say so (inner#2291 design 7.1).
describe('the empty list line while a note waits', () => {
  /**
   * The empty-state line, whichever filter is on.
   * @returns It, or null.
   */
  const emptyLine = (): HTMLElement | null => screen.queryByText(/^No (open )?annotations( yet)?$/);

  beforeEach(async () => {
    await act(async () => {
      await seeded.deleteThread({ threadId: T1 });
    });
  });

  it('is hidden while the note is sending and after it failed, and back once it is discarded', async () => {
    expect(emptyLine()).not.toBeNull();
    sendNote('next to the logo');
    const request = await provider.waitForOnlyRequest();
    expect(entries()).toEqual([expect.objectContaining({ status: 'sending' })]);
    expect(emptyLine()).toBeNull();
    await act(async () => {
      provider.answer(request, { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } });
      await Promise.resolve();
    });
    expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]);
    expect(emptyLine()).toBeNull();
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(entries()).toEqual([]);
    expect(emptyLine()).not.toBeNull();
  });

  it('is hidden under the Open filter too while a note is sending', async () => {
    fireEvent.click(screen.getByTestId('media-annotation-filter-open'));
    expect(emptyLine()).not.toBeNull();
    sendNote('next to the logo');
    await provider.waitForOnlyRequest();
    expect(emptyLine()).toBeNull();
  });
});
