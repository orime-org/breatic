// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Motion Space as users meet it (#1490 design §7): no top bar, the preview filling the Space, and one floating
 * bottom bar of icon buttons with play first and the Executions, Annotations and New group last. The two panels open
 * one at a time, docked inside the Space; a Viewer sees no New. With no result the preview offers New; otherwise it
 * opens the newest finished result.
 */

import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { t, webAnimationAnnotationThreads } from '@breatic/shared';
import { DefaultThreadStoreAuth } from '@blocknote/core/comments';
import { YjsThreadStore } from '@blocknote/core/yjs';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { ApiException } from '@web/data/api/types';
import { timelineApi } from '@web/data/api/timeline';
import type * as TimelineApiModule from '@web/data/api/timeline';
import type * as PopoverModule from '@web/components/ui/popover';
import type * as TabsModule from '@web/components/ui/tabs';
import type * as FilterButtonModule from '@web/components/FilterButton';
import { getSceneControls } from '@web/data/api/scene';
import type * as SceneApiModule from '@web/data/api/scene';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import { fakeCollab } from '@web/data/yjs/__tests__/helpers/fake-collab';
import { SpaceConnectionContext } from '@web/data/yjs/space-connection';
import type { SocketState } from '@web/data/yjs/use-socket';
import type { KeyFailureWords } from '@web/features/byok/key-failure-words';
import { downloadAsset } from '@web/lib/download';
import { EditRightProvider } from '@web/lib/edit-right';
import { toast } from '@web/lib/toast';
import { spendCapMessage } from '@web/lib/spend-cap-message';
import { placeVideoOnCanvas } from '@web/spaces/canvas/place-video-on-canvas';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { commentBodyText } from '@web/lib/comment-body-text';
import { webAnimationAnnotationStore } from '@web/spaces/web-animation/annotation-thread-store';
import { motionListQueryKey } from '@web/spaces/web-animation/use-motion-lists';
import { WebAnimationSpace } from '@web/spaces/web-animation/WebAnimationSpace';
import { useCurrentUserStore } from '@web/stores';
import { useSpaceOpenRequestStore } from '@web/stores/space-open-request';
import { resetAnnotationSendQueueForTests } from '@web/stores/annotation-send-queue';
import { resetRunOnceForTests } from '@web/stores/task-actions-in-flight';
import { expectOnNeighboursSide } from '@web/test-utils/__tests__/one-piece';
import { fillMentionBox, mentionBoxText } from '@web/test-utils/mention-box';
import { RightToLeftRoot, directionAt, sliderRuns, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

vi.mock('@web/data/api/timeline', async (importOriginal) => {
  const actual = await importOriginal<typeof TimelineApiModule>();
  return {
    ...actual,
    timelineApi: { ...actual.timelineApi, listSpaceExecutions: vi.fn(), getExecution: vi.fn(), previewUrl: vi.fn(), limits: vi.fn(), acceptExecution: vi.fn(), cancelExecution: vi.fn() },
  };
});
vi.mock('@hyperframes/player', () => ({}));
vi.mock('@web/data/api/scene', async (importOriginal) => ({ ...await importOriginal<typeof SceneApiModule>(), getSceneControls: vi.fn() }));
vi.mock('@web/spaces/canvas/place-video-on-canvas', () => ({ placeVideoOnCanvas: vi.fn() }));
vi.mock('@web/lib/download', () => ({ downloadAsset: vi.fn() }));
/** The props every PopoverContent was last rendered with, in render order. */
const popoverContentProps: Array<Record<string, unknown>> = [];
vi.mock('@web/components/ui/popover', async (importOriginal) => {
  const actual = await importOriginal<typeof PopoverModule>();
  const Recorded = React.forwardRef<HTMLDivElement, React.ComponentProps<typeof actual.PopoverContent>>(function Recorded(props, ref) {
    popoverContentProps.push(props as Record<string, unknown>);
    return <actual.PopoverContent ref={ref} {...props} />;
  });
  return { ...actual, PopoverContent: Recorded };
});
// Collab writes every annotation (inner#2291); this stands in for it.
vi.mock('@web/data/yjs/collab-socket', async (importOriginal) =>
  (await import('@web/data/yjs/__tests__/helpers/fake-collab')).withFakeCollab(await importOriginal()));
vi.mock('@web/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
// The Project page's key words, as its key plan gives them; a case sets them (inner#1953).
const keyWords = vi.hoisted((): { current: KeyFailureWords | undefined } => ({ current: undefined }));
vi.mock('@web/features/byok/key-failure-words', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useKeyFailureWords: () => keyWords.current,
}));
/** How often each panel's own parts rendered: the execution list's tab strip and the annotation panel's filters. */
const panelRenders = { tabsList: 0, filterButton: 0 };
vi.mock('@web/components/ui/tabs', async (importOriginal) => {
  const actual = await importOriginal<typeof TabsModule>();
  const Counted = React.forwardRef<HTMLDivElement, React.ComponentProps<typeof actual.TabsList>>(function Counted(props, ref) {
    panelRenders.tabsList += 1;
    return <actual.TabsList ref={ref} {...props} />;
  });
  return { ...actual, TabsList: Counted };
});
vi.mock('@web/components/FilterButton', async (importOriginal) => {
  const actual = await importOriginal<typeof FilterButtonModule>();
  return { ...actual, FilterButton: (props: React.ComponentProps<typeof actual.FilterButton>) => { panelRenders.filterButton += 1; return <actual.FilterButton {...props} />; } };
});

const PROJECT = '60000000-0000-4000-8000-000000000001';
const SPACE = '70000000-0000-4000-8000-000000000001';
const OLDER = '90000000-0000-4000-8000-000000000001';
const NEWER = '90000000-0000-4000-8000-000000000002';
const EXPORT = '90000000-0000-4000-8000-0000000000e1';
const CONNECTED: SocketState = { provider: null, synced: true, hasEverSynced: true, status: 'connected', writeAccess: 'granted', authFailedReason: null };
const LIMITS = {
  defaults: { width: 1920, height: 1080, fps: { num: 24, den: 1 } },
  assets: { pageSize: 50, pageMax: 100 },
  webAnimation: { promptMaxLength: 4000, durationSeconds: { min: 1, max: 60, default: 4 }, aspects: ['16:9', '9:16', '1:1'], playerLoadTimeoutMs: 15000 },
};
const clients: QueryClient[] = [];

/**
 * A finished create row as the list answers it.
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

/** The video a finished export carries by its address (inner#2171). */
const EXPORT_VIDEO = {
  url: 'https://cdn.example/v.mp4', coverUrl: null, width: 1920, height: 1080, durationSeconds: 4, mimeType: 'video/mp4', sizeBytes: 1,
};

/**
 * A finished export of a finished create row, as the list answers it.
 * @param source - The create row it renders.
 * @returns The row.
 */
function exported(source: Record<string, unknown>): Record<string, unknown> {
  const { engine: _engine, request: _request, export: _export, resultSourceVersionId: _version, input: _input, ...common } = source;
  return {
    ...common, id: EXPORT, actionId: EXPORT, kind: 'web_animation_export', engine: null, resultSourceVersionId: null, resultAsset: null,
    input: { sourceVersionId: source.resultSourceVersionId, width: 1920, height: 1080, fps: { num: 24, den: 1 }, durationFrames: 96, videoKey: 'v/k.mp4' },
    source: { executionId: source.id, request: source.request },
  };
}

/**
 * Answer the Space's own lists with these rows: succeeded rows under Completed, the rest under their own tab; the
 * Timeline-made group stays empty.
 * @param succeeded - The succeeded rows, newest first.
 * @param others - The rows in progress and the failed ones.
 * @param others.running - Rows in progress.
 * @param others.failed - Rows that failed, were cancelled or expired.
 * @throws {never} Never.
 */
function listing(succeeded: Array<Record<string, unknown>>, { running = [], failed = [] }: { running?: Array<Record<string, unknown>>; failed?: Array<Record<string, unknown>> } = {}): void {
  const groups: Record<string, Array<Record<string, unknown>>> = { succeeded, running, failed };
  vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => (
    params.scope === 'timeline'
      ? { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } }
      : { rows: groups[params.group ?? 'succeeded'] ?? [], nextCursor: null, totals: { running: running.length, succeeded: succeeded.length, failed: failed.length } }
  ) as never);
}

/**
 * Render the Motion Space for an Editor or a Viewer.
 * @param readOnly - Whether the user is a Viewer.
 * @param wrapper - What stands around the page, when a test needs it.
 * @returns The Space's element.
 */
function show(readOnly = false, wrapper?: typeof RightToLeftRoot): HTMLElement {
  showInActivity(readOnly, wrapper);
  return screen.getByTestId('space-region');
}

/**
 * Render the Motion Space inside a React Activity, as the Project page keeps a Space tab that is not shown.
 * @param readOnly - Whether the user is a Viewer.
 * @param wrapper - What stands around the page, when a test needs it.
 * @returns Hides or shows the Space again.
 */
function showInActivity(readOnly = false, wrapper?: typeof RightToLeftRoot): (mode: 'visible' | 'hidden') => void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  const tree = (mode: 'visible' | 'hidden'): React.JSX.Element => <QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={CONNECTED}>
    <div data-region='space' data-testid='space-region'>
      <React.Activity mode={mode}>
        <WebAnimationSpace projectId={PROJECT} spaceId={SPACE} readOnly={readOnly} myRole={readOnly ? 'viewer' : 'editor'} />
      </React.Activity>
    </div>
  </SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>;
  const { rerender } = render(tree('visible'), { wrapper });
  return (mode) => rerender(tree(mode));
}

/**
 * Seed annotation threads into the Space's document before it opens.
 * @param anchors - Each thread's words, result and time.
 */
async function seedThreads(anchors: Array<{ text: string; executionId: string; timeSeconds: number; point?: { x: number; y: number }; resolved?: boolean }>): Promise<string[]> {
  const store = webAnimationAnnotationStore({ doc: getDoc(docName.webAnimationSpace(PROJECT, SPACE)), readWho: () => ({ role: 'editor', viewerId: 'u1' }) });
  const ids: string[] = [];
  for (const { text, executionId, timeSeconds, point = null, resolved = false } of anchors) {
    const thread = await store.createThread({ initialComment: { body: asCommentBody(text) as never }, metadata: { webAnimationAnchor: { executionId, timeSeconds, point } } });
    if (resolved) await store.resolveThread({ threadId: thread.id });
    ids.push(thread.id);
  }
  return ids;
}

/**
 * Writes in an annotation box the way a user does: a press in it, then the words.
 * @param user - The user.
 * @param box - The box's editable element.
 * @param text - What the user writes.
 */
async function writeIn(user: ReturnType<typeof userEvent.setup>, box: HTMLElement, text: string): Promise<void> {
  await user.click(box);
  fillMentionBox(box, text);
}

/**
 * Lay the annotation panel out with one thread's item below the fold, and catch where its viewport is scrolled to.
 * @param threadId - The thread whose item lies below the fold.
 * @returns The scrollTo calls, with the element each was made on.
 */
function threadBelowFold(threadId: string): Array<{ on: Element; options: unknown }> {
  const calls: Array<{ on: Element; options: unknown }> = [];
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
    if (this.getAttribute('data-thread-id') === threadId) return DOMRect.fromRect({ x: 0, y: 1000, width: 300, height: 40 });
    if (this.hasAttribute('data-radix-scroll-area-viewport')) return DOMRect.fromRect({ x: 0, y: 0, width: 300, height: 300 });
    return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
  });
  Element.prototype.scrollTo = function scrollTo(this: Element, options?: unknown) { calls.push({ on: this, options }); } as typeof Element.prototype.scrollTo;
  return calls;
}

let realScrollTo: PropertyDescriptor | undefined;
beforeEach(() => { realScrollTo = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo'); });
afterEach(() => {
  vi.restoreAllMocks();
  if (realScrollTo) Object.defineProperty(Element.prototype, 'scrollTo', realScrollTo);
  else delete (Element.prototype as unknown as Record<string, unknown>).scrollTo;
});

beforeEach(() => {
  _resetForTests();
  listing([]);
  vi.mocked(timelineApi.limits).mockReset().mockResolvedValue(LIMITS as never);
  vi.mocked(timelineApi.previewUrl).mockReset().mockResolvedValue({ url: 'https://preview.example/web-animation/t/index.html' });
});

afterEach(() => {
  cleanup();
  resetAnnotationSendQueueForTests();
  resetRunOnceForTests();
  useCurrentUserStore.setState({ user: null });
  useSpaceOpenRequestStore.setState({ state: { status: 'none' } });
  for (const client of clients.splice(0)) client.clear();
  _resetForTests();
  fakeCollab.reset();
});

describe('the bottom bar', () => {
  it('holds every control: play first, the Executions, Annotations and New group last', async () => {
    show();
    const bar = await screen.findByTestId('motion-bottom-bar');
    const ids = within(bar).getAllByRole('button').map((button) => button.getAttribute('data-testid'));
    expect(ids[0]).toBe('motion-play');
    expect(ids.slice(-3)).toEqual(['motion-open-executions', 'motion-open-annotations', 'motion-new']);
  });

  it('shows icons only, named by their tooltips', async () => {
    show();
    for (const [id, key] of [['motion-open-executions', 'spaces.webAnimation.executions'], ['motion-open-annotations', 'spaces.webAnimation.annotations'], ['motion-new', 'spaces.webAnimation.new']] as const) {
      const button = await screen.findByTestId(id);
      expect(button).toHaveAccessibleName(t(key));
      expect(button.textContent?.trim()).toBe('');
    }
  });

  it('draws New as a plus, apart from the Space type\'s own icon', async () => {
    show();
    const button = await screen.findByTestId('motion-new');
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'));
    expect(button.querySelector('svg.lucide-plus')).not.toBeNull();
    expect(button.querySelector('svg.lucide-clapperboard')).toBeNull();
  });

  it('shows a Viewer the lists but not New', async () => {
    show(true);
    expect(await screen.findByTestId('motion-open-executions')).toBeInTheDocument();
    expect(screen.getByTestId('motion-open-annotations')).toBeInTheDocument();
    expect(screen.queryByTestId('motion-new')).toBeNull();
  });
});

describe('the preview', () => {
  it('offers New in the middle when the Space has no web animation yet', async () => {
    show();
    const empty = await screen.findByTestId('motion-empty');
    expect(empty).toHaveTextContent(t('spaces.webAnimation.empty'));
    expect(within(empty).getByTestId('motion-empty-new')).toBeInTheDocument();
  });

  it('opens the newest finished result', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
  });

  it('opens the newest finished result when an open request that names no result opened the Space', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation' }, spaceId: SPACE } });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(useSpaceOpenRequestStore.getState().state.status).toBe('none');
  });

  it('opens the newest finished result when the result an open request named cannot be read', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    vi.mocked(timelineApi.getExecution).mockReset().mockRejectedValue(new Error('not found'));
    useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: OLDER }, spaceId: SPACE } });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
  });
});

