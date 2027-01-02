// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#1306 remove background and extract frames in the panel container: remove background waits for the frame table like
 * every model tool (frames-split §10.6 panel hookup), its newest ready result opens in a preview dialog (canvas design §4
 * remove-background row; demo open-alpha-result), the frame modes stay usable while only Run waits, and a camera-menu pick
 * reaches the extract-frames draft (tools design §4 camera menu).
 *
 * Restored for inner#2048 (execution design §12.4 remove-background quote row, §12.6 payer-key price row): remove
 * background's Run sends the request its footer quote priced, the same facts and the output node the quote named, as
 * every other planned tool does; and on the payer's key the footer reads key icon, key name, plus, credits star and the
 * container credits, with the Processing sentence on hover (`creditAlso` through `MiniToolPanel` and `PanelRunFooter`
 * to `CreditLine`).
 */

import * as React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';

vi.mock('@web/spaces/canvas/_shared/NodePanelMount', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  NodePanelMount: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({
  useResolvedVideoPresentation: () => ({ query: {}, source: null, failure: null }),
}));
const keyPlan = vi.fn<(projectId: string) => Promise<KeyPlan>>();
vi.mock('@web/data/api/byok', () => ({ byokApi: { keyPlan: (projectId: string) => keyPlan(projectId) } }));

import { setLocale, t } from '@breatic/shared';
import type { MiniToolPlannedRequest, VideoToolDraft, VideoToolDraftById, VideoToolId } from '@breatic/shared/mini-tools';
import type { KeyPlan } from '@web/data/api/byok';
import { miniToolsApi } from '@web/data/api/mini-tools';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { VideoToolPanelContainer, type VideoToolPresentation } from '../video/VideoToolPanelContainer';
import { createVideoToolDraft } from '../video/video-tool-edit';
import { CanvasContext } from '../../canvas-context';
import { addEdge, addNode, getCanvasUndoManager, nodeDataMap, readNodes, type CanvasNodeView } from '@web/data/yjs/canvas-space';
import { commitVideoToolDraft, readVideoToolDraft } from '@web/data/yjs/video-tool-drafts';
import { docName, getDoc, destroyDoc } from '@web/data/yjs/manager';
import { canvasSessions } from '@web/stores/canvas-session';
import { TooltipProvider } from '@web/components/ui/tooltip';
import type { MediaSurfaceBinding } from '@web/spaces/canvas/video-presentation/types';

const projectId = '01000000-0000-4000-8000-000000000021'; const spaceId = '02000000-0000-4000-8000-000000000021'; const nodeId = '10000000-0000-4000-8000-000000000001';
const resultId = '10000000-0000-4000-8000-000000000002'; const olderId = '10000000-0000-4000-8000-000000000003';
const failedId = '10000000-0000-4000-8000-000000000004';
const sourceURL = 'https://assets.example.test/canonical.mp4'; const resultURL = 'https://assets.example.test/alpha.webm';
const mediaInfo = { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' };
// The selected version's grid: 10 frames at 2 fps (5 s).
const GRID = { fps: { numerator: 2, denominator: 1 }, frameCount: 10 };
const REF = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };

/**
 * Presentation facts of a source in the given state.
 * @param ready - Whether the selected version is usable.
 * @returns The facts.
 */
function facts(ready: boolean): VideoToolPresentation {
  return ready ? { status: 'ready', grid: GRID, presentedTime: 1, sourceURL, sourceEpoch: 1, seekEpoch: 0, panelState: 'usable', presentationRef: REF }
    : { status: 'ready', grid: null, presentedTime: 1, sourceURL, sourceEpoch: 1, seekEpoch: 0, panelState: 'waiting-presentation' };
}

/** Puts the source video node on the canvas once. */
function seedSource(): void {
  if (nodeDataMap(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId) !== null) return;
  addNode(projectId, spaceId, { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { content: sourceURL, name: 'Source', locked: false, createdAt: 0, createdBy: 'test', attachments: [] } });
}

/**
 * Mounts one video tool's panel on a committed draft.
 * @param toolId - The tool.
 * @param presentation - The source's presentation facts.
 * @param params - The session params the panel opens with.
 * @param binding - The source player's transport, when the test drives it.
 * @param onRunVideo - The execution entry.
 */
