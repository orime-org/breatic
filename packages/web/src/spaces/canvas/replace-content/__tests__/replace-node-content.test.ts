// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Replacing a node's content with another node's (inner#2329, design 6 and 7.2).
 *
 * The node's old content and the new one are recorded in its history first; only
 * after the server answers does the node take the new content, and then only if it
 * is still there, unlocked and writable.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { canvasPasteSchema, type CanvasNodeFields, type CanvasPasteInput, type NodeResultCell, type NodeType, type PoseScene } from '@breatic/shared';
import en from '@locales/en.json';

vi.mock('@web/data/api/canvas', () => ({ canvasApi: { paste: vi.fn() } }));
vi.mock('@web/data/yjs/space-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-write')>();
  return { ...actual, checkAdd: vi.fn(actual.checkAdd) };
});
vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

import { canvasApi } from '@web/data/api/canvas';
import { checkAdd } from '@web/data/yjs/space-write';
import { toast } from '@web/lib/toast';
import { _resetForTests, destroyDoc, docName, getDoc, hasDoc } from '@web/data/yjs/manager';
import { addNode, createCanvasUndoManager, getTextBody, removeNode, setNodeLocked } from '@web/data/yjs/canvas-space';
import { replaceNodeContent } from '@web/spaces/canvas/replace-content/replace-node-content';

const PID = '0b8f9a0e-7c1d-4f7e-9a51-6f0a5c7e1a01';
const SID = 's1';
const A = '5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b';
const B = '6f3a9d2b-4c5e-4f7a-9b0c-1d2e3f4a5b6c';

const BASE = 'https://resource-dev.breatic.cc';
const UUID = '18f58aed-b802-4243-a8ea-02d377de9679';
const A_IMG = `${BASE}/image/2026-12-01/1_${UUID}.png`;
const B_IMG = `${BASE}/image/2026-12-01/2_${UUID}.png`;
const B_IMG_2 = `${BASE}/image/2026-12-01/3_${UUID}.png`;
const A_IMG_2 = `${BASE}/image/2026-12-01/4_${UUID}.png`;
const B_VID = `${BASE}/video/2026-12-01/5_${UUID}.mp4`;
const B_COVER = `${BASE}/video/2026-12-01/5_${UUID}_cover.png`;
const A_VID = `${BASE}/video/2026-12-01/6_${UUID}.mp4`;
const A_COVER = `${BASE}/video/2026-12-01/6_${UUID}_cover.png`;

/**
 * A node fixture.
 * @param id - Its id.
 * @param type - Its type.
 * @param data - Data fields over the required defaults.
 * @returns The node.
 */
function fields(id: string, type: NodeType, data: Partial<CanvasNodeFields['data']> = {}): CanvasNodeFields {
  return {
    id,
    type,
    position: { x: id === A ? 0 : 400, y: 0 },
    data: { name: id === A ? 'A' : 'B', createdAt: 1000, createdBy: 'u1', locked: false, attachments: [], ...data },
  };
}

/**
 * A done result cell.
 * @param content - Its address.
 * @returns The cell.
 */
function done(content: string): NodeResultCell {
  return { status: 'done', result: { content, coverUrl: null, width: 640, height: 480, duration: null, mimeType: 'image/png', size: 2000 } };
}

/**
 * A node's data, as JSON.
 * @param id - The node.
 * @returns Its data, or undefined when it is gone.
 */
function dataOf(id: string): Record<string, unknown> | undefined {
  const node = getDoc(docName.canvasSpace(PID, SID)).getMap<Y.Map<unknown>>('nodesMap').get(id);
  const data = node?.get('data');
  return data instanceof Y.Map ? (data.toJSON() as Record<string, unknown>) : undefined;
}

/**
 * The single request sent to `/canvas/paste`.
 * @returns Its body.
 */
function sentBody(): CanvasPasteInput {
  expect(canvasApi.paste).toHaveBeenCalledTimes(1);
  return vi.mocked(canvasApi.paste).mock.calls[0]![0];
}

/**
 * Hold the server's answer until the test releases it.
 * @returns A function that lets the request succeed.
 */
function holdAnswer(): () => void {
  let release!: () => void;
  vi.mocked(canvasApi.paste).mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve({ media: {} } as never);
    }),
  );
  return () => release();
}

/**
 * Run a replacement of A by B.
 * @param readOnly - Whether the user is read-only by the time the answer lands.
 * @param onRecorded - Told once the history rows exist.
 * @returns The replacement's promise.
 */
function replace(readOnly: () => boolean = () => false, onRecorded: () => void = () => {}): Promise<void> {
  return replaceNodeContent({ projectId: PID, spaceId: SID, targetId: A, sourceId: B, readOnly, onRecorded });
}

