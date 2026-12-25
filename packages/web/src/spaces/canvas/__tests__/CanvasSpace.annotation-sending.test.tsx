// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A new sticky, and a sticky's rewrite, while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-11-2291-annotation-sending-all`). Enter closes the new-note box at once, whatever collab says later; the
 * note stands where it was placed as a pin of its own, `annotation-pending-pin` (`data-status` `sending` or `failed`,
 * a failed one marked `annotation-pending-pin-failed`), and pressing the pin opens `annotation-pending-sticky` with
 * the queue's `annotation-send-entry`. Written, the pin goes and the document's own note stands there; refused or
 * unanswered, it stays with Retry and Discard. A rewrite sent from an open sticky outlives the sticky being closed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';

import { FakeRpcProvider, type RpcAnswer, type SentRequest } from '@web/data/yjs/__tests__/helpers/fake-rpc-provider';

vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/canvas-space')>();
  return { ...actual, useCanvasSpace: vi.fn() };
});

const connection = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: () => ({
    provider: connection.provider,
    synced: true,
    hasEverSynced: true,
    status: 'connected',
    writeAccess: 'granted',
    authFailedReason: null,
  }),
}));
vi.mock('@web/data/yjs/space-connection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/space-connection')>();
  const { useSocket } = await import('@web/data/yjs/use-socket');
  return { ...actual, useSpaceConnection: () => useSocket({ name: '', doc: undefined as never }) };
});
// The registry the tab's connection is kept in, answering the canvas document with the stand-in.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/collab-socket')>()),
  readDocProvider: () => connection.provider,
  useDocProvider: () => connection.provider,
}));
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock('@web/data/api/users', () => ({ usersApi: { getByIds: () => Promise.resolve([]) } }));
vi.mock('@web/spaces/canvas/record/RecordPanelContainer', () => ({ RecordPanelContainer: () => null }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('@web/features/annotation-mentions/use-annotation-notices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/features/annotation-mentions/use-annotation-notices')>()),
  useAnnotationNotices: () => notify,
}));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock('@web/lib/toast', () => ({ toast, muteToasts: vi.fn(), _unmuteToastsForTests: vi.fn() }));

import { t, type ModelCatalog } from '@breatic/shared';
import { CanvasSpace } from '@web/spaces/canvas/CanvasSpace';
import { modelsApi } from '@web/data/api';
import * as canvasSpace from '@web/data/yjs/canvas-space';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { PIN_SCREEN_SIZE } from '@web/spaces/canvas/annotation/pin-geometry';
import { useCanvasStore, useUIStore } from '@web/stores';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { canvasSessions } from '@web/stores/canvas-session';
import { useCurrentUserStore } from '@web/stores/current-user';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';
import { statusWordPlace } from '@web/features/annotation-send/__tests__/status-word';

type Nodes = ReturnType<typeof canvasSpace.useCanvasSpace>['nodes'];

const mockUseCanvasSpace = vi.mocked(canvasSpace.useCanvasSpace);
const ME = 'u-1';
const HERE = { x: 137, y: 241 };
const THERE = { x: 420, y: 80 };
const REFUSED: RpcAnswer = { ok: false, error: { code: 'FORBIDDEN', message: 'no' } };

let provider: FakeRpcProvider;

/**
 * Put these nodes on the board, as the canvas document holds them.
 * @param nodes - The nodes.
 */
function boardHolds(nodes: Nodes): void {
  mockUseCanvasSpace.mockReturnValue({
    nodes,
    edges: [],
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    getLastWriteWasLocal: () => false,
    deletedByPeer: () => false,
  });
}

/**
 * A note of mine as the canvas document holds it.
 * @param content - Its words.
 * @param position - Where it stands.
 * @returns The node.
 */
function note(content: string, position = HERE): Nodes[number] {
  return { id: 'n-note', type: 'annotation' as const, position, data: { content, createdBy: ME, createdAt: 1, replies: [] } };
}

/**
 * The canvas as the Project page mounts it for an Editor.
 * @param spaceId - The Space.
 * @returns The element.
 */
function tree(spaceId: string): React.JSX.Element {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div data-region='space'>
        <CanvasSpace key={spaceId} projectId='p' spaceId={spaceId} readOnly={false} myRole='editor' />
      </div>
    </QueryClientProvider>
  );
}