function mount(toolId: VideoToolId, presentation: VideoToolPresentation, params: Record<string, unknown> = {}, binding?: MediaSurfaceBinding, onRunVideo: (...args: unknown[]) => Promise<unknown> = vi.fn().mockResolvedValue(undefined)): void {
  const doc = getDoc(docName.canvasSpace(projectId, spaceId));
  seedSource();
  commitVideoToolDraft(doc, nodeId, toolId, createVideoToolDraft(toolId, { nodeId, canonicalURL: sourceURL, mediaInfo }, REF));
  canvasSessions.of(spaceId).getState().openMiniTool(nodeId, toolId, { sourceContent: sourceURL, params });
  // The panel reads the source's size from its view, as the canvas hands it over.
  const node: CanvasNodeView = { id: nodeId, type: 'video', position: { x: 0, y: 0 }, data: { handling: false, content: sourceURL, ...mediaInfo } };
  const nodes = [node, ...readNodes(doc).filter((candidate) => candidate.id !== nodeId)];
  // The canvas's node views, which the newest remove-background result is looked up in.
  const proposed: object = { nodes };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TooltipProvider><CanvasContext.Provider value={{ projectId, spaceId, readOnly: false, myRole: 'editor', caretProvider: null }}><ReactFlowProvider><VideoToolPanelContainer nodeId={nodeId} toolId={toolId} node={node} presentation={presentation} binding={binding} onRunVideo={onRunVideo} {...proposed} /></ReactFlowProvider></CanvasContext.Provider></TooltipProvider></QueryClientProvider>);
}

/**
 * Puts a remove-background output node of the source on the canvas.
 * @param id - The output node.
 * @param content - Its result, empty while pending.
 * @param createdAt - When its edge was drawn.
 */
function output(id: string, content: string, createdAt: number): void {
  seedSource();
  addNode(projectId, spaceId, { id, type: 'video', position: { x: 400, y: 0 }, data: { content, name: `BG-${createdAt}`, locked: false, createdAt, createdBy: 'test', attachments: [] } });
  addEdge(projectId, spaceId, { id: `${nodeId}->${id}`, source: nodeId, target: id, toolId: 'video.remove-bg', createdAt });
}

beforeEach(() => { setLocale('en'); keyPlan.mockReset(); keyPlan.mockResolvedValue({ payer: 'self', payerUserId: null, llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {} }); });
afterEach(() => { destroyDoc(docName.canvasSpace(projectId, spaceId)); canvasSessions.of(spaceId).getState().closeActivePanel(); vi.restoreAllMocks(); });

describe('remove background waits for the selected version (frames-split §7.12)', () => {
  it('keeps Run unavailable and shows the preparing line while the selected version is not usable', () => {
    mount('video.remove-bg', facts(false));
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
    expect(screen.getByText(t('canvas.miniTool.videoUI.preparingVideo'))).toBeInTheDocument();
  });

  it('runs once the selected version is usable', () => {
    mount('video.remove-bg', facts(true));
    expect(screen.getByTestId('mini-tool-run')).not.toBeDisabled();
  });
});

describe('the newest remove-background result (canvas design §4 remove-background row)', () => {
  it('offers Results ready for a ready newest result and opens it in a preview dialog', () => {
    output(olderId, 'https://assets.example.test/old.webm', 1);
    output(resultId, resultURL, 2);
    mount('video.remove-bg', facts(true));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.resultsReady')) }));
    const dialog = screen.getByTestId('video-result-preview');
    expect(dialog.textContent).toContain('BG-2');
    expect(dialog.querySelector('[data-testid="media-player"]')).not.toBeNull();
    expect(dialog.querySelector('[data-testid="play-toggle"]')).not.toBeNull();
    expect(dialog.querySelector('[data-testid="seek"]')).not.toBeNull();
  });

  it('still offers the older ready result while the newest run is pending', () => {
    output(olderId, 'https://assets.example.test/old.webm', 1);
    output(resultId, '', 2);
    mount('video.remove-bg', facts(true));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.resultsReady')) }));
    expect(screen.getByTestId('video-result-preview').textContent).toContain('BG-1');
  });

  it('still offers the older ready result when the newest run failed and its node never got a result', () => {
    output(olderId, 'https://assets.example.test/old.webm', 1);
    output(resultId, '', 2);
    output(failedId, '', 3);
    mount('video.remove-bg', facts(true));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.resultsReady')) }));
    expect(screen.getByTestId('video-result-preview').textContent).toContain('BG-1');
  });

  it('offers nothing while no result is ready', () => {
    output(resultId, '', 2);
    mount('video.remove-bg', facts(true));
    // The remove-background body is drawn, so the missing button is the result lookup's answer, not an empty panel.
    expect(screen.getByText(t('canvas.miniTool.videoUI.transparentOutput'))).toBeInTheDocument();
    expect(t('canvas.miniTool.videoUI.resultsReady')).toBe('Results ready');
    expect(screen.queryByRole('button', { name: new RegExp(t('canvas.miniTool.videoUI.resultsReady')) })).toBeNull();
  });
});

