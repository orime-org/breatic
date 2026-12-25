// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The viewfinder in Arabic (inner#2466): the right panel stands at the left of the stage there, so what keeps clear of
 * it is the left part of the stage, for the frame, for the menu under it and for a view saved with no frame open. The
 * names of the canvases a capture can go to are the user's own words.
 */

import { IMPORT_LIMITS } from '@web/spaces/three-d/__tests__/scene-import-fixtures';

import * as React from 'react';
import * as Y from 'yjs';
import { Unlock } from 'lucide-react';
import { DirectionProvider } from '@radix-ui/react-direction';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { directionOf, setLocale, t, SCENE_FORMAT_VERSION } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { readSceneDocument } from '@web/data/yjs/scene-document';
import { SceneSession } from '@web/data/yjs/scene-session';
import type { SceneViewportProps } from '@web/spaces/three-d/viewport/scene-viewport-props';
import SceneEditor from '@web/spaces/three-d/SceneEditor';
import { cameraFromView } from '@web/spaces/three-d/viewfinder/camera-from-frame';
import { largestFrame } from '@web/spaces/three-d/viewfinder/viewfinder-geometry';
import { useUIStore } from '@web/stores/ui';

type SceneView = Parameters<typeof cameraFromView>[0];

const STAGE = { width: 1200, height: 800 };
/** What an open panel leaves of the stage: 340px off its own side, 20px off the other, 20 above and 106 below. */
const LEFT_OF_STAGE_COVERED = { x: 340, y: 20, width: 840, height: 674 };
const RIGHT_OF_STAGE_COVERED = { ...LEFT_OF_STAGE_COVERED, x: 20 };

const h = vi.hoisted(() => ({
  view: { position: [0, 0, 10], target: [0, 0, 0] },
  capture: vi.fn(),
}));

vi.mock('@web/data/api/scene', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/scene')>()),
  listSpaceTasks: vi.fn(async () => ({ serverNow: new Date().toISOString(), tasks: [] })),
  getSceneControls: vi.fn(async () => ({ scaleSensitivity: 1, import: IMPORT_LIMITS, progressPublishMs: 1000,
    capture: { longEdgePx: 2048, minFramePx: 120, canvasSyncTimeoutMs: 10000 } })),
}));
vi.mock('@web/spaces/three-d/viewport/SceneViewport', () => ({
  default: function MockViewport(props: SceneViewportProps): React.JSX.Element {
    React.useEffect(() => {
      props.onCapture?.(h.capture);
      return () => props.onCapture?.(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount, like the runtime
    }, []);
    return <canvas tabIndex={0} data-testid='scene-native-boundary' />;
  },
}));
vi.mock('@web/lib/scene-view-storage', () => ({ readSceneView: () => h.view, writeSceneView: () => true }));
vi.mock('@web/data/yjs/project-meta', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/project-meta')>()),
  useProjectSpaceList: () => [{ id: 'c1', name: 'Harbour storyboard', type: 'canvas', createdAt: 1 }],
}));
vi.mock('@web/spaces/three-d/viewfinder/encode-capture', () => ({
  encodeCapturePng: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
}));

let end: () => void = () => undefined;

/**
 * The editor bound to a live session.
 * @param root0 - Props.
 * @param root0.session - The session.
 * @returns The editor.
 */
function Bound({ session }: { session: SceneSession }): React.JSX.Element {
  const snapshot = React.useSyncExternalStore(session.subscribe, session.getSnapshot);
  return <SceneEditor projectId='project' spaceId='scene' myRole='editor' userId='alice' session={session} snapshot={snapshot}
    connection={{ status: 'connected', synced: true }} namedPeers={[]}
    readObjects={() => readSceneDocument(session.doc).objects} ownsKeyboard={() => true} UnlockIcon={Unlock} />;
}

/**
 * Render an empty scene as the app does in a language.
 * @param locale - The interface language.
 * @returns The scene's document.
 */
