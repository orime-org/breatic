// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { IMPORT_LIMITS } from '@web/spaces/three-d/__tests__/scene-import-fixtures';

import * as React from 'react';
import * as Y from 'yjs';
import { Unlock } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SCENE_FORMAT_VERSION, type SceneObject } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { readSceneDocument } from '@web/data/yjs/scene-document';
import { SceneSession } from '@web/data/yjs/scene-session';
import SceneEditor from '@web/spaces/three-d/SceneEditor';
import { toast } from '@web/lib/toast';
import { useUIStore } from '@web/stores/ui';

vi.mock('@web/data/api/scene', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/scene')>()),
  listSpaceTasks: vi.fn(async () => ({ serverNow: new Date().toISOString(), tasks: [{ id: 'task-1', label: 'Lamp', status: 'running',
    startedByUserId: 'alice', startedAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 7_200_000).toISOString(), errorMessage: null, assetId: null }] })),
  getSceneControls: vi.fn(async () => ({ scaleSensitivity: 1, import: IMPORT_LIMITS, progressPublishMs: 1000 })),
}));
vi.mock('@web/spaces/three-d/viewport/SceneViewport', () => ({
  default: (): React.JSX.Element => <canvas tabIndex={0} data-testid='scene-native-boundary' />,
}));
vi.mock('@web/lib/scene-view-storage', () => ({ readSceneView: () => null, writeSceneView: () => true }));
vi.mock('@web/spaces/three-d/SceneModelImportHost', () => { throw new Error('Failed to fetch dynamically imported module'); });
vi.mock('@web/spaces/three-d/SceneInspector', () => { throw new Error('Failed to fetch dynamically imported module'); });
vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const OBJECT: SceneObject = {
  id: '11111111-1111-4111-8111-111111111111', name: 'Figure', model: { kind: 'builtin', id: 'figure' },
  position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false,
};
const owners: Array<{ doc: Y.Doc; session: SceneSession; client: QueryClient }> = [];

/**
 * The editor bound to its session as the production host binds it.
 * @param root0 - The session.
 * @param root0.session - The live scene session.
 * @returns The editor.
 */
function Bound({ session }: { session: SceneSession }): React.JSX.Element {
  const snapshot = React.useSyncExternalStore(session.subscribe, session.getSnapshot);
  return <SceneEditor projectId='project' spaceId='scene' userId='alice' session={session} snapshot={snapshot}
    connection={{ status: 'connected', synced: true }} namedPeers={[]}
    readObjects={() => readSceneDocument(session.doc).objects} ownsKeyboard={() => true} UnlockIcon={Unlock} />;
}

/**
 * The editor in its Space.
 * @param session - The session.
 * @param client - The query client.
 * @returns The tree.
 */
function tree(session: SceneSession, client: QueryClient): React.JSX.Element {
  return <QueryClientProvider client={client}><TooltipProvider><div data-space-outlet='scene'><Bound session={session} /></div></TooltipProvider></QueryClientProvider>;
}

/**
 * Render an editable empty scene.
 * @returns Its session.
 */
async function setup(): Promise<SceneSession> {
  const doc = new Y.Doc();
  doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  const session = new SceneSession(doc, 'project-p1/3d-s1');
  session.setEnvironment({ readOnly: false, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  owners.push({ doc, session, client });
  render(tree(session, client));
  await screen.findByTestId('scene-native-boundary');
  return session;
}

beforeEach(() => { vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
afterEach(() => {
  cleanup();
  for (const owner of owners.splice(0)) { owner.session.destroy(); owner.doc.destroy(); owner.client.clear(); }
  useUIStore.getState().setActiveOverlayId(null);
  vi.restoreAllMocks();
});

describe('the scene without the code of one of its parts (inner#2214)', () => {
  it('stays open, and says so when Import is pressed', async () => {
    await setup();
    const importButton = await screen.findByTestId('scene-import-button');
    await waitFor(() => expect(importButton).toBeEnabled());
    expect(toast.error).not.toHaveBeenCalled();
    fireEvent.click(importButton);
    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith('Import didn\'t load. Refresh the page and try again.'));
    expect(useUIStore.getState().activeOverlayId).toBeNull();
    fireEvent.click(importButton);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('scene-native-boundary')).toBeInTheDocument();
  });

  it('says so in the properties panel', async () => {
    const session = await setup();
    act(() => { session.execute({ type: 'create', objects: [OBJECT] }); });
    act(() => session.select(OBJECT.id, false));
    expect(await screen.findByText('This part didn\'t load. Refresh the page and try again.')).toBeInTheDocument();
    expect(screen.getByTestId('scene-native-boundary')).toBeInTheDocument();
  });
});

it('takes a keydown that names no key, as the browser sends when it fills a field, without failing (inner#2213)', async () => {
  await setup();
  const failed = vi.fn((event: ErrorEvent) => event.preventDefault());
  window.addEventListener('error', failed);
  document.body.dispatchEvent(new Event('keydown', { bubbles: true }));
  window.removeEventListener('error', failed);
  expect(failed).not.toHaveBeenCalled();
});
