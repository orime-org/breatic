// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import * as Y from 'yjs';
import type { CanvasProposal, ModelCatalog, ModelEntry } from '@breatic/shared';

import type { ContentNodeView } from '@web/data/yjs/node-view';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { readShots } from '@web/data/yjs/node-storyboard';
import { _resetForTests, destroyDoc, docName, getDoc } from '@web/data/yjs/manager';
import { bodyToPlainText } from '@breatic/shared/canvas/text-body';
import { useCurrentUserStore } from '@web/stores/current-user';
import { groupBackgroundFor } from '@web/spaces/canvas/group-background';
import { GUIDE_STEP_PX, LAYER_STEP_PX, ROW_GAP_PX, occupiedRects, planFlowLayout } from '@web/spaces/canvas/lib/place-flow';
import { textNodeHeight } from '@web/spaces/canvas/text-body-box';
import { EMPTY_NODE_SIZE, GROUP_PADDING, groupRectForMembers, mediaNodeHeight, type Rect } from '@web/spaces/canvas/group-geometry';
import { createEmptyNode, createGroupNode, type CreatableNodeType } from '@web/spaces/canvas/node-factory';
import { writeProposalPrompt, type ProposalMention } from '@web/spaces/canvas/generate/proposal-prompt';
import { wireParams } from '@web/spaces/canvas/generate/stand-in';
import { ApiException } from '@web/data/api/types';
import { COUNTS_COLUMN_FLOW_DEPTH, COUNTS_COLUMN_FLOW_REACH } from '@web/spaces/canvas/overlay-scale';
import { useNodeCreation, type ExistingNode, type NodeCreation, type PlacedProposal } from '@web/spaces/canvas/use-node-creation';
import { CLIPBOARD_VERSION, type ClipboardNode, type ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import { toast } from '@web/lib/toast';
import { canvasApi } from '@web/data/api/canvas';
import en from '@locales/en.json';

/**
 * Places a proposal and hands back what it placed. These cases run with no
 * size known, where the size cap lets every write in (inner#1790).
 * @param creation - The hook's result.
 * @param args - What `placeProposalAt` takes.
 * @returns What it placed.
 * @throws {Error} When the size cap refused the proposal.
 */
function placeOk(creation: NodeCreation, ...args: Parameters<NodeCreation['placeProposalAt']>): PlacedProposal {
  const placed = creation.placeProposalAt(...args);
  if ('ok' in placed) throw new Error(`placeProposalAt was refused: ${placed.reason}`);
  return placed;
}

vi.mock('@web/lib/toast', () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));


/**
 * A clipboard payload of the given nodes, every one picked.
 * @param nodes - Its nodes.
 * @returns The payload.
 */
function payloadOf(nodes: ClipboardNode[]): ClipboardPayload {
  return { version: CLIPBOARD_VERSION, picked: nodes.map((n) => n.id), nodes, edges: [] };
}