/**
 * Mount the canvas.
 * @param spaceId - The Space.
 * @returns The render result.
 */
function mount(spaceId = 's'): ReturnType<typeof render> {
  return render(tree(spaceId));
}

/**
 * Arm the annotation tool and click the board.
 * @param at - Where, in client coordinates, which are the board's own here: jsdom's board stands at the origin, unmoved.
 */
function place(at: { x: number; y: number }): void {
  act(() => {
    canvasSessions.of('s').getState().startAnnotationPlacement();
  });
  const layer = screen.getByTestId('annotation-drop-layer');
  act(() => {
    layer.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: at.x, clientY: at.y }));
  });
}

/**
 * Place a note and press Enter on it.
 * @param text - Its words.
 * @param at - Where.
 */
function send(text: string, at = HERE): void {
  place(at);
  const box = screen.getByTestId('annotation-composer-input');
  fillMentionBox(box, text);
  fireEvent.keyDown(box, { key: 'Enter' });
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
 * The pins of notes not written yet.
 * @returns Them, in the order they were sent.
 */
const pins = (): HTMLElement[] => screen.queryAllByTestId('annotation-pending-pin');

/**
 * Where an element stands on the board: every offset between it and the board's viewport.
 * @param element - The element.
 * @returns Its place in canvas coordinates.
 * @throws {Error} When it is not on the board, where a pan would leave it behind.
 */
function onBoard(element: HTMLElement): { x: number; y: number } {
  const at = { x: 0, y: 0 };
  for (let el: HTMLElement | null = element; el !== null; el = el.parentElement) {
    if (el.classList.contains('react-flow__viewport')) return at;
    const moved = /translate(?:3d)?\((-?[\d.]+)px, *(-?[\d.]+)px/.exec(el.style.transform);
    at.x += Number(moved?.[1] ?? 0) + (Number.parseFloat(el.style.left) || 0);
    at.y += Number(moved?.[2] ?? 0) + (Number.parseFloat(el.style.top) || 0);
  }
  throw new Error('not on the board');
}

/**
 * Whether a press reaches an element: the board's viewport takes no pointer of its own, so what stands in it has to ask
 * for one.
 * @param element - The element.
 * @returns Whether it does.
 */
function takesThePointer(element: HTMLElement): boolean {
  for (let el: HTMLElement | null = element; el !== null; el = el.parentElement) {
    if (el.classList.contains('react-flow__viewport')) return false;
    if (el.classList.contains('pointer-events-auto') || ['all', 'auto'].includes(el.style.pointerEvents)) return true;
  }
  return true;
}

/**
 * The catalog the generation panel waits for before it draws: one image model. Stubbed so the panel never depends on a
 * server answering the request.
 */
const CATALOG = {
  image: [{
    name: 'nano-banana',
    display_name: 'Nano Banana',
    modality: 'image',
    mode: 't2i',
    description: '',
    guide: '',
    tier: 'recommended',
    generation_time: 10,
    takes_prompt: false,
    params: { aspect_ratio: { description: '', values: ['1:1'], default: '1:1' } },
    availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: false, envVar: 'WAVESPEED_API_KEY' }] },
    pricing_rules: undefined,
  }],
  video: [], audio: [], tts: [], three_d: [], total: 1, credit_multiplier: 1,
} satisfies ModelCatalog;

