// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, "tell first, read-only after": the document's block menu hangs off a strip that is not drawn
 * once the body is read-only, so the menu goes with it. It is put away by its owner all the same, the user is told why,
 * and the strip follows the pointer again once the right to edit is back.
 *
 * The real Project page drives it, because the order the page hands out the right to edit and the read-only body is
 * what is under test; the open Space is the real document editor. The strip's pointer tracking is BlockNote's side
 * menu, which jsdom cannot drive (`document-block-controls-gate.test.tsx`): it is stood in for, pointing at the first
 * line and recording whether it is held there.
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Awareness } from 'y-protocols/awareness';
import { t, type ProjectRole } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { AnnotationPlaceProvider } from '@web/features/annotation-mentions/use-annotation-notices';
import { toast } from '@web/lib/toast';
import { DocumentEditor } from '@web/spaces/document/DocumentEditor';
import { _resetDocumentEditorCacheForTests, type DocumentEditorHandle } from '@web/spaces/document/document-editor-cache';
import { useDocumentEditor } from '@web/spaces/document/use-document-editor';
import { useCurrentUserStore, useUIStore } from '@web/stores';

const PID = '11111111-1111-4111-8111-111111111111';
const SPACE = 'd1';
const ARCHIVED = '2026-10-01T00:00:00.000Z';

/** The side menu as the strip reads it: the line it points at, and whether it is held there. */
const side = vi.hoisted(() => {
  const state = { blockId: undefined as string | undefined, frozen: false };
  const listeners = new Set<() => void>();
  return {
    state,
    listeners,
    /**
     * Points the side menu at a line, as the pointer moving onto it does.
     * @param blockId - The line's id.
     */
    point: (blockId: string): void => {
      state.blockId = blockId;
      for (const listener of listeners) listener();
    },
    menu: {
      freezeMenu: (): void => {
        state.frozen = true;
      },
      unfreezeMenu: (): void => {
        state.frozen = false;
      },
      blockDragStart: (): undefined => undefined,
      blockDragEnd: (): undefined => undefined,
    },
  };
});

vi.mock('@blocknote/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@blocknote/react')>();
  const { SideMenuExtension } = await import('@blocknote/core/extensions');
  const { useSyncExternalStore } = await import('react');
  /**
   * Hears the side menu move.
   * @param listener - Called when it does.
   * @returns Stops hearing it.
   */
  const subscribe = (listener: () => void): (() => void) => {
    side.listeners.add(listener);
    return () => side.listeners.delete(listener);
  };
  return {
    ...actual,
    SideMenuController: ({ sideMenu: Strip }: { sideMenu: React.ComponentType }): React.JSX.Element => <Strip />,
    useExtension: (extension: unknown, ...rest: unknown[]): unknown =>
      extension === SideMenuExtension ? side.menu : (actual.useExtension as (...args: unknown[]) => unknown)(extension, ...rest),
    useExtensionState: (extension: unknown, options?: { selector?: (state: unknown) => unknown }): unknown => {
      if (extension !== SideMenuExtension) return (actual.useExtensionState as (...args: unknown[]) => unknown)(extension, options);
      // eslint-disable-next-line react-hooks/rules-of-hooks -- the extension a caller passes never changes
      const state = { blockId: useSyncExternalStore(subscribe, () => side.state.blockId) };
      return options?.selector === undefined ? state : options.selector(state);
    },
  };
});

vi.mock('@web/data/yjs/project-meta', async () => {
  const actual = await vi.importActual<typeof import('@web/data/yjs/project-meta')>('@web/data/yjs/project-meta');
  const meta = {
    spaces: [{ id: 'd1', name: 'Notes', type: 'document' as const, createdAt: 1 }],
    users: new Map(),
    following: new Map(),
    synced: true,
    provider: null,
    status: 'connected' as const,
    authFailedReason: null,
  };
  return { ...actual, useProjectMeta: () => meta };
});

/** The document editor the open Space shows. */
const body = vi.hoisted(() => ({ handle: null as unknown }));

// The open Space is the document editor, given what the page gives a Space body.
vi.mock('@web/pages/project/OpenSpace', () => ({
  OpenSpace: ({ projectId, spaceId, type, readOnly, myRole }: {
    projectId: string;
    spaceId: string;
    type: 'document';
    readOnly?: boolean;
    myRole?: ProjectRole;
  }): React.JSX.Element => (
    <AnnotationPlaceProvider place={{ projectId, spaceId, spaceType: type }}>
      <div data-testid='space-read-only' data-read-only={String(readOnly === true)} />
      <DocumentEditor handle={body.handle as DocumentEditorHandle} myRole={myRole ?? 'editor'} readOnly={readOnly === true} />
    </AnnotationPlaceProvider>
  ),
}));
vi.mock('@web/pages/project/use-record-project-open', () => ({ useRecordProjectOpen: () => undefined }));
vi.mock('@web/pages/project/LeaveProjectGuard', () => ({ LeaveProjectGuard: () => null }));