describe('useNodeCreation', () => {
  beforeEach(() => {
    // The paste case below writes into a REAL canvas document, and documents
    // are cached per name across every test file in this process.
    _resetForTests();
    // The Space is open, as it is while its canvas is on screen.
    getDoc(docName.canvasSpace('p1', 's1'));
    useCurrentUserStore.getState().setUser({
      id: 'u-9',
      name: 'Ada',
      email: 'ada@example.com',
      personalStudio: null,
      membershipTier: 'base',
    });
  });

  it('createNodeAt writes an empty node of the type/position via addNode and returns its id', () => {
    const addNode = vi
      .spyOn(canvasSpace, 'addNode')
      .mockImplementation(() => ({ ok: true }));
    const { result } = renderHook(() => useNodeCreation('p1', 's1'));

    const id = result.current.createNodeAt('image', { x: 100, y: 200 });

    expect(addNode).toHaveBeenCalledTimes(1);
    const [projectId, spaceId, node] = addNode.mock.calls[0];
    expect(projectId).toBe('p1');
    expect(spaceId).toBe('s1');
    expect(node.id).toBe(id);
    expect(node.type).toBe('image');
    // The node is CENTRED on the given point (top-left = point − 288/2, 194/2).
    expect(node.position).toEqual({ x: 100 - 144, y: 200 - 97 });
    expect(node.data.name).toBe('Image');
    expect(node.data.createdBy).toBe('u-9');
    addNode.mockRestore();
  });

  it('pasteTextAt writes a text node whose BODY carries the pasted text', () => {
    // Call-through spy, deliberately: the pasted words travel as a plain
    // `content` string but LAND in the node's shared body — `addNode` drops
    // the plain field on the way. A mocked `addNode` can therefore only ever
    // see the field that gets thrown away, and a test asserting it stays
    // green with the handover broken (round-4, proved by mutation).
    const addNode = vi.spyOn(canvasSpace, 'addNode');
    const { result } = renderHook(() => useNodeCreation('p1', 's1'));

    const id = result.current.pasteTextAt('hello world', { x: 5, y: 6 });

    expect(addNode).toHaveBeenCalledTimes(1);
    const [, , node] = addNode.mock.calls[0];
    expect(node.id).toBe(id);
    expect(node.type).toBe('text');
    // Centred on the point (top-left = point − empty-node half-size).
    expect(node.position).toEqual({ x: 5 - 144, y: 6 - 97 });
    expect(node.data.createdBy).toBe('u-9');
    // What the user pasted is what the DOCUMENT says — read back through the
    // body, the only place the words live.
    const body = canvasSpace.getTextBody('p1', 's1', id);
    expect(body).not.toBeNull();
    expect(bodyToPlainText(body as Y.XmlFragment)).toBe('hello world');
    addNode.mockRestore();
  });

  it('createUploadNodeAt writes a media node and reports where it put it', () => {
    const addNode = vi
      .spyOn(canvasSpace, 'addNode')
      .mockImplementation(() => ({ ok: true }));
    const { result } = renderHook(() => useNodeCreation('p1', 's1'));

    const created = result.current.createUploadNodeAt('image', { x: 7, y: 8 });

    expect(addNode).toHaveBeenCalledTimes(1);
    const [, , node] = addNode.mock.calls[0];
    expect(node.id).toBe(created.id);
    expect(node.type).toBe('image');
    // Centred on the point (top-left = point − empty-node half-size).
    expect(node.position).toEqual({ x: 7 - 144, y: 8 - 97 });
    // The top-left it reports is the one it wrote. A batch that becomes a
    // Group reads its members' positions from here, so there is one answer to
    // "where is node i" and the Group cannot be framed around a second one.
    expect(created.position).toEqual(node.position);
    // A node is created carrying no tasks: how it looks while one runs comes
    // from the counts the server writes (#186 §3.3).
    expect(node.data.createdBy).toBe('u-9');
    expect(node.data.taskCounts).toBeUndefined();
    addNode.mockRestore();
  });

  it('pastePayload clones clipboard nodes (offset + fresh ids + carried content) and returns their ids', async () => {
    // The text's history is registered with the server first.
    const paste = vi.spyOn(canvasApi, 'paste').mockResolvedValue({ map: {}, media: {} });
    const { result } = renderHook(() => useNodeCreation('p1', 's1'));

    const ids = await result.current.pastePayload(
      payloadOf([
        { id: 'a', type: 'image', position: { x: 10, y: 20 }, data: { name: 'Hero', content: 'a.png' } },
        { id: 'b', type: 'text', position: { x: 30, y: 40 }, data: { content: 'note' } },
      ]),
      { dx: 24, dy: 24 },
    );

    expect(ids).toHaveLength(2);
    const nodes = canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1')));
    const first = nodes.find((n) => n.id === ids?.[0]);
    expect(first?.type).toBe('image');
    expect(first?.position).toEqual({ x: 34, y: 44 });
    const data = first?.data as unknown as Record<string, unknown>;
    expect(data.content).toBe('a.png');
    // A pasted top-level clone is a root → COPY- prefixed (R2-C).
    expect(data.name).toBe('COPY-Hero');
    expect(canvasSpace.nodeDataMap(getDoc(docName.canvasSpace('p1', 's1')), ids?.[0] ?? '')?.get('createdBy')).toBe('u-9');
    paste.mockRestore();
  });

  // A document block holds only an address (inner#1537 §5.4): the numbers and
  // the cover come from the target studio's ledger, as the server answers them.
  it('pastePayload fills the media fields a copy lacks from the answer, keeping what it carries', async () => {
    const stored = 'https://resource.example/video/2026-11-09/1_a.mp4';
    const filed = 'https://resource.example/video/2026-11-09/2_b.mp4';
    const cover = 'https://resource.example/video/2026-11-09/2_b_cover.png';
    const paste = vi.spyOn(canvasApi, 'paste').mockResolvedValue({
      map: { [stored]: filed },
      media: { [filed]: { coverUrl: cover, width: 640, height: 360, duration: 4.5, mimeType: 'video/mp4', size: 4096 } },
    });
    const { result } = renderHook(() => useNodeCreation('p1', 's1'));

    const ids = await result.current.pastePayload(
      payloadOf([
        { id: 'a', type: 'video', position: { x: 0, y: 0 }, data: { name: 'clip', content: stored }, original: true },
        { id: 'b', type: 'video', position: { x: 400, y: 0 }, data: { name: 'kept', content: stored, mediaWidth: 100 }, original: true },
      ]),
      { dx: 0, dy: 0 },
    );

    const doc = getDoc(docName.canvasSpace('p1', 's1'));
    const [first, second] = (ids ?? []).map((id) => canvasSpace.nodeDataMap(doc, id)?.toJSON() as Record<string, unknown>);
    expect(first).toMatchObject({ content: filed, coverUrl: cover, mediaWidth: 640, mediaHeight: 360, duration: 4.5, mimeType: 'video/mp4', size: 4096 });
    expect(second).toMatchObject({ content: filed, mediaWidth: 100, mediaHeight: 360 });
    paste.mockRestore();
  });

  // The Space's tab hidden while the server answers: the document is still
  // open, so the copies land in it (React runs effect cleanups on a hidden
  // Activity). A closed Space's document is gone and nothing is written.
  describe('a paste whose answer comes back after the Space left the screen', () => {
    /**
     * Start a paste whose server answer is held until `release` is called.
     * @returns The pending paste, the hook's unmount, and the release.
     */
    const pendingPaste = (): {
      done: Promise<string[] | null>;
      unmount: () => void;
      release: () => void;
    } => {
      let release = (): void => undefined;
      vi.spyOn(canvasApi, 'paste').mockReturnValue(
        new Promise((resolve) => {
          release = () => resolve({ map: {}, media: {} });
        }),
      );
      const { result, unmount } = renderHook(() => useNodeCreation('p1', 's1'));
      // A picture with content has a history row, so the paste waits on the server.
      const done = result.current.pastePayload(
        payloadOf([{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: { content: 'a.png' } }]),
        { dx: 0, dy: 0 },
      );
      return { done, unmount, release: () => release() };
    };

    it('writes the copies into a Space that is only hidden', async () => {
      const { done, unmount, release } = pendingPaste();
      unmount();
      release();
      const ids = await done;
      expect(ids).toHaveLength(1);
      expect(canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1'))).map((n) => n.id)).toEqual(ids);
      vi.restoreAllMocks();
    });

    it('puts a copy of a lone member at the top level when its Group was deleted meanwhile', async () => {
      canvasSpace.addNode('p1', 's1', {
        id: 'g',
        type: 'group',
        position: { x: 1000, y: 1000 },
        data: { name: 'G', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [], width: 600, height: 400 },
      });
      let release = (): void => undefined;
      vi.spyOn(canvasApi, 'paste').mockReturnValue(
        new Promise((resolve) => {
          release = () => resolve({ map: {}, media: {} });
        }),
      );
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      // The member sits at (1040, 1040) on the canvas, (40, 40) inside the Group.
      const done = result.current.pastePayload(
        payloadOf([
          { id: 'm', type: 'image', parentId: 'g', position: { x: 1040, y: 1040 }, data: { content: 'a.png' } },
        ]),
        { dx: 24, dy: 24 },
        { externalParentAbs: new Map([['g', { x: 1000, y: 1000 }]]) },
      );
      canvasSpace.removeNode('p1', 's1', 'g');
      release();
      const [id] = (await done) ?? [];
      const copy = canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1'))).find((n) => n.id === id);
      expect(copy?.parentId).toBeUndefined();
      expect(copy?.position).toEqual({ x: 1064, y: 1064 });
      vi.restoreAllMocks();
    });

    it('puts a copy of a lone member at the top level when its Group was locked meanwhile', async () => {
      canvasSpace.addNode('p1', 's1', {
        id: 'g',
        type: 'group',
        position: { x: 1000, y: 1000 },
        data: { name: 'G', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [], width: 600, height: 400 },
      });
      let release = (): void => undefined;
      vi.spyOn(canvasApi, 'paste').mockReturnValue(
        new Promise((resolve) => {
          release = () => resolve({ map: {}, media: {} });
        }),
      );
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      const done = result.current.pastePayload(
        payloadOf([
          { id: 'm', type: 'image', parentId: 'g', position: { x: 1040, y: 1040 }, data: { content: 'a.png' } },
        ]),
        { dx: 24, dy: 24 },
        { externalParentAbs: new Map([['g', { x: 1000, y: 1000 }]]) },
      );
      canvasSpace.setNodeLocked('p1', 's1', 'g', true);
      release();
      const [id] = (await done) ?? [];
      const copy = canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1'))).find((n) => n.id === id);
      expect(copy?.parentId).toBeUndefined();
      expect(copy?.position).toEqual({ x: 1064, y: 1064 });
      vi.restoreAllMocks();
    });

    it('keeps a copy of a lone member in its Group at the place the Group moved to', async () => {
      canvasSpace.addNode('p1', 's1', {
        id: 'g',
        type: 'group',
        position: { x: 1000, y: 1000 },
        data: { name: 'G', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [], width: 600, height: 400 },
      });
      // Something already sits where the copy lands once the Group is at
      // (1500, 1000): (1500 + 64, 1000 + 64).
      canvasSpace.addNode('p1', 's1', {
        id: 'there',
        type: 'image',
        position: { x: 1564, y: 1064 },
        data: { name: 'T', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [] },
      });
      let release = (): void => undefined;
      vi.spyOn(canvasApi, 'paste').mockReturnValue(
        new Promise((resolve) => {
          release = () => resolve({ map: {}, media: {} });
        }),
      );
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      const done = result.current.pastePayload(
        payloadOf([
          { id: 'm', type: 'image', parentId: 'g', position: { x: 1040, y: 1040 }, data: { content: 'a.png' } },
        ]),
        { dx: 24, dy: 24 },
        { externalParentAbs: new Map([['g', { x: 1000, y: 1000 }]]) },
      );
      canvasSpace.setNodePosition('p1', 's1', 'g', { x: 1500, y: 1000 }, null);
      release();
      const [id] = (await done) ?? [];
      const copy = canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1'))).find((n) => n.id === id);
      expect(copy?.parentId).toBe('g');
      // Stepped once past the node already on that spot.
      expect(copy?.position).toEqual({ x: 88, y: 88 });
      vi.restoreAllMocks();
    });

    it('writes nothing into a Space that was closed', async () => {
      const { done, release } = pendingPaste();
      destroyDoc(docName.canvasSpace('p1', 's1'));
      release();
      expect(await done).toBeNull();
      expect(canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1')))).toHaveLength(0);
      vi.restoreAllMocks();
    });
  });

  // Every paste steps past nodes already on its spot (inner#1235 A20). Read
  // through the real document: the step comes from what the document holds,
  // so a mocked `addNode` would leave nothing for the next paste to step past.
  describe('a paste onto a taken spot', () => {
    /**
     * Where each node in the canvas document sits, by id.
     * @param ids - The nodes to look up.
     * @returns Their stored positions, in order.
     */
    const placed = (ids: readonly string[]): { x: number; y: number }[] => {
      const nodes = canvasSpace.readNodes(getDoc(docName.canvasSpace('p1', 's1')));
      return ids.map((id) => {
        const found = nodes.find((node) => node.id === id);
        if (found === undefined) throw new Error(`no node ${id}`);
        return found.position;
      });
    };

    it('steps a second paste of the same text down and right by one step', () => {
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      const first = result.current.pasteTextAt('a', { x: 500, y: 500 });
      const second = result.current.pasteTextAt('a', { x: 500, y: 500 });
      expect(placed([first, second])).toEqual([
        { x: 356, y: 403 },
        { x: 380, y: 427 },
      ]);
    });

    it('steps a staggered pair whose box corner is free but one of whose nodes lands on a taken spot', async () => {
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      // The pair's bounding box starts at (0, 0), where neither node sits.
      const pair = payloadOf([
        { id: 'a', type: 'image', position: { x: 0, y: 300 }, data: {} },
        { id: 'b', type: 'image', position: { x: 400, y: 0 }, data: {} },
      ]);
      await result.current.pastePayload(pair, { dx: 0, dy: 0 });
      // Moved by (400, -300) the box corner (400, -300) is free and so is the
      // second node's spot, but the first node lands on the first copy's
      // second node at (400, 0).
      const again = await result.current.pastePayload(pair, { dx: 400, dy: -300 });
      expect(placed(again ?? [])).toEqual([
        { x: 424, y: 24 },
        { x: 824, y: -276 },
      ]);
    });

    it('measures a Group member where it is painted, not where it is stored', async () => {
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      canvasSpace.addNode('p1', 's1', {
        id: 'g',
        type: 'group',
        position: { x: 1000, y: 1000 },
        data: { name: 'G', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [], width: 600, height: 400 },
      });
      canvasSpace.addNode('p1', 's1', {
        id: 'm',
        type: 'image',
        parentId: 'g',
        position: { x: 40, y: 40 },
        data: { name: 'M', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [] },
      });
      const [pasted] = (await result.current.pastePayload(
        payloadOf([{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }]),
        { dx: 1040, dy: 1040 },
      )) ?? [];
      expect(placed([pasted as string])).toEqual([{ x: 1064, y: 1064 }]);
    });

    it('steps a pasted Group when only one of its members would land on a taken spot', async () => {
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      canvasSpace.addNode('p1', 's1', {
        id: 'there',
        type: 'image',
        position: { x: 624, y: 624 },
        data: { name: 'T', createdAt: 0, createdBy: 'u-9', locked: false, attachments: [] },
      });
      // Clipboard positions are absolute, members included: shifted by 24 the
      // Group's corner (524, 524) is free, its member lands on (624, 624).
      const [group] = (await result.current.pastePayload(
        payloadOf([
          { id: 'g', type: 'group', position: { x: 500, y: 500 }, width: 600, height: 400, data: { width: 600, height: 400 } },
          { id: 'm', type: 'image', parentId: 'g', position: { x: 600, y: 600 }, data: {} },
        ]),
        { dx: 24, dy: 24 },
      )) ?? [];
      expect(placed([group as string])).toEqual([{ x: 548, y: 548 }]);
    });

    it('leaves a paste on a free spot where it was asked to go', async () => {
      const { result } = renderHook(() => useNodeCreation('p1', 's1'));
      const [pasted] = (await result.current.pastePayload(
        payloadOf([{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }]),
        { dx: 24, dy: 24 },
      )) ?? [];
      expect(placed([pasted as string])).toEqual([{ x: 24, y: 24 }]);
    });
  });

  // Read back through the real document rather than a mocked `addNode`: the
  // mode, the model and the wiring are written by later calls, so a test that
  // only watched the create call would see none of them and stay green with
  // the group placed unconfigured and unwired.
  describe('placeProposalAt', () => {
    /**
     * The view of a placed node, narrowed to the content kind it must be.
     * @param nodes - Everything the document holds.
     * @param id - The node to find.
     * @returns Its content view.
     */
    const contentAt = (
      nodes: ReadonlyArray<canvasSpace.CanvasNodeView>,
      id: string | undefined,
    ): ContentNodeView => {
      const found = nodes.find((n) => n.id === id);
      if (!found || found.type === 'annotation' || found.type === 'group') {
        throw new Error(`no content node placed at ${String(id)}`);
      }
      return found.data;
    };

    /** An accepted proposal: an empty node feeding one generation node. */
    const PAIR: CanvasProposal = {
      nodes: [
        { role: 'source', type: 'image', name: 'Your product photo' },
        {
          role: 'generate',
          type: 'image',
          name: 'On white',
          mode: 'i2i',
          model: 'some-model',
          takesPrompt: true,
          params: { ratio: '1:1' },
          prompt: [{ text: 'white ground' }],
        },
      ],
      edges: [{ fromIndex: 0, toIndex: 1 }],
      modelNote: '',
      rationale: '',
      groupName: 'On a white ground',
    };

    it('places what feeds the generation to its left, wired the way it was proposed', () => {
      const { result } = renderHook(() => useNodeCreation('p-prop', 's-prop'));

      const { nodeIds: ids } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      const { nodes, edges } = canvasSpace.readCanvasGraph('p-prop', 's-prop');
      expect(ids).toHaveLength(2);
      expect(contentAt(nodes, ids[0]).name).toBe('Your product photo');
      expect(contentAt(nodes, ids[1]).name).toBe('On white');
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const source = byId.get(ids[0]!)!;
      const generate = byId.get(ids[1]!)!;
      // One row, stepping right: same y, and the second sits a step along.
      expect(source.position.y).toBe(generate.position.y);
      expect(generate.position.x - source.position.x).toBe(360);
      expect(edges).toHaveLength(1);
      expect(edges[0]).toMatchObject({ source: ids[0], target: ids[1] });
    });

    it('leaves the count a picture, video or sound-effect generation asks for on its node, and none on a speech one', () => {
      const counted: CanvasProposal = {
        nodes: [
          { role: 'generate', type: 'image', name: 'Four looks', mode: 't2i', model: 'some-model', takesPrompt: true, params: {}, prompt: [{ text: 'a cat' }], outputCount: 4 },
          { role: 'generate', type: 'video', name: 'Two clips', mode: 't2v', model: 'some-video', takesPrompt: true, params: {}, prompt: [{ text: 'a cat' }], outputCount: 2 },
          { role: 'generate', type: 'audio', name: 'A voice', mode: 'tts', model: 'some-voice', takesPrompt: true, params: {}, prompt: [{ text: 'hello' }], outputCount: 2 },
          { role: 'generate', type: 'audio', name: 'Two rains', mode: 'sfx', model: 'some-sfx', takesPrompt: true, params: {}, prompt: [{ text: 'rain' }], outputCount: 2 },
        ],
        edges: [],
        modelNote: '',
        rationale: '',
        groupName: 'Counted',
      };
      const catalog = {
        image: [], video: [],
        audio: [{ name: 'some-sfx', modality: 'audio', mode: 'sfx', params: {} }],
        tts: [{ name: 'some-voice', modality: 'tts', mode: 'tts', params: {} }],
        three_d: [], total: 2, credit_multiplier: 1,
      } as unknown as ModelCatalog;
      const { result } = renderHook(() => useNodeCreation('p-count', 's-count', catalog));

      const { nodeIds: ids } = placeOk(result.current, counted, { x: 0, y: 0 }, []);

      const nodesMap = getDoc(docName.canvasSpace('p-count', 's-count')).getMap<Y.Map<unknown>>('nodesMap');
      const dataOf = (id: string | undefined): Y.Map<unknown> => nodesMap.get(id ?? '')?.get('data') as Y.Map<unknown>;
      expect(dataOf(ids[0]).get('outputCount')).toBe(4);
      expect(dataOf(ids[1]).get('outputCount')).toBe(2);
      expect(dataOf(ids[2]).has('outputCount')).toBe(false);
      expect(dataOf(ids[3]).get('outputCount')).toBe(2);
    });

    it('fills in the mode, model and parameters the proposal chose', () => {
      const { result } = renderHook(() => useNodeCreation('p-cfg', 's-cfg'));

      const { nodeIds: ids } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      const { nodes } = canvasSpace.readCanvasGraph('p-cfg', 's-cfg');
      const generate = contentAt(nodes, ids[1]);
      expect(generate.mode).toBe('i2i');
      expect(generate.model).toBe('some-model');
      expect(generate.paramsByModel).toEqual({ 'some-model': { ratio: '1:1' } });
    });

    describe('a dialogue the Agent proposes on Gemini speech', () => {
      /** Gemini's speech model: one voice, or a dialogue whose speakers replace it. */
      const GEMINI_TTS = {
        name: 'gemini-3.8-flash-text-to-speech',
        modality: 'audio',
        mode: 'tts',
        params: {
          speakers: {
            fill: 'panel',
            type: 'items',
            default: null,
            min_items: 2,
            max_items: 2,
            replaces: 'voice_id',
            fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
          },
          voice_id: { fill: 'remote', remote_source: 'voices', default: 'Kore' },
        },
      } as unknown as ModelEntry;
      const SPEAKERS = [
        { speaker: 'Ava', voice: 'Kore' },
        { speaker: 'Leo', voice: 'Puck' },
      ];
      const DIALOGUE: CanvasProposal = {
        nodes: [
          {
            role: 'generate',
            type: 'audio',
            name: 'Dialogue',
            mode: 'tts',
            model: GEMINI_TTS.name,
            takesPrompt: true,
            params: { speakers: SPEAKERS },
            prompt: [{ text: 'Ava: hi\nLeo: hello' }],
          },
        ],
        edges: [],
        rationale: '',
        groupName: 'Dialogue',
      };

      it('lands the node on the dialogue side, so the speakers are what gets sent', () => {
        const catalog = {
          image: [], video: [], audio: [], tts: [GEMINI_TTS], three_d: [], total: 1, credit_multiplier: 1,
        } as unknown as ModelCatalog;
        const { result } = renderHook(() => useNodeCreation('p-duo', 's-duo', catalog));

        const { nodeIds: ids } = placeOk(result.current, DIALOGUE, { x: 0, y: 0 }, []);

        const { nodes } = canvasSpace.readCanvasGraph('p-duo', 's-duo');
        const record = contentAt(nodes, ids[0]).paramsByModel?.[GEMINI_TTS.name] ?? {};
        const sent = wireParams(GEMINI_TTS, record);
        expect(sent).toHaveProperty('speakers', SPEAKERS);
        expect(sent).not.toHaveProperty('voice_id');
      });

      it('lands an older proposal naming the retired model on its replacement, still a dialogue (#1521)', () => {
        const catalog = {
          image: [], video: [], audio: [], tts: [GEMINI_TTS], three_d: [], total: 1, credit_multiplier: 1,
        } as unknown as ModelCatalog;
        const older: CanvasProposal = { ...DIALOGUE, nodes: [{ ...DIALOGUE.nodes[0]!, model: 'gemini-3.1-flash-text-to-speech' }] } as CanvasProposal;
        const { result } = renderHook(() => useNodeCreation('p-old', 's-old', catalog));

        const { nodeIds: ids } = placeOk(result.current, older, { x: 0, y: 0 }, []);

        const { nodes } = canvasSpace.readCanvasGraph('p-old', 's-old');
        const content = contentAt(nodes, ids[0]);
        expect(content.model).toBe(GEMINI_TTS.name);
        const sent = wireParams(GEMINI_TTS, content.paramsByModel?.[GEMINI_TTS.name] ?? {});
        expect(sent).toHaveProperty('speakers', SPEAKERS);
        expect(sent).not.toHaveProperty('voice_id');
      });

      it.each([
        ['as they are', ['hi', 'hello']],
        ['without the name they start with, as the editor has them', [`${SPEAKERS[0]!.speaker}: hi`, `${SPEAKERS[1]!.speaker}\uFF1A hello`]],
      ])('lands proposed lines as one paragraph each, carrying its speaker, %s (inner#1825)', (_how, [first, second]) => {
        const catalog = {
          image: [], video: [], audio: [], tts: [GEMINI_TTS], three_d: [], total: 1, credit_multiplier: 1,
        } as unknown as ModelCatalog;
        const { prompt: _prompt, ...anchor } = DIALOGUE.nodes[0]!;
        const lines: CanvasProposal = {
          ...DIALOGUE,
          nodes: [{ ...anchor, lines: [{ speaker: 1, prompt: [{ slot: { kind: 'note', label: 'Warm' } }, { text: first }] }, { speaker: 2, prompt: [{ text: second }] }] }],
        } as unknown as CanvasProposal;
        const { result } = renderHook(() => useNodeCreation('p-lines', 's-lines', catalog));

        const { nodeIds: ids } = placeOk(result.current, lines, { x: 0, y: 0 }, []);

        const fragment = canvasSpace.getPromptFragment('p-lines', 's-lines', ids[0]!, 'tts')!;
        const paragraphs = fragment.toArray().filter((block): block is Y.XmlElement => block instanceof Y.XmlElement && block.nodeName === 'paragraph');
        expect(paragraphs.map((p) => [Number(p.getAttribute('speaker')), p.toArray().map((c) => (c instanceof Y.XmlText ? c.toString() : '')).join('')])).toEqual([
          [1, 'hi'],
          [2, 'hello'],
        ]);
      });
    });

    it('puts the prompt in the generation node, @-ing the pooled node for the user (inner#1315)', () => {
      const withRef: CanvasProposal = {
        ...PAIR,
        nodes: [PAIR.nodes[0]!, { ...PAIR.nodes[1]!, prompt: [{ text: 'white ground, ' }, { ref: 0 }] }],
      };
      const { result } = renderHook(() => useNodeCreation('p-pr', 's-pr'));

      const { nodeIds: ids } = placeOk(result.current, withRef, { x: 0, y: 0 }, []);

      const written = canvasSpace.getPromptFragment('p-pr', 's-pr', ids[1]!, 'i2i')!.toJSON();
      expect(written).toContain('white ground, ');
      expect(written).toContain(`sourceNodeId="${ids[0]!}"`);
      expect(written).toContain('label="Your product photo"');
      expect(written).toContain('kind="image"');
      expect(written).not.toContain('thumbnail=');
    });

    it('shows a material clip\'s cover on the chip that @s it', () => {
      const CLIP = 'https://ours.example/video/clip.mp4';
      const COVER = 'https://ours.example/video/clip.jpg';
      const held: CanvasProposal = {
        nodes: [
          { role: 'source', type: 'video', name: 'Clip', material: CLIP, materialMedia: { mimeType: 'video/mp4', width: 10, height: 10, coverUrl: COVER, duration: 3, size: 1 } },
          { role: 'generate', type: 'video', name: 'Remix', mode: 'ref', model: 'some-model', takesPrompt: true, prompt: [{ text: 'restyle ' }, { ref: 0 }] },
        ],
        edges: [{ fromIndex: 0, toIndex: 1, into: 'pool' }],
        rationale: '',
        groupName: 'Remix',
      };
      const { result } = renderHook(() => useNodeCreation('p-cover', 's-cover'));

      const { nodeIds: ids } = placeOk(result.current, held, { x: 0, y: 0 }, []);

      expect(canvasSpace.getPromptFragment('p-cover', 's-cover', ids[1]!, 'ref')!.toJSON()).toContain(`thumbnail="${COVER}"`);
    });

    it('shows a material picture on the chip that @s it', () => {
      const PHOTO = 'https://ours.example/image/photo.png';
      const held: CanvasProposal = {
        ...PAIR,
        nodes: [
          { ...PAIR.nodes[0]!, material: PHOTO, materialMedia: { mimeType: 'image/png', width: 10, height: 10, coverUrl: null, duration: null, size: 1 } },
          { ...PAIR.nodes[1]!, prompt: [{ text: 'repaint ' }, { ref: 0 }] },
        ],
      };
      const { result } = renderHook(() => useNodeCreation('p-thumb', 's-thumb'));

      const { nodeIds: ids } = placeOk(result.current, held, { x: 0, y: 0 }, []);

      expect(canvasSpace.getPromptFragment('p-thumb', 's-thumb', ids[1]!, 'i2i')!.toJSON()).toContain(`thumbnail="${PHOTO}"`);
    });

    it('puts each text node @\'d in a song model\'s lyrics box on a line of its own', () => {
      const song: CanvasProposal = {
        nodes: [
          { role: 'written', type: 'text', name: 'Verse', prompt: [{ text: 'la la' }] },
          { role: 'written', type: 'text', name: 'Chorus', prompt: [{ text: 'oh oh' }] },
          { role: 'generate', type: 'audio', name: 'Song', mode: 't2m', model: 'some-model', takesPrompt: true, prompt: [{ text: 'gentle pop' }] },
        ],
        edges: [
          { fromIndex: 0, toIndex: 2, into: 'lyrics' },
          { fromIndex: 1, toIndex: 2, into: 'lyrics' },
        ],
        rationale: '',
        groupName: 'Song',
      };
      const { result } = renderHook(() => useNodeCreation('p-lyr2', 's-lyr2'));

      const { nodeIds: ids } = placeOk(result.current, song, { x: 0, y: 0 }, []);

      const box = canvasSpace.getLyricsFragment('p-lyr2', 's-lyr2', ids[2]!, 't2m')!;
      const lines = box.toArray().map((line) => (line as Y.XmlElement).toString());
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain(`sourceNodeId="${ids[0]!}"`);
      expect(lines[1]).toContain(`sourceNodeId="${ids[1]!}"`);
    });

    it('@s a text node in a song model\'s lyrics box, and not in its prompt', () => {
      const song: CanvasProposal = {
        nodes: [
          { role: 'written', type: 'text', name: 'Lyrics', prompt: [{ text: 'la la la' }] },
          { role: 'generate', type: 'audio', name: 'Song', mode: 't2m', model: 'some-model', takesPrompt: true, prompt: [{ text: 'gentle pop' }] },
        ],
        edges: [{ fromIndex: 0, toIndex: 1, into: 'lyrics' }],
        rationale: '',
        groupName: 'Song',
      };
      const { result } = renderHook(() => useNodeCreation('p-lyr', 's-lyr'));

      const { nodeIds: ids } = placeOk(result.current, song, { x: 0, y: 0 }, []);

      expect(canvasSpace.getLyricsFragment('p-lyr', 's-lyr', ids[1]!, 't2m')!.toJSON()).toContain(`sourceNodeId="${ids[0]!}"`);
      expect(canvasSpace.getPromptFragment('p-lyr', 's-lyr', ids[1]!, 't2m')!.toJSON()).not.toContain('sourceNodeId');
    });

    it('records the model as a choice, so switching mode and back keeps it', () => {
      // The agent picked this model on the user's behalf, which is a pick
      // like any other. Written as a mode switch it would be forgotten the
      // moment the user looked at another mode.
      const { result } = renderHook(() => useNodeCreation('p-mm', 's-mm'));

      const { nodeIds: ids } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      const { nodes } = canvasSpace.readCanvasGraph('p-mm', 's-mm');
      const generate = contentAt(nodes, ids[1]);
      expect(generate.modelByMode).toEqual({ i2i: 'some-model' });
    });

    it('writes the prompt into the mode the proposal chose, and no other (#2218)', () => {
      const { result } = renderHook(() => useNodeCreation('p-mode', 's-mode'));
      const withWords: CanvasProposal = {
        ...PAIR,
        nodes: [PAIR.nodes[0]!, { ...PAIR.nodes[1]!, prompt: [{ text: 'a red boat' }] }],
      };

      const { nodeIds: ids } = placeOk(result.current, withWords, { x: 0, y: 0 }, []);

      expect(canvasSpace.getPromptFragment('p-mode', 's-mode', ids[1]!, 'i2i')!.toJSON()).toContain('a red boat');
      expect(canvasSpace.getPromptFragment('p-mode', 's-mode', ids[1]!, 't2i')!.toJSON()).not.toContain('a red boat');
    });

    it('lands proposed shots on the node, each @-ing the node it names', () => {
      const shots: CanvasProposal = {
        nodes: [
          { role: 'source', type: 'image', name: 'Hero' },
          { role: 'source', type: 'image', name: 'Extra' },
          {
            role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'some-model',
            takesPrompt: true,
            shots: [
              { prompt: [{ text: 'first ' }, { ref: 0 }], duration: 2 },
              { prompt: [{ text: 'then ' }, { ref: 1 }], duration: 3 },
            ],
          },
        ],
        edges: [{ fromIndex: 0, toIndex: 2 }, { fromIndex: 1, toIndex: 2 }],
        rationale: '',
        groupName: 'Shots',
      };
      const { result } = renderHook(() => useNodeCreation('p-shot', 's-shot'));

      const { nodeIds: ids } = placeOk(result.current, shots, { x: 0, y: 0 }, []);

      const landed = readShots('p-shot', 's-shot', ids[2]!);
      expect(landed?.map((shot) => shot.duration)).toEqual([2, 3]);
      expect(landed?.[0]?.prompt.toJSON()).toContain(`sourceNodeId="${ids[0]!}"`);
      expect(landed?.[1]?.prompt.toJSON()).toContain(`sourceNodeId="${ids[1]!}"`);
      const data = canvasSpace.readCanvasGraph('p-shot', 's-shot').nodes.find((n) => n.id === ids[2])?.data as { multiShot?: boolean };
      expect(data.multiShot).toBe(true);
    });

    it('lands a video proposal with no shots on Single shot (inner#2192)', () => {
      const single: CanvasProposal = {
        nodes: [{ role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'some-model', takesPrompt: true, prompt: [{ text: 'a boat' }] }],
        edges: [],
        rationale: '',
        groupName: 'Clip',
      };
      const { result } = renderHook(() => useNodeCreation('p-one', 's-one'));
      const { nodeIds: ids } = placeOk(result.current, single, { x: 0, y: 0 }, []);
      const data = canvasSpace.readCanvasGraph('p-one', 's-one').nodes.find((n) => n.id === ids[0])?.data as { multiShot?: boolean };
      expect(data.multiShot).toBe(false);
    });

    describe('reminding the user to edit the marked parts (inner#977)', () => {
      beforeEach(() => {
        vi.mocked(toast.info).mockClear();
      });

      it('reminds them when a placed prompt carries a mark to fill', () => {
        const marked: CanvasProposal = {
          ...PAIR,
          nodes: [
            PAIR.nodes[0]!,
            { ...PAIR.nodes[1]!, prompt: [{ slot: { kind: 'tweak', label: 'the mood', note: '' } }] },
          ],
        };
        const { result } = renderHook(() => useNodeCreation('p-mk', 's-mk'));
        placeOk(result.current, marked, { x: 0, y: 0 }, []);
        // A proposal lands no square brackets: its references arrive as
        // mentions, so the reminder speaks of the braces alone.
        expect(toast.info).toHaveBeenCalledWith(en.canvas.generatePanel.editProposalMarks);
      });

      it('reminds them when only a shot carries a mark', () => {
        const shot: CanvasProposal = {
          nodes: [
            {
              role: 'generate', type: 'video', name: 'Clip', mode: 't2v', model: 'some-model',
              takesPrompt: true,
              shots: [{ prompt: [{ text: 'a ' }, { slot: { kind: 'tweak', label: 'scene', note: '' } }], duration: 2 }],
            },
          ],
          edges: [],
          rationale: '',
          groupName: 'Clip',
        };
        const { result } = renderHook(() => useNodeCreation('p-mks', 's-mks'));
        placeOk(result.current, shot, { x: 0, y: 0 }, []);
        expect(toast.info).toHaveBeenCalledTimes(1);
      });

      it('says nothing, and writes nothing, where the model draws no prompt box', () => {
        const boxless: CanvasProposal = {
          ...PAIR,
          nodes: [
            PAIR.nodes[0]!,
            {
              ...PAIR.nodes[1]!,
              takesPrompt: false,
              prompt: [{ slot: { kind: 'note', label: 'Pick the photo in the panel' } }],
            },
          ],
        };
        const { result } = renderHook(() => useNodeCreation('p-box', 's-box'));
        const { nodeIds: ids } = placeOk(result.current, boxless, { x: 0, y: 0 }, []);
        expect(toast.info).not.toHaveBeenCalled();
        expect(canvasSpace.getPromptFragment('p-box', 's-box', ids[1]!, 'i2i')!.toJSON()).not.toContain('Pick the photo');
      });

      it('says nothing when a placed prompt carries only a note, which shows in the box already', () => {
        const noted: CanvasProposal = {
          ...PAIR,
          nodes: [
            PAIR.nodes[0]!,
            { ...PAIR.nodes[1]!, prompt: [{ slot: { kind: 'note', label: 'Pick it in the panel' } }, { text: 'white' }] },
          ],
        };
        const { result } = renderHook(() => useNodeCreation('p-nt', 's-nt'));
        placeOk(result.current, noted, { x: 0, y: 0 }, []);
        expect(toast.info).not.toHaveBeenCalled();
      });

      it('says nothing when the prompt only @s a node', () => {
        const atOnly: CanvasProposal = {
          ...PAIR,
          nodes: [PAIR.nodes[0]!, { ...PAIR.nodes[1]!, prompt: [{ text: 'repaint ' }, { ref: 0 }] }],
        };
        const { result } = renderHook(() => useNodeCreation('p-atonly', 's-atonly'));
        placeOk(result.current, atOnly, { x: 0, y: 0 }, []);
        expect(toast.info).not.toHaveBeenCalled();
      });

      it('says nothing when the prompts are plain words', () => {
        const { result } = renderHook(() => useNodeCreation('p-plain', 's-plain'));
        placeOk(result.current, PAIR, { x: 0, y: 0 }, []);
        expect(toast.info).not.toHaveBeenCalled();
      });
    });

    describe('the material a user gave, landed and filled into slots (inner#1315)', () => {
      const PORTRAIT = 'https://ours.example/image/face.png';
      const VOICE = 'https://ours.example/audio/voice.mp3';
      const TALKING: CanvasProposal = {
        nodes: [
          {
            role: 'source',
            type: 'image',
            name: 'Your portrait',
            material: PORTRAIT,
            materialMedia: { coverUrl: null, width: 800, height: 600, duration: null, mimeType: 'image/png', size: 10 },
          },
          {
            role: 'source',
            type: 'audio',
            name: 'Your voice',
            material: VOICE,
            materialMedia: { coverUrl: null, width: null, height: null, duration: 3, mimeType: 'audio/mpeg', size: 20 },
          },
          {
            role: 'generate',
            type: 'video',
            name: 'Talking head',
            mode: 'talking_head',
            model: 'a-talker',
            takesPrompt: false,
            fills: { image: [0], audio: [1] },
          },
        ],
        edges: [],
        rationale: '',
      };

      it('lands each material node holding the file and the numbers an upload gives it', () => {
        const { result } = renderHook(() => useNodeCreation('p-mat', 's-mat'));

        const { nodeIds: ids } = placeOk(result.current, TALKING, { x: 0, y: 0 }, []);

        const { nodes } = canvasSpace.readCanvasGraph('p-mat', 's-mat');
        const portrait = contentAt(nodes, ids[0]);
        const voice = contentAt(nodes, ids[1]);
        expect(nodes.find((n) => n.id === ids[0])?.type).toBe('image');
        expect(nodes.find((n) => n.id === ids[1])?.type).toBe('audio');
        expect(portrait).toMatchObject({ content: PORTRAIT, width: 800, height: 600 });
        expect(voice).toMatchObject({ content: VOICE, duration: 3 });
      });

      it('fills the talking head the way picks in its panel would, and wires each material to it (inner#1446)', () => {
        const { result } = renderHook(() => useNodeCreation('p-fill', 's-fill'));

        const { nodeIds: ids } = placeOk(result.current, TALKING, { x: 0, y: 0 }, []);

        const { nodes, edges } = canvasSpace.readCanvasGraph('p-fill', 's-fill');
        const head = contentAt(nodes, ids[2]);
        // The portrait is the character, not a first frame: both slots send
        // `image`, and only the mode's row says which one this is.
        expect(head.characterImageUrl).toBe(PORTRAIT);
        expect(head.firstFrameUrl).toBeUndefined();
        expect(head.drivingAudio).toEqual({ url: VOICE, duration: 3 });
        expect(edges.map((e) => `${e.source}->${e.target}`).sort()).toEqual([`${ids[0]}->${ids[2]}`, `${ids[1]}->${ids[2]}`].sort());
      });

      it('fills the recording a model changes the voice of and the voice sample, each into its own slot (inner#2478)', () => {
        const { result } = renderHook(() => useNodeCreation('p-voice', 's-voice'));
        const TARGET = 'https://ours.example/audio/target.mp3';
        const spoken = TALKING.nodes[1];

        const { nodeIds: ids } = placeOk(result.current, {
          nodes: [
            spoken,
            { ...spoken, name: 'Target voice', material: TARGET },
            { role: 'generate', type: 'audio', name: 'New voice', mode: 'voice_clone', model: 'a-changer', takesPrompt: false, fills: { source_audio: [0], audio: [1] } },
          ],
          edges: [],
          rationale: '',
        } as CanvasProposal, { x: 0, y: 0 }, []);

        const changed = contentAt(canvasSpace.readCanvasGraph('p-voice', 's-voice').nodes, ids[2]);
        expect(changed.sourceRecording).toMatchObject({ url: VOICE });
        expect(changed.refAudio).toMatchObject({ url: TARGET });
      });

      it('lists every picture filling a slot that holds several', () => {
        const styled: CanvasProposal = {
          nodes: [
            { ...TALKING.nodes[0]! },
            { ...TALKING.nodes[0]!, name: 'Second look', material: 'https://ours.example/image/b.png' },
            {
              role: 'generate',
              type: 'image',
              name: 'In that style',
              mode: 't2i',
              model: 'a-painter',
              takesPrompt: true,
              prompt: [{ text: 'a teapot' }],
              fills: { style_images: [0, 1] },
            },
          ],
          edges: [],
          rationale: '',
        };
        const { result } = renderHook(() => useNodeCreation('p-style', 's-style'));

        const { nodeIds: ids } = placeOk(result.current, styled, { x: 0, y: 0 }, []);

        const { nodes } = canvasSpace.readCanvasGraph('p-style', 's-style');
        expect(contentAt(nodes, ids[2]).styleImageUrls).toEqual([PORTRAIT, 'https://ours.example/image/b.png']);
      });

      it('fills a sound effect from a clip, carrying its poster and length the way a pick does', () => {
        const CLIP = 'https://ours.example/video/clip.mp4';
        const POSTER = 'https://ours.example/image/clip-cover.png';
        const scored: CanvasProposal = {
          nodes: [
            {
              role: 'source',
              type: 'video',
              name: 'Your clip',
              material: CLIP,
              materialMedia: { coverUrl: POSTER, width: 1280, height: 720, duration: 6, mimeType: 'video/mp4', size: 30 },
            },
            {
              role: 'generate',
              type: 'audio',
              name: 'Its sound',
              mode: 'sfx',
              model: 'a-sounder',
              takesPrompt: true,
              prompt: [{ text: 'footsteps' }],
              fills: { video: [0] },
            },
          ],
          edges: [],
          rationale: '',
        };
        const { result } = renderHook(() => useNodeCreation('p-sfx', 's-sfx'));

        const { nodeIds: ids } = placeOk(result.current, scored, { x: 0, y: 0 }, []);

        const { nodes } = canvasSpace.readCanvasGraph('p-sfx', 's-sfx');
        expect(nodes.find((n) => n.id === ids[0])?.type).toBe('video');
        expect(contentAt(nodes, ids[0])).toMatchObject({ content: CLIP, coverUrl: POSTER });
        expect(contentAt(nodes, ids[1]).soundVideo).toEqual({ url: CLIP, cover: POSTER, duration: 6 });
      });

      it('goes down as one undo entry with the material and the fills in it', () => {
        const undo = canvasSpace.createCanvasUndoManager(
          getDoc(docName.canvasSpace('p-mundo', 's-mundo')),
        );
        const { result } = renderHook(() => useNodeCreation('p-mundo', 's-mundo'));

        const { nodeIds: ids } = placeOk(result.current, TALKING, { x: 0, y: 0 }, []);
        expect(undo.undoStack).toHaveLength(1);
        undo.undo();
        undo.redo();

        // Redone, the nodes come back holding what they were placed with.
        const { nodes } = canvasSpace.readCanvasGraph('p-mundo', 's-mundo');
        expect(contentAt(nodes, ids[0])).toMatchObject({ content: PORTRAIT });
        expect(contentAt(nodes, ids[2]).characterImageUrl).toBe(PORTRAIT);
      });
    });

    it('leaves the source node without a mode or a model', () => {
      const { result } = renderHook(() => useNodeCreation('p-src', 's-src'));

      const { nodeIds: ids } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      const { nodes } = canvasSpace.readCanvasGraph('p-src', 's-src');
      expect(contentAt(nodes, ids[0]).model).toBeUndefined();
    });

    it('goes down as one undo entry, and one undo takes the whole group back', () => {
      // The manager is built before the press so it captures it. It tracks
      // only `CANVAS_UNDO` transactions and merges nothing by time
      // (`captureTimeout: 0`), so every write outside one batch would arrive
      // as an entry of its own -- which is what makes the count below mean
      // "one press, one entry" rather than "something was written".
      const undo = canvasSpace.createCanvasUndoManager(
        getDoc(docName.canvasSpace('p-undo', 's-undo')),
      );
      const { result } = renderHook(() => useNodeCreation('p-undo', 's-undo'));

      placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      expect(undo.undoStack).toHaveLength(1);
      const placed = canvasSpace.readCanvasGraph('p-undo', 's-undo');
      // The two nodes and the group holding them.
      expect(placed.nodes).toHaveLength(3);
      expect(placed.edges).toHaveLength(1);

      undo.undo();

      // Nodes, group AND wires, all gone. A flow that undoes down to a lone
      // wire, a stray empty node or an empty group is the half-placed state
      // the batch exists to rule out.
      const after = canvasSpace.readCanvasGraph('p-undo', 's-undo');
      expect(after.nodes).toHaveLength(0);
      expect(after.edges).toHaveLength(0);
    });

    it('leaves ordinary nodes behind: the model swaps and the group wires on', () => {
      // What lands is the canvas's own kind of node, not a special one the
      // agent owns -- so the user changes the model the agent picked and
      // wires the result into something of their own, both the ordinary way.
      const { result } = renderHook(() => useNodeCreation('p-after', 's-after'));
      const { nodeIds: ids } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);
      const generated = ids[1]!;

      canvasSpace.setNodeModel('p-after', 's-after', generated, 'i2i', 'their-model', {
        'their-model': { ratio: '16:9' },
      });
      const mine = result.current.createNodeAt('image', { x: 900, y: 0 });
      canvasSpace.addEdge('p-after', 's-after', {
        id: `${generated}->${mine}`,
        source: generated,
        target: mine,
      });

      const { nodes, edges } = canvasSpace.readCanvasGraph('p-after', 's-after');
      const after = contentAt(nodes, generated);
      expect(after.model).toBe('their-model');
      expect(after.paramsByModel).toMatchObject({ 'their-model': { ratio: '16:9' } });
      expect(edges.map((e) => `${e.source}->${e.target}`)).toContain(
        `${generated}->${mine}`,
      );
    });

    it('lands the nodes exactly where the arrangement put them', () => {
      // `createNodeAt` centres a node on the point it is given, so the
      // arrangement's top-left has to be handed over as a centre. Without
      // that offset an eleven-line note sits a hundred pixels below where the
      // group was drawn around it -- and the group is drawn from these rects.
      const { result } = renderHook(() => useNodeCreation('p-pos', 's-pos'));

      const { nodeIds: ids } = placeOk(result.current, PAIR, { x: 700, y: 400 }, []);

      const wanted = planFlowLayout(PAIR, { x: 700, y: 400 });
      const { nodes } = canvasSpace.readCanvasGraph('p-pos', 's-pos');
      const byId = new Map(nodes.map((n) => [n.id, n]));
      ids.forEach((id, i) => {
        const at = wanted[i];
        const node = byId.get(id);
        if (!at || !node) throw new Error('nothing was placed');
        // Members of a group store their position relative to it.
        const group = node.parentId ? byId.get(node.parentId) : undefined;
        expect({
          x: node.position.x + (group?.position.x ?? 0),
          y: node.position.y + (group?.position.y ?? 0),
        }).toEqual({ x: at.x, y: at.y });
      });
    });

    it('writes a node that already holds its words into its body', () => {
      const withCopy: CanvasProposal = {
        nodes: [
          {
            role: 'written',
            type: 'text',
            name: 'Your copy',
            prompt: [
              { text: 'A pour-over kettle, ' },
              { slot: { kind: 'tweak', label: 'your brand', note: 'put yours here' } },
              { text: ', slow and warm.' },
            ],
          },
        ],
        edges: [],
        rationale: '',
      };
      const { result } = renderHook(() => useNodeCreation('p-copy', 's-copy'));

      const { nodeIds } = placeOk(result.current, withCopy, { x: 0, y: 0 }, []);

      const body = canvasSpace.getTextBody('p-copy', 's-copy', nodeIds[0]!);
      expect(body).not.toBeNull();
      // The braces stay in the words: they are what says which part is still
      // theirs to rewrite (#263 A16, inner#977).
      expect(bodyToPlainText(body!)).toBe(
        'A pour-over kettle, {✏️ your brand}, slow and warm.',
      );
    });

    it('puts two or more nodes inside a group the model named', () => {
      const { result } = renderHook(() => useNodeCreation('p-grp', 's-grp'));

      const { nodeIds, groupId } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      expect(groupId).toBeDefined();
      const { nodes } = canvasSpace.readCanvasGraph('p-grp', 's-grp');
      const group = nodes.find((n) => n.id === groupId);
      if (!group || group.type !== 'group') throw new Error('no group was placed');
      expect(group.data.name).toBe('On a white ground');
      // A ground of its own, so the whole thing reads as one piece of work.
      expect(group.data.backgroundColor).toBeTruthy();
      expect(nodes.filter((n) => n.parentId === groupId).map((n) => n.id).sort()).toEqual(
        [...nodeIds].sort(),
      );
    });

    it.each([0, 0.99])('grounds the group on the tint a roll of %s picks', (roll) => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(roll);
      const { result } = renderHook(() => useNodeCreation(`p-roll-${roll}`, 's-roll'));

      const { groupId } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);
      random.mockRestore();

      const group = canvasSpace
        .readCanvasGraph(`p-roll-${roll}`, 's-roll')
        .nodes.find((n) => n.id === groupId);
      if (!group || group.type !== 'group') throw new Error('no group was placed');
      expect(group.data.backgroundColor).toBe(groupBackgroundFor(roll));
    });

    it('draws the group tall enough for the words inside it', () => {
      // The group is built from the arrangement's rects, and those are as tall
      // as the words wrap to. Built from the standard footprint instead, an
      // eleven-line note would hang out of the bottom of its own group.
      const long: CanvasProposal = {
        nodes: [
          {
            role: 'written',
            type: 'text',
            name: 'Your copy',
            prompt: [{ text: 'A pour-over kettle, slow and warm.\n'.repeat(11) }],
          },
          { role: 'source', type: 'image', name: 'Your photo' },
          PAIR.nodes[1]!,
        ],
        edges: [{ fromIndex: 1, toIndex: 2 }],
        modelNote: '',
        rationale: '',
        groupName: 'Copy and a picture',
      };
      const { result } = renderHook(() => useNodeCreation('p-tall', 's-tall'));

      const { nodeIds, groupId } = placeOk(result.current, long, { x: 0, y: 0 }, []);

      const { nodes } = canvasSpace.readCanvasGraph('p-tall', 's-tall');
      const group = nodes.find((n) => n.id === groupId);
      if (!group || group.type !== 'group') throw new Error('no group was placed');
      const wanted = planFlowLayout(long, { x: 0, y: 0 });
      const lowest = Math.max(...wanted.map((p) => p.y + p.height));
      expect(group.position.y + (group.data.height ?? 0)).toBeGreaterThanOrEqual(lowest);
      expect(nodeIds).toHaveLength(3);
    });

    it('wraps the nodes it placed, and nothing that was already there', () => {
      const { result } = renderHook(() => useNodeCreation('p-wrap', 's-wrap'));
      const stranger = result.current.createNodeAt('image', { x: 0, y: 0 });

      const { groupId } = placeOk(result.current, PAIR, { x: 0, y: 0 }, []);

      const { nodes } = canvasSpace.readCanvasGraph('p-wrap', 's-wrap');
      expect(nodes.find((n) => n.id === stranger)?.parentId).toBeUndefined();
      expect(groupId).toBeDefined();
    });

    it('places one node on its own, with no group around it', () => {
      const alone: CanvasProposal = {
        nodes: [{ role: 'written', type: 'text', name: 'Your copy', prompt: [{ text: 'hi' }] }],
        edges: [],
        rationale: '',
      };
      const { result } = renderHook(() => useNodeCreation('p-one', 's-one'));

      const { nodeIds, groupId } = placeOk(result.current, alone, { x: 0, y: 0 }, []);

      expect(groupId).toBeUndefined();
      const { nodes } = canvasSpace.readCanvasGraph('p-one', 's-one');
      expect(nodes).toHaveLength(1);
      expect(nodes[0]?.id).toBe(nodeIds[0]);
    });

    /**
     * Where each group on a Space sits and how big it is.
     * @param projectId - The project.
     * @param spaceId - The Space.
     * @returns One rect per group.
     */
    const groupRects = (projectId: string, spaceId: string): Array<{ x: number; y: number; width: number; height: number }> =>
      canvasSpace
        .readNodePlacements(projectId, spaceId)
        .filter((p) => p.type === 'group')
        .map((p) => ({ x: p.x, y: p.y, width: p.width ?? 0, height: p.height ?? 0 }));

    it('moves the whole flow right, past a node on its spot, keeping its rows', () => {
      const start = { x: 0, y: 0 };
      const planned = groupRectForMembers(planFlowLayout(PAIR, start))!;
      const taken = { x: planned.x, y: planned.y, width: 100, height: 100 };
      const { result } = renderHook(() => useNodeCreation('p-clear', 's-clear'));

      placeOk(result.current, PAIR, start, [taken]);

      const [group] = groupRects('p-clear', 's-clear');
      expect(group?.x).toBe(taken.x + taken.width + ROW_GAP_PX);
      expect(group?.y).toBe(planned.y);
    });

    it('moves a single node right by its own rect, with no group padding', () => {
      const one: CanvasProposal = {
        nodes: [{ role: 'source', type: 'image', name: 'Your photo' }],
        edges: [],
        rationale: '',
      };
      const start = { x: 0, y: 0 };
      const [spot] = planFlowLayout(one, start);
      const taken = { x: spot!.x, y: spot!.y, width: 100, height: 100 };
      const { result } = renderHook(() => useNodeCreation('p-single', 's-single'));

      placeOk(result.current, one, start, [taken]);

      const [placed] = canvasSpace.readNodePlacements('p-single', 's-single');
      expect(placed?.x).toBe(taken.x + taken.width + ROW_GAP_PX);
      expect(placed?.y).toBe(spot!.y);
    });

    it('reports where the batch landed, as the rect the camera frames', () => {
      const start = { x: 0, y: 0 };
      const planned = groupRectForMembers(planFlowLayout(PAIR, start))!;
      const taken = { x: planned.x, y: planned.y, width: 100, height: 100 };
      const { result } = renderHook(() => useNodeCreation('p-bounds', 's-bounds'));

      const { bounds } = placeOk(result.current, PAIR, start, [taken]);

      const [group] = groupRects('p-bounds', 's-bounds');
      expect(bounds).toEqual(group);
    });

    it('reports a single node by its own rect', () => {
      const one: CanvasProposal = {
        nodes: [{ role: 'source', type: 'image', name: 'Your photo' }],
        edges: [],
        rationale: '',
      };
      const [spot] = planFlowLayout(one, { x: 0, y: 0 });
      const { result } = renderHook(() => useNodeCreation('p-bounds-one', 's-bounds-one'));

      const { bounds } = placeOk(result.current, one, { x: 0, y: 0 }, []);

      expect(bounds).toEqual(spot);
    });

    it('leaves nothing on the canvas when a write fails part way', () => {
      // A prompt mark of a kind this build has no form for makes the prompt
      // write throw after the nodes and the group are in; the product never
      // hands one in any more (stored ones show as expired), so it stands in
      // for any write that fails part way.
      const stale = {
        nodes: [
          { role: 'generate', type: 'image', name: 'Reference', mode: 't2i', model: 'some-model', takesPrompt: true, prompt: [{ text: 'a girl' }] },
          {
            role: 'generate',
            type: 'image',
            name: 'Turnaround',
            mode: 'i2i',
            model: 'some-model',
            takesPrompt: true,
            prompt: [{ text: 'from ' }, { slot: { kind: 'ref', label: 'Reference', note: 'step one' } }],
          },
        ],
        edges: [{ fromIndex: 0, toIndex: 1 }],
        rationale: '',
        groupName: 'Turnaround',
      } as unknown as CanvasProposal;
      const { result } = renderHook(() => useNodeCreation('p-stale', 's-stale'));

      expect(() => placeOk(result.current, stale, { x: 0, y: 0 }, [])).toThrow();

      const { nodes, edges } = canvasSpace.readCanvasGraph('p-stale', 's-stale');
      expect(nodes).toHaveLength(0);
      expect(edges).toHaveLength(0);
    });

    it('leaves the undo and redo history as it was when a write fails part way', () => {
      const name = docName.canvasSpace('p-hist', 's-hist');
      const undo = canvasSpace.getCanvasUndoManager(getDoc(name), name);
      const { result } = renderHook(() => useNodeCreation('p-hist', 's-hist'));
      placeOk(result.current, PAIR, { x: 0, y: 0 }, []);
      undo.undo();
      const before = { undo: undo.undoStack.length, redo: undo.redoStack.length };
      const stale = {
        ...PAIR,
        nodes: [PAIR.nodes[0]!, { ...PAIR.nodes[1]!, prompt: [{ slot: { kind: 'ref', label: 'x', note: 'y' } }] }],
      } as unknown as CanvasProposal;

      expect(() => placeOk(result.current, stale, { x: 0, y: 0 }, [])).toThrow();

      expect({ undo: undo.undoStack.length, redo: undo.redoStack.length }).toEqual(before);
      expect(before.redo).toBe(1);
    });

    it('takes back a group written before the failure, too', () => {
      vi.spyOn(canvasSpace, 'setGroupBackground').mockImplementationOnce(() => {
        throw new Error('no background');
      });
      const { result } = renderHook(() => useNodeCreation('p-grp', 's-grp'));

      expect(() => placeOk(result.current, PAIR, { x: 0, y: 0 }, [])).toThrow();

      expect(canvasSpace.readNodePlacements('p-grp', 's-grp')).toHaveLength(0);
    });

    it('keeps the depth its own task counts can reach clear below it', () => {
      const one: CanvasProposal = {
        nodes: [{ role: 'source', type: 'image', name: 'Your photo' }],
        edges: [],
        rationale: '',
      };
      const [spot] = planFlowLayout(one, { x: 0, y: 0 });
      const below = { x: spot!.x, y: spot!.y + COUNTS_COLUMN_FLOW_DEPTH + ROW_GAP_PX - 1, width: 100, height: 100 };
      const { result } = renderHook(() => useNodeCreation('p-depth', 's-depth'));

      placeOk(result.current, one, { x: 0, y: 0 }, [below]);

      const [placed] = canvasSpace.readNodePlacements('p-depth', 's-depth');
      expect(placed?.x).toBe(below.x + below.width + ROW_GAP_PX);
    });

    it('keeps clear past a group only as far as its members\u2019 counts reach', () => {
      const planned = groupRectForMembers(planFlowLayout(PAIR, { x: 0, y: 0 }))!;
      const reach = COUNTS_COLUMN_FLOW_REACH - GROUP_PADDING;
      const right = { x: planned.x + planned.width + reach + ROW_GAP_PX + 1, y: planned.y, width: 100, height: 100 };
      const { result } = renderHook(() => useNodeCreation('p-greach', 's-greach'));

      placeOk(result.current, PAIR, { x: 0, y: 0 }, [right]);

      const [group] = groupRects('p-greach', 's-greach');
      expect(group?.x).toBe(planned.x);
    });

    it('keeps clear past a group as far as its members’ counts reach', () => {
      const planned = groupRectForMembers(planFlowLayout(PAIR, { x: 0, y: 0 }))!;
      const reach = COUNTS_COLUMN_FLOW_REACH - GROUP_PADDING;
      const right = { x: planned.x + planned.width + reach + ROW_GAP_PX - 1, y: planned.y, width: 100, height: 100 };
      // Clear of the group's own rect and gap: only the counts can take this spot.
      expect(right.x).toBeGreaterThan(planned.x + planned.width + ROW_GAP_PX);
      const { result } = renderHook(() => useNodeCreation('p-gright', 's-gright'));

      placeOk(result.current, PAIR, { x: 0, y: 0 }, [right]);

      const [group] = groupRects('p-gright', 's-gright');
      expect(group!.x).toBeGreaterThan(planned.x);
    });

    it('keeps clear below a group as deep as its members’ counts reach', () => {
      const spots = planFlowLayout(PAIR, { x: 0, y: 0 });
      const planned = groupRectForMembers(spots)!;
      const top = Math.min(...spots.map((s) => s.y));
      const below = { x: planned.x, y: top + COUNTS_COLUMN_FLOW_DEPTH + ROW_GAP_PX - 1, width: 100, height: 100 };
      // Clear of the group's own rect and gap: only the counts can take this spot.
      expect(below.y).toBeGreaterThan(planned.y + planned.height + ROW_GAP_PX);
      const { result } = renderHook(() => useNodeCreation('p-gdeep', 's-gdeep'));

      placeOk(result.current, PAIR, { x: 0, y: 0 }, [below]);

      const [group] = groupRects('p-gdeep', 's-gdeep');
      expect(group!.x).toBeGreaterThan(planned.x);
    });

    it('keeps the room its own task counts will take clear on its right', () => {
      const one: CanvasProposal = {
        nodes: [{ role: 'source', type: 'image', name: 'Your photo' }],
        edges: [],
        rationale: '',
      };
      const [spot] = planFlowLayout(one, { x: 0, y: 0 });
      // Past the gap, but inside the reach of the counts the new node will hang off its right edge.
      const right = { x: spot!.x + spot!.width + ROW_GAP_PX + COUNTS_COLUMN_FLOW_REACH - 1, y: spot!.y, width: 100, height: 100 };
      const { result } = renderHook(() => useNodeCreation('p-reach', 's-reach'));

      placeOk(result.current, one, { x: 0, y: 0 }, [right]);

      const [placed] = canvasSpace.readNodePlacements('p-reach', 's-reach');
      expect(placed?.x).toBe(right.x + right.width + ROW_GAP_PX);
    });

    it('places a second flow clear of the first one', () => {
      const start = { x: 0, y: 0 };
      const { result } = renderHook(() => useNodeCreation('p-twice', 's-twice'));

      placeOk(result.current, PAIR, start, []);
      const occupied = occupiedRects(canvasSpace.readNodePlacements('p-twice', 's-twice'), () => undefined);
      placeOk(result.current, PAIR, start, occupied);

      const [first, second] = groupRects('p-twice', 's-twice');
      expect(first && second).toBeTruthy();
      const apart =
        second!.x >= first!.x + first!.width ||
        first!.x >= second!.x + second!.width ||
        second!.y >= first!.y + first!.height ||
        first!.y >= second!.y + second!.height;
      expect(apart).toBe(true);
    });

    describe('landing a template around nodes already on the canvas (inner#1345)', () => {
      const GUIDE_TEXT = 'Fixture template\n1. Split the grid\n2. Upscale each cell';
      const STYLE_PATH = 'templates/fx/style.png';

      /**
       * The anchor placeholder a template rewrites.
       * @param prompt - Its prompt.
       * @returns The proposal node.
       */
      const anchorSlot = (prompt: CanvasProposal['nodes'][number]['prompt']): CanvasProposal['nodes'][number] => ({
        role: 'generate',
        type: 'image',
        name: 'Anchor',
        mode: 'i2i',
        model: 'tpl-model',
        takesPrompt: true,
        params: { ratio: '1:1' },
        prompt,
      });

      /** The guide text node of the fixture template, pointing at index 0. */
      const GUIDE = {
        role: 'written',
        type: 'text',
        name: 'Fixture template',
        prompt: [{ text: GUIDE_TEXT }],
        templateNode: { template: 'fx', key: 'guide', anchor: 0 },
      } as unknown as CanvasProposal['nodes'][number];

      /** The reused upstream generate node's entry, @ing the input at index 2. */
      const SKETCH = { role: 'generate', type: 'image', name: 'Sketch', mode: 't2i', model: 'tpl-model', takesPrompt: true, params: {}, prompt: [{ ref: 2 }] } as CanvasProposal['nodes'][number];

      /** A new input node feeding {@link SKETCH}. */
      const CHARACTER = { role: 'source', type: 'image', name: 'Character' } as CanvasProposal['nodes'][number];

      /** The fixture's upstream generate node, fed by its resource at index 2. */
      const UPSTREAM = {
        role: 'generate',
        type: 'image',
        name: 'Sketch',
        mode: 't2i',
        model: 'tpl-model',
        takesPrompt: true,
        params: {},
        prompt: [{ text: 'a sketch in ' }, { ref: 2 }],
        templateNode: { template: 'fx', key: 'up' },
      } as unknown as CanvasProposal['nodes'][number];

      /** The fixture's resource node. */
      const STYLE = {
        role: 'source',
        type: 'image',
        name: 'Style',
        resource: STYLE_PATH,
        templateNode: { template: 'fx', key: 'style' },
      } as unknown as CanvasProposal['nodes'][number];

      /**
       * A proposal out of nodes and edges.
       * @param nodes - Its nodes.
       * @param edges - Its edges.
       * @returns The proposal.
       */
      const proposalOf = (
        nodes: CanvasProposal['nodes'],
        edges: CanvasProposal['edges'] = [],
      ): CanvasProposal => ({ nodes, edges, rationale: '' });

      /**
       * Put a node on the canvas directly, the way it would already be there.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @param type - Its type.
       * @param at - Its stored position (relative to its group when it has one).
       * @param data - Data written over the empty node's.
       * @param parentId - Its group.
       * @returns Its id.
       */
      const seed = (
        projectId: string,
        spaceId: string,
        type: CreatableNodeType,
        at: { x: number; y: number },
        data: Record<string, unknown> = {},
        parentId?: string,
      ): string => {
        const node = createEmptyNode(type, at, 'u-9');
        canvasSpace.addNode(projectId, spaceId, {
          ...node,
          ...(parentId === undefined ? {} : { parentId }),
          data: { ...node.data, ...data },
        });
        return node.id;
      };

      /**
       * Put a generation node on the canvas on a model of its own.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @param at - Its stored position.
       * @param name - Its name.
       * @param parentId - Its group.
       * @returns Its id.
       */
      const seedAnchor = (
        projectId: string,
        spaceId: string,
        at: { x: number; y: number },
        name = 'My shot',
        parentId?: string,
      ): string => {
        const id = seed(projectId, spaceId, 'image', at, { name }, parentId);
        canvasSpace.setNodeMode(projectId, spaceId, id, 'i2i', 'old-model', { 'old-model': { ratio: '4:3' } });
        canvasSpace.setNodeModel(projectId, spaceId, id, 'i2i', 'old-model', { 'old-model': { ratio: '4:3' } });
        return id;
      };

      /**
       * Put a group around nodes already on the canvas.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @param rect - The group's rect.
       * @param members - Its members, at their positions inside it.
       * @param locked - Whether the group is locked.
       * @returns Its id.
       */
      const seedGroup = (
        projectId: string,
        spaceId: string,
        rect: { x: number; y: number; width: number; height: number },
        members: Array<{ id: string; position: { x: number; y: number } }>,
        locked = false,
      ): string => {
        const id = `grp-${projectId}`;
        canvasSpace.createGroup(projectId, spaceId, createGroupNode(id, { x: rect.x, y: rect.y }, rect.width, rect.height, 'u-9'), members);
        if (locked) canvasSpace.setNodeLocked(projectId, spaceId, id, true);
        return id;
      };

      /**
       * A mention of a node already on the canvas, as its rail row shows it.
       * @param nodeId - The node.
       * @param label - The name on its row.
       * @param thumbnail - The picture on its row.
       * @returns The mention.
       */
      const mentionOf = (nodeId: string, label: string, thumbnail?: string): ProposalMention => ({
        sourceNodeId: nodeId,
        label,
        kind: 'image',
        ...(thumbnail === undefined ? {} : { thumbnail }),
      });

      /**
       * Every node's absolute top-left, by id.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @returns The positions.
       */
      const absolute = (projectId: string, spaceId: string): Map<string, { x: number; y: number }> => {
        const { nodes } = canvasSpace.readCanvasGraph(projectId, spaceId);
        const byId = new Map(nodes.map((n) => [n.id, n]));
        return new Map(
          nodes.map((n) => {
            const group = n.parentId === undefined ? undefined : byId.get(n.parentId);
            return [n.id, { x: n.position.x + (group?.position.x ?? 0), y: n.position.y + (group?.position.y ?? 0) }];
          }),
        );
      };

      /**
       * The nodes on a Space that are not in a set of ids taken earlier.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @param before - The ids that were there before.
       * @returns The new nodes.
       */
      const addedSince = (
        projectId: string,
        spaceId: string,
        before: ReadonlySet<string>,
      ): canvasSpace.CanvasNodeView[] =>
        canvasSpace.readCanvasGraph(projectId, spaceId).nodes.filter((n) => !before.has(n.id));

      /**
       * The ids on a Space now.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @returns The ids.
       */
      const idsNow = (projectId: string, spaceId: string): Set<string> =>
        new Set(canvasSpace.readCanvasGraph(projectId, spaceId).nodes.map((n) => n.id));

      /**
       * A node's template tag as its view carries it.
       * @param projectId - The project.
       * @param spaceId - The Space.
       * @param id - The node.
       * @returns The tag, or undefined.
       */
      const tagOf = (projectId: string, spaceId: string, id: string | undefined): unknown =>
        (contentAt(canvasSpace.readCanvasGraph(projectId, spaceId).nodes, id) as { templateNode?: unknown }).templateNode;

      /**
       * Whether two rects share any area.
       * @param a - One rect.
       * @param b - The other.
       * @returns True when they overlap.
       */
      const overlaps = (a: Rect, b: Rect): boolean =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

      let ingestUrl: MockInstance<typeof canvasApi.ingestUrl>;

      beforeEach(() => {
        vi.mocked(toast.error).mockClear();
        vi.mocked(toast.info).mockClear();
        ingestUrl = vi.spyOn(canvasApi, 'ingestUrl').mockResolvedValue({ task_id: 't-1' });
      });

      afterEach(() => {
        ingestUrl.mockRestore();
      });

      it('writes the template onto the existing anchor instead of placing a new node, keeping its other model records', () => {
        const anchor = seedAnchor('p-ex1', 's-ex1', { x: 1000, y: 500 });
        const paramsByModel = { 'old-model': { ratio: '4:3' }, 'tpl-model': { ratio: '1:1' } };
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex1', 's-ex1'));

        placeOk(result.current, proposalOf([anchorSlot([{ text: 'template words' }])]), { x: 0, y: 0 }, [], existing);

        const { nodes } = canvasSpace.readCanvasGraph('p-ex1', 's-ex1');
        expect(nodes).toHaveLength(1);
        const view = contentAt(nodes, anchor);
        expect(view.name).toBe('My shot');
        expect(view.mode).toBe('i2i');
        expect(view.model).toBe('tpl-model');
        expect(view.paramsByModel).toEqual(paramsByModel);
        expect(canvasSpace.getPromptFragment('p-ex1', 's-ex1', anchor, 'i2i')!.toJSON()).toContain('template words');
      });

      it('@s a reused reference under the name and picture its rail row shows, and leaves the reference as it was', () => {
        const HERO = 'https://ours.example/image/hero.png';
        const anchor = seedAnchor('p-ex2', 's-ex2', { x: 1000, y: 500 });
        const input = seed('p-ex2', 's-ex2', 'image', { x: 640, y: 500 }, { name: 'Hero photo', content: HERO });
        canvasSpace.addEdge('p-ex2', 's-ex2', { id: `${input}->${anchor}`, source: input, target: anchor });
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: input, mention: mentionOf(input, 'Hero photo', HERO) }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex2', 's-ex2'));

        placeOk(result.current,
          proposalOf([
            anchorSlot([{ text: 'pose of ' }, { ref: 1 }]),
            { role: 'source', type: 'image', name: 'character reference' },
          ]),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const { nodes, edges } = canvasSpace.readCanvasGraph('p-ex2', 's-ex2');
        expect(nodes).toHaveLength(2);
        expect(edges).toHaveLength(1);
        const written = canvasSpace.getPromptFragment('p-ex2', 's-ex2', anchor, 'i2i')!.toJSON();
        expect(written).toContain(`sourceNodeId="${input}"`);
        expect(written).toContain('label="Hero photo"');
        expect(written).toContain(`thumbnail="${HERO}"`);
        const reference = contentAt(nodes, input);
        expect(reference.name).toBe('Hero photo');
        expect(reference.model).toBeUndefined();
        expect(reference.mode).toBeUndefined();
      });

      it('places a new reference right beside a top-level anchor on an empty canvas, wired and @\'d', () => {
        const anchor = seedAnchor('p-ex3', 's-ex3', { x: 1000, y: 500 });
        const before = idsNow('p-ex3', 's-ex3');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex3', 's-ex3'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'character reference' }],
            [{ fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-ex3', 's-ex3', before);
        expect(added).toHaveLength(1);
        const fresh = added[0]!;
        expect(fresh.parentId).toBeUndefined();
        expect(absolute('p-ex3', 's-ex3').get(fresh.id)).toEqual({ x: 1000 - LAYER_STEP_PX, y: 500 });
        expect(canvasSpace.readCanvasGraph('p-ex3', 's-ex3').edges.map((e) => `${e.source}->${e.target}`)).toEqual([
          `${fresh.id}->${anchor}`,
        ]);
        const written = canvasSpace.getPromptFragment('p-ex3', 's-ex3', anchor, 'i2i')!.toJSON();
        expect(written).toContain(`sourceNodeId="${fresh.id}"`);
        expect(written).toContain('label="character reference"');
      });

      it('groups two or more new nodes beside a top-level anchor on their own, under the proposal\'s name, leaving the anchor out', () => {
        const anchor = seedAnchor('p-ex4', 's-ex4', { x: 1000, y: 500 });
        const before = idsNow('p-ex4', 's-ex4');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex4', 's-ex4'));

        const placed = placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-ex4', 's-ex4', before);
        const groups = added.filter((n) => n.type === 'group');
        const fresh = added.filter((n) => n.type !== 'group');
        expect(groups).toHaveLength(1);
        const group = groups[0]!;
        expect(placed.groupId).toBe(group.id);
        if (group.type !== 'group') throw new Error('no group was placed');
        expect(group.data.name).toBe('Fixture template');
        expect(fresh.map((n) => n.type).sort()).toEqual(['image', 'image', 'text']);
        expect(fresh.every((n) => n.parentId === group.id)).toBe(true);
        // The anchor stays where it was, outside the group.
        expect(canvasSpace.readCanvasGraph('p-ex4', 's-ex4').nodes.find((n) => n.id === anchor)?.parentId).toBeUndefined();
        const abs = absolute('p-ex4', 's-ex4');
        expect(abs.get(anchor)).toEqual({ x: 1000, y: 500 });
        // The frame wraps the new nodes alone and keeps clear of the anchor.
        const rects = fresh.map((n) => ({
          ...abs.get(n.id)!,
          width: EMPTY_NODE_SIZE.width,
          height: n.type === 'text' ? textNodeHeight(GUIDE_TEXT) : EMPTY_NODE_SIZE.height,
        }));
        const [frame] = canvasSpace.readNodePlacements('p-ex4', 's-ex4').filter((pl) => pl.type === 'group');
        expect({ x: frame!.x, y: frame!.y, width: frame!.width, height: frame!.height }).toEqual(groupRectForMembers(rects));
        expect(overlaps({ x: frame!.x, y: frame!.y, width: frame!.width ?? 0, height: frame!.height ?? 0 }, { x: 1000, y: 500, ...EMPTY_NODE_SIZE })).toBe(false);
      });

      it('makes no group for a single new node beside a top-level anchor', () => {
        const anchor = seedAnchor('p-ex4b', 's-ex4b', { x: 1000, y: 500 });
        const before = idsNow('p-ex4b', 's-ex4b');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex4b', 's-ex4b'));

        const placed = placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'character reference' }],
              [{ fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-ex4b', 's-ex4b', before);
        expect(added).toHaveLength(1);
        expect(added[0]!.parentId).toBeUndefined();
        expect(placed.groupId).toBeUndefined();
      });

      it('keeps a new node where the flow lines it up, over a neighbour on the anchor\'s left', () => {
        const anchor = seedAnchor('p-ex5', 's-ex5', { x: 1000, y: 500 });
        const before = idsNow('p-ex5', 's-ex5');
        const neighbour = { x: 1000 - LAYER_STEP_PX, y: 500, width: 100, height: 100 };
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex5', 's-ex5'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'character reference' }],
            [{ fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [neighbour],
          existing,
        );

        const [fresh] = addedSince('p-ex5', 's-ex5', before);
        // Beside the anchor, on the neighbour: closeness to the anchor comes first.
        expect(absolute('p-ex5', 's-ex5').get(fresh!.id)).toEqual({ x: 1000 - LAYER_STEP_PX, y: 500 });
        expect(absolute('p-ex5', 's-ex5').get(anchor)).toEqual({ x: 1000, y: 500 });
      });

      it('keeps a new node at its flow spot even where a reused reference sits, leaving the reference as it was', () => {
        const anchor = seedAnchor('p-ex6', 's-ex6', { x: 1000, y: 500 });
        // Exactly where the arrangement puts the second node of the column.
        const input = seed('p-ex6', 's-ex6', 'image', { x: 1000 - LAYER_STEP_PX, y: 620 }, { name: 'Hero photo' });
        canvasSpace.addEdge('p-ex6', 's-ex6', { id: `${input}->${anchor}`, source: input, target: anchor });
        const inputRect = { x: 1000 - LAYER_STEP_PX, y: 620, ...EMPTY_NODE_SIZE };
        const before = idsNow('p-ex6', 's-ex6');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: input, mention: mentionOf(input, 'Hero photo') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex6', 's-ex6'));

        placeOk(result.current,
          proposalOf(
            [
              anchorSlot([{ ref: 1 }, { text: ' and ' }, { ref: 2 }]),
              { role: 'source', type: 'image', name: 'character reference' },
              { role: 'source', type: 'image', name: 'second reference' },
            ],
            [{ fromIndex: 2, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [inputRect],
          existing,
        );

        const added = addedSince('p-ex6', 's-ex6', before);
        expect(added).toHaveLength(1);
        const abs = absolute('p-ex6', 's-ex6');
        const at = abs.get(added[0]!.id)!;
        expect(at.x).toBe(1000 - LAYER_STEP_PX);
        expect(overlaps({ ...at, ...EMPTY_NODE_SIZE }, inputRect)).toBe(true);
        expect(abs.get(input)).toEqual({ x: inputRect.x, y: inputRect.y });
      });

      it('groups only the new nodes when a template reuses a reference, leaving the reference where it was', () => {
        const anchor = seedAnchor('p-ex7', 's-ex7', { x: 1000, y: 500 });
        const input = seed('p-ex7', 's-ex7', 'image', { x: 300, y: -400 }, { name: 'Hero photo' });
        canvasSpace.addEdge('p-ex7', 's-ex7', { id: `${input}->${anchor}`, source: input, target: anchor });
        const before = idsNow('p-ex7', 's-ex7');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: input, mention: mentionOf(input, 'Hero photo') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex7', 's-ex7'));

        placeOk(result.current,
          {
            ...proposalOf(
              [
                anchorSlot([{ ref: 1 }, { text: ' with ' }, { ref: 2 }, { text: ' and ' }, { ref: 3 }]),
                { role: 'source', type: 'image', name: 'Hero photo' },
                { role: 'source', type: 'image', name: 'pose' },
                { role: 'source', type: 'image', name: 'outfit' },
              ],
              [{ fromIndex: 2, toIndex: 0, into: 'pool' }, { fromIndex: 3, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-ex7', 's-ex7', before);
        const group = added.find((n) => n.type === 'group');
        expect(group).toBeDefined();
        const fresh = added.filter((n) => n.type !== 'group');
        expect(fresh).toHaveLength(2);
        expect(fresh.every((n) => n.parentId === group!.id)).toBe(true);
        const nodes = canvasSpace.readCanvasGraph('p-ex7', 's-ex7').nodes;
        expect(nodes.find((n) => n.id === input)?.parentId).toBeUndefined();
        expect(nodes.find((n) => n.id === anchor)?.parentId).toBeUndefined();
        const abs = absolute('p-ex7', 's-ex7');
        expect(abs.get(input)).toEqual({ x: 300, y: -400 });
        expect(abs.get(anchor)).toEqual({ x: 1000, y: 500 });
      });

      it('on a second apply, puts the new nodes into the unlocked group that holds the reused template nodes', () => {
        const PAD = GROUP_PADDING;
        const anchor = seedAnchor('p-again', 's-again', { x: 1000, y: 500 });
        // The first apply's group, around the template's upstream node.
        const up = seed('p-again', 's-again', 'image', { x: PAD, y: PAD }, { name: 'Sketch', templateNode: { template: 'fx', key: 'up' } });
        const groupId = seedGroup(
          'p-again',
          's-again',
          { x: 1000 - LAYER_STEP_PX - PAD, y: 500 - PAD, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD },
          [{ id: up, position: { x: PAD, y: PAD } }],
        );
        canvasSpace.addEdge('p-again', 's-again', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-again', 's-again');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'Sketch'), instance: true }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-again', 's-again'));

        const placed = placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-again', 's-again', before);
        expect(added.some((n) => n.type === 'group')).toBe(false);
        expect(added).toHaveLength(2);
        expect(added.every((n) => n.parentId === groupId)).toBe(true);
        expect(placed.groupId).toBeUndefined();
        expect(canvasSpace.readCanvasGraph('p-again', 's-again').nodes.find((n) => n.id === anchor)?.parentId).toBeUndefined();
      });

      it('puts an input back into its place in the instance when the anchor shares the instance\'s group and was moved inside it', () => {
        const PAD = GROUP_PADDING;
        const anchor = seedAnchor('p-share', 's-share', { x: 2000, y: 2000 });
        const up = seed('p-share', 's-share', 'image', { x: PAD + LAYER_STEP_PX, y: PAD }, { name: 'Sketch', templateNode: { template: 'fx', key: 'up' } });
        // The first apply joined the anchor's group; the user then dragged the anchor further inside it.
        const groupId = seedGroup('p-share', 's-share', { x: 0, y: 0, width: 3000, height: 3000 }, [
          { id: up, position: { x: PAD + LAYER_STEP_PX, y: PAD } },
          { id: anchor, position: { x: 2000, y: 2000 } },
        ]);
        canvasSpace.addEdge('p-share', 's-share', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-share', 's-share');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'Sketch'), instance: true }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-share', 's-share'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), SKETCH, CHARACTER],
            [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const [fresh] = addedSince('p-share', 's-share', before);
        expect(fresh!.parentId).toBe(groupId);
        // One layer left of the reused node it feeds, back in its place in the instance.
        expect(absolute('p-share', 's-share').get(fresh!.id)).toEqual({ x: PAD, y: PAD });
      });

      it('puts a node back in its own cell of a column, above the reused nodes the template lists after it', () => {
        const PAD = GROUP_PADDING;
        const STEP = 194 + ROW_GAP_PX;
        const anchor = seedAnchor('p-col', 's-col', { x: 3000, y: 500 });
        const side = seed('p-col', 's-col', 'image', { x: PAD, y: PAD + STEP }, { name: 'Side', templateNode: { template: 'fx', key: 'side' } });
        const back = seed('p-col', 's-col', 'image', { x: PAD, y: PAD + 2 * STEP }, { name: 'Back', templateNode: { template: 'fx', key: 'back' } });
        const character = seed('p-col', 's-col', 'image', { x: 0, y: 2000 }, { name: 'Character' });
        const frame = { x: 1000, y: 200, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: 3 * STEP + 2 * PAD };
        seedGroup('p-col', 's-col', frame, [{ id: side, position: { x: PAD, y: PAD + STEP } }, { id: back, position: { x: PAD, y: PAD + 2 * STEP } }]);
        const before = idsNow('p-col', 's-col');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot') }],
          [1, { nodeId: side, mention: mentionOf(side, 'Side'), instance: true }],
          [2, { nodeId: back, mention: mentionOf(back, 'Back'), instance: true }],
          [3, { nodeId: character, mention: mentionOf(character, 'Character') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-col', 's-col'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'Side' }, { role: 'source', type: 'image', name: 'Back' }, { role: 'source', type: 'image', name: 'Character' }, { role: 'source', type: 'image', name: 'Front' }],
            [
              { fromIndex: 3, toIndex: 4, into: 'pool' },
              { fromIndex: 3, toIndex: 1, into: 'pool' },
              { fromIndex: 3, toIndex: 2, into: 'pool' },
              { fromIndex: 4, toIndex: 0, into: 'pool' },
              { fromIndex: 1, toIndex: 0, into: 'pool' },
              { fromIndex: 2, toIndex: 0, into: 'pool' },
            ],
          ),
          { x: 0, y: 0 },
          [],
          existing,
          [0, 2, 3, 5, 1],
        );

        const [front] = addedSince('p-col', 's-col', before);
        // Front is first in its column, one step above Side, where the first apply put it.
        expect(absolute('p-col', 's-col').get(front!.id)).toEqual({ x: frame.x + PAD, y: frame.y + PAD });
      });

      it('on a second apply, prefers the anchor\'s own group to the group the reused template nodes sit in', () => {
        const PAD = GROUP_PADDING;
        // The user dragged the anchor into a group of its own after the first apply.
        const anchor = seedAnchor('p-both', 's-both', { x: 3000 + PAD, y: 500 + PAD });
        const anchorFrame = { x: 3000, y: 500, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD };
        const anchorGroupId = seedGroup('p-both', 's-both', anchorFrame, [{ id: anchor, position: { x: PAD, y: PAD } }]);
        const up = seed('p-both', 's-both', 'image', { x: PAD, y: PAD }, { name: 'Sketch', templateNode: { template: 'fx', key: 'up' } });
        const instanceFrame = { x: 1000 - LAYER_STEP_PX - PAD, y: 500 - PAD, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD };
        canvasSpace.createGroup('p-both', 's-both', createGroupNode('grp-first-apply', { x: instanceFrame.x, y: instanceFrame.y }, instanceFrame.width, instanceFrame.height, 'u-9'), [{ id: up, position: { x: PAD, y: PAD } }]);
        canvasSpace.addEdge('p-both', 's-both', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-both', 's-both');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'Sketch'), instance: true }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-both', 's-both'));

        placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const fresh = addedSince('p-both', 's-both', before);
        expect(fresh).toHaveLength(2);
        expect(fresh.every((n) => n.parentId === anchorGroupId)).toBe(true);
        // Lined up on the anchor, so they stand within a few layers left of it, far from the reused node.
        const abs = absolute('p-both', 's-both');
        for (const n of fresh) expect(abs.get(n.id)!.x).toBeGreaterThan(3000 - 3 * LAYER_STEP_PX);
        const [kept] = canvasSpace.readNodePlacements('p-both', 's-both').filter((pl) => pl.id === 'grp-first-apply');
        expect({ x: kept!.x, y: kept!.y, width: kept!.width, height: kept!.height }).toEqual(instanceFrame);
      });

      it('on a second apply, leaves a locked group around the reused template nodes alone and groups the new nodes apart', () => {
        const PAD = GROUP_PADDING;
        // The anchor was moved away from the instance, so lining up on it and on the reused node differ.
        const anchor = seedAnchor('p-shut', 's-shut', { x: 1000, y: 3000 });
        const up = seed('p-shut', 's-shut', 'image', { x: PAD, y: PAD }, { name: 'Sketch', templateNode: { template: 'fx', key: 'up' } });
        const frame = { x: 1000 - LAYER_STEP_PX - PAD, y: 500 - PAD, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD };
        const groupId = seedGroup('p-shut', 's-shut', frame, [{ id: up, position: { x: PAD, y: PAD } }], true);
        canvasSpace.addEdge('p-shut', 's-shut', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-shut', 's-shut');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'Sketch'), instance: true }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-shut', 's-shut'));

        const placed = placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const fresh = addedSince('p-shut', 's-shut', before).filter((n) => n.type !== 'group');
        expect(fresh).toHaveLength(2);
        expect(fresh.some((n) => n.parentId === groupId)).toBe(false);
        expect(placed.groupId).toBeDefined();
        expect(fresh.every((n) => n.parentId === placed.groupId)).toBe(true);
        // No group is joined, so the flow lines up on the anchor, not on the node in the locked group.
        const abs = absolute('p-shut', 's-shut');
        for (const n of fresh) expect(abs.get(n.id)!.y).toBeGreaterThan(2000);
        const [kept] = canvasSpace.readNodePlacements('p-shut', 's-shut').filter((pl) => pl.id === groupId);
        expect({ x: kept!.x, y: kept!.y, width: kept!.width, height: kept!.height }).toEqual(frame);
      });

      it('on a second apply that only puts back an input, puts it into the group the reused template nodes sit in', () => {
        const PAD = GROUP_PADDING;
        const anchor = seedAnchor('p-input', 's-input', { x: 1000, y: 500 });
        const up = seed('p-input', 's-input', 'image', { x: PAD, y: PAD }, { name: 'Sketch', templateNode: { template: 'fx', key: 'up' } });
        const groupId = seedGroup(
          'p-input',
          's-input',
          { x: 1000 - LAYER_STEP_PX - PAD, y: 500 - PAD, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD },
          [{ id: up, position: { x: PAD, y: PAD } }],
        );
        canvasSpace.addEdge('p-input', 's-input', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-input', 's-input');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'Sketch'), instance: true }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-input', 's-input'));

        // The only new node is the input put back.
        placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), SKETCH, CHARACTER],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-input', 's-input', before);
        expect(added).toHaveLength(1);
        expect(added[0]!.parentId).toBe(groupId);
      });

      it('puts an input back into its place in the instance when the anchor was moved away from the instance\'s group', () => {
        const PAD = GROUP_PADDING;
        // The anchor was dragged far below the group its first apply made.
        const anchor = seedAnchor('p-moved', 's-moved', { x: 1000, y: 3000 });
        const up = seed('p-moved', 's-moved', 'image', { x: PAD, y: PAD }, { name: 'Sketch', templateNode: { template: 'fx', key: 'up' } });
        const frame = { x: 1000 - LAYER_STEP_PX - PAD, y: 500 - PAD, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: 194 + 2 * PAD };
        const groupId = seedGroup('p-moved', 's-moved', frame, [{ id: up, position: { x: PAD, y: PAD } }]);
        canvasSpace.addEdge('p-moved', 's-moved', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-moved', 's-moved');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'Sketch'), instance: true }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-moved', 's-moved'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), SKETCH, CHARACTER],
            [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const [fresh] = addedSince('p-moved', 's-moved', before);
        expect(fresh!.parentId).toBe(groupId);
        // Lined up on the reused node it feeds, one layer to its left, so the group stays as tall as it was.
        expect(absolute('p-moved', 's-moved').get(fresh!.id)).toEqual({ x: 1000 - 2 * LAYER_STEP_PX, y: 500 });
        const [grown] = canvasSpace.readNodePlacements('p-moved', 's-moved').filter((pl) => pl.id === groupId);
        expect(grown!.height).toBe(frame.height);
      });

      it('leaves another template\'s group around a wired reference alone, and groups the new nodes under the template\'s name', () => {
        const PAD = GROUP_PADDING;
        const anchor = seedAnchor('p-ref', 's-ref', { x: 1000, y: 500 });
        // Placed by another template, in that template's group, far from the anchor.
        const input = seed('p-ref', 's-ref', 'image', { x: PAD, y: PAD }, { name: 'Hero photo', templateNode: { template: 'other', key: 'up' } });
        const theirs = { x: -2000, y: -2000, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD };
        const groupId = seedGroup('p-ref', 's-ref', theirs, [{ id: input, position: { x: PAD, y: PAD } }]);
        canvasSpace.addEdge('p-ref', 's-ref', { id: `${input}->${anchor}`, source: input, target: anchor });
        const before = idsNow('p-ref', 's-ref');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [3, { nodeId: input, mention: mentionOf(input, 'Hero photo') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ref', 's-ref'));

        placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, { role: 'source', type: 'image', name: 'Hero photo' }],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }, { fromIndex: 3, toIndex: 1, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-ref', 's-ref', before);
        const group = added.find((n) => n.type === 'group');
        expect(group).toBeDefined();
        if (group?.type !== 'group') throw new Error('no group was placed');
        expect(group.data.name).toBe('Fixture template');
        expect(added.filter((n) => n.type !== 'group').every((n) => n.parentId === group.id)).toBe(true);
        const [frame] = canvasSpace.readNodePlacements('p-ref', 's-ref').filter((p) => p.id === groupId);
        expect({ x: frame!.x, y: frame!.y, width: frame!.width, height: frame!.height }).toEqual(theirs);
      });

      it('takes the new nodes and their group back with one undo, leaving the anchor', () => {
        const undo = canvasSpace.createCanvasUndoManager(getDoc(docName.canvasSpace('p-exundo', 's-exundo')));
        const anchor = seedAnchor('p-exundo', 's-exundo', { x: 1000, y: 500 });
        const before = idsNow('p-exundo', 's-exundo');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-exundo', 's-exundo'));
        const stacked = undo.undoStack.length;

        placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
          existing,
        );

        expect(addedSince('p-exundo', 's-exundo', before).some((n) => n.type === 'group')).toBe(true);
        expect(undo.undoStack).toHaveLength(stacked + 1);
        undo.undo();
        expect(idsNow('p-exundo', 's-exundo')).toEqual(before);
      });

      it('puts the guide one guide step left of a 9:16 anchor that already has its reference, clear of the anchor', () => {
        const anchor = seed('p-ex7', 's-ex7', 'image', { x: 1000, y: 500 }, {
          name: 'My shot',
          content: 'https://ours.example/image/tall.png',
          mediaWidth: 1080,
          mediaHeight: 1920,
        });
        const input = seed('p-ex7', 's-ex7', 'image', { x: 1000 - LAYER_STEP_PX, y: -400 }, { name: 'Hero photo' });
        canvasSpace.addEdge('p-ex7', 's-ex7', { id: `${input}->${anchor}`, source: input, target: anchor });
        const before = idsNow('p-ex7', 's-ex7');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: input, mention: mentionOf(input, 'Hero photo') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex7', 's-ex7'));

        placeOk(result.current,
          proposalOf([anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'character reference' }, GUIDE]),
          { x: 0, y: 0 },
          [{ x: 1000 - LAYER_STEP_PX, y: -400, ...EMPTY_NODE_SIZE }],
          existing,
        );

        const added = addedSince('p-ex7', 's-ex7', before);
        expect(added).toHaveLength(1);
        const at = absolute('p-ex7', 's-ex7').get(added[0]!.id)!;
        expect(at.x).toBe(1000 - GUIDE_STEP_PX);
        const anchorRect = { x: 1000, y: 500, width: EMPTY_NODE_SIZE.width, height: mediaNodeHeight(1080, 1920) };
        expect(overlaps({ ...at, width: EMPTY_NODE_SIZE.width, height: textNodeHeight(GUIDE_TEXT) }, anchorRect)).toBe(false);
      });

      it('tags each template node it places and points the guide at the anchor node', () => {
        const anchor = seedAnchor('p-ex8', 's-ex8', { x: 1000, y: 500 });
        const before = idsNow('p-ex8', 's-ex8');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-ex8', 's-ex8'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
            [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-ex8', 's-ex8', before);
        const byName = new Map(
          added.flatMap((n) => (n.type === 'group' || n.type === 'annotation' ? [] : [[n.data.name, n.id] as const])),
        );
        expect(tagOf('p-ex8', 's-ex8', byName.get('Sketch'))).toEqual({ template: 'fx', key: 'up' });
        expect(tagOf('p-ex8', 's-ex8', byName.get('Style'))).toEqual({ template: 'fx', key: 'style' });
        expect(tagOf('p-ex8', 's-ex8', byName.get('Fixture template'))).toEqual({ template: 'fx', key: 'guide', anchor });
        expect(tagOf('p-ex8', 's-ex8', anchor)).toBeUndefined();
        expect(bodyToPlainText(canvasSpace.getTextBody('p-ex8', 's-ex8', byName.get('Fixture template')!)!)).toBe(GUIDE_TEXT);
      });

      it('tags an input node the template places with its input key and its anchor', () => {
        const anchor = seedAnchor('p-in8', 's-in8', { x: 1000, y: 500 });
        const before = idsNow('p-in8', 's-in8');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-in8', 's-in8'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'Hero', templateNode: { template: 'fx', key: 'hero', input: true, anchor: 0 } }],
            [{ fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const [hero] = addedSince('p-in8', 's-in8', before);
        expect(tagOf('p-in8', 's-in8', hero!.id)).toEqual({ template: 'fx', key: 'hero', input: true, anchor });
      });

      it('points the guide of an agent proposal at the anchor node it placed', () => {
        const { result } = renderHook(() => useNodeCreation('p-ag1', 's-ag1'));

        const { nodeIds } = placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE, GUIDE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
        );

        expect(tagOf('p-ag1', 's-ag1', nodeIds[3])).toEqual({ template: 'fx', key: 'guide', anchor: nodeIds[0] });
        expect(tagOf('p-ag1', 's-ag1', nodeIds[1])).toEqual({ template: 'fx', key: 'up' });
        expect(tagOf('p-ag1', 's-ag1', nodeIds[0])).toBeUndefined();
      });

      it('stamps the edges it adds with strictly increasing createdAt, in the proposal\'s edge order', () => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(7000);
        const { result } = renderHook(() => useNodeCreation('p-ord', 's-ord'));

        const { nodeIds } = placeOk(result.current,
          {
            ...proposalOf(
              [
                { role: 'source', type: 'image', name: 'Second' },
                { role: 'source', type: 'image', name: 'First' },
                anchorSlot([{ ref: 1 }, { text: ' and ' }, { ref: 0 }]),
              ],
              [{ fromIndex: 1, toIndex: 2, into: 'pool' }, { fromIndex: 0, toIndex: 2, into: 'pool' }],
            ),
            groupName: 'Two references',
          },
          { x: 0, y: 0 },
          [],
        );
        now.mockRestore();

        const edges = canvasSpace.readCanvasGraph('p-ord', 's-ord').edges;
        const stampOf = (source: string | undefined): number | undefined =>
          edges.find((e) => e.source === source && e.target === nodeIds[2])?.createdAt;
        const first = stampOf(nodeIds[1]);
        const second = stampOf(nodeIds[0]);
        expect(typeof first).toBe('number');
        expect(second).toBeGreaterThan(first!);
      });

      it('fetches a template resource into storage once the batch is written, and not before', () => {
        const name = docName.canvasSpace('p-res1', 's-res1');
        const undo = canvasSpace.getCanvasUndoManager(getDoc(name), name);
        const seen: Array<{ present: boolean; steps: number }> = [];
        ingestUrl.mockImplementation((body) => {
          seen.push({
            present: canvasSpace.readCanvasGraph('p-res1', 's-res1').nodes.some((n) => n.id === body.node_id),
            steps: undo.undoStack.length,
          });
          return Promise.resolve({ task_id: 't-1' });
        });
        const { result } = renderHook(() => useNodeCreation('p-res1', 's-res1'));

        const { nodeIds } = placeOk(result.current,
          {
            ...proposalOf(
              [anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE],
              [{ fromIndex: 2, toIndex: 1, into: 'pool' }, { fromIndex: 1, toIndex: 0, into: 'pool' }],
            ),
            groupName: 'Fixture template',
          },
          { x: 0, y: 0 },
          [],
        );

        expect(ingestUrl).toHaveBeenCalledTimes(1);
        expect(ingestUrl).toHaveBeenCalledWith({
          template_resource: STYLE_PATH,
          project_id: 'p-res1',
          space_id: 's-res1',
          node_id: nodeIds[2],
        });
        expect(seen).toEqual([{ present: true, steps: 1 }]);
      });

      it('says the upload failed when the resource fetch is refused', async () => {
        ingestUrl.mockRejectedValue(new ApiException({ status: 429, message: 'slow down' }));
        const { result } = renderHook(() => useNodeCreation('p-res2', 's-res2'));

        placeOk(result.current,
          { ...proposalOf([anchorSlot([{ ref: 1 }]), STYLE], [{ fromIndex: 1, toIndex: 0, into: 'pool' }]), groupName: 'Fixture' },
          { x: 0, y: 0 },
          [],
        );

        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.canvas.upload.failed));
      });

      it('fetches nothing when the batch fails part way', () => {
        const stale = {
          ...proposalOf(
            [
              anchorSlot([{ text: 'from ' }, { slot: { kind: 'ref', label: 'x', note: 'y' } }] as unknown as Parameters<typeof anchorSlot>[0]),
              STYLE,
            ],
            [{ fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          groupName: 'Fixture',
        } as unknown as CanvasProposal;
        const { result } = renderHook(() => useNodeCreation('p-res3', 's-res3'));

        expect(() => placeOk(result.current, stale, { x: 0, y: 0 }, [])).toThrow();

        expect(ingestUrl).not.toHaveBeenCalled();
      });

      it('fetches again into a reused resource node that is still empty', () => {
        const anchor = seedAnchor('p-res4', 's-res4', { x: 1000, y: 500 });
        const style = seed('p-res4', 's-res4', 'image', { x: 640, y: 500 }, { name: 'Style', templateNode: { template: 'fx', key: 'style' } });
        canvasSpace.addEdge('p-res4', 's-res4', { id: `${style}->${anchor}`, source: style, target: anchor });
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: style, mention: mentionOf(style, 'Style') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-res4', 's-res4'));

        placeOk(result.current, proposalOf([anchorSlot([{ ref: 1 }]), STYLE]), { x: 0, y: 0 }, [], existing);

        expect(canvasSpace.readCanvasGraph('p-res4', 's-res4').nodes).toHaveLength(2);
        expect(ingestUrl).toHaveBeenCalledTimes(1);
        expect(ingestUrl).toHaveBeenCalledWith({
          template_resource: STYLE_PATH,
          project_id: 'p-res4',
          space_id: 's-res4',
          node_id: style,
        });
      });

      it('leaves a reused resource node alone when it holds its file or a fetch into it is running', () => {
        const anchor = seedAnchor('p-res5', 's-res5', { x: 1000, y: 500 });
        const held = seed('p-res5', 's-res5', 'image', { x: 640, y: 300 }, {
          name: 'Style',
          content: 'https://ours.example/image/style.png',
          templateNode: { template: 'fx', key: 'style' },
        });
        const running = seed('p-res5', 's-res5', 'image', { x: 640, y: 700 }, {
          name: 'Style two',
          taskCounts: { running: 1, done: 0, failed: 0, expired: 0 },
          templateNode: { template: 'fx', key: 'style' },
        });
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: held, mention: mentionOf(held, 'Style') }],
          [2, { nodeId: running, mention: mentionOf(running, 'Style two') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-res5', 's-res5'));

        placeOk(result.current,
          proposalOf([anchorSlot([{ ref: 1 }, { ref: 2 }]), STYLE, { ...STYLE, name: 'Style two' }]),
          { x: 0, y: 0 },
          [],
          existing,
        );

        expect(canvasSpace.readCanvasGraph('p-res5', 's-res5').nodes).toHaveLength(3);
        expect(ingestUrl).not.toHaveBeenCalled();
      });

      it('brings a reused upstream node back to the template and @s the resource wired only into it', () => {
        const STYLE_URL = 'https://ours.example/image/style.png';
        const anchor = seedAnchor('p-up', 's-up', { x: 1000, y: 500 });
        const up = seedAnchor('p-up', 's-up', { x: 640, y: 500 }, 'My sketch');
        const style = seed('p-up', 's-up', 'image', { x: 280, y: 500 }, {
          name: 'Style ref',
          content: STYLE_URL,
          templateNode: { template: 'fx', key: 'style' },
        });
        canvasSpace.addEdge('p-up', 's-up', { id: `${style}->${up}`, source: style, target: up });
        canvasSpace.addEdge('p-up', 's-up', { id: `${up}->${anchor}`, source: up, target: anchor });
        const upParams = { 'old-model': { ratio: '4:3' }, 'tpl-model': {} };
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'My sketch'), paramsByModel: upParams }],
          [2, { nodeId: style, mention: mentionOf(style, 'Style ref', STYLE_URL) }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-up', 's-up'));

        placeOk(result.current,
          proposalOf([anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE]),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const { nodes, edges } = canvasSpace.readCanvasGraph('p-up', 's-up');
        expect(nodes).toHaveLength(3);
        expect(edges).toHaveLength(2);
        const upstream = contentAt(nodes, up);
        expect(upstream.name).toBe('My sketch');
        expect(upstream.mode).toBe('t2i');
        expect(upstream.model).toBe('tpl-model');
        expect(upstream.paramsByModel).toEqual(upParams);
        const written = canvasSpace.getPromptFragment('p-up', 's-up', up, 't2i')!.toJSON();
        expect(written).toContain('a sketch in ');
        expect(written).toContain(`sourceNodeId="${style}"`);
        expect(written).toContain('label="Style ref"');
        expect(contentAt(nodes, style)).toMatchObject({ name: 'Style ref', content: STYLE_URL });
        expect(ingestUrl).not.toHaveBeenCalled();
      });

      it('puts the new nodes into the anchor\'s unlocked group and grows its frame to keep the padding', () => {
        const PAD = GROUP_PADDING;
        const anchor = seedAnchor('p-grow', 's-grow', { x: PAD, y: PAD });
        const groupId = seedGroup(
          'p-grow',
          's-grow',
          { x: 0, y: 0, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD },
          [{ id: anchor, position: { x: PAD, y: PAD } }],
        );
        const before = idsNow('p-grow', 's-grow');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-grow', 's-grow'));

        placeOk(result.current,
          proposalOf(
            [anchorSlot([{ text: 'from ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'character reference' }, GUIDE],
            [{ fromIndex: 1, toIndex: 0, into: 'pool' }],
          ),
          { x: 0, y: 0 },
          [],
          existing,
        );

        const added = addedSince('p-grow', 's-grow', before);
        expect(added).toHaveLength(2);
        expect(added.map((n) => n.parentId)).toEqual([groupId, groupId]);
        const abs = absolute('p-grow', 's-grow');
        expect(abs.get(anchor)).toEqual({ x: PAD, y: PAD });
        const [group] = canvasSpace.readNodePlacements('p-grow', 's-grow').filter((p) => p.type === 'group');
        const frame = { x: group!.x, y: group!.y, width: group!.width ?? 0, height: group!.height ?? 0 };
        const rects = added.map((n) => ({
          ...abs.get(n.id)!,
          width: EMPTY_NODE_SIZE.width,
          height: n.type === 'text' ? textNodeHeight(GUIDE_TEXT) : EMPTY_NODE_SIZE.height,
        }));
        expect(frame.x).toBe(Math.min(...rects.map((r) => r.x)) - PAD);
        for (const r of rects) {
          expect(r.x).toBeGreaterThanOrEqual(frame.x + PAD);
          expect(r.y).toBeGreaterThanOrEqual(frame.y + PAD);
          expect(r.x + r.width).toBeLessThanOrEqual(frame.x + frame.width - PAD);
          expect(r.y + r.height).toBeLessThanOrEqual(frame.y + frame.height - PAD);
        }
      });

      it('applies a template that places no new node into a locked group, leaving the group as it was', () => {
        const PAD = GROUP_PADDING;
        const anchor = seedAnchor('p-lock', 's-lock', { x: PAD + LAYER_STEP_PX, y: PAD });
        const input = seed('p-lock', 's-lock', 'image', { x: PAD, y: PAD }, { name: 'Hero photo' });
        const rect = { x: 0, y: 0, width: LAYER_STEP_PX + EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD };
        seedGroup('p-lock', 's-lock', rect, [
          { id: input, position: { x: PAD, y: PAD } },
          { id: anchor, position: { x: PAD + LAYER_STEP_PX, y: PAD } },
        ], true);
        canvasSpace.addEdge('p-lock', 's-lock', { id: `${input}->${anchor}`, source: input, target: anchor });
        const placementsBefore = canvasSpace.readNodePlacements('p-lock', 's-lock');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: input, mention: mentionOf(input, 'Hero photo') }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-lock', 's-lock'));

        placeOk(result.current,
          proposalOf([anchorSlot([{ text: 'pose of ' }, { ref: 1 }]), { role: 'source', type: 'image', name: 'character reference' }]),
          { x: 0, y: 0 },
          [],
          existing,
        );

        expect(canvasSpace.readNodePlacements('p-lock', 's-lock')).toEqual(placementsBefore);
        const view = contentAt(canvasSpace.readCanvasGraph('p-lock', 's-lock').nodes, anchor);
        expect(view.model).toBe('tpl-model');
        expect(canvasSpace.getPromptFragment('p-lock', 's-lock', anchor, 'i2i')!.toJSON()).toContain(`sourceNodeId="${input}"`);
      });

      it('lines a new node up left of the reused node it feeds, reading the edges already on the canvas', () => {
        const anchor = seedAnchor('p-chain', 's-chain', { x: 1000, y: 500 });
        const up = seedAnchor('p-chain', 's-chain', { x: 1000 - LAYER_STEP_PX, y: 500 }, 'My sketch');
        canvasSpace.addEdge('p-chain', 's-chain', { id: `${up}->${anchor}`, source: up, target: anchor });
        const before = idsNow('p-chain', 's-chain');
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My shot'), paramsByModel: { 'tpl-model': { ratio: '1:1' } } }],
          [1, { nodeId: up, mention: mentionOf(up, 'My sketch'), paramsByModel: { 'tpl-model': {} } }],
        ]);
        const { result } = renderHook(() => useNodeCreation('p-chain', 's-chain'));

        placeOk(result.current,
          proposalOf([anchorSlot([{ text: 'finish ' }, { ref: 1 }]), UPSTREAM, STYLE], [{ fromIndex: 2, toIndex: 1, into: 'pool' }]),
          { x: 0, y: 0 },
          [{ x: 1000 - LAYER_STEP_PX, y: 500, ...EMPTY_NODE_SIZE }],
          existing,
        );

        const [fresh] = addedSince('p-chain', 's-chain', before);
        const at = absolute('p-chain', 's-chain').get(fresh!.id)!;
        expect(at.x + EMPTY_NODE_SIZE.width).toBeLessThanOrEqual(1000 - LAYER_STEP_PX);
      });

      it('takes every write back through a temporary undo manager when one fails part way, leaving no undo step', () => {
        const PAD = GROUP_PADDING;
        const name = docName.canvasSpace('p-rb', 's-rb');
        const undo = canvasSpace.getCanvasUndoManager(getDoc(name), name);
        const anchor = seed('p-rb', 's-rb', 'audio', { x: PAD, y: PAD }, { name: 'My song' });
        canvasSpace.setNodeMode('p-rb', 's-rb', anchor, 't2m', 'old-model', { 'old-model': { length: 30 } });
        canvasSpace.setNodeModel('p-rb', 's-rb', anchor, 't2m', 'old-model', { 'old-model': { length: 30 } });
        writeProposalPrompt(canvasSpace.getPromptFragment('p-rb', 's-rb', anchor, 't2m')!, [{ text: 'old prompt' }]);
        writeProposalPrompt(canvasSpace.getLyricsFragment('p-rb', 's-rb', anchor, 't2m')!, [{ text: 'old lyrics' }]);
        const cover = seed('p-rb', 's-rb', 'image', { x: -600, y: PAD }, { name: 'Cover art' });
        canvasSpace.addEdge('p-rb', 's-rb', { id: `${cover}->${anchor}`, source: cover, target: anchor });
        seedGroup(
          'p-rb',
          's-rb',
          { x: 0, y: 0, width: EMPTY_NODE_SIZE.width + 2 * PAD, height: EMPTY_NODE_SIZE.height + 2 * PAD },
          [{ id: anchor, position: { x: PAD, y: PAD } }],
        );
        const graphBefore = canvasSpace.readCanvasGraph('p-rb', 's-rb');
        const placementsBefore = canvasSpace.readNodePlacements('p-rb', 's-rb');
        const promptBefore = canvasSpace.getPromptFragment('p-rb', 's-rb', anchor, 't2m')!.toJSON();
        const lyricsBefore = canvasSpace.getLyricsFragment('p-rb', 's-rb', anchor, 't2m')!.toJSON();
        const stacks = { undo: undo.undoStack.length, redo: undo.redoStack.length };
        const existing = new Map<number, ExistingNode>([
          [0, { nodeId: anchor, mention: mentionOf(anchor, 'My song'), paramsByModel: { 'old-model': { length: 30 }, 'tpl-model': {} } }],
        ]);
        // Growing the group is the last write of the batch, after the prompt
        // and the lyrics of the anchor have been rewritten.
        const grow = vi.spyOn(canvasSpace, 'expandGroup').mockImplementationOnce(() => {
          throw new Error('no room');
        });
        const { result } = renderHook(() => useNodeCreation('p-rb', 's-rb'));

        expect(() =>
          placeOk(result.current,
            proposalOf(
              [
                { role: 'generate', type: 'audio', name: 'Song', mode: 't2m', model: 'tpl-model', takesPrompt: true, params: {}, prompt: [{ text: 'new prompt' }] },
                { role: 'written', type: 'text', name: 'Verse', prompt: [{ text: 'la la' }] },
              ],
              [{ fromIndex: 1, toIndex: 0, into: 'lyrics' }],
            ),
            { x: 0, y: 0 },
            [],
            existing,
          ),
        ).toThrow('no room');
        grow.mockRestore();

        const graphAfter = canvasSpace.readCanvasGraph('p-rb', 's-rb');
        expect(graphAfter.nodes.map((n) => n.id).sort()).toEqual(graphBefore.nodes.map((n) => n.id).sort());
        expect(graphAfter.edges.map((e) => e.id)).toEqual(graphBefore.edges.map((e) => e.id));
        const view = contentAt(graphAfter.nodes, anchor);
        expect(view.mode).toBe('t2m');
        expect(view.model).toBe('old-model');
        expect(view.paramsByModel).toEqual({ 'old-model': { length: 30 } });
        expect(canvasSpace.getPromptFragment('p-rb', 's-rb', anchor, 't2m')!.toJSON()).toBe(promptBefore);
        expect(canvasSpace.getLyricsFragment('p-rb', 's-rb', anchor, 't2m')!.toJSON()).toBe(lyricsBefore);
        expect(canvasSpace.readNodePlacements('p-rb', 's-rb')).toEqual(placementsBefore);
        expect({ undo: undo.undoStack.length, redo: undo.redoStack.length }).toEqual(stacks);
      });
    });
  });
});
