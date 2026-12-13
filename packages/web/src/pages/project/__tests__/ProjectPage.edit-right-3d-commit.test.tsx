// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2291 design 7.2, "tell first, read-only after": once the right to edit is lost, the 3D session refuses writes
 * before any overlay's owner is told it closed, so a field that commits on close (the light colour box) cannot write
 * a value the user never confirmed. The unconfirmed colour is dropped without being submitted (no refused write, so no
 * second toast), and the light keeps the one it had.
 *
 * The real Project page drives it, because the order in which the page hands out the right to edit (at once) and the
 * Space's read-only flag (one render later) is what is under test. The open Space is the real inspector, with its real
 * colour field, and the real `SceneConnectionLifetime` that hands the read-only flag to the session; its 3D viewport is
 * left out, as nothing in it takes part.
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SCENE_FORMAT_VERSION, type ProjectRole, type SceneObject } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { applySceneCommand, readSceneDocument } from '@web/data/yjs/scene-document';
import { getSceneSession } from '@web/data/yjs/scene-session';
import { toast } from '@web/lib/toast';
import { useCurrentUserStore, useUIStore } from '@web/stores';

const PID = '11111111-1111-4111-8111-111111111111';
const SPACE = 't1';
const LIGHT = '00000000-0000-4000-8000-000000000001';
const ARCHIVED = '2026-10-01T00:00:00.000Z';

vi.mock('@web/data/yjs/project-meta', async () => {
  const actual = await vi.importActual<typeof import('@web/data/yjs/project-meta')>('@web/data/yjs/project-meta');
  const meta = {
    spaces: [{ id: 't1', name: 'Set', type: '3d' as const, createdAt: 1 }],
    users: new Map(),
    following: new Map(),
    synced: true,
    provider: null,
    status: 'connected' as const,
    authFailedReason: null,
  };
  return { ...actual, useProjectMeta: () => meta };
});

// The open Space is the 3D inspector and the session's lifetime, given what the page gives a Space body.
vi.mock('@web/pages/project/OpenSpace', async () => {
  const { getDoc: docOf, docName: names } = await import('@web/data/yjs/manager');
  const { readSceneDocument: read } = await import('@web/data/yjs/scene-document');
  const { getSceneSession: sessionOf } = await import('@web/data/yjs/scene-session');
  const { SceneConnectionLifetime } = await import('@web/data/yjs/scene-lifetime');
  const { SpaceConnectionContext } = await import('@web/data/yjs/space-connection');
  const { SceneInspector } = await import('@web/spaces/three-d/SceneInspector');
  const { SceneDirectorFields } = await import('@web/spaces/three-d/SceneDirectorFields');
  const { SceneLookPanel } = await import('@web/spaces/three-d/SceneLookPanel');
  const { SceneField } = await import('@web/spaces/three-d/SceneField');
  const { useSyncExternalStore } = await import('react');
  const connection = { provider: null, status: 'connected', synced: true, hasEverSynced: true, writeAccess: 'granted', authFailedReason: null } as const;
  /**
   * The inspector of the selected object.
   * @param props - The Space.
   * @param props.name - Its document.
   * @returns The inspector.
   */
  function Inspector({ name }: { name: string }): React.JSX.Element {
    const session = sessionOf(docOf(name), name);
    const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
    return <SceneInspector DirectorFields={SceneDirectorFields} LookPanel={SceneLookPanel} spaceId={SPACE} session={session} snapshot={snapshot}
      namedPeers={[]} Field={SceneField} fieldDrafts={new Map()} onFieldDraftChange={() => undefined}
      readObjects={() => read(docOf(name)).objects} skeletonStates={new Map()} jointMode={false} onJointModeChange={() => undefined} />;
  }
  return {
    OpenSpace: ({ projectId, spaceId, readOnly }: { projectId: string; spaceId: string; readOnly?: boolean }): React.JSX.Element => {
      const name = names.threeDSpace(projectId, spaceId);
      return (
        <SpaceConnectionContext.Provider value={connection as never}>
          <div data-testid='space-read-only' data-read-only={String(readOnly === true)} />
          <Inspector name={name} />
          <SceneConnectionLifetime name={name} readOnly={readOnly === true} />
        </SpaceConnectionContext.Provider>
      );
    },
  };
});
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