describe('extract frames while the selected version waits', () => {
  it('keeps the mode buttons usable while only Run waits', () => {
    mount('video.extract-frames', facts(false));
    expect(screen.getByTestId('mini-tool-run')).toBeDisabled();
    const last = screen.getByTestId('video-frame-mode-last');
    expect(last).not.toBeDisabled();
    fireEvent.click(last);
    const held = readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.extract-frames', REF);
    expect(held.state === 'supported' && (held.draft as VideoToolDraftById['video.extract-frames']).params.mode).toBe('last');
  });

  it('applies the mode a camera-menu pick asks for, once', () => {
    mount('video.extract-frames', facts(true), { frameMode: 'first' });
    const held = readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.extract-frames', REF);
    expect(held.state === 'supported' && (held.draft as VideoToolDraftById['video.extract-frames']).params.mode).toBe('first');
    expect(canvasSessions.of(spaceId).getState().miniTool?.params.frameMode).toBeUndefined();
    act(() => canvasSessions.of(spaceId).getState().setMiniToolParam('frameMode', 'current'));
    const again = readVideoToolDraft(getDoc(docName.canvasSpace(projectId, spaceId)), nodeId, 'video.extract-frames', REF);
    // The presented mediaTime 1 s is grid frame 2 at 2 fps (frames-split §4.3).
    expect(again.state === 'supported' && (again.draft as VideoToolDraftById['video.extract-frames']).params).toMatchObject({ mode: 'current', frameIndex: 2 });
  });
  it('leaves a draft as it opened when the camera menu opens the tool, and counts as an edit in a draft the user has changed', () => {
    const doc = getDoc(docName.canvasSpace(projectId, spaceId));
    const held = (): VideoToolDraft => nodeDataMap(doc, nodeId)!.get('miniToolDraft:video.extract-frames') as VideoToolDraft;
    mount('video.extract-frames', facts(true), { frameMode: 'first' });
    expect(held().params).toMatchObject({ mode: 'first' });
    expect(held().revision).toBe(held().draftId);

    fireEvent.click(screen.getByTestId('video-frame-mode-last'));
    const { revision, draftId } = held();
    expect(revision).not.toBe(draftId);
    const undo = getCanvasUndoManager(doc, docName.canvasSpace(projectId, spaceId));
    const steps = undo.undoStack.length;
    undo.stopCapturing();
    act(() => canvasSessions.of(spaceId).getState().setMiniToolParam('frameMode', 'current'));
    expect(held().params).toMatchObject({ mode: 'current' });
    expect(held().revision).not.toBe(draftId);
    expect(undo.undoStack).toHaveLength(steps + 1);
  });
});

