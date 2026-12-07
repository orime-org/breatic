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
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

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
      onReply={async () => true} onResolve={noop} onReopen={noop} onDelete={noop} onDeleteReply={noop} onEdit={onEdit} />,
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
