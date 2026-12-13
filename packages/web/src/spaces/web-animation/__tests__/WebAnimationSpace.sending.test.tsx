// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A new Motion annotation while collab answers (inner#2291 A13, design 7.1, demo
 * `2026-12-11-2291-annotation-sending-all`), against a stand-in collab that can be held: Save takes the write box
 * away at once and a card stands in its place, quoting the time and marked sending; its point stays on the frame and
 * the annotation panel lists it under its result. Written, the real annotation takes over; refused or unanswered, it
 * stays as failed with Retry and Discard. The next annotation can be added meanwhile.
 *
 * The card is `motion-sending-card`, the pin `motion-sending-pin-<id>`, the panel's item `motion-sending-<id>`, and
 * what the card holds the send queue's `annotation-send-entry`, as on every box the queue serves.
 */

import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';
import { t, webAnimationAnnotationThreads } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { timelineApi } from '@web/data/api/timeline';
import type * as TimelineApiModule from '@web/data/api/timeline';
import { clearAllDocSizes } from '@web/data/yjs/doc-size';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { SIZE_COPY_EN, enterSize } from '@web/data/yjs/__tests__/helpers/size-v2-harness';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import type { SocketState } from '@web/data/yjs/use-socket';
import { toast } from '@web/lib/toast';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { WebAnimationSpace } from '@web/spaces/web-animation/WebAnimationSpace';
import { statusWordPlace } from '@web/features/annotation-send/__tests__/status-word';
import { useCurrentUserStore } from '@web/stores';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';

vi.mock('@web/data/api/timeline', async (importOriginal) => {
  const actual = await importOriginal<typeof TimelineApiModule>();
  return { ...actual, timelineApi: { ...actual.timelineApi, listSpaceExecutions: vi.fn(), getExecution: vi.fn(), previewUrl: vi.fn(), limits: vi.fn() } };
});
vi.mock('@hyperframes/player', () => ({}));
vi.mock('@web/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('@web/data/use-user-profiles', () => ({ useUserProfiles: () => new Map() }));
// Collab writes every annotation (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));

const PROJECT = '60000000-0000-4000-8000-000000000001';
const SPACE = '70000000-0000-4000-8000-000000000001';
const OLDER = '90000000-0000-4000-8000-000000000001';
const NEWER = '90000000-0000-4000-8000-000000000002';
const NAME = docName.webAnimationSpace(PROJECT, SPACE);
const CONNECTED: SocketState = { provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null };
const LIMITS = {
  defaults: { width: 1920, height: 1080, fps: { num: 24, den: 1 } },
  assets: { pageSize: 50, pageMax: 100 },
  webAnimation: { promptMaxLength: 4000, durationSeconds: { min: 1, max: 60, default: 4 }, aspects: ['16:9', '9:16', '1:1'], playerLoadTimeoutMs: 15000 },
};
/** Where the cases mark the frame: a quarter across, half way down. */
const POINT = { left: '25%', top: '50%' };
/** The panel's items for annotations being sent, apart from the frame's pins and the card. */
const SENDING_ITEM = /^motion-sending-(?!pin-|card$)/;
const SENDING_PIN = /^motion-sending-pin-/;

const clients: QueryClient[] = [];
const user = userEvent.setup();

/**
 * A finished four-second result as the list answers it.
 * @param id - The execution.
 * @param request - Its request.
 * @param createdAt - When it was made.
 * @returns The row.
 */
function done(id: string, request: string, createdAt: string): Record<string, unknown> {
  return {
    id, projectId: PROJECT, spaceId: SPACE, actorUserId: 'u1', actionId: id, inputHash: 'sha256:x', attempt: 1, fence: null,
    billedCredits: '0.30', billedAt: createdAt, origin: 'web_animation_space', status: 'succeeded', phase: null, steps: [],
    failureReason: null, ownProject: true, usageCredits: 0.3, deadlineAt: createdAt, createdAt, updatedAt: createdAt,
    kind: 'web_animation_create', engine: 'deepseek', request, export: null,
    input: { prompt: request, engine: 'deepseek', aspect: '16:9', durationSeconds: 4, fps: { num: 24, den: 1 } },
    resultSourceVersionId: `80000000-0000-4000-8000-${id.slice(-12)}`, resultAsset: null,
  };
}

/** Renders the Motion Space on its newest result. */
async function show(): Promise<void> {
  const rows = [done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')];
  vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => (
    params.scope === 'timeline'
      ? { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } }
      : { rows: params.group === 'succeeded' ? rows : [], nextCursor: null, totals: { running: 0, succeeded: rows.length, failed: 0 } }
  ) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  render(<QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={CONNECTED}>
    <WebAnimationSpace projectId={PROJECT} spaceId={SPACE} readOnly={false} myRole='editor' />
    {/* Somewhere else on the page the user types, as the chat panel beside the Space. */}
    <textarea aria-label='elsewhere' />
  </SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>);
  await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
}

/**
 * Opens an annotation on the frame at the playhead and writes it.
 * @param text - What it says.
 */
async function writeAnnotation(text: string): Promise<void> {
  await user.click(screen.getByTestId('motion-action-add-annotation'));
  const preview = screen.getByTestId('motion-preview');
  vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 200 }));
  fireEvent.click(preview, { clientX: 100, clientY: 100 });
  const box = await screen.findByTestId('doc-comment-motion-annotation-input');
  await user.click(box);
  fillMentionBox(box, text);
}

