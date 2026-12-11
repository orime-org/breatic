// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Rewriting a comment on a media annotation's card while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-11-2291-annotation-sending-all`). Save closes the rewrite box at once, and the comment's own entry shows
 * the new words in place of the written ones, as `annotation-send-entry` (`data-status` `sending` or `failed`), with
 * neither its pencil nor its delete while it waits. Written, the thread's words are the new ones; refused or
 * unanswered, Retry sends it again and Discard goes back to the written words. It outlives the card: another
 * annotation may be selected, or the dialog closed, meanwhile.
 */
import * as React from 'react';
import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { CANVAS_NODES_KEY, MEDIA_ANNOTATION_THREADS_KEY, mentionTextFromBody, t, type ProjectRole } from '@breatic/shared';

import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { FakeRpcProvider, type RpcAnswer, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

const SRC = 'https://assets.example.test/clip.mp4';
const PROJECT = '11111111-1111-4111-8111-111111111111';
const SPACE = '22222222-2222-4222-8222-222222222222';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));
const REFUSED: RpcAnswer = { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } };

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast, muteToasts: vi.fn(), _unmuteToastsForTests: vi.fn() }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));
const PRESENTATION = vi.hoisted(() => ({ source: { presentation: { display: { fps: { numerator: 30000, denominator: 1001 }, frameCount: 300 } } }, failure: null, query: { data: undefined } }));
vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({ useResolvedVideoPresentation: () => PRESENTATION }));
vi.mock('@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer', async () => {
  const ReactModule = await import('react');
  const handle = { read: () => ({ time: 0, playing: false, muted: false, volume: 1 }), play: (): void => undefined, pause: (): void => undefined, seek: (): void => undefined, setVolume: (): void => undefined, apply: (): void => undefined };
  return {
    PresentedMediaPlayer: ReactModule.forwardRef(function Stub(_props: unknown, ref: React.Ref<unknown>) {
      ReactModule.useImperativeHandle(ref, () => handle, []);
      return null;
    }),
  };
});

const ME = 'u1';
const node = { id: 'n1', type: 'video', data: { content: SRC, duration: 10, width: 640, height: 360, name: 'clip' } } as unknown as CanvasNodeView;
const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
let provider: FakeRpcProvider;
let seeded: YjsThreadStore;
/** My annotation, with a reply of mine under it. */
let mine = '';
/** Another annotation on the same clip. */
let other = '';

/** One comment of my annotation, and what its rewrite is. */
interface Rewritten {
  /** Which comment of the thread. */
  index: 0 | 1;
  /** What the document says. */
  written: string;
  /** What the user rewrites it to. */
  words: string;
  /** Whether its entry offers a delete: the opening comment's is the thread's own, under the card. */
  deletable: boolean;
}

const OPENING: Rewritten = { index: 0, written: 'logo is late', words: 'bring the logo in', deletable: false };
const REPLY: Rewritten = { index: 1, written: 'by two beats', words: 'by three frames', deletable: true };

/**
 * The dialog for me.
 * @param myRole - My role.
 * @param locked - Whether the node is locked.
 * @returns The element.
 */
const dialog = (myRole: ProjectRole = 'editor', locked = false): React.JSX.Element => (
  <QueryClientProvider client={client}>
    <TooltipProvider>
      <MediaAnnotationDialog projectId={PROJECT} spaceId={SPACE} node={{ ...node, data: { ...node.data, locked } } as CanvasNodeView} myRole={myRole} viewerId={ME}
        readOnly={myRole !== 'editor'} onClose={() => undefined} />
    </TooltipProvider>
  </QueryClientProvider>
);

/**
 * Write a thread on the clip into the node's thread map, as collab writes one.
 * @param text - Its words.
 * @param time - Where it is on the clip, in seconds.
 * @returns Its id.
 */
async function writeThread(text: string, time: number): Promise<string> {
  const created = await seeded.createThread({
    initialComment: { body: asCommentBody(text) as never },
    metadata: { mediaAnchor: { media: SRC, time: { start: time, end: time }, frame: null, pin: null, marks: [] } },
  });
  return created.id;
}

