// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { IMPORT_LIMITS } from '@web/spaces/three-d/__tests__/scene-import-fixtures';

import * as React from 'react';
import * as Y from 'yjs';
import { Unlock } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { t, SCENE_FORMAT_VERSION, type SceneObject } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { applySceneCommand, readSceneDocument } from '@web/data/yjs/scene-document';
import { SceneSession } from '@web/data/yjs/scene-session';
import { docName } from '@web/data/yjs/manager';
import { evictModelImportController, getModelImportController, type ModelImportController, type ModelImportInputs, type PreparedModel } from '@web/spaces/three-d/model-import-controller';
import SceneEditor from '@web/spaces/three-d/SceneEditor';
// Loaded with this file, so the lazy panel is there within the wait of a `findBy`.
import '@web/spaces/three-d/SceneInspector';
import { EditRightProvider } from '@web/lib/edit-right';
import { sceneViewfinderSafeArea } from '@web/spaces/three-d/SceneViewfinder';
import { useUIStore } from '@web/stores/ui';
import { directionAt, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

const NAME = 'project-p1/3d-s1';

vi.mock('@web/data/api/scene', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/scene')>()),
  listSpaceTasks: vi.fn(async () => ({ serverNow: new Date().toISOString(), tasks: [] })),
  getSceneControls: vi.fn(async () => ({ scaleSensitivity: 1, import: IMPORT_LIMITS })),
}));
vi.mock('@web/spaces/three-d/viewport/SceneViewport', () => ({
  default: (): React.JSX.Element => <canvas tabIndex={0} data-testid='scene-native-boundary' />,
}));
vi.mock('@web/lib/scene-view-storage', () => ({ readSceneView: () => null, writeSceneView: () => true }));
// The generation dialog closes at once on a model list it cannot load, so it is served one.
vi.mock('@web/data/api/models', async () => {
  const { sanitizeModelCatalog } = await import('@breatic/shared');
  const { RAW_CATALOG } = await import('@web/spaces/three-d/__tests__/scene-generate-fixtures');
  return { modelsApi: { list: async () => sanitizeModelCatalog(RAW_CATALOG) } };
});
const ID = '11111111-1111-4111-8111-111111111111';
const SECOND = '22222222-2222-4222-8222-222222222222';
const owners: Array<{ doc: Y.Doc; session: SceneSession; client: QueryClient }> = [];
function Bound({ session }: { session: SceneSession }): React.JSX.Element {
  const snapshot = React.useSyncExternalStore(session.subscribe, session.getSnapshot);
  return <SceneEditor projectId='project' spaceId='scene' userId='alice' session={session} snapshot={snapshot}
    connection={{ status: 'connected', synced: true }} namedPeers={[]}
    readObjects={() => readSceneDocument(session.doc).objects} ownsKeyboard={() => true} UnlockIcon={Unlock} />;
}
function setup(): { session: SceneSession; doc: Y.Doc; page: ReturnType<typeof render>; client: QueryClient } {
  const doc = new Y.Doc(); doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  const objects: SceneObject[] = [ID, SECOND].map((id, index) => ({ id, name: index ? 'Box' : 'Figure', model: { kind: 'builtin', id: 'box' }, position: [index, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false }));
  applySceneCommand(doc, { type: 'create', objects }, Symbol('fixture'), true, NAME);
  const session = new SceneSession(doc, NAME);
  session.setEnvironment({ readOnly: false, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); owners.push({ doc, session, client });
  const page = render(tree(session, client)); return { session, doc, page, client };
}
function tree(session: SceneSession, client: QueryClient, mode: 'visible' | 'hidden' = 'visible', right?: boolean): React.JSX.Element {
  return <QueryClientProvider client={client}><TooltipProvider><EditRightProvider value={right}><React.Activity mode={mode}><div data-space-outlet='scene'><Bound session={session} /></div></React.Activity></EditRightProvider></TooltipProvider></QueryClientProvider>;
}
/**
 * Sets whether the session refuses writes, as a role change does.
 * @param session - The session.
 * @param readOnly - Whether it refuses writes.
 */
function setReadOnly(session: SceneSession, readOnly: boolean): void {
  session.setEnvironment({ readOnly, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null });
}
// jsdom clears its focused element before dispatching blur, unlike the browser.
beforeEach(() => { vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
afterEach(() => { cleanup(); for (const owner of owners.splice(0)) { owner.session.destroy(); owner.doc.destroy(); owner.client.clear(); } useUIStore.getState().setActiveOverlayId(null); vi.restoreAllMocks(); });

// The scene's axes and everything drawn over them are placed from the left.
it('keeps the 3D viewport left to right on a right-to-left page', async () => {
  turnPageRightToLeft();
  setup();
  expect(directionAt(await screen.findByTestId('scene-native-boundary'))).toBe('ltr');
});

describe('approved scene layout (inner#1724)', () => {
  it('keeps viewport actions conditional and orders the bottom-right controls', async () => {
    setup(); await screen.findByTestId('scene-native-boundary');
    expect(screen.queryByTestId('scene-object-menu')).toBeNull();
    expect(screen.queryByTestId('scene-right-panel')).toBeNull();
    expect(within(screen.getByTestId('scene-viewport-toolbar')).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      t('spaces.threeD.undo'), t('spaces.threeD.redo'), t('spaces.threeD.properties'), t('spaces.threeD.objects'), t('spaces.threeD.tasks'), t('spaces.threeD.director.open'),
      t('spaces.threeD.viewfinder.open'), t('spaces.threeD.minimap'),
    ]);
  });
  it('lays the object toolbar and the bottom-right controls out in one row that keeps them apart', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const row = screen.getByTestId('scene-object-menu').closest('.grid');
    expect(row).not.toBeNull();
    expect(row).toBe(screen.getByTestId('scene-viewport-toolbar').closest('.grid'));
    expect(row?.className).toContain('grid-cols-[1fr_auto_1fr]');
  });
  it.each([
    ['too narrow for one row', 400, true],
    ['one pixel short of the two toolbars and the 8px between them', 524, true],
    ['one pixel wider than the two toolbars and the 8px between them', 526, false],
    ['wide enough for one row', 1180, false],
  ])('stacks the object toolbar above the bottom-right controls only when the bottom row is %s', async (_, rowWidth, stacked) => {
    const sizes: Record<string, [number, number]> = { 'scene-bottom-row': [rowWidth, 50], 'scene-object-menu': [223, 42], 'scene-viewport-toolbar': [294, 42] };
    const size = (element: HTMLElement): [number, number] => sizes[element.dataset.testid ?? ''] ?? [0, 0];
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return size(this)[0]; });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return size(this)[1]; });
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const objectCell = screen.getByTestId('scene-object-menu').parentElement as HTMLElement;
    const controlsCell = screen.getByTestId('scene-viewport-toolbar').parentElement as HTMLElement;
    if (stacked) {
      await waitFor(() => expect(objectCell.className).toContain('row-start-1'));
      expect(objectCell.className).toContain('col-start-3');
      expect(controlsCell.className).toContain('row-start-2');
      expect(screen.getByTestId('scene-map-holder').style.bottom).toBe('111px');
      expect(screen.getByTestId('scene-right-panel-anchor').style.bottom).toBe('calc(253px + var(--space-5))');
    } else {
      expect(objectCell.className).toContain('col-start-2');
      expect(screen.getByTestId('scene-map-holder').style.bottom).toBe('61px');
      expect(screen.getByTestId('scene-right-panel-anchor').style.bottom).toBe('calc(203px + var(--space-5))');
    }
  });
  it('keeps the object toolbar and the bottom-right controls the same distance above the stage edge in one row', async () => {
    const sizes: Record<string, number> = { 'scene-bottom-row': 1180, 'scene-object-menu': 223, 'scene-viewport-toolbar': 294 };
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return sizes[this.dataset.testid ?? ''] ?? 0; });
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const objectCell = screen.getByTestId('scene-object-menu').parentElement as HTMLElement;
    const controlsCell = screen.getByTestId('scene-viewport-toolbar').parentElement as HTMLElement;
    expect(objectCell.className).toContain('mb-[var(--space-5)]');
    expect(controlsCell.className).toContain('mb-[var(--space-5)]');
  });
  it('keeps the viewfinder frame 20px from every stage edge but the bottom controls', () => {
    expect(sceneViewfinderSafeArea({ width: 1200, height: 900 }, false)).toEqual({ x: 20, y: 20, width: 1160, height: 774 });
  });
  it.each([
    { page: 'left to right', open: true, lift: 0, rtl: false, safe: { x: 20, y: 20, width: 840, height: 774 } },
    { page: 'right to left', open: true, lift: 0, rtl: true, safe: { x: 340, y: 20, width: 840, height: 774 } },
    { page: 'right to left, with the bottom controls raised', open: true, lift: 50, rtl: true, safe: { x: 340, y: 20, width: 840, height: 724 } },
    { page: 'right to left, with no panel open', open: false, lift: 0, rtl: true, safe: { x: 20, y: 20, width: 1160, height: 774 } },
  ])('keeps the viewfinder off the side an open panel stands on, $page (inner#2466)', ({ open, lift, rtl, safe }) => {
    expect(sceneViewfinderSafeArea({ width: 1200, height: 900 }, open, lift, rtl)).toEqual(safe);
  });
  it.each([
    { state: 'unlocked object', ids: [ID], locked: [], action: 'lock', next: [true, false], second: [false, false] },
    { state: 'locked object', ids: [ID], locked: [ID], action: 'unlock', next: [false, false], second: [true, false] },
    { state: 'mixed selection', ids: [ID, SECOND], locked: [ID], action: 'lock', next: [true, true], second: [false, false] },
    { state: 'locked selection', ids: [ID, SECOND], locked: [ID, SECOND], action: 'unlock', next: [false, false], second: [true, true] },
  ] as const)('places the $state action before Close and applies it to the selection', async ({ ids, locked, action, next, second }) => {
    const { session, doc } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => {
      if (locked.length > 0) session.execute({ type: 'lock', ids: [...locked], locked: true });
      ids.forEach((id) => session.select(id, true));
    });
    const header = await screen.findByTestId('scene-panel-header');
    const button = within(header).getByRole('button', { name: t(`spaces.threeD.${action}`) });
    expect(within(header).getAllByRole('button')).toEqual([button, within(header).getByRole('button', { name: t('spaces.threeD.closePanel') })]);
    expect(button).toHaveAttribute('aria-pressed', String(action === 'unlock'));
    expect(within(await screen.findByTestId('scene-properties-panel')).queryByRole('button', { name: t(`spaces.threeD.${action}`) })).toBeNull();
    fireEvent.click(button);
    expect([ID, SECOND].map((id) => readSceneDocument(doc).objects.find((object) => object.id === id)?.locked)).toEqual(next);
    expect(session.getSnapshot().selectedIds).toEqual(ids);
    expect(screen.getByTestId('scene-right-panel')).toBeVisible();
    expect(button).toHaveAttribute('aria-pressed', String(action === 'lock'));
    fireEvent.click(button);
    expect([ID, SECOND].map((id) => readSceneDocument(doc).objects.find((object) => object.id === id)?.locked)).toEqual(second);
  });
  it('reserves the selection lock for properties and keeps it disabled for viewers', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    fireEvent.click(screen.getByTestId('scene-objects-trigger'));
    expect(screen.queryByTestId('scene-selection-lock')).toBeNull();
    act(() => session.select(ID, false));
    const lock = await screen.findByTestId('scene-selection-lock');
    act(() => session.setEnvironment({ readOnly: true, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null }));
    expect(lock).toBeDisabled();
    fireEvent.click(lock);
    expect(session.getSnapshot().objects.find((object) => object.id === ID)?.locked).toBe(false);
    fireEvent.click(screen.getByTestId('scene-tasks-trigger'));
    expect(screen.queryByTestId('scene-selection-lock')).toBeNull();
  });
  it.each(['properties', 'objects', 'tasks'] as const)('toggles the $0 panel from its entry and also closes from the header', async (panel) => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    await screen.findByTestId('scene-right-panel');
    fireEvent.click(screen.getByRole('button', { name: t('spaces.threeD.closePanel') }));
    const trigger = screen.getByTestId(`scene-${panel}-trigger`);
    fireEvent.click(trigger);
    expect(await screen.findByTestId(`scene-${panel}-panel`)).toBeVisible();
    fireEvent.click(trigger);
    expect(screen.queryByTestId('scene-right-panel')).toBeNull();
    fireEvent.click(trigger);
    expect(await screen.findByTestId(`scene-${panel}-panel`)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: t('spaces.threeD.closePanel') }));
    expect(screen.queryByTestId('scene-right-panel')).toBeNull();
    fireEvent.click(trigger);
    expect(await screen.findByTestId(`scene-${panel}-panel`)).toBeVisible();
  });
  it('opens properties for selection-set changes while model updates preserve the chosen panel', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toHaveValue('Figure');
    fireEvent.click(screen.getByTestId('scene-tasks-trigger'));
    expect(await screen.findByText(t('spaces.threeD.taskList.empty'))).toBeVisible();
    act(() => session.execute({ type: 'patch', patches: [{ id: ID, position: [4, 0, 0] }] }));
    expect(screen.getByTestId('scene-tasks-panel')).toHaveTextContent(t('spaces.threeD.taskList.empty'));
    act(() => session.select(SECOND, true));
    expect(await screen.findByText(t('spaces.threeD.selectedCount', { count: 2 }))).toBeVisible();
    expect(screen.getByTestId('scene-object-menu')).toBeVisible();
  });
  it('cancels a field draft before dismissing its panel and consumes panel Escape before scene selection', async () => {
    const { session, doc } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name'));
    fireEvent.focus(input); act(() => input.focus()); fireEvent.change(input, { target: { value: 'Uncommitted draft' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('Figure');
    expect(screen.getByTestId('scene-right-panel')).toBeVisible();
    expect(readSceneDocument(doc).objects.find((object) => object.id === ID)?.name).toBe('Figure');
    const canvas = screen.getByTestId('scene-native-boundary'); act(() => canvas.focus());
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(screen.queryByTestId('scene-right-panel')).toBeNull();
    expect(session.getSnapshot().selectedIds).toEqual([ID]);
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(session.getSnapshot().selectedIds).toEqual([]);
  });
  it('keeps focus in the shared panel when an object row opens its properties', async () => {
    setup(); await screen.findByTestId('scene-native-boundary');
    fireEvent.click(screen.getByTestId('scene-objects-trigger'));
    const row = await screen.findByTestId(`scene-object-${ID}`); act(() => row.focus());
    fireEvent.click(row);
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toHaveValue('Figure');
    expect(screen.getByTestId('scene-right-panel')).toHaveFocus();
  });
  it.each([
    { action: 'selects the first object', initial: [], target: ID, shift: false, selected: [ID] },
    { action: 'opens the already selected object', initial: [ID], target: ID, shift: false, selected: [ID] },
    { action: 'adds a second selection', initial: [ID], target: SECOND, shift: true, selected: [ID, SECOND] },
    { action: 'removes one of two selections', initial: [ID, SECOND], target: ID, shift: true, selected: [SECOND] },
    { action: 'clears the last selection', initial: [ID], target: ID, shift: true, selected: [] },
  ])('routes the list to the resulting selection when it $action', async ({ initial, target, shift, selected }) => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => initial.forEach((id) => session.select(id, true)));
    fireEvent.click(screen.getByTestId('scene-objects-trigger'));
    const row = await screen.findByTestId(`scene-object-${target}`); act(() => row.focus());
    fireEvent.click(row, { shiftKey: shift });
    expect(session.getSnapshot().selectedIds).toEqual(selected);
    if (selected.length === 0) {
      expect(screen.getByTestId('scene-objects-panel')).toBeVisible();
      expect(row).toHaveFocus();
      expect(screen.queryByTestId('scene-properties-panel')).toBeNull();
      expect(screen.queryByTestId('scene-object-menu')).toBeNull();
    } else {
      expect(screen.getByTestId('scene-properties-panel')).toBeVisible();
      expect(screen.getByTestId('scene-right-panel')).toHaveFocus();
      if (selected.length === 1) expect(screen.getByLabelText(t('spaces.threeD.name'))).toHaveValue(selected[0] === ID ? 'Figure' : 'Box');
      else expect(screen.getByText(t('spaces.threeD.selectedCount', { count: selected.length }))).toBeVisible();
    }
  });
  it.each([
    { key: 'Enter', isComposing: true, keyCode: 13 },
    { key: 'Escape', isComposing: true, keyCode: 27 },
    { key: 'Enter', isComposing: false, keyCode: 229 },
    { key: 'Escape', isComposing: false, keyCode: 229 },
  ])('leaves the field draft to the input method for $key (composing=$isComposing, code=$keyCode)', async (event) => {
    const { session, doc } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name')); act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Composition draft' } });
    fireEvent.keyDown(input, event);
    expect(input).toHaveFocus();
    expect(input).toHaveValue('Composition draft');
    expect(readSceneDocument(doc).objects.find((object) => object.id === ID)?.name).toBe('Figure');
    expect(screen.getByTestId('scene-right-panel')).toBeVisible();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(readSceneDocument(doc).objects.find((object) => object.id === ID)?.name).toBe('Composition draft');
  });
  it('withdraws open portals when Activity hides the Space and preserves selection', async () => {
    const { session, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false)); await screen.findByTestId('scene-right-panel');
    await act(async () => page.rerender(tree(session, client, 'hidden')));
    expect(screen.queryByTestId('scene-right-panel')).toBeNull();
    expect(session.getSnapshot().selectedIds).toEqual([ID]);
    expect(useUIStore.getState().activeOverlayId).toBeNull();
  });
  it('retains an unfinished name across Activity hiding without committing it', async () => {
    const { session, doc, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(input.closest('[data-space-outlet]')).toHaveAttribute('data-space-outlet', 'scene');
    act(() => input.focus()); fireEvent.change(input, { target: { value: 'Unsubmitted figure name' } });
    await act(async () => page.rerender(tree(session, client, 'hidden')));
    expect(useUIStore.getState().activeOverlayId).toBeNull();
    await act(async () => page.rerender(tree(session, client)));
    fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    const restored = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(restored).toHaveValue('Unsubmitted figure name');
    expect(readSceneDocument(doc).objects[0]?.name).toBe('Figure');
    expect(session.history.undoStack).toHaveLength(0);
    act(() => restored.focus()); fireEvent.keyDown(restored, { key: 'Enter' });
    expect(readSceneDocument(doc).objects[0]?.name).toBe('Unsubmitted figure name');
    expect(session.history.undoStack).toHaveLength(1);
  });
  // inner#2291 design 7.2: an unconfirmed draft goes with the right to edit, also when the Space was hidden at the time.
  it('drops an unfinished name kept behind a hidden Space once the right to edit goes (inner#2291)', async () => {
    const { session, doc, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name'));
    act(() => input.focus()); fireEvent.change(input, { target: { value: 'Typed before the loss' } });
    await act(async () => page.rerender(tree(session, client, 'hidden', true)));
    act(() => setReadOnly(session, true));
    await act(async () => page.rerender(tree(session, client, 'hidden', false)));
    await act(async () => page.rerender(tree(session, client, 'visible', false)));
    fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    const readOnlyBox = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(readOnlyBox).toBeDisabled();
    expect(readOnlyBox).toHaveValue('Figure');
    act(() => setReadOnly(session, false));
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
    const back = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(back).toHaveValue('Figure');
    act(() => back.focus()); fireEvent.keyDown(back, { key: 'Enter' });
    expect(readSceneDocument(doc).objects[0]?.name).toBe('Figure');
    expect(session.history.undoStack).toHaveLength(0);
  });
  // inner#2291 design 7.2: the loss is an event; a hidden Space answers it on showing even if the right came back.
  it('drops an unfinished name kept behind a hidden Space when the right goes and comes back while hidden (inner#2291)', async () => {
    const { session, doc, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name'));
    act(() => input.focus()); fireEvent.change(input, { target: { value: 'Typed before the loss' } });
    await act(async () => page.rerender(tree(session, client, 'hidden', true)));
    act(() => setReadOnly(session, true));
    await act(async () => page.rerender(tree(session, client, 'hidden', false)));
    act(() => setReadOnly(session, false));
    await act(async () => page.rerender(tree(session, client, 'hidden', true)));
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
    // Whether the panel is put away with the loss is not what this pins; the name it shows is.
    if (screen.queryByLabelText(t('spaces.threeD.name')) === null) fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    const back = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(back).toHaveValue('Figure');
    act(() => back.focus()); fireEvent.keyDown(back, { key: 'Enter' });
    expect(readSceneDocument(doc).objects[0]?.name).toBe('Figure');
    expect(session.history.undoStack).toHaveLength(0);
  });
  it('drops an unfinished name in an open panel once the right to edit goes (inner#2291)', async () => {
    const { session, doc, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name'));
    act(() => input.focus()); fireEvent.change(input, { target: { value: 'Typed before the loss' } });
    act(() => setReadOnly(session, true));
    await act(async () => page.rerender(tree(session, client, 'visible', false)));
    // The panel is put away with the right; reopening it shows the stored name.
    expect(screen.queryByTestId('scene-right-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toHaveValue('Figure');
    act(() => setReadOnly(session, false));
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
    const back = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(back).toHaveValue('Figure');
    act(() => back.focus()); fireEvent.keyDown(back, { key: 'Enter' });
    expect(readSceneDocument(doc).objects[0]?.name).toBe('Figure');
    expect(session.history.undoStack).toHaveLength(0);
  });
  it.each((['position', 'rotation', 'scale'] as const).flatMap((field) => ['X', 'Y', 'Z'].map((axis) => ({ field, axis }))))(
    'retains the rejected $field $axis draft and error across Activity hiding', async ({ field, axis }) => {
      const { session, doc, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
      act(() => session.select(ID, false));
      const group = within(await screen.findByTestId('scene-properties-panel')).getByRole('group', { name: t(`spaces.threeD.${field}`) });
      const input = within(group).getByLabelText(axis, { exact: true });
      act(() => input.focus()); fireEvent.change(input, { target: { value: field === 'scale' ? '-2' : 'invalid' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(input).toHaveAttribute('aria-invalid', 'true');
      const committed = Y.encodeStateAsUpdate(doc);
      await act(async () => page.rerender(tree(session, client, 'hidden')));
      await act(async () => page.rerender(tree(session, client)));
      fireEvent.click(screen.getByTestId('scene-properties-trigger'));
      const restoredGroup = within(await screen.findByTestId('scene-properties-panel')).getByRole('group', { name: t(`spaces.threeD.${field}`) });
      const restored = within(restoredGroup).getByLabelText(axis, { exact: true });
      expect(restored).toHaveValue(field === 'scale' ? '-2' : 'invalid');
      expect(restored).toHaveAttribute('aria-invalid', 'true');
      expect(Y.encodeStateAsUpdate(doc)).toEqual(committed);
      expect(session.history.undoStack).toHaveLength(0);
      act(() => restored.focus()); fireEvent.keyDown(restored, { key: 'Escape' });
      expect(restored).toHaveValue(field === 'scale' ? '1' : '0');
      expect(restored).toHaveAttribute('aria-invalid', 'false');
    },
  );
  it.each(['close', 'toggle', 'tasks', 'objects'] as const)('discards rejected input when explicitly leaving properties with %s', async (exit) => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const group = within(await screen.findByTestId('scene-properties-panel')).getByRole('group', { name: t('spaces.threeD.scale') });
    const input = within(group).getByLabelText('X', { exact: true });
    act(() => input.focus()); fireEvent.change(input, { target: { value: '-2' } }); fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(exit === 'close' ? screen.getByRole('button', { name: t('spaces.threeD.closePanel') }) : screen.getByTestId(`scene-${exit === 'toggle' ? 'properties' : exit}-trigger`));
    fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    const restored = within(within(await screen.findByTestId('scene-properties-panel')).getByRole('group', { name: t('spaces.threeD.scale') })).getByLabelText('X', { exact: true });
    expect(restored).toHaveValue('1'); expect(restored).toHaveAttribute('aria-invalid', 'false');
    expect(session.history.undoStack).toHaveLength(0);
  });
  it('drops the previous selection draft when another object becomes selected', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name')); act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Previous selection draft' } });
    act(() => session.select(SECOND, false));
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toHaveValue('Box');
    act(() => session.select(ID, false));
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toHaveValue('Figure');
    expect(session.history.undoStack).toHaveLength(0);
  });
  it('ends a rejected field draft when a different exclusive overlay takes ownership', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const group = within(await screen.findByTestId('scene-properties-panel')).getByRole('group', { name: t('spaces.threeD.scale') });
    const input = within(group).getByLabelText('X', { exact: true });
    act(() => input.focus()); fireEvent.change(input, { target: { value: '-2' } }); fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: t('spaces.threeD.generate') }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    const restored = within(within(await screen.findByTestId('scene-properties-panel')).getByRole('group', { name: t('spaces.threeD.scale') })).getByLabelText('X', { exact: true });
    expect(restored).toHaveValue('1'); expect(restored).toHaveAttribute('aria-invalid', 'false');
  });
  it.each(['role', 'lock'] as const)('keeps retained input subordinate to a hidden %s change', async (change) => {
    const { session, doc, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name')); act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Retained draft' } });
    await act(async () => page.rerender(tree(session, client, 'hidden')));
    act(() => {
      applySceneCommand(doc, { type: 'patch', patches: [{ id: ID, name: 'Peer name' }] }, Symbol('peer'), true, NAME);
      if (change === 'lock') applySceneCommand(doc, { type: 'lock', ids: [ID], locked: true }, Symbol('peer'), true, NAME);
      if (change === 'role') session.setEnvironment({ readOnly: true, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null });
    });
    await act(async () => page.rerender(tree(session, client)));
    fireEvent.click(screen.getByTestId('scene-properties-trigger'));
    const restored = await screen.findByLabelText(t('spaces.threeD.name'));
    expect(restored).toHaveValue('Retained draft'); expect(restored).toBeDisabled();
    expect(readSceneDocument(doc).objects[0]?.name).toBe('Peer name');
    expect(session.history.undoStack).toHaveLength(0);
  });
  it('drops temporary input when the editor owner unmounts', async () => {
    const { session, page, client } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const input = await screen.findByLabelText(t('spaces.threeD.name')); act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Closed editor draft' } });
    page.unmount();
    render(tree(session, client));
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toHaveValue('Figure');
    expect(session.history.undoStack).toHaveLength(0);
  });
  it('retains viewer browsing and disables shared mutation controls', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => { session.setEnvironment({ readOnly: true, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null }); session.select(ID, false); });
    expect(await screen.findByLabelText(t('spaces.threeD.name'))).toBeDisabled();
    expect(screen.getByRole('button', { name: t('spaces.threeD.add') })).toBeDisabled();
    expect(screen.getByRole('button', { name: t('spaces.threeD.move') })).toBeDisabled();
    expect(screen.getByRole('button', { name: t('spaces.threeD.duplicate') })).toBeDisabled();
    expect(screen.getByRole('button', { name: t('spaces.threeD.focus') })).toBeEnabled();
    expect(screen.getByTestId('scene-objects-trigger')).toBeEnabled();
  });
  it('commits a numeric draft against the latest peer transform', async () => {
    const { session, doc } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    const inspector = await screen.findByTestId('scene-properties-panel');
    const field = within(within(inspector).getByRole('group', { name: t('spaces.threeD.position') })).getByLabelText('X', { exact: true });
    act(() => field.focus()); fireEvent.change(field, { target: { value: '2.5' } });
    act(() => { applySceneCommand(doc, { type: 'patch', patches: [{ id: ID, position: [0, 7, 0] }] }, Symbol('peer'), true, NAME); });
    await act(async () => { fireEvent.blur(field); });
    expect(readSceneDocument(doc).objects.find((object) => object.id === ID)?.position).toEqual([2.5, 7, 0]);
  });

  it('cancels the active transform before dismissing properties and keeps peer changes', async () => {
    const { session, doc } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false)); await screen.findByTestId('scene-right-panel');
    act(() => { session.beginGesture(); session.previewGesture([{ id: ID, position: [9, 0, 0] }]); });
    act(() => { applySceneCommand(doc, { type: 'patch', patches: [{ id: ID, name: 'Peer name' }] }, Symbol('peer'), true, NAME); });
    const canvas = screen.getByTestId('scene-native-boundary'); act(() => canvas.focus());
    fireEvent.keyDown(canvas, { key: 'Escape' });
    expect(session.getSnapshot().gestureActive).toBe(false);
    expect(session.getSnapshot().selectedIds).toEqual([ID]);
    expect(screen.getByTestId('scene-right-panel')).toBeVisible();
    expect(readSceneDocument(doc).objects.find((object) => object.id === ID)).toMatchObject({ name: 'Peer name', position: [0, 0, 0] });
    expect(session.getSnapshot().objects.find((object) => object.id === ID)?.position).toEqual([0, 0, 0]);
  });


  it('keeps the import dialog open when a collaborator changes the selection under it (inner#1690)', async () => {
    const { session } = setup(); await screen.findByTestId('scene-native-boundary');
    act(() => session.select(ID, false));
    await screen.findByLabelText(t('spaces.threeD.name'));
    fireEvent.click(screen.getByRole('button', { name: t('spaces.threeD.importModel.title') }));
    expect(await screen.findByTestId('model-import-dialog')).toBeVisible();
    act(() => session.select(SECOND, true));
    expect(screen.getByTestId('model-import-dialog')).toBeVisible();
  });

});