beforeEach(() => {
  vi.spyOn(modelsApi, 'list').mockResolvedValue(CATALOG);
  provider = new FakeRpcProvider();
  connection.provider = provider;
  mockUseCanvasSpace.mockReset();
  boardHolds([]);
  useCanvasStore.getState().reset();
  canvasSessions.clear();
  useUIStore.setState({ activeRegion: 'space' });
  useCurrentUserStore.getState().setUser({ id: ME, name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' });
});

afterEach(() => {
  resetAnnotationSendQueueForTests();
  clearAllDocSizes();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('a new sticky while collab answers (A13)', () => {
  it('opens from its pin only once a recording is thrown away (inner#1697 design §6)', async () => {
    boardHolds([{ id: 'n1', type: 'audio', position: { x: 600, y: 0 }, data: { name: 'n1', content: '', attachments: [], createdBy: ME, createdAt: 1 } } as unknown as Nodes[number]]);
    mount();
    send('a cooler shot here');
    await provider.waitForOnlyRequest();
    const session = canvasSessions.of('s').getState;
    act(() => { session().openRecordPanel('n1'); session().setRecordingHold('unsaved'); });
    fireEvent.click(pins()[0]!);
    expect(session().recordingAsk).not.toBeNull();
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    act(() => session().discardRecording());
    expect(session().panelKind).toBeNull();
    expect(screen.getByTestId('annotation-pending-sticky')).toBeInTheDocument();
  });

  it('closes the box on Enter, before collab answers, and stands a sending pin where it was placed', async () => {
    mount();
    send('a cooler shot here');
    expect(screen.queryByTestId('annotation-composer')).toBeNull();
    const request = await provider.waitForOnlyRequest();
    expect(request.type).toBe('annotation:sticky:create');
    // Named in the creator's interface language, as every other default name (inner#2384).
    expect(request.payload).toEqual({ spaceId: 's', name: t('canvas.defaultName.note'), position: HERE, body: 'a cooler shot here' });
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['sending']);
    expect(screen.queryByTestId('annotation-pending-pin-failed')).toBeNull();
    // Nothing opens by itself.
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
  });

  it('stands each pin on the spot its own note was placed, its tail tip on it', async () => {
    mount();
    send('one', HERE);
    send('two', THERE);
    await waitFor(() => expect(pins()).toHaveLength(2));
    const [first, second] = pins().map(onBoard);
    // The tail is the pin's bottom left corner, so the pin starts at most its own height above the spot.
    for (const [at, spot] of [[first!, HERE], [second!, THERE]] as const) {
      expect(at.x).toBe(spot.x);
      expect(spot.y - at.y).toBeGreaterThanOrEqual(0);
      expect(spot.y - at.y).toBeLessThanOrEqual(PIN_SCREEN_SIZE);
    }
  });

  it('can be pressed, and neither moved nor caught by a selection', () => {
    mount();
    send('a cooler shot here');
    const pin = pins()[0]!;
    expect(takesThePointer(pin)).toBe(true);
    expect(pin.closest('.draggable, .selectable')).toBeNull();
  });

  it('opens a sticky with the sending words on a press, and closes it on the next', () => {
    mount();
    send('a cooler shot here');
    fireEvent.click(pins()[0]!);
    const sticky = screen.getByTestId('annotation-pending-sticky');
    const entry = within(sticky).getByTestId('annotation-send-entry');
    expect(entry.dataset.status).toBe('sending');
    expect(entry).toHaveTextContent('a cooler shot here');
    expect(within(sticky).queryByTestId('annotation-send-retry')).toBeNull();
    expect(within(sticky).queryByTestId('annotation-send-discard')).toBeNull();
    expect(takesThePointer(sticky)).toBe(true);
    fireEvent.click(pins()[0]!);
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    expect(pins()).toHaveLength(1);
  });

  it('opens each pin on its own words when two notes wait', async () => {
    mount();
    send('one', HERE);
    send('two', THERE);
    await waitFor(() => expect(pins()).toHaveLength(2));
    fireEvent.click(pins()[1]!);
    const entries = within(screen.getByTestId('annotation-pending-sticky')).getAllByTestId('annotation-send-entry');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toHaveTextContent('two');
    expect(entries[0]).not.toHaveTextContent('one');
  });

  it('marks the pin failed when collab refuses the note, says why once, and offers Retry and Discard', async () => {
    mount();
    send('a cooler shot here');
    await answer(await provider.waitForOnlyRequest(), REFUSED);
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['failed']);
    expect(screen.getByTestId('annotation-pending-pin-failed')).toBeInTheDocument();
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(pins()[0]!);
    const sticky = within(screen.getByTestId('annotation-pending-sticky'));
    expect(sticky.getByTestId('annotation-send-entry').dataset.status).toBe('failed');
    expect(sticky.getByTestId('annotation-send-entry')).toHaveTextContent('a cooler shot here');
    expect(sticky.getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(sticky.getByTestId('annotation-send-discard')).toBeInTheDocument();
  });

  it('takes the pin and its sticky off the board on Discard, without asking, and sends nothing', async () => {
    mount();
    send('a cooler shot here');
    await answer(await provider.waitForOnlyRequest(), REFUSED);
    fireEvent.click(pins()[0]!);
    fireEvent.click(screen.getByTestId('annotation-send-discard'));
    expect(pins()).toEqual([]);
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(provider.annotationRequests()).toHaveLength(1);
  });

  it('retries an unanswered note under the same request id, and sends its notice once it lands', async () => {
    mount();
    place(HERE);
    const box = screen.getByTestId('annotation-composer-input');
    fillMentionBox(box, 'a cooler shot here');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.keyDown(box, { key: 'Enter' });
    const first = provider.onlyRequest();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['failed']);
    expect(toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1);
    expect(notify).not.toHaveBeenCalled();

    fireEvent.click(pins()[0]!);
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['sending']);
    expect(screen.queryByTestId('annotation-pending-pin-failed')).toBeNull();
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.id).toBe(first.id);
    expect(requests[1]!.payload).toEqual(first.payload);

    await answer(requests[1]!, { ok: true, result: { nodeId: 'n-note' } });
    expect(pins()).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      { action: 'post', body: 'a cooler shot here' },
      { surface: 'canvas-sticky', nodeId: 'n-note' },
      'a cooler shot here',
    );
  });

  it('takes the pending pin away once the note is written, opening nothing while its sticky was closed', async () => {
    const view = mount();
    send('a cooler shot here');
    const request = await provider.waitForOnlyRequest();
    expect(pins()).toHaveLength(1);
    // Collab broadcasts what it wrote before it answers.
    boardHolds([note('a cooler shot here')]);
    view.rerender(tree('s'));
    await answer(request, { ok: true, result: { nodeId: 'n-note' } });
    expect(pins()).toEqual([]);
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    expect(screen.getByTestId('annotation-pin')).toBeInTheDocument();
    expect(screen.queryByTestId('annotation-sticky')).toBeNull();
  });

  it('opens the written note in place of its pending sticky when that was open', async () => {
    const view = mount();
    send('a cooler shot here');
    const request = await provider.waitForOnlyRequest();
    fireEvent.click(pins()[0]!);
    boardHolds([note('a cooler shot here')]);
    view.rerender(tree('s'));
    await answer(request, { ok: true, result: { nodeId: 'n-note' } });
    expect(pins()).toEqual([]);
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    const sticky = await screen.findByTestId('annotation-sticky');
    expect(sticky).toHaveTextContent('a cooler shot here');
  });

  it('opens nothing when the pending sticky open was another note\'s', async () => {
    const view = mount();
    send('one', HERE);
    const first = await provider.waitForOnlyRequest();
    send('two', THERE);
    await waitFor(() => expect(pins()).toHaveLength(2));
    fireEvent.click(pins()[1]!);
    boardHolds([note('one')]);
    view.rerender(tree('s'));
    await answer(first, { ok: true, result: { nodeId: 'n-note' } });
    expect(pins()).toHaveLength(1);
    expect(screen.getByTestId('annotation-pending-sticky')).toHaveTextContent('two');
    expect(screen.queryByTestId('annotation-sticky')).toBeNull();
  });
});