describe('the playback strip follows the source while it plays (FM5)', () => {
  it('moves the head from the live presented frame without the panel re-rendering', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => frames.push(callback)));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const element = document.createElement('video');
    let paused = true;
    Object.defineProperty(element, 'paused', { configurable: true, get: () => paused });
    let mediaTime = 1;
    const getPresentedFrame = (): ReturnType<MediaSurfaceBinding['getPresentedFrame']> => ({ sourceKey: 'source', sourceEpoch: 1, seekEpoch: 0, mediaTime, surface: element });
    const binding = { sourceKey: 'source', sourceEpoch: 1, element, surface: element, container: document.createElement('div'), original: { width: 960, height: 540, duration: 5 },
      getSeekEpoch: () => 0, getPresentedFrame, seek: vi.fn(), play: vi.fn(), pause: vi.fn(), onDrawn: () => () => undefined, repaint: () => false } satisfies MediaSurfaceBinding;
    mount('video.remove-bg', { ...facts(true), getPresentedFrame }, {}, binding);
    expect(screen.getByTestId('video-playback-head').style.left).toBe('20%');
    paused = false;
    fireEvent(element, new Event('play'));
    mediaTime = 2.5;
    act(() => { for (const callback of frames.splice(0)) callback(0); });
    expect(screen.getByTestId('video-playback-head').style.left).toBe('50%');
  });
});

/**
 * A line's children in DOM order: an icon by its `data-icon`, anything else by its text.
 * @param line - The line.
 * @returns The sequence.
 */
function sequence(line: HTMLElement): string[] {
  return [...line.childNodes].flatMap((child) => {
    if (child instanceof Element && child.hasAttribute('data-icon')) return [`icon:${child.getAttribute('data-icon')}`];
    const text = child.textContent ?? '';
    return text === '' ? [] : [text];
  });
}

describe('remove background runs what its footer quoted (execution design §12.4)', () => {
  it('sends the quoted request: the same facts and the output node the quote named', async () => {
    const quote = vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 3, ownKey: false });
    const onRunVideo = vi.fn().mockResolvedValue(undefined);
    mount('video.remove-bg', facts(true), {}, undefined, onRunVideo);
    await vi.waitFor(() => expect(screen.getByTestId('mini-tool-credit').textContent).toBe(formatCreditAmount(3)));
    const quoted = quote.mock.calls.at(-1)![0] as MiniToolPlannedRequest;
    expect(quoted).toMatchObject({ tool: 'video.remove-bg', project_id: projectId, space_id: spaceId, presentation_ref: REF, outputs: [{ outputIndex: 0, recipe: { kind: 'remove-bg' } }] });
    act(() => screen.getByTestId('mini-tool-run').click());
    expect(onRunVideo).toHaveBeenCalledOnce();
    const [, toolId, , , press] = onRunVideo.mock.calls[0]!;
    expect(toolId).toBe('video.remove-bg');
    expect(press).toEqual({ projectId, spaceId, presentationRef: REF, analysisRefs: [], grid: GRID, outputNodeIds: [quoted.outputs[0]!.nodeId] });
  });
});

describe('the remove background footer on the payer\'s key (execution design §12.6)', () => {
  it.each([
    ['self', 'ownKeyLabel', 'usesOwnKeyProcessing'],
    ['admin', 'studioKeyLabel', 'usesStudioKeyProcessing'],
  ] as const)('on the %s payer\'s key reads key icon, %s, plus, credits star and the container credits, with the %s sentence on hover', async (payer, label, sentence) => {
    keyPlan.mockResolvedValue({ payer, payerUserId: null, llm: { usesAccountKey: false }, relaxedModeration: false, inMainlandChina: false, models: {}, upstreamNames: {} });
    vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 3, ownKey: true });
    const user = userEvent.setup();
    mount('video.remove-bg', facts(true));
    // The line is read afresh: once it names a key it sits inside a tooltip trigger.
    await vi.waitFor(() => expect(sequence(screen.getByTestId('mini-tool-credit'))).toEqual(['icon:key', t(`canvas.generatePanel.${label}`), '+', 'icon:credits', formatCreditAmount(3)]));
    await user.hover(screen.getByTestId('mini-tool-credit'));
    expect((await screen.findAllByText(t(`canvas.generatePanel.${sentence}`))).length).toBeGreaterThan(0);
  });

  it('shows the credit figure alone behind the credits star when the model step is ours to pay', async () => {
    vi.spyOn(miniToolsApi, 'quotePlannedVideoRun').mockResolvedValue({ credits: 3, ownKey: false });
    mount('video.remove-bg', facts(true));
    await vi.waitFor(() => expect(sequence(screen.getByTestId('mini-tool-credit'))).toEqual(['icon:credits', formatCreditAmount(3)]));
  });
});
