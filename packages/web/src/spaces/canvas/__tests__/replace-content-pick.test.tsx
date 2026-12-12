// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Replace on the canvas (inner#2329, design 5.1, 6.2 and 7.1-7.4): the node menu
 * starts a pick on the node, only nodes it can take content from can be clicked,
 * a click hands the replacement over, and the pick ends when its node is deleted
 * or the user can no longer edit.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { toast } from 'sonner';
import en from '@locales/en.json';
import { writePlainTextIntoBody } from '@breatic/shared/canvas/text-body';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { clickNode, image, mockSpace, renderSpace, type Nodes } from '@web/spaces/canvas/__tests__/canvas-harness';
import { canvasSessions } from '@web/stores/canvas-session';

vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/canvas-space')>();
  return { ...actual, useCanvasSpace: vi.fn() };
});

vi.mock('@web/spaces/canvas/replace-content/replace-node-content', () => ({
  replaceNodeContent: vi.fn(() => Promise.resolve()),
}));

vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>();
  return {
    ...actual,
    toast: Object.assign(vi.fn(), {
      ...actual.toast,
      warning: vi.fn(),
      error: vi.fn(),
      success: vi.fn(),
      info: vi.fn(),
    }),
  };
});

import { replaceNodeContent } from '@web/spaces/canvas/replace-content/replace-node-content';

const mockUseCanvasSpace = vi.mocked(canvasSpace.useCanvasSpace);

/**
 * The classes a node element carries.
 * @param id - The node id.
 * @returns Its class attribute.
 */
function cls(id: string): string {
  return document.querySelector(`.react-flow__node[data-id="${id}"]`)?.className ?? '';
}

/**
 * Right-click a node to open its menu.
 * @param id - The node id.
 */
function openMenu(id: string): void {
  act(() => {
    fireEvent.contextMenu(document.querySelector(`.react-flow__node[data-id="${id}"]`)!);
  });
}

const BOARD: Nodes = [
  image('a', 0),
  image('b', 300),
  image('same', 600, { content: 'a.png' }),
  image('empty', 900, { content: '' }),
  { id: 'v', type: 'video', position: { x: 1200, y: 0 }, data: { content: 'v.mp4', handling: false } } as Nodes[number],
];

beforeEach(() => {
  vi.restoreAllMocks();
  mockUseCanvasSpace.mockReset();
  vi.mocked(replaceNodeContent).mockClear();
  vi.mocked(toast.warning).mockClear();
  canvasSessions.of('s').setState({ panelHostId: null, panelKind: null, pickSession: null });
});

afterEach(() => {
  _resetForTests();
});

describe('the Replace menu item', () => {
  it('starts a Replace pick on the node', () => {
    mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD));
    renderSpace();

    openMenu('a');
    act(() => {
      fireEvent.click(screen.getByTestId('node-menu-replace'));
    });

    expect(canvasSessions.of('s').getState().pickSession).toEqual({ nodeId: 'a', purpose: 'replaceContent' });
    expect(screen.getByText(en.canvas.replaceContent.pickBanner)).toBeInTheDocument();
  });

  it('starts a Replace pick on a node with a task still running', () => {
    mockUseCanvasSpace.mockReturnValue(mockSpace([image('a', 0, { handling: true }), ...BOARD.slice(1)]));
    renderSpace();

    openMenu('a');
    act(() => {
      fireEvent.click(screen.getByTestId('node-menu-replace'));
    });

    expect(canvasSessions.of('s').getState().pickSession).toEqual({ nodeId: 'a', purpose: 'replaceContent' });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('warns and starts nothing on a locked node', () => {
    mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD));
    vi.spyOn(canvasSpace, 'isNodeLocked').mockImplementation((_p, _s, id) => id === 'a');
    renderSpace();

    openMenu('a');
    act(() => {
      fireEvent.click(screen.getByTestId('node-menu-replace'));
    });

    expect(canvasSessions.of('s').getState().pickSession).toBeNull();
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.gate.locked, expect.anything());
  });
});