// At most one sticky or node panel is open on a canvas, and a sticky not written yet is one of them (design 7.1).
describe('a pending sticky and the canvas\'s other panels (A13)', () => {
  const OTHER: Nodes[number] = { ...note('a wider shot here', { x: 600, y: 300 }), id: 'n-other' };
  const IMAGE = { id: 'n-image', type: 'image', position: { x: 300, y: 500 }, data: { name: 'Shot', handling: false } } as unknown as Nodes[number];

  afterEach(() => {
    useCanvasStore.setState({ generatePanelOnSelect: true });
  });

  /**
   * Mount a board holding another note of mine and an image, with a note of mine on its way.
   * @returns The render result and the note's request.
   */
  async function withOneOut(): Promise<{ view: ReturnType<typeof render>; request: SentRequest }> {
    boardHolds([OTHER, IMAGE]);
    const view = mount();
    send('a cooler shot here');
    return { view, request: await provider.waitForOnlyRequest() };
  }

  /** Press the pin of the note on its way. */
  const pressPending = (): void => {
    fireEvent.click(pins()[0]!);
  };

  /** Press the other note's pin. */
  const pressOther = (): void => {
    fireEvent.click(within(nodeOf('n-other')).getByTestId('annotation-pin'));
  };

  /**
   * A node on the board.
   * @param id - The node.
   * @returns Its element.
   */
  function nodeOf(id: string): HTMLElement {
    return document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
  }

  /** Open the image's generation panel, as its menu does. */
  async function openGeneration(): Promise<void> {
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('n-image', 'image');
    });
    expect(await screen.findByTestId('generate-exit')).toBeInTheDocument();
  }

  /** Press the empty canvas: xyflow tells it from a marquee by a press and a release in one place. */
  function pressEmptyCanvas(): void {
    const pane = document.querySelector('.react-flow__pane')!;
    act(() => {
      for (const type of ['pointerdown', 'pointerup']) {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 });
        Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
        pane.dispatchEvent(event);
      }
      pane.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 5 }));
    });
  }

  /**
   * Collab writes the note on its way, broadcasting it before it answers.
   * @param view - The render result.
   * @param request - The note's request.
   */
  async function land(view: ReturnType<typeof render>, request: SentRequest): Promise<void> {
    boardHolds([OTHER, IMAGE, note('a cooler shot here')]);
    view.rerender(tree('s'));
    await answer(request, { ok: true, result: { nodeId: 'n-note' } });
    expect(pins()).toEqual([]);
  }

  /** Open the other note's sticky and start rewriting it, leaving the words unsent. */
  async function startRewritingOther(): Promise<void> {
    const user = userEvent.setup();
    pressOther();
    await user.click(await screen.findByTestId('annotation-sticky-body-menu'));
    await user.click(screen.getByTestId('annotation-sticky-body-edit'));
    fillMentionBox(screen.getByTestId('annotation-sticky-body-input'), 'half a rewrite');
  }

  it('closes another note\'s sticky when the pending one is opened', async () => {
    await withOneOut();
    pressOther();
    expect(await screen.findByTestId('annotation-sticky')).toBeInTheDocument();
    pressPending();
    await waitFor(() => expect(screen.queryByTestId('annotation-sticky')).toBeNull());
    expect(screen.getByTestId('annotation-pending-sticky')).toBeInTheDocument();
  });

  it('closes an open generation panel when the pending one is opened', async () => {
    await withOneOut();
    await openGeneration();
    pressPending();
    await waitFor(() => expect(screen.queryByTestId('generate-exit')).toBeNull());
    expect(screen.getByTestId('annotation-pending-sticky')).toBeInTheDocument();
  });

  it('closes the pending one when another note\'s sticky is opened', async () => {
    await withOneOut();
    pressPending();
    pressOther();
    expect(await screen.findByTestId('annotation-sticky')).toHaveTextContent('a wider shot here');
    await waitFor(() => expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull());
  });

  it('closes the pending one when a generation panel is opened', async () => {
    await withOneOut();
    pressPending();
    await openGeneration();
    await waitFor(() => expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull());
    expect(screen.getByTestId('generate-exit')).toBeInTheDocument();
  });

  it('closes the pending one when another node is selected', async () => {
    useCanvasStore.setState({ generatePanelOnSelect: false });
    await withOneOut();
    pressPending();
    fireEvent.click(nodeOf('n-image'));
    await waitFor(() => expect(nodeOf('n-image').className).toContain('selected'));
    await waitFor(() => expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull());
    expect(screen.queryByTestId('generate-exit')).toBeNull();
  });

  it('closes the pending one when a new note is placed', async () => {
    await withOneOut();
    pressPending();
    place(THERE);
    expect(screen.getByTestId('annotation-composer')).toBeInTheDocument();
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
  });

  it('control: closes the pending one when the empty canvas is pressed', async () => {
    await withOneOut();
    pressPending();
    pressEmptyCanvas();
    await waitFor(() => expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull());
  });

  it('control: opens the pending one, and leaves it open, while a node is selected', async () => {
    useCanvasStore.setState({ generatePanelOnSelect: false });
    await withOneOut();
    fireEvent.click(nodeOf('n-image'));
    await waitFor(() => expect(nodeOf('n-image').className).toContain('selected'));
    pressPending();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(screen.getByTestId('annotation-pending-sticky')).toBeInTheDocument();
  });

  it('leaves the rewrite being typed in another note\'s sticky alone when it lands', async () => {
    const { view, request } = await withOneOut();
    pressPending();
    await startRewritingOther();
    await land(view, request);
    expect(screen.getByTestId('annotation-sticky')).toHaveTextContent('half a rewrite');
    expect(mentionBoxText(screen.getByTestId('annotation-sticky-body-input'))).toBe('half a rewrite');
  });

  it('leaves a generation panel opened since open when it lands', async () => {
    const { view, request } = await withOneOut();
    pressPending();
    await openGeneration();
    await land(view, request);
    expect(screen.getByTestId('generate-exit')).toBeInTheDocument();
    expect(screen.queryByTestId('annotation-sticky')).toBeNull();
  });

  it('opens nothing when it lands once another node was selected', async () => {
    useCanvasStore.setState({ generatePanelOnSelect: false });
    const { view, request } = await withOneOut();
    pressPending();
    fireEvent.click(nodeOf('n-image'));
    await waitFor(() => expect(nodeOf('n-image').className).toContain('selected'));
    await land(view, request);
    expect(screen.queryByTestId('annotation-sticky')).toBeNull();
    expect(nodeOf('n-image').className).toContain('selected');
  });

  it('leaves the next note being written alone when it lands', async () => {
    const { view, request } = await withOneOut();
    pressPending();
    place(THERE);
    fillMentionBox(screen.getByTestId('annotation-composer-input'), 'half a note');
    await land(view, request);
    expect(mentionBoxText(screen.getByTestId('annotation-composer-input'))).toBe('half a note');
    expect(screen.queryByTestId('annotation-sticky')).toBeNull();
  });
});