const NAME = docName.threeDSpace(PID, SPACE);

/**
 * The light's colour in the document.
 * @returns It.
 */
const lightColour = (): string | undefined =>
  (readSceneDocument(getDoc(NAME)).objects.find((object) => object.id === LIGHT) as { color?: string } | undefined)?.color;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(toast, 'warning').mockReturnValue('t');
  useUIStore.setState({ chatPanelCollapsed: true, activeOverlayId: null });
  useCurrentUserStore.setState({
    user: { id: 'u-me', name: 'Me', email: 'me@e.com', personalStudio: { name: 'Me', slug: 'me', avatarUrl: null }, membershipTier: 'base' },
    role: null,
    loading: false,
    bootstrapped: true,
  });
  // A scene with one white light, selected so its fields are in the inspector.
  const doc = getDoc(NAME);
  doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  const light = { id: LIGHT, position: [0, 1, 4], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false, name: 'Light 1',
    model: { kind: 'light', type: 'point' }, number: 1, color: '#ffffff', intensity: 40, castShadow: true } as unknown as SceneObject;
  applySceneCommand(doc, { type: 'create', objects: [light] }, Symbol('seed'), true, NAME, { maxLights: 16 });
  getSceneSession(doc, NAME).select(LIGHT, false);
});

afterEach(() => {
  _resetForTests();
});

/**
 * Open the page as an editor.
 * @returns Reads the Project again, as the page does once told it changed, and waits for the Space to be read-only.
 */
async function openAsEditor(): Promise<{ readAgain: () => Promise<void> }> {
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
  await waitFor(() => expect(screen.getByTestId('space-read-only')).toHaveAttribute('data-read-only', 'false'));
  return {
    readAgain: async () => {
      await act(async () => { await client.invalidateQueries({ queryKey: ['project', PID] }); });
      await waitFor(() => expect(screen.getByTestId('space-read-only')).toHaveAttribute('data-read-only', 'true'));
    },
  };
}

/**
 * The light's colour swatch, which opens the picker.
 * @returns It.
 */
const swatch = (): HTMLButtonElement => {
  const found = document.querySelector<HTMLButtonElement>('button[aria-labelledby$="-color"]');
  if (found === null) throw new Error('no colour swatch');
  return found;
};

describe.each([
  ['the role goes down to Commenter', 'commenter', null],
  ['the role goes down to Viewer', 'viewer', null],
  ['the Project is archived', 'editor', ARCHIVED],
] as const)('a light colour typed but not confirmed when %s (inner#2291)', (_, role, archivedAt) => {
  it('control: is written when the user closes the picker while they may edit', async () => {
    const user = userEvent.setup();
    await openAsEditor();
    await user.click(swatch());
    fireEvent.change(await screen.findByDisplayValue('#ffffff'), { target: { value: 'ff0000' } });
    // Pressing the swatch again closes the picker, which writes what the box shows (Escape would drop it).
    await user.click(swatch());
    await waitFor(() => expect(lightColour()).toBe('#ff0000'));
  });

  it('is dropped, the light keeping the colour it had', async () => {
    const user = userEvent.setup();
    const { readAgain } = await openAsEditor();
    expect(swatch()).toBeEnabled();
    await user.click(swatch());
    fireEvent.change(await screen.findByDisplayValue('#ffffff'), { target: { value: 'ff0000' } });
    serve(role, archivedAt);
    await readAgain();
    // Whatever the closing picker does, it does within the renders and effects the loss brings.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.queryByDisplayValue('ff0000')).toBeNull();
    expect(lightColour()).toBe('#ffffff');
    // Nothing was submitted: a refused write would set the session's error, which the 3D editor shows as a second
    // toast beside the edit-right warning (design 7.2: one toast).
    expect(getSceneSession(getDoc(NAME), NAME).getSnapshot().commandError).toBeNull();
  });
});
