// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { LOCAL_AGENT_COLLAB_TOKEN } from '@breatic/shared';

vi.mock('@web/data/yjs/collab-failure-report', () => ({ reportCollabFailure: vi.fn() }));
vi.mock('@hocuspocus/provider', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/message-socket')).messageSocketModule(await importOriginal()));

import {
  authenticatedFrame, idle, recordingSockets, statelessFrame, step1Frame, step2Frame, type RecordingSocket,
} from '@web/data/yjs/__tests__/helpers/message-socket';
import { addNode, getCanvasUndoManager, readNodes, runCanvasUndoBatch } from '@web/data/yjs/canvas-space';
import { readDocConnection, readDocProvider, workAsLocalAgent, _resetCollabSocketForTests } from '@web/data/yjs/collab-socket';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { waitForUploadEnding } from '@web/data/upload/upload-status';
import { destroyDoc, docName, getDoc, hasDoc, _resetForTests } from '@web/data/yjs/manager';
import { holdSpaces } from '@web/pages/agent-host/space-hold';
import { createEmptyNode } from '@web/spaces/canvas/node-factory';

const CANVAS = docName.canvasSpace('p1', 's1');
const server = new Y.Doc();

/** Answer the handshake of a document on the newest socket. */
async function handshake(name = CANVAS): Promise<RecordingSocket> {
  const socket = recordingSockets.at(-1);
  if (socket === undefined) throw new Error('no socket');
  socket.open();
  await Promise.resolve();
  socket.receive(authenticatedFrame(name));
  socket.receive(step1Frame(name, server));
  socket.receive(step2Frame(name, server, getDoc(name)));
  await idle();
  return socket;
}

beforeEach(() => { recordingSockets.length = 0; workAsLocalAgent(); });
afterEach(() => { _resetCollabSocketForTests(); clearAllDocSizes(); _resetForTests(); });

describe('holdSpaces', () => {
  it('connects as a local Agent, keeps one connection for the run, and lets it go with the document kept', async () => {
    const hold = holdSpaces('p1', 1000);
    const opening = hold.open(CANVAS);
    expect(readDocProvider(CANVAS)?.configuration.token).toBe(LOCAL_AGENT_COLLAB_TOKEN);
    await handshake();
    const { doc } = await opening;
    expect((await hold.open(CANVAS)).provider).toBe(readDocProvider(CANVAS));
    runCanvasUndoBatch('p1', 's1', { kind: 'add' }, () => addNode('p1', 's1', createEmptyNode('image', { x: 0, y: 0 }, 'u1')));
    hold.release();
    await idle();
    expect(readDocProvider(CANVAS)).toBeNull();
    expect(hasDoc(CANVAS)).toBe(true);

    const later = holdSpaces('p1', 1000);
    const again = later.open(CANVAS);
    await handshake();
    expect((await again).doc).toBe(doc);
    getCanvasUndoManager(doc, CANVAS).undo();
    expect(readNodes(doc)).toHaveLength(0);
  });

  it('hears how uploads ended for as long as the run holds the Project document', async () => {
    const meta = docName.projectMeta('p1');
    const hold = holdSpaces('p1', 1000);
    const opening = hold.open(meta, false);
    const socket = await handshake(meta);
    await opening;
    const ended = (key: string): void => socket.receive(statelessFrame(meta, JSON.stringify({ t: 'upload:ended', key, status: { key, state: 'completed', result: {} } })));
    const ending = waitForUploadEnding('a.png');
    ended('a.png');
    expect(await ending).toMatchObject({ state: 'completed' });
    const stop = new AbortController();
    const later = waitForUploadEnding('b.png', stop.signal);
    hold.release();
    ended('b.png');
    stop.abort();
    await expect(later).rejects.toThrow('cancelled');
  });

  it('is saved once collab says so', async () => {
    const hold = holdSpaces('p1', 1000);
    const opening = hold.open(CANVAS);
    const socket = await handshake();
    const held = await opening;
    held.doc.getMap('nodesMap').set('n1', new Y.Map());
    let saved = false;
    const saving = hold.saved(held).then(() => { saved = true; });
    await idle();
    expect(saved).toBe(false);
    const request = socket.frames.findLast((frame) => frame.name === CANVAS && frame.kind === 'stateless');
    const { id } = JSON.parse(request?.kind === 'stateless' ? request.payload : '{}') as { id: string };
    socket.receive(statelessFrame(CANVAS, JSON.stringify({ type: 'sync:confirmed', id, ok: true })));
    await saving;
  });

  it('takes a run that ends before collab answered for no refusal: the document keeps what was written', async () => {
    const hold = holdSpaces('p1', 1000);
    const opening = hold.open(CANVAS);
    await handshake();
    const held = await opening;
    held.doc.getMap('nodesMap').set('n1', new Y.Map());
    const saving = hold.saved(held);
    hold.release();
    await saving;
    expect(getDoc(CANVAS)).toBe(held.doc);
    expect(held.doc.getMap('nodesMap').has('n1')).toBe(true);
  });

  it('is turned away when the document was rebuilt without what was written', async () => {
    const hold = holdSpaces('p1', 1000);
    const opening = hold.open(CANVAS);
    await handshake();
    const held = await opening;
    held.doc.getMap('nodesMap').set('n1', new Y.Map());
    const saving = hold.saved(held);
    destroyDoc(CANVAS);
    hold.release();
    await expect(saving).rejects.toThrow('no room');
  });

  it('waits for the role again while the connection is coming back, and calls nobody a viewer over it', async () => {
    const hold = holdSpaces('p1', 200);
    const opening = hold.open(CANVAS);
    const first = await handshake();
    await opening;
    first.drop();
    await vi.waitFor(() => { expect(readDocConnection(CANVAS)?.writeAccess).toBe('unknown'); });
    const again = hold.open(CANVAS);
    await handshake();
    await expect(again).resolves.toMatchObject({ name: CANVAS });
  });

  it('says the Space could not be opened when the role stays unknown', async () => {
    const hold = holdSpaces('p1', 30);
    const opening = hold.open(CANVAS);
    const first = await handshake();
    await opening;
    first.drop();
    await vi.waitFor(() => { expect(readDocConnection(CANVAS)?.writeAccess).toBe('unknown'); });
    await expect(hold.open(CANVAS)).rejects.toThrow('could not be opened');
  });

  it('refuses a Space that does not arrive', async () => {
    await expect(holdSpaces('p1', 5).open(CANVAS)).rejects.toThrow('could not be opened');
  });
});
