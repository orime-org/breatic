// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The author rewrites their own words on a card that offers editing (inner#2222 A7): only on the
 * thread being read, only their own comments, and never for someone who may only read.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DocumentCommentCard } from '@web/spaces/document/DocumentCommentCard';
import type { CommentCardView } from '@web/spaces/document/use-comment-cards';
import { MentionRosterProvider } from '@web/features/annotation-mentions/mention-names';
import { fillMentionBox, mentionBoxEditor, mentionBoxText } from '@web/test-utils/mention-box';

const CARD: CommentCardView = {
  id: 't1',
  settled: false,
  quote: '0:01.00',
  media: null,
  entries: [
    { id: 'c1', author: 'Ann', authorId: 'u1', avatarUrl: null, body: 'warmer sky', createdAt: new Date(1), fromAgent: false },
    { id: 'c2', author: 'Bo', authorId: 'u2', avatarUrl: null, body: 'agreed', createdAt: new Date(2), fromAgent: false },
  ],
};

/**
 * The card as a person sees it.
 * @param props - Who reads, and whether editing is offered.
 * @param props.role - Their role.
 * @param props.onEdit - Rewrites a comment, when the card offers it.
 * @returns The render result.
 */
function show({ role = 'editor', onEdit }: { role?: 'editor' | 'viewer'; onEdit?: (threadId: string, commentId: string, body: string) => Promise<boolean> }): ReturnType<typeof render> {
  const noop = (): void => undefined;
  return render(
    <DocumentCommentCard card={CARD} marked={false} reading myRole={role} viewerId='u1' draft='' onDraft={noop}
      onReply={() => true} onResolve={noop} onReopen={noop} onDelete={noop} onDeleteReply={noop} onEdit={onEdit} />,
  );
}

afterEach(cleanup);

describe('editing a comment on its card', () => {
  it('offers the author their own comment and sends the words they rewrite', async () => {
    const onEdit = vi.fn(async () => true);
    show({ onEdit });
    const edits = screen.getAllByTestId('doc-comment-edit');
    expect(edits).toHaveLength(1);
    fireEvent.click(edits[0]!);
    const box = screen.getByTestId('doc-comment-edit-input');
    expect(mentionBoxText(box)).toBe('warmer sky');
    fillMentionBox(box, 'a warmer sky');
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    expect(onEdit).toHaveBeenCalledWith('t1', 'c1', 'a warmer sky');
    await vi.waitFor(() => expect(screen.queryByTestId('doc-comment-edit-input')).toBeNull());
  });

  it('offers nothing to someone who may only read, or on a card that does not edit', () => {
    show({ role: 'viewer', onEdit: async () => true });
    expect(screen.queryByTestId('doc-comment-edit')).toBeNull();
    cleanup();
    show({});
    expect(screen.queryByTestId('doc-comment-edit')).toBeNull();
  });
});

describe('the rewrite box while collab is writing it (inner#2291)', () => {
  /**
   * Rewrite the user's own comment and press Save, collab not having answered yet.
   * @returns The spy on the rewrite, and what answers it.
   */
  function save(): { onEdit: ReturnType<typeof vi.fn>; answer: (landed: boolean) => Promise<void> } {
    let settle: (landed: boolean) => void = () => undefined;
    const onEdit = vi.fn((_threadId: string, _commentId: string, _body: string) => new Promise<boolean>((resolve) => {
      settle = resolve;
    }));
    show({ onEdit });
    fireEvent.click(screen.getByTestId('doc-comment-edit'));
    fillMentionBox(screen.getByTestId('doc-comment-edit-input'), 'a warmer sky');
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    return {
      onEdit,
      answer: async (landed) => {
        await act(async () => {
          settle(landed);
          await new Promise((done) => setTimeout(done, 0));
        });
      },
    };
  }

  it('sends one rewrite however often it is pressed', async () => {
    const { onEdit, answer } = save();
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    fireEvent.keyDown(screen.getByTestId('doc-comment-edit-input'), { key: 'Enter' });
    expect(onEdit).toHaveBeenCalledTimes(1);
    await answer(true);
    expect(screen.queryByTestId('doc-comment-edit-input')).toBeNull();
  });

  it('shows Save loading and Cancel disabled', () => {
    save();
    expect(screen.getByTestId('doc-comment-edit-save')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('doc-comment-edit-cancel')).toBeDisabled();
  });

  it.each([
    ['Cancel', () => { fireEvent.click(screen.getByTestId('doc-comment-edit-cancel')); }],
    ['Escape', () => { fireEvent.keyDown(screen.getByTestId('doc-comment-edit-input'), { key: 'Escape' }); }],
    ['typing', () => {
      act(() => {
        const { view } = mentionBoxEditor(screen.getByTestId('doc-comment-edit-input'));
        view.dispatch(view.state.tr.insertText('much '));
      });
    }],
  ])('is not moved by %s', (_what, doIt) => {
    save();
    doIt();
    expect(mentionBoxText(screen.getByTestId('doc-comment-edit-input'))).toBe('a warmer sky');
  });

  it('can be sent again, words and all, when it did not land', async () => {
    const { onEdit, answer } = save();
    expect(screen.getByTestId('doc-comment-edit-save')).toHaveAttribute('aria-busy', 'true');
    await answer(false);
    expect(mentionBoxText(screen.getByTestId('doc-comment-edit-input'))).toBe('a warmer sky');
    expect(screen.getByTestId('doc-comment-edit-save')).not.toHaveAttribute('aria-busy');
    expect(screen.getByTestId('doc-comment-edit-cancel')).toBeEnabled();
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    expect(onEdit).toHaveBeenCalledTimes(2);
  });
});

describe('the reply box on a card whose annotations send no notices (inner#2342)', () => {
  /**
   * Shows the card among the Project's members and types @ in its reply box.
   * @param allowMentions - Whether the card offers mentions.
   * @returns Whether the member list opened.
   */
  async function listOpensOnAt(allowMentions: boolean | undefined): Promise<boolean> {
    const noop = (): void => undefined;
    render(
      <MentionRosterProvider members={[{ id: '22222222-2222-4222-8222-222222222222', name: 'Bo', avatarUrl: null }]}>
        <DocumentCommentCard card={CARD} marked={false} reading myRole='editor' viewerId='u1' draft='' onDraft={noop}
          onReply={() => true} onResolve={noop} onReopen={noop} onDelete={noop} onDeleteReply={noop} allowMentions={allowMentions} />
      </MentionRosterProvider>,
    );
    const editor = mentionBoxEditor(screen.getByTestId('doc-comment-reply-input'));
    React.act(() => {
      editor.view.dispatch(editor.state.tr.insertText('@'));
    });
    await new Promise((done) => setTimeout(done, 50));
    const open = document.querySelector('[data-testid^="reference-mention-option-"]') !== null;
    cleanup();
    return open;
  }

  it('lists the members on @ by default, and offers no list where mentions are off', async () => {
    expect(await listOpensOnAt(undefined)).toBe(true);
    expect(await listOpensOnAt(false)).toBe(false);
  });
});
