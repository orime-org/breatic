// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Escape on the canvas ends one thing at a time, the latest first (inner#1697
 * design §3): a node pick or the armed note tool, then the panel or sticky
 * that was open before it.
 */

import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as canvasSpace from '@web/data/yjs/canvas-space';
import { image, mockSpace, renderSpace, type Nodes } from '@web/spaces/canvas/__tests__/canvas-harness';
import { useUIStore } from '@web/stores';
import { canvasSessions, type CanvasSessionState } from '@web/stores/canvas-session';

const queued = vi.hoisted(() => ({ entries: [] as unknown[] }));

vi.mock('@web/data/yjs/canvas-space', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/yjs/canvas-space')>();
  return { ...actual, useCanvasSpace: vi.fn() };
});
vi.mock('@web/stores/annotation-send-queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/stores/annotation-send-queue')>();
  return { ...actual, useQueuedAnnotations: () => queued.entries };
});

const session = (): CanvasSessionState => canvasSessions.of('s').getState();
const media = (id: string, type: 'audio' | 'video', x: number): Nodes[number] => ({ ...image(id, x), type, data: { ...image(id, x).data, content: `https://cdn.example.test/${id}` } }) as Nodes[number];
const NODES: Nodes = [
  image('img', 0), media('aud', 'audio', 300), media('vid', 'video', 600), image('other', 900),
  { ...image('note', 1200), type: 'annotation', data: { content: 'a note', createdBy: 'u-1', createdAt: 1, replies: [] } } as unknown as Nodes[number],
];
const panel = (): boolean => session().panelKind !== null;

/** What can be open: how it is opened, and whether it still is. */
const OPEN: Record<string, [() => void, () => boolean]> = {
  'the transcribe panel': [() => session().openTranscribePanel('aud'), panel],
  'the record panel': [() => session().openRecordPanel('aud'), panel],
  'an image tool': [() => session().openMiniTool('img', 'image.crop', { sourceContent: '', params: {} }), panel],
  'a video tool': [() => session().openMiniTool('vid', 'video.split', { sourceContent: 'https://cdn.example.test/vid', params: {} }), panel],
  'a sticky': [() => session().openAnnotationPanel('note'), panel],
  'a sticky on its way': [() => fireEvent.click(screen.getByTestId('annotation-pending-pin')), () => screen.queryByTestId('annotation-pending-sticky') !== null],
};
const LATER: Record<string, () => void> = {
  'a node pick': () => session().startReplaceContentPick('other'),
  'the note tool': () => session().startAnnotationPlacement(),
};
const cases = Object.keys(OPEN).flatMap((open) => Object.keys(LATER).map((later) => [later, open] as const));

describe('Escape on the canvas', () => {
  beforeEach(() => {
    canvasSessions.clear();
    useUIStore.setState({ activeRegion: 'space' });
    queued.entries = [];
    vi.mocked(canvasSpace.useCanvasSpace).mockReturnValue(mockSpace(NODES));
  });

  it.each(cases)('ends %s first, then closes %s', (later, open) => {
    if (open === 'a sticky on its way') queued.entries = [{ id: 'q', group: 'g', text: 'on its way', status: 'sending', write: { type: 'annotation:sticky:create', payload: { position: { x: 0, y: 0 }, body: 'on its way' } } }];
    renderSpace();
    const [show, isOpen] = OPEN[open]!;
    const escape = (): void => { fireEvent.keyDown(document.body, { key: 'Escape' }); };
    act(show);
    expect(isOpen()).toBe(true);
    act(LATER[later]!);
    expect(session().pickSession !== null || session().placingAnnotation).toBe(true);
    act(escape);
    expect(session().pickSession !== null || session().placingAnnotation).toBe(false);
    expect(isOpen()).toBe(true);
    act(escape);
    expect(isOpen()).toBe(false);
  });
});