// Each pin stands in a layer of its own, so the sticky of one pin is drawn over another pin by which layer is on top.
describe('the pending sticky that is open among other pending pins (A13)', () => {
  /**
   * Where a layer stands among its neighbours.
   * @param layer - The layer.
   * @returns Its z-index, 0 where it names none.
   */
  const height = (layer: Element): number => Number((layer as HTMLElement).style.zIndex || /(?:^|\s)z-\[?(\d+)/.exec(layer.className)?.[1] || 0);

  /**
   * Whether one element is drawn over another: by their layers' height, and the later one at the same height.
   * @param top - The one that should be on top.
   * @param under - The other.
   * @returns Whether it is.
   */
  function drawnOver(top: Element, under: Element): boolean {
    let shared: Element = top;
    while (!shared.contains(under)) shared = shared.parentElement!;
    const layers = [...shared.children];
    const a = layers.find((layer) => layer.contains(top))!;
    const b = layers.find((layer) => layer.contains(under))!;
    return height(a) === height(b) ? layers.indexOf(a) > layers.indexOf(b) : height(a) > height(b);
  }

  /** Put two notes on their way. */
  async function twoOut(): Promise<void> {
    mount();
    send('one', HERE);
    send('two', { x: HERE.x + 60, y: HERE.y + 10 });
    await waitFor(() => expect(pins()).toHaveLength(2));
  }

  /**
   * The pin that stands by itself, its sticky closed.
   * @param words - What the open sticky says.
   * @returns The open sticky and the other pin.
   */
  function opened(words: string): { sticky: HTMLElement; other: HTMLElement } {
    const sticky = screen.getByTestId('annotation-pending-sticky');
    expect(sticky).toHaveTextContent(words);
    const [first, second] = [...pins()].sort((a, b) => onBoard(a).x - onBoard(b).x);
    return { sticky, other: words === 'one' ? second! : first! };
  }

  it('draws the first sent note\'s sticky over the pin of the one sent after it', async () => {
    await twoOut();
    fireEvent.click(pins()[0]!);
    const { sticky, other } = opened('one');
    expect(drawnOver(sticky, other)).toBe(true);
  });

  it('control: draws the last sent note\'s sticky over the pin of the one sent before it', async () => {
    await twoOut();
    fireEvent.click(pins()[1]!);
    const { sticky, other } = opened('two');
    expect(drawnOver(sticky, other)).toBe(true);
  });
});

describe('the header of a pending sticky (A13)', () => {
  it.each(['sending', 'failed'] as const)('has the %s word where a written sticky has its time, in a row as tall', async (status) => {
    mount();
    send('a cooler shot here');
    const request = await provider.waitForOnlyRequest();
    if (status === 'failed') await answer(request, REFUSED);
    fireEvent.click(pins()[0]!);
    const place = statusWordPlace(screen.getByTestId('annotation-pending-sticky'), status, 'Ada');
    expect(place.classes).toEqual(expect.arrayContaining(['ms-auto', 'shrink-0']));
    expect(place.keepsHeight).toBe(true);
  });
});

describe('placing the next sticky while one is still out (A13)', () => {
  it('opens an empty box at the second spot, and both notes get written', async () => {
    mount();
    send('one', HERE);
    const first = await provider.waitForOnlyRequest();
    place(THERE);
    const box = screen.getByTestId('annotation-composer-input');
    expect(mentionBoxText(box)).toBe('');
    expect(onBoard(screen.getByTestId('annotation-composer-layer'))).toEqual(THERE);
    expect(pins()).toHaveLength(1);
    // The first one's answer leaves the box being written in alone.
    fillMentionBox(box, 'two');
    await answer(first, { ok: true, result: { nodeId: 'n-one' } });
    expect(pins()).toEqual([]);
    expect(mentionBoxText(screen.getByTestId('annotation-composer-input'))).toBe('two');

    fireEvent.keyDown(screen.getByTestId('annotation-composer-input'), { key: 'Enter' });
    expect(screen.queryByTestId('annotation-composer')).toBeNull();
    await waitFor(() => expect(provider.annotationRequests()).toHaveLength(2));
    const requests = provider.annotationRequests();
    expect(requests.map((request) => request.payload)).toEqual([
      { spaceId: 's', name: t('canvas.defaultName.note'), position: HERE, body: 'one' },
      { spaceId: 's', name: t('canvas.defaultName.note'), position: THERE, body: 'two' },
    ]);
    expect(requests[1]!.id).not.toBe(first.id);
    await answer(requests[1]!, { ok: true, result: { nodeId: 'n-two' } });
    expect(pins()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('lets one fail without touching the other', async () => {
    mount();
    send('one', HERE);
    send('two', THERE);
    await waitFor(() => expect(provider.annotationRequests()).toHaveLength(2));
    const [first, second] = provider.annotationRequests();
    await answer(first!, REFUSED);
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['failed', 'sending']);
    await answer(second!, { ok: true, result: { nodeId: 'n-two' } });
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['failed']);
  });

  it('throws away only the note being written on Escape, not the one sent', async () => {
    mount();
    send('one', HERE);
    place(THERE);
    const box = screen.getByTestId('annotation-composer-input');
    fillMentionBox(box, 'two');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByTestId('annotation-composer')).toBeNull();
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['sending']);
    expect(provider.annotationRequests()).toHaveLength(1);
  });
});

