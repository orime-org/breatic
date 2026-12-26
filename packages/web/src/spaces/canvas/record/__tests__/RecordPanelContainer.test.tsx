// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The record panel (inner#1697 design §3): what each state shows, which keys
 * work in it, and the question before a recording is thrown away.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ReactFlow } from '@xyflow/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand';

import en from '@locales/en.json';
import { setLocale } from '@breatic/shared';

const fake = vi.hoisted(() => ({ controller: null as unknown }));
vi.mock('@web/spaces/canvas/record/recording-controller', () => ({ recordingControllerOf: () => fake.controller }));
vi.mock('@web/spaces/canvas/record/LiveWaveform', () => ({ LiveWaveform: ({ dimmed }: { dimmed: boolean }) => <div data-testid='live-wave' data-dimmed={dimmed} /> }));
vi.mock('@web/spaces/canvas/mini-tool/AudioWaveform', () => ({ AudioWaveform: ({ asRecorded }: { asRecorded?: boolean }) => <div data-testid='review-wave' data-as-recorded={asRecorded} /> }));

import { TooltipProvider } from '@web/components/ui/tooltip';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { CanvasContext } from '@web/spaces/canvas/canvas-context';
import { RecordPanelContainer } from '@web/spaces/canvas/record/RecordPanelContainer';
import type { RecordingView } from '@web/spaces/canvas/record/recording-controller';
import { initialRecording, recordingHoldOf, type RecordingState } from '@web/spaces/canvas/record/recording-machine';
import { canvasSessions, type CanvasSessionState } from '@web/stores/canvas-session';

const words = en.canvas.record;
const press = { start: vi.fn(), retry: vi.fn(), setMicrophone: vi.fn(), setDenoise: vi.fn(), record: vi.fn(), cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), redo: vi.fn(), use: vi.fn() };
const session = (): CanvasSessionState => canvasSessions.of('s').getState();
let store: StoreApi<RecordingView>;

/**
 * Open the panel in a state.
 * @param recording - What differs from a panel just opened.
 * @param view - What else the controller holds.
 * @param content - What the node holds.
 */
function open(recording: Partial<RecordingState>, view: Partial<RecordingView> = {}, content = ''): void {
  store = createStore<RecordingView>(() => ({
    recording: { ...initialRecording({ micId: 'mic-a', denoise: true }), ...recording },
    stream: streamOf('Desk mic'), microphones: [{ id: 'mic-a', label: 'Desk mic' }, { id: 'mic-b', label: 'Headset' }], chosen: null, maxSeconds: 600, take: null, url: null, ...view,
  }));
  fake.controller = { store, ...press };
  session().openRecordPanel('n1');
  session().setRecordingHold(recordingHoldOf(store.getState().recording.phase));
  const node = { id: 'n1', type: 'audio', position: { x: 0, y: 0 }, data: { content } } as unknown as CanvasNodeView;
  render(
    <TooltipProvider>
      <div data-region='space'>
        <CanvasContext.Provider value={{ projectId: 'p', spaceId: 's', readOnly: false, myRole: 'owner', caretProvider: null }}>
          <ReactFlow nodes={[{ id: 'n1', position: { x: 0, y: 0 }, data: {} }]} edges={[]}>
            <RecordPanelContainer nodes={[node]} />
          </ReactFlow>
        </CanvasContext.Provider>
      </div>
    </TooltipProvider>,
  );
}

/**
 * An open microphone.
 * @param label - What the browser calls it.
 * @returns Its stream.
 */
const streamOf = (label: string): MediaStream => ({ getAudioTracks: () => [{ label }] }) as unknown as MediaStream;
const button = (name: string): HTMLElement => within(screen.getByTestId('record-panel')).getByRole('button', { name });
const TAKEN: Partial<RecordingView> = { take: { file: new File(['x'], 'a.wav'), duration: 65, peaks: [1, 2] }, url: 'blob:take', stream: null };

beforeEach(() => { setLocale('en'); vi.clearAllMocks(); });
afterEach(() => { act(() => session().forceClosePanel()); canvasSessions.clear(); delete (window as { breaticDesktop?: unknown }).breaticDesktop; });

