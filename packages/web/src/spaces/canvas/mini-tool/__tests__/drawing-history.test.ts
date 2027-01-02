// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Undo and redo while a drawing tool is open (inner#1302 §6.3): both entries
 * the canvas has, the keyboard and the view bar, act on the drawing.
 */

import { describe, expect, it } from 'vitest';

import {
  brushSizeStep,
  historyAvailability,
  routeHistoryCommand,
} from '@web/spaces/canvas/mini-tool/drawing-history';
import { createCanvasSessionStore } from '@web/stores/canvas-session';
import { EMPTY_DRAWING, type DrawingDraft, type DrawOp } from '@web/stores/drawing-draft';

const STROKE: DrawOp = { kind: 'stroke', erase: false, size: 5, color: '#FF3B30', points: [[0.1, 0.1]] };
const OPEN = { sourceContent: 'a.png', params: {} };

/**
 * A store with a tool open.
 * @param toolId - The tool.
 * @returns The store.
 */
function withTool(toolId: string): ReturnType<typeof createCanvasSessionStore> {
  const store = createCanvasSessionStore();
  store.getState().openMiniTool('n1', toolId, OPEN);
  return store;
}

describe('routeHistoryCommand', () => {
  it('leaves undo to the canvas when no drawing tool is open', () => {
    expect(routeHistoryCommand(createCanvasSessionStore().getState(), 'undo')).toBe('canvas');
    expect(routeHistoryCommand(withTool('image.upscale').getState(), 'undo')).toBe('canvas');
  });

  it('takes undo and redo for the drawing', () => {
    const store = withTool('image.inpaint');
    store.getState().addDrawingStep(STROKE);
    expect(routeHistoryCommand(store.getState(), 'undo')).toBe('drawing');
    expect(store.getState().miniTool?.drawing?.steps).toEqual([]);
    expect(routeHistoryCommand(store.getState(), 'redo')).toBe('drawing');
    expect(store.getState().miniTool?.drawing?.steps).toEqual([STROKE]);
  });

  it('keeps an empty drawing history from reaching the canvas', () => {
    expect(routeHistoryCommand(withTool('image.sketch').getState(), 'undo')).toBe('drawing');
  });

  it('does nothing to the drawing while the run is exporting', () => {
    const store = withTool('image.inpaint');
    store.getState().addDrawingStep(STROKE);
    store.getState().setMiniToolExporting(true, store.getState().panelSession);
    expect(routeHistoryCommand(store.getState(), 'undo')).toBe('drawing');
    expect(store.getState().miniTool?.drawing?.steps).toEqual([STROKE]);
  });
});

// inner#1827 design 5.4: the pose panel has a history of its own.
describe('while the pose panel is open', () => {
  it('takes undo and redo for the figures, and an empty history never reaches the canvas', () => {
    const store = createCanvasSessionStore();
    store.getState().openPosePanel('n1', { v: 1, w: 1, h: 1, figures: [] });
    expect(routeHistoryCommand(store.getState(), 'undo')).toBe('drawing');
    store.getState().editPose({ v: 1, w: 2, h: 1, figures: [] });
    expect(historyAvailability(store.getState().pose, false, false, true)).toEqual({ canUndo: true, canRedo: false });
    expect(routeHistoryCommand(store.getState(), 'undo')).toBe('drawing');
    expect(store.getState().pose?.scene.w).toBe(1);
    expect(historyAvailability(store.getState().pose, false, true, false)).toEqual({ canUndo: false, canRedo: true });
    expect(routeHistoryCommand(store.getState(), 'redo')).toBe('drawing');
    expect(store.getState().pose?.scene.w).toBe(2);
  });
});

// inner#1697 design §6: a node behind a recording must not go while it is unused.
describe('while a recording is held', () => {
  it.each([['starting', 'recording'], ['unsaved', 'recording'], ['using', 'using']] as const)('runs neither undo nor redo (%s)', (hold, stop) => {
    const store = createCanvasSessionStore();
    store.getState().openRecordPanel('n1');
    store.getState().setRecordingHold(hold);
    expect(routeHistoryCommand(store.getState(), 'undo')).toBe(stop);
    expect(routeHistoryCommand(store.getState(), 'redo')).toBe(stop);
  });

  it('leaves both to the canvas while the microphone is only open', () => {
    const store = createCanvasSessionStore();
    store.getState().openRecordPanel('n1');
    expect(routeHistoryCommand(store.getState(), 'undo')).toBe('canvas');
  });

  it('offers neither on the view bar', () => {
    expect(historyAvailability(null, true, true, true)).toEqual({ canUndo: false, canRedo: false });
  });
});

describe('historyAvailability', () => {
  const drawing = (steps: number, undone: number): DrawingDraft => ({
    ...EMPTY_DRAWING,
    steps: Array.from({ length: steps }, () => STROKE),
    undone: Array.from({ length: undone }, () => STROKE),
  });

  it('follows the canvas without a drawing tool', () => {
    expect(historyAvailability(null, false, true, false)).toEqual({ canUndo: true, canRedo: false });
  });

  it('follows the drawing while a drawing tool is open', () => {
    expect(historyAvailability(drawing(0, 0), false, true, true)).toEqual({ canUndo: false, canRedo: false });
    expect(historyAvailability(drawing(0, 1), false, true, true)).toEqual({ canUndo: false, canRedo: true });
    expect(historyAvailability(drawing(1, 0), false, false, false)).toEqual({ canUndo: true, canRedo: false });
  });

  it('offers neither while the run is exporting', () => {
    expect(historyAvailability(drawing(1, 1), true, true, true)).toEqual({ canUndo: false, canRedo: false });
  });

});

describe('brushSizeStep', () => {
  const key = (k: string, over: Partial<KeyboardEvent> = {}) =>
    ({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...over }) as KeyboardEvent;

  it('reads [ and ] as one smaller and one larger', () => {
    expect(brushSizeStep(key('['))).toBe(-1);
    expect(brushSizeStep(key(']'))).toBe(1);
  });

  it('ignores them with a modifier, and every other key', () => {
    expect(brushSizeStep(key('[', { metaKey: true }))).toBeNull();
    expect(brushSizeStep(key(']', { ctrlKey: true }))).toBeNull();
    expect(brushSizeStep(key('a'))).toBeNull();
  });

  // A German Mac types [ with Option, and AltGr on Windows is Ctrl+Alt.
  it('reads [ and ] typed with Option or AltGr', () => {
    expect(brushSizeStep(key('[', { altKey: true }))).toBe(-1);
    expect(brushSizeStep(key(']', { ctrlKey: true, altKey: true }))).toBe(1);
  });
});
