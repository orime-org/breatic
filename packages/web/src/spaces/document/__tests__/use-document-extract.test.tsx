// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract session's life in a document (inner#2142 design 13.2): the
 * request lives until the editor goes away, not until the Space tab hides
 * (E12, E13); the request carries the script alone; a failure says why, as
 * the AI dialog's does; an insert while the connection does not yet know
 * whether it may write keeps the session (E10); the panel follows the
 * document's size.
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import * as Y from 'yjs';

import { documentBodyFragment } from '@breatic/shared';

import { buildDocumentEditor } from '@web/spaces/document/build-document-editor';
import { readSettingCards, settingCardBlock } from '@web/spaces/document/document-setting-card';
import { newSettingCards } from '@web/spaces/document/document-setting-model';
import { createDocumentUndo } from '@web/spaces/document/document-undo-blocknote';
import type { WriteAccess } from '@web/data/yjs/collab-socket';
import { useDocumentExtract, type ExtractContext } from '@web/spaces/document/use-document-extract';

const api = vi.hoisted(() => ({
  stream: vi.fn(),
  config: vi.fn(async () => ({ contextMaxChars: 100_000 })),
}));
const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() }));
const room = vi.hoisted(() => ({ canAdd: true, listeners: new Set<() => void>() }));

vi.mock('@web/data/api/text-tools', () => ({ textToolsApi: api }));
vi.mock('@web/lib/toast', () => ({ toast: toasts }));
vi.mock('@web/data/yjs/manager', () => ({ docNameOf: () => 'space-doc' }));
vi.mock('@web/features/byok/key-failure-words', () => ({ useKeyFailureWords: () => undefined }));
vi.mock('@web/data/yjs/space-write', () => ({
  canAdd: () => room.canAdd,
  checkAdd: () => (room.canAdd ? { ok: true } : { ok: false, reason: 'full' }),
  spaceRefusalMessage: () => 'full',
}));
vi.mock('@web/data/yjs/doc-size', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDocSize: () =>
    React.useSyncExternalStore(
      (listener: () => void) => {
        room.listeners.add(listener);
        return () => room.listeners.delete(listener);
      },
      () => room.canAdd,
    ),
}));

const LIN = {
  name: 'Lin Xia',
  scenes: '1',
  fields: { age: '17', gender: '', identity: '', look: '', outfit: '', personality: '' },
  suggestions: [],
};

const mounted: ReturnType<typeof buildDocumentEditor>[] = [];

beforeEach(() => {
  api.stream.mockReset();
  // The real stream resolves once its body ends; these tests end it by hand.
  api.stream.mockImplementation(() => new Promise(() => undefined));
  room.canAdd = true;
  room.listeners.clear();
  Object.values(toasts).forEach((fn) => fn.mockReset());
});

afterEach(() => {
  mounted.splice(0).forEach((editor) => editor.unmount());
  document.body.innerHTML = '';
});

/**
 * A document holding a short script, and what the hook needs from it.
 * @param writeAccess - Whether the connection may write.
 * @returns The context and a way to evict its editor.
 */
function context(writeAccess: WriteAccess = 'granted'): { ctx: ExtractContext; evict: () => void; editor: ReturnType<typeof buildDocumentEditor> } {
  const doc = new Y.Doc();
  const { manager, extension } = createDocumentUndo(doc);
  const editor = buildDocumentEditor({ fragment: documentBodyFragment(doc), extensions: [extension] });
  const root = document.createElement('div');
  document.body.appendChild(root);
  editor.mount(root);
  mounted.push(editor);
  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'Scene 1. Lin Xia waits.' }] as never);
  const evicted = new Set<() => void>();
  const ctx: ExtractContext = {
    handle: {
      editor,
      undoManager: manager,
      onEvict: (listener) => {
        evicted.add(listener);
        return () => evicted.delete(listener);
      },
    },
    projectId: 'p-1',
    spaceId: 'sp-1',
    documentName: 'Episode 1',
    writeAccess,
    styles: { styles: [], defaultId: null, words: 'ready', send: null },
    hasOtherDocument: false,
    onLanded: vi.fn(),
  };
  return { ctx, evict: () => evicted.forEach((listener) => listener()), editor };
}

/**
 * The handlers of the request the session sent.
 * @returns Its event handler, error handler and signal.
 */
async function request(): Promise<{ onEvent: (event: unknown) => void; onError: (err: unknown) => void; signal: AbortSignal }> {
  await waitFor(() => expect(api.stream).toHaveBeenCalledTimes(1));
  return api.stream.mock.calls[0]![1] as never;
}

describe('the request', () => {
  it('keeps running while the Space tab is hidden, and stops when the editor goes away', async () => {
    const { ctx, evict } = context();
    let mode: 'visible' | 'hidden' = 'visible';
    const { result, rerender } = renderHook(() => useDocumentExtract(ctx), {
      wrapper: ({ children }) => <React.Activity mode={mode}>{children}</React.Activity>,
    });
    act(() => result.current.open('character'));
    const { signal } = await request();

    mode = 'hidden';
    rerender();
    mode = 'visible';
    rerender();
    expect(signal.aborted).toBe(false);

    act(() => evict());
    expect(signal.aborted).toBe(true);
  });
});