describe('setting up', () => {
  it('waits for the microphone with nothing to press but Close', () => {
    open({ phase: 'requesting' }, { stream: null });
    expect(press.start).toHaveBeenCalled();
    expect(screen.getByText(words.opening)).toBeInTheDocument();
    expect(button(words.start)).toBeDisabled();
    expect(screen.getByTestId('record-microphone')).toBeDisabled();
  });

  it('shows the microphone, its level, noise reduction and the longest length, and starts', () => {
    open({ phase: 'ready' });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent('Desk mic');
    expect(screen.getByTestId('live-wave')).toHaveAttribute('data-dimmed', 'false');
    expect(screen.getByText('Up to 10 min')).toBeInTheDocument();
    fireEvent.click(button(words.start));
    expect(press.record).toHaveBeenCalledOnce();
  });

  it('says what noise reduction suits and passes the switch on', () => {
    open({ phase: 'ready' });
    expect(screen.getByText(words.denoiseOn)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('record-denoise'));
    expect(press.setDenoise).toHaveBeenCalledExactlyOnceWith(false);
    act(() => store.setState((s) => ({ recording: { ...s.recording, denoise: false } })));
    expect(screen.getByText(words.denoiseOff)).toBeInTheDocument();
  });

  it('counts down in the place of the level, and can be cancelled', () => {
    open({ phase: 'countdown', count: 2 });
    expect(screen.getByTestId('record-count')).toHaveTextContent('2');
    // The panel is already as tall as it is while recording, so it does not move as the user begins to speak.
    expect(screen.queryByTestId('record-denoise')).toBeNull();
    fireEvent.click(button(words.cancel));
    expect(press.cancel).toHaveBeenCalledOnce();
  });
});

describe('the list of microphones', () => {
  it('keeps to the one that is open while the one the user chose is back but not opened', () => {
    open({ phase: 'recording' }, { stream: streamOf(''), chosen: 'mic-b' });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent('Desk mic');
  });

  it('takes a click on the one in use as the choice, and not the press that opened the list', () => {
    open({ phase: 'ready' });
    const at = (y: number): object => ({ pointerType: 'mouse', button: 0, ctrlKey: false, pageX: 5, pageY: y });
    fireEvent.pointerDown(screen.getByTestId('record-microphone'), at(5));
    const inUse = screen.getByRole('option', { name: 'Desk mic' });
    fireEvent.pointerMove(inUse, at(5));
    fireEvent.pointerUp(inUse, at(5));
    expect(press.setMicrophone).not.toHaveBeenCalled();
    fireEvent.pointerMove(inUse, at(60));
    fireEvent.pointerUp(inUse, at(60));
    expect(press.setMicrophone).toHaveBeenCalledExactlyOnceWith('mic-a');
  });
});

describe('which microphone is meant while none is open and the user chose none', () => {
  const NAMED = [{ id: 'default', label: 'Default - Desk mic' }, { id: 'mic-b', label: 'Headset' }];

  it.each([['requesting', null], ['blocked', 'unavailable']] as const)('names the default one while %s', (phase, reason) => {
    open({ phase, reason, micId: null }, { stream: null, microphones: NAMED });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent('Default - Desk mic');
  });

  it.each([
    ['the browser lists no default', [{ id: 'mic-b', label: 'Headset' }]],
    ['the browser has not said its name yet', [{ id: 'default', label: '' }]],
  ])('shows the placeholder, muted, when %s', (_name, microphones) => {
    open({ phase: 'blocked', reason: 'unavailable', micId: null }, { stream: null, microphones });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent(words.microphone);
    expect(screen.getByTestId('record-microphone')).toHaveAttribute('data-placeholder');
    expect(screen.getByTestId('record-microphone')).toHaveClass('data-[placeholder]:text-muted-foreground');
  });
});

