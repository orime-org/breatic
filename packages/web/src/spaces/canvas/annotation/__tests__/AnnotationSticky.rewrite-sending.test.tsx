// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Rewriting a sticky, or a reply on it, while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-11-2291-annotation-sending-all`). Save closes the rewrite box at once, and the entry itself shows the new
 * words in place of the document's, as `annotation-send-entry` (`data-status` `sending` or `failed`) inside the
 * entry, with no menu while it waits. Written, the document's words are the new ones; refused or unanswered, Retry
 * sends it again and Discard goes back to what the document says. Each entry's rewrite waits on its own.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import type { AnnotationNodeView } from '@web/data/yjs/node-view';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import type { SocketState } from '@web/data/yjs/use-socket';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { FakeRpcProvider, type RpcAnswer, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';
import { enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { AnnotationSticky } from '@web/spaces/canvas/annotation/AnnotationSticky';
import { NOTE_REGION_MAX_HEIGHT } from '@web/spaces/canvas/annotation/caps';
import { AnnotationNamesContext } from '@web/spaces/canvas/annotation/names';
import { CanvasActionsContext } from '@web/spaces/canvas/canvas-actions';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { useCanvasStore } from '@web/stores/canvas';
import { canvasSessions } from '@web/stores/canvas-session';
import { useCurrentUserStore } from '@web/stores/current-user';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';
import { statusWordPlace } from '@web/features/annotation-send/__tests__/status-word';

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));

const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast }));

const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));

const ME = 'u-me';
const NAMES = new Map([[ME, { id: ME, name: 'Mika', email: '' }]]);
const REFUSED: RpcAnswer = { ok: false, error: { code: 'FORBIDDEN', message: 'locked' } };

/** One entry of the sticky, and what its rewrite is. */
interface Rewritten {
  /** The entry's test id. */
  entry: string;
  /** What the document says. */
  written: string;
  /** What the user rewrites it to. */
  words: string;
  /** What the request carries beside the node and the words. */
  names: Record<string, string>;
}

const BODY: Rewritten = { entry: 'annotation-sticky-body', written: 'a cooler shot here', words: 'a slower pan here', names: {} };
const REPLY: Rewritten = { entry: 'annotation-sticky-reply-r1', written: 'or warmer', words: 'or darker', names: { replyId: 'r1' } };

/**
 * My sticky with a reply of mine, as the document holds it.
 * @param content - Its words.
 * @param replies - Its replies' words, by id.
 * @returns The node view.
 */
function sticky(content: string = BODY.written, replies: Record<string, string> = { r1: REPLY.written }): AnnotationNodeView {
  return {
    content,
    createdBy: ME,
    createdAt: 1_757_000_000_000,
    replies: Object.entries(replies).map(([id, words], index) => ({ id, content: words, createdBy: ME, createdAt: 1_757_000_000_100 + index })),
  };
}

let provider: FakeRpcProvider;

/**
 * The sticky as the canvas mounts it, for a Commenter, whose canvas body is read-only.
 * @param data - What the document holds.
 * @returns The element.
 */
function tree(data: AnnotationNodeView): React.JSX.Element {
  const state: SocketState = {
    provider: provider as never,
    synced: true,
    hasEverSynced: true,
    status: 'connected',
    writeAccess: 'denied',
    authFailedReason: null,
  };
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SpaceConnectionContext.Provider value={state}>
        <CanvasContext.Provider value={{ projectId: 'p1', spaceId: 's1', readOnly: true, myRole: 'commenter', caretProvider: provider as never }}>
          <CanvasActionsContext.Provider
            value={{
              renameNode: () => undefined,
              deleteEdge: () => undefined,
              deleteNode: () => undefined,
              activateNodeUpload: () => undefined,
              commitGroupResize: () => undefined,
              reportGroupResize: () => undefined,
              beginGroupResize: () => undefined,
            }}
          >
            <AnnotationNamesContext.Provider value={NAMES}>
              <AnnotationSticky data={data} nodeId='n1' locked={false} />
            </AnnotationNamesContext.Provider>
          </CanvasActionsContext.Provider>
        </CanvasContext.Provider>
      </SpaceConnectionContext.Provider>
    </QueryClientProvider>
  );
}

