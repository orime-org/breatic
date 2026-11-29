// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2226 — the document Space taking up the canvas inserts sent to it:
 * none taken before there is an editor and a settled write permission, each
 * landed with the body's canvas upload sink, and every way it can end told
 * with a toast and cleared from the queue.
 */

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WriteAccess } from '@web/data/yjs/collab-socket';
import { serializeClipboard, type ClipboardPayload } from '@web/spaces/canvas/node-clipboard';
import { useDocumentCanvasInserts } from '@web/stores/document-canvas-inserts';

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const insertCanvasAtEnd = vi.hoisted(() => vi.fn());
vi.mock('@web/spaces/document/document-canvas-insert', () => ({ insertCanvasAtEnd }));

const { useDocumentCanvasInsertPickup } = await import('@web/spaces/document/use-document-canvas-insert-pickup');

const SINK = { start: vi.fn(), notPasted: vi.fn() };
const HANDLE = { editor: { isEditable: true }, undoManager: {}, canvasInsert: SINK, surface: document.createElement('div') } as never;
const PAYLOAD = { version: 2, picked: [], nodes: [], edges: [] } as unknown as ClipboardPayload;
const CLIPBOARD = serializeClipboard(PAYLOAD);

interface Props {
  handle: unknown;
  writeAccess: WriteAccess;
  unbuildable: boolean;
}

/**
 * Runs the pickup for document `d1`.
 * @param initial - The first props.
 * @returns A way to rerender.
 */
function run(initial: Props): (next: Props) => void {
  const { rerender } = renderHook(
    (p: Props) => useDocumentCanvasInsertPickup('d1', p.handle as never, p.writeAccess, p.unbuildable),
    { initialProps: initial },
  );
  return rerender;
}

/**
 * Queues an insert for `d1`.
 * @returns Its id.
 */
function queue(): string {
  let id = '';
  act(() => {
    id = useDocumentCanvasInserts.getState().queue('d1', CLIPBOARD);
  });
  return id;
}

const pending = (): ReturnType<typeof useDocumentCanvasInserts.getState>['pending'] => useDocumentCanvasInserts.getState().pending;

beforeEach(() => {
  useDocumentCanvasInserts.getState().reset();
  insertCanvasAtEnd.mockReset();
  insertCanvasAtEnd.mockReturnValue({ outcome: 'inserted' });
  toast.warning.mockReset();
  toast.error.mockReset();
});

describe('a canvas insert waiting on its document', () => {
  it('waits for the editor and for the connection to say whether it may write', () => {
    const rerender = run({ handle: null, writeAccess: 'unknown', unbuildable: false });
    const id = queue();
    rerender({ handle: HANDLE, writeAccess: 'unknown', unbuildable: false });

    expect(insertCanvasAtEnd).not.toHaveBeenCalled();
    expect(pending()[id]).toBeDefined();
  });

  it('lands with the body\'s canvas upload sink once it may write, and leaves the queue', () => {
    run({ handle: HANDLE, writeAccess: 'granted', unbuildable: false });
    queue();

    expect(insertCanvasAtEnd).toHaveBeenCalledWith(HANDLE, PAYLOAD, SINK);
    expect(pending()).toEqual({});
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('lands each insert once, however often the effect runs again', () => {
    renderHook(
      () => useDocumentCanvasInsertPickup('d1', HANDLE as never, 'granted', false),
      { reactStrictMode: true },
    );
    queue();

    expect(insertCanvasAtEnd).toHaveBeenCalledTimes(1);
  });

  it('lands an insert waiting before the document mounts once, however often the mount effect runs', () => {
    queue();
    renderHook(
      () => useDocumentCanvasInsertPickup('d1', HANDLE as never, 'granted', false),
      { reactStrictMode: true },
    );

    expect(insertCanvasAtEnd).toHaveBeenCalledTimes(1);
  });

  it('only waits for a document that is not its own', () => {
    run({ handle: HANDLE, writeAccess: 'granted', unbuildable: false });
    act(() => {
      useDocumentCanvasInserts.getState().queue('d2', CLIPBOARD);
    });

    expect(insertCanvasAtEnd).not.toHaveBeenCalled();
  });

  it('says the document is view-only when the connection may not write', () => {
    run({ handle: HANDLE, writeAccess: 'denied', unbuildable: false });
    queue();

    expect(insertCanvasAtEnd).not.toHaveBeenCalled();
    expect(pending()).toEqual({});
    expect(toast.warning).toHaveBeenCalledWith('You can only view this Document right now.');
  });

  it('fails when what was queued is not a canvas selection', () => {
    run({ handle: HANDLE, writeAccess: 'granted', unbuildable: false });
    act(() => {
      useDocumentCanvasInserts.getState().queue('d1', 'not a clipboard');
    });

    expect(insertCanvasAtEnd).not.toHaveBeenCalled();
    expect(pending()).toEqual({});
    expect(toast.error).toHaveBeenCalledWith('Could not insert. Try again.');
  });

  it('fails when the editor cannot be built, or the body has no uploads for its media', () => {
    run({ handle: null, writeAccess: 'granted', unbuildable: true });
    queue();
    expect(pending()).toEqual({});
    expect(toast.error).toHaveBeenCalledWith('Could not insert. Try again.');

    toast.error.mockReset();
    insertCanvasAtEnd.mockReturnValue({ outcome: 'noUploads' });
    run({ handle: HANDLE, writeAccess: 'granted', unbuildable: false });
    queue();
    expect(pending()).toEqual({});
    expect(toast.error).toHaveBeenCalledWith('Could not insert. Try again.');
  });
});