describe('a microphone that cannot be opened', () => {
  it('shows the one the user chose as the one that would not open, and the last one in use while that is away', () => {
    open({ phase: 'blocked', reason: 'unavailable' }, { stream: null, chosen: 'mic-b' });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent('Headset');
    act(() => store.setState({ microphones: [{ id: 'mic-a', label: 'Desk mic' }] }));
    expect(screen.getByTestId('record-microphone')).toHaveTextContent('Desk mic');
  });

  it.each([
    [undefined, words.deniedWeb],
    [{ platform: 'darwin', productName: 'Acme' }, words.deniedMac.replaceAll('{product}', 'Acme')],
    [{ platform: 'darwin' }, words.deniedMac.replaceAll('{product}', 'Breatic')],
    [{ platform: 'win32', productName: 'Acme' }, words.deniedWindows],
    [{ platform: 'linux', productName: 'Acme' }, words.deniedLinux.replaceAll('{product}', 'Acme')],
  ])('says how to allow it where the user is (%j)', (bridge, text) => {
    if (bridge !== undefined) (window as { breaticDesktop?: unknown }).breaticDesktop = bridge;
    open({ phase: 'blocked', reason: 'denied' }, { stream: null });
    expect(screen.getByText(words.deniedTitle)).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it.each([['missing', words.missingTitle, words.missingBody], ['unavailable', words.unavailableTitle, words.unavailableBody]] as const)('tells %s apart and tries again', (reason, title, body) => {
    open({ phase: 'blocked', reason }, { stream: null });
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
    fireEvent.click(button(words.retry));
    expect(press.retry).toHaveBeenCalledOnce();
  });

  it.each(['ready', 'recording'] as const)('names the microphone that is open while %s, whatever its entry is called by now', (phase) => {
    open({ phase, micId: 'default' }, { stream: streamOf('Default - Desk mic'), microphones: [{ id: 'default', label: 'Default - Headset' }] });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent(/^Default - Desk mic$/);
  });

  it('numbers an open microphone the browser does not name', () => {
    open({ phase: 'ready' }, { stream: streamOf(''), microphones: [{ id: 'mic-a', label: '' }] });
    expect(screen.getByTestId('record-microphone')).toHaveTextContent(words.microphoneNumber.replace('{number}', '1'));
  });

  it('offers the other microphones when this one will not open', () => {
    open({ phase: 'blocked', reason: 'unavailable' }, { stream: null });
    expect(screen.getByTestId('record-microphone')).toBeEnabled();
    expect(screen.getByTestId('record-microphone')).toHaveTextContent('Desk mic');
  });

  it.each([
    ['none is known', { reason: 'unavailable' }, []],
    ['none may be used', { reason: 'denied' }, undefined],
    ['there is none', { reason: 'missing' }, undefined],
  ] as const)('offers no microphone when %s', (_name, { reason }, microphones) => {
    open({ phase: 'blocked', reason }, { stream: null, ...(microphones !== undefined && { microphones: [...microphones] }) });
    expect(screen.queryByTestId('record-microphone')).toBeNull();
  });
});

describe('a recording library that was not loaded', () => {
  it('says to refresh the page and refreshes it, and offers no other try, which could not work', () => {
    const reload = vi.fn();
    const location = vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as unknown as Location);
    open({ phase: 'blocked', reason: 'unloaded' }, { stream: null });
    expect(screen.getByText(words.unloadedTitle)).toBeInTheDocument();
    expect(screen.getByText(words.unloadedBody)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: words.retry })).toBeNull();
    fireEvent.click(button(en.applicationError.reload));
    expect(reload).toHaveBeenCalledOnce();
    expect(press.retry).not.toHaveBeenCalled();
    location.mockRestore();
  });
});

