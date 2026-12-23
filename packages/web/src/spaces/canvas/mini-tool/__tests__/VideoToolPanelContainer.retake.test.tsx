// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The segment retake panel (inner#2262 design §5): the span opens at the model's default length from the playhead and
 * stays between its shortest and longest clip; Run is `aria-disabled` and a press says why for a transparent source, a
 * picture the model's stills cannot have, a video shorter than the shortest clip, or an empty prompt; otherwise Run starts
 * the planned run. The `retake` prop stands for `GET /canvas/limits` `retake`, as the erase test's `erase` does.
 *
 * Fixture: a 20 s 960x540 source at 25 fps; 4 s is 100 grid frames, 30 s 750.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@web/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { setLocale, t } from '@breatic/shared';
import type { VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolDraft, readVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { toast } from '@web/lib/toast';
import { miniToolsApi } from '@web/data/api/mini-tools';

const projectId = '10000000-0000-4000-8000-0000000000a1'; const spaceId = '10000000-0000-4000-8000-0000000000a2'; const nodeId = '10000000-0000-4000-8000-000000000002';
const sourceURL = 'https://assets.example.test/retake.mp4';
const mediaInfo = { width: 960, height: 540, duration: 20, mimeType: 'video/mp4' };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 500 };
const RETAKE = { minSeconds: 4, maxSeconds: 30, defaultSeconds: 5, minAspect: 0.4, maxAspect: 2.5 };
const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
type Params = VideoToolDraftById['video.retake']['params'];

/**
 * Mounts the panel, over a committed draft when params are given.
 * @param params - The draft's params, or null to open with none stored.
 * @param options - The source's size and frames, transparency, the playhead and the run entry.
 * @param options.display - The presented size.
 * @param options.frameCount - The grid's frames.
 * @param options.transparent - Whether the source is transparent.
 * @param options.presentedTime - The playhead in seconds.
 * @param options.onRunVideo - The execution entry.
 * @param options.fps - The grid's frames per second; 25 when left out.
 * @param options.noLimits - Mounts with no retake limits, as before `GET /canvas/limits` answers.
 * @returns Nothing.
 */
function mount(params: Params | null, options: { display?: { width: number; height: number }; frameCount?: number; transparent?: boolean; presentedTime?: number; onRunVideo?: () => Promise<unknown>; fps?: number; noLimits?: boolean } = {}): void {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  if (params !== null) {
    const initial = createVideoToolDraft('video.retake', { nodeId, canonicalURL: sourceURL, mediaInfo }, presentationRef);
    commitVideoToolDraft(doc, nodeId, 'video.retake', { ...initial, params });
  }
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, 'video.retake', { sourceContent: sourceURL, params: {} });
  const presentation = { grid: { fps: { numerator: options.fps ?? 25, denominator: 1 }, frameCount: options.frameCount ?? grid.frameCount }, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 1, presentedTime: options.presentedTime ?? 0,
    presentationRef, display: options.display ?? { width: 960, height: 540 }, ...(options.transparent ? { transparent: true } : {}) } as VideoToolPresentation;
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider>
    <VideoToolPanelContainer nodeId={nodeId} toolId='video.retake' node={node} presentation={presentation} nodes={[node]} retake={options.noLimits === true ? undefined : RETAKE} onRunVideo={options.onRunVideo ?? vi.fn()} />
  </ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
}

/**
 * Presses Run and checks it was refused with exactly the given toast.
 * @param message - The toast.
 * @returns Nothing.
 */
function expectRefused(message: string): void {
  const run = screen.getByTestId('mini-tool-run');
  expect(run).toHaveAttribute('aria-disabled', 'true');
  act(() => run.click());
  expect(toast.warning).toHaveBeenCalledOnce();
  expect(toast.warning).toHaveBeenCalledWith(message);
}

/**
 * The stored draft's params.
 * @returns Them.
 */
function stored(): Params {
  const held = readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.retake', presentationRef);
  if (held.state !== 'supported') throw new Error(`No draft: ${held.state}`);
  return (held.draft as VideoToolDraftById['video.retake']).params;
}

const SPAN = { start: 50, end: 150 };

/**
 * The stored draft's revision.
 * @returns It.
 */
function revision(): string {
  const held = readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.retake', presentationRef);
  if (held.state !== 'supported') throw new Error(`No draft: ${held.state}`);
  return held.draft.revision;
}

