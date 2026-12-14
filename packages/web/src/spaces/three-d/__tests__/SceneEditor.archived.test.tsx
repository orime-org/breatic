// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The 3D Space body hands the project's archive to its left rail, so a press on
 * Add, Import model or AI generation in an archived project names the archive,
 * not the member's role (inner#2291), and to its import dialog, which says why
 * nothing can be imported. Their own wording is pinned in
 * `SceneCreationMenu.controls.test.tsx` and `SceneModelImportDialog.test.tsx`;
 * this file pins only that the real editor passes `archived` on.
 */

import * as React from 'react';
import { Unlock } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { t, SCENE_FORMAT_VERSION, type SceneObject } from '@breatic/shared';
import type * as SceneApiModule from '@web/data/api/scene';

const h = vi.hoisted(() => ({ importHost: null as { archived?: boolean } | null }));

vi.mock('@web/lib/toast', () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  muteToasts: vi.fn(),
  _unmuteToastsForTests: vi.fn(),
}));
vi.mock('@web/data/api/scene', async (importOriginal) => ({
  ...(await importOriginal<typeof SceneApiModule>()),
  listSpaceTasks: vi.fn(async () => ({ serverNow: new Date().toISOString(), tasks: [] })),
  getSceneControls: vi.fn(async () => ({ scaleSensitivity: 1, import: IMPORT_LIMITS, progressPublishMs: 1000 })),
}));
vi.mock('@web/spaces/three-d/viewport/SceneViewport', () => ({
  default: (): React.JSX.Element => <div data-testid='scene-viewport-boundary' />,
}));
vi.mock('@web/spaces/three-d/SceneModelImportHost', () => ({
  default: function ImportHostStandIn(props: { archived?: boolean }): null {
    h.importHost = props;
    return null;
  },
}));
vi.mock('@web/lib/scene-view-storage', () => ({
  readSceneView: vi.fn(() => null),
  writeSceneView: vi.fn(() => true),
}));

import { toast } from '@web/lib/toast';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { readSceneDocument } from '@web/data/yjs/scene-document';
import { evictSceneSession, getSceneSession, type SceneSession } from '@web/data/yjs/scene-session';
import SceneEditor from '@web/spaces/three-d/SceneEditor';
import { IMPORT_LIMITS } from '@web/spaces/three-d/__tests__/scene-import-fixtures';

const NAME = docName.threeDSpace('project', 'scene');
const CONNECTION = { status: 'connected', synced: true } as const;
const PEERS = [] as const;
const clients: QueryClient[] = [];

/**
 * Subscribe the real editor to its real session as a viewer, the role an archived project reads as.
 * @param props - The session and the archive.
 * @param props.session - Scene session bound to the registered document.
 * @param props.archived - Whether the project is archived.
 * @returns The editor.
 */
function BoundEditor({ session, archived }: { session: SceneSession; archived: boolean }): React.JSX.Element {
  const snapshot = React.useSyncExternalStore(session.subscribe, session.getSnapshot);
  const readObjects = React.useCallback((): readonly SceneObject[] => readSceneDocument(session.doc).objects, [session]);
  return <SceneEditor projectId='project' spaceId='scene' userId='alice' myRole='viewer' readOnly archived={archived}
    session={session} snapshot={snapshot} connection={CONNECTION} namedPeers={PEERS}
    readObjects={readObjects} ownsKeyboard={() => true} UnlockIcon={Unlock} />;
}

/**
 * Mount the editor on an empty, read-only 3D Space.
 * @param archived - Whether the project is archived.
 */
async function mounted(archived: boolean): Promise<void> {
  const doc = getDoc(NAME);
  doc.transact(() => { doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION); }, 'remote-peer');
  const session = getSceneSession(doc, NAME);
  session.setEnvironment({ readOnly: true, connected: true, hasEverSynced: true, writeAccess: 'denied', refused: false, awareness: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(<QueryClientProvider client={client}><TooltipProvider><BoundEditor session={session} archived={archived} /></TooltipProvider></QueryClientProvider>);
  await screen.findByTestId('scene-left-menu');
}

beforeEach(() => {
  h.importHost = null;
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  evictSceneSession(NAME);
  for (const client of clients.splice(0)) client.clear();
  _resetForTests();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('SceneEditor hands the archive to its import dialog (inner#2291)', () => {
  it.each([true, false])('archived=%s', async (archived) => {
    await mounted(archived);
    await waitFor(() => expect(h.importHost).not.toBeNull());
    expect(h.importHost?.archived).toBe(archived);
  });
});

describe('SceneEditor hands the archive to its left rail (inner#2291)', () => {
  it.each<[boolean, string]>([[true, 'project.archived.banner'], [false, 'spaces.threeD.readOnlyCreate']])(
    'archived=%s: AI generation warns with %s',
    async (archived, key) => {
      await mounted(archived);
      const user = userEvent.setup();
      await user.click(within(screen.getByTestId('scene-left-menu')).getByRole('button', { name: t('spaces.threeD.generate') }));
      expect(vi.mocked(toast.warning).mock.calls.map((call) => call[0])).toEqual([t(key)]);
    },
  );
});
