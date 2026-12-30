// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2048: the erase and expand prompt fields write the draft on every keystroke, so the draft revision is always the
 * current one, and the keystrokes of one focus of a field join one canvas undo step, as a held arrow-key nudge does
 * (`runCanvasUndoBatch`'s `joinStep`, `use-keyboard-nudge.ts`):
 *
 * - W1: a selection drawn or a point clicked on the node right after typing, without leaving the field first, is kept
 *   (the overlay focuses itself on press, which blurs the field; that blur must not supersede the gesture's revision);
 * - W2: Escape pressed in the field closes the panel and the typed text is in the draft;
 * - the keystrokes of one focus are one undo step; typing again after leaving and re-entering the field is a new one.
 *
 * Fixture: a 10 s 160x240 source on a 25 fps grid of 250 frames, its player paused on the presented frame.
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-moveable', async () => (await import('@web/spaces/timeline/__tests__/helpers/moveable-mock')).moveableModule);
// The erase overlay lays its selection out in its own pixels (100 x 100 here, as the root is measured), which jsdom does not measure.
vi.mock('@web/lib/use-box-size', () => ({ useBoxSize: () => ({ width: 100, height: 100 }) }));
vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/mini-tool/video/use-video-frame-thumbnails', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useVideoFrameThumbnails: () => ({ status: 'loading', frames: [] }),
}));

import { t } from '@breatic/shared';
import type { MiniToolPresentationRef, VideoToolDraftById } from '@breatic/shared/mini-tools';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addNode, getCanvasUndoManager, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolDraft, readVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import type { MediaSurfaceBinding } from '@web/spaces/canvas/video-presentation/types';

const projectId = 'prompt-edits-project'; const spaceId = 'prompt-edits-space'; const nodeId = '10000000-0000-4000-8000-000000000001';
const sourceURL = 'https://assets.example.test/canonical.webm';
const mediaInfo = { width: 160, height: 240, duration: 10, mimeType: 'video/webm' };
const source = { nodeId, canonicalURL: sourceURL, mediaInfo };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 250 };
const selected: MiniToolPresentationRef = { source: { toolInputId: 'c'.repeat(64), planSha256: 'd'.repeat(64) } };
const START_BOX = { x: 0.1, y: 0.1, width: 0.3, height: 0.3 };
const ERASE_PARAMS: VideoToolDraftById['video.erase']['params'] = { range: { start: 0, end: 50 }, anchor: { frameIndex: 0 }, region: { box: START_BOX, points: [] }, trackingPrompt: 'cat' };

/** One prompt field under test. */
type PromptTool = 'video.erase' | 'video.expand';
const PROMPTS: ReadonlyArray<{ toolId: PromptTool; placeholder: string; read: (draft: unknown) => string }> = [
  { toolId: 'video.erase', placeholder: 'canvas.miniTool.videoUI.trackingPrompt', read: (draft) => (draft as VideoToolDraftById['video.erase']).params.trackingPrompt },
  { toolId: 'video.expand', placeholder: 'canvas.miniTool.videoUI.expandPrompt', read: (draft) => (draft as VideoToolDraftById['video.expand']).params.prompt },
];

let target: HTMLElement | null = null;
const name = docName.canvasSpace(projectId, spaceId);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    throw new Error(`Unexpected fetch ${input instanceof Request ? input.url : String(input)}`);
  }));
});
afterEach(() => { target?.remove(); target = null; destroyDoc(name); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/**
 * Mounts one tool's panel over a draft whose prompt is `cat`, the node's player paused on the presented frame, inside
 * the Space region that owns Escape.
 * @param toolId - The erase or expand tool.
 * @returns The render result.
 */
function mount(toolId: PromptTool): ReturnType<typeof render> {
  const doc = getDoc(name);
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
  const created = createVideoToolDraft(toolId, source, selected);
  const draft = toolId === 'video.erase' ? { ...created, params: ERASE_PARAMS } as VideoToolDraftById['video.erase']
    : { ...created, params: { ...(created as VideoToolDraftById['video.expand']).params, prompt: 'cat' } } as VideoToolDraftById['video.expand'];
  commitVideoToolDraft(doc, nodeId, toolId, draft, false);
  // The stack starts empty: only the user's prompt edits below are undo steps.
  getCanvasUndoManager(doc, name).clear();
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, toolId, { sourceContent: sourceURL, params: {} });
  target = document.createElement('div'); document.body.append(target);
  const element = document.createElement('video'); const surface = document.createElement('canvas');
  Object.defineProperty(element, 'paused', { configurable: true, get: () => true });
  const presented = (): { sourceKey: string; sourceEpoch: number; seekEpoch: number; mediaTime: number; surface: HTMLCanvasElement } => ({ sourceKey: 'canonical-key', sourceEpoch: 1, seekEpoch: 3, mediaTime: 0, surface });
  const binding: MediaSurfaceBinding = { sourceKey: 'canonical-key', sourceEpoch: 1, element, surface, container: target, original: { width: 160, height: 240, duration: 10 },
    getSeekEpoch: () => 3, getPresentedFrame: presented, seek: vi.fn(), play: vi.fn().mockResolvedValue(undefined), pause: vi.fn(), onDrawn: () => () => undefined, repaint: () => false };
  const presentation = { grid, status: 'ready', sourceURL, sourceEpoch: 1, seekEpoch: 3, presentedTime: 0, getPresentedFrame: presented, presentationRef: selected } as VideoToolPresentation;
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  const proposed: object = { overlayTarget: target, nodes: [node] };
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><div data-region='space'><VideoToolPanelContainer nodeId={nodeId} toolId={toolId} node={node} presentation={presentation} binding={binding} onRunVideo={vi.fn()} maxOutputs={1} {...proposed} /></div></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
}

/**
 * The tool's draft as the document holds it.
 * @param toolId - The tool.
 * @returns The stored draft.
 * @throws {Error} When the document holds no supported draft.
 */
function stored<K extends PromptTool>(toolId: K): VideoToolDraftById[K] {
  const reading = readVideoToolDraft(getDoc(name), nodeId, toolId);
  if (reading.state !== 'supported') throw new Error(`No supported ${toolId} draft: ${reading.state}`);
  return reading.draft;
}

/**
 * Focuses a field for real, so leaving it fires a real blur.
 * @param field - The field.
 */
function enter(field: HTMLElement): void {
  act(() => { field.focus(); });
}

/**
 * Types a prompt, one change event per keystroke, into the focused field.
 * @param field - The field.
 * @param texts - The field's text after each keystroke.
 */
function type(field: HTMLElement, texts: ReadonlyArray<string>): void {
  for (const text of texts) fireEvent.change(field, { target: { value: text } });
}

/**
 * The selection overlay's root, measured as a 100x100 box at the origin.
 * @returns The root.
 */
function overlay(): HTMLElement {
  const root = screen.getByTestId('video-tool-node-overlay');
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => ({}) });
  return root;
}