describe('the extract request', () => {
  it('sends the script alone, with no names of the cards already here', async () => {
    const { ctx, editor } = context();
    const [card] = newSettingCards([LIN], 'character', { name: '', text: '' }, { spaceId: 'sp-1' });
    editor.insertBlocks([settingCardBlock(card!)] as never, editor.document[0]!, 'after');
    const { result } = renderHook(() => useDocumentExtract(ctx));
    act(() => result.current.open('character'));
    await request();

    expect(api.stream.mock.calls[0]![0]).not.toHaveProperty('existing');
  });
});

describe('a failure', () => {
  it('says what the server said', async () => {
    const { ctx } = context();
    const { result } = renderHook(() => useDocumentExtract(ctx));
    act(() => result.current.open('character'));
    const { onEvent } = await request();

    act(() => onEvent({ type: 'error', message: 'Not enough credits' }));

    expect(toasts.error).toHaveBeenCalledWith('Not enough credits');
    expect(result.current.session?.state).toBe('failed');
  });
});

describe('inserting', () => {
  it('keeps the session and says so while the connection does not know whether it may write', async () => {
    const { ctx } = context('unknown');
    const { result } = renderHook(() => useDocumentExtract(ctx));
    act(() => result.current.open('character'));
    const { onEvent } = await request();
    act(() => {
      onEvent({ type: 'item', item: LIN, section: 0 });
      onEvent({ type: 'done' });
    });

    act(() => result.current.insert({ kind: 'here' }));

    expect(toasts.warning).toHaveBeenCalledTimes(1);
    expect(result.current.session?.entries).toHaveLength(1);
  });

  it('keeps the list and says to refresh when the chosen film style\'s words could not be read (inner#2322)', async () => {
    const { ctx: base, editor } = context();
    const film = { stored: { id: 'film', presetId: 'noir', name: null, text: null }, name: '', text: '' };
    const ctx = { ...base, styles: { styles: [film], defaultId: 'film', words: 'failed', send: null } } as unknown as ExtractContext;
    const { result } = renderHook(() => useDocumentExtract(ctx));
    act(() => result.current.open('character'));
    const { onEvent } = await request();
    act(() => {
      onEvent({ type: 'item', item: LIN, section: 0 });
      onEvent({ type: 'done' });
    });

    act(() => result.current.insert({ kind: 'here' }));

    expect(toasts.error).toHaveBeenCalledWith('The styles could not load. Refresh the page.');
    expect(result.current.session?.entries).toHaveLength(1);
    expect(readSettingCards(editor.prosemirrorState.doc)).toHaveLength(0);
  });
});

describe('items from the sections of a long document (design 17.6)', () => {
  it('hands each item to the session with its section, so one name from two sections is one entry', async () => {
    const { ctx } = context();
    const { result } = renderHook(() => useDocumentExtract(ctx));
    act(() => result.current.open('character'));
    const { onEvent } = await request();
    act(() => {
      onEvent({ type: 'item', item: LIN, section: 0 });
      onEvent({ type: 'item', item: LIN, section: 1 });
    });

    expect(result.current.session?.entries).toHaveLength(1);
    expect(result.current.session?.entries[0]?.calls).toEqual([0, 1]);
  });
});

describe('following the document', () => {
  it('offers this document again once it has room', () => {
    room.canAdd = false;
    const { ctx } = context();
    const { result } = renderHook(() => useDocumentExtract(ctx));
    expect(result.current.herePaused).toBe(true);

    act(() => {
      room.canAdd = true;
      room.listeners.forEach((listener) => listener());
    });

    expect(result.current.herePaused).toBe(false);
  });
});

describe('the style written into the cards', () => {
  it('is the default one when the chosen style was deleted while the panel was open', async () => {
    const { ctx, editor } = context();
    const noir = { stored: { id: 'st-1', presetId: null, name: 'Noir', text: 'ink' }, name: 'Noir', text: 'ink' };
    const soft = { stored: { id: 'st-2', presetId: null, name: 'Soft', text: 'pastel' }, name: 'Soft', text: 'pastel' };
    let live: ExtractContext = { ...ctx, styles: { ...ctx.styles, styles: [noir, soft], defaultId: 'st-1' } };
    const { result, rerender } = renderHook(() => useDocumentExtract(live));
    act(() => result.current.open('character'));
    const { onEvent } = await request();
    act(() => {
      onEvent({ type: 'item', item: LIN, section: 0 });
      onEvent({ type: 'done' });
      result.current.dispatch({ type: 'style', styleId: 'st-2' });
    });

    live = { ...live, styles: { ...live.styles, styles: [noir] } };
    rerender();
    act(() => result.current.insert({ kind: 'here' }));

    expect(readSettingCards(editor.prosemirrorState.doc)[0]!.card.styleName).toBe('Noir');
  });
});

describe('what the hook hands the panel', () => {
  it('keeps its actions across renders', async () => {
    const { ctx } = context();
    const { result, rerender } = renderHook(() => useDocumentExtract(ctx));
    const first = result.current;
    act(() => result.current.open('character'));
    await request();
    rerender();

    expect(result.current.open).toBe(first.open);
    expect(result.current.insert).toBe(first.insert);
    expect(result.current.dispatch).toBe(first.dispatch);
  });
});