/**
 * Writes an annotation and presses Save, collab holding its answer.
 * @param text - What it says.
 */
async function saveUnanswered(text = 'Logo too small'): Promise<void> {
  fakeCollab.holding = true;
  await writeAnnotation(text);
  await user.click(screen.getByTestId('doc-comment-motion-annotation-save'));
}

/** Lets the held collab write and answer everything. */
async function collabAnswers(): Promise<void> {
  await act(async () => {
    fakeCollab.release();
    await fakeCollab.settled();
  });
}

/** Lets the held collab refuse everything. */
async function collabRefuses(): Promise<void> {
  fakeCollab.refusal = { code: 'FORBIDDEN', message: 'no' };
  await collabAnswers();
  fakeCollab.refusal = null;
}

/**
 * Puts the playhead somewhere with the keyboard on the play bar.
 * @param keys - The keys.
 */
async function seek(keys: string): Promise<void> {
  within(screen.getByTestId('motion-bottom-bar')).getByRole('slider').focus();
  await user.keyboard(keys);
}

/** Closes the open card with its own button, apart from the panel's. */
async function closeCard(): Promise<void> {
  const panel = screen.queryByTestId('motion-panel-annotations');
  await user.click(screen.getAllByRole('button', { name: t('spaces.webAnimation.closePanel') }).find((button) => panel === null || !panel.contains(button))!);
}

/**
 * The annotation panel, opened when it is not.
 * @returns It.
 */
async function annotationPanel(): Promise<HTMLElement> {
  if (screen.queryByTestId('motion-panel-annotations') === null) await user.click(screen.getByTestId('motion-open-annotations'));
  return screen.findByTestId('motion-panel-annotations');
}

/**
 * The open card of an annotation being sent.
 * @returns Its entry's status and words.
 */
function sendingCard(): { status: string | null; text: string | null; card: HTMLElement } {
  const card = screen.getByTestId('motion-sending-card');
  const entry = within(card).getByTestId('annotation-send-entry');
  return { status: entry.getAttribute('data-status'), text: entry.textContent, card };
}

/**
 * The Space's annotations as its document holds them.
 * @returns How many threads.
 */
function threadCount(): number {
  return [...webAnimationAnnotationThreads(getDoc(NAME)).keys()].length;
}

/**
 * Seeds a written annotation on a result.
 * @param text - What it says.
 * @param executionId - The result.
 * @param timeSeconds - Its time.
 */
async function seedThread(text: string, executionId: string, timeSeconds: number): Promise<void> {
  const seed = new YjsThreadStore('u2', webAnimationAnnotationThreads(getDoc(NAME)), new DefaultThreadStoreAuth('u2', 'editor'));
  await seed.createThread({ initialComment: { body: asCommentBody(text) as never }, metadata: { webAnimationAnchor: { executionId, timeSeconds, point: null } } });
}

beforeEach(() => {
  _resetForTests();
  vi.mocked(timelineApi.limits).mockReset().mockResolvedValue(LIMITS as never);
  vi.mocked(timelineApi.previewUrl).mockReset().mockResolvedValue({ url: 'https://preview.example/web-animation/t/index.html' });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetAnnotationSendQueueForTests();
  clearAllDocSizes();
  useCurrentUserStore.setState({ user: null });
  useSpaceOpenRequestStore.setState({ state: { status: 'none' } });
  for (const client of clients.splice(0)) client.clear();
  _resetForTests();
  fakeCollab.reset();
});