const getMock = vi.hoisted(() => vi.fn());
vi.mock('@web/data/api', async () => {
  const actual = await vi.importActual<typeof import('@web/data/api')>('@web/data/api');
  return {
    ...actual,
    projectsApi: { ...actual.projectsApi, get: getMock },
    membersApi: { ...actual.membersApi, list: () => Promise.resolve({ members: [] }) },
  };
});

import ProjectPage from '@web/pages/project/ProjectPage';

/**
 * Make the server answer with the Project as it now stands.
 * @param myRole - The user's role.
 * @param archivedAt - When it was archived, or null for a live one.
 */
function serve(myRole: ProjectRole, archivedAt: string | null = null): void {
  getMock.mockResolvedValue({
    id: PID,
    name: 'Demo project',
    description: null,
    thumbnailUrl: null,
    createdAt: '',
    updatedAt: '',
    studioId: 's1',
    createdByUserId: 'u-owner',
    myRole,
    deletedAt: null,
    archivedAt,
    canRestore: false,
  });
}

let awareness: Awareness;
let warning: MockInstance<typeof toast.warning>;

beforeEach(async () => {
  vi.restoreAllMocks();
  warning = vi.spyOn(toast, 'warning').mockReturnValue('t');
  useUIStore.setState({ chatPanelCollapsed: true, activeOverlayId: null });
  useCurrentUserStore.setState({
    user: { id: 'u-me', name: 'Me', email: 'me@e.com', personalStudio: { name: 'Me', slug: 'me', avatarUrl: null }, membershipTier: 'base' },
    role: null,
    loading: false,
    bootstrapped: true,
  });
  const name = docName.documentSpace(PID, SPACE);
  const doc = getDoc(name);
  awareness = new Awareness(doc);
  const { result } = renderHook(() =>
    useDocumentEditor({ doc, name, caretProvider: { awareness }, readWho: () => ({ role: 'editor', viewerId: 'u-me' }) }),
  );
  await waitFor(() => expect(result.current).not.toBeNull());
  body.handle = result.current;
  side.state.frozen = false;
  side.state.blockId = undefined;
});

afterEach(() => {
  _resetDocumentEditorCacheForTests();
  awareness.destroy();
  _resetForTests();
});

const notices = (): unknown[] => [...new Set(warning.mock.calls.map(([message]) => message))];

/**
 * Open the page as an editor, the strip pointing at the first line.
 * @returns Reads the Project again, as the page does once told it changed: as it now stands, or with the right back.
 */
async function openAsEditor(): Promise<{ readAgain: (readOnly: boolean) => Promise<void> }> {
  serve('editor');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/project/demo-${PID}`]}>
          <Routes><Route path='/project/:projectId' element={<ProjectPage />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const editor = (body.handle as DocumentEditorHandle).editor;
  // The body is in the page once the editor is mounted into it.
  await waitFor(() => expect(screen.getByTestId('project-page').querySelector('.ProseMirror')).not.toBeNull(), { timeout: 5000 });
  act(() => {
    editor.replaceBlocks(editor.document, [{ id: 'line', type: 'paragraph', content: 'alpha bravo' }] as never);
  });
  act(() => side.point('line'));
  await screen.findByTestId('doc-block-handle', {}, { timeout: 5000 });
  return {
    readAgain: async (readOnly) => {
      await act(async () => { await client.invalidateQueries({ queryKey: ['project', PID] }); });
      await waitFor(() => expect(screen.getByTestId('space-read-only')).toHaveAttribute('data-read-only', String(readOnly)));
    },
  };
}

describe.each([
  ['the role goes down to Commenter', 'commenter', null],
  ['the role goes down to Viewer', 'viewer', null],
  ['the Project is archived', 'editor', ARCHIVED],
] as const)('the document block menu when %s (inner#2291)', (_, role, archivedAt) => {
  it('control: holds the strip on its line while the menu is open', async () => {
    const user = userEvent.setup();
    await openAsEditor();
    await user.click(screen.getByTestId('doc-block-handle'));
    await screen.findByTestId('doc-block-row-blockType');
    expect(side.state.frozen).toBe(true);
  });

  it('puts the menu away, saying why, and lets the strip follow the pointer again once the right is back', async () => {
    const user = userEvent.setup();
    const { readAgain } = await openAsEditor();
    await user.click(screen.getByTestId('doc-block-handle'));
    await screen.findByTestId('doc-block-row-blockType');
    serve(role, archivedAt);
    await readAgain(true);
    expect(screen.queryByTestId('doc-block-row-blockType')).toBeNull();
    expect(notices()).toEqual([t('project.editRightLost')]);
    serve('editor');
    await readAgain(false);
    await screen.findByTestId('doc-block-handle');
    expect(screen.queryByTestId('doc-block-row-blockType')).toBeNull();
    expect(side.state.frozen).toBe(false);
  });
});