beforeEach(() => {
  _resetForTests();
  vi.mocked(canvasApi.paste).mockReset();
  vi.mocked(canvasApi.paste).mockResolvedValue({ media: {} } as never);
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
});

afterEach(() => {
  _resetForTests();
});

describe('replaceNodeContent: media nodes', () => {
  it('gives A what the ledger holds for B where B lacks it, in its results too (inner#2379)', async () => {
    const none = { coverUrl: null, width: null, height: null, duration: null, mimeType: 'video/mp4', size: 5 };
    const facts = { ...none, coverUrl: B_COVER, width: 1920, height: 1080, duration: 9 };
    addNode(PID, SID, fields(A, 'video', { content: A_VID } as never));
    addNode(PID, SID, fields(B, 'video', {
      content: B_VID, results: [{ status: 'done', result: { content: B_VID, ...none } }, { status: 'done', result: { content: A_VID, ...none } }], selectedResult: 0,
    } as never));
    vi.mocked(canvasApi.paste).mockResolvedValue({ map: {}, media: { [B_VID]: facts, [A_VID]: facts } });

    await replace();

    expect(dataOf(A)).toMatchObject({
      content: B_VID, coverUrl: B_COVER, mediaWidth: 1920, mediaHeight: 1080, duration: 9,
      results: [{ result: { duration: 9 } }, { result: { duration: 9 } }],
    });
  });

  it('gives A the content and media fields of B and keeps everything that is A', async () => {
    addNode(PID, SID, fields(A, 'image', { content: A_IMG, mediaWidth: 100, mediaHeight: 100, mimeType: 'image/png', prompt: 'keep me' } as never));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG, mediaWidth: 800, mediaHeight: 600, mimeType: 'image/webp', size: 5000 } as never));
    const before = dataOf(B);

    await replace();

    const a = dataOf(A)!;
    expect(a.content).toBe(B_IMG);
    expect(a).toMatchObject({ mediaWidth: 800, mediaHeight: 600, mimeType: 'image/webp', size: 5000 });
    expect(a).toMatchObject({ name: 'A', createdBy: 'u1', prompt: 'keep me' });
    expect(a.locked).not.toBe(true);
    expect(dataOf(B)).toEqual(before);
  });

  it('records A old and A new in A history in one request the server accepts, old first', async () => {
    addNode(PID, SID, fields(A, 'image', { content: A_IMG }));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG }));

    await replace();

    const body = sentBody();
    expect(canvasPasteSchema.safeParse(body).success).toBe(true);
    expect(body.project_id).toBe(PID);
    expect(body.history.map((item) => [item.node_id, item.content])).toEqual([
      [A, A_IMG],
      [A, B_IMG],
    ]);
    expect(body.urls).toEqual(expect.arrayContaining([A_IMG, B_IMG]));
  });

  it('carries B cover onto a video A', async () => {
    addNode(PID, SID, fields(A, 'video', { content: A_VID, coverUrl: A_COVER }));
    addNode(PID, SID, fields(B, 'video', { content: B_VID, coverUrl: B_COVER, duration: 4 } as never));

    await replace();

    expect(dataOf(A)).toMatchObject({ content: B_VID, coverUrl: B_COVER, duration: 4 });
    expect(sentBody().pairs).toEqual(expect.arrayContaining([{ url: B_VID, cover: B_COVER }]));
  });

  it('carries the Motion link of a video B, which belongs to its content', async () => {
    const link = { spaceId: 'motion-space', executionId: 'run-1', videoUrl: B_VID };
    addNode(PID, SID, fields(A, 'video', { content: A_VID, coverUrl: A_COVER }));
    addNode(PID, SID, fields(B, 'video', { content: B_VID, coverUrl: B_COVER, sourceAnimation: link } as never));

    await replace();

    expect(dataOf(A)!.sourceAnimation).toEqual(link);
  });

  it('drops the Motion link A had when B has none', async () => {
    const link = { spaceId: 'motion-space', executionId: 'run-1', videoUrl: A_VID };
    addNode(PID, SID, fields(A, 'video', { content: A_VID, coverUrl: A_COVER, sourceAnimation: link } as never));
    addNode(PID, SID, fields(B, 'video', { content: B_VID, coverUrl: B_COVER }));

    await replace();

    expect(dataOf(A)!.sourceAnimation).toBeUndefined();
  });

  // inner#2410: `data.draft` describes the video itself, so it goes with the content.
  it('carries the draft a video B shows onto A', async () => {
    const draft = { taskId: 'task-d', resultIndex: 0, createdAt: '2026-12-14T12:00:00.000Z', duration: 8, aspectRatio: '9:16', videoSeconds: 0 };
    addNode(PID, SID, fields(A, 'video', { content: A_VID, coverUrl: A_COVER }));
    addNode(PID, SID, fields(B, 'video', { content: B_VID, coverUrl: B_COVER, draft } as never));

    await replace();

    expect(dataOf(A)).toMatchObject({ content: B_VID });
    expect(dataOf(A)!.draft).toEqual(draft);
  });

  it('carries the figures of a pose image B onto A, and drops the ones A had when B has none (inner#1827)', async () => {
    const pose: PoseScene = { v: 1, w: 1024, h: 1024, figures: [{ id: 1, kind: 'dog', facing: 'right', preset: 'stand', build: 1, size: 1, x: 0.5, y: 0.5, bones: { body: [0, 1], neck: [0, 1], head: [0, 1], tail: [0, 1], rF1: [0, 1], rF2: [0, 1], lF1: [0, 1], lF2: [0, 1], rH1: [0, 1], rH2: [0, 1], lH1: [0, 1], lH2: [0, 1] } }] };
    addNode(PID, SID, fields(A, 'image', { content: A_IMG }));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG, pose }));
    await replace();
    expect(dataOf(A)).toMatchObject({ content: B_IMG, pose });
    _resetForTests();
    addNode(PID, SID, fields(A, 'image', { content: A_IMG, pose }));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG }));
    await replace();
    expect(dataOf(A)).not.toHaveProperty('pose');
  });

  it('drops the draft A showed when B shows none', async () => {
    const draft = { taskId: 'task-d', resultIndex: 0, createdAt: '2026-12-14T12:00:00.000Z', duration: 8, aspectRatio: '9:16', videoSeconds: 0 };
    addNode(PID, SID, fields(A, 'video', { content: A_VID, coverUrl: A_COVER, draft } as never));
    addNode(PID, SID, fields(B, 'video', { content: B_VID, coverUrl: B_COVER }));

    await replace();

    expect(dataOf(A)).toMatchObject({ content: B_VID });
    expect(dataOf(A)!.draft).toBeUndefined();
  });

  it('carries B done results and its selection, leaving the failed ones behind', async () => {
    addNode(PID, SID, fields(A, 'image', { content: A_IMG }));
    addNode(PID, SID, fields(B, 'image', {
      content: B_IMG_2,
      results: [done(B_IMG), { status: 'failed', reason: 'Timed out.' }, done(B_IMG_2)],
      selectedResult: 2,
    } as never));

    await replace();

    expect(dataOf(A)).toMatchObject({ content: B_IMG_2, results: [done(B_IMG), done(B_IMG_2)], selectedResult: 1 });
  });

  it('drops A strip when B has none, after recording every done result A held', async () => {
    addNode(PID, SID, fields(A, 'image', {
      content: A_IMG,
      results: [done(A_IMG), done(A_IMG_2), { status: 'failed', reason: 'Refused.' }],
      selectedResult: 0,
    } as never));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG }));

    await replace();

    const a = dataOf(A)!;
    expect(a.content).toBe(B_IMG);
    expect(a.results).toBeUndefined();
    expect(a.selectedResult).toBeUndefined();
    const recorded = sentBody().history.filter((item) => item.node_id === A).map((item) => item.content);
    expect(recorded).toEqual(expect.arrayContaining([A_IMG, A_IMG_2, B_IMG]));
  });

  it('is not a step of the canvas undo stack', async () => {
    addNode(PID, SID, fields(A, 'image', { content: A_IMG }));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG }));
    const undo = createCanvasUndoManager(getDoc(docName.canvasSpace(PID, SID)));

    await replace();

    expect(undo.undoStack).toHaveLength(0);
    undo.destroy();
  });
});