describe('a new sticky when its Space is full', () => {
  it('keeps the box open with its words and stands no pin', async () => {
    enterSize('project-p/canvas-s', 'F');
    mount();
    send('a cooler shot here');
    await act(async () => {
      await Promise.resolve();
    });
    expect(provider.annotationRequests()).toEqual([]);
    expect(mentionBoxText(screen.getByTestId('annotation-composer-input'))).toBe('a cooler shot here');
    expect(pins()).toEqual([]);
  });
});

describe('a new sticky across a switch of Space', () => {
  it('is not on another canvas, and is where it was on the way back', async () => {
    const view = mount('s');
    send('a cooler shot here');
    await answer(await provider.waitForOnlyRequest(), REFUSED);
    expect(pins()).toHaveLength(1);
    const at = onBoard(pins()[0]!);
    view.unmount();
    const other = mount('s2');
    expect(pins()).toEqual([]);
    other.unmount();
    mount('s');
    expect(pins().map((pin) => pin.dataset.status)).toEqual(['failed']);
    expect(onBoard(pins()[0]!)).toEqual(at);
  });
});

// Design 7.1, "written": the Space page mounted when the note lands opens it, though another one sent it.
describe('a new sticky retried after its Space tab was closed and opened again (A13)', () => {
  /**
   * Send a note, have it refused, and open its failed pin's sticky, the canvas having been taken off and put back or not.
   * @param reopened - Whether the tab was closed and opened again before the pin is opened.
   * @returns The canvas on screen.
   */
  async function failedAndOpened(reopened: boolean): Promise<ReturnType<typeof render>> {
    let view = mount('s');
    send('a cooler shot here');
    await answer(await provider.waitForOnlyRequest(), REFUSED);
    if (reopened) {
      view.unmount();
      view = mount('s');
    }
    fireEvent.click(pins()[0]!);
    expect(screen.getByTestId('annotation-pending-sticky')).toHaveTextContent('a cooler shot here');
    return view;
  }

  /**
   * Press Retry, and have collab write the note and answer.
   * @param view - The canvas on screen.
   */
  async function retryLands(view: ReturnType<typeof render>): Promise<void> {
    fireEvent.click(screen.getByTestId('annotation-send-retry'));
    const requests = provider.annotationRequests();
    expect(requests).toHaveLength(2);
    boardHolds([note('a cooler shot here')]);
    view.rerender(tree('s'));
    await answer(requests[1]!, { ok: true, result: { nodeId: 'n-note' } });
  }

  it('control: opens the written note in place of its pending sticky when the tab stayed open', async () => {
    await retryLands(await failedAndOpened(false));
    expect(pins()).toEqual([]);
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    expect(await screen.findByTestId('annotation-sticky')).toHaveTextContent('a cooler shot here');
  });

  it('opens the written note in place of its pending sticky, which was opened after the tab came back', async () => {
    await retryLands(await failedAndOpened(true));
    expect(pins()).toEqual([]);
    expect(screen.queryByTestId('annotation-pending-sticky')).toBeNull();
    expect(await screen.findByTestId('annotation-sticky')).toHaveTextContent('a cooler shot here');
  });
});