describe('on a right-to-left page', () => {
  // Pins sit at their share of the frame from its left edge, and time runs as on the Timeline.
  it('keeps the frame and the seek bar left to right', async () => {
    turnPageRightToLeft();
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show(false, RightToLeftRoot);
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect({ frame: directionAt(screen.getByTestId('motion-preview')), seek: sliderRuns(screen.getByRole('slider', { name: t('timeline.seek') })) })
      .toEqual({ frame: 'ltr', seek: { dir: 'ltr', from: 'left' } });
  });
});

describe('the two panels', () => {
  it.each([
    ['motion-open-executions', 'tabsList'],
    ['motion-open-annotations', 'filterButton'],
  ] as const)('keeps the panel %s opens still while the result plays', async (button, part) => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId(button));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // The test hands out the play clock's frames itself, so how busy the machine is cannot decide whether it ticks.
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { nextFrame += 1; frames.set(nextFrame, callback); return nextFrame; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    let frameTime = performance.now();
    const tick = (): void => act(() => {
      frameTime = Math.max(frameTime, performance.now()) + 200;
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(frameTime);
    });
    const before = panelRenders[part];
    const clockText = (): string => screen.getByTestId('motion-bottom-bar').textContent ?? '';
    await user.click(screen.getByTestId('motion-play'));
    for (let step = 0; step < 3; step += 1) {
      const shown = clockText();
      tick();
      expect(clockText()).not.toBe(shown);
    }
    expect(panelRenders[part]).toBe(before);
  });

  it('opens the execution list docked inside the Space, and closes it on a second press', async () => {
    const region = show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(region.contains(panel)).toBe(true);
    expect(screen.getByTestId('motion-open-executions')).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByTestId('motion-open-executions'));
    expect(screen.queryByTestId('motion-panel-executions')).toBeNull();
  });

  it('stacks the panels inside the Space, under the Space notices drawn over it', async () => {
    show();
    // Its own stacking context keeps every z-index inside below the outlet's read-only and size notices (z-10).
    expect(await screen.findByTestId('motion-space')).toHaveClass('isolate');
  });

  it('keeps one panel open at a time and closes it with Esc', async () => {
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    await user.click(screen.getByTestId('motion-open-annotations'));
    expect(screen.queryByTestId('motion-panel-executions')).toBeNull();
    expect(await screen.findByTestId('motion-panel-annotations')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('motion-panel-annotations')).toBeNull();
  });

  it('lists finished rows under Completed with the group totals, titled by the one title rule', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await userEvent.setup().click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(await within(panel).findByTestId(`motion-row-${NEWER}`)).toHaveTextContent('Newer logo');
    expect(within(panel).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.completed')) })).toHaveTextContent('1');
  });
});

describe('the current result\'s actions', () => {
  it('offers an Editor Add annotation, Modify and Export on a finished result', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    const bar = await screen.findByTestId('motion-bottom-bar');
    expect(await within(bar).findByTestId('motion-action-add-annotation')).toHaveAccessibleName(t('spaces.webAnimation.addAnnotation'));
    expect(within(bar).getByTestId('motion-action-modify')).toHaveAccessibleName(t('spaces.webAnimation.modify'));
    expect(within(bar).getByTestId('motion-action-export')).toHaveAccessibleName(t('spaces.webAnimation.export'));
  });

  it('turns Export into View video when this Space already has the result\'s export', async () => {
    const exportId = '90000000-0000-4000-8000-0000000000e1';
    listing([{ ...done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), export: { executionId: exportId, status: 'running' } }]);
    show();
    const bar = await screen.findByTestId('motion-bottom-bar');
    expect(await within(bar).findByTestId('motion-action-view-video')).toHaveAccessibleName(t('spaces.webAnimation.viewVideo'));
    expect(within(bar).queryByTestId('motion-action-export')).toBeNull();
  });

  it('shows a Viewer none of the actions that write', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show(true);
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    for (const id of ['motion-action-add-annotation', 'motion-action-modify', 'motion-action-export']) expect(screen.queryByTestId(id)).toBeNull();
  });
});