describe('W1: a selection made right after typing a tracking prompt is kept', () => {
  it('commits a box drawn on the node while the prompt field still has focus (rectangle mode)', () => {
    mount('video.erase');
    const field = screen.getByPlaceholderText(t('canvas.miniTool.videoUI.trackingPrompt'));
    enter(field);
    type(field, ['cat ', 'cat d', 'cat dog']);
    overlay();
    const layer = screen.getByTestId('video-tool-region-layer');
    fireEvent.pointerDown(layer, { button: 0, pointerId: 1, clientX: 10, clientY: 20 });
    expect(document.activeElement).not.toBe(field);
    fireEvent.pointerMove(layer, { pointerId: 1, clientX: 60, clientY: 80 });
    fireEvent.pointerUp(layer, { pointerId: 1 });
    const { region, trackingPrompt } = stored('video.erase').params;
    expect(region.box).not.toBeNull();
    expect(region.box?.x).toBeCloseTo(0.1); expect(region.box?.y).toBeCloseTo(0.2);
    expect(region.box?.width).toBeCloseTo(0.5); expect(region.box?.height).toBeCloseTo(0.6);
    expect(trackingPrompt).toBe('cat dog');
  });

  it('adds a point clicked on the node while the prompt field still has focus (point mode)', () => {
    mount('video.erase');
    act(() => { canvasSessions.of(spaceId).getState().setMiniToolParam('videoRegionMode', 'point'); });
    const field = screen.getByPlaceholderText(t('canvas.miniTool.videoUI.trackingPrompt'));
    enter(field);
    type(field, ['cat ', 'cat d', 'cat dog']);
    overlay();
    fireEvent.pointerDown(screen.getByTestId('video-tool-region-layer'), { button: 0, pointerId: 1, clientX: 10, clientY: 20 });
    const { region, trackingPrompt } = stored('video.erase').params;
    expect(region.points).toEqual([{ x: 0.1, y: 0.2, label: 'positive' }]);
    expect(trackingPrompt).toBe('cat dog');
  });
});

describe('W2: Escape in a prompt field keeps the typed text', () => {
  it.each(PROMPTS)('the $toolId prompt is in the draft after Escape closes the panel from the field', ({ toolId, placeholder, read }) => {
    const view = mount(toolId);
    const field = screen.getByPlaceholderText(t(placeholder));
    enter(field);
    type(field, ['cat ', 'cat d', 'cat dog']);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(canvasSessions.of(spaceId).getState().panelKind).toBeNull();
    view.unmount();
    expect(read(stored(toolId))).toBe('cat dog');
  });
});

describe('the keystrokes of one focus of a prompt field are one undo step', () => {
  it.each(PROMPTS)('the $toolId draft follows every keystroke and one undo takes the whole typed text back', ({ toolId, placeholder, read }) => {
    mount(toolId);
    const field = screen.getByPlaceholderText(t(placeholder));
    enter(field);
    for (const text of ['cat ', 'cat d', 'cat do', 'cat dog']) {
      type(field, [text]);
      expect(read(stored(toolId))).toBe(text);
    }
    act(() => { getCanvasUndoManager(getDoc(name), name).undo(); });
    expect(read(stored(toolId))).toBe('cat');
  });

  it.each(PROMPTS)('the $toolId prompt typed again after leaving and re-entering the field is a new undo step', ({ toolId, placeholder, read }) => {
    mount(toolId);
    const field = screen.getByPlaceholderText(t(placeholder));
    enter(field);
    type(field, ['cat ', 'cat d', 'cat dog']);
    act(() => { field.blur(); });
    enter(field);
    type(field, ['cat dogs', 'cat dogs!']);
    expect(read(stored(toolId))).toBe('cat dogs!');
    const undo = getCanvasUndoManager(getDoc(name), name);
    act(() => { undo.undo(); });
    expect(read(stored(toolId))).toBe('cat dog');
    act(() => { undo.undo(); });
    expect(read(stored(toolId))).toBe('cat');
  });
});