/**
 * Select an annotation, opening its card.
 * @param id - Its thread.
 */
function select(id: string): void {
  fireEvent.click(screen.getByTestId(`media-annotation-item-${id}`));
}

beforeEach(async () => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
  const doc = getDoc(docName.canvasSpace(PROJECT, SPACE));
  const entry = new Y.Map<unknown>();
  doc.getMap<Y.Map<unknown>>(CANVAS_NODES_KEY).set('n1', entry);
  entry.set('id', 'n1');
  entry.set('type', 'video');
  const data = new Y.Map<unknown>();
  entry.set('data', data);
  const map = new Y.Map<unknown>();
  data.set(MEDIA_ANNOTATION_THREADS_KEY, map);
  seeded = new YjsThreadStore(ME, map as never, new DefaultThreadStoreAuth(ME, 'editor'));
  mine = await writeThread(OPENING.written, 2);
  await seeded.addComment({ threadId: mine, comment: { body: asCommentBody(REPLY.written) as never } });
  other = await writeThread('too dark', 6);
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  clearAllDocSizes();
  _resetForTests();
  vi.useRealTimers();
  vi.clearAllMocks();
});

/**
 * Open the dialog on my annotation.
 * @param myRole - My role.
 * @returns The render result.
 */
function open(myRole: ProjectRole = 'editor'): ReturnType<typeof render> {
  const view = render(dialog(myRole));
  select(mine);
  return view;
}

/**
 * A comment's entry on the card.
 * @param what - The comment.
 * @returns Its entry.
 */
const entryOf = (what: Rewritten): HTMLElement => screen.getAllByTestId('doc-comment-entry')[what.index]!;

/**
 * What a comment's entry shows.
 * @param what - The comment.
 * @returns The status of the rewrite waiting on it, if any, whether the new words and the written ones are there, and whether its pencil, its delete and its box are.
 */
function shown(what: Rewritten): { status: string | undefined; words: boolean; written: boolean; pencil: boolean; remove: boolean; box: boolean } {
  const entry = entryOf(what);
  return {
    status: within(entry).queryByTestId('annotation-send-entry')?.dataset.status,
    words: (entry.textContent ?? '').includes(what.words),
    written: (entry.textContent ?? '').includes(what.written),
    pencil: within(entry).queryByTestId('doc-comment-edit') !== null,
    remove: within(entry).queryByTestId('doc-comment-delete-reply') !== null,
    box: within(entry).queryByTestId('doc-comment-edit-input') !== null,
  };
}

const SENDING = { status: 'sending', words: true, written: false, pencil: false, remove: false, box: false };
const FAILED = { ...SENDING, status: 'failed' };

/**
 * An entry nothing waits on.
 * @param what - The comment.
 * @returns What it shows with the document's first words.
 */
const asWritten = (what: Rewritten): ReturnType<typeof shown> => ({ status: undefined, words: false, written: true, pencil: true, remove: what.deletable, box: false });

/**
 * Open a comment's rewrite box and put its new words in.
 * @param what - The comment.
 */
function write(what: Rewritten): void {
  fireEvent.click(within(entryOf(what)).getByTestId('doc-comment-edit'));
  fillMentionBox(within(entryOf(what)).getByTestId('doc-comment-edit-input'), what.words);
}

/** Press Save on the open rewrite box. */
function save(): void {
  fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
}

/**
 * Rewrite a comment and press Save, collab not having answered yet.
 * @param what - The comment.
 * @returns The request sent, the newest one.
 */
async function rewrite(what: Rewritten): Promise<SentRequest> {
  const before = provider.annotationRequests().length;
  write(what);
  save();
  return vi.waitFor(() => {
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(before + 1);
    return requests.at(-1)!;
  });
}

/**
 * Answer a request inside act.
 * @param request - The request.
 * @param reply - What collab says.
 */
async function answer(request: SentRequest, reply: RpcAnswer): Promise<void> {
  await act(async () => {
    provider.answer(request, reply);
    await new Promise((done) => setTimeout(done, 0));
  });
}