describe('recording', () => {
  it('shows the time gone by and pauses, resumes and stops', () => {
    open({ phase: 'recording', elapsed: 65.4 });
    expect(screen.getByTestId('record-time')).toHaveTextContent('1:05');
    expect(screen.getByTestId('record-panel')).toHaveTextContent('/ 10:00');
    fireEvent.click(button(words.pause));
    act(() => store.setState((s) => ({ recording: { ...s.recording, phase: 'paused' } })));
    expect(screen.getByTestId('live-wave')).toHaveAttribute('data-dimmed', 'true');
    fireEvent.click(button(words.resume));
    fireEvent.click(button(words.stop));
    expect([press.pause, press.resume, press.stop].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

describe('listening', () => {
  it('plays the take, and records again or uses it', () => {
    open({ phase: 'review', elapsed: 65 }, TAKEN);
    expect(screen.getByTestId('review-wave')).toHaveAttribute('data-as-recorded', 'true');
    expect(screen.getByTestId('media-element')).toHaveAttribute('src', 'blob:take');
    expect(screen.getByTestId('review-wave')).toBeInTheDocument();
    expect(screen.queryByText(words.replaces)).toBeNull();
    fireEvent.click(button(words.redo));
    fireEvent.click(button(words.use));
    expect([press.redo.mock.calls.length, press.use.mock.calls.length]).toEqual([1, 1]);
  });

  it('says what the node holds now is replaced', () => {
    open({ phase: 'review' }, TAKEN, 'https://cdn.example/a.mp3');
    expect(screen.getByText(words.replaces)).toBeInTheDocument();
  });

  it.each([['limit', 'Recording stopped at the 10-minute limit.'], ['unplugged', words.unplugged]] as const)('says why it stopped by itself (%s)', (note, text) => {
    open({ phase: 'review', note }, TAKEN);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('cannot be used before the file is ready', () => {
    open({ phase: 'review' }, { take: null, url: null, stream: null });
    expect(button(words.use)).toBeDisabled();
  });

  it.each([['countdown', 'cancel'], ['recording', 'pause'], ['recording', 'stop'], ['review', 'redo'], ['review', 'use']] as const)('takes the second click of a double click for the button it was meant for (%s, %s)', (phase, name) => {
    open({ phase, elapsed: 5 }, phase === 'review' ? TAKEN : {});
    fireEvent.click(button(words[name]), { detail: 2 });
    expect(press[name]).not.toHaveBeenCalled();
    fireEvent.click(button(words[name]), { detail: 1 });
    expect(press[name]).toHaveBeenCalledOnce();
  });

  it('stops playing once it goes into the node', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    open({ phase: 'review' }, TAKEN);
    pause.mockClear();
    act(() => store.setState((s) => ({ recording: { ...s.recording, phase: 'using' } })));
    expect(pause).toHaveBeenCalled();
    pause.mockRestore();
  });

  it('holds every key while it goes into the node', () => {
    open({ phase: 'using' }, TAKEN);
    expect(button(words.use)).toHaveAttribute('aria-busy', 'true');
    // The spinner carries its own space; a gap beside it would set it apart from the word.
    expect(button(words.use).className).not.toMatch(/(^| )gap-1\.5( |$)/);
    expect(within(screen.getByTestId('record-panel')).getByRole('slider')).toHaveAttribute('data-disabled');
    expect(button(words.redo)).toBeDisabled();
    expect(button(en.canvas.miniTool.panel.close)).toBeDisabled();
  });
});

describe('in a right-to-left interface (inner#2466)', () => {
  beforeEach(() => setLocale('ar'));

  it('plays the take from left to right', () => {
    open({ phase: 'review' }, TAKEN);
    expect(screen.getByTestId('review-wave').closest('[dir]')).toHaveAttribute('dir', 'ltr');
    expect(within(screen.getByTestId('record-panel')).getByRole('slider').closest('[dir]')).toHaveAttribute('dir', 'ltr');
  });

  it('keeps the time gone by before the longest time', () => {
    open({ phase: 'recording', elapsed: 65 });
    expect(screen.getByTestId('record-time').closest('[dir]')).toHaveAttribute('dir', 'ltr');
  });

  it('shows a microphone in the direction of its own name', () => {
    open({ phase: 'ready' });
    expect(within(screen.getByTestId('record-microphone')).getByText('Desk mic')).toHaveAttribute('dir', 'auto');
  });
});

describe('closing', () => {
  it('closes at once while nothing has been recorded', () => {
    open({ phase: 'ready' });
    fireEvent.click(button(en.canvas.miniTool.panel.close));
    expect(session().panelKind).toBeNull();
  });

  it.each([
    ['a node is being picked', (): void => session().startReplaceContentPick('n2')],
    ['the note tool is in hand', (): void => session().startAnnotationPlacement()],
  ])('leaves Escape alone while %s', (_name, begin) => {
    open({ phase: 'recording' });
    act(begin);
    fireEvent.keyDown(screen.getByTestId('record-panel'), { key: 'Escape' });
    expect(session().recordingAsk).toBeNull();
  });

  it.each([
    ['Close', (): void => { fireEvent.click(button(en.canvas.miniTool.panel.close)); }],
    ['Escape', (): void => { fireEvent.keyDown(screen.getByTestId('record-panel'), { key: 'Escape' }); }],
  ])('asks before a recording is thrown away by %s', async (_name, leave) => {
    open({ phase: 'recording' });
    leave();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(words.discardTitle)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: words.keep }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(session().panelKind).toBe('record');
    leave();
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: words.discard }));
    expect(session().panelKind).toBeNull();
  });
});
