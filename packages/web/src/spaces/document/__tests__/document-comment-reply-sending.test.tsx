// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Document comment card's reply box while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-10-2291-annotation-sending`), in the comment panel over a real editor and a stand-in collab that can be
 * held: a sent reply leaves the box at once and waits at the end of its thread as "sending"; once collab has written
 * it the real reply stands in its place and the next one typed meanwhile is still in the box; a refused reply stays as
 * "failed" until the user retries it, and the retry writes it once.
 *
 * The entry is `annotation-send-entry` (`data-status` `sending` or `failed`), its buttons `annotation-send-retry` and
 * `annotation-send-discard`, as on every box the send queue serves.
 */

import { act, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

import { CommentsExtension } from '@blocknote/core/comments';

import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { _resetDocumentEditorCacheForTests, type DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { COMMENT_MARK, asCommentBody } from '@web/spaces/document/document-comment-extension';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { _resetForTests, getDoc } from '@web/data/yjs/manager';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

// Collab writes every comment (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

const NAME = 'project-p/document-comment-reply-sending';
let doc: Y.Doc;
let awareness: Awareness;
let handle: DocumentEditorHandle;

beforeEach(async () => {
  doc = getDoc(NAME);
  awareness = new Awareness(doc);
  const { result } = renderHook(() =>
    useDocumentEditor({ doc, name: NAME, caretProvider: { awareness }, readWho: () => ({ role: 'editor', viewerId: 'u1' }) }),
  );
  await waitFor(() => expect(result.current).not.toBeNull());
  handle = result.current!;
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  _resetDocumentEditorCacheForTests();
  awareness.destroy();
  _resetForTests();
  fakeCollab.reset();
});

/** Mounts the editor's chrome with one line in the body. */
function show(): void {
  render(<DocumentEditor handle={handle} myRole='editor' readOnly={false} />);
  act(() => {
    handle.editor.replaceBlocks(handle.editor.document, [{ type: 'paragraph', content: 'alpha bravo charlie' }] as never);
  });
}

/**
 * Where the first run of text sits.
 * @returns Its range.
 */
function firstRun(): { from: number; to: number } {
  let at: { from: number; to: number } | undefined;
  handle.editor.prosemirrorState.doc.descendants((node, pos) => {
    if (node.isText && at === undefined) at = { from: pos, to: pos + node.nodeSize };
    return true;
  });
  return at!;
}

/** Puts one comment on "alpha", the way a peer's arrives, and opens its card in the panel. */
async function openThread(): Promise<void> {
  const run = firstRun();
  const comments = handle.editor.getExtension(CommentsExtension)!;
  await act(async () => {
    const thread = await comments.threadStore.createThread({ initialComment: { body: asCommentBody('about alpha') } });
    const view = handle.editor.prosemirrorView!;
    const mark = view.state.schema.marks[COMMENT_MARK]!.create({ threadId: thread.id, orphan: false });
    view.dispatch(view.state.tr.addMark(run.from, run.from + 5, mark));
  });
  await act(async () => {
    await fakeCollab.settled();
  });
  await userEvent.click(screen.getByTestId('doc-rail-comments'));
  await userEvent.click(await screen.findByTestId('doc-comment-card'));
}

/** The reply box. */
const box = (): HTMLElement => screen.getByTestId('doc-comment-reply-input');

/**
 * Writes a reply and presses its send button.
 * @param text - The reply.
 */
async function sendReply(text: string): Promise<void> {
  await userEvent.click(box());
  fillMentionBox(box(), text);
  await userEvent.click(screen.getByTestId('doc-comment-reply-save'));
}

/**
 * The sending and failed entries, in order.
 * @returns Their status and words.
 */
function entries(): Array<{ status: string | null; text: string }> {
  return screen.queryAllByTestId('annotation-send-entry').map((el) => ({ status: el.getAttribute('data-status'), text: el.textContent ?? '' }));
}

/**
 * The thread's comments as the card draws them.
 * @returns Their words.
 */
function comments(): string[] {
  return screen.getAllByTestId('doc-comment-entry').map((el) => el.textContent ?? '');
}

/** Lets the held collab write and answer everything. */
async function collabAnswers(): Promise<void> {
  await act(async () => {
    fakeCollab.release();
    await fakeCollab.settled();
  });
}

describe('a Document comment reply while collab answers (A13)', () => {
  it('empties the box at once and shows the reply as sending at the end of the thread', async () => {
    show();
    await openThread();
    fakeCollab.holding = true;
    await sendReply('one');
    expect(mentionBoxText(box())).toBe('');
    expect(entries()).toEqual([expect.objectContaining({ status: 'sending' })]);
    expect(entries()[0]!.text).toContain('one');
    const lastComment = screen.getAllByTestId('doc-comment-entry').at(-1)!;
    const sending = screen.getByTestId('annotation-send-entry');
    expect(lastComment.compareDocumentPosition(sending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sending.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts the written reply in its place once collab answers, keeping what was typed meanwhile', async () => {
    show();
    await openThread();
    fakeCollab.holding = true;
    await sendReply('one');
    fillMentionBox(box(), 'two');
    await collabAnswers();
    await waitFor(() => expect(entries()).toEqual([]));
    expect(comments()).toHaveLength(2);
    expect(comments()[1]).toContain('one');
    expect(mentionBoxText(box())).toBe('two');
  });

  it('keeps a refused reply as failed until it is retried, and then writes it once under a new id', async () => {
    show();
    await openThread();
    fakeCollab.refusal = { code: 'CONFLICT', message: 'full' };
    await sendReply('one');
    await act(async () => {
      await fakeCollab.settled();
    });
    await waitFor(() => expect(entries()).toEqual([expect.objectContaining({ status: 'failed' })]));
    expect(comments()).toHaveLength(1);
    fakeCollab.refusal = null;
    await userEvent.click(screen.getByTestId('annotation-send-retry'));
    await act(async () => {
      await fakeCollab.settled();
    });
    await waitFor(() => expect(entries()).toEqual([]));
    expect(comments()).toHaveLength(2);
    const replies = fakeCollab.requests.filter((request) => request.type === 'annotation:comment:add');
    expect(replies).toHaveLength(2);
    expect(replies[1]!.id).not.toBe(replies[0]!.id);
  });
});