/**
 * Collab writes a rewrite into the thread, as it broadcasts it before it answers.
 * @param what - The comment.
 */
async function collabWrites(what: Rewritten): Promise<void> {
  await act(async () => {
    const commentId = seeded.getThread(mine).comments[what.index]!.id;
    await seeded.updateComment({ threadId: mine, commentId, comment: { body: asCommentBody(what.words) as never } });
  });
}

/**
 * A comment's words, in either format a notice takes them.
 * @param body - The plain words, or a comment body.
 * @returns The words.
 */
const wordsOf = (body: unknown): string => (typeof body === 'string' ? body : mentionTextFromBody(body));

describe.each([['the opening comment', OPENING], ['a reply', REPLY]] as const)('rewriting %s of a media annotation while collab answers (A13)', (_which, what) => {
  it('closes the box on Save and shows the new words as sending in the comment\'s place, with no pencil or delete', async () => {
    open();
    write(what);
    save();
    expect(shown(what)).toEqual(SENDING);
    // In the comment's own place, not at the end of the thread or of the list as a new one.
    expect(screen.getAllByTestId('annotation-send-entry')).toHaveLength(1);
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:comment:update');
    expect(request.payload).toMatchObject({
      spaceId: SPACE,
      target: { surface: 'canvas-media', nodeId: 'n1' },
      threadId: mine,
      commentId: seeded.getThread(mine).comments[what.index]!.id,
    });
    expect(mentionTextFromBody(request.payload.body)).toBe(what.words);
  });

  it('leaves the other comment its pencil', async () => {
    open();
    await rewrite(what);
    expect(shown(what)).toEqual(SENDING);
    const rest = what === OPENING ? REPLY : OPENING;
    expect(shown(rest)).toEqual(asWritten(rest));
  });

  it('shows the written words and the pencil again once written, and tells whoever it newly mentions', async () => {
    open();
    const request = await rewrite(what);
    expect(shown(what)).toEqual(SENDING);
    expect(notify).not.toHaveBeenCalled();
    await collabWrites(what);
    await answer(request, { ok: true });
    expect(shown(what)).toEqual({ ...asWritten(what), words: true, written: false });
    // Newly mentioned is read against what the comment said before the rewrite, which the thread no longer says.
    expect(notify).toHaveBeenCalledTimes(1);
    const [notice, target] = notify.mock.calls[0] as [{ action: string; before: unknown; body: unknown }, unknown];
    expect(notice.action).toBe('edit');
    expect(wordsOf(notice.before)).toBe(what.written);
    expect(wordsOf(notice.body)).toBe(what.words);
    expect(target).toEqual({ surface: 'canvas-media', nodeId: 'n1', threadId: mine });
  });

  it('marks it failed in place with Retry and Discard when collab refuses it, and says why once', async () => {
    open();
    await answer(await rewrite(what), REFUSED);
    expect(shown(what)).toEqual(FAILED);
    expect(within(entryOf(what)).getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(within(entryOf(what)).getByTestId('annotation-send-discard')).toBeInTheDocument();
    expect(toast.warning.mock.calls.length + toast.error.mock.calls.length).toBe(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('sends a refused rewrite again, as a new request, on Retry', async () => {
    open();
    const first = await rewrite(what);
    await answer(first, REFUSED);
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    expect(shown(what)).toEqual(SENDING);
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).not.toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('marks it failed when no answer comes back, and retries it under the same request id', async () => {
    open();
    write(what);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    save();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();
    const first = provider.onlyRequest();
    expect(shown(what)).toEqual(FAILED);
    expect(toast.warning.mock.calls.length + toast.error.mock.calls.length).toBe(1);
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('goes back to the written words and the pencil on Discard, without asking, sending nothing', async () => {
    open();
    await answer(await rewrite(what), REFUSED);
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(shown(what)).toEqual(asWritten(what));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(provider.annotationRequests()).toHaveLength(1);
  });

  it('is still sending after another annotation was selected and this one again', async () => {
    open();
    await rewrite(what);
    select(other);
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    select(mine);
    expect(shown(what)).toEqual(SENDING);
  });

  it('shows as failed on coming back when it failed meanwhile, and stays through another round', async () => {
    open();
    const request = await rewrite(what);
    select(other);
    await answer(request, REFUSED);
    select(mine);
    expect(shown(what)).toEqual(FAILED);
    select(other);
    select(mine);
    expect(shown(what)).toEqual(FAILED);
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(shown(what)).toEqual(asWritten(what));
  });

  it('is still there after the dialog was closed and opened again', async () => {
    const view = open();
    await rewrite(what);
    view.unmount();
    open();
    expect(shown(what)).toEqual(SENDING);
  });

  it('keeps the box open with its words when the Space is full', async () => {
    open();
    write(what);
    enterSize(docName.canvasSpace(PROJECT, SPACE), 'F');
    save();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mentionBoxText(within(entryOf(what)).getByTestId('doc-comment-edit-input'))).toBe(what.words);
    expect(provider.annotationRequests()).toEqual([]);
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
  });
});

describe('two comments of one media annotation rewritten at once (A13)', () => {
  it('waits for each on its own', async () => {
    open();
    const opening = await rewrite(OPENING);
    expect(shown(OPENING)).toEqual(SENDING);
    const reply = await rewrite(REPLY);
    expect(shown(OPENING)).toEqual(SENDING);
    expect(shown(REPLY)).toEqual(SENDING);
    await answer(opening, REFUSED);
    expect(shown(OPENING)).toEqual(FAILED);
    expect(shown(REPLY)).toEqual(SENDING);
    await collabWrites(REPLY);
    await answer(reply, { ok: true });
    expect(shown(OPENING)).toEqual(FAILED);
    expect(shown(REPLY)).toEqual({ ...asWritten(REPLY), words: true, written: false });
  });
});

// inner#2291 design 7.2: the box closes on whoever may no longer write in it, told why. An archived Project reaches the
// dialog as a Viewer whatever the member's real role (ProjectPage).
describe.each([['the opening comment', OPENING], ['a reply', REPLY]] as const)('a rewrite of %s being typed once the user may no longer write', (_which, what) => {
  it.each([
    ['an Editor is made Viewer', 'editor', dialog('viewer')],
    ['a Commenter is made Viewer', 'commenter', dialog('viewer')],
    ['the node is locked', 'editor', dialog('editor', true)],
    ['the node is locked under a Commenter', 'commenter', dialog('commenter', true)],
  ] as const)('closes when %s, showing the written words and saying why once, sending nothing', (_when, first, after) => {
    const view = open(first);
    write(what);
    view.rerender(after);
    expect(shown(what)).toEqual({ ...asWritten(what), pencil: false, remove: false });
    expect(toast.warning.mock.calls).toEqual([[t('canvas.annotation.cannotWrite')]]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(provider.annotationRequests()).toEqual([]);

    view.rerender(dialog(first));
    expect(shown(what)).toEqual(asWritten(what));
  });

  it('control: stays open with its words when an Editor is made Commenter', () => {
    const view = open();
    write(what);
    view.rerender(dialog('commenter'));
    expect(mentionBoxText(within(entryOf(what)).getByTestId('doc-comment-edit-input'))).toBe(what.words);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('a media annotation with no rewrite open once the user may no longer write', () => {
  it('control: says nothing', () => {
    const view = open();
    view.rerender(dialog('viewer'));
    expect(shown(OPENING)).toEqual({ ...asWritten(OPENING), pencil: false });
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('a reply rewritten and then deleted', () => {
  it('takes its waiting rewrite with it', async () => {
    open();
    await rewrite(REPLY);
    expect(shown(REPLY)).toEqual(SENDING);
    await act(async () => {
      await seeded.deleteComment({ threadId: mine, commentId: seeded.getThread(mine).comments[1]!.id });
    });
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    expect(screen.getAllByTestId('doc-comment-entry')).toHaveLength(1);
  });
});