describe('a new Motion annotation while collab answers (A13)', () => {
  it('closes its box on Save, a card marked sending in its place with its time, its point still on the frame', async () => {
    await show();
    // Ten tenths of a second in.
    await seek('{PageUp>10/}');
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:01.0 / 0:04.0');
    await saveUnanswered();

    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
    const { status, text, card } = sendingCard();
    expect(status).toBe('sending');
    expect(text).toContain('Logo too small');
    expect(card).toHaveTextContent('0:01.0');
    const pin = screen.getByTestId(SENDING_PIN);
    expect([pin.style.left, pin.style.top]).toEqual([POINT.left, POINT.top]);
    expect(screen.queryByTestId('motion-draft-pin')).toBeNull();
    expect(fakeCollab.types()).toEqual(['annotation:thread:create']);
  });

  it('shows its pin only while the playhead is near its time', async () => {
    await show();
    await saveUnanswered();
    expect(screen.getByTestId(SENDING_PIN)).toBeInTheDocument();
    await seek('{End}');
    expect(screen.queryByTestId(SENDING_PIN)).toBeNull();
    await seek('{Home}');
    expect(screen.getByTestId(SENDING_PIN)).toBeInTheDocument();
  });

  it('is listed in the annotation panel after everything else on its result', async () => {
    await seedThread('A later note', NEWER, 3);
    await seedThread('An old note', OLDER, 1);
    await show();
    await saveUnanswered();

    const item = within(await annotationPanel()).getByTestId(SENDING_ITEM);
    expect(item).toHaveTextContent('Logo too small');
    const group = item.closest('section')!;
    expect(group).toHaveTextContent('Newer logo');
    const listed = within(group).getAllByRole('button').map((button) => /later note|Logo too small/.exec(button.textContent ?? '')?.[0]);
    expect(listed).toEqual(['later note', 'Logo too small']);
  });

  it('is listed in the annotation panel when the Space has no other annotation', async () => {
    await show();
    await saveUnanswered();
    const panel = await annotationPanel();
    expect(within(panel).getByTestId(SENDING_ITEM)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent(t('spaces.webAnimation.noAnnotations'));
  });

  it.each([
    ['its pin', async () => user.click(screen.getByTestId(SENDING_PIN))],
    ['its item in the annotation panel', async () => user.click(within(await annotationPanel()).getByTestId(SENDING_ITEM))],
  ])('opens its closed card again from %s', async (_where, press) => {
    await show();
    await saveUnanswered();
    await closeCard();
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(screen.getByTestId(SENDING_PIN)).toBeInTheDocument();

    await press();
    expect(sendingCard().text).toContain('Logo too small');
  });

  it('is left out of another result, and opened from the panel there shows its own', async () => {
    await show();
    await saveUnanswered();
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${OLDER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(screen.queryByTestId(SENDING_PIN)).toBeNull();

    await user.click(within(await annotationPanel()).getByTestId(SENDING_ITEM));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(sendingCard().text).toContain('Logo too small');
  });

  it('is still there after the Space tab is closed and opened again', async () => {
    await show();
    await saveUnanswered();
    cleanup();
    await show();
    expect(screen.getByTestId(SENDING_PIN)).toBeInTheDocument();
    expect(within(await annotationPanel()).getByTestId(SENDING_ITEM)).toHaveTextContent('Logo too small');
  });

  it('gives its place to the written annotation\'s card while its own is open', async () => {
    await show();
    await saveUnanswered();
    expect(sendingCard().status).toBe('sending');
    await collabAnswers();

    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('Logo too small');
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(screen.queryByTestId('annotation-send-entry')).toBeNull();
    expect(screen.queryByTestId(SENDING_PIN)).toBeNull();
    expect(screen.getByTestId(/^motion-pin-/)).toBeInTheDocument();
    expect(threadCount()).toBe(1);
  });

  it('opens nothing once written when its card was closed', async () => {
    await show();
    await saveUnanswered();
    expect(sendingCard().status).toBe('sending');
    await closeCard();
    await collabAnswers();

    await waitFor(() => expect(screen.getByTestId(/^motion-pin-/)).toBeInTheDocument());
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(screen.queryByTestId(SENDING_PIN)).toBeNull();
  });
});

// Design 7.1, "written": the Space page mounted when the annotation lands changes its own open card, though another
// one sent it.
describe('a new Motion annotation written after its Space tab was closed and opened again (A13)', () => {
  it('gives its place to the written annotation\'s card when its card was opened again from its pin', async () => {
    await show();
    await saveUnanswered();
    cleanup();
    await show();
    await user.click(screen.getByTestId(SENDING_PIN));
    expect(sendingCard().status).toBe('sending');
    await collabAnswers();

    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('Logo too small');
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(threadCount()).toBe(1);
  });

  it('gives its place to the written annotation\'s card on Retry from its card opened again from its pin', async () => {
    await show();
    await saveUnanswered();
    await collabRefuses();
    cleanup();
    await show();
    await user.click(screen.getByTestId(SENDING_PIN));
    expect(sendingCard().status).toBe('failed');
    await user.click(within(sendingCard().card).getByTestId('annotation-send-retry'));
    await act(() => fakeCollab.settled());

    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('Logo too small');
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(threadCount()).toBe(1);
  });
});

// One card that changes what it holds: nothing opens, so nothing takes the keyboard (design 7.1).
describe('where the keyboard is when a sent Motion annotation is written (A13)', () => {
  /** Let collab write the annotation, and wait for its card to hold the thread. */
  async function land(): Promise<void> {
    await collabAnswers();
    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('Logo too small');
  }

  it('stays in a box elsewhere on the page, the words going on there', async () => {
    await show();
    await saveUnanswered();
    const elsewhere = screen.getByRole('textbox', { name: 'elsewhere' });
    await user.click(elsewhere);
    await user.keyboard('make it ');
    await land();
    expect(elsewhere).toHaveFocus();
    await user.keyboard('slower');
    expect(elsewhere).toHaveValue('make it slower');
  });

  it('stays on the play bar', async () => {
    await show();
    await saveUnanswered();
    const playhead = within(screen.getByTestId('motion-bottom-bar')).getByRole('slider');
    playhead.focus();
    await land();
    expect(playhead).toHaveFocus();
  });

  it('stays on the card\'s own button', async () => {
    await show();
    await saveUnanswered();
    const close = within(screen.getByTestId('motion-sending-card')).getByRole('button', { name: t('spaces.webAnimation.closePanel') });
    close.focus();
    await land();
    expect(close).toBeInTheDocument();
    expect(close).toHaveFocus();
  });

  it('control: stays in the box of the next annotation', async () => {
    await show();
    await saveUnanswered();
    await writeAnnotation('And slower');
    const box = screen.getByTestId('doc-comment-motion-annotation-input');
    expect(box).toHaveFocus();
    await collabAnswers();
    expect(threadCount()).toBe(1);
    expect(box).toHaveFocus();
  });

  it('control: goes to the card of a written annotation opened by its pin, also from the one just written', async () => {
    const thread = new YjsThreadStore('u2', webAnimationAnnotationThreads(getDoc(NAME)), new DefaultThreadStoreAuth('u2', 'editor'));
    const { id } = await thread.createThread({ initialComment: { body: asCommentBody('A note with a pin') as never }, metadata: { webAnimationAnchor: { executionId: NEWER, timeSeconds: 0, point: { x: 0.5, y: 0.5 } } } });
    await show();
    await user.click(await screen.findByTestId(`motion-pin-${id}`));
    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('A note with a pin');
    await waitFor(() => expect(screen.getByTestId('motion-thread-card-popover')).toHaveFocus());

    await closeCard();
    await saveUnanswered();
    await land();
    await user.click(screen.getByTestId(`motion-pin-${id}`));
    await waitFor(() => expect(screen.getByTestId('motion-thread-card')).toHaveTextContent('A note with a pin'));
    await waitFor(() => expect(screen.getByTestId('motion-thread-card-popover')).toHaveFocus());
  });
});

describe('a sent Motion annotation whose result is on no loaded page (A13)', () => {
  const FAR = '90000000-0000-4000-8000-0000000000d7';

  it.each(['sending', 'failed'] as const)('is listed under that result\'s title while %s', async (status) => {
    vi.mocked(timelineApi.getExecution).mockReset().mockImplementation(async (_project: string, _space: string, id: string) => {
      if (id !== FAR) throw new Error('not found');
      return done(FAR, 'Far logo', '2026-11-14T09:00:00.000000Z') as never;
    });
    await show();
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: FAR }, spaceId: SPACE } }));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', FAR));
    await saveUnanswered();
    if (status === 'failed') await collabRefuses();
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${NEWER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));

    const panel = await annotationPanel();
    const group = within(panel).getByTestId(SENDING_ITEM).closest('section')!;
    expect(await within(group).findByRole('heading', { name: 'Far logo' })).toBeInTheDocument();
    expect(within(panel).queryByText(t('spaces.webAnimation.unlistedResult'))).toBeNull();
  });
});