describe('while a result is read by id', () => {
  beforeEach(() => {
    vi.mocked(timelineApi.getExecution).mockReset().mockReturnValue(new Promise(() => {}));
  });

  it('keeps View video waiting, and starts no annotation, until the video\'s row lands', async () => {
    listing([{ ...done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), export: { executionId: EXPORT, status: 'succeeded' } }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-view-video'));
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalledWith(PROJECT, SPACE, EXPORT, expect.any(AbortSignal)));
    expect(screen.getByTestId('motion-action-view-video')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('motion-action-add-annotation')).toHaveAttribute('aria-busy', 'true');
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
  });

  it('keeps View source waiting until the source\'s row lands', async () => {
    listing([exported(done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'))]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    await userEvent.setup().click(screen.getByTestId('motion-action-view-source'));
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalledWith(PROJECT, SPACE, NEWER, expect.any(AbortSignal)));
    expect(screen.getByTestId('motion-action-view-source')).toHaveAttribute('aria-busy', 'true');
  });

  it('shows the Modified from result waiting, on opening the details again, until its row lands', async () => {
    listing([{
      ...done(NEWER, 'Make the logo bigger', '2026-11-15T09:30:00.000000Z'), kind: 'web_animation_modify', base: { executionId: OLDER, request: 'Older logo' },
      input: { baseSourceVersionId: `80000000-0000-4000-8000-${OLDER.slice(-12)}`, instruction: 'Make the logo bigger', engine: 'deepseek', aspect: '16:9', durationSeconds: 4, fps: { num: 24, den: 1 } },
    }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-details'));
    await user.click(await screen.findByRole('button', { name: 'Older logo' }));
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalledWith(PROJECT, SPACE, OLDER, expect.any(AbortSignal)));
    await user.click(screen.getByTestId('motion-details'));
    expect(await screen.findByRole('button', { name: 'Older logo' })).toHaveAttribute('aria-busy', 'true');
  });
});

describe('a result read by id', () => {
  it('shows again from the read it already has, with no second request', async () => {
    const source = { ...done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), export: { executionId: EXPORT, status: 'succeeded' } };
    vi.mocked(timelineApi.getExecution).mockReset().mockResolvedValue(source as never);
    listing([exported(source)]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-view-source'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await user.click(await screen.findByTestId('motion-action-view-video'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    await user.click(screen.getByTestId('motion-action-view-source'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(timelineApi.getExecution).toHaveBeenCalledTimes(1);
  });
});

describe('switching result while an annotation is being added', () => {
  /**
   * List a finished result that already has its export, and open it.
   * @returns The user.
   */
  async function onResultWithVideo(): Promise<ReturnType<typeof userEvent.setup>> {
    const source = { ...done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), export: { executionId: EXPORT, status: 'succeeded' } };
    listing([source, exported(source), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    await screen.findByTestId('motion-annotation-draft');
    return user;
  }

  it('closes a draft with no words and shows the result asked for', async () => {
    const user = await onResultWithVideo();
    await user.click(screen.getByTestId('motion-action-view-video'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
    expect(screen.queryByTestId('motion-discard-annotation')).toBeNull();
  });

  it('asks before throwing words away, and shows the result asked for once the user agrees', async () => {
    const user = await onResultWithVideo();
    await writeIn(user, screen.getByTestId('doc-comment-motion-annotation-input'), 'Logo too small');
    await user.click(screen.getByTestId('motion-action-view-video'));
    expect(await screen.findByTestId('motion-discard-annotation')).toBeInTheDocument();
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
    await user.click(screen.getByTestId('motion-discard-annotation'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
  });

  it('opens the row picked in the execution list once the user agrees to discard', async () => {
    const user = await onResultWithVideo();
    await writeIn(user, screen.getByTestId('doc-comment-motion-annotation-input'), 'Logo too small');
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${OLDER}`));
    await user.click(await screen.findByTestId('motion-discard-annotation'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
  });

  it('keeps the draft and the result when the user keeps writing', async () => {
    const user = await onResultWithVideo();
    await writeIn(user, screen.getByTestId('doc-comment-motion-annotation-input'), 'Logo too small');
    await user.click(screen.getByTestId('motion-action-view-video'));
    await user.click(await screen.findByRole('button', { name: t('spaces.webAnimation.keepWriting') }));
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
    expect(mentionBoxText(screen.getByTestId('doc-comment-motion-annotation-input'))).toBe('Logo too small');
  });

  it('closes the draft before an open request shows the result it names', async () => {
    const user = await onResultWithVideo();
    await user.click(screen.getByTestId('doc-comment-motion-annotation-input'));
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: OLDER }, spaceId: SPACE } }));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
  });
});

describe('opening an annotation', () => {
  it('jumps back to its time when its card is already open', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    await writeIn(user, await screen.findByTestId('doc-comment-motion-annotation-input'), 'Logo too small');
    await user.click(screen.getByTestId('doc-comment-motion-annotation-save'));
    // The written annotation's card, its own write box gone.
    await screen.findByTestId('motion-thread-card');
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
    const bar = screen.getByTestId('motion-bottom-bar');
    within(bar).getByRole('slider').focus();
    await user.keyboard('{End}');
    expect(bar).toHaveTextContent('0:04.0 / 0:04.0');
    await user.click(screen.getByTestId('motion-open-annotations'));
    const panel = await screen.findByTestId('motion-panel-annotations');
    await user.click(within(panel).getByRole('button', { name: /Logo too small/ }));
    expect(bar).toHaveTextContent('0:00.0 / 0:04.0');
  });

  const GONE = '90000000-0000-4000-8000-0000000000d1';

  /**
   * Open a thread from the annotation panel by its words.
   * @param user - The user.
   * @param text - The thread's words.
   */
  async function openFromPanel(user: ReturnType<typeof userEvent.setup>, text: string): Promise<void> {
    if (screen.queryByTestId('motion-panel-annotations') === null) await user.click(screen.getByTestId('motion-open-annotations'));
    const panel = await screen.findByTestId('motion-panel-annotations');
    await user.click(within(panel).getByRole('button', { name: new RegExp(text) }));
  }

  it('lands on the newly opened thread\'s time after the result an earlier thread named could not be read', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    vi.mocked(timelineApi.getExecution).mockReset().mockRejectedValue(new Error('not found'));
    await seedThreads([{ text: 'Gone note', executionId: GONE, timeSeconds: 3 }, { text: 'Shown note', executionId: NEWER, timeSeconds: 1 }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await openFromPanel(user, 'Gone note');
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(t('spaces.webAnimation.notFound')));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await openFromPanel(user, 'Shown note');
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:01.0 / 0:04.0');
  });

  it('lands on the newly opened thread\'s time after the user picked another row while an earlier one was read', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    vi.mocked(timelineApi.getExecution).mockReset().mockReturnValue(new Promise(() => {}));
    await seedThreads([{ text: 'Gone note', executionId: GONE, timeSeconds: 3 }, { text: 'Older note', executionId: OLDER, timeSeconds: 2 }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await openFromPanel(user, 'Gone note');
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalled());
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${OLDER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    await openFromPanel(user, 'Older note');
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:02.0 / 0:04.0');
  });

  it('keeps the shown result and its time in the preview while a result is read by id', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    vi.mocked(timelineApi.getExecution).mockReset().mockReturnValue(new Promise(() => {}));
    await seedThreads([{ text: 'Gone note', executionId: GONE, timeSeconds: 3 }, { text: 'Shown note', executionId: NEWER, timeSeconds: 1 }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await openFromPanel(user, 'Shown note');
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:01.0 / 0:04.0');
    await openFromPanel(user, 'Gone note');
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalled());
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
    expect(screen.queryByTestId('motion-loading')).toBeNull();
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:01.0 / 0:04.0');
  });

  it('lands on the marker\'s time when it is opened on the shown result after a read that never landed', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    vi.mocked(timelineApi.getExecution).mockReset().mockReturnValue(new Promise(() => {}));
    await seedThreads([{ text: 'Gone note', executionId: GONE, timeSeconds: 3 }, { text: 'Shown note', executionId: NEWER, timeSeconds: 1 }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await openFromPanel(user, 'Gone note');
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalled());
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${NEWER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await user.click(screen.getByRole('button', { name: 'Shown note' }));
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:01.0 / 0:04.0');
  });

  it('keeps an unsent reply with its own thread, and Reply posts each thread\'s own words to it', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    await seedThreads([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }, { text: 'Second note', executionId: NEWER, timeSeconds: 2 }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await openFromPanel(user, 'First note');
    await writeIn(user, within(await screen.findByTestId('motion-thread-card')).getByTestId('doc-comment-reply-input'), 'For the first');
    await openFromPanel(user, 'Second note');
    const card = screen.getByTestId('motion-thread-card');
    expect(mentionBoxText(within(card).getByTestId('doc-comment-reply-input'))).toBe('');
    await writeIn(user, within(card).getByTestId('doc-comment-reply-input'), 'For the second');
    await user.click(within(card).getByTestId('doc-comment-reply-save'));
    const threads = [...webAnimationAnnotationStore({ doc: getDoc(docName.webAnimationSpace(PROJECT, SPACE)), readWho: () => ({ role: 'editor', viewerId: 'u1' }) }).getThreads().values()];
    const bodies = (words: string): string[] => (threads.find((thread) => commentBodyText(thread.comments[0]!.body) === words)?.comments ?? []).map((comment) => commentBodyText(comment.body));
    await waitFor(() => expect(bodies('Second note')).toEqual(['Second note', 'For the second']));
    expect(bodies('First note')).toEqual(['First note']);
    await openFromPanel(user, 'First note');
    expect(mentionBoxText(within(screen.getByTestId('motion-thread-card')).getByTestId('doc-comment-reply-input'))).toBe('For the first');
  });
});

describe('one owner for opening an annotation', () => {
  /**
   * Show NEWER with these threads on it, and the user.
   * @param anchors - The threads.
   * @returns The thread ids and the user.
   */
  async function onNewer(anchors: Parameters<typeof seedThreads>[0]): Promise<{ ids: string[]; user: ReturnType<typeof userEvent.setup> }> {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    const ids = await seedThreads(anchors);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    return { ids, user: userEvent.setup() };
  }

  /**
   * Open a thread from the annotation panel by its words.
   * @param user - The user.
   * @param text - The thread's words.
   */
  async function fromPanel(user: ReturnType<typeof userEvent.setup>, text: string): Promise<void> {
    if (screen.queryByTestId('motion-panel-annotations') === null) await user.click(screen.getByTestId('motion-open-annotations'));
    await user.click(within(await screen.findByTestId('motion-panel-annotations')).getByRole('button', { name: new RegExp(text) }));
  }

  /**
   * The card's own close button, apart from the panel's.
   * @returns The button.
   */
  function closeCardButton(): HTMLElement {
    const panel = screen.queryByTestId('motion-panel-annotations');
    return screen.getAllByRole('button', { name: t('spaces.webAnimation.closePanel') }).find((button) => panel === null || !panel.contains(button))!;
  }

  /**
   * The open card's reply box.
   * @returns The box.
   */
  async function replyBox(): Promise<HTMLElement> {
    return within(await screen.findByTestId('motion-thread-card')).getByTestId('doc-comment-reply-input');
  }

  it('lists a resolved thread opened from its marker, as the active item', async () => {
    const { ids: [id], user } = await onNewer([{ text: 'Settled note', executionId: NEWER, timeSeconds: 1, resolved: true }]);
    await user.click(await screen.findByTestId(`motion-marker-${id}`));
    const panel = await screen.findByTestId('motion-panel-annotations');
    expect(within(panel).getByTestId(`motion-annotation-${id}`)).toHaveAttribute('aria-current', 'true');
    expect(within(panel).getByTestId('motion-annotations-filter-all')).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByTestId('motion-annotations-filter-all-count')).toHaveTextContent('1');
    // Open has nothing to count, so it shows no chip, as Document's comment filter does.
    expect(within(panel).queryByTestId('motion-annotations-filter-open-count')).toBeNull();
  });

  it('scrolls the panel to a thread below the fold opened from its marker', async () => {
    const anchors = Array.from({ length: 8 }, (_, index) => ({ text: `Note ${index}`, executionId: NEWER, timeSeconds: index * 0.4 }));
    const { ids, user } = await onNewer(anchors);
    const target = ids.at(-1)!;
    const calls = threadBelowFold(target);
    await user.click(await screen.findByTestId(`motion-marker-${target}`));
    const panel = await screen.findByTestId('motion-panel-annotations');
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.on).toBe(panel.querySelector('[data-radix-scroll-area-viewport]'));
    expect(calls[0]!.options).toEqual({ top: 1040 - 300, behavior: 'smooth' });
  });

  it('keeps an unsent reply when the card is closed and opened again', async () => {
    const { user } = await onNewer([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }]);
    await fromPanel(user, 'First note');
    await writeIn(user, await replyBox(), 'Half a reply');
    await user.click(closeCardButton());
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
    await fromPanel(user, 'First note');
    expect(mentionBoxText(await replyBox())).toBe('Half a reply');
  });

  it('keeps an unsent reply while a thread on a result still being read is open', async () => {
    vi.mocked(timelineApi.getExecution).mockReset().mockReturnValue(new Promise(() => {}));
    const { user } = await onNewer([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }, { text: 'Far note', executionId: '90000000-0000-4000-8000-0000000000d2', timeSeconds: 1 }]);
    await fromPanel(user, 'First note');
    await writeIn(user, await replyBox(), 'Half a reply');
    await fromPanel(user, 'Far note');
    await waitFor(() => expect(timelineApi.getExecution).toHaveBeenCalled());
    await fromPanel(user, 'First note');
    expect(mentionBoxText(await replyBox())).toBe('Half a reply');
  });

  it('keeps an unsent reply through adding an annotation and cancelling it', async () => {
    const { user } = await onNewer([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }]);
    await fromPanel(user, 'First note');
    await writeIn(user, await replyBox(), 'Half a reply');
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    await screen.findByTestId('motion-annotation-draft');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('motion-annotation-draft')).toBeNull());
    expect(mentionBoxText(await replyBox())).toBe('Half a reply');
  });

  it('clears the reply once it is sent', async () => {
    const { user } = await onNewer([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }]);
    await fromPanel(user, 'First note');
    await writeIn(user, await replyBox(), 'Done now');
    await user.click(within(screen.getByTestId('motion-thread-card')).getByTestId('doc-comment-reply-save'));
    await waitFor(async () => expect(mentionBoxText(await replyBox())).toBe(''));
    await user.click(closeCardButton());
    await fromPanel(user, 'First note');
    expect(mentionBoxText(await replyBox())).toBe('');
  });

  it('closes the open card when an open request shows another result, so it does not come back on returning', async () => {
    const { ids: [id], user } = await onNewer([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }]);
    await fromPanel(user, 'First note');
    await screen.findByTestId('motion-thread-card');
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: OLDER }, spaceId: SPACE } }));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    expect(within(screen.getByTestId('motion-panel-annotations')).getByTestId(`motion-annotation-${id}`)).not.toHaveAttribute('aria-current');
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${NEWER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
  });

  it('closes the open card when another row is picked, so it does not come back on returning', async () => {
    const { user } = await onNewer([{ text: 'First note', executionId: NEWER, timeSeconds: 1 }]);
    await fromPanel(user, 'First note');
    await screen.findByTestId('motion-thread-card');
    await user.click(screen.getByTestId('motion-open-executions'));
    await user.click(await screen.findByTestId(`motion-row-${OLDER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    await user.click(screen.getByTestId(`motion-row-${NEWER}`));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
  });

  it('scrolls the panel once for an opened thread, not again when the Space is shown again', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    const ids = await seedThreads(Array.from({ length: 8 }, (_, index) => ({ text: `Note ${index}`, executionId: NEWER, timeSeconds: index * 0.4 })));
    const setMode = showInActivity();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const calls = threadBelowFold(ids.at(-1)!);
    await userEvent.setup().click(await screen.findByTestId(`motion-marker-${ids.at(-1)!}`));
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => setMode('hidden'));
    act(() => setMode('visible'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(calls).toHaveLength(1);
  });

  it('titles the group of a shown result that is on no loaded page with that result', async () => {
    const FAR = '90000000-0000-4000-8000-0000000000d2';
    vi.mocked(timelineApi.getExecution).mockReset().mockResolvedValue(done(FAR, 'Far logo', '2026-11-14T09:00:00.000000Z') as never);
    const { user } = await onNewer([{ text: 'Far note', executionId: FAR, timeSeconds: 1 }]);
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: FAR }, spaceId: SPACE } }));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', FAR));
    await user.click(screen.getByTestId('motion-open-annotations'));
    const panel = await screen.findByTestId('motion-panel-annotations');
    expect(within(panel).getByRole('heading', { name: 'Far logo' })).toBeInTheDocument();
    expect(within(panel).queryByText(t('spaces.webAnimation.unlistedResult'))).toBeNull();
  });

  it('titles the group of a result on no loaded page and not shown by that result, read by id', async () => {
    const FAR = '90000000-0000-4000-8000-0000000000d4';
    vi.mocked(timelineApi.getExecution).mockReset().mockImplementation(async (_project: string, _space: string, id: string) => {
      if (id !== FAR) throw new Error('not found');
      return done(FAR, 'Far logo', '2026-11-14T09:00:00.000000Z') as never;
    });
    const { user } = await onNewer([{ text: 'Far note', executionId: FAR, timeSeconds: 1 }]);
    await user.click(screen.getByTestId('motion-open-annotations'));
    const panel = await screen.findByTestId('motion-panel-annotations');
    expect(await within(panel).findByRole('heading', { name: 'Far logo' })).toBeInTheDocument();
    expect(within(panel).queryByText(t('spaces.webAnimation.unlistedResult'))).toBeNull();
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
  });
});

describe('the thread card over the frame', () => {
  /**
   * Show NEWER with one thread marking a point near its bottom-right corner, opened from the panel.
   * @returns The user.
   */
  async function openCard(): Promise<ReturnType<typeof userEvent.setup>> {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    await seedThreads([{ text: 'Corner note', executionId: NEWER, timeSeconds: 0, point: { x: 0.98, y: 0.97 } }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-open-annotations'));
    await user.click(within(await screen.findByTestId('motion-panel-annotations')).getByRole('button', { name: /Corner note/ }));
    await screen.findByTestId('motion-thread-card');
    return user;
  }

  it('opens through a Popover kept inside the preview area, beside its point', async () => {
    await openCard();
    const props = popoverContentProps.filter((item) => item['data-testid'] === 'motion-thread-card-popover').at(-1)!;
    expect(props.collisionBoundary).toBe(screen.getByTestId('motion-preview-area'));
    expect(props).toMatchObject({ side: 'right', align: 'start' });
    expect(screen.getByTestId('motion-thread-card-popover')).toContainElement(screen.getByTestId('motion-thread-card'));
  });

  it('opens the annotation write box through the same Popover, at the bottom of the frame before a point is marked', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await userEvent.setup().click(screen.getByTestId('motion-action-add-annotation'));
    const props = popoverContentProps.filter((item) => item['data-testid'] === 'motion-annotation-draft').at(-1)!;
    expect(props.collisionBoundary).toBe(screen.getByTestId('motion-preview-area'));
    // Centred inside the frame's bottom, as the approved demo draws it.
    expect(props).toMatchObject({ side: 'top', align: 'center', sideOffset: 8 });
    expect(screen.getByTestId('motion-annotation-draft')).toContainElement(screen.getByTestId('doc-comment-motion-annotation-input'));
  });

  it('caps both cards at the room the preview area leaves and scrolls what does not fit', async () => {
    const user = await openCard();
    for (const testId of ['motion-thread-card-popover', 'motion-annotation-draft']) {
      if (testId === 'motion-annotation-draft') {
        await user.keyboard('{Escape}');
        await user.click(screen.getByTestId('motion-action-add-annotation'));
      }
      const surface = await screen.findByTestId(testId);
      expect(surface.className).toContain('max-h-[var(--radix-popover-content-available-height)]');
      const viewport = surface.querySelector('[data-radix-scroll-area-viewport]');
      expect(viewport).not.toBeNull();
      expect(viewport!.contains(testId === 'motion-thread-card-popover'
        ? screen.getByTestId('motion-thread-card') : screen.getByTestId('doc-comment-motion-annotation-input'))).toBe(true);
    }
  });

  it('gives each thread opened on the same result a card of its own, scrolled from its top', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    await seedThreads([{ text: 'First note', executionId: NEWER, timeSeconds: 0 }, { text: 'Second note', executionId: NEWER, timeSeconds: 1 }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-open-annotations'));
    const panel = await screen.findByTestId('motion-panel-annotations');
    await user.click(within(panel).getByRole('button', { name: /First note/ }));
    const first = (await screen.findByTestId('motion-thread-card-popover')).querySelector('[data-radix-scroll-area-viewport]');
    await user.click(within(panel).getByRole('button', { name: /Second note/ }));
    await waitFor(() => expect(within(screen.getByTestId('motion-thread-card')).getByText('Second note')).toBeInTheDocument());
    const second = screen.getByTestId('motion-thread-card-popover').querySelector('[data-radix-scroll-area-viewport]');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('keeps the close button outside what scrolls, so a long thread still closes with the mouse', async () => {
    const user = await openCard();
    const surface = screen.getByTestId('motion-thread-card-popover');
    const close = within(surface).getByRole('button', { name: t('spaces.webAnimation.closePanel') });
    expect(surface.querySelector('[data-radix-scroll-area-viewport]')!.contains(close)).toBe(false);
    await user.click(close);
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
  });

  it('closes an annotation write box with no words yet from its own close button', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    const surface = await screen.findByTestId('motion-annotation-draft');
    await user.click(within(surface).getByRole('button', { name: t('spaces.webAnimation.closePanel') }));
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
    expect(screen.getByTestId('motion-action-add-annotation')).not.toHaveAttribute('aria-pressed', 'true');
  });

  it('asks before its close button throws words away, and puts the user back in the box on Keep writing', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    const surface = await screen.findByTestId('motion-annotation-draft');
    await writeIn(user, screen.getByTestId('doc-comment-motion-annotation-input'), 'Logo too small');
    await user.click(within(surface).getByRole('button', { name: t('spaces.webAnimation.closePanel') }));
    await user.click(await screen.findByRole('button', { name: t('spaces.webAnimation.keepWriting') }));
    const input = screen.getByTestId('doc-comment-motion-annotation-input');
    expect(mentionBoxText(input)).toBe('Logo too small');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('stays open when the user presses outside it', async () => {
    await openCard();
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    fireEvent.pointerDown(screen.getByTestId('motion-bottom-bar'));
    fireEvent.pointerDown(document.body);
    expect(screen.getByTestId('motion-thread-card')).toBeInTheDocument();
  });

  it('leaves Esc in a reply box with words to the box, which drops the words, and closes on the next Esc', async () => {
    const user = await openCard();
    await writeIn(user, within(screen.getByTestId('motion-thread-card')).getByTestId('doc-comment-reply-input'), 'Half a reply');
    await user.keyboard('{Escape}');
    expect(mentionBoxText(within(screen.getByTestId('motion-thread-card')).getByTestId('doc-comment-reply-input'))).toBe('');
    expect(screen.getByTestId('motion-panel-annotations')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
    expect(screen.getByTestId('motion-panel-annotations')).toBeInTheDocument();
  });

  it('closes on Esc and leaves the panel open for the next Esc', async () => {
    const user = await openCard();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('motion-thread-card')).toBeNull();
    expect(screen.getByTestId('motion-panel-annotations')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('motion-panel-annotations')).toBeNull();
  });
});

describe('the result a modification started from', () => {
  const MODIFIED = '90000000-0000-4000-8000-0000000000a1';

  /**
   * List a finished modification of OLDER, newest, with OLDER below it, and open it.
   * @returns The user.
   */
  async function onModification(): Promise<ReturnType<typeof userEvent.setup>> {
    listing([{
      ...done(MODIFIED, 'Make the logo bigger', '2026-11-15T09:30:00.000000Z'), kind: 'web_animation_modify', base: { executionId: OLDER, request: 'Older logo' },
      input: { baseSourceVersionId: `80000000-0000-4000-8000-${OLDER.slice(-12)}`, instruction: 'Make the logo bigger', engine: 'deepseek', aspect: '16:9', durationSeconds: 4, fps: { num: 24, den: 1 } },
    }, done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', MODIFIED));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-details'));
    expect(await screen.findByText(t('timeline.webAnimation.usageLabel'))).toBeInTheDocument();
    return user;
  }

  /**
   * Check that a button's request and the words after it run on as one sentence. Straight in the button, a flex box,
   * each would be a column of its own.
   * @param button - The button.
   * @param sentence - All it says.
   */
  function expectRunningSentence(button: HTMLElement, sentence: string): void {
    const line = button.querySelector('bdi')!.parentElement!;
    expect(line).not.toBe(button);
    expect(line.textContent).toBe(sentence);
    expect(line).toHaveClass('wrap-anywhere');
  }

  it('opens the original result\'s annotations at its earliest open one', async () => {
    await seedThreads([
      { text: 'Later open note', executionId: OLDER, timeSeconds: 3 },
      { text: 'Settled note', executionId: OLDER, timeSeconds: 1 },
      { text: 'Earliest open note', executionId: OLDER, timeSeconds: 2 },
    ]);
    const store = webAnimationAnnotationStore({ doc: getDoc(docName.webAnimationSpace(PROJECT, SPACE)), readWho: () => ({ role: 'editor', viewerId: 'u1' }) });
    const settled = [...store.getThreads().values()].find((thread) => commentBodyText(thread.comments[0]!.body) === 'Settled note')!;
    await store.resolveThread({ threadId: settled.id });
    const user = await onModification();
    const button = await screen.findByRole('button', { name: t('spaces.webAnimation.baseWithAnnotations', { base: 'Older logo', count: 2 }) });
    expectRunningSentence(button, t('spaces.webAnimation.baseWithAnnotations', { base: 'Older logo', count: 2 }));
    await user.click(button);
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    expect(await screen.findByTestId('motion-panel-annotations')).toBeInTheDocument();
    expect(screen.getByTestId('motion-bottom-bar')).toHaveTextContent('0:02.0 / 0:04.0');
    expect(within(screen.getByTestId('motion-thread-card')).getByText('Earliest open note')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(t('timeline.webAnimation.usageLabel'))).toBeNull());
  });

  it('scrolls the panel to the original result\'s earliest open annotation below the fold', async () => {
    const ids = await seedThreads(Array.from({ length: 8 }, (_, index) => ({ text: `Note ${index}`, executionId: index === 7 ? OLDER : NEWER, timeSeconds: 1 + index * 0.1 })));
    const calls = threadBelowFold(ids.at(-1)!);
    const user = await onModification();
    await user.click(await screen.findByRole('button', { name: t('spaces.webAnimation.baseWithAnnotations', { base: 'Older logo', count: 1 }) }));
    const panel = await screen.findByTestId('motion-panel-annotations');
    await waitFor(() => expect(calls.filter((call) => call.on === panel.querySelector('[data-radix-scroll-area-viewport]'))).toHaveLength(1));
  });

  it('shows the original result when it has no open annotation', async () => {
    const user = await onModification();
    const button = await screen.findByRole('button', { name: 'Older logo' });
    expectRunningSentence(button, 'Older logo');
    await user.click(button);
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', OLDER));
    expect(screen.queryByTestId('motion-panel-annotations')).toBeNull();
    await waitFor(() => expect(screen.queryByText(t('timeline.webAnimation.usageLabel'))).toBeNull());
  });
});

describe('a preview that cannot load', () => {
  it('says the result a modification starts from is unavailable, and reads it again on Retry', async () => {
    const base = '90000000-0000-4000-8000-0000000000b1';
    const created = done(NEWER, 'Make the dot red', '2026-11-15T09:00:00.000000Z');
    listing([], { failed: [{
      ...created, kind: 'web_animation_modify', status: 'failed', failureReason: 'check', resultSourceVersionId: null, base: { executionId: base, request: 'Gold dot' },
      input: { baseSourceVersionId: '80000000-0000-4000-8000-0000000000b1', instruction: 'Make the dot red', engine: 'deepseek', aspect: '16:9', durationSeconds: 4, fps: { num: 24, den: 1 } },
    }] });
    vi.mocked(timelineApi.getExecution).mockReset().mockRejectedValue(new Error('network'));
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    await user.click(within(await screen.findByTestId('motion-panel-executions')).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.failed')) }));
    await user.click(await screen.findByTestId('motion-retry'));
    const card = await screen.findByTestId('web-animation-base');
    expect(await within(card).findByText(t('timeline.webAnimation.unavailable'))).toBeInTheDocument();
    const reads = vi.mocked(timelineApi.getExecution).mock.calls.length;
    await user.click(within(card).getByRole('button', { name: t('timeline.retry') }));
    await waitFor(() => expect(vi.mocked(timelineApi.getExecution).mock.calls.length).toBeGreaterThan(reads));
  });

  /**
   * List a finished export whose video asset is this one, and open it.
   * @returns The user.
   */
  async function onExport(): Promise<ReturnType<typeof userEvent.setup>> {
    const source = done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z');
    listing([{ ...exported(source), resultAsset: EXPORT_VIDEO }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    return userEvent.setup();
  }

  // The row carries the video by its address (inner#2171 design §4); nothing reads it by id.
  it('shows an export\'s video straight from the address its row carries', async () => {
    const source = done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z');
    const resultAsset = { url: 'https://cdn.example/row.mp4', coverUrl: null, width: 1920, height: 1080, durationSeconds: 4, mimeType: 'video/mp4', sizeBytes: 1 };
    listing([{ ...exported(source), resultAsset } as never]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview').querySelector('video')?.getAttribute('src')).toBe(resultAsset.url));
  });

  it('pauses a playing export while its Space is hidden, as the play bar stops', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const source = done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z');
    listing([{ ...exported(source), resultAsset: EXPORT_VIDEO }]);
    const setMode = showInActivity();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    await waitFor(() => expect(screen.getByTestId('motion-preview').querySelector('video')).not.toBeNull());
    await userEvent.setup().click(screen.getByTestId('motion-play'));
    await waitFor(() => expect(play).toHaveBeenCalled());
    pause.mockClear();
    act(() => setMode('hidden'));
    expect(pause).toHaveBeenCalled();
  });

  it('says an export whose video fails to play is unavailable, and loads it again on Retry', async () => {
    const user = await onExport();
    const preview = screen.getByTestId('motion-preview');
    const video = await waitFor(() => { const found = preview.querySelector('video'); expect(found).not.toBeNull(); return found as HTMLVideoElement; });
    fireEvent.error(video);
    await user.click(await within(preview).findByRole('button', { name: t('timeline.retry') }));
    expect(preview.querySelector('video')).not.toBeNull();
    expect(within(preview).queryByText(t('timeline.webAnimation.unavailable'))).toBeNull();
  });

  it('downloads the export\'s video from its asset address', async () => {
    vi.mocked(downloadAsset).mockReset();
    const user = await onExport();
    const button = screen.getByTestId('motion-action-download');
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(downloadAsset).toHaveBeenCalledExactlyOnceWith('https://cdn.example/v.mp4');
  });
});

/** Read every list again and let React Query tell its observers, which it does on a timer after the read settles. */
async function refetchFailing(): Promise<void> {
  await act(async () => { await clients.at(-1)!.refetchQueries(); await new Promise((resolve) => setTimeout(resolve, 10)); });
}

describe('the selected result', () => {
  it('stays in the preview after a read of the list no longer holds it', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    // A newer result pushes NEWER off the first page.
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => (
      params.group !== 'succeeded' || params.scope === 'timeline'
        ? { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } }
        : { rows: [done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')], nextCursor: 'next', totals: { running: 0, succeeded: 3, failed: 0 } }
    ) as never);
    await refetchFailing();
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
    expect(screen.queryByTestId('motion-empty')).toBeNull();
  });

  it('keeps the tab the user chose when the Space is shown again', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    const setMode = showInActivity();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-open-executions'));
    const inProgress = within(await screen.findByTestId('motion-panel-executions')).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.inProgress')) });
    await user.click(inProgress);
    expect(inProgress).toHaveAttribute('aria-selected', 'true');
    act(() => setMode('hidden'));
    act(() => setMode('visible'));
    expect(within(screen.getByTestId('motion-panel-executions')).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.inProgress')) })).toHaveAttribute('aria-selected', 'true');
  });

});

/**
 * A row of this Space still in progress.
 * @param id - Its id.
 * @param request - Its prompt.
 * @param phase - The step it is on; null while it waits in the queue.
 * @returns The row.
 */
function inProgressRow(id: string, request: string, phase: string | null = 'writing'): Record<string, unknown> {
  return {
    ...done(id, request, '2026-11-15T10:00:00.000000Z'), status: phase === null ? 'queued' : 'running', phase,
    resultSourceVersionId: null, usageCredits: 0, billedCredits: null, billedAt: null,
  };
}

/**
 * A row of this Space that failed, was cancelled or expired.
 * @param row - The row as it was made.
 * @param status - How it ended.
 * @param reason - Why it failed, for a failure.
 * @returns The row.
 */
function endedRow(row: Record<string, unknown>, status: 'failed' | 'cancelled' | 'expired' = 'failed', reason: string | null = 'validation_failed'): Record<string, unknown> {
  return { ...row, status, failureReason: status === 'failed' ? reason : null, resultSourceVersionId: null, resultAsset: null };
}

const RUNNING = '90000000-0000-4000-8000-0000000000a1';
const FAILED = '90000000-0000-4000-8000-0000000000f1';

describe('the execution list\'s three tabs', () => {
  it('holds the finished copy of a row the In progress list still answers as running', async () => {
    const finished = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    listing([finished], { running: [{ ...finished, status: 'running', phase: 'saving', resultSourceVersionId: null }] });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(await screen.findByTestId('motion-action-modify')).toBeInTheDocument();
    expect(screen.getByTestId('motion-play')).toBeEnabled();
  });

  it('keeps Cancel waiting until the list read after it has answered', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { running: [inProgressRow(RUNNING, 'A dot')] });
    show();
    const panel = await (async () => {
      const user = userEvent.setup();
      await user.click(await screen.findByTestId('motion-open-executions'));
      const opened = await screen.findByTestId('motion-panel-executions');
      await user.click(within(opened).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.inProgress')) }));
      return opened;
    })();
    const cancel = within(await within(panel).findByTestId(`motion-row-${RUNNING}`)).getByTestId('motion-cancel');
    vi.mocked(timelineApi.cancelExecution).mockReset().mockImplementation(async () => {
      vi.mocked(timelineApi.listSpaceExecutions).mockReturnValue(new Promise(() => {}));
      return { ...inProgressRow(RUNNING, 'A dot'), status: 'cancelling' } as never;
    });
    fireEvent.click(cancel);
    await waitFor(() => expect(timelineApi.cancelExecution).toHaveBeenCalledOnce());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(within(panel).getByTestId('motion-cancel')).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps Export waiting until the list read after the accept has answered', async () => {
    const shown = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    listing([shown]);
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(async () => {
      vi.mocked(timelineApi.listSpaceExecutions).mockReturnValue(new Promise(() => {}));
      return { ...exported(shown), status: 'queued', resultAsset: null } as never;
    });
    show();
    fireEvent.click(await screen.findByTestId('motion-action-export'));
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByTestId('motion-action-export')).toHaveAttribute('aria-busy', 'true');
  });

  /**
   * Open the execution list on one of its tabs.
   * @param tab - The tab's catalog key.
   * @returns The panel.
   */
  async function openTab(tab: 'completed' | 'inProgress' | 'failed'): Promise<HTMLElement> {
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await user.click(within(panel).getByRole('tab', { name: new RegExp(t(`spaces.webAnimation.${tab}`)) }));
    return panel;
  }

  it('shows Completed, In progress and Failed in that order, each with its total', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { running: [inProgressRow(RUNNING, 'A dot')], failed: [endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'))] });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    const tabs = within(await screen.findByTestId('motion-panel-executions')).getAllByRole('tab');
    await waitFor(() => expect(tabs.map((tab) => tab.textContent)).toEqual([
      `${t('spaces.webAnimation.completed')}1`, `${t('spaces.webAnimation.inProgress')}1`, `${t('spaces.webAnimation.failed')}1`,
    ]));
  });

  it('shows a row in progress with its step and Cancel, and leaves the preview on a press of the row', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { running: [inProgressRow(RUNNING, 'A dot')] });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const panel = await openTab('inProgress');
    const row = await within(panel).findByTestId(`motion-row-${RUNNING}`);
    expect(row).toHaveTextContent(t('timeline.webAnimation.phase.writing'));
    expect(within(row).getByTestId('motion-cancel')).toHaveTextContent(t('timeline.webAnimation.cancel'));
    await userEvent.setup().click(within(row).getByText('A dot'));
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
  });

  it('shows how far a running export has rendered beside its step, and no percent once it saves the video', async () => {
    const source = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    const rendering = { ...exported(source), status: 'running', phase: 'rendering', progress: 40 };
    const saving = { ...exported(source), id: RUNNING, actionId: RUNNING, status: 'running', phase: 'saving', progress: null };
    listing([source], { running: [rendering, saving] });
    show();
    const panel = await openTab('inProgress');
    const row = await within(panel).findByTestId(`motion-row-${EXPORT}`);
    expect(row).toHaveTextContent(`${t('timeline.webAnimation.phase.rendering')} · 40%`);
    const savingRow = await within(panel).findByTestId(`motion-row-${RUNNING}`);
    expect(savingRow).toHaveTextContent(t('timeline.webAnimation.step.savingVideo'));
    expect(savingRow.textContent).not.toContain('%');
  });

  // inner#1968: a run waiting for a running slot wears the canvas's hourglass and says why, as every task list does.
  it.each([['u1', 'canvas.task.waitReasonLimit'], ['u9', 'canvas.task.waitReasonOtherLimit']])(
    'marks a run waiting for a running slot with the hourglass and why, for a run started by %s', async (actorUserId, reason) => {
      act(() => useCurrentUserStore.setState({ user: { id: 'u1' } as never }));
      const waiting = { ...inProgressRow(RUNNING, 'A dot', null), actorUserId, slotWaitSince: '2026-11-15T10:00:01.000000Z', slotWaitLimit: 2 };
      listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { running: [waiting, inProgressRow(FAILED, 'A box')] });
      show();
      const panel = await openTab('inProgress');
      const row = await within(panel).findByTestId(`motion-row-${RUNNING}`);
      expect(within(row).getByTestId('task-waiting-mark')).toBeInTheDocument();
      expect(within(row).queryByTestId('motion-running-mark')).toBeNull();
      expect(row).toHaveTextContent(t('timeline.webAnimation.status.queued'));
      expect(row).toHaveTextContent(t(reason, { limit: 2 }));
      expect(within(row).getByTestId('motion-cancel')).toBeInTheDocument();
      const plain = await within(panel).findByTestId(`motion-row-${FAILED}`);
      expect(within(plain).queryByTestId('task-waiting-mark')).toBeNull();
      expect(within(plain).getByTestId('motion-running-mark')).toBeInTheDocument();
    });

  it('shows a failed row with its reason and Run again, and a cancelled one with its status', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], {
      failed: [endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z')), endedRow(done(RUNNING, 'A dot', '2026-11-15T06:00:00.000000Z'), 'cancelled')],
    });
    show();
    const panel = await openTab('failed');
    const failed = await within(panel).findByTestId(`motion-row-${FAILED}`);
    expect(failed).toHaveTextContent(t('timeline.webAnimation.failure.check'));
    expect(within(failed).getByTestId('motion-retry')).toHaveTextContent(t('timeline.webAnimation.retry'));
    expect(within(panel).getByTestId(`motion-row-${RUNNING}`)).toHaveTextContent(t('timeline.webAnimation.status.cancelled'));
    await userEvent.setup().click(within(failed).getByText('A box'));
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
  });

  it('tells a failed row on the Studio Admin\'s own key why its upstream refused the key (inner#1953)', async () => {
    keyWords.current = { payer: 'admin', payerUserId: 'u-admin', viewerUserId: 'u1', upstreamNames: { openrouter: 'OpenRouter' } };
    try {
      listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { failed: [{
        ...endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'), 'failed', 'account_key_failed'),
        failureUpstream: 'openrouter', failureKeyReason: 'no_balance', failureKeyOwner: 'u-admin',
      }] });
      show();
      const panel = await openTab('failed');
      expect(await within(panel).findByTestId(`motion-row-${FAILED}`)).toHaveTextContent(
        t('canvas.task.failure.account_key_failed', { whose: 'admin', keyReason: 'no_balance', upstream: 'OpenRouter' }),
      );
    } finally {
      keyWords.current = undefined;
    }
  });

  it('opens the creation dialog filled with a failed row\'s request on Run again', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { failed: [endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'))] });
    show();
    const panel = await openTab('failed');
    await userEvent.setup().click(within(await within(panel).findByTestId(`motion-row-${FAILED}`)).getByTestId('motion-retry'));
    expect(await screen.findByDisplayValue('A box')).toBeInTheDocument();
  });

  it('sums an export up by its aspect ratio, as every row is', async () => {
    const wide = exported(done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'));
    const tall = { ...wide, id: OLDER, actionId: OLDER, input: { ...(wide.input as Record<string, unknown>), width: 1080, height: 1920 } };
    listing([wide, tall]);
    show();
    await userEvent.setup().click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(await within(panel).findByTestId(`motion-row-${EXPORT}`)).toHaveTextContent(/Newer logo16:9 · /);
    expect(within(panel).getByTestId(`motion-row-${OLDER}`)).toHaveTextContent(/Newer logo9:16 · /);
  });

  it('says nothing failed on an empty Failed tab', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    const panel = await openTab('failed');
    expect(await within(panel).findByText(t('spaces.webAnimation.emptyFailed'))).toBeInTheDocument();
  });

  it('keeps the preview on the shown result after an accept, opening In progress with the new row marked', async () => {
    const shown = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    const made = { ...exported(shown), status: 'queued', resultAsset: null };
    listing([shown]);
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(async () => {
      listing([shown], { running: [made] });
      return made as never;
    });
    show();
    await userEvent.setup().click(await screen.findByTestId('motion-action-export'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await waitFor(() => expect(within(panel).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.inProgress')) })).toHaveAttribute('aria-selected', 'true'));
    const marked = await within(panel).findByTestId(`motion-row-${EXPORT}`);
    expect(marked).toHaveAttribute('data-marked', 'true');
    // A marked row wears the new-row look; the grey fill means only "the preview shows this row".
    expect(marked).toHaveClass('motion-row-new');
    expect(marked).not.toHaveClass('bg-accent-strong');
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER);
  });
});

describe('the exported video in the preview', () => {
  it('carries the video tag, which a source animation does not', async () => {
    listing([exported(done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'))]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    expect(within(screen.getByTestId('motion-preview')).getByTestId('motion-video-tag')).toHaveTextContent(t('spaces.webAnimation.videoTag'));
  });

  it('shows no video tag on a source animation', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(screen.queryByTestId('motion-video-tag')).toBeNull();
  });
});

describe('the marked row of the execution list', () => {
  /**
   * Lay the execution list out with one row below the fold, or inside it, and catch where its viewport is scrolled to.
   * @param rowId - The row.
   * @param y - The row's top; the viewport shows 0 to 300.
   * @returns The scrollTo calls, with the element each was made on.
   */
  function rowAt(rowId: string, y: number): Array<{ on: Element; options: unknown }> {
    const calls: Array<{ on: Element; options: unknown }> = [];
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
      if (this.getAttribute('data-testid') === `motion-row-${rowId}`) return DOMRect.fromRect({ x: 0, y, width: 300, height: 40 });
      if (this.hasAttribute('data-radix-scroll-area-viewport')) return DOMRect.fromRect({ x: 0, y: 0, width: 300, height: 300 });
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
    });
    Element.prototype.scrollTo = function scrollTo(this: Element, options?: unknown) { calls.push({ on: this, options }); } as typeof Element.prototype.scrollTo;
    return calls;
  }

  /**
   * The calls made on the execution list's own viewport.
   * @param calls - Every scrollTo call.
   * @returns Those on the list's viewport.
   */
  function onList(calls: Array<{ on: Element; options: unknown }>): unknown[] {
    const viewport = screen.queryByTestId('motion-panel-executions')?.querySelector('[data-radix-scroll-area-viewport]');
    return calls.filter((call) => call.on === viewport).map((call) => call.options);
  }

  it('scrolls the list to a row an accept marks below the fold, by the least distance', async () => {
    const shown = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    const made = { ...exported(shown), status: 'queued', resultAsset: null };
    listing([shown]);
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(async () => {
      listing([shown], { running: [made] });
      return made as never;
    });
    const calls = rowAt(EXPORT, 1000);
    show();
    await userEvent.setup().click(await screen.findByTestId('motion-action-export'));
    await waitFor(() => expect(onList(calls)).toEqual([{ top: 740, behavior: 'smooth' }]));
  });

  it('scrolls to a marked row in the group made in a Timeline before', async () => {
    const failed = endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'));
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => (
      params.scope === 'timeline' && params.group === 'failed'
        ? { rows: [failed], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 1 } }
        : { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } }
    ) as never);
    vi.mocked(timelineApi.getExecution).mockReset().mockResolvedValue(failed as never);
    useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: FAILED }, spaceId: SPACE } });
    const calls = rowAt(FAILED, 1000);
    show();
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(within(await within(panel).findByTestId('motion-legacy-group')).getByTestId(`motion-row-${FAILED}`)).toHaveAttribute('data-marked', 'true');
    await waitFor(() => expect(onList(calls)).toEqual([{ top: 740, behavior: 'smooth' }]));
  });

  it('turns an open list to Failed and marks a failed run an open request names while another result shows, and keeps it there when focus comes back to another tab', async () => {
    const shown = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    const failed = endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'), 'cancelled', null);
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => (
      params.scope === 'timeline' && params.group === 'failed'
        ? { rows: [failed], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 1 } }
        : params.scope === 'space' && params.group === 'succeeded'
          ? { rows: [shown], nextCursor: null, totals: { running: 0, succeeded: 1, failed: 0 } }
          : { rows: [], nextCursor: null, totals: { running: 0, succeeded: 1, failed: 1 } }
    ) as never);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await user.click(within(panel).getByRole('tab', { name: /^Completed/ }));
    await waitFor(() => expect(within(panel).getByRole('tab', { name: /^Failed/ })).toHaveTextContent('1'));
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: FAILED }, spaceId: SPACE } }));
    await waitFor(() => expect(within(panel).getByRole('tab', { name: /^Failed/ })).toHaveAttribute('aria-selected', 'true'));
    expect(within(within(panel).getByTestId('motion-legacy-group')).getByTestId(`motion-row-${FAILED}`)).toHaveAttribute('data-marked', 'true');
    // Showing the Space again puts the caret back on the element focused before it was hidden (SpaceOutlet).
    const completed = within(panel).getByRole('tab', { name: /^Completed/ });
    act(() => completed.focus());
    fireEvent.focusIn(completed);
    expect(within(panel).getByRole('tab', { name: /^Failed/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('leaves the list where it is when the marked row already shows', async () => {
    const shown = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    const made = { ...exported(shown), status: 'queued', resultAsset: null };
    listing([shown]);
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(async () => {
      listing([shown], { running: [made] });
      return made as never;
    });
    const calls = rowAt(EXPORT, 100);
    show();
    await userEvent.setup().click(await screen.findByTestId('motion-action-export'));
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(await within(panel).findByTestId(`motion-row-${EXPORT}`)).toHaveAttribute('data-marked', 'true');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(onList(calls)).toEqual([]);
  });
});

describe('the execution list when a read fails', () => {
  it('keeps the rows when Load more fails, and turns Load more into Retry', async () => {
    const first = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string; cursor?: string }) => {
      if (params.group !== 'succeeded' || params.scope === 'timeline') return { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } } as never;
      if (params.cursor !== undefined) throw new Error('network');
      return { rows: [first], nextCursor: 'next', totals: { running: 0, succeeded: 2, failed: 0 } } as never;
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await user.click(await within(panel).findByRole('button', { name: t('timeline.webAnimation.picker.loadMore') }));
    expect(await within(panel).findByRole('button', { name: t('timeline.retry') })).toBeInTheDocument();
    expect(within(panel).getByTestId(`motion-row-${NEWER}`)).toBeInTheDocument();
    expect(within(panel).queryByText(t('spaces.webAnimation.listError'))).toBeNull();
  });

  it('says the list failed on a first read, and shows the list loading while Retry reads it again', async () => {
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => {
      if (params.group !== 'succeeded' || params.scope === 'timeline') return { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } } as never;
      throw new Error('network');
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(await within(panel).findByText(t('spaces.webAnimation.listError'))).toBeInTheDocument();
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(() => new Promise(() => {}));
    await user.click(within(panel).getByRole('button', { name: t('timeline.retry') }));
    await waitFor(() => expect(within(panel).queryByText(t('spaces.webAnimation.listError'))).toBeNull());
    expect(panel.querySelectorAll('.skeleton-shimmer').length).toBeGreaterThan(0);
  });

  it('keeps Retry still while only the other list of the tab reads in the background', async () => {
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => {
      if (params.group !== 'succeeded' || params.scope === 'timeline') return { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } } as never;
      throw new Error('network');
    });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await within(panel).findByText(t('spaces.webAnimation.listError'));
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(() => new Promise(() => {}));
    void clients.at(-1)!.refetchQueries({ queryKey: motionListQueryKey(PROJECT, SPACE, 'timeline', 'succeeded') });
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    // The panel's and the preview's Retry.
    const retries = screen.getAllByRole('button', { name: t('timeline.retry') });
    expect(retries).toHaveLength(2);
    for (const retry of retries) expect(retry).not.toHaveAttribute('aria-busy');
  });

  it('keeps the rows when a background read fails', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await userEvent.setup().click(await screen.findByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await within(panel).findByTestId(`motion-row-${NEWER}`);
    vi.mocked(timelineApi.listSpaceExecutions).mockRejectedValue(new Error('network'));
    await refetchFailing();
    expect(within(panel).getByTestId(`motion-row-${NEWER}`)).toBeInTheDocument();
    expect(within(panel).queryByText(t('spaces.webAnimation.listError'))).toBeNull();
  });
});

