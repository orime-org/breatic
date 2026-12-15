// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The "Assign to Agent" entry on a Document comment card (inner#2413 design 1.4, 3.7): in the card's footer, beside
 * Resolve, for an Editor or the Owner, while the thread is open. A Commenter or a Viewer, who has no built-in Agent,
 * never sees it, nor does anyone on a resolved thread. A media annotation shows the same card (`ThreadStoreCard`).
 *
 * Assumed (left open by the design): the card takes `onAssign`, and the entry's trigger carries
 * `data-testid='annotation-assign'` on every surface.
 */

import { cleanup, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ProjectRole } from '@breatic/shared';
import { DocumentCommentCard } from '@web/spaces/document/DocumentCommentCard';
import type { CommentCardView } from '@web/spaces/document/use-comment-cards';

const CARD: CommentCardView = {
  id: 't1',
  settled: false,
  quote: 'the opening line',
  media: null,
  entries: [
    { id: 'c1', author: 'Ann', authorId: 'u1', avatarUrl: null, body: 'shorter please', createdAt: new Date(1), fromAgent: false },
  ],
};

/**
 * The card as one person sees it.
 * @param role - Their role.
 * @param settled - Whether the thread is resolved.
 * @returns The render result.
 */
function show(role: ProjectRole, settled = false): ReturnType<typeof render> {
  const noop = (): void => undefined;
  const props = { onAssign: vi.fn() } as Record<string, unknown>;
  return render(
    <DocumentCommentCard card={{ ...CARD, settled }} marked={false} reading myRole={role} viewerId='u1' draft='' onDraft={noop}
      onReply={() => true} onResolve={noop} onReopen={noop} onDelete={noop} onDeleteReply={noop} {...props} />,
  );
}

afterEach(cleanup);

describe('the Assign to Agent entry on a comment card', () => {
  for (const role of ['editor', 'owner'] as const) {
    it(`is in the footer for an ${role}, beside Resolve`, () => {
      show(role);
      const entry = screen.getByTestId('annotation-assign');
      expect(entry).toHaveTextContent('Assign to Agent');
      const resolve = screen.getByTestId('doc-comment-resolve');
      // In the row Resolve is in, after it.
      expect(resolve.parentElement!.contains(entry)).toBe(true);
      expect(resolve.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  }

  for (const role of ['commenter', 'viewer'] as const) {
    it(`is not there for a ${role}`, () => {
      show(role);
      expect(screen.queryByTestId('annotation-assign')).toBeNull();
    });
  }

  it('is not there on a resolved thread', () => {
    show('editor', true);
    expect(screen.getByTestId('doc-comment-reopen')).toBeInTheDocument();
    expect(screen.queryByTestId('annotation-assign')).toBeNull();
  });

  it('is not there on a card that takes no assignment', () => {
    const noop = (): void => undefined;
    render(
      <DocumentCommentCard card={CARD} marked={false} reading myRole='editor' viewerId='u1' draft='' onDraft={noop}
        onReply={() => true} onResolve={noop} onReopen={noop} onDelete={noop} onDeleteReply={noop} />,
    );
    expect(screen.queryByTestId('annotation-assign')).toBeNull();
  });
});