/**
 * Open an entry's rewrite box and put its new words in.
 * @param what - The entry.
 * @returns The box.
 */
async function write(what: Rewritten): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(screen.getByTestId(`${what.entry}-menu`));
  await user.click(screen.getByTestId(`${what.entry}-edit`));
  const box = screen.getByTestId(`${what.entry}-input`);
  fillMentionBox(box, what.words);
  return box;
}

/**
 * Rewrite an entry and press Save, collab not having answered yet.
 * @param what - The entry.
 * @returns The request sent, the newest one.
 */
async function rewrite(what: Rewritten): Promise<SentRequest> {
  await write(what);
  const before = provider.annotationRequests().length;
  fireEvent.click(screen.getByTestId(`${what.entry}-save`));
  return vi.waitFor(() => {
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(before + 1);
    return requests.at(-1)!;
  });
}

/**
 * Answer a request inside act.
 * @param request - The request.
 * @param reply - What collab says.
 */
async function answer(request: SentRequest, reply: RpcAnswer): Promise<void> {
  await act(async () => {
    provider.answer(request, reply);
    await new Promise((done) => setTimeout(done, 0));
  });
}

/**
 * What an entry shows.
 * @param what - The entry.
 * @returns The status of the rewrite waiting on it, if any, whether the new words and the document's are there, and whether its menu and its box are.
 */
function shown(what: Rewritten): { status: string | undefined; words: boolean; written: boolean; menu: boolean; box: boolean } {
  const entry = screen.getByTestId(what.entry);
  return {
    status: within(entry).queryByTestId('annotation-send-entry')?.dataset.status,
    words: (entry.textContent ?? '').includes(what.words),
    written: (entry.textContent ?? '').includes(what.written),
    menu: within(entry).queryByTestId(`${what.entry}-menu`) !== null,
    box: within(entry).queryByTestId(`${what.entry}-input`) !== null,
  };
}

const SENDING = { status: 'sending', words: true, written: false, menu: false, box: false };
const FAILED = { ...SENDING, status: 'failed' };
const AS_WRITTEN = { status: undefined, words: false, written: true, menu: true, box: false };
const REWRITTEN = { status: undefined, words: true, written: false, menu: true, box: false };

beforeEach(() => {
  provider = new FakeRpcProvider();
  connection.provider = provider;
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  useCurrentUserStore.setState({
    user: { id: ME, name: 'Mika', email: 'mika@example.com', personalStudio: null, membershipTier: 'base' },
  });
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  clearAllDocSizes();
  vi.useRealTimers();
  vi.clearAllMocks();
  useCurrentUserStore.setState({ user: null });
});