describe('the preview when the list read fails', () => {
  /** Fail every read of this Space's Completed list; the other lists answer empty. */
  function failDone(): void {
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(async (params: { group?: string; scope?: string }) => {
      if (params.group !== 'succeeded' || params.scope === 'timeline') return { rows: [], nextCursor: null, totals: { running: 0, succeeded: 0, failed: 0 } } as never;
      throw new Error('network');
    });
  }

  it('says the list failed with Retry on a failed first read, and waits while Retry reads it again', async () => {
    failDone();
    show();
    const preview = await screen.findByText(t('spaces.webAnimation.listError'));
    expect(screen.queryByTestId('motion-loading')).toBeNull();
    vi.mocked(timelineApi.listSpaceExecutions).mockImplementation(() => new Promise(() => {}));
    await userEvent.setup().click(within(preview.parentElement as HTMLElement).getByRole('button', { name: t('timeline.retry') }));
    expect(await screen.findByTestId('motion-loading')).toBeInTheDocument();
    expect(screen.queryByText(t('spaces.webAnimation.listError'))).toBeNull();
  });

  it('keeps the empty state when a background read of the list fails', async () => {
    show();
    await screen.findByTestId('motion-empty');
    failDone();
    await refetchFailing();
    expect(screen.getByTestId('motion-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('motion-loading')).toBeNull();
  });

  it('still opens the newest finished result after a background read failed and a named result could not be read', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    failDone();
    await refetchFailing();
    vi.mocked(timelineApi.getExecution).mockReset().mockRejectedValue(new Error('not found'));
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: OLDER }, spaceId: SPACE } }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(t('spaces.webAnimation.notFound')));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
  });
});