describe('replaceNodeContent: when the server says no or A changes meanwhile', () => {
  beforeEach(() => {
    addNode(PID, SID, fields(A, 'image', { content: A_IMG }));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG }));
  });

  it('replaces A while one of its own tasks is still running', async () => {
    addNode(PID, SID, fields(A, 'image', { content: A_IMG, taskCounts: { running: 1, done: 0, failed: 0, expired: 0 } }));
    addNode(PID, SID, fields(B, 'image', { content: B_IMG }));

    await replace();

    expect(dataOf(A)?.content).toBe(B_IMG);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('says it failed and leaves A as it was when the request fails', async () => {
    vi.mocked(canvasApi.paste).mockRejectedValue(new Error('403'));

    await replace();

    expect(dataOf(A)!.content).toBe(A_IMG);
    expect(toast.error).toHaveBeenCalledWith(en.canvas.replaceContent.failed);
  });

  it('writes nothing when A is deleted before the answer lands', async () => {
    const release = holdAnswer();
    const pending = replace();
    removeNode(PID, SID, A);
    release();
    await pending;

    expect(dataOf(A)).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('warns and writes nothing when A is locked before the answer lands', async () => {
    const release = holdAnswer();
    const pending = replace();
    setNodeLocked(PID, SID, A, true);
    release();
    await pending;

    expect(dataOf(A)!.content).toBe(A_IMG);
    expect(toast.warning).toHaveBeenCalledWith(en.canvas.gate.locked, expect.anything());
  });

  it('writes nothing when the user became read-only before the answer lands', async () => {
    const release = holdAnswer();
    let readOnly = false;
    const pending = replace(() => readOnly);
    readOnly = true;
    release();
    await pending;

    expect(dataOf(A)!.content).toBe(A_IMG);
  });

  it('tells the caller once the history rows exist, so an open history panel reads them', async () => {
    const onRecorded = vi.fn();

    await replace(() => false, onRecorded);

    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it('tells the caller nothing when the request fails', async () => {
    vi.mocked(canvasApi.paste).mockRejectedValue(new Error('403'));
    const onRecorded = vi.fn();

    await replace(() => false, onRecorded);

    expect(onRecorded).not.toHaveBeenCalled();
  });

  it('leaves no document behind when the Space was closed before the answer lands', async () => {
    const release = holdAnswer();
    const pending = replace();
    destroyDoc(docName.canvasSpace(PID, SID));
    release();
    await pending;

    expect(hasDoc(docName.canvasSpace(PID, SID))).toBe(false);
  });

  it('sends nothing and writes nothing when the Space cannot take new content', async () => {
    vi.mocked(checkAdd).mockReturnValueOnce({ ok: false, reason: 'full' } as never);

    await replace();

    expect(canvasApi.paste).not.toHaveBeenCalled();
    expect(dataOf(A)!.content).toBe(A_IMG);
  });

  it('sends nothing when B is gone', async () => {
    removeNode(PID, SID, B);

    await replace();

    expect(canvasApi.paste).not.toHaveBeenCalled();
    expect(dataOf(A)!.content).toBe(A_IMG);
  });
});

/**
 * Put a body into a text node: one paragraph of plain words and one of bold words.
 * @param id - The text node.
 * @param plain - The plain words.
 * @param bold - The bold words.
 */
function writeBody(id: string, plain: string, bold: string): void {
  const doc = getDoc(docName.canvasSpace(PID, SID));
  const body = getTextBody(PID, SID, id)!;
  doc.transact(() => {
    body.delete(0, body.length);
    const first = new Y.XmlElement('paragraph');
    first.insert(0, [new Y.XmlText(plain)]);
    const second = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    second.insert(0, [text]);
    body.insert(0, [first, second]);
    text.insert(0, bold, { bold: {} });
  });
}

describe('replaceNodeContent: text nodes', () => {
  it('gives A the body of B with its formatting, seen the same by a collaborator', async () => {
    addNode(PID, SID, fields(A, 'text'));
    addNode(PID, SID, fields(B, 'text'));
    writeBody(A, 'old words', 'old bold');
    writeBody(B, 'new words', 'new bold');

    await replace();

    const doc = getDoc(docName.canvasSpace(PID, SID));
    expect(getTextBody(PID, SID, A)!.toJSON()).toBe(getTextBody(PID, SID, B)!.toJSON());
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const peerBody = (peer.getMap<Y.Map<unknown>>('nodesMap').get(A)!.get('data') as Y.Map<unknown>).get('body') as Y.XmlFragment;
    expect(peerBody.toJSON()).toBe(getTextBody(PID, SID, B)!.toJSON());
    peer.destroy();
  });

  it('is not a step of the canvas undo stack', async () => {
    addNode(PID, SID, fields(A, 'text'));
    addNode(PID, SID, fields(B, 'text'));
    writeBody(A, 'old words', 'old bold');
    writeBody(B, 'new words', 'new bold');
    const undo = createCanvasUndoManager(getDoc(docName.canvasSpace(PID, SID)));

    await replace();

    expect(undo.undoStack).toHaveLength(0);
    undo.destroy();
  });

  it('records A old words and the new words as text history', async () => {
    addNode(PID, SID, fields(A, 'text'));
    addNode(PID, SID, fields(B, 'text'));
    writeBody(A, 'old words', 'old bold');
    writeBody(B, 'new words', 'new bold');

    await replace();

    expect(sentBody().history).toEqual([
      { node_id: A, kind: 'text', content: 'old words\nold bold' },
      { node_id: A, kind: 'text', content: 'new words\nnew bold' },
    ]);
  });
});