describe('a Replace pick', () => {
  /** Mount the board with a Replace pick running on `a`. */
  function pickOnA(): () => void {
    mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD));
    const rerender = renderSpace();
    act(() => canvasSessions.of('s').getState().startReplaceContentPick('a'));
    return rerender;
  }

  it('lights only nodes of the same type holding other content', () => {
    pickOnA();

    expect(cls('b')).toContain('canvas-pick-selectable');
    for (const id of ['a', 'same', 'empty', 'v']) {
      expect(cls(id)).toContain('canvas-pick-dimmed');
      expect(cls(id)).not.toContain('canvas-pick-selectable');
    }
  });

  it('hands a click on a lit node to the replacement and ends the pick', () => {
    pickOnA();

    clickNode('b');

    expect(replaceNodeContent).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p', spaceId: 's', targetId: 'a', sourceId: 'b', onRecorded: expect.any(Function) }),
    );
    expect(canvasSessions.of('s').getState().pickSession).toBeNull();
  });

  it('shows the node being replaced until its replacement settles', async () => {
    let settle!: () => void;
    vi.mocked(replaceNodeContent).mockReturnValueOnce(new Promise<void>((resolve) => { settle = resolve; }));
    pickOnA();

    clickNode('b');

    const row = screen.getByTestId('node-replacing');
    expect(row).toHaveTextContent(en.canvas.replaceContent.pending);
    expect(document.querySelector('.react-flow__node[data-id="a"]')).toContainElement(row);
    await act(async () => {
      settle();
    });
    expect(screen.queryByTestId('node-replacing')).toBeNull();
  });

  it('ignores a click on a dimmed node and keeps picking', () => {
    pickOnA();

    clickNode('same');
    clickNode('v');

    expect(replaceNodeContent).not.toHaveBeenCalled();
    expect(canvasSessions.of('s').getState().pickSession).toEqual({ nodeId: 'a', purpose: 'replaceContent' });
  });

  it('warns and ends the pick when its node was locked meanwhile', () => {
    pickOnA();
    vi.spyOn(canvasSpace, 'isNodeLocked').mockImplementation((_p, _s, id) => id === 'a');

    clickNode('b');

    expect(replaceNodeContent).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.gate.locked, expect.anything());
    expect(canvasSessions.of('s').getState().pickSession).toBeNull();
  });

  it('lights a text node by the words of its body', () => {
    for (const [id, words] of [['ta', 'old'], ['tb', 'new'], ['tsame', 'old'], ['tempty', '']] as const) {
      canvasSpace.addNode('p', 's', {
        id,
        type: 'text',
        position: { x: 0, y: 0 },
        data: { name: id, createdAt: 1, createdBy: 'u', locked: false, attachments: [] },
      });
      if (words !== '') {
        const doc = getDoc(docName.canvasSpace('p', 's'));
        doc.transact(() => writePlainTextIntoBody(canvasSpace.getTextBody('p', 's', id)!, words));
      }
    }
    const text = (id: string, x: number): Nodes[number] =>
      ({ id, type: 'text', position: { x, y: 0 }, data: { handling: false } }) as Nodes[number];
    mockUseCanvasSpace.mockReturnValue(mockSpace([text('ta', 0), text('tb', 300), text('tsame', 600), text('tempty', 900)]));
    renderSpace();
    act(() => canvasSessions.of('s').getState().startReplaceContentPick('ta'));

    expect(cls('tb')).toContain('canvas-pick-selectable');
    expect(cls('tsame')).toContain('canvas-pick-dimmed');
    expect(cls('tempty')).toContain('canvas-pick-dimmed');
  });
});

describe('a pick whose node goes away (design 7.3)', () => {
  it('ends and says so when a collaborator deleted the node', () => {
    const rerender = (() => {
      mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD));
      return renderSpace();
    })();
    act(() => canvasSessions.of('s').getState().startReplaceContentPick('a'));
    mockUseCanvasSpace.mockReturnValue({
      ...mockSpace(BOARD.filter((n) => n.id !== 'a')),
      deletedByPeer: (id: string) => id === 'a',
    });
    rerender();

    expect(canvasSessions.of('s').getState().pickSession).toBeNull();
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.panel.hostDeletedByPeer, expect.anything());
  });

  it('ends without a message when this user deleted the node', () => {
    mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD));
    const rerender = renderSpace();
    act(() => canvasSessions.of('s').getState().startReplaceContentPick('a'));
    mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD.filter((n) => n.id !== 'a')));
    rerender();

    expect(canvasSessions.of('s').getState().pickSession).toBeNull();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('ends any pick, not only Replace, when the user becomes read-only', () => {
    let readOnly = false;
    mockUseCanvasSpace.mockReturnValue(mockSpace(BOARD));
    const rerender = renderSpace(() => readOnly);
    act(() => canvasSessions.of('s').getState().startReferencePick('a'));
    readOnly = true;
    rerender();

    expect(canvasSessions.of('s').getState().pickSession).toBeNull();
  });
});