describe('exporting a result', () => {
  beforeEach(() => {
    vi.mocked(timelineApi.acceptExecution).mockReset().mockReturnValue(new Promise(() => {}));
  });

  /**
   * Press a button twice before any answer, and see one request go and the button wait.
   * @param testId - The button.
   */
  async function pressTwice(testId: string): Promise<void> {
    const button = await screen.findByTestId(testId);
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(timelineApi.acceptExecution).toHaveBeenCalledOnce();
    expect(screen.getByTestId(testId)).toHaveAttribute('aria-busy', 'true');
  }

  it('sends one export for two quick presses of Export, which waits for the answer', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await pressTwice('motion-action-export');
  });

  it('turns Export into View video on a result opened by id beyond the loaded pages once its export is accepted', async () => {
    const FAR = '90000000-0000-4000-8000-0000000000d3';
    const far = done(FAR, 'Far logo', '2026-11-14T09:00:00.000000Z');
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    vi.mocked(timelineApi.getExecution).mockReset().mockResolvedValue(far as never);
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(async () => {
      // From now on the server answers the result with its export.
      vi.mocked(timelineApi.getExecution).mockResolvedValue({ ...far, export: { executionId: EXPORT, status: 'queued' } } as never);
      return { ...exported(far), status: 'queued' } as never;
    });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    act(() => useSpaceOpenRequestStore.setState({ state: { status: 'opened', request: { type: 'web_animation', select: FAR }, spaceId: SPACE } }));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', FAR));
    fireEvent.click(await screen.findByTestId('motion-action-export'));
    expect(await screen.findByTestId('motion-action-view-video')).toBeInTheDocument();
    expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', FAR);
  });

  it('sends one export for two quick presses of Export again on a failed export, which waits for the answer', async () => {
    const source = done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z');
    listing([source], { failed: [{ ...exported(source), status: 'failed', failureReason: 'render_failed' }] });
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-open-executions'));
    await user.click(within(await screen.findByTestId('motion-panel-executions')).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.failed')) }));
    expect(await screen.findByTestId('motion-retry')).toHaveTextContent(t('spaces.webAnimation.reexport'));
    await pressTwice('motion-retry');
  });
});

