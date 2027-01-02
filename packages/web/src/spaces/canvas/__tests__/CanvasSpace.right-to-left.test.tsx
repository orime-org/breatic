// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The canvas on a page whose language runs right to left. The board, what is
 * wired and drawn on it and the layers over a picture keep running left to
 * right, as node positions do in every language; the interface that floats on
 * the board (a node's name, the bars above it, the panels under it, a sticky,
 * every menu) runs with the page.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sanitizeModelCatalog, type ModelEntry } from '@breatic/shared';
import type * as CanvasSpaceModule from '@web/data/yjs/canvas-space';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));
vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => ({
  ...(await importOriginal<typeof CanvasSpaceModule>()),
  useCanvasSpace: vi.fn(),
}));
vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);

import { TooltipProvider } from '@web/components/ui/tooltip';
import { canvasApi, modelsApi } from '@web/data/api';
import { useCanvasSpace } from '@web/data/yjs/canvas-space';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { clickNode, image, mockSpace, type Nodes } from '@web/spaces/canvas/__tests__/canvas-harness';
import { installLayout } from '@web/spaces/canvas/crop/__tests__/crop-harness';
import { canvasSessions } from '@web/stores/canvas-session';
import { RightToLeftRoot, directionAt, turnPageRightToLeft } from '@web/test-utils/right-to-left';

/** A picture on the board. */
const PICTURE = image('n1', 0, { name: 'Still', width: 400, height: 300 });

/**
 * One model of the catalog.
 * @param name - Its name.
 * @param mode - What it makes.
 * @param over - Its other facts.
 * @returns The entry.
 */
const model = (name: string, mode: string, over = {}): ModelEntry =>
  ({ name, display_name: name, description: '', guidance: '', mode: [mode], supported_mime_types: [], params: {}, estimated_credits: 1, ...over }) as unknown as ModelEntry;

/** A model for each generation panel, and the one that expands a picture. */
const CATALOG = {
  ...sanitizeModelCatalog({}),
  image: [model('still', 't2i'), model('bria-genfill', 'expand', { max_output_side: 12288 })],
  video: [model('motion', 't2v')],
  tts: [model('voice', 'tts')],
};

/** The session store of the Space on screen. */
const session = () => canvasSessions.of('s').getState();

/**
 * Open the Space on a right-to-left page.
 * @param nodes - What is on the board.
 */
function openSpace(nodes: Nodes = [PICTURE]): void {
  turnPageRightToLeft();
  vi.mocked(useCanvasSpace).mockReturnValue(mockSpace(nodes));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <RightToLeftRoot>
      <QueryClientProvider client={client}>
        <TooltipProvider><CanvasSpace projectId='p' spaceId='s' readOnly={false} /></TooltipProvider>
      </QueryClientProvider>
    </RightToLeftRoot>,
  );
}

/**
 * The direction at the only element a selector finds, once it is on screen.
 * @param selector - The selector.
 * @returns Its direction.
 */
async function directionOfOnly(selector: string): Promise<string | null> {
  const found = await waitFor(() => {
    const all = document.querySelectorAll(selector);
    expect(all, selector).toHaveLength(1);
    return all[0];
  });
  return directionAt(found);
}

/** Open a mini-tool on the picture. */
const openTool = (toolId: string): void => session().openMiniTool('n1', toolId, { sourceContent: 'n1.png', params: { aspect: 'free', rect: null } });

