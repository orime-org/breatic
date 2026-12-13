// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, the document: the question a whole-document delete asks is put away when the right to edit is
 * lost, and the document keeps its words.
 */

import type * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { t } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { DocumentSpace } from '@web/spaces/document/DocumentSpace';
import { _resetDocumentEditorCacheForTests } from '@web/spaces/document/document-editor-cache';
import { blockTexts, seedParagraphs } from '@web/spaces/document/__tests__/document-body-fixtures';
import { useCurrentUserStore } from '@web/stores/current-user';

const socketAwareness = new Awareness(new Y.Doc());
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: (): {
    provider: { awareness: unknown; on: () => void; off: () => void };
    synced: boolean;
    hasEverSynced: boolean;
    status: string;
    writeAccess: string;
    authFailedReason: string | null;
  } => ({
    provider: { awareness: socketAwareness, on: () => {}, off: () => {} },
    synced: true,
    hasEverSynced: true,
    status: 'connected',
    writeAccess: 'granted',
    authFailedReason: null,
  }),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});

beforeEach(() => {
  useCurrentUserStore.setState({
    user: { id: 'user-1', name: 'Tester', email: 'tester@example.com' } as ReturnType<typeof useCurrentUserStore.getState>['user'],
  });
});
afterEach(() => {
  _resetDocumentEditorCacheForTests();
  _resetForTests();
  useCurrentUserStore.setState({ user: null });
  vi.restoreAllMocks();
});

describe('the whole-document delete when the right to edit is lost (inner#2291)', () => {
  it('puts the question away, saying why, and the document keeps its words', async () => {
    const warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
    const doc = getDoc(docName.documentSpace('p1', 'doc'));
    seedParagraphs(doc, ['alpha', 'beta']);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (mayEdit: boolean): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EditRightProvider value={mayEdit}>
            <DocumentSpace projectId='p1' spaceId='doc' readOnly={!mayEdit} myRole={mayEdit ? 'editor' : 'commenter'} />
          </EditRightProvider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(tree(true));
    await waitFor(() => expect(document.querySelector('.ProseMirror')).not.toBeNull());
    const body = document.querySelector('.ProseMirror') as HTMLElement;
    fireEvent.keyDown(body, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(body, { key: 'a', ctrlKey: true });
    fireEvent.keyDown(body, { key: 'Backspace' });
    const confirm = await screen.findByTestId('document-clear-confirm-action');
    rerender(tree(false));
    expect(screen.queryByTestId('document-clear-confirm')).toBeNull();
    fireEvent.click(confirm);
    expect(blockTexts(doc)).toEqual(['alpha', 'beta']);
    expect([...new Set(warning.mock.calls.map(([message]) => message))]).toEqual([t('project.editRightLost')]);
  });
});
