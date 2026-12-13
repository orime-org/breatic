// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a user can do to a thread from its card (#18, A7 · A8 · A9 · A10 ·
 * A11 · A12 · A17).
 *
 * The rights are `annotationRights`, delivered with canvas annotations, so a
 * comment and a canvas note answer the same question the same way: the author
 * may withdraw their own, an owner may remove anybody's, and nobody may
 * rewrite what somebody else said. Resolving is not the author's privilege —
 * settling a discussion belongs to whoever may write.
 *
 * WHAT THE CARD OFFERS AND WHAT THE STORE ALLOWS ARE TWO ANSWERS TO ONE
 * QUESTION. The store asks its auth before every write, so a control the card
 * should not have drawn would fail rather than damage anything; what these
 * cases hold is that the card does not draw it.
 *
 * TDD: red because the card has no actions yet.
 */

import { screen, waitFor, renderHook, act, cleanup, fireEvent } from '@testing-library/react';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

import { CommentsExtension } from '@blocknote/core/comments';
import type { ProjectRole } from '@breatic/shared';

import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import {
  _resetDocumentEditorCacheForTests,
  type DocumentEditorHandle,
} from '@web/spaces/document/document-editor-cache';
import { NOTE_MAX_CHARS } from '@breatic/shared';
import { selectThreads } from '@web/spaces/document/document-comment-selection';
import {
  COMMENT_MARK,
  asCommentBody,
} from '@web/spaces/document/document-comment-extension';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore } from '@web/stores/current-user';
import { usersApi } from '@web/data/api/users';
import { fillMentionBox, mentionBoxEditor, mentionBoxText } from '@web/test-utils/mention-box';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { _resetForTests, getDoc } from '@web/data/yjs/manager';

// Collab writes every annotation (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

/** Who the user is while these cases run. */
const ME = 'u1';