describe('creating a web animation', () => {
  /**
   * Open New, type a prompt and press Execute.
   * @param user - The user.
   * @param prompt - The prompt.
   */
  async function executeNew(user: ReturnType<typeof userEvent.setup>, prompt: string): Promise<void> {
    await user.click(await screen.findByTestId('motion-new'));
    await user.type(await screen.findByTestId('web-animation-prompt'), prompt);
    await user.click(screen.getByTestId('web-animation-execute'));
  }

  it('closes the dialog when the answer replays the press\'s own execution', async () => {
    vi.mocked(timelineApi.acceptExecution).mockReset().mockResolvedValue(inProgressRow(RUNNING, 'A dot') as never);
    show();
    const user = userEvent.setup();
    await executeNew(user, 'A dot');
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByTestId('web-animation-prompt')).toBeNull());
  });

  it('brings a hidden submission back with its refusal after an export was accepted meanwhile', async () => {
    const shown = done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z');
    listing([shown]);
    let refuse: (err: Error) => void = () => undefined;
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(async (body: { kind: string }) => {
      if (body.kind === 'web_animation_export') return { ...exported(shown), status: 'queued' } as never;
      return new Promise((_resolve, reject) => { refuse = reject; }) as never;
    });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await executeNew(user, 'A red dot');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('web-animation-prompt')).toBeNull());
    await user.click(screen.getByTestId('motion-action-export'));
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledTimes(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    act(() => refuse(new Error('refused')));
    expect(await screen.findByTestId('web-animation-prompt')).toHaveValue('A red dot');
  });

  // inner#1968 design 3.3a: a spend limit is told in a toast with its reset day, as at every entry that starts work.
  it('toasts the spend limit and keeps the dialog and the input when Execute is refused by a spend limit', async () => {
    const details = { reason: 'spend_cap_reached', scope: 'member', limit: '10', resetsAt: '2026-12-01T00:00:00.000Z' };
    vi.mocked(timelineApi.acceptExecution).mockReset().mockRejectedValue(new ApiException({ status: 402, message: 'cap reached', reason: 'spend_cap_reached', fromServer: true, details }));
    vi.mocked(toast.error).mockClear();
    show();
    const user = userEvent.setup();
    await executeNew(user, 'A dot');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(spendCapMessage('member', '10', '2026-12-01T00:00:00.000Z')));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('web-animation-prompt')).toBeEnabled();
    expect(screen.getByTestId('web-animation-prompt')).toHaveValue('A dot');
  });

  it('gives the dialog back with the unknown result when the press is let go without an answer', async () => {
    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(timelineApi.acceptExecution).mockReset().mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    show();
    const user = userEvent.setup();
    await executeNew(user, 'A dot');
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    expect(screen.getByTestId('web-animation-prompt')).toBeDisabled();
    // The account changes while the request is out, which lets every press go.
    act(() => useCurrentUserStore.setState({ user: { id: 'u2' } as never }));
    await act(async () => { answer(inProgressRow(RUNNING, 'A dot')); });
    expect(await screen.findByRole('alert')).toHaveTextContent(t('common.runOnce.unknownResult'));
    expect(screen.getByTestId('web-animation-prompt')).toBeEnabled();
    expect(screen.getByTestId('web-animation-prompt')).toHaveValue('A dot');
    expect(screen.getByTestId('web-animation-execute')).not.toHaveAttribute('aria-busy', 'true');
  });

  it('leaves an export refused for a full storage to the plan prompt (inner#1040)', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    vi.mocked(timelineApi.acceptExecution).mockReset().mockRejectedValue(new ApiException({ status: 507, message: 'Storage is full', reason: 'tier_limit_reached', idempotencyStatus: 'done', fromServer: true }));
    vi.mocked(toast.error).mockClear();
    show();
    const button = await screen.findByTestId('motion-action-export');
    await userEvent.setup().click(button);
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy', 'true'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('shows a refusal in the dialog, with no toast, while the Space is on screen', async () => {
    vi.mocked(timelineApi.acceptExecution).mockReset().mockRejectedValue(new ApiException({ status: 422, message: 'Too long', fromServer: true }));
    vi.mocked(toast.error).mockClear();
    show();
    const user = userEvent.setup();
    await executeNew(user, 'A dot');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too long');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('toasts a refusal that arrives after the Space tab was closed', async () => {
    let refuse: (err: Error) => void = () => undefined;
    vi.mocked(timelineApi.acceptExecution).mockReset().mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }) as never);
    vi.mocked(toast.error).mockClear();
    show();
    const user = userEvent.setup();
    await executeNew(user, 'A dot');
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    cleanup();
    await act(async () => { refuse(new ApiException({ status: 422, message: 'Too long', fromServer: true })); });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too long'));
  });

  it('toasts a refusal that arrives while the Space is hidden, and shows it in the dialog when the Space is back', async () => {
    let refuse: (err: Error) => void = () => undefined;
    vi.mocked(timelineApi.acceptExecution).mockReset().mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }) as never);
    vi.mocked(toast.error).mockClear();
    const setMode = showInActivity();
    const user = userEvent.setup();
    await executeNew(user, 'A dot');
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
    setMode('hidden');
    await act(async () => { refuse(new ApiException({ status: 422, message: 'Too long', fromServer: true })); });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too long'));
    setMode('visible');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too long');
    expect(screen.getByTestId('web-animation-prompt')).toHaveValue('A dot');
  });

  // inner#2291 design 7.2: a loss of the right to edit is an event. A Space hidden at the time runs no effects, so it
  // drops the draft once it shows again, even if the right came back meanwhile; a late refusal then brings nothing back.
  describe('a submission put away while the right to edit is lost behind a hidden Space', () => {
    /**
     * Render the Motion Space for an Editor inside a React Activity, in a region whose right to edit can change.
     * @returns Sets whether the user may edit and whether the Space shows.
     */
    function showWithRight(): (mayEdit: boolean, mode: 'visible' | 'hidden') => void {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
      clients.push(client);
      const tree = (mayEdit: boolean, mode: 'visible' | 'hidden'): React.JSX.Element => <QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={CONNECTED}>
        <EditRightProvider value={mayEdit}>
          <React.Activity mode={mode}>
            <WebAnimationSpace projectId={PROJECT} spaceId={SPACE} readOnly={!mayEdit} myRole={mayEdit ? 'editor' : 'commenter'} />
          </React.Activity>
        </EditRightProvider>
      </SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>;
      const { rerender } = render(tree(true, 'visible'));
      return (mayEdit, mode) => rerender(tree(mayEdit, mode));
    }

    /**
     * Execute a new animation whose accept is held, and put its dialog away.
     * @returns Refuses the held accept.
     */
    async function holdSubmission(): Promise<(err: Error) => void> {
      let refuse: (err: Error) => void = () => undefined;
      vi.mocked(timelineApi.acceptExecution).mockReset().mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }) as never);
      const user = userEvent.setup();
      await executeNew(user, 'A dot');
      await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByTestId('web-animation-prompt')).toBeNull());
      return (err) => refuse(err);
    }

    it('is dropped on showing again when the right came back while hidden', async () => {
      const set = showWithRight();
      const refuse = await holdSubmission();
      set(true, 'hidden');
      set(false, 'hidden');
      set(true, 'hidden');
      set(true, 'visible');
      await act(async () => { refuse(new ApiException({ status: 422, message: 'Too long', fromServer: true })); });
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(screen.queryByTestId('web-animation-prompt')).toBeNull();
    });

    it('control: is dropped on showing again while the loss is still in force', async () => {
      const set = showWithRight();
      const refuse = await holdSubmission();
      set(true, 'hidden');
      set(false, 'hidden');
      set(false, 'visible');
      await act(async () => { refuse(new ApiException({ status: 422, message: 'Too long', fromServer: true })); });
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(screen.queryByTestId('web-animation-prompt')).toBeNull();
    });

    it('control: comes back with its refusal on showing again with no loss', async () => {
      const set = showWithRight();
      const refuse = await holdSubmission();
      set(true, 'hidden');
      set(true, 'visible');
      await act(async () => { refuse(new ApiException({ status: 422, message: 'Too long', fromServer: true })); });
      expect(await screen.findByTestId('web-animation-prompt')).toHaveValue('A dot');
    });
  });
});

