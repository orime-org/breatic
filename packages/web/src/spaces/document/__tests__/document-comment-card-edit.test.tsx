// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The author rewrites their own words on a card that offers editing (inner#2222 A7): only on the
 * thread being read, only their own comments, and never for someone who may only read.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DocumentCommentCard } from '@web/spaces/document/DocumentCommentCard';
import type { CommentCardView } from '@web/spaces/document/use-comment-cards';
import { MentionRosterProvider } from '@web/features/annotation-mentions/mention-names';
import { ownDirection } from '@web/test-utils/own-direction';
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
 * @param props.onEdit - Hands a rewrite over, when the card offers it; false for a full Space.
 * @returns The render result.
 */
function show({ role = 'editor', onEdit }: { role?: 'editor' | 'viewer'; onEdit?: (threadId: string, commentId: string, body: string) => boolean }): ReturnType<typeof render> {
  const noop = (): void => undefined;
  return render(
    <DocumentCommentCard card={CARD} marked={false} reading myRole={role} viewerId='u1' draft='' onDraft={noop}
      onReply={() => true} onResolve={noop} onReopen={noop} onDelete={noop} onDeleteReply={noop} onEdit={onEdit} />,
  );
}

afterEach(cleanup);

describe('the directions on a card (inner#2466)', () => {
  it('reads the quoted words and each author in their own', () => {
    const { container } = show({});
    for (const words of [CARD.quote, 'Ann', 'Bo']) expect.soft(ownDirection(container, words), words).toEqual({ dir: 'auto', from: words });
  });
});

describe('editing a comment on its card', () => {
  it('offers the author their own comment and sends the words they rewrite, closing the box at once', () => {
    const onEdit = vi.fn(() => true);
    show({ onEdit });
    const edits = screen.getAllByTestId('doc-comment-edit');
    expect(edits).toHaveLength(1);
    fireEvent.click(edits[0]!);
    const box = screen.getByTestId('doc-comment-edit-input');
    expect(mentionBoxText(box)).toBe('warmer sky');
    fillMentionBox(box, 'a warmer sky');
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    expect(onEdit).toHaveBeenCalledWith('t1', 'c1', 'a warmer sky');
    // Collab writes it (inner#2291); the box waits for no answer, and the send queue shows the words meanwhile.
    expect(screen.queryByTestId('doc-comment-edit-input')).toBeNull();
  });

  it('keeps the box open with its words when the rewrite could not go, and sends them on the next press', () => {
    const onEdit = vi.fn(() => true).mockReturnValueOnce(false);
    show({ onEdit });
    fireEvent.click(screen.getByTestId('doc-comment-edit'));
    fillMentionBox(screen.getByTestId('doc-comment-edit-input'), 'a warmer sky');
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    expect(mentionBoxText(screen.getByTestId('doc-comment-edit-input'))).toBe('a warmer sky');
    fireEvent.click(screen.getByTestId('doc-comment-edit-save'));
    expect(onEdit).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('doc-comment-edit-input')).toBeNull();
  });

  it('offers nothing to someone who may only read, or on a card that does not edit', () => {
    show({ role: 'viewer', onEdit: () => true });
    expect(screen.queryByTestId('doc-comment-edit')).toBeNull();
    cleanup();
    show({});
    expect(screen.queryByTestId('doc-comment-edit')).toBeNull();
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
