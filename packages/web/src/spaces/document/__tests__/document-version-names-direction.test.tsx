// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The names in the document's snapshot list (inner#2466): the name the user gave a snapshot and the person who saved it.
 * The box that cuts each takes the name's own direction, so in Arabic a Latin one is cut at its end and not its beginning.
 */

import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

import { documentsApi } from '@web/data/api/documents';
import { renderWithTooltips as render } from '@web/test-utils/render-with-tooltips';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { _resetDocumentEditorCacheForTests, type DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';

vi.mock('@web/data/api/documents', () => ({
  documentsApi: { list: vi.fn(), get: vi.fn(), rename: vi.fn(), remove: vi.fn(), save: vi.fn() },
}));

describe('a snapshot’s row', () => {
  let doc: Y.Doc;
  let awareness: Awareness;
  let handle: DocumentEditorHandle;

  beforeEach(async () => {
    doc = new Y.Doc();
    awareness = new Awareness(doc);
    const { result } = renderHook(() =>
      useDocumentEditor({ doc, name: 'project-p/version-names', caretProvider: { awareness }, readWho: () => ({ role: 'editor', viewerId: 'u1' }) }),
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    handle = result.current!;
    const at = '2026-11-10T08:00:00.000Z';
    vi.mocked(documentsApi.list).mockResolvedValue({
      versions: [{ id: 'v1', projectId: 'p', spaceId: 's', name: 'Before the client call', schemaVersion: 'x', createdAt: at, updatedAt: at, createdBy: { id: 'u1', name: 'Alexandra Montgomery-Smith' } }],
      nextCursor: null,
    });
  });

  afterEach(() => {
    _resetDocumentEditorCacheForTests();
    awareness.destroy();
    doc.destroy();
  });

  it.each([
    ['the name the user gave it', 'Before the client call'],
    ['who saved it', 'Alexandra Montgomery-Smith'],
  ])('cuts %s in its own direction', async (_, name) => {
    render(<DocumentEditor handle={handle} scope={{ projectId: 'p', spaceId: 's' }} />);
    await userEvent.click(screen.getByTestId('doc-rail-snapshots'));
    const row = await screen.findByTestId('doc-version-row-v1');
    expect(within(row).getByText(name).closest('.truncate')).toHaveAttribute('dir', 'auto');
  });
});
