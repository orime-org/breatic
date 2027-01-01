// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A recording that has not been used holds the canvas's one panel slot
 * (inner#1697 design §6): every way in, and the user's own close, goes
 * through one guard in the store.
 */

import { describe, expect, it, vi } from 'vitest';

import { canvasSessions, createCanvasSessionStore, type CanvasSessionState, type CanvasSessionStore } from '@web/stores/canvas-session';

const CLIP = { url: 'https://cdn.example/a.mp4', nodeId: 'other' };

/** Every action that opens a panel, and the user's own close, by its name in the store. */
const ENTRIES: Partial<Record<keyof CanvasSessionState, (s: CanvasSessionState) => void>> = {
  openGeneratePanel: (s) => s.openGeneratePanel('other', 'image'),
  openEmptyImagePanel: (s) => s.openEmptyImagePanel('other'),
  openPosePanel: (s) => s.openPosePanel('other', { v: 1, w: 1024, h: 1024, figures: [] }),
  openHistoryPanel: (s) => s.openHistoryPanel('other'),
  openMiniTool: (s) => s.openMiniTool('other', 'image.crop', { sourceContent: 'a', params: {} }),
  openJoinPanel: (s) => s.openJoinPanel('video.join', [CLIP, { ...CLIP, nodeId: 'third' }]),
  openTaskPanel: (s) => s.openTaskPanel('other', 'failed'),
  openAnnotationPanel: (s) => s.openAnnotationPanel('other'),
  openTranscribePanel: (s) => s.openTranscribePanel('other'),
  openUnderstandPanel: (s) => s.openUnderstandPanel('other'),
  openRecordPanel: (s) => s.openRecordPanel('other'),
  closeActivePanel: (s) => s.closeActivePanel(),
};

/**
 * A store with the recording panel open on `host`.
 * @param hold - What the recording holds.
 * @returns The store.
 */
function recordingOn(hold: CanvasSessionState['recordingHold']): CanvasSessionStore {
  const store = createCanvasSessionStore();
  store.getState().openRecordPanel('host');
  store.getState().setRecordingHold(hold);
  return store;
}

const slot = (store: CanvasSessionStore): (string | null)[] => [store.getState().panelKind, store.getState().panelHostId];

describe('the panel slot while a recording is open', () => {
  it('names every action that opens a panel here, so a new one is guarded too', () => {
    const openers = Object.keys(createCanvasSessionStore().getState()).filter((key) => /^open.*(Panel|Tool)$/.test(key));
    expect(openers.sort()).toEqual(Object.keys(ENTRIES).filter((key) => key.startsWith('open')).sort());
  });

  for (const [name, act] of Object.entries(ENTRIES)) {
    it(`${name} goes ahead while nothing is held, and ends a countdown`, () => {
      for (const hold of ['none', 'starting'] as const) {
        const store = recordingOn(hold);
        act(store.getState());
        expect(slot(store)).not.toEqual(['record', 'host']);
        expect(store.getState().recordingHold).toBe('none');
        expect(store.getState().recordingAsk).toBeNull();
      }
    });

    it(`${name} waits for the user's answer while a recording would be lost`, () => {
      const store = recordingOn('unsaved');
      act(store.getState());
      expect(slot(store)).toEqual(['record', 'host']);
      expect(store.getState().recordingAsk).toBeTypeOf('function');

      store.getState().keepRecording();
      expect(slot(store)).toEqual(['record', 'host']);
      expect(store.getState().recordingAsk).toBeNull();
      expect(store.getState().recordingHold).toBe('unsaved');

      act(store.getState());
      store.getState().discardRecording();
      const straight = createCanvasSessionStore();
      act(straight.getState());
      expect(slot(store)).toEqual(slot(straight));
      expect(store.getState().recordingHold).toBe('none');
      expect(store.getState().recordingAsk).toBeNull();
    });

    it(`${name} does nothing while the recording is going into its node`, () => {
      const store = recordingOn('using');
      act(store.getState());
      expect(slot(store)).toEqual(['record', 'host']);
      expect(store.getState().recordingAsk).toBeNull();
    });
  }

  it('keeps the recording when Record is chosen again on the same node', () => {
    const store = recordingOn('unsaved');
    const session = store.getState().panelSession;
    store.getState().openRecordPanel('host');
    expect(store.getState().recordingAsk).toBeNull();
    expect(store.getState().panelSession).toBe(session);
  });

  it('runs every step of a guarded action only after the user discards', () => {
    const store = recordingOn('unsaved');
    const steps = vi.fn();
    store.getState().guardRecording(() => {
      store.getState().openTranscribePanel('other');
      steps(store.getState().panelHostId);
    });
    expect(steps).not.toHaveBeenCalled();
    store.getState().discardRecording();
    expect(steps).toHaveBeenCalledExactlyOnceWith('other');
  });

  it.each(['none', 'starting', 'unsaved', 'using'] as const)('closes without asking when its node or the edit right is gone (%s)', (hold) => {
    const store = recordingOn(hold);
    if (hold === 'unsaved') store.getState().closeActivePanel();
    store.getState().forceClosePanel();
    expect(slot(store)).toEqual([null, null]);
    expect(store.getState().recordingHold).toBe('none');
    expect(store.getState().recordingAsk).toBeNull();
  });

  it.each([
    ['is used', 'using', (s: CanvasSessionState): void => { s.setRecordingHold('none'); s.forceClosePanel(); }],
    ['is discarded', 'unsaved', (s: CanvasSessionState): void => { s.closeActivePanel(); s.discardRecording(); }],
  ] as const)('leaves a Replace pick on another node waiting when the recording %s, and ends a pick of a panel', (_name, hold, close) => {
    for (const [pick, left] of [['startReplaceContentPick', { nodeId: 'other', purpose: 'replaceContent' }], ['startReferencePick', null]] as const) {
      const store = recordingOn(hold);
      store.getState()[pick]('other');
      close(store.getState());
      expect(slot(store)).toEqual([null, null]);
      expect(store.getState().pickSession).toEqual(left);
    }
  });
});

describe('closing the Space', () => {
  it.each([
    ['its tab is closed', (): void => canvasSessions.drop('gone')],
    ['the project is left', (): void => canvasSessions.clear()],
  ])('closes the panel when %s, so the microphone is let go', (_name, leave) => {
    const store = canvasSessions.of('gone');
    store.getState().openRecordPanel('host');
    leave();
    expect(slot(store)).toEqual([null, null]);
  });
});
