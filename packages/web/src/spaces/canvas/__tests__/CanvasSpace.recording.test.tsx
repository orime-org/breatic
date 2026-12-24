// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The canvas around an open recording (inner#1697 design §3, §6): what opens
 * it, and what a click elsewhere, undo, a delete and a lost edit right do to
 * it. The panel itself is replaced; its hold is written as it writes it.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@locales/en.json';
import { CANVAS_NODES_KEY, setLocale, type CanvasNodeFields } from '@breatic/shared';

vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({ provider: null, synced: false, hasEverSynced: false, status: 'connecting', writeAccess: 'unknown', authFailedReason: null })),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock('@web/spaces/canvas/record/RecordPanelContainer', () => ({ RecordPanelContainer: () => null }));

import { addNode, nodeDataMap, readNodes, setNodeName, _resetCanvasUndoCacheForTests } from '@web/data/yjs/canvas-space';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { useCanvasStore, useUIStore } from '@web/stores';
import { canvasGraphs } from '@web/stores/canvas-graph';
import { canvasSessions, type CanvasSessionState } from '@web/stores/canvas-session';
import { useSpaceOperationsStore } from '@web/stores/space-operations';

const PID = 'p';
const SID = 's';
const session = (): CanvasSessionState => canvasSessions.of(SID).getState();
const selected = (): string[] => canvasGraphs.of(SID).getState().flowNodes.filter((n) => n.selected).map((n) => n.id);
const element = (id: string): Element => document.querySelector(`.react-flow__node[data-id="${id}"]`)!;
let setMayEdit: (mayEdit: boolean) => void;
/** Show the Space, or hide it as another tab does. */
let show: (shown: boolean) => void;

/**
 * Mount the canvas on an audio node and an image node.
 * @param locked - Whether the audio node is locked.
 */
function mount(locked = false): void {
  for (const [id, type, x] of [['rec', 'audio', 0], ['img', 'image', 600]] as const) {
    addNode(PID, SID, {
      id, type, position: { x, y: 0 },
      data: { name: id, createdAt: 1, createdBy: 'u1', locked: locked && id === 'rec', attachments: [], content: type === 'image' ? 'https://cdn.example.test/a.png' : '' },
    } as CanvasNodeFields);
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (mayEdit: boolean, shown = true): React.JSX.Element => (
    <React.Activity mode={shown ? 'visible' : 'hidden'}>
      <QueryClientProvider client={client}>
        <EditRightProvider value={mayEdit}>
          <CanvasSpace projectId={PID} spaceId={SID} readOnly={!mayEdit} myRole={mayEdit ? 'editor' : 'commenter'} />
        </EditRightProvider>
      </QueryClientProvider>
    </React.Activity>
  );
  const { rerender } = render(tree(true));
  setMayEdit = (mayEdit) => rerender(tree(mayEdit));
  show = (shown) => rerender(tree(true, shown));
}

/**
 * Right-click a node and choose an entry.
 * @param id - The node.
 * @param item - The entry's test id.
 */
function choose(id: string, item: string): void {
  fireEvent.contextMenu(element(id));
  fireEvent.click(screen.getByTestId(item));
}

/** Click the empty canvas: with a marquee on the left button, ReactFlow reads it from a press and release that did not move. */
function clickPane(): void {
  act(() => {
    for (const type of ['pointerdown', 'pointerup']) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
      Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
      document.querySelector('.react-flow__pane')!.dispatchEvent(event);
    }
  });
}

/**
 * Open the recording on the audio node and hold it.
 * @param hold - What it holds.
 */
function recordOnNode(hold: CanvasSessionState['recordingHold']): void {
  choose('rec', 'node-menu-record');
  act(() => {
    session().setRecordingHold(hold);
    useSpaceOperationsStore.getState().register(SID, 'rec');
  });
}

beforeEach(() => {
  setLocale('en');
  useUIStore.setState({ activeRegion: 'space' });
  useSpaceOperationsStore.setState({ operations: {} });
  useCanvasStore.getState().reset();
  vi.spyOn(toast, 'warning');
});
afterEach(() => {
  act(() => session().forceClosePanel());
  _resetCanvasUndoCacheForTests();
  _resetForTests();
  canvasSessions.clear();
  canvasGraphs.clear();
  vi.restoreAllMocks();
});

describe('opening', () => {
  it('opens under an audio node from its menu, empty or not, and selects it', () => {
    mount();
    choose('rec', 'node-menu-record');
    expect([session().panelKind, session().panelHostId]).toEqual(['record', 'rec']);
    expect(selected()).toEqual(['rec']);
    fireEvent.contextMenu(element('img'));
    expect(screen.queryByTestId('node-menu-record')).toBeNull();
  });

  // The host stays the same, so nothing else takes the others out of the selection.
  it.each(['node-menu-record', 'node-menu-transcribe'])('leaves only its node selected when %s replaces a panel already open on it', (item) => {
    mount();
    const data = nodeDataMap(getDoc(docName.canvasSpace(PID, SID)), 'rec');
    act(() => { data?.set('content', 'https://cdn.example.test/a.mp3'); });
    act(() => session().openGeneratePanel('rec', 'audio'));
    act(() => canvasGraphs.of(SID).getState().setFlowNodes((nodes) => nodes.map((n) => ({ ...n, selected: true }))));
    choose('rec', item);
    expect(selected()).toEqual(['rec']);
  });

  it('is refused on a locked node, saying so', () => {
    mount(true);
    choose('rec', 'node-menu-record');
    expect(session().panelKind).toBeNull();
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.gate.locked, expect.anything());
  });
});

