// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A new Document comment while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-11-2291-annotation-sending-all`), over a real editor and a stand-in collab that can be held: Save closes
 * the draft card at once, and the note stands in the panel as a card quoting its words, marked sending, with the
 * words still painted in the body. Written, the real card takes its place; refused or unanswered, it stays as failed
 * with Retry and Discard. The next comment can be written meanwhile.
 *
 * The card is `doc-comment-sending-card` (`data-status` `sending` or `failed`), its quote `doc-comment-card-quote`,
 * and what is in it the send queue's `annotation-send-entry`, as on every box the queue serves.
 */

import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

import { documentCommentThreads } from '@breatic/shared';

import { annotationNoticesApi } from '@web/data/api/annotation-notices';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { SIZE_COPY_EN, enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { AnnotationPlaceProvider } from '@web/features/annotation-mentions/use-annotation-notices';
import { toast } from '@web/lib/toast';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { openCommentDraft, openMediaCommentDraft } from '@web/spaces/document/document-comment-entries';
import { MEDIA_BLOCK_ID } from '@web/spaces/document/document-comment-media';
import { _resetDocumentEditorCacheForTests, type DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/data/api/annotation-notices', () => ({ annotationNoticesApi: { send: vi.fn() } }));

// Collab writes every comment (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SPACE = '22222222-2222-4222-8222-222222222222';
const PLACE = { projectId: PROJECT, spaceId: SPACE, spaceType: 'document' };
const NAME = docName.documentSpace(PROJECT, SPACE);
const WORDS = { id: 'words', type: 'paragraph', content: 'alpha bravo charlie' };
const PICTURE = { id: 'pic', type: 'image', props: { url: 'https://cdn.test/a.png', name: 'a.png' } };

let doc: Y.Doc;
let awareness: Awareness;
let handle: DocumentEditorHandle;
/** Takes the page off and puts it back over the same editor, as a Space tab switch does. */
let remount: () => void;

beforeEach(async () => {
  vi.mocked(annotationNoticesApi.send).mockResolvedValue({ told: 1 });
  doc = getDoc(NAME);
  awareness = new Awareness(doc);
  const { result } = renderHook(() =>
    useDocumentEditor({ doc, name: NAME, caretProvider: { awareness }, readWho: () => ({ role: 'editor', viewerId: 'u1' }) }),
  );
  await waitFor(() => expect(result.current).not.toBeNull());
  handle = result.current!;
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  resetAnnotationSendQueueForTests();
  clearAllDocSizes();
  _resetDocumentEditorCacheForTests();
  awareness.destroy();
  _resetForTests();
  fakeCollab.reset();
});

/**
 * Mounts the page over this body.
 * @param blocks - The body.
 */
function show(blocks: unknown[] = [WORDS]): void {
  const page = (
    <AnnotationPlaceProvider place={PLACE}>
      <DocumentEditor handle={handle} myRole='editor' readOnly={false} />
    </AnnotationPlaceProvider>
  );
  let shown = render(page);
  remount = () => {
    shown.unmount();
    shown = render(page);
  };
  act(() => {
    handle.editor.replaceBlocks(handle.editor.document, blocks as never);
  });
}

/**
 * Where the first run of text starts.
 * @returns Its position.
 */
function textStart(): number {
  let at = -1;
  handle.editor.prosemirrorState.doc.descendants((node, pos) => {
    if (node.isText && at === -1) at = pos;
    return true;
  });
  return at;
}

/**
 * Presses Comment over part of the first line.
 * @param from - How far into the line it starts.
 * @param to - Where it ends.
 * @returns The new comment's box.
 */
async function pressComment(from: number, to: number): Promise<HTMLElement> {
  const start = textStart();
  act(() => {
    openCommentDraft(handle.editor, [{ from: start + from, to: start + to }]);
  });
  return screen.findByTestId('doc-comment-draft-input');
}

/**
 * Presses Comment on the picture.
 * @returns The new comment's box.
 */
async function pressCommentOnPicture(): Promise<HTMLElement> {
  act(() => {
    openMediaCommentDraft(handle.editor, 'pic');
  });
  return screen.findByTestId('doc-comment-draft-input');
}

/**
 * Writes in a comment box the way a user does: a press in it, then the words.
 * @param box - The box.
 * @param text - What the user writes.
 */
async function writeIn(box: HTMLElement, text: string): Promise<void> {
  await userEvent.click(box);
  fillMentionBox(box, text);
}

/**
 * Writes a comment on "alpha" and presses Save, collab holding its answer.
 * @param text - What it says.
 */
async function saveUnanswered(text = 'about alpha'): Promise<void> {
  fakeCollab.holding = true;
  await writeIn(await pressComment(0, 5), text);
  await userEvent.click(screen.getByTestId('doc-comment-draft-save'));
}

/**
 * Writes a comment on the picture and presses Save, collab holding its answer.
 * @param text - What it says.
 */
async function saveUnansweredOnPicture(text = 'warmer light'): Promise<void> {
  fakeCollab.holding = true;
  await writeIn(await pressCommentOnPicture(), text);
  await userEvent.click(screen.getByTestId('doc-comment-draft-save'));
}

/** Lets the held collab write and answer everything. */
async function collabAnswers(): Promise<void> {
  await act(async () => {
    fakeCollab.release();
    await fakeCollab.settled();
  });
}

/** Lets the held collab refuse everything. */
async function collabRefuses(): Promise<void> {
  fakeCollab.refusal = { code: 'FORBIDDEN', message: 'no' };
  await collabAnswers();
  fakeCollab.refusal = null;
}

/** Deletes "alpha" from the body. */
function deleteAlpha(): void {
  const start = textStart();
  act(() => {
    const view = handle.editor.prosemirrorView!;
    view.dispatch(view.state.tr.delete(start, start + 5));
  });
}

/**
 * The card of the comment being sent.
 * @returns The card, its status, quote and entry.
 */
function sendingCard(): { card: HTMLElement; status: string | null; quote: string | null; entry: HTMLElement } {
  const card = screen.getByTestId('doc-comment-sending-card');
  return {
    card,
    status: card.getAttribute('data-status'),
    quote: within(card).getByTestId('doc-comment-card-quote').textContent,
    entry: within(card).getByTestId('annotation-send-entry'),
  };
}

/** The card of a comment being sent is gone, and with it what it held. */
function expectNoSendingCard(): void {
  expect(screen.queryByTestId('doc-comment-sending-card')).toBeNull();
  expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
}

/**
 * The words painted as a comment not written yet.
 * @returns Them, in body order.
 */
function washed(): string[] {
  return [...handle.editor.prosemirrorView!.dom.querySelectorAll('.doc-comment-draft-mark')].map((el) => el.textContent ?? '');
}

/**
 * The comments the document holds.
 * @returns How many threads.
 */
function threadCount(): number {
  return [...documentCommentThreads(doc).keys()].length;
}

describe('a new Document comment while collab answers (A13)', () => {
  it('closes its box on Save and stands in the panel as sending, quoting its words, which stay painted', async () => {
    show();
    await saveUnanswered();

    expect(screen.queryByTestId('doc-comment-draft-card')).toBeNull();
    const { status, quote, entry } = sendingCard();
    expect(status).toBe('sending');
    expect(quote).toBe('alpha');
    expect(entry).toHaveAttribute('data-status', 'sending');
    expect(entry).toHaveTextContent('about alpha');
    expect(washed()).toEqual(['alpha']);
    expect(screen.queryByTestId('doc-comment-card')).toBeNull();
    expect(fakeCollab.types()).toEqual(['annotation:thread:create']);
  });

  it('gives its place to the written comment once collab answers', async () => {
    show();
    await saveUnanswered();
    expect(sendingCard().status).toBe('sending');
    await collabAnswers();

    const written = await screen.findByTestId('doc-comment-card');
    expect(within(written).getByTestId('doc-comment-card-quote')).toHaveTextContent('alpha');
    expect(written).toHaveTextContent('about alpha');
    expectNoSendingCard();
    expect(washed()).toEqual([]);
    expect(threadCount()).toBe(1);
  });

  it('says nothing about an empty panel while only the comment being sent stands there', async () => {
    show();
    await saveUnanswered();
    expect(sendingCard().status).toBe('sending');
    expect(screen.queryByTestId('doc-comment-rail-empty')).toBeNull();

    await collabRefuses();
    await userEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(screen.getByTestId('doc-comment-rail-empty')).toBeInTheDocument();
  });

  it('stays on its words while the user types before them', async () => {
    show();
    await saveUnanswered();
    act(() => {
      const view = handle.editor.prosemirrorView!;
      view.dispatch(view.state.tr.insertText('well, ', textStart()));
    });

    expect(sendingCard().quote).toBe('alpha');
    expect(washed()).toEqual(['alpha']);
  });

  it('is still there after the panel is closed and opened again, its words painted meanwhile', async () => {
    show();
    await saveUnanswered();
    await userEvent.click(screen.getByTestId('doc-comment-rail-close'));
    expect(screen.queryByTestId('doc-comment-rail')).toBeNull();
    expect(washed()).toEqual(['alpha']);

    await userEvent.click(screen.getByTestId('doc-rail-comments'));
    expect(sendingCard().entry).toHaveTextContent('about alpha');
  });

  it('is still there after a Space tab switch', async () => {
    show();
    await saveUnanswered();
    remount();
    if (screen.queryByTestId('doc-comment-rail') === null) await userEvent.click(screen.getByTestId('doc-rail-comments'));

    expect(sendingCard().entry).toHaveTextContent('about alpha');
    expect(washed()).toEqual(['alpha']);
  });

  it('sends the notices of whom it mentions once collab has written it, not before', async () => {
    const MAIA = '33333333-3333-4333-8333-333333333333';
    show();
    await saveUnanswered(`[@Maia](mention:${MAIA}) look`);
    expect(annotationNoticesApi.send).not.toHaveBeenCalled();
    await collabAnswers();

    const [threadId] = [...documentCommentThreads(doc).keys()];
    expect(annotationNoticesApi.send).toHaveBeenCalledTimes(1);
    expect(annotationNoticesApi.send).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({ mentions: [MAIA], replies: [], target: { surface: 'document', threadId } }),
    );
  });
});

describe('another Document comment while one is being sent (A13)', () => {
  it('opens an empty box on other words, the first one still being sent', async () => {
    show();
    await saveUnanswered();
    const box = await pressComment(6, 11);

    expect(mentionBoxText(box)).toBe('');
    expect(screen.getByTestId('doc-comment-draft-quote')).toHaveTextContent('bravo');
    expect(sendingCard().quote).toBe('alpha');
    expect(washed()).toEqual(['alpha', 'bravo']);
  });

  it.each([
    ['written', collabAnswers],
    ['refused', collabRefuses],
  ])('keeps its box and its words when the first one is %s', async (_how, answer) => {
    show();
    await saveUnanswered();
    expect(sendingCard().status).toBe('sending');
    await writeIn(await pressComment(6, 11), 'about bravo');
    await answer();

    expect(mentionBoxText(screen.getByTestId('doc-comment-draft-input'))).toBe('about bravo');
    expect(screen.getByTestId('doc-comment-draft-quote')).toHaveTextContent('bravo');
    expect(washed()).toContain('bravo');
  });

  it('is sent beside the first one, each in its own card', async () => {
    show();
    await saveUnanswered();
    await writeIn(await pressComment(6, 11), 'about bravo');
    await userEvent.click(screen.getByTestId('doc-comment-draft-save'));

    const cards = screen.getAllByTestId('doc-comment-sending-card');
    expect(cards.map((card) => [
      within(card).getByTestId('doc-comment-card-quote').textContent,
      within(card).getAllByTestId('annotation-send-entry').map((entry) => /about \w+/.exec(entry.textContent ?? '')?.[0]),
    ])).toEqual(expect.arrayContaining([['alpha', ['about alpha']], ['bravo', ['about bravo']]]));
    expect(cards).toHaveLength(2);
    await collabAnswers();
    expect(threadCount()).toBe(2);
    expectNoSendingCard();
  });
});

describe('a new Document comment that was not written (A13)', () => {
  it('stays as failed with its words, and Retry after a refusal writes it under a new request id', async () => {
    show();
    await saveUnanswered();
    await collabRefuses();

    const { status, quote, entry } = sendingCard();
    expect(status).toBe('failed');
    expect(quote).toBe('alpha');
    expect(entry).toHaveAttribute('data-status', 'failed');
    expect(entry).toHaveTextContent('about alpha');
    expect(washed()).toEqual(['alpha']);
    expect(screen.queryByTestId('doc-comment-draft-card')).toBeNull();

    fakeCollab.holding = true;
    await userEvent.click(screen.getByTestId('annotation-send-retry'));
    expect(sendingCard().status).toBe('sending');
    await collabAnswers();

    expectNoSendingCard();
    expect(await screen.findByTestId('doc-comment-card')).toHaveTextContent('about alpha');
    expect(threadCount()).toBe(1);
    const [refused, retried] = fakeCollab.requests;
    expect(fakeCollab.requests).toHaveLength(2);
    expect(retried!.id).not.toBe(refused!.id);
  });

  it('says so when collab gives no answer, and Retry sends the same request id', async () => {
    show();
    fakeCollab.holding = true;
    await writeIn(await pressComment(0, 5), 'about alpha');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(screen.getByTestId('doc-comment-draft-save'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    vi.useRealTimers();

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(sendingCard().status).toBe('failed');
    await userEvent.click(screen.getByTestId('annotation-send-retry'));
    const [unanswered, retried] = fakeCollab.requests;
    expect(fakeCollab.requests).toHaveLength(2);
    expect(retried!.id).toBe(unanswered!.id);
  });

  it('goes with its card and its paint on Discard', async () => {
    show();
    await saveUnanswered();
    await collabRefuses();
    await userEvent.click(screen.getByTestId('annotation-send-discard'));

    expectNoSendingCard();
    expect(washed()).toEqual([]);
    expect(threadCount()).toBe(0);
    expect(fakeCollab.requests).toHaveLength(1);
  });

  it('becomes the notice that its words are gone when they are deleted, which its button takes away', async () => {
    show();
    await saveUnanswered();
    await collabRefuses();
    expect(sendingCard().status).toBe('failed');
    deleteAlpha();

    expect(await screen.findByTestId('doc-comment-draft-dropped')).toHaveTextContent('The text was changed or deleted.');
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    expect(screen.queryByTestId('annotation-send-retry')).toBeNull();

    await userEvent.click(screen.getByTestId('doc-comment-draft-dismiss'));
    expect(screen.queryByTestId('doc-comment-draft-dropped')).toBeNull();
    expectNoSendingCard();
  });

  it('is not given up while still being sent when its words are deleted, only once it fails', async () => {
    show();
    await saveUnanswered();
    deleteAlpha();
    expect(screen.getByTestId('doc-comment-sending-card')).toHaveAttribute('data-status', 'sending');
    expect(screen.getByTestId('annotation-send-entry')).toHaveTextContent('about alpha');
    expect(screen.queryByTestId('doc-comment-draft-dropped')).toBeNull();

    await collabRefuses();
    expect(await screen.findByTestId('doc-comment-draft-dropped')).toHaveTextContent('The text was changed or deleted.');
  });
});

describe('a new Document comment on media while collab answers (A13)', () => {
  it('stands in the panel as sending, quoting the media, and gives its place to the written one', async () => {
    show([WORDS, PICTURE]);
    await saveUnansweredOnPicture();

    expect(screen.queryByTestId('doc-comment-draft-card')).toBeNull();
    const { status, quote, entry } = sendingCard();
    expect(status).toBe('sending');
    expect(quote).toBe('a.png');
    expect(entry).toHaveTextContent('warmer light');

    await collabAnswers();
    expect(await screen.findByTestId('doc-comment-card')).toHaveTextContent('warmer light');
    expectNoSendingCard();
    const [thread] = [...documentCommentThreads(doc).values()] as Array<Y.Map<unknown>>;
    expect(thread!.get('metadata')).toEqual({ [MEDIA_BLOCK_ID]: 'pic' });
  });

  it('becomes the notice that the media is gone when it failed and the media is deleted', async () => {
    show([WORDS, PICTURE]);
    await saveUnansweredOnPicture();
    act(() => {
      handle.editor.removeBlocks(['pic']);
    });
    expect(screen.getByTestId('doc-comment-sending-card')).toHaveAttribute('data-status', 'sending');
    expect(screen.queryByTestId('doc-comment-draft-dropped')).toBeNull();

    await collabRefuses();
    expect(await screen.findByTestId('doc-comment-draft-dropped')).toHaveTextContent('This media was deleted.');
    await userEvent.click(screen.getByTestId('doc-comment-draft-dismiss'));
    expect(screen.queryByTestId('doc-comment-draft-dropped')).toBeNull();
    expectNoSendingCard();
  });
});

describe('a new Document comment in a full Space (A13)', () => {
  it('keeps its box open with its words and sends nothing', async () => {
    show();
    await writeIn(await pressComment(0, 5), 'about alpha');
    enterSize(NAME, 'F');
    await userEvent.click(screen.getByTestId('doc-comment-draft-save'));

    expect(mentionBoxText(screen.getByTestId('doc-comment-draft-input'))).toBe('about alpha');
    expect(screen.queryByTestId('doc-comment-sending-card')).toBeNull();
    expect(vi.mocked(toast.warning).mock.calls.map(([words]) => words)).toEqual([SIZE_COPY_EN.T_ADD]);
    expect(fakeCollab.requests).toEqual([]);
  });
});