beforeEach(() => {
  installLayout();
  canvasSessions.clear();
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1600);
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
  vi.spyOn(canvasApi, 'fetchLimits').mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The pane the board is drawn on, and the node's own box on it. */
const BOARD = '.react-flow__pane';
const NODE = '.react-flow__node[data-id="n1"]';

describe('the interface floating on a right-to-left page\'s canvas', () => {
  const NOTE = { id: 'n1', type: 'annotation', position: { x: 0, y: 0 }, data: { content: 'late', name: 'note', replies: [] } } as unknown as Nodes[number];
  const SOUND = { id: 'n1', type: 'audio', position: { x: 0, y: 0 }, data: { content: 'n1.mp3', name: 'take' } } as unknown as Nodes[number];
  const CLIP = { id: 'n1', type: 'video', position: { x: 0, y: 0 }, data: { content: 'n1.mp4', name: 'clip' } } as unknown as Nodes[number];

  const FLOATING: Array<[what: string, selector: string, open: () => void, nodes?: Nodes]> = [
    ['a node\'s name row', '[data-testid="node-header"]', () => {}],
    ['the tools above a clicked node', '[data-testid="node-tools-bar"]', () => clickNode('n1')],
    ['the image generation panel', '[data-testid="generate-exit"]', () => session().openGeneratePanel('n1', 'image')],
    ['the video generation panel', '[data-testid="generate-video-exit"]', () => session().openGeneratePanel('n1', 'video'), [CLIP]],
    ['the audio generation panel', '[data-testid="generate-audio-exit"]', () => session().openGeneratePanel('n1', 'audio'), [SOUND]],
    ['a mini-tool\'s panel', '[data-testid="mini-tool-panel-title"]', () => openTool('image.crop')],
    ['the transcribe panel', '[data-testid="transcribe-panel-title"]', () => session().openTranscribePanel('n1'), [SOUND]],
    ['the empty image panel', '[data-testid="empty-image-exit"]', () => session().openEmptyImagePanel('n1')],
    ['the pose panel', '[data-testid="pose-exit"]', () => session().openPosePanel('n1', { v: 1, w: 64, h: 64, figures: [] })],
    ['the history panel', '[data-testid="node-history-close"]', () => session().openHistoryPanel('n1')],
    ['the task panel', '[data-testid="node-task-panel-title"]', () => session().openTaskPanel('n1', 'running')],
    ['an open sticky', '[data-testid="annotation-sticky"]', () => session().openAnnotationPanel('n1'), [NOTE]],
  ];

  it.each(FLOATING)('%s runs with the page over a board that does not', async (_what, selector, open, nodes) => {
    openSpace(nodes);
    act(open);
    expect({ board: await directionOfOnly(BOARD), node: await directionOfOnly(NODE), interface: await directionOfOnly(selector) })
      .toEqual({ board: 'ltr', node: 'ltr', interface: 'rtl' });
  });

  it('runs the bar of a selection, and the menus it opens, with the page', async () => {
    openSpace([PICTURE, image('n2', 600)]);
    clickNode('n1');
    fireEvent.keyDown(document, { key: 'Control', ctrlKey: true });
    clickNode('n2');
    fireEvent.keyUp(document, { key: 'Control' });
    const arrange = await screen.findByTestId('group-toolbar-arrange');
    fireEvent.keyDown(arrange, { key: 'Enter' });
    expect({
      board: await directionOfOnly(BOARD),
      bar: directionAt(arrange),
      plus: directionAt(screen.getByTestId('selection-add-button')),
      menu: directionAt(await screen.findByRole('menu')),
    }).toEqual({ board: 'ltr', bar: 'rtl', plus: 'rtl', menu: 'rtl' });
  });

  it('runs a node\'s menu with the page', () => {
    openSpace();
    fireEvent.contextMenu(document.querySelector(NODE)!);
    expect(directionAt(screen.getByRole('menu'))).toBe('rtl');
  });
});

describe('the layers over a picture on a right-to-left page', () => {
  // Each is placed by its distance from the picture's left edge.
  it.each([
    ['crop', 'image.crop', '[data-testid="mini-tool-crop-layer"]'],
    ['draw', 'image.inpaint', '[data-testid="mini-tool-draw-layer"]'],
    ['expand', 'image.expand', '[data-testid="mini-tool-expand-source"]'],
  ])('the %s layer runs left to right', async (_what, toolId, selector) => {
    openSpace();
    act(() => openTool(toolId));
    expect(await directionOfOnly(selector)).toBe('ltr');
  });
});