// inner#2291 design 7.2: an import the user prepared but did not confirm is a draft, and goes with the right to edit;
// one already starting is the user's confirmed action and is left to finish.
describe('the model import once the right to edit goes (inner#2291)', () => {
  const IMPORT_NAME = docName.threeDSpace('project', 'scene');
  afterEach(() => { evictModelImportController(IMPORT_NAME); });

  /**
   * Mount the editor over an import the test holds, with a model checked and named in it.
   * @param start - The upload start the import hands the checked model to.
   * @returns The editor's parts, the import and its checked model.
   */
  async function prepared(start: ModelImportInputs['start'] = vi.fn()): Promise<ReturnType<typeof setup> & { controller: ModelImportController; model: PreparedModel }> {
    const parts = setup();
    const model: PreparedModel = { file: new File(['model'], 'model.glb'), entry: 'model.glb', entries: ['model.glb'],
      paths: ['model.glb'], bounds: { center: [0, 0, 0], min: [0, 0, 0] }, dispose: vi.fn() };
    // Built before the editor asks for the document's import, so the editor takes this one.
    const controller = getModelImportController(parts.session.doc, IMPORT_NAME, { prepare: async () => model, start });
    await screen.findByTestId('scene-native-boundary');
    await act(async () => parts.page.rerender(tree(parts.session, parts.client, 'visible', true)));
    await act(async () => { await controller.select([{ path: model.file.name, file: model.file }]); });
    act(() => controller.setName('Hero'));
    await waitFor(() => expect(screen.getByTestId('scene-import-button')).toBeEnabled());
    fireEvent.click(screen.getByTestId('scene-import-button'));
    expect(within(await screen.findByTestId('model-import-dialog')).getByRole('textbox')).toHaveValue('Hero');
    return { ...parts, controller, model };
  }

  /**
   * Take the right to edit away and give it back, as a role change and its reversal do.
   * @param parts - The mounted editor.
   */
  async function loseAndRegain({ session, page, client }: ReturnType<typeof setup>): Promise<void> {
    act(() => setReadOnly(session, true));
    await act(async () => page.rerender(tree(session, client, 'visible', false)));
    await waitFor(() => expect(screen.queryByTestId('model-import-dialog')).toBeNull());
    act(() => setReadOnly(session, false));
    await act(async () => page.rerender(tree(session, client, 'visible', true)));
  }

  it('opens empty again after the right to edit went and came back', async () => {
    const parts = await prepared();
    await loseAndRegain(parts);
    await waitFor(() => expect(screen.getByTestId('scene-import-button')).toBeEnabled());
    fireEvent.click(screen.getByTestId('scene-import-button'));
    expect(within(await screen.findByTestId('model-import-dialog')).getByTestId('model-import-dropzone')).toBeInTheDocument();
    expect(parts.controller.getSnapshot()).toMatchObject({ phase: 'idle', name: '', prepared: null, files: [] });
    expect(parts.model.dispose).toHaveBeenCalled();
  });

  it('control: keeps the prepared import when the user closes the dialog and opens it again', async () => {
    const parts = await prepared();
    fireEvent.click(within(screen.getByTestId('model-import-dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('model-import-dialog')).toBeNull());
    fireEvent.click(screen.getByTestId('scene-import-button'));
    expect(within(await screen.findByTestId('model-import-dialog')).getByRole('textbox')).toHaveValue('Hero');
    expect(parts.controller.getSnapshot()).toMatchObject({ phase: 'ready', name: 'Hero', prepared: parts.model });
    expect(parts.model.dispose).not.toHaveBeenCalled();
  });

  it('control: leaves an import already starting to finish', async () => {
    const parts = await prepared(vi.fn(() => new Promise<never>(() => undefined)));
    act(() => { void parts.controller.confirm(); });
    expect(parts.controller.getSnapshot().phase).toBe('starting');
    act(() => setReadOnly(parts.session, true));
    await act(async () => parts.page.rerender(tree(parts.session, parts.client, 'visible', false)));
    act(() => setReadOnly(parts.session, false));
    await act(async () => parts.page.rerender(tree(parts.session, parts.client, 'visible', true)));
    expect(parts.controller.getSnapshot()).toMatchObject({ phase: 'starting', name: 'Hero', prepared: parts.model });
    expect(parts.model.dispose).not.toHaveBeenCalled();
  });
});