describe('the creation dialog\'s settings', () => {
  it('keeps New, Modify and Run again waiting while the settings are read', async () => {
    vi.mocked(timelineApi.limits).mockReset().mockReturnValue(new Promise(() => {}));
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { failed: [endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'))] });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(screen.getByTestId('motion-new')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('motion-action-modify')).toHaveAttribute('aria-busy', 'true');
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    await user.click(within(panel).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.failed')) }));
    expect(within(await within(panel).findByTestId(`motion-row-${FAILED}`)).getByTestId('motion-retry')).toHaveAttribute('aria-busy', 'true');
  });

  it('keeps New in the empty preview waiting while the settings are read', async () => {
    vi.mocked(timelineApi.limits).mockReset().mockReturnValue(new Promise(() => {}));
    show();
    expect(await screen.findByTestId('motion-empty-new')).toHaveAttribute('aria-busy', 'true');
  });

  it.each([
    ['New', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByTestId('motion-new'))],
    ['Modify', async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByTestId('motion-action-modify'))],
    ['Run again', async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByTestId('motion-open-executions'));
      const panel = await screen.findByTestId('motion-panel-executions');
      await user.click(within(panel).getByRole('tab', { name: new RegExp(t('spaces.webAnimation.failed')) }));
      await user.click(within(await within(panel).findByTestId(`motion-row-${FAILED}`)).getByTestId('motion-retry'));
    }],
  ] as const)('says the settings could not be loaded on %s, and reads them again', async (_name, press) => {
    vi.mocked(timelineApi.limits).mockReset().mockRejectedValue(new Error('network'));
    vi.mocked(toast.error).mockClear();
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')], { failed: [endedRow(done(FAILED, 'A box', '2026-11-15T07:00:00.000000Z'))] });
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await waitFor(() => expect(screen.getByTestId('motion-new')).not.toHaveAttribute('aria-busy'));
    const reads = vi.mocked(timelineApi.limits).mock.calls.length;
    await press(userEvent.setup());
    expect(toast.error).toHaveBeenCalledWith(t('spaces.webAnimation.limitsUnavailable'));
    await waitFor(() => expect(vi.mocked(timelineApi.limits).mock.calls.length).toBeGreaterThan(reads));
    expect(screen.queryByTestId('web-animation-prompt')).toBeNull();
  });
});

