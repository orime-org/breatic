// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Assigning a comment from the Document's comment rail (inner#2413 design 3.1): the picked Agent is handed the thread
 * as it reads now, with the words it is on and who wrote each comment.
 */
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Awareness } from 'y-protocols/awareness';
import { CommentsExtension } from '@blocknote/core/comments';

const { assign } = vi.hoisted(() => ({ assign: vi.fn() }));
vi.mock('@web/features/annotation-assign/assign-to-agent', () => ({ assignToAgent: assign }));
vi.mock('@web/data/api/users', () => ({ usersApi: { getByIds: async (ids: string[]) => ids.map((id) => ({ id, name: 'Ann', avatarUrl: null })) } }));
// Collab writes every comment (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { _resetForTests, getDoc } from '@web/data/yjs/manager';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { _resetDocumentEditorCacheForTests } from '@web/spaces/document/document-editor-cache';
import { COMMENT_MARK, asCommentBody } from '@web/spaces/document/document-comment-extension';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { AssignPage, assignToScout, seedAgents } from '@web/test-utils/assign-page';
import { renderWithTooltips } from '@web/test-utils/render-with-tooltips';

const NAME = 'project-p/document-comment-rail-assign';

afterEach(() => {
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  fakeCollab.reset();
});

describe('the comment rail — Assign to Agent', () => {
  it('hands the picked Agent the thread, the words it is on and who wrote it', async () => {
    seedAgents();
    const doc = getDoc(NAME);
    const awareness = new Awareness(doc);
    const { result } = renderHook(() => useDocumentEditor({ doc, name: NAME, caretProvider: { awareness }, readWho: () => ({ role: 'editor', viewerId: 'u1' }) }));
    await waitFor(() => expect(result.current).not.toBeNull());
    const handle = result.current!;
    renderWithTooltips(<AssignPage><DocumentEditor handle={handle} myRole='editor' readOnly={false} /></AssignPage>);
    act(() => void handle.editor.replaceBlocks(handle.editor.document, [{ type: 'paragraph', content: 'alpha bravo charlie' }] as never));
    const { threadStore } = handle.editor.getExtension(CommentsExtension)!;
    await act(async () => {
      const thread = await threadStore.createThread({ initialComment: { body: asCommentBody('shorter please') } });
      const view = handle.editor.prosemirrorView!;
      let from = 0;
      view.state.doc.descendants((node, pos) => { if (node.isText) from = pos; });
      view.dispatch(view.state.tr.addMark(from, from + 5, view.state.schema.marks[COMMENT_MARK]!.create({ threadId: thread.id, orphan: false })));
    });
    await act(async () => screen.getByTestId('doc-rail-comments').click());
    await userEvent.click(await screen.findByTestId('doc-comment-card'));
    await screen.findByTestId('annotation-assign');
    await assignToScout();
    const threadId = [...threadStore.getThreads().keys()][0]!;
    expect(assign).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ projectId: 'p1', conversationId: 'c1' }));
    expect(assign.mock.calls[0][0].chip.data_snapshot).toMatchObject({
      target: { surface: 'document', threadId },
      quote: 'alpha',
      comments: [{ author: 'Ann', text: 'shorter please' }],
      resolved: false,
    });
    awareness.destroy();
  });
});