describe('what a card lets a user do', () => {
  const NAME = 'project-p/document-comment-actions';
  let doc: Y.Doc;
  let awareness: Awareness;
  let handle: DocumentEditorHandle;
  let role: ProjectRole;

  beforeEach(async () => {
    role = 'editor';
    useCurrentUserStore.setState({
      user: { id: ME, name: 'Me', email: 'me@example.com' },
    } as never);
    doc = getDoc(NAME);
    awareness = new Awareness(doc);
    const { result } = renderHook(() =>
      useDocumentEditor({
        doc,
        name: NAME,
        caretProvider: { awareness },
        readWho: () => ({ role, viewerId: ME }),
      }),
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    handle = result.current!;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetDocumentEditorCacheForTests();
    awareness.destroy();
    _resetForTests();
    fakeCollab.reset();
    useCurrentUserStore.setState({ user: null } as never);
  });

  /**
   * Mounts the chrome, puts one line in the body, and opens the panel.
   * @param myRole - The role the chrome is drawn for.
   * @param body - Whether to write that line, or keep the body a mount before
   *   left, comments and all.
   */
  async function open(
    myRole: ProjectRole = 'editor',
    body: 'fresh' | 'kept' = 'fresh',
  ): Promise<void> {
    role = myRole;
    fakeCollab.caller.role = myRole;
    render(<DocumentEditor handle={handle} myRole={myRole} readOnly={myRole === 'viewer'} />);
    if (body === 'fresh') {
      act(() => {
        handle.editor.replaceBlocks(handle.editor.document, [
          { type: 'paragraph', content: 'alpha bravo charlie' },
        ] as never);
      });
    }
    const user = userEvent.setup();
    await user.click(screen.getByTestId('doc-rail-comments'));
    await screen.findByTestId('doc-comment-rail');
  }

  /**
   * Writes one comment over the first word.
   * @param body - What it says.
   * @param metadata - What the comment carries beside its words.
   */
  async function comment(body: string, metadata?: Record<string, unknown>): Promise<void> {
    let run: { from: number; to: number } | undefined;
    handle.editor.prosemirrorState.doc.descendants((node, pos) => {
      if (node.isText && run === undefined) {
        run = { from: pos, to: pos + node.nodeSize };
      }
      return true;
    });
    const comments = handle.editor.getExtension(CommentsExtension)!;
    await act(async () => {
      const thread = await comments.threadStore.createThread({
        initialComment: { body: asCommentBody(body), ...(metadata === undefined ? {} : { metadata }) },
      });
      const view = handle.editor.prosemirrorView!;
      const mark = view.state.schema.marks[COMMENT_MARK]!.create({
        threadId: thread.id,
        orphan: false,
      });
      view.dispatch(view.state.tr.addMark(run!.from, run!.from + 5, mark));
    });
  }

  /**
   * Opens the only thread, which is what puts its controls on screen.
   */
  async function read(): Promise<void> {
    await userEvent.click(await screen.findByTestId('doc-comment-card'));
  }

  /**
   * Answers the only thread, the way a peer's reply arrives.
   * @param body - What the reply says.
   */
  async function answer(body: string): Promise<void> {
    const store = handle.editor.getExtension(CommentsExtension)!.threadStore;
    const threadId = [...store.getThreads().keys()][0]!;
    await act(async () => {
      await store.addComment({ threadId, comment: { body: asCommentBody(body) as never } });
    });
  }

  /** Ends the reading, which a press on plain text does in a browser. */
  function lookAway(): void {
    act(() => {
      selectThreads(handle.editor, []);
    });
  }

  /** The only thread in the document. */
  function onlyThread(): { resolved: boolean; comments: unknown[] } {
    const store = handle.editor.getExtension(CommentsExtension)!.threadStore;
    return [...store.getThreads().values()][0] as never;
  }

  it('marks a comment that came from an Agent proposal (inner#1509)', async () => {
    await open();
    await comment('the Agent wrote this', { fromAgent: true });

    expect((await screen.findByTestId('doc-comment-from-agent')).textContent).toBe('from Agent');
  });

  it('marks no comment the user wrote', async () => {
    await open();
    await comment('the user wrote this');
    await screen.findByText('the user wrote this');

    expect(screen.queryByTestId('doc-comment-from-agent')).toBeNull();
  });

  it('takes a reply and shows it under the first comment', async () => {
    await open();
    await comment('the first thing');
    await read();

    fillMentionBox(await screen.findByTestId('doc-comment-reply-input'), 'the second thing');
    await userEvent.click(screen.getByTestId('doc-comment-reply-save'));

    expect(await screen.findByText('the second thing')).toBeInTheDocument();
    await waitFor(() => {
      expect(onlyThread().comments).toHaveLength(2);
    });
  });

  it('refuses to send an empty reply', async () => {
    // Enter is still reachable on a blank draft — the keys belong to the box,
    // not to the button A26 only draws once there are words — so the write
    // itself has to refuse as well.
    await open();
    await comment('the first thing');
    await read();

    const box = await screen.findByTestId('doc-comment-reply-input');
    fillMentionBox(box, '   ');
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(onlyThread().comments).toHaveLength(1);
  });

  it('resolves a thread, which takes it out of the unresolved group', async () => {
    await open();
    await comment('done with this');
    await read();

    await userEvent.click(await screen.findByTestId('doc-comment-resolve'));

    await waitFor(() => {
      expect(onlyThread().resolved).toBe(true);
    });
    expect(screen.queryByTestId('doc-comment-card')).toBeNull();
  });

  it('reopens a resolved thread from the all filter', async () => {
    await open();
    await comment('done with this');
    await read();
    await userEvent.click(await screen.findByTestId('doc-comment-resolve'));
    await waitFor(() => expect(onlyThread().resolved).toBe(true));

    await userEvent.click(screen.getByTestId('doc-comment-rail-filter-all'));
    await read();
    await userEvent.click(await screen.findByTestId('doc-comment-reopen'));

    await waitFor(() => {
      expect(onlyThread().resolved).toBe(false);
    });
  });

  it('lets the author withdraw the thread they opened', async () => {
    await open();
    await comment('never mind');
    await read();

    await userEvent.click(await screen.findByTestId('doc-comment-delete'));

    await waitFor(() => {
      expect(screen.queryByTestId('doc-comment-card')).toBeNull();
    });
    expect(
      handle.editor.getExtension(CommentsExtension)!.threadStore.getThreads()
        .size,
    ).toBe(0);
  });

  it('keeps its controls until the user opens the thread', async () => {
    // The panel is a column of threads to read. Every card carrying a reply
    // box and two buttons is a column of controls, and only one of them is
    // about the thread the user is on (user 2026-09-22).
    await open();
    await comment('something to answer');
    await screen.findByTestId('doc-comment-card');

    expect(screen.queryByTestId('doc-comment-reply-input')).toBeNull();
    expect(screen.queryByTestId('doc-comment-resolve')).toBeNull();
    expect(screen.queryByTestId('doc-comment-delete')).toBeNull();
  });

  it('offers them once the user opens it', async () => {
    await open();
    await comment('something to answer');

    await read();

    expect(
      await screen.findByTestId('doc-comment-reply-input'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('doc-comment-resolve')).toBeInTheDocument();
    expect(screen.getByTestId('doc-comment-delete')).toBeInTheDocument();
  });

  it('bounds a reply at the length one person may write on a comment', async () => {
    await open();
    await comment('the first thing');
    await read();

    // The box takes words up to the cap and refuses any letter past it.
    const box = screen.getByTestId('doc-comment-reply-input');
    fillMentionBox(box, 'x'.repeat(NOTE_MAX_CHARS));
    act(() => {
      mentionBoxEditor(box).chain().focus('end').insertContent('y').run();
    });
    expect(mentionBoxText(box)).toBe('x'.repeat(NOTE_MAX_CHARS));
  });

  it('offers nothing to press until the reply box holds words', async () => {
    await open();
    await comment('the first thing');
    await read();

    expect(screen.queryByTestId('doc-comment-reply-save')).toBeNull();
    expect(screen.queryByTestId('doc-comment-reply-cancel')).toBeNull();

    fillMentionBox(screen.getByTestId('doc-comment-reply-input'), 'half a thought');

    expect(screen.getByTestId('doc-comment-reply-save')).toBeInTheDocument();
    expect(screen.getByTestId('doc-comment-reply-cancel')).toBeInTheDocument();
  });

  it('throws the words away when the reply is called off', async () => {
    await open();
    await comment('the first thing');
    await read();
    fillMentionBox(screen.getByTestId('doc-comment-reply-input'), 'never mind');

    await userEvent.click(screen.getByTestId('doc-comment-reply-cancel'));

    expect(mentionBoxText(screen.getByTestId('doc-comment-reply-input'))).toBe('');
    expect(screen.queryByTestId('doc-comment-reply-save')).toBeNull();
    expect(onlyThread().comments).toHaveLength(1);
  });

  it('sends the reply on Enter', async () => {
    await open();
    await comment('the first thing');
    await read();

    const box = screen.getByTestId('doc-comment-reply-input');
    fillMentionBox(box, 'answered from the keyboard');
    fireEvent.keyDown(box, { key: 'Enter' });

    // It shows as sending first and is replaced by the written reply (inner#2291 design 7.1).
    await waitFor(() => {
      expect(screen.getAllByTestId('doc-comment-entry').some((entry) => entry.textContent?.includes('answered from the keyboard'))).toBe(true);
    });
    await waitFor(() => {
      expect(onlyThread().comments).toHaveLength(2);
    });
  });

  it('keeps the words while an input method is composing them', async () => {
    // A user choosing characters presses Enter to pick one, and that press
    // belongs to the IME. `KeyboardEvent.isComposing` is what says so.
    await open();
    await comment('the first thing');
    await read();
    const box = screen.getByTestId('doc-comment-reply-input');
    fillMentionBox(box, 'half a thought');

    // A browser starts the composition before the key that picks a character.
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });

    expect(onlyThread().comments).toHaveLength(1);
    expect(mentionBoxText(box)).toBe('half a thought');
  });

  it('takes Shift+Enter as a line inside the reply', async () => {
    await open();
    await comment('the first thing');
    await read();
    const box = screen.getByTestId('doc-comment-reply-input');
    fillMentionBox(box, 'one');
    act(() => {
      mentionBoxEditor(box).commands.focus('end');
    });

    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    act(() => {
      mentionBoxEditor(box).commands.insertContent('two');
    });

    expect(onlyThread().comments).toHaveLength(1);
    expect(mentionBoxText(box)).toBe('one\ntwo');
  });

  it('folds a thread nobody is reading down to two comments', async () => {
    // The first comment and the most recent one, which is how CKEditor's
    // sidebar folds an inactive thread (`maxCommentsWhenCollapsed`, 2).
    await open();
    await comment('the first');
    await answer('the second');
    await answer('the third');
    await answer('the fourth');

    expect(screen.getAllByTestId('doc-comment-entry')).toHaveLength(2);
    expect(screen.getByText('the first')).toBeInTheDocument();
    expect(screen.getByText('the fourth')).toBeInTheDocument();
    expect(screen.queryByText('the second')).toBeNull();
    expect(screen.getByTestId('doc-comment-folded-count')).toHaveTextContent(
      '2',
    );
  });

  it('shows every comment once the user opens it', async () => {
    await open();
    await comment('the first');
    await answer('the second');
    await answer('the third');
    await answer('the fourth');

    await read();

    expect(screen.getAllByTestId('doc-comment-entry')).toHaveLength(4);
    expect(screen.getByText('the second')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-comment-folded-count')).toBeNull();
  });

  it('leaves a thread with nothing to hold back unfolded', async () => {
    await open();
    await comment('the first');
    await answer('the second');

    expect(screen.getAllByTestId('doc-comment-entry')).toHaveLength(2);
    expect(screen.queryByTestId('doc-comment-folded-count')).toBeNull();
  });

  it('opens a thread from the keyboard', async () => {
    // Everything a user can do to a thread is drawn only once it is open,
    // and opening it had exactly one route: a pointer press. An unread card
    // holds nothing focusable — measured 2026-09-23: the panel offered the
    // keyboard its two filters and its close button and nothing else — so
    // the card itself takes the focus, and the key that opens it is the one
    // that presses anything.
    await open();
    await comment('the first thing');
    const card = await screen.findByTestId('doc-comment-card');
    expect(screen.queryByTestId('doc-comment-reply-input')).toBeNull();

    fireEvent.keyDown(card.parentElement!, { key: 'Enter' });

    expect(
      await screen.findByTestId('doc-comment-reply-input'),
    ).toBeInTheDocument();
  });

  it('gives the keyboard a card to land on', async () => {
    // An unread card holds nothing focusable — its controls are what opening
    // it draws — so without the card itself taking the focus, the panel is
    // reachable and every thread in it is not.
    await open();
    await comment('the first thing');
    const card = await screen.findByTestId('doc-comment-card');

    card.parentElement!.focus();

    expect(document.activeElement).toBe(card.parentElement);
  });

  it('leaves a thread shut when the focus only arrives', async () => {
    // Reaching a card is what resting a pointer on it is (A24), not what
    // pressing it is (A7): the words it covers go deeper and the thread
    // stays as it was. Opening on arrival would also move the card — it
    // becomes the column's pivot — out from under the focus ring that just
    // scrolled to it.
    await open();
    await comment('the first thing');
    const card = await screen.findByTestId('doc-comment-card');

    card.parentElement!.focus();
    await screen.findByTestId('doc-comment-card');

    expect(screen.queryByTestId('doc-comment-reply-input')).toBeNull();
  });

  it('offers nothing to send on a reply of only spaces', async () => {
    // The card refuses blank words, so Save on a whitespace draft is a
    // control that looks live and answers nothing — measured 2026-09-23: the
    // thread stayed at one comment and no notice appeared, by pointer and by
    // key. What is drawn now asks what the write asks.
    await open();
    await comment('the first');
    await read();

    fillMentionBox(screen.getByTestId('doc-comment-reply-input'), '   ');

    expect(screen.queryByTestId('doc-comment-reply-save')).toBeNull();
  });

  it('cuts a lone comment short while nobody is reading it', async () => {
    // The rule has no comment count in it: a thread nobody is reading shows
    // its first and most recent comment, three lines each. Holding back
    // comments needs more than two of them; cutting each one short does not,
    // and a single comment at the 300-character cap is about nine lines in a
    // 288px column.
    await open();
    await comment('x'.repeat(280));

    const entry = screen.getByTestId('doc-comment-entry');
    expect(entry.querySelector('.line-clamp-3')).not.toBeNull();
  });

  it('puts an avatar of its author before each comment', async () => {
    // Several replies on one card read as one paragraph without a mark on
    // each; the initials stand in while an account has no picture.
    vi.spyOn(usersApi, 'getByIds').mockResolvedValue([
      { id: ME, name: 'Mia Chen', email: 'me@example.com' },
    ]);
    await open();
    await comment('the first');
    await answer('the second');

    await waitFor(() => {
      expect(
        screen.getAllByTestId('doc-comment-avatar').map((a) => a.textContent),
      ).toEqual(['M', 'M']);
    });
  });

  it('gives an author nobody can name the first letter of that word', async () => {
    vi.spyOn(usersApi, 'getByIds').mockResolvedValue([]);
    await open();
    await comment('the first');

    await waitFor(() => {
      expect(screen.getByTestId('doc-comment-avatar').textContent).toBe('U');
    });
  });

  it('shows a lone comment whole once the user opens it', async () => {
    await open();
    await comment('x'.repeat(280));

    await read();

    const entry = screen.getByTestId('doc-comment-entry');
    expect(entry.querySelector('.line-clamp-3')).toBeNull();
  });

  it('keeps a reply out of reach on a card nobody is reading', async () => {
    // Every other control obeys "only on the thread being read"; this one
    // withdraws a reply, so it obeys it too.
    await open();
    await comment('the first');
    await answer('the second');
    await read();
    expect(screen.getAllByTestId('doc-comment-delete-reply')).toHaveLength(1);

    lookAway();

    expect(screen.queryByTestId('doc-comment-delete-reply')).toBeNull();
  });

  it('takes out only the reply whose delete is pressed (A11)', async () => {
    await open();
    await comment('the first');
    await answer('the second');
    await answer('the third');
    await read();

    await userEvent.click(screen.getAllByTestId('doc-comment-delete-reply')[0]!);

    await waitFor(() => {
      expect(
        screen.getAllByTestId('doc-comment-entry').map((entry) => entry.textContent),
      ).toEqual([
        expect.stringContaining('the first'),
        expect.stringContaining('the third'),
      ]);
    });
    expect(screen.getAllByTestId('doc-comment-card')).toHaveLength(1);
  });

  it('offers a viewer nothing to write with', async () => {
    // A17: they read the whole panel and may not write in it. The store would
    // refuse anyway; what this holds is that the card does not offer.
    await open('editor');
    await comment('something to look at');
    await screen.findByTestId('doc-comment-card');

    cleanup();
    await open('viewer', 'kept');

    expect(await screen.findByTestId('doc-comment-card')).toBeInTheDocument();
    await read();
    expect(screen.queryByTestId('doc-comment-reply-input')).toBeNull();
    expect(screen.queryByTestId('doc-comment-resolve')).toBeNull();
    expect(screen.queryByTestId('doc-comment-delete')).toBeNull();
  });

  it('says so when a write does not go through', async () => {
    // The store asks its own auth before every write and throws when the
    // answer is no, and a thread a peer settled or deleted throws as well.
    // Whether that happens is not ours to promise; whether the user is
    // told is.
    await open();
    await comment('about alpha');
    await read();
    const store = handle.editor.getExtension(CommentsExtension)!.threadStore;
    vi.spyOn(store, 'resolveThread').mockRejectedValue(new Error('refused'));

    await userEvent.click(screen.getByTestId('doc-comment-resolve'));

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled();
    });
  });

  it('says so when a reply does not go through', async () => {
    await open();
    await comment('about alpha');
    await read();
    const store = handle.editor.getExtension(CommentsExtension)!.threadStore;
    vi.spyOn(store, 'addComment').mockRejectedValue(new Error('refused'));

    fillMentionBox(screen.getByTestId('doc-comment-reply-input'), 'a reply');
    await userEvent.click(screen.getByTestId('doc-comment-reply-save'));

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalled();
    });
  });
});