describe('the header of a sent Motion annotation\'s card (A13)', () => {
  it('control: has the sending word beside the name, where its written card has the time', async () => {
    useCurrentUserStore.setState({ user: { id: 'u1', name: 'Ada', email: 'ada@example.com', personalStudio: null, membershipTier: 'base' } });
    await show();
    await saveUnanswered();
    expect(statusWordPlace(sendingCard().card, 'sending', 'Ada').classes).not.toContain('ml-auto');
  });
});

describe('another Motion annotation while one is being sent (A13)', () => {
  it('keeps its box and its words when the first one is written', async () => {
    await show();
    await saveUnanswered();
    await writeAnnotation('And slower');
    await collabAnswers();

    expect(threadCount()).toBe(1);
    expect(mentionBoxText(screen.getByTestId('doc-comment-motion-annotation-input'))).toBe('And slower');
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
  });

  it('is sent beside the first one, in a card of its own, both in the panel in the order they were sent', async () => {
    await show();
    await saveUnanswered();
    await saveUnanswered('And slower');

    const { text, card } = sendingCard();
    expect(text).toContain('And slower');
    expect(card).not.toHaveTextContent('Logo too small');
    const listed = within(await annotationPanel()).getAllByTestId(SENDING_ITEM).map((item) => /Logo too small|And slower/.exec(item.textContent ?? '')?.[0]);
    expect(listed).toEqual(['Logo too small', 'And slower']);

    await collabAnswers();
    expect(threadCount()).toBe(2);
    await waitFor(() => expect(screen.queryByTestId(SENDING_ITEM)).toBeNull());
    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('And slower');
  });
});