describe.each([['the note', BODY], ['a reply', REPLY]] as const)('rewriting %s while collab answers (A13)', (_which, what) => {
  it('closes the box on Save and shows the new words as sending in the entry\'s place, with no menu', async () => {
    render(tree(sticky()));
    await write(what);
    fireEvent.click(screen.getByTestId(`${what.entry}-save`));
    expect(shown(what)).toEqual(SENDING);
    // In the entry's own place, not at the end of the thread as a new reply.
    expect(screen.getAllByTestId('annotation-send-entry')).toHaveLength(1);
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:edit');
    expect(request.payload).toEqual({ spaceId: 's1', nodeId: 'n1', ...what.names, body: what.words });
  });

  it('closes it on Enter too', async () => {
    render(tree(sticky()));
    fireEvent.keyDown(await write(what), { key: 'Enter' });
    expect(shown(what)).toEqual(SENDING);
  });

  it('shows the document\'s new words and its menu once written, and tells whoever it newly mentions', async () => {
    const view = render(tree(sticky()));
    const request = await rewrite(what);
    expect(shown(what)).toEqual(SENDING);
    expect(notify).not.toHaveBeenCalled();
    // Collab broadcasts what it wrote before it answers.
    view.rerender(tree(what === BODY ? sticky(what.words) : sticky(undefined, { r1: what.words })));
    await answer(request, { ok: true });
    expect(shown(what)).toEqual(REWRITTEN);
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    // Newly mentioned is read against what the entry said before the rewrite, which the document no longer says.
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      { action: 'edit', before: what.written, body: what.words },
      { surface: 'canvas-sticky', nodeId: 'n1' },
      what.words,
    );
  });

  it('marks it failed in place with Retry and Discard when collab refuses it, and says why once', async () => {
    render(tree(sticky()));
    await answer(await rewrite(what), REFUSED);
    expect(shown(what)).toEqual(FAILED);
    const entry = within(screen.getByTestId(what.entry));
    expect(entry.getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(entry.getByTestId('annotation-send-discard')).toBeInTheDocument();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('sends a refused rewrite again, as a new request, on Retry', async () => {
    render(tree(sticky()));
    const first = await rewrite(what);
    await answer(first, REFUSED);
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    expect(shown(what)).toEqual(SENDING);
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).not.toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('marks it failed when no answer comes back, and retries it under the same request id', async () => {
    render(tree(sticky()));
    await write(what);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(screen.getByTestId(`${what.entry}-save`));
    const first = provider.onlyRequest();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();
    expect(shown(what)).toEqual(FAILED);
    expect(toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1);
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);
  });

  it('goes back to the document\'s words and its menu on Discard, without asking, sending nothing', async () => {
    render(tree(sticky()));
    await answer(await rewrite(what), REFUSED);
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(shown(what)).toEqual(AS_WRITTEN);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(provider.annotationRequests()).toHaveLength(1);
  });

  it('offers the document\'s words to the next rewrite after a Discard', async () => {
    const user = userEvent.setup();
    render(tree(sticky()));
    await answer(await rewrite(what), REFUSED);
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    await user.click(screen.getByTestId(`${what.entry}-menu`));
    await user.click(screen.getByTestId(`${what.entry}-edit`));
    expect(mentionBoxText(screen.getByTestId(`${what.entry}-input`))).toBe(what.written);
  });

  it('is still there after the sticky left the screen and came back, sending and then failed', async () => {
    const view = render(tree(sticky()));
    const request = await rewrite(what);
    view.unmount();
    const back = render(tree(sticky()));
    expect(shown(what)).toEqual(SENDING);
    back.unmount();
    await answer(request, REFUSED);
    render(tree(sticky()));
    expect(shown(what)).toEqual(FAILED);
  });

  it('keeps the box open with its words when the Space is full', async () => {
    render(tree(sticky()));
    await write(what);
    enterSize('project-p1/canvas-s1', 'F');
    fireEvent.click(screen.getByTestId(`${what.entry}-save`));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mentionBoxText(screen.getByTestId(`${what.entry}-input`))).toBe(what.words);
    expect(provider.annotationRequests()).toEqual([]);
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
  });

  it('keeps the keyboard off the page when the box closes, where Backspace deletes the selected note', async () => {
    render(tree(sticky()));
    const box = await write(what);
    act(() => {
      box.focus();
    });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(shown(what)).toEqual(SENDING);
    expect(document.body).not.toHaveFocus();
  });
});

describe('two entries rewritten at once (A13)', () => {
  it('waits for each on its own', async () => {
    const view = render(tree(sticky()));
    const body = await rewrite(BODY);
    // The other entry is as it was while the first is out.
    expect(shown(BODY)).toEqual(SENDING);
    expect(shown(REPLY)).toEqual(AS_WRITTEN);
    const reply = await rewrite(REPLY);
    expect(shown(BODY)).toEqual(SENDING);
    expect(shown(REPLY)).toEqual(SENDING);
    expect(reply.id).not.toBe(body.id);

    await answer(body, REFUSED);
    expect(shown(BODY)).toEqual(FAILED);
    expect(shown(REPLY)).toEqual(SENDING);

    view.rerender(tree(sticky(undefined, { r1: REPLY.words })));
    await answer(reply, { ok: true });
    expect(shown(BODY)).toEqual(FAILED);
    expect(shown(REPLY)).toEqual(REWRITTEN);

    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(shown(BODY)).toEqual(AS_WRITTEN);
    expect(shown(REPLY)).toEqual(REWRITTEN);
  });

  it('keeps a reply being sent at the end of the thread, apart from a rewrite', async () => {
    render(tree(sticky()));
    await rewrite(REPLY);
    const box = screen.getByTestId('annotation-sticky-reply-input');
    fireEvent.focus(box);
    fillMentionBox(box, 'one more thing');
    fireEvent.keyDown(box, { key: 'Enter' });
    const waiting = screen.getAllByTestId('annotation-send-entry');
    expect(waiting).toHaveLength(2);
    expect(shown(REPLY)).toEqual(SENDING);
    expect(waiting[1]).toHaveTextContent('one more thing');
    expect(screen.getByTestId('annotation-sticky-replies')).not.toContainElement(waiting[1]!);
  });
});

describe.each([['the note', BODY], ['a reply', REPLY]] as const)('the header of %s while its rewrite waits (A13)', (_which, what) => {
  it.each(['sending', 'failed'] as const)('has the %s word where the time was, in a row as tall', async (status) => {
    render(tree(sticky()));
    // Where a written entry has its time.
    expect([...screen.getByTestId(`${what.entry}-time`).classList]).toEqual(expect.arrayContaining(['ml-auto', 'shrink-0']));
    const request = await rewrite(what);
    if (status === 'failed') await answer(request, REFUSED);
    const place = statusWordPlace(screen.getByTestId(what.entry), status, 'Mika');
    expect(place.classes).toEqual(expect.arrayContaining(['ml-auto', 'shrink-0']));
    expect(place.keepsHeight).toBe(true);
  });
});

describe('a rewrite of the note longer than the sticky shows at once (A13)', () => {
  const LONG: Rewritten = { ...BODY, words: 'the whole sequence runs a beat too slow. '.repeat(7).trim() };

  it.each(['sending', 'failed'] as const)('scrolls its words alone while %s, what is said of it and its buttons staying in sight', async (status) => {
    render(tree(sticky()));
    const request = await rewrite(LONG);
    if (status === 'failed') await answer(request, REFUSED);
    const entry = screen.getByTestId(BODY.entry);
    const scroller = within(entry).getByText(LONG.words).closest('[data-radix-scroll-area-viewport]');
    expect(scroller).toHaveClass(NOTE_REGION_MAX_HEIGHT);
    expect(scroller?.textContent).toBe(LONG.words);
  });
});

describe('what becomes of a rewrite while its entry changes', () => {
  it('goes with a reply that is deleted', async () => {
    const view = render(tree(sticky()));
    const request = await rewrite(REPLY);
    expect(shown(REPLY)).toEqual(SENDING);
    view.rerender(tree(sticky(undefined, {})));
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    await answer(request, { ok: false, error: { code: 'NOT_FOUND', message: 'gone' } });
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    // The writer is not told twice: nothing was left open for the delete to take away.
    expect(screen.queryByTestId('annotation-sticky-drop-notice')).toBeNull();
  });

  it('discards to what the document says now, not to what it said when the rewrite started', async () => {
    const view = render(tree(sticky()));
    await answer(await rewrite(BODY), REFUSED);
    // The writer rewrote it from another window meanwhile.
    view.rerender(tree(sticky('a wider shot here')));
    expect(shown(BODY)).toEqual(FAILED);
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(screen.getByTestId(BODY.entry)).toHaveTextContent('a wider shot here');
    expect(screen.getByTestId(BODY.entry)).not.toHaveTextContent(BODY.words);
  });

  it('leaves alone a reply started since, when its answer arrives', async () => {
    const view = render(tree(sticky()));
    const request = await rewrite(BODY);
    const box = screen.getByTestId('annotation-sticky-reply-input');
    fireEvent.focus(box);
    fillMentionBox(box, 'half a reply');
    view.rerender(tree(sticky(BODY.words)));
    await answer(request, { ok: true });
    expect(mentionBoxText(screen.getByTestId('annotation-sticky-reply-input'))).toBe('half a reply');
  });
});