describe('clicking elsewhere', () => {
  it('closes the panel while nothing has been recorded', () => {
    mount();
    choose('rec', 'node-menu-record');
    clickPane();
    expect(session().panelKind).toBeNull();
  });

  it.each(['starting', 'unsaved', 'using'] as const)('keeps it without asking while %s, and opens no generation panel', (hold) => {
    mount();
    recordOnNode(hold);
    fireEvent.click(element('img'));
    expect([session().panelKind, session().panelHostId]).toEqual(['record', 'rec']);
    expect(session().recordingAsk).toBeNull();
  });

  it('selects the node again once nothing is held, so the next click elsewhere closes the panel', () => {
    mount();
    recordOnNode('unsaved');
    fireEvent.click(element('img'));
    act(() => session().setRecordingHold('none'));
    expect(selected()).toEqual(['rec']);
    expect(session().panelKind).toBe('record');
    clickPane();
    expect(session().panelKind).toBeNull();
  });
});

describe('what a held recording stops', () => {
  it('leaves the canvas as it is on undo, greys both buttons and says why on a key', () => {
    mount();
    act(() => { setNodeName(PID, SID, 'img', 'renamed'); });
    expect(useCanvasStore.getState().canUndo).toBe(true);
    recordOnNode('unsaved');
    expect(useCanvasStore.getState()).toMatchObject({ canUndo: false, canRedo: false });
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    act(() => useCanvasStore.getState().requestHistoryCommand('undo'));
    expect(nodeDataMap(getDoc(docName.canvasSpace(PID, SID)), 'img')?.get('name')).toBe('renamed');
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.record.held, expect.anything());
  });

  it.each([
    ['the menu', (): void => choose('rec', 'node-menu-delete')],
    ['the Delete key', (): void => { fireEvent.keyDown(document.body, { key: 'Backspace' }); }],
  ])('keeps the node from %s and says to use or discard the recording first', async (_name, remove) => {
    mount();
    recordOnNode('unsaved');
    remove();
    await act(async () => { await Promise.resolve(); });
    expect(readNodes(getDoc(docName.canvasSpace(PID, SID))).map((n) => n.id)).toContain('rec');
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.record.held, expect.anything());
  });

  it.each(['unsaved', 'using'] as const)('says another node is busy on its own account when that one is deleted (%s)', async (hold) => {
    mount();
    recordOnNode(hold);
    act(() => useSpaceOperationsStore.getState().register(SID, 'img'));
    choose('img', 'node-menu-delete');
    await act(async () => { await Promise.resolve(); });
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(en.canvas.gate.handling, expect.anything());
  });

  it('says the recording is on its way into the node once Use was pressed', async () => {
    mount();
    recordOnNode('using');
    fireEvent.keyDown(document.body, { key: 'z', metaKey: true });
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(en.canvas.record.using);
    choose('rec', 'node-menu-delete');
    await act(async () => { await Promise.resolve(); });
    expect(readNodes(getDoc(docName.canvasSpace(PID, SID))).map((n) => n.id)).toContain('rec');
    expect(toast.warning).toHaveBeenCalledTimes(2);
    expect(toast.warning).toHaveBeenLastCalledWith(en.canvas.record.using);
  });

  it.each(['node-menu-generate', 'node-menu-history', 'node-menu-reset-image'])('says so when %s would open another panel then', (item) => {
    mount();
    recordOnNode('using');
    fireEvent.click(element('img'));
    clickPane();
    expect(toast.warning).not.toHaveBeenCalled();
    choose('img', item);
    expect(session().panelHostId).toBe('rec');
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(en.canvas.record.using);
  });

  it.each([
    ['a node pick ends', (): void => { choose('img', 'node-menu-replace'); act(() => session().endPick()); }],
    ['the Space is shown again', (): void => { act(() => show(false)); act(() => show(true)); }],
  ])('leaves the node the user is on selected when %s, until the recording is let go', (_name, leave) => {
    mount();
    recordOnNode('unsaved');
    fireEvent.click(element('img'));
    leave();
    expect(selected()).toEqual(['img']);
    act(() => session().setRecordingHold('none'));
    expect(session().panelKind).toBe('record');
    expect(selected()).toEqual(['rec']);
  });

  it.each(['node-menu-generate', 'node-menu-history', 'node-menu-reset-image'])('changes nothing on %s of another node until the user answers', (item) => {
    mount();
    recordOnNode('unsaved');
    choose('img', item);
    expect(session().recordingAsk).not.toBeNull();
    expect([session().panelKind, selected()]).toEqual(['record', ['rec']]);
    act(() => session().discardRecording());
    expect([session().panelHostId, selected()]).toEqual(['img', ['img']]);
  });

  it('selects nothing for a tool on another node until the user answers', () => {
    mount();
    recordOnNode('unsaved');
    fireEvent.contextMenu(element('img'));
    fireEvent.keyDown(screen.getByTestId('node-menu-tools'), { key: 'ArrowRight' });
    fireEvent.click(screen.getByTestId('node-menu-tool-image.rotate'));
    expect(session().recordingAsk).not.toBeNull();
    expect([session().panelKind, selected()]).toEqual(['record', ['rec']]);
    act(() => session().discardRecording());
    expect([session().panelHostId, selected()]).toEqual(['img', ['img']]);
  });

  it('is let go without asking when a collaborator deletes its node', () => {
    mount();
    recordOnNode('unsaved');
    const doc = getDoc(docName.canvasSpace(PID, SID));
    act(() => doc.transact(() => { doc.getMap(CANVAS_NODES_KEY).delete('rec'); }, 'remote'));
    expect(session().panelKind).toBeNull();
    expect(session().recordingAsk).toBeNull();
  });

  it('is let go without asking when the right to edit is lost', () => {
    mount();
    recordOnNode('unsaved');
    act(() => setMayEdit(false));
    expect(session().panelKind).toBeNull();
    expect(session().recordingAsk).toBeNull();
  });
});