// jsdom reports no document focus during every blur; a browser does only when the window loses focus.
beforeEach(() => { vi.clearAllMocks(); vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); });

describe('the segment retake span (inner#2262 design §5)', () => {
  it('opens on 5 s from the playhead', () => {
    mount(null, { presentedTime: 2 });
    expect(screen.getByTestId('video-range-start')).toHaveValue('2');
    expect(screen.getByTestId('video-range-end')).toHaveValue('7');
  });

  it('opens on the last 5 s when the playhead is too close to the end', () => {
    mount(null, { presentedTime: 18 });
    expect(screen.getByTestId('video-range-start')).toHaveValue('15');
    expect(screen.getByTestId('video-range-end')).toHaveValue('20');
  });

  // A 40 s video, so an End past 30 s is one the field takes.
  it.each([['1', { start: 0, end: 100 }], ['35', { start: 0, end: 750 }]])('keeps an End typed at %s s within 4 to 30 s of the Start', (typed, kept) => {
    mount({ range: { start: 0, end: 200 }, prompt: '' }, { frameCount: 1000 });
    const end = screen.getByTestId('video-range-end');
    fireEvent.change(end, { target: { value: typed } });
    fireEvent.blur(end);
    expect(stored().range).toEqual(kept);
  });

  // Typed key by key: a field holds what is typed and the span moves to the nearest allowed one when it settles
  // (adversary round 1: a keystroke used to be clamped before the next digit arrived).
  it('keeps End 12 typed digit by digit and keeps the span until the field settles', async () => {
    const user = userEvent.setup();
    mount({ range: { start: 0, end: 200 }, prompt: '' }, { frameCount: 1000 });
    const end = screen.getByTestId('video-range-end');
    await user.clear(end);
    await user.type(end, '1');
    expect(end).toHaveValue('1');
    expect(stored().range).toEqual({ start: 0, end: 200 });
    await user.type(end, '2{Enter}');
    expect(stored().range).toEqual({ start: 0, end: 300 });
    expect(screen.getByTestId('video-range-end')).toHaveValue('12');
  });

  it.each([
    ['End', '45', { start: 0, end: 750 }, ['0', '30']],
    ['Start', '38', { start: 100, end: 200 }, ['4', '8']],
  ] as const)('moves a %s typed at %s s, past the video or across the other end, to the nearest allowed span', async (field, typed, kept, shown) => {
    const user = userEvent.setup();
    mount({ range: { start: 0, end: 200 }, prompt: '' }, { frameCount: 1000 });
    const input = screen.getByTestId(field === 'End' ? 'video-range-end' : 'video-range-start');
    await user.clear(input);
    await user.type(input, `${typed}{Enter}`);
    expect(stored().range).toEqual(kept);
    expect(screen.getByTestId('video-range-start')).toHaveValue(shown[0]);
    expect(screen.getByTestId('video-range-end')).toHaveValue(shown[1]);
    expect(screen.getByTestId('video-range-end')).not.toHaveAttribute('aria-invalid', 'true');
  });

  // Adversary round 2: a settle replaces only the field that settled, so focus moving into the other one (Tab or a
  // click) lands on an element that stays; a real browser loses that focus when the other field is replaced.
  it('keeps the End field in place when the Start field settles', async () => {
    const user = userEvent.setup();
    mount({ range: { start: 0, end: 200 }, prompt: '' }, { frameCount: 1000 });
    const end = screen.getByTestId('video-range-end');
    const start = screen.getByTestId('video-range-start');
    await user.clear(start);
    await user.type(start, '2{Enter}');
    expect(stored().range).toEqual({ start: 50, end: 200 });
    expect(screen.getByTestId('video-range-end')).toBe(end);
  });

  it.each(['9x', '', '-'])('keeps the span and shows it again when End settles on %j', async (typed) => {
    const user = userEvent.setup();
    mount({ range: { start: 25, end: 125 }, prompt: '' }, { frameCount: 1000 });
    const end = screen.getByTestId('video-range-end');
    await user.clear(end);
    await user.type(end, '9');
    await user.clear(end);
    if (typed !== '') await user.type(end, typed);
    await user.tab();
    expect(stored().range).toEqual({ start: 25, end: 125 });
    expect(screen.getByTestId('video-range-end')).toHaveValue('5');
    expect(screen.getByTestId('video-range-end')).not.toHaveAttribute('aria-invalid', 'true');
  });

  // Adversary round 3: the window going to another app or tab blurs the field without the user leaving it, so what is
  // typed stays as it is and the field keeps its element for the browser to give focus back to (DocumentMediaBlock's caption).
  it('keeps a half-typed End when the window loses focus', async () => {
    const user = userEvent.setup();
    mount({ range: { start: 0, end: 700 }, prompt: '' }, { frameCount: 1000 });
    const end = screen.getByTestId('video-range-end');
    await user.clear(end);
    await user.type(end, '2');
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    fireEvent.blur(end);
    expect(stored().range).toEqual({ start: 0, end: 700 });
    expect(screen.getByTestId('video-range-end')).toBe(end);
    expect(end).toHaveValue('2');
  });

  // Adversary round 3: a typed number that the limits bring back to the stored span writes nothing, so no empty undo step.
  it('writes nothing when a typed End comes back to the stored span', async () => {
    const user = userEvent.setup();
    mount({ range: { start: 750, end: 1000 }, prompt: '' }, { frameCount: 1000 });
    const before = revision();
    const end = screen.getByTestId('video-range-end');
    await user.clear(end);
    await user.type(end, '999{Enter}');
    expect(stored().range).toEqual({ start: 750, end: 1000 });
    expect(revision()).toBe(before);
    expect(screen.getByTestId('video-range-end')).toHaveValue('40');
  });

  // Adversary round 4: a field left without an edit changes nothing, even when the stored span is not one the limits
  // would keep (a shorter version, changed limits) or the limits are not known yet.
  it.each([
    ['a span longer than the longest clip', { start: 0, end: 900 }, {}],
    ['a 30 fps span before the limits are known', { start: 0, end: 125 }, { fps: 30, noLimits: true }],
  ] as const)('leaves %s as it is when a field is entered and left', (_name, range, extra) => {
    mount({ range, prompt: '' }, { frameCount: 1000, ...extra });
    const before = revision();
    for (const id of ['video-range-start', 'video-range-end']) {
      const field = screen.getByTestId(id);
      act(() => field.focus());
      fireEvent.blur(field);
    }
    expect(stored().range).toEqual(range);
    expect(revision()).toBe(before);
  });

  it('writes nothing for a typed End on the same frame before the limits are known', async () => {
    const user = userEvent.setup();
    mount({ range: { start: 0, end: 125 }, prompt: '' }, { frameCount: 600, fps: 30, noLimits: true });
    const before = revision();
    const end = screen.getByTestId('video-range-end');
    await user.clear(end);
    await user.type(end, '4.17{Enter}');
    expect(stored().range).toEqual({ start: 0, end: 125 });
    expect(revision()).toBe(before);
  });

  // Adversary round 5: a number below zero is out of limits like one past the end, so it moves to the nearest span too.
  it.each([
    ['Start', '-2', { start: 0, end: 250 }, ['0', '10']],
    ['End', '0', { start: 125, end: 225 }, ['5', '9']],
    ['End', '-3', { start: 125, end: 225 }, ['5', '9']],
  ] as const)('moves a %s typed at %s s below the video to the nearest allowed span', async (field, typed, kept, shown) => {
    const user = userEvent.setup();
    mount({ range: { start: 125, end: 250 }, prompt: '' }, { frameCount: 1000 });
    const input = screen.getByTestId(field === 'End' ? 'video-range-end' : 'video-range-start');
    await user.clear(input);
    await user.type(input, `${typed}{Enter}`);
    expect(stored().range).toEqual(kept);
    expect(screen.getByTestId('video-range-start')).toHaveValue(shown[0]);
    expect(screen.getByTestId('video-range-end')).toHaveValue(shown[1]);
  });

  // Adversary round 1: rebuilding a draft for the node's current video opens the same span a first open does.
  it('rebuilds a draft for the current video on 5 s from the playhead', () => {
    mount(null, { presentedTime: 2 });
    const old = createVideoToolDraft('video.retake', { nodeId, canonicalURL: 'https://assets.example.test/older.mp4', mediaInfo }, presentationRef, 500, { start: 0, end: 500 });
    act(() => commitVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.retake', old));
    act(() => screen.getByRole('button', { name: t('canvas.miniTool.videoUI.useCurrentSource') }).click());
    expect(stored().range).toEqual({ start: 50, end: 175 });
  });

  it('writes the prompt to the draft', () => {
    mount({ range: SPAN, prompt: '' });
    fireEvent.change(screen.getByPlaceholderText(t('canvas.miniTool.videoUI.retakePrompt')), { target: { value: 'He waves.' } });
    expect(stored().prompt).toBe('He waves.');
  });
});

describe('the segment retake Run (inner#2262 design §5)', () => {
  it('runs a 4 s span with a prompt', () => {
    const onRunVideo = vi.fn().mockResolvedValue({ kind: 'done', result: {} });
    mount({ range: SPAN, prompt: 'He waves.' }, { onRunVideo });
    const run = screen.getByTestId('mini-tool-run');
    expect(run).not.toHaveAttribute('aria-disabled', 'true');
    act(() => run.click());
    expect(onRunVideo).toHaveBeenCalledOnce();
  });

  it('asks for a prompt when it is empty or only markup', () => {
    mount({ range: SPAN, prompt: ' <p></p> ' });
    expectRefused(t('canvas.miniTool.videoUI.retakePromptMissing'));
  });

  it('refuses a transparent source', () => {
    mount({ range: SPAN, prompt: 'He waves.' }, { transparent: true });
    expectRefused(t('canvas.miniTool.videoUI.transparentSource'));
  });

  it('refuses a video shorter than 4 s and names the shortest', () => {
    mount({ range: { start: 0, end: 90 }, prompt: 'He waves.' }, { frameCount: 90 });
    expectRefused(t('canvas.miniTool.videoUI.retakeTooShort', { min: 4 }));
  });

  it('refuses a picture wider than 2.5 times its height', () => {
    mount({ range: SPAN, prompt: 'He waves.' }, { display: { width: 2600, height: 1000 } });
    expectRefused(t('canvas.miniTool.videoUI.retakeAspect', { min: 0.4, max: 2.5 }));
  });

  it('names the two limits of the picture as German writes them (inner#2466)', () => {
    setLocale('de');
    mount({ range: SPAN, prompt: 'He waves.' }, { display: { width: 2600, height: 1000 } });
    expectRefused(t('canvas.miniTool.videoUI.retakeAspect', { min: '0,4', max: '2,5' }));
  });
});

describe('a segment retake the model cannot take (inner#2262 visual review)', () => {
  it('locks the span of a video shorter than 4 s and keeps the prompt open', () => {
    mount({ range: { start: 0, end: 90 }, prompt: '' }, { frameCount: 90 });
    expect(screen.getByTestId('video-range-start')).toBeDisabled();
    expect(screen.getByTestId('video-range-end')).toBeDisabled();
    for (const thumb of screen.getAllByRole('slider')) expect(thumb).toHaveAttribute('data-disabled');
    expect(screen.getByPlaceholderText(t('canvas.miniTool.videoUI.retakePrompt'))).toBeEnabled();
  });

  it('keeps the span open on a video it can take', () => {
    mount({ range: SPAN, prompt: '' });
    expect(screen.getByTestId('video-range-start')).toBeEnabled();
    for (const thumb of screen.getAllByRole('slider')) expect(thumb).not.toHaveAttribute('data-disabled');
  });

  it('quotes a span it can take', async () => {
    const quote = vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 4, ownKey: false });
    mount({ range: SPAN, prompt: '' });
    await waitFor(() => expect(quote).toHaveBeenCalled());
  });

  it.each([
    ['a video shorter than 4 s', { frameCount: 90 }, { start: 0, end: 90 }],
    ['a transparent source', { transparent: true }, SPAN],
    ['a picture wider than 2.5 times its height', { display: { width: 2600, height: 1000 } }, SPAN],
  ] as const)('asks no quote for %s', async (_name, options, range) => {
    const quote = vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 4, ownKey: false });
    mount({ range, prompt: '' }, options);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(quote).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mini-tool-credit')).toBeNull();
  });

  it('says a time that is no number right under the time fields', () => {
    mount({ range: SPAN, prompt: '' });
    fireEvent.change(screen.getByTestId('video-range-end'), { target: { value: '9x' } });
    expect(screen.getByTestId('video-range-fields').nextElementSibling).toHaveTextContent(t('canvas.miniTool.videoUI.invalidNumber'));
  });
});