// The round-9 bug: a rewrite belonged to the open sticky, so closing it threw the words away, and an answer that never
// came lost them for good.
describe('a sticky closed while its rewrite is out (A13)', () => {
  /** Open the note's sticky. */
  function openSticky(): void {
    act(() => {
      canvasSessions.of('s').getState().openAnnotationPanel('n-note');
    });
  }

  /** Close it. */
  function closeSticky(): void {
    act(() => {
      canvasSessions.of('s').getState().closeActivePanel();
    });
    expect(screen.queryByTestId('annotation-sticky')).toBeNull();
  }

  /**
   * Rewrite the note and press Enter, collab not having answered.
   * @returns The request sent.
   */
  async function rewrite(): Promise<SentRequest> {
    const user = userEvent.setup();
    boardHolds([note('a cooler shot here')]);
    mount();
    openSticky();
    await user.click(await screen.findByTestId('annotation-sticky-body-menu'));
    await user.click(screen.getByTestId('annotation-sticky-body-edit'));
    const box = screen.getByTestId('annotation-sticky-body-input');
    fillMentionBox(box, 'a slower shot here');
    fireEvent.keyDown(box, { key: 'Enter' });
    return provider.waitForOnlyRequest();
  }

  /**
   * What the note's own entry shows.
   * @returns The waiting rewrite's status and whether its words and the document's are there.
   */
  function shown(): { status: string | undefined; rewritten: boolean; written: boolean } {
    const body = screen.getByTestId('annotation-sticky-body');
    return {
      status: within(body).queryByTestId('annotation-send-entry')?.dataset.status,
      rewritten: (body.textContent ?? '').includes('a slower shot here'),
      written: (body.textContent ?? '').includes('a cooler shot here'),
    };
  }

  it('still shows the new words, sending, when it is opened again', async () => {
    await rewrite();
    closeSticky();
    openSticky();
    expect(shown()).toEqual({ status: 'sending', rewritten: true, written: false });
    expect(screen.queryByTestId('annotation-sticky-body-input')).toBeNull();
  });

  it('shows them as failed, with Retry and Discard, when it failed while closed', async () => {
    const request = await rewrite();
    closeSticky();
    await answer(request, REFUSED);
    openSticky();
    expect(shown()).toEqual({ status: 'failed', rewritten: true, written: false });
    const body = within(screen.getByTestId('annotation-sticky-body'));
    expect(body.getByTestId('annotation-send-retry')).toBeInTheDocument();
    expect(body.getByTestId('annotation-send-discard')).toBeInTheDocument();
  });

  it('keeps them through another close once they have failed', async () => {
    const request = await rewrite();
    await answer(request, REFUSED);
    closeSticky();
    openSticky();
    expect(shown()).toEqual({ status: 'failed', rewritten: true, written: false });
  });
});
