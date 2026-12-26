// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { IMPORT_LIMITS } from '@web/spaces/three-d/__tests__/scene-import-fixtures';

import * as React from 'react';
import * as Y from 'yjs';
import { Unlock } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { t, SCENE_FORMAT_VERSION, type SceneObject } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { applySceneCommand, readSceneDocument } from '@web/data/yjs/scene-document';
import { SceneSession } from '@web/data/yjs/scene-session';
import SceneEditor from '@web/spaces/three-d/SceneEditor';
import type * as ToastModule from '@web/lib/toast';
import type { SceneViewportProps } from '@web/spaces/three-d/viewport/scene-viewport-props';
import { ModelImportError } from '@web/spaces/three-d/model-import-errors';
import { expectOnNeighboursSide } from '@web/test-utils/__tests__/one-piece';

const NAME = 'project-p1/3d-s1';

const { reportError, reportWarning, viewportInputs, lookPanelInputs } = vi.hoisted(() => ({ reportError: vi.fn(), reportWarning: vi.fn(), viewportInputs: vi.fn(), lookPanelInputs: vi.fn() }));

vi.mock('@web/data/api/scene', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/scene')>()),
  listSpaceTasks: vi.fn(async () => ({ serverNow: new Date().toISOString(), tasks: [] })),
  getSceneControls: vi.fn(async () => ({ scaleSensitivity: 1, import: IMPORT_LIMITS })),
}));
vi.mock('@web/spaces/three-d/viewport/SceneViewport', () => ({
  default: (props: SceneViewportProps): React.JSX.Element => { viewportInputs(props); return <div data-testid='scene-viewport-boundary' />; },
}));
vi.mock('@web/spaces/three-d/SceneLookPanel', () => ({
  SceneLookPanel: (props: { showing: readonly string[] }): null => { lookPanelInputs(props); return null; },
}));
vi.mock('@web/lib/scene-view-storage', () => ({
  readSceneView: vi.fn(() => null),
  writeSceneView: vi.fn(() => true),
}));
vi.mock('@web/lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof ToastModule>();
  return { ...actual, toast: { ...actual.toast, error: reportError, warning: reportWarning } };
});

const ID = '11111111-1111-4111-8111-111111111111';
const OBJECT: SceneObject = {
  id: ID, name: 'Figure', model: { kind: 'builtin', id: 'figure' },
  position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false,
};
const CONNECTION = { status: 'connected', synced: true } as const;
const PEERS = [] as const;
const owners: Array<{ doc: Y.Doc; session: SceneSession; client: QueryClient }> = [];

/** Treat the test's explicit Delete key as owned by this active Space. */
function ownsKeyboard(): boolean { return true; }

/** Subscribe the real editor to its real session as the production host does. */
function BoundEditor({ session }: { session: SceneSession }): React.JSX.Element {
  const snapshot = React.useSyncExternalStore(session.subscribe, session.getSnapshot);
  const readObjects = React.useCallback((): readonly SceneObject[] => readSceneDocument(session.doc).objects, [session]);
  return <SceneEditor projectId='project' spaceId='scene' userId='alice'
    session={session} snapshot={snapshot} connection={CONNECTION} namedPeers={PEERS}
    readObjects={readObjects} ownsKeyboard={ownsKeyboard} UnlockIcon={Unlock} />;
}

/**
 * Seed shared locked content before constructing this user's personal history.
 * @throws {Error} When the real command layer cannot create the locked fixture.
 */
function fixture(): { doc: Y.Doc; session: SceneSession; client: QueryClient } {
  const doc = new Y.Doc();
  doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  const created = applySceneCommand(doc, { type: 'create', objects: [OBJECT] }, Symbol('shared-create'), true, NAME);
  const locked = applySceneCommand(doc, { type: 'lock', ids: [ID], locked: true }, Symbol('shared-lock'), true, NAME);
  if (!created.ok || !locked.ok) throw new Error('The scene feedback fixture must contain one locked object');
  const session = new SceneSession(doc, NAME);
  session.setEnvironment({ readOnly: false, connected: true, hasEverSynced: true,
    writeAccess: 'granted', refused: false, awareness: null });
  session.select(ID, false);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const owner = { doc, session, client };
  owners.push(owner);
  return owner;
}