describe('a new Motion annotation that was not written (A13)', () => {
  it('stays as failed in its card, and Retry after a refusal writes it under a new request id', async () => {
    await show();
    await saveUnanswered();
    await collabRefuses();

    expect(sendingCard().status).toBe('failed');
    expect(sendingCard().text).toContain('Logo too small');
    expect(screen.getByTestId(SENDING_PIN)).toBeInTheDocument();
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();

    fakeCollab.holding = true;
    await user.click(within(sendingCard().card).getByTestId('annotation-send-retry'));
    expect(sendingCard().status).toBe('sending');
    await collabAnswers();

    expect(await screen.findByTestId('motion-thread-card')).toHaveTextContent('Logo too small');
    expect(threadCount()).toBe(1);
    const [refused, retried] = fakeCollab.requests;
    expect(fakeCollab.requests).toHaveLength(2);
    expect(retried!.id).not.toBe(refused!.id);
  });

  it('says so when collab gives no answer, and Retry sends the same request id', async () => {
    await show();
    fakeCollab.holding = true;
    await writeAnnotation('Logo too small');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(screen.getByTestId('doc-comment-motion-annotation-save'));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    vi.useRealTimers();

    expect(vi.mocked(toast.error).mock.calls).toEqual([[t('spaces.webAnimation.annotationFailed')]]);
    expect(sendingCard().status).toBe('failed');
    await user.click(within(sendingCard().card).getByTestId('annotation-send-retry'));
    const [unanswered, retried] = fakeCollab.requests;
    expect(fakeCollab.requests).toHaveLength(2);
    expect(retried!.id).toBe(unanswered!.id);
  });

  it('goes with its card, its pin and its item in the panel on Discard', async () => {
    await show();
    await saveUnanswered();
    await collabRefuses();
    await user.click(within(sendingCard().card).getByTestId('annotation-send-discard'));

    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(screen.queryByTestId(SENDING_PIN)).toBeNull();
    const panel = await annotationPanel();
    expect(within(panel).queryByTestId(SENDING_ITEM)).toBeNull();
    expect(panel).toHaveTextContent(t('spaces.webAnimation.noAnnotations'));
    expect(threadCount()).toBe(0);
    expect(fakeCollab.requests).toHaveLength(1);
  });
});

describe('a new Motion annotation in a full Space (A13)', () => {
  it('keeps its box open with its words and sends nothing', async () => {
    await show();
    await writeAnnotation('Logo too small');
    enterSize(NAME, 'F');
    await user.click(screen.getByTestId('doc-comment-motion-annotation-save'));

    expect(mentionBoxText(screen.getByTestId('doc-comment-motion-annotation-input'))).toBe('Logo too small');
    expect(screen.queryByTestId('motion-sending-card')).toBeNull();
    expect(vi.mocked(toast.warning).mock.calls.map(([words]) => words)).toEqual([SIZE_COPY_EN.T_ADD]);
    expect(fakeCollab.requests).toEqual([]);
  });
});
