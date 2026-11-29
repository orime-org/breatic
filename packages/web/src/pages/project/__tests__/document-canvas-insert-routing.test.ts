// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2226 — the project page sending a canvas Insert into Document to its
 * document, through the same routing as a pressed document card: the tab
 * opened or switched to, a Space that is gone reported at once, and a tab
 * closed before the document took the insert up reported as failed.
 */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { useDocumentProposalRouting } from '@web/pages/project/use-document-proposal-routing';
import { serializeClipboard, type ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import { useDocumentCanvasInserts } from '@web/stores/document-canvas-inserts';

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const DOC: ProjectSpace = { id: 'd1', name: 'Storyboard', type: 'document', createdAt: 1 };
const CANVAS: ProjectSpace = { id: 'c1', name: 'Cast', type: 'canvas', createdAt: 2 };
const CLIPBOARD = serializeClipboard({ version: 2, picked: [], nodes: [], edges: [] } as unknown as ClipboardPayload);

interface Props {
  spaces: readonly ProjectSpace[];
  openIds: readonly string[];
  activeId: string | null;
}

/**
 * Runs the routing with props that can change.
 * @param initial - The first props.
 * @returns The open callback and a way to rerender.
 */
function run(initial: Props): { open: ReturnType<typeof vi.fn>; rerender: (next: Props) => void } {
  const open = vi.fn();
  const { rerender } = renderHook((p: Props) => useDocumentProposalRouting(p.spaces, p.openIds, p.activeId, open, true), {
    initialProps: initial,
  });
  return { open, rerender };
}

const pending = (): ReturnType<typeof useDocumentCanvasInserts.getState>['pending'] => useDocumentCanvasInserts.getState().pending;

beforeEach(() => {
  useDocumentCanvasInserts.getState().reset();
  toast.warning.mockReset();
  toast.error.mockReset();
});

describe('a canvas insert into a document', () => {
  it('opens its document once and waits there', () => {
    const { open, rerender } = run({ spaces: [DOC, CANVAS], openIds: ['c1'], activeId: 'c1' });

    let id = '';
    act(() => {
      id = useDocumentCanvasInserts.getState().queue('d1', CLIPBOARD);
    });
    rerender({ spaces: [DOC, CANVAS], openIds: ['c1', 'd1'], activeId: 'd1' });

    expect(open.mock.calls).toEqual([['d1']]);
    expect(pending()[id]).toEqual({ insertId: id, spaceId: 'd1', clipboard: CLIPBOARD });
  });

  it('says the document is gone when the Space is not in the project', () => {
    run({ spaces: [CANVAS], openIds: ['c1'], activeId: 'c1' });

    act(() => {
      useDocumentCanvasInserts.getState().queue('d1', CLIPBOARD);
    });

    expect(pending()).toEqual({});
    expect(toast.warning).toHaveBeenCalledWith('This Document has been deleted.');
  });

  it('fails when its tab is closed before the document took it up', () => {
    const { rerender } = run({ spaces: [DOC], openIds: ['d1'], activeId: 'd1' });
    act(() => {
      useDocumentCanvasInserts.getState().queue('d1', CLIPBOARD);
    });

    rerender({ spaces: [DOC], openIds: [], activeId: null });

    expect(pending()).toEqual({});
    expect(toast.error).toHaveBeenCalledWith('Could not insert. Try again.');
  });
});