/** Keep the same editor instance while Activity suspends and resumes its effects. */
function editorTree(session: SceneSession, client: QueryClient, mode: 'visible' | 'hidden'): React.JSX.Element {
  return <QueryClientProvider client={client}>
    <TooltipProvider><React.Activity mode={mode}><BoundEditor session={session} /></React.Activity></TooltipProvider>
  </QueryClientProvider>;
}

/** Send a complete independent keyboard press through the editor's real window handler. */
async function pressDelete(): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(window, { key: 'Delete', code: 'Delete', repeat: false });
    fireEvent.keyUp(window, { key: 'Delete', code: 'Delete' });
  });
}

beforeEach(() => { reportError.mockClear(); reportWarning.mockClear(); viewportInputs.mockClear(); });
afterEach(() => {
  cleanup();
  for (const { session, doc, client } of owners.splice(0)) {
    session.destroy();
    doc.destroy();
    client.clear();
  }
});

describe('scene command failure feedback (inner#1724)', () => {
  it('keeps viewport callbacks stable through peer content and local panel changes', async () => {
    const { doc, session, client } = fixture();
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    const initial = viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps;
    act(() => {
      expect(applySceneCommand(doc, { type: 'lock', ids: [ID], locked: false }, Symbol('peer-unlock'), true, NAME)).toEqual({ ok: true, ids: [ID] });
      expect(applySceneCommand(doc, { type: 'patch', patches: [{ id: ID, name: 'Peer name' }] }, Symbol('peer'), true, NAME)).toEqual({ ok: true, ids: [ID] });
    });
    fireEvent.click(screen.getByTestId('scene-tasks-trigger'));
    await screen.findByTestId('scene-tasks-panel');
    const next = viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps;
    expect(next.objects[0].name).toBe('Peer name');
    for (const key of ['onSelect', 'onGestureStart', 'onGestureChange', 'onGestureEnd', 'onViewChange', 'onError', 'onModelStateChange'] as const) {
      expect(next[key]).toBe(initial[key]);
    }
    act(() => { initial.onSelect(null, false); });
    expect(session.getSnapshot().selectedIds).toEqual([]);
  });

  it('reports each independent failed Delete even when both refusals have the same cause', async () => {
    const { doc, session, client } = fixture();
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    await pressDelete();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenNthCalledWith(1, t('spaces.threeD.commandFailed'));
    await pressDelete();
    expect(reportError).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenNthCalledWith(2, t('spaces.threeD.commandFailed'));
    expect(readSceneDocument(doc).objects).toEqual([{ ...OBJECT, locked: true }]);
  });

  it.each([
    ['a look on more parts than an object holds', 'look', 'spaces.threeD.look.partLimit'],
    ['a pose on more bones than an object holds', 'pose', 'spaces.threeD.pose.boneLimit'],
  ] as const)('names the limit when %s is refused', async (_name, kind, key) => {
    const { doc, session, client } = fixture();
    applySceneCommand(doc, { type: 'lock', ids: [ID], locked: false }, Symbol('shared-unlock'), true, NAME);
    if (kind === 'look') {
      const look = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [String(index), { opacity: 0.5 }]));
      for (const [part, set] of Object.entries(look)) applySceneCommand(doc, { type: 'look', id: ID, part, set } as never, Symbol('shared-look'), true, NAME);
    } else {
      const pose = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [`n:Bone_${index}`, [0, 0, 0, 1]]));
      applySceneCommand(doc, { type: 'pose', id: ID, set: pose, replace: true } as never, Symbol('shared-pose'), true, NAME);
    }
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    act(() => {
      if (kind === 'look') session.execute({ type: 'look', id: ID, part: '300', set: { opacity: 0.2 } });
      else session.execute({ type: 'pose', id: ID, set: { 'n:Extra': [0, 0, 0, 1] }, replace: false });
    });
    await waitFor(() => expect(reportWarning).toHaveBeenCalledWith(t(key, { max: 256 })));
    expect(reportError).not.toHaveBeenCalled();
  });

  it('does not report an old command failure again when Activity shows the Space', async () => {
    const { doc, session, client } = fixture();
    const page = render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    await pressDelete();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(t('spaces.threeD.commandFailed'));
    await act(async () => { page.rerender(editorTree(session, client, 'hidden')); });
    expect(reportError).toHaveBeenCalledTimes(1);
    await act(async () => { page.rerender(editorTree(session, client, 'visible')); });
    await screen.findByTestId('scene-viewport-boundary');
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(readSceneDocument(doc).objects).toEqual([{ ...OBJECT, locked: true }]);
  });
});