describe('putting an export on a Canvas', () => {
  const CANVAS = '70000000-0000-4000-8000-0000000000c1';
  const CONTROLS = { capture: { canvasSyncTimeoutMs: 10_000 } };

  /**
   * Give the Project one Canvas, list a finished export with its video, and open it.
   * @returns The user.
   */
  async function onExportWithCanvas(): Promise<ReturnType<typeof userEvent.setup>> {
    const canvas = new Y.Map<unknown>();
    getDoc(docName.projectMeta(PROJECT)).getMap<Y.Map<unknown>>('spaces').set(CANVAS, canvas);
    for (const [key, value] of Object.entries({ id: CANVAS, name: 'Board', type: 'canvas', createdAt: 1 })) canvas.set(key, value);
    listing([{ ...exported(done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')), resultAsset: EXPORT_VIDEO }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    return userEvent.setup();
  }

  beforeEach(() => {
    // The placement settings are read for the signed-in user.
    useCurrentUserStore.setState({ user: { id: 'u1', name: 'Me', email: 'me@e.com', personalStudio: { name: 'Me', slug: 'me', avatarUrl: null }, membershipTier: 'base' } });
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
    vi.mocked(placeVideoOnCanvas).mockReset().mockResolvedValue({ status: 'placed', nodeId: 'node-1' });
  });

  it('says why it cannot place when the Project has no Canvas, and opens no menu', async () => {
    vi.mocked(toast.warning).mockClear();
    listing([{ ...exported(done(OLDER, 'Older logo', '2026-11-15T08:00:00.000000Z')), resultAsset: EXPORT_VIDEO }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    const button = screen.getByTestId('motion-action-place-on-canvas');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.setup().click(button);
    expect(toast.warning).toHaveBeenCalledWith(t('spaces.webAnimation.noCanvas'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lists the canvases as menu items under its label, in a menu capped at the room above the bar', async () => {
    vi.mocked(getSceneControls).mockReset().mockResolvedValue(CONTROLS as never);
    const user = await onExportWithCanvas();
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
    await user.click(screen.getByTestId('motion-action-place-on-canvas'));
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent(t('spaces.webAnimation.chooseCanvas'));
    expect(within(menu).getByRole('menuitem', { name: 'Board' })).toHaveAttribute('data-testid', `motion-canvas-${CANVAS}`);
    expect(menu.className).toContain('max-h-[var(--radix-dropdown-menu-content-available-height)]');
  });

  it('shows the button waiting while the placement settings are read', async () => {
    vi.mocked(getSceneControls).mockReset().mockReturnValue(new Promise(() => {}));
    await onExportWithCanvas();
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).toHaveAttribute('aria-busy', 'true'));
    await userEvent.setup().click(screen.getByTestId('motion-action-place-on-canvas'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('says it failed and reads the settings again when they could not be read', async () => {
    vi.mocked(getSceneControls).mockReset().mockRejectedValue(new Error('network'));
    const user = await onExportWithCanvas();
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
    const reads = vi.mocked(getSceneControls).mock.calls.length;
    await user.click(screen.getByTestId('motion-action-place-on-canvas'));
    await user.click(await screen.findByTestId(`motion-canvas-${CANVAS}`));
    expect(toast.error).toHaveBeenCalled();
    await waitFor(() => expect(vi.mocked(getSceneControls).mock.calls.length).toBeGreaterThan(reads));
    expect(placeVideoOnCanvas).not.toHaveBeenCalled();
  });

  /**
   * Choose the Canvas once the placement settings are read.
   * @param user - The user.
   */
  async function chooseCanvas(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
    await user.click(screen.getByTestId('motion-action-place-on-canvas'));
    await user.click(await screen.findByTestId(`motion-canvas-${CANVAS}`));
  }

  it('waits from the choice until collab confirms the node, and the menu stays closed after', async () => {
    vi.mocked(getSceneControls).mockReset().mockResolvedValue(CONTROLS as never);
    let receipt: () => void = () => undefined;
    vi.mocked(placeVideoOnCanvas).mockReset().mockImplementation(async (input) => {
      receipt = input.onReceipt as () => void;
      return { status: 'placed', nodeId: 'node-1' };
    });
    const user = await onExportWithCanvas();
    await chooseCanvas(user);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.getByTestId('motion-action-place-on-canvas')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => receipt());
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('says the Canvas could not be reached, and stops waiting', async () => {
    vi.mocked(getSceneControls).mockReset().mockResolvedValue(CONTROLS as never);
    vi.mocked(placeVideoOnCanvas).mockReset().mockResolvedValue({ status: 'unreachable' });
    const user = await onExportWithCanvas();
    await chooseCanvas(user);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t('spaces.webAnimation.canvasUnreachable')));
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
  });

  it('leaves a full Canvas to the size gate\'s own warning, and stops waiting', async () => {
    vi.mocked(getSceneControls).mockReset().mockResolvedValue(CONTROLS as never);
    vi.mocked(placeVideoOnCanvas).mockReset().mockResolvedValue({ status: 'refused' });
    const user = await onExportWithCanvas();
    await chooseCanvas(user);
    await waitFor(() => expect(placeVideoOnCanvas).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('offers View on the placed toast in Motion\'s own words', async () => {
    vi.mocked(getSceneControls).mockReset().mockResolvedValue(CONTROLS as never);
    const user = await onExportWithCanvas();
    await waitFor(() => expect(screen.getByTestId('motion-action-place-on-canvas')).not.toHaveAttribute('aria-busy'));
    await user.click(screen.getByTestId('motion-action-place-on-canvas'));
    await user.click(await screen.findByTestId(`motion-canvas-${CANVAS}`));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(vi.mocked(toast.success).mock.calls[0]?.[1]).toMatchObject({ action: { label: t('spaces.webAnimation.viewPlaced') } });
  });
});

describe('annotation marks on the frame and the play bar', () => {
  /**
   * Show NEWER (4 s) with these threads on it.
   * @param anchors - The threads.
   * @returns The thread ids and the user.
   */
  async function onNewer(anchors: Parameters<typeof seedThreads>[0]): Promise<{ ids: string[]; user: ReturnType<typeof userEvent.setup> }> {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    const ids = await seedThreads(anchors);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    return { ids, user: userEvent.setup() };
  }

  it('puts a marker under the slider thumb at its time, which Radix keeps 6px in from either end', async () => {
    const { ids: [id] } = await onNewer([{ text: 'Halfway', executionId: NEWER, timeSeconds: 2 }]);
    const marker = await screen.findByTestId(`motion-marker-${id}`);
    // jsdom normalises the calc() order.
    expect(marker.style.left).toBe('calc(6px + 0.5 * (100% - 12px))');
  });

  it('shows an annotation\'s words when the pointer rests on its marker', async () => {
    const { ids: [id], user } = await onNewer([{ text: 'Halfway note', executionId: NEWER, timeSeconds: 2 }]);
    await user.hover(await screen.findByTestId(`motion-marker-${id}`));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Halfway note');
  });

  it('gives a marker a 24x24 hit area growing up from its 6x10 mark, on a row above the thumb', async () => {
    const { ids: [id] } = await onNewer([{ text: 'Halfway', executionId: NEWER, timeSeconds: 2 }]);
    const marker = await screen.findByTestId(`motion-marker-${id}`);
    expect(marker).toHaveClass('w-6', 'h-6', 'bottom-0');
    expect(marker.parentElement).toHaveClass('top-0', 'h-2.5');
    expect(marker.querySelector('span')).toHaveClass('h-2.5', 'w-1.5');
  });

  it('draws open annotations in the comment colour and resolved ones muted, on the marker and the pin', async () => {
    const { ids: [open, settled] } = await onNewer([
      { text: 'Open note', executionId: NEWER, timeSeconds: 0, point: { x: 0.25, y: 0.5 } },
      { text: 'Settled note', executionId: NEWER, timeSeconds: 0, point: { x: 0.75, y: 0.5 }, resolved: true },
    ]);
    expect((await screen.findByTestId(`motion-marker-${open}`)).querySelector('span')).toHaveClass('bg-comment-outline');
    expect(screen.getByTestId(`motion-marker-${settled}`).querySelector('span')).toHaveClass('bg-muted-foreground');
    expect(screen.getByTestId(`motion-pin-${open}`)).toHaveClass('bg-comment-outline');
    expect(screen.getByTestId(`motion-pin-${settled}`)).toHaveClass('bg-muted-foreground');
  });

  it('anchors a saved pin by its tip, the bottom-left corner, on the point', async () => {
    const { ids: [id] } = await onNewer([{ text: 'Point note', executionId: NEWER, timeSeconds: 0, point: { x: 0.25, y: 0.5 } }]);
    const pin = await screen.findByTestId(`motion-pin-${id}`);
    expect(pin).toHaveClass('rounded-es-none', '-translate-y-full');
    expect(pin).not.toHaveClass('-translate-x-1/2');
    expect(pin.style.left).toBe('25%');
    expect(pin.style.top).toBe('50%');
  });

  it('draws the point being written as the same pin, and opens the write box 8px clear of it', async () => {
    const { user } = await onNewer([]);
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    const preview = screen.getByTestId('motion-preview');
    vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 200 }));
    fireEvent.click(preview, { clientX: 100, clientY: 100 });
    const draft = await screen.findByTestId('motion-draft-pin');
    expect(draft).toHaveClass('size-5', 'rounded-es-none', '-translate-y-full', 'bg-comment-outline');
    expect(draft).not.toHaveClass('-translate-x-1/2');
    expect(draft.style.left).toBe('25%');
    const props = popoverContentProps.filter((item) => item['data-testid'] === 'motion-annotation-draft').at(-1)!;
    expect(props).toMatchObject({ side: 'right', align: 'start', sideOffset: 28 });
  });
});

describe('the bar\'s own look', () => {
  it('draws Play as a filled round button', async () => {
    show();
    expect(await screen.findByTestId('motion-play')).toHaveClass('rounded-full', 'bg-primary');
  });

  it('floats the bar and the panels at the viewport toolbars\' height', async () => {
    show();
    const bar = await screen.findByTestId('motion-bottom-bar');
    expect(bar).toHaveClass('bg-popover', 'shadow');
    expect(bar).not.toHaveClass('bg-card');
    expect(bar).not.toHaveClass('shadow-md');
    await userEvent.setup().click(screen.getByTestId('motion-open-executions'));
    const panel = await screen.findByTestId('motion-panel-executions');
    expect(panel).toHaveClass('bg-popover', 'shadow');
    expect(panel).not.toHaveClass('bg-card');
    expect(panel).not.toHaveClass('shadow-md');
  });
});

describe('the details popover', () => {
  it('names a create by its prompt once, in its heading', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await userEvent.setup().click(screen.getByTestId('motion-details'));
    await screen.findByText(t('timeline.webAnimation.usageLabel'));
    expect(screen.getAllByText('Newer logo')).toHaveLength(1);
    expect(screen.queryByText(t('timeline.webAnimation.dialog.prompt'))).toBeNull();
  });

  it('starts its heading on the side of the rows under it (inner#2466)', async () => {
    listing([done(NEWER, 'شعار يدور', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await userEvent.setup().click(screen.getByTestId('motion-details'));
    const rows = (await screen.findByText(t('timeline.webAnimation.usageLabel'))).closest('dl')!;
    expectOnNeighboursSide(rows.parentElement!, 'شعار يدور');
  });

  it('starts what it was modified from on the side of the rows around it (inner#2466)', async () => {
    listing([{ ...done(NEWER, 'Make the logo bigger', '2026-11-15T09:30:00.000000Z'), kind: 'web_animation_modify', base: { executionId: OLDER, request: 'شعار يدور' } }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await userEvent.setup().click(screen.getByTestId('motion-details'));
    expectOnNeighboursSide((await screen.findByText(t('spaces.webAnimation.modifiedFromLabel'))).closest('dl')!, 'شعار يدور');
  });

  // The web offers no Motion, so no browser case reaches this; a button does not wrap unless its class says so.
  it('wraps a long request it was modified from (inner#2466)', async () => {
    const request = 'Make the logo turn slowly in the middle of the page and let every letter of the name come in one after another';
    listing([{ ...done(NEWER, 'Make the logo bigger', '2026-11-15T09:30:00.000000Z'), kind: 'web_animation_modify', base: { executionId: OLDER, request } }]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await userEvent.setup().click(screen.getByTestId('motion-details'));
    const opens = await screen.findByRole('button', { name: request });
    expect(opens).toHaveClass('whitespace-normal');
    expect(opens).not.toHaveClass('whitespace-nowrap');
  });

  it('has no Status row, as the preview only holds finished results', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    await userEvent.setup().click(screen.getByTestId('motion-details'));
    await screen.findByText(t('timeline.webAnimation.usageLabel'));
    expect(screen.queryByText(t('timeline.webAnimation.status.succeeded'))).toBeNull();
  });

  it('keeps an export\'s Source row', async () => {
    const source = { ...done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), export: { executionId: EXPORT, status: 'succeeded' } };
    listing([source, exported(source)]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-view-video'));
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', EXPORT));
    await user.click(screen.getByTestId('motion-details'));
    const label = await screen.findByText(t('spaces.webAnimation.sourceLabel'));
    // On the side of the other rows' answers, whatever language it is in (inner#2466).
    expectOnNeighboursSide(label.closest('dl')!, 'Newer logo');
  });
});

describe('discarding an annotation', () => {
  it('asks with a destructive Discard', async () => {
    const source = { ...done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z'), export: { executionId: EXPORT, status: 'succeeded' } };
    listing([source, exported(source)]);
    show();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-action-add-annotation'));
    await writeIn(user, await screen.findByTestId('doc-comment-motion-annotation-input'), 'Logo too small');
    await user.click(screen.getByTestId('motion-action-view-video'));
    expect(await screen.findByTestId('motion-discard-annotation')).toHaveClass('text-status-error-foreground');
  });
});

/**
 * Render the Motion Space on a finished result.
 * @param first - The user's role to begin with.
 * @returns Renders it again as a member of this role, in a live or archived Project.
 */
async function showAs(first: 'editor' | 'commenter'): Promise<(myRole: 'editor' | 'commenter' | 'viewer', archived?: boolean) => void> {
  listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  clients.push(client);
  const as = (myRole: 'editor' | 'commenter' | 'viewer', archived = false): React.JSX.Element => <QueryClientProvider client={client}><TooltipProvider>
    <SpaceConnectionContext.Provider value={CONNECTED}>
      <WebAnimationSpace projectId={PROJECT} spaceId={SPACE} readOnly={myRole !== 'editor'} myRole={myRole} archived={archived} />
    </SpaceConnectionContext.Provider>
  </TooltipProvider></QueryClientProvider>;
  const { rerender } = render(as(first));
  await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
  if (first === 'editor') await waitFor(() => expect(screen.getByTestId('motion-new')).not.toHaveAttribute('aria-busy'));
  return (myRole, archived) => rerender(as(myRole, archived));
}

describe('the New and Modify dialog once the user may no longer edit (inner#2291)', () => {
  // An archived Project reaches the Space as a Viewer whatever the member's real role (ProjectPage).
  it.each([
    ['New', 'a role lowered to Commenter', 'motion-new', 'commenter', false],
    ['New', 'the Project archived', 'motion-new', 'viewer', true],
    ['Modify', 'a role lowered to Commenter', 'motion-action-modify', 'commenter', false],
    ['Modify', 'the Project archived', 'motion-action-modify', 'viewer', true],
  ] as const)('closes %s on %s, and does not bring it back with the right', async (_name, _why, button, myRole, archived) => {
    const as = await showAs('editor');
    await userEvent.click(screen.getByTestId(button));
    await userEvent.type(await screen.findByTestId('web-animation-prompt'), 'A dot');

    as(myRole, archived);
    await waitFor(() => expect(screen.queryByTestId('web-animation-prompt')).toBeNull());
    as('editor');
    expect(await screen.findByTestId('motion-new')).toBeInTheDocument();
    expect(screen.queryByTestId('web-animation-prompt')).toBeNull();
  });

  it('stays closed when the press it was sending is refused after the right was lost', async () => {
    let refuse: (err: Error) => void = () => undefined;
    vi.mocked(timelineApi.acceptExecution).mockReset().mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject; }) as never);
    const as = await showAs('editor');
    await userEvent.click(screen.getByTestId('motion-new'));
    await userEvent.type(await screen.findByTestId('web-animation-prompt'), 'A dot');
    await userEvent.click(screen.getByTestId('web-animation-execute'));
    await waitFor(() => expect(timelineApi.acceptExecution).toHaveBeenCalledOnce());

    as('commenter');
    await waitFor(() => expect(screen.queryByTestId('web-animation-prompt')).toBeNull());
    await act(async () => {
      refuse(new ApiException({ status: 403, message: 'Editors only', fromServer: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByTestId('web-animation-prompt')).toBeNull();
    as('editor');
    expect(await screen.findByTestId('motion-new')).toBeInTheDocument();
    expect(screen.queryByTestId('web-animation-prompt')).toBeNull();
  });
});

// inner#2291 design 7.2: whoever may no longer comment loses what they were writing, told why and not asked.
describe('a Motion annotation being written once the user may no longer comment (inner#2291)', () => {
  beforeEach(() => {
    vi.mocked(toast.warning).mockClear();
  });

  /**
   * Start an annotation and write it.
   * @param words - What it says.
   */
  async function startWriting(words: string): Promise<void> {
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-action-add-annotation'));
    await writeIn(user, await screen.findByTestId('doc-comment-motion-annotation-input'), words);
  }

  /** What the user was told. */
  const told = (): unknown[][] => vi.mocked(toast.warning).mock.calls;

  // An archived Project reaches the Space as a Viewer whatever the member's real role (ProjectPage).
  it.each([
    ['an Editor made Viewer', 'editor', false],
    ['a Commenter made Viewer', 'commenter', false],
    ['an Editor whose Project is archived', 'editor', true],
    ['a Commenter whose Project is archived', 'commenter', true],
  ] as const)('ends for %s without asking, says why once, and does not come back with the right', async (_who, first, archived) => {
    const as = await showAs(first);
    await startWriting('Logo too small');

    as('viewer', archived);
    await waitFor(() => expect(screen.queryByTestId('motion-annotation-draft')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(told()).toEqual([[t('canvas.annotation.cannotWrite')]]);
    expect(fakeCollab.requests).toEqual([]);

    as(first);
    expect(await screen.findByTestId('motion-action-add-annotation')).toBeInTheDocument();
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
    expect(told()).toHaveLength(1);
  });

  it('ends while its point is still being picked', async () => {
    const as = await showAs('editor');
    await userEvent.click(await screen.findByTestId('motion-action-add-annotation'));
    expect(await screen.findByTestId('motion-annotation-draft')).toBeInTheDocument();

    as('viewer');
    await waitFor(() => expect(screen.queryByTestId('motion-annotation-draft')).toBeNull());
    as('editor');
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
  });

  it('ends with the question whether to discard it, when that is open', async () => {
    const as = await showAs('editor');
    await startWriting('Logo too small');
    await userEvent.click(within(screen.getByTestId('motion-annotation-draft')).getByRole('button', { name: t('spaces.webAnimation.closePanel') }));
    expect(await screen.findByTestId('motion-discard-annotation')).toBeInTheDocument();

    as('viewer');
    await waitFor(() => expect(screen.queryByTestId('motion-discard-annotation')).toBeNull());
    expect(screen.queryByTestId('motion-annotation-draft')).toBeNull();
    expect(told()).toEqual([[t('canvas.annotation.cannotWrite')]]);
    expect(fakeCollab.requests).toEqual([]);
  });

  it('control: goes on for an Editor made Commenter, who may still comment', async () => {
    const as = await showAs('editor');
    await startWriting('Logo too small');

    as('commenter');
    await waitFor(() => expect(screen.queryByTestId('motion-new')).toBeNull());
    expect(mentionBoxText(screen.getByTestId('doc-comment-motion-annotation-input'))).toBe('Logo too small');
    expect(told()).toEqual([]);
    await userEvent.click(screen.getByTestId('doc-comment-motion-annotation-save'));
    expect(fakeCollab.types()).toEqual(['annotation:thread:create']);
  });

  it('control: says nothing to a user who was writing nothing', async () => {
    const as = await showAs('editor');
    as('viewer');
    await waitFor(() => expect(screen.queryByTestId('motion-action-add-annotation')).toBeNull());
    expect(told()).toEqual([]);
  });
});

// inner#2291 design 7: a Commenter reads the Motion Space like a Viewer (read-only content, a connection that may
// not write), and annotates like an Editor: Add annotation is there, the actions that change content are not.
describe('a Commenter in the Motion Space', () => {
  /**
   * Render the Motion Space for a Commenter: content read-only, their connection refused writes.
   * @throws {never} Never.
   */
  function showCommenter(): void {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    clients.push(client);
    render(<QueryClientProvider client={client}><TooltipProvider><SpaceConnectionContext.Provider value={{ ...CONNECTED, writeAccess: 'denied' }}>
      <div data-region='space' data-testid='space-region'>
        <WebAnimationSpace projectId={PROJECT} spaceId={SPACE} readOnly myRole='commenter' />
      </div>
    </SpaceConnectionContext.Provider></TooltipProvider></QueryClientProvider>);
  }

  it('offers Add annotation and none of the actions that change content', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    showCommenter();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    expect(await screen.findByTestId('motion-action-add-annotation')).toBeInTheDocument();
    for (const id of ['motion-action-modify', 'motion-action-export', 'motion-new']) expect(screen.queryByTestId(id)).toBeNull();
  });

  it('opens a draft a Commenter can write in', async () => {
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    showCommenter();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('motion-action-add-annotation'));
    expect(await screen.findByTestId('doc-comment-motion-annotation-input')).toBeInTheDocument();
  });

  it('gives a Commenter a reply box on an existing annotation', async () => {
    useCurrentUserStore.setState({ user: { id: 'u1', name: 'Mika', email: 'mika@example.com', personalStudio: null, membershipTier: 'base' } });
    // Seeded with the library's own local store: the Space's store sends its writes to collab (design 4.6).
    const seed = new YjsThreadStore('u2', webAnimationAnnotationThreads(getDoc(docName.webAnimationSpace(PROJECT, SPACE))), new DefaultThreadStoreAuth('u2', 'editor'));
    await seed.createThread({ initialComment: { body: asCommentBody('Logo too small') as never }, metadata: { webAnimationAnchor: { executionId: NEWER, timeSeconds: 0, point: null } } });
    listing([done(NEWER, 'Newer logo', '2026-11-15T09:00:00.000000Z')]);
    showCommenter();
    await waitFor(() => expect(screen.getByTestId('motion-preview')).toHaveAttribute('data-execution-id', NEWER));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('motion-open-annotations'));
    const panel = await screen.findByTestId('motion-panel-annotations');
    await user.click(within(panel).getByRole('button', { name: /Logo too small/ }));
    expect(await screen.findByTestId('doc-comment-reply-input')).toBeInTheDocument();
  });
});