async function setup(locale: 'en' | 'ar'): Promise<Y.Doc> {
  setLocale(locale);
  const doc = new Y.Doc(); doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  const session = new SceneSession(doc, 'project-p1/3d-s1');
  session.setEnvironment({ readOnly: false, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  end = () => { session.destroy(); doc.destroy(); client.clear(); };
  render(<DirectionProvider dir={directionOf(locale)}><QueryClientProvider client={client}><TooltipProvider>
    <div dir={directionOf(locale)} data-space-outlet='scene'><Bound session={session} /></div>
  </TooltipProvider></QueryClientProvider></DirectionProvider>);
  await screen.findByTestId('scene-native-boundary');
  return doc;
}

/** Open the viewfinder, then a panel beside its frame. */
async function frameBesidePanel(): Promise<void> {
  fireEvent.click(screen.getByTestId('scene-viewfinder-trigger'));
  fireEvent.click(screen.getByTestId('scene-objects-trigger'));
  await screen.findByTestId('scene-right-panel');
}

/**
 * Where the frame is drawn sideways.
 * @returns Its left edge and its width, in pixels.
 */
function frame(): { left: number; width: number } {
  const { left, width } = screen.getByTestId('scene-viewfinder-frame').style;
  return { left: Number.parseFloat(left), width: Number.parseFloat(width) };
}

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(STAGE.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(STAGE.height);
  vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
  h.capture.mockReset().mockResolvedValue({ width: 2048, height: 1152, pixels: new Uint8Array(4) });
  URL.createObjectURL = vi.fn(() => 'blob:still');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  end();
  useUIStore.getState().setActiveOverlayId(null);
  vi.restoreAllMocks();
});

describe('beside an open panel', () => {
  it.each([
    ['ar', 'left', LEFT_OF_STAGE_COVERED],
    ['en', 'right', RIGHT_OF_STAGE_COVERED],
  ] as const)('in %s the frame leaves the %s of the stage to the panel', async (locale, _side, safe) => {
    await setup(locale);
    await frameBesidePanel();
    await waitFor(() => expect(frame()).toEqual({ left: safe.x, width: safe.width }));
  });

  it('in Arabic the menu under a small frame stays clear of the panel too', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
    await setup('ar');
    await frameBesidePanel();
    // Shrink the frame into the corner beside the panel.
    const corner = screen.getByTestId('scene-viewfinder-corner-se');
    fireEvent.pointerDown(corner, { pointerId: 1, buttons: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(corner, { pointerId: 1, buttons: 1, clientX: -5000, clientY: -5000 });
    fireEvent.pointerUp(corner, { pointerId: 1 });
    expect(frame().left).toBeCloseTo(340, 3);
    // A 400px menu centred there would reach 200px to each side; the panel ends at 340.
    expect(Number.parseFloat(screen.getByTestId('scene-viewfinder-menu').style.left)).toBe(540);
  });

  it.each([
    ['ar', LEFT_OF_STAGE_COVERED],
    ['en', RIGHT_OF_STAGE_COVERED],
  ] as const)('in %s a view saved with no frame open is what the uncovered part of the stage shows', async (locale, safe) => {
    const doc = await setup(locale);
    fireEvent.click(screen.getByTestId('scene-director-trigger'));
    fireEvent.click(within(await screen.findByTestId('scene-right-panel')).getByRole('button', { name: t('spaces.threeD.director.saveView') }));
    const saved = await waitFor(() => {
      const [camera] = readSceneDocument(doc).objects;
      expect(camera).toBeDefined();
      return camera!;
    });
    const seen = cameraFromView(h.view as unknown as SceneView, largestFrame(16 / 9, safe), STAGE);
    const turn = (rotation: readonly number[]): number[] => rotation.map((part) => Number(part.toFixed(6)));
    expect(turn(saved.rotation)).toEqual(turn(seen.rotation));
  });
});

describe('looking through a saved camera from its row', () => {
  it.each([
    ['ar', LEFT_OF_STAGE_COVERED],
    ['en', RIGHT_OF_STAGE_COVERED],
  ] as const)('in %s the frame stands on the part of the stage the panel leaves', async (locale, safe) => {
    const doc = await setup(locale);
    fireEvent.click(screen.getByTestId('scene-director-trigger'));
    const panel = await screen.findByTestId('scene-right-panel');
    fireEvent.click(within(panel).getByRole('button', { name: t('spaces.threeD.director.saveView') }));
    await waitFor(() => expect(readSceneDocument(doc).objects).toHaveLength(1));
    fireEvent.click(await within(panel).findByTestId(`scene-director-monitor-${readSceneDocument(doc).objects[0]!.id}`));
    await screen.findByTestId('scene-viewfinder-frame');
    expect(frame()).toEqual({ left: safe.x, width: safe.width });
  });
});

describe('the canvases a capture can go to', () => {
  it('reads each name in its own direction, so a cut one keeps its beginning', async () => {
    await setup('ar');
    fireEvent.click(screen.getByTestId('scene-viewfinder-trigger'));
    const menu = screen.getByTestId('scene-viewfinder-menu');
    fireEvent.click(within(menu).getByRole('button', { name: t('spaces.threeD.viewfinder.confirm') }));
    fireEvent.click(await within(menu).findByRole('button', { name: t('spaces.threeD.viewfinder.toCanvas') }));
    const list = await screen.findByTestId('scene-viewfinder-canvas-list');
    expect(within(list).getByText('Harbour storyboard').closest('.truncate')).toHaveAttribute('dir', 'auto');
  });
});