describe('registered model load failures (inner#1690)', () => {
  it('states why a model could not load and offers Retry only when retrying can help', async () => {
    const { session, client } = fixture();
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    const props = viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps;
    act(() => { props.onModelStateChange?.(ID, 'failed', new ModelImportError('invalid', 'Model texture could not be decoded', { detail: 'textures/wood.png' })); });
    expect(await screen.findByText('textures/wood.png')).toBeInTheDocument();
    expectOnNeighboursSide(screen.getByTestId('scene-model-notice'), 'textures/wood.png', 'ltr');
    expect(screen.queryByRole('button', { name: t('spaces.threeD.retry') })).toBeNull();
    act(() => { props.onModelStateChange?.(ID, 'failed', new Error('Scene model request failed (503)')); });
    expect(await screen.findByRole('button', { name: t('spaces.threeD.retry') })).toBeInTheDocument();
  });

  it('says when a part picture failed or went over the limit, and offers Retry only for a failure (inner#1693 design 5.4)', async () => {
    const { session, client } = fixture();
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    const props = viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps;
    act(() => { props.onLookPictures?.(ID, { retry: true, over: false, shown: [] }); });
    expect(await screen.findByTestId('scene-look-image-failed')).toHaveTextContent(t('spaces.threeD.look.imageFailed'));
    const retry = screen.getByRole('button', { name: t('spaces.threeD.retry') });
    const revision = (viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps).modelRetryRevision ?? 0;
    fireEvent.click(retry);
    await waitFor(() => expect((viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps).modelRetryRevision).toBe(revision + 1));
    act(() => { props.onLookPictures?.(ID, { retry: false, over: true, shown: [] }); });
    expect(await screen.findByTestId('scene-look-image-over-limit')).toHaveTextContent(t('spaces.threeD.look.imageOverLimit'));
    expect(screen.queryByTestId('scene-look-image-failed')).toBeNull();
    expect(screen.queryByRole('button', { name: t('spaces.threeD.retry') })).toBeNull();
    act(() => { props.onLookPictures?.(ID, null); });
    await waitFor(() => expect(screen.queryByTestId('scene-model-notice')).toBeNull());
  });

  it('gives the look panel the same look while a document change leaves it as it was (inner#1693 design 3.5)', async () => {
    const { doc, session, client } = fixture();
    act(() => { (doc.getMap('objects').get(ID) as Y.Map<unknown>).set('look.0.color', '#ff0000'); });
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    const panelLook = (): unknown => (lookPanelInputs.mock.calls.at(-1)![0] as { look: unknown }).look;
    await waitFor(() => expect(panelLook()).toEqual({ 0: { color: '#ff0000' } }));
    const first = panelLook();
    const renders = lookPanelInputs.mock.calls.length;
    act(() => { (doc.getMap('objects').get(ID) as Y.Map<unknown>).set('name', 'Peer name'); });
    await waitFor(() => expect(lookPanelInputs.mock.calls.length).toBeGreaterThan(renders));
    expect(panelLook()).toBe(first);
  });

  it('gives the look panel the pictures the scene shows for the selected object (inner#1693 design 3.5)', async () => {
    const { session, client } = fixture();
    render(editorTree(session, client, 'visible'));
    await screen.findByTestId('scene-viewport-boundary');
    const picture = '22222222-2222-4222-8222-222222222222';
    const props = viewportInputs.mock.calls.at(-1)![0] as SceneViewportProps;
    act(() => { props.onLookPictures?.(ID, { retry: false, over: false, shown: [picture] }); });
    await waitFor(() => expect((lookPanelInputs.mock.calls.at(-1)?.[0] as { showing: readonly string[] } | undefined)?.showing).toEqual([picture]));
    act(() => { props.onLookPictures?.(ID, { retry: false, over: false, shown: [] }); });
    await waitFor(() => expect((lookPanelInputs.mock.calls.at(-1)![0] as { showing: readonly string[] }).showing).toEqual([]));
  });
});

