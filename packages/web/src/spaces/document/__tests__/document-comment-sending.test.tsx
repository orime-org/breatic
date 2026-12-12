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
import { _resetForTests, destroyDoc, docName, getDoc } from '@web/data/yjs/manager';
import { FAKE_COLLAB_ORIGIN, fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { SIZE_COPY_EN, enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { AnnotationPlaceProvider } from '@web/features/annotation-mentions/use-annotation-notices';
import { toast } from '@web/lib/toast';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { openCommentDraft, openMediaCommentDraft } from '@web/spaces/document/document-comment-entries';
import { MEDIA_BLOCK_ID } from '@web/spaces/document/document-comment-media';
import { _resetDocumentEditorCacheForTests, evictDocumentEditor, type DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { NEW_THREADS } from '@web/spaces/document/document-comment-thread-store';
import { annotationSendGroup, resetAnnotationSendQueueForTests, useQueuedAnnotations } from '@web/stores/annotation-send-queue';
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
/** The user's role in the Project: an Editor unless a case says otherwise. */
let role: 'editor' | 'commenter' = 'editor';
let awareness: Awareness;
let handle: DocumentEditorHandle;
/** Takes the page off and puts it back over the same editor, as a Space tab switch does. */
let remount: () => void;
/** Takes the page off. */
let takeOff: () => void;
/** Lets go of the editor, the way a page taken off does. */
let letGo: () => void;

/** Opens the document and builds its editor. */
async function openEditor(): Promise<void> {
  doc = getDoc(NAME);
  awareness = new Awareness(doc);
  const { result, unmount } = renderHook(() =>
    useDocumentEditor({ doc, name: NAME, caretProvider: { awareness }, readWho: () => ({ role, viewerId: 'u1' }) }),
  );
  letGo = unmount;
  await waitFor(() => expect(result.current).not.toBeNull());
  handle = result.current!;
}

beforeEach(async () => {
  vi.mocked(annotationNoticesApi.send).mockResolvedValue({ told: 1 });
  await openEditor();
});

afterEach(async () => {
  vi.useRealTimers();
  // A request left unanswered gives up thirty seconds later, in the middle of another case.
  await collabRefuses();
  vi.clearAllMocks();
  resetAnnotationSendQueueForTests();
  clearAllDocSizes();
  _resetDocumentEditorCacheForTests();
  awareness.destroy();
  _resetForTests();
  fakeCollab.reset();
  role = 'editor';
});

/** Mounts the page over the editor. */
function mountPage(): void {
  // As DocumentSpace does for a body the user may not change.
  handle.editor.isEditable = role === 'editor';
  const page = (
    <AnnotationPlaceProvider place={PLACE}>
      <DocumentEditor handle={handle} myRole={role} readOnly={role !== 'editor'} />
    </AnnotationPlaceProvider>
  );
  let shown = render(page);
  takeOff = () => shown.unmount();
  remount = () => {
    shown.unmount();
    shown = render(page);
  };
}

/**
 * Mounts the page over this body.
 * @param blocks - The body.
 */
function show(blocks: unknown[] = [WORDS]): void {
  mountPage();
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

// ── Where a comment not written yet stands in the body (design 7.1, "where a new document comment stands") ──

/** A second line, with a word the first one has too: a comment put on the wrong line shows. */
const NEXT = { id: 'next', type: 'paragraph', content: 'delta bravo echo' };
const WORDS_GONE = 'The text was changed or deleted.';
const PICTURE_GONE = 'This media was deleted.';

/**
 * The words one class paints, each with the line it stands in.
 * @param selector - The painted elements.
 * @returns Them as `line:words`, in body order.
 */
function wordsUnder(selector: string): string[] {
  return [...handle.editor.prosemirrorView!.dom.querySelectorAll(selector)].map(
    (el) => `${el.closest('[data-id]')?.getAttribute('data-id') ?? '?'}:${el.textContent ?? ''}`,
  );
}

/**
 * The words highlighted as a comment not written yet.
 * @returns Them.
 */
const highlighted = (): string[] => wordsUnder('.doc-comment-draft-mark');

/**
 * The words highlighted as a written comment's.
 * @returns Them.
 */
const marked = (): string[] => wordsUnder('.bn-thread-mark:not([data-orphan="true"])');

/**
 * Where some words stand in the body, the first time they occur.
 * @param words - The words.
 * @returns Where they start and end.
 */
function placeOf(words: string): { from: number; to: number } {
  let from = -1;
  handle.editor.prosemirrorState.doc.descendants((node, pos) => {
    const at = node.isText && from === -1 ? node.text!.indexOf(words) : -1;
    if (at >= 0) from = pos + at;
    return true;
  });
  expect(from, `"${words}" in the body`).toBeGreaterThan(-1);
  return { from, to: from + words.length };
}

/**
 * Writes a comment, leaving Save to be pressed.
 * @param range - What it is about.
 * @param range.from - Where that starts.
 * @param range.to - Where it ends.
 * @param text - What it says.
 */
async function writeComment(range: { from: number; to: number }, text: string): Promise<void> {
  act(() => openCommentDraft(handle.editor, [range]));
  await writeIn(await screen.findByTestId('doc-comment-draft-input'), text);
}

/**
 * Sends a comment, collab holding its answer.
 * @param words - What it is about.
 * @param text - What it says.
 */
async function send(words: string, text = `about ${words}`): Promise<void> {
  fakeCollab.holding = true;
  await writeComment(placeOf(words), text);
  await userEvent.click(screen.getByTestId('doc-comment-draft-save'));
}

/** Presses Save and lets collab refuse the comment. */
async function saveRefused(): Promise<void> {
  fakeCollab.holding = true;
  await userEvent.click(screen.getByTestId('doc-comment-draft-save'));
  await collabRefuses();
}

/** Presses Save and loses the comment on its way, until the page has waited as long as it waits. */
async function saveUnheard(): Promise<void> {
  fakeCollab.holding = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(screen.getByTestId('doc-comment-draft-save'));
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  vi.useRealTimers();
  fakeCollab.lose();
  fakeCollab.holding = false;
}

/** Presses Retry and lets collab write it. */
async function retryLands(): Promise<void> {
  await userEvent.click(screen.getByTestId('annotation-send-retry'));
  await act(() => fakeCollab.settled());
}

/**
 * Deletes words as one step of the undo history.
 * @param words - The words.
 */
function deleteWords(words: string): void {
  const { from, to } = placeOf(words);
  handle.undoManager.stopCapturing();
  act(() => {
    const view = handle.editor.prosemirrorView!;
    view.dispatch(view.state.tr.delete(from, to));
  });
  handle.undoManager.stopCapturing();
}

/** Presses undo. */
function undo(): void {
  act(() => {
    handle.editor.undo();
  });
}

/** Both states of a comment not written yet, and what brings it there once it was sent. */
const STATUSES: ReadonlyArray<readonly ['sending' | 'failed', () => Promise<void>]> = [
  ['sending', async () => undefined],
  ['failed', collabRefuses],
];

/** Edits that leave the user's words as they were, though not the letters the first send named. */
const EDITS: ReadonlyArray<readonly [string, () => void]> = [
  ['made a list item', () => act(() => {
    handle.editor.updateBlock('words', { type: 'bulletListItem' } as never);
  })],
  ['moved past another line', () => act(() => {
    handle.editor.setTextCursorPosition('words', 'start');
    handle.editor.moveBlocksDown();
  })],
  ['deleted and brought back by undo', () => {
    deleteWords('bravo');
    undo();
  }],
];

/** Closes the document's Space tab and opens it again: the page and the editor go, the document is loaded from collab. */
async function reopenTab(): Promise<void> {
  takeOff();
  letGo();
  evictDocumentEditor(NAME);
  awareness.destroy();
  destroyDoc(NAME);
  fakeCollab.keepCopy(NAME);
  await openEditor();
  mountPage();
  if (screen.queryByTestId('doc-comment-rail') === null) await userEvent.click(screen.getByTestId('doc-rail-comments'));
}

/**
 * Reads the comment panel: each comment not written yet with its status, its quote and whether it has Retry, then each
 * notice of a comment with nowhere left to stand, then each written comment's quote.
 * @returns One line for each.
 */
function panel(): string[] {
  /**
   * What a card quotes.
   * @param card - The card.
   * @returns Its quote.
   */
  const quoteOf = (card: HTMLElement): string => within(card).getByTestId('doc-comment-card-quote').textContent ?? '';
  return [
    ...screen.queryAllByTestId('doc-comment-sending-card').map((card) =>
      `${card.getAttribute('data-status') ?? '?'}: ${quoteOf(card)}${within(card).queryByTestId('annotation-send-retry') === null ? '' : ' [Retry]'}`),
    ...screen.queryAllByTestId('doc-comment-draft-dropped').map((notice) => `notice: ${notice.textContent ?? ''}`),
    ...screen.queryAllByTestId('doc-comment-card').map((card) => `written: ${quoteOf(card)}`),
  ];
}

/**
 * Waits for the panel to hold these and nothing else.
 * @param lines - What it is to hold, as {@link panel} reads it.
 */
async function expectPanel(...lines: string[]): Promise<void> {
  await waitFor(() => expect(panel()).toEqual(lines));
}

describe.each([
  ['refused', saveRefused],
  ['not answered', saveUnheard],
])('Retry of a Document comment that was %s (design 7.1)', (_how, save) => {
  beforeEach(() => fakeCollab.keepCopy(NAME));

  it('control: marks its words when the body was not edited', async () => {
    show([WORDS, NEXT]);
    await writeComment(placeOf('bravo'), 'about bravo');
    await save();
    await retryLands();

    expect(marked()).toEqual(['words:bravo']);
    await expectPanel('written: bravo');
  });

  it.each(EDITS)('marks the words highlighted just before it when their line was %s', async (_edited, edit) => {
    show([WORDS, NEXT]);
    await writeComment(placeOf('bravo'), 'about bravo');
    await save();
    edit();
    expect(highlighted()).toEqual(['words:bravo']);
    await retryLands();

    expect(marked()).toEqual(['words:bravo']);
    await expectPanel('written: bravo');
  });

  it('marks every line of a comment over two when one was made a list item', async () => {
    show([WORDS, NEXT]);
    await writeComment({ from: placeOf('charlie').from, to: placeOf('delta').to }, 'about both');
    await save();
    act(() => {
      handle.editor.updateBlock('words', { type: 'bulletListItem' } as never);
    });
    expect(highlighted()).toEqual(['words:charlie', 'next:delta']);
    await retryLands();

    expect(marked()).toEqual(['words:charlie', 'next:delta']);
    await expectPanel('written: charlie delta');
  });
});

describe('a Document comment not written yet when its Space tab is closed and opened again (design 7.1)', () => {
  beforeEach(() => fakeCollab.keepCopy(NAME));

  it('control: a written comment is back with its card and its highlight', async () => {
    show([WORDS, NEXT]);
    await send('bravo');
    await collabAnswers();
    await reopenTab();

    await waitFor(() => expect(marked()).toEqual(['words:bravo']));
    await expectPanel('written: bravo');
  });

  it.each(STATUSES)('is back with its card and its highlight while %s', async (status, settle) => {
    show([WORDS, NEXT]);
    await send('bravo');
    await settle();
    await expectPanel(`${status}: bravo${status === 'failed' ? ' [Retry]' : ''}`);
    await reopenTab();

    await expectPanel(`${status}: bravo${status === 'failed' ? ' [Retry]' : ''}`);
    expect(highlighted()).toEqual(['words:bravo']);
  });

  it.each(EDITS)('is back on its words, and Retry marks them, when their line was %s before', async (_edited, edit) => {
    show([WORDS, NEXT]);
    await send('bravo');
    await collabRefuses();
    edit();
    await expectPanel('failed: bravo [Retry]');
    await reopenTab();

    await expectPanel('failed: bravo [Retry]');
    expect(highlighted()).toEqual(['words:bravo']);
    await retryLands();
    expect(marked()).toEqual(['words:bravo']);
    await expectPanel('written: bravo');
  });

  it('is back with its card when it is on a picture', async () => {
    show([WORDS, PICTURE]);
    await saveUnansweredOnPicture();
    await collabRefuses();
    await reopenTab();

    await expectPanel('failed: a.png [Retry]');
  });

  it('still says its words are gone when they were deleted before', async () => {
    show([WORDS, NEXT]);
    await send('bravo');
    await collabRefuses();
    deleteWords('bravo');
    await expectPanel(`notice: ${WORDS_GONE}`);
    await reopenTab();

    await expectPanel(`notice: ${WORDS_GONE}`);
  });
});

describe('a Document comment not written yet whose deleted words undo brings back (design 7.1)', () => {
  beforeEach(() => fakeCollab.keepCopy(NAME));

  it('control: is back when nothing else was sent or answered meanwhile', async () => {
    show([WORDS, NEXT]);
    await send('alpha');
    await collabRefuses();
    deleteWords('alpha');
    await expectPanel(`notice: ${WORDS_GONE}`);
    undo();

    await expectPanel('failed: alpha [Retry]');
    expect(highlighted()).toEqual(['words:alpha']);
  });

  it('is back with its highlight, card, quote and Retry when it failed meanwhile', async () => {
    show([WORDS, NEXT]);
    await send('alpha');
    deleteWords('alpha');
    await collabRefuses();
    await expectPanel(`notice: ${WORDS_GONE}`);
    undo();

    await expectPanel('failed: alpha [Retry]');
    expect(highlighted()).toEqual(['words:alpha']);
  });

  it('is back with its highlight, card, quote and Retry when another comment was sent meanwhile', async () => {
    show([WORDS, NEXT]);
    await send('alpha');
    await collabRefuses();
    deleteWords('alpha');
    await send('charlie');
    undo();

    await waitFor(() => expect(highlighted()).toEqual(['words:alpha', 'words:charlie']));
    await expectPanel('failed: alpha [Retry]', 'sending: charlie');
  });

  it('is back with its highlight, card, quote and Retry when another comment landed meanwhile', async () => {
    show([WORDS, NEXT]);
    await send('alpha');
    await collabRefuses();
    await send('charlie');
    deleteWords('alpha');
    await collabAnswers();
    expect(marked()).toEqual(['words:charlie']);
    undo();

    await expectPanel('failed: alpha [Retry]', 'written: charlie');
    expect(highlighted()).toEqual(['words:alpha']);
  });
});

describe('the card of a Document comment not written yet follows the body (design 7.1)', () => {
  it('control: quotes the new words when they grew', async () => {
    show();
    await send('alpha');
    const { from } = placeOf('pha');
    act(() => {
      const view = handle.editor.prosemirrorView!;
      view.dispatch(view.state.tr.insertText('XX', from));
    });

    await expectPanel('sending: alXXpha');
    expect(washed()).toEqual(['alXXpha']);
  });

  it.each(STATUSES)('quotes the new words when one letter was replaced while %s', async (status, settle) => {
    show();
    await send('alpha');
    await settle();
    await expectPanel(`${status}: alpha${status === 'failed' ? ' [Retry]' : ''}`);
    const { from } = placeOf('pha');
    act(() => {
      const view = handle.editor.prosemirrorView!;
      view.dispatch(view.state.tr.insertText('X', from, from + 1));
    });

    expect(washed()).toEqual(['alXha']);
    await expectPanel(`${status}: alXha${status === 'failed' ? ' [Retry]' : ''}`);
  });

  it('says the picture is gone once it is deleted, the comment having failed before', async () => {
    show([WORDS, PICTURE]);
    await saveUnansweredOnPicture();
    await collabRefuses();
    await expectPanel('failed: a.png [Retry]');
    act(() => {
      handle.editor.removeBlocks(['pic']);
    });

    await expectPanel(`notice: ${PICTURE_GONE}`);
  });

  it('is back with Retry when undo brings its picture back', async () => {
    show([WORDS, PICTURE]);
    await saveUnansweredOnPicture();
    handle.undoManager.stopCapturing();
    act(() => {
      handle.editor.removeBlocks(['pic']);
    });
    handle.undoManager.stopCapturing();
    await collabRefuses();
    await expectPanel(`notice: ${PICTURE_GONE}`);
    undo();

    await expectPanel('failed: a.png [Retry]');
  });
});

describe('a new Document comment whose words were moved before collab wrote it (design 4.4, 7.1)', () => {
  beforeEach(() => fakeCollab.keepCopy(NAME));

  it('control: is marked by collab when its words stayed put', async () => {
    show([WORDS, NEXT]);
    await send('bravo');
    await collabAnswers();

    expect(marked()).toEqual(['words:bravo']);
    await expectPanel('written: bravo');
  });

  it.each(EDITS)('marks the words it was following when their line was %s while it was being sent', async (_edited, edit) => {
    show([WORDS, NEXT]);
    await send('bravo');
    edit();
    expect(highlighted()).toEqual(['words:bravo']);
    await collabAnswers();

    expect(marked()).toEqual(['words:bravo']);
    await expectPanel('written: bravo');
  });

  it('holds the mark already at the moment its sending card goes, so the comment never vanishes from the panel', async () => {
    show([WORDS, NEXT]);
    await send('bravo');
    act(() => {
      handle.editor.updateBlock('words', { type: 'bulletListItem' } as never);
    });
    const seen: Array<{ queued: number; marked: string[] }> = [];
    renderHook(() => {
      const queued = useQueuedAnnotations(annotationSendGroup(NAME, NEW_THREADS)).length;
      seen.push({ queued, marked: marked() });
    });
    expect(seen.at(-1)).toEqual({ queued: 1, marked: [] });
    await collabAnswers();

    const afterLanding = seen.filter(({ queued }) => queued === 0);
    expect(afterLanding.length).toBeGreaterThan(0);
    expect(afterLanding.map(({ marked: words }) => words)).toEqual(afterLanding.map(() => ['words:bravo']));
  });

  it('changes nothing more in the body when collab already marked its words', async () => {
    show([WORDS, NEXT]);
    await send('bravo');
    const fromPage: Uint8Array[] = [];
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== FAKE_COLLAB_ORIGIN) fromPage.push(update);
    });
    await collabAnswers();

    expect(marked()).toEqual(['words:bravo']);
    expect(fromPage).toHaveLength(0);
  });

  it('leaves the marking to collab alone for a Commenter, who cannot change the body', async () => {
    role = 'commenter';
    fakeCollab.caller = { userId: 'u1', role: 'commenter' };
    show([WORDS, NEXT]);
    await send('bravo');
    // Someone who can edit makes the line a list item meanwhile; collab's positions no longer resolve.
    act(() => {
      handle.editor.updateBlock('words', { type: 'bulletListItem' } as never);
    });
    const fromPage: Uint8Array[] = [];
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== FAKE_COLLAB_ORIGIN) fromPage.push(update);
    });
    await collabAnswers();

    expect(fakeCollab.types()).toEqual(['annotation:thread:create']);
    expect(marked()).toEqual([]);
    expect(fromPage).toHaveLength(0);
  });
});
