// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What a recording does outside React (inner#1697 design §5, §7): it follows
 * the panel slot, so hiding the Space keeps it going, and closing the panel by
 * any route lets go of the microphone.
 */

import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  openMicrophone: vi.fn(),
  loadRecorder: vi.fn(),
  startRecording: vi.fn(),
  listMicrophones: vi.fn(),
  wavTake: vi.fn(),
  upload: vi.fn(),
  fetchLimits: vi.fn(),
}));
vi.mock('@web/spaces/canvas/record/recorder', async (original) => ({
  ...await original<typeof import('@web/spaces/canvas/record/recorder')>(),
  openMicrophone: h.openMicrophone, loadRecorder: h.loadRecorder, startRecording: h.startRecording, listMicrophones: h.listMicrophones,
}));
vi.mock('@web/spaces/canvas/record/wav-take', () => ({ wavTake: h.wavTake }));
vi.mock('@web/spaces/canvas/upload-into-node', () => ({ startUploadIntoNode: h.upload }));
vi.mock('@web/data/api', async (original) => {
  const actual = await original<typeof import('@web/data/api')>();
  return { ...actual, canvasApi: { ...actual.canvasApi, fetchLimits: h.fetchLimits } };
});

import { readUserPreferences, writeUserPreference } from '@web/lib/user-preferences-storage';
import { recordingControllerOf, type RecordingController } from '@web/spaces/canvas/record/recording-controller';
import { createCanvasSessionStore, type CanvasSessionStore } from '@web/stores/canvas-session';
import { useSpaceOperationsStore } from '@web/stores/space-operations';

const TAKE = { file: new File(['x'], 'take.wav', { type: 'audio/wav' }), duration: 5, peaks: [1] };

/** One microphone stream, its track named as the browser lists it; stopping the track is letting go of the microphone. */
function micStream(id = 'mic-a', label = 'Desk'): { stream: MediaStream; track: EventTarget & { stop: ReturnType<typeof vi.fn> } } {
  const track = Object.assign(new EventTarget(), { label, stop: vi.fn(), getSettings: () => ({ deviceId: id }) });
  return { stream: { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream, track };
}

let session: CanvasSessionStore;
let controller: RecordingController;
let mic: ReturnType<typeof micStream>;
let sinks: { onElapsed: (seconds: number) => void; onBroken: () => void };
const recording = { pause: vi.fn(), resume: vi.fn(), stop: vi.fn() };

const phase = (): string => controller.store.getState().recording.phase;
const busy = (): boolean => useSpaceOperationsStore.getState().hasOperations('s1');

/** Open the record panel on n1 and start its controller. */
function open(): void {
  session.getState().openRecordPanel('n1');
  controller = recordingControllerOf(session, { projectId: 'p1', spaceId: 's1', nodeId: 'n1', userId: 'u1' });
  controller.start();
}

/** Let every answer already given be taken in. */
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

/** Open, count down and be recording with five seconds taken. */
async function record(): Promise<void> {
  open();
  await settle();
  controller.record();
  await vi.advanceTimersByTimeAsync(3000);
  sinks.onElapsed(5);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  window.localStorage.clear();
  useSpaceOperationsStore.setState({ operations: {} });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:take'), revokeObjectURL: vi.fn() }));
  session = createCanvasSessionStore();
  mic = micStream();
  h.openMicrophone.mockResolvedValue(mic.stream);
  h.loadRecorder.mockResolvedValue({});
  h.listMicrophones.mockResolvedValue([{ id: 'mic-a', label: 'Desk' }]);
  h.startRecording.mockImplementation((_library, _stream, given) => { sinks = given; return { ...recording }; });
  recording.stop.mockResolvedValue([new Blob(['x'])]);
  h.wavTake.mockResolvedValue(TAKE);
  h.fetchLimits.mockResolvedValue({ audioRecordingMaxSeconds: 600 });
});
afterEach(() => { session.getState().forceClosePanel(); vi.useRealTimers(); });

describe('opening', () => {
  it('opens the microphone and the noise setting last used, once however often it is started', async () => {
    writeUserPreference('u1', { recordingMicId: 'mic-b', recordingDenoise: false });
    open();
    controller.start();
    await settle();
    expect(h.openMicrophone).toHaveBeenCalledExactlyOnceWith({ micId: 'mic-b', denoise: false });
    expect(phase()).toBe('ready');
    expect(controller.store.getState()).toMatchObject({ stream: mic.stream, microphones: [{ id: 'mic-a', label: 'Desk' }], maxSeconds: 600 });
  });

  it('is the same controller for one opening of the panel and a new one for the next', () => {
    open();
    const at = { projectId: 'p1', spaceId: 's1', nodeId: 'n1', userId: 'u1' };
    expect(recordingControllerOf(session, at)).toBe(controller);
    session.getState().closeActivePanel();
    session.getState().openRecordPanel('n1');
    expect(recordingControllerOf(session, at)).not.toBe(controller);
  });

  it('says why the microphone could not be opened, and tries again', async () => {
    h.openMicrophone.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    open();
    await settle();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'denied' });
    controller.retry();
    await settle();
    expect(phase()).toBe('ready');
  });

  it('remembers a microphone and a noise setting the user picks, and opens it again', async () => {
    open();
    await settle();
    const next = micStream('mic-c');
    h.openMicrophone.mockResolvedValue(next.stream);
    controller.setMicrophone('mic-c');
    expect(mic.track.stop).toHaveBeenCalledOnce();
    await settle();
    controller.setDenoise(false);
    await settle();
    expect(h.openMicrophone).toHaveBeenLastCalledWith({ micId: 'mic-c', denoise: false });
    expect(readUserPreferences('u1')).toMatchObject({ recordingMicId: 'mic-c', recordingDenoise: false });
  });
});

describe('the recording library', () => {
  let loaded!: () => void;
  beforeEach(() => { h.loadRecorder.mockReturnValue(new Promise<unknown>((resolve) => { loaded = () => resolve({}); })); });

  it('is loaded as the panel opens, and recording waits for it', async () => {
    open();
    expect(h.loadRecorder).toHaveBeenCalledOnce();
    await settle();
    expect(phase()).toBe('requesting');
    loaded();
    await settle();
    expect(phase()).toBe('ready');
  });

  it('says it was not loaded and lets go of the microphone', async () => {
    h.loadRecorder.mockRejectedValueOnce(new Error('chunk failed to load'));
    open();
    await settle();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'unloaded' });
    expect(mic.track.stop).toHaveBeenCalledOnce();
  });

  it('does not keep the microphone of a panel closed while it loads', async () => {
    open();
    await settle();
    session.getState().closeActivePanel();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    loaded();
    await settle();
    expect(phase()).toBe('closed');
  });

});

describe('another panel opened before anything is recorded', () => {
  it.each([
    ['requesting', async (): Promise<void> => { h.openMicrophone.mockReturnValue(new Promise(() => undefined)); open(); }],
    ['blocked', async (): Promise<void> => { h.openMicrophone.mockRejectedValue(new DOMException('no', 'NotAllowedError')); open(); await settle(); }],
    ['ready', async (): Promise<void> => { open(); await settle(); }],
    ['countdown', async (): Promise<void> => { open(); await settle(); controller.record(); }],
  ])('takes the place of a panel that is %s, and stays', async (at, reach) => {
    await reach();
    expect(phase()).toBe(at);
    session.getState().openHistoryPanel('n2');
    await settle();
    expect(phase()).toBe('closed');
    expect(session.getState()).toMatchObject({ panelKind: 'history', panelHostId: 'n2', recordingHold: 'none' });
    expect(busy()).toBe(false);
  });

  it('may be the record panel of another node', async () => {
    open();
    await settle();
    session.getState().openRecordPanel('n2');
    expect(session.getState()).toMatchObject({ panelKind: 'record', panelHostId: 'n2' });
  });
});

describe('a microphone that answers late', () => {
  it('does not start a panel that asked again since', async () => {
    let loaded!: (library: unknown) => void;
    h.loadRecorder.mockReturnValue(new Promise((resolve) => { loaded = resolve; }));
    open();
    await settle();
    h.openMicrophone.mockReturnValue(new Promise(() => undefined));
    mic.track.dispatchEvent(new Event('ended'));
    loaded({});
    await settle();
    expect(phase()).toBe('requesting');
  });

  it('is let go at once when the panel has closed', async () => {
    let answer!: (stream: MediaStream) => void;
    h.openMicrophone.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    open();
    session.getState().closeActivePanel();
    answer(mic.stream);
    await settle();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(phase()).toBe('closed');
  });

  it('is let go when the panel was closed and opened again meanwhile', async () => {
    const answers: ((stream: MediaStream) => void)[] = [];
    open();
    await settle();
    h.openMicrophone.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    controller.setDenoise(false);
    session.getState().closeActivePanel();
    session.getState().openRecordPanel('n1');
    open();
    const late = micStream();
    const current = micStream('mic-d');
    answers[0]!(late.stream);
    answers[1]!(current.stream);
    await settle();
    expect(late.track.stop).toHaveBeenCalledOnce();
    expect(current.track.stop).not.toHaveBeenCalled();
    expect(controller.store.getState().stream).toBe(current.stream);
  });
});

describe('microphones that come and go while the panel is open', () => {
  /** The browser's device events. */
  let devices: EventTarget;
  /** The microphones there are, the system's default first. */
  let list: { id: string; label: string }[];
  /** Every microphone opened, in order. */
  const opened: ReturnType<typeof micStream>[] = [];
  /** The entry Chrome keeps for the system's default, named after the microphone it is now. */
  const defaultIs = (label: string): { id: string; label: string } => ({ id: 'default', label: `Default - ${label}` });
  /**
   * The browser reports a change of its microphones.
   * @param microphones - The ones there are now.
   */
  async function change(...microphones: { id: string; label: string }[]): Promise<void> {
    list = microphones;
    devices.dispatchEvent(new Event('devicechange'));
    await settle();
  }
  /**
   * The open microphone is unplugged.
   * @param left - The ones there are after it.
   */
  async function unplug(...left: { id: string; label: string }[]): Promise<void> {
    list = left;
    opened.at(-1)!.track.dispatchEvent(new Event('ended'));
    await settle();
  }
  /** The microphone chosen, the name of the one really open, and how many are open. */
  const inUse = (): { chosen: string | null; open: string | undefined; held: number } => {
    const { recording: { micId }, stream } = controller.store.getState();
    return { chosen: micId, open: stream?.getAudioTracks()[0]?.label, held: opened.filter(({ track }) => track.stop.mock.calls.length === 0).length };
  };
  beforeEach(() => {
    devices = new EventTarget();
    vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: devices } }));
    opened.length = 0;
    list = [defaultIs('Desk')];
    h.listMicrophones.mockImplementation(async () => list);
    h.openMicrophone.mockImplementation(async ({ micId }: { micId: string | null }) => {
      const answers = list.find(({ id }) => id === micId) ?? list[0];
      if (answers === undefined) throw new DOMException('none', 'NotFoundError');
      const one = micStream(answers.id, answers.label);
      opened.push(one);
      return one.stream;
    });
  });

  it('lists one plugged in, and leaves the open one alone', async () => {
    open();
    await settle();
    await change(defaultIs('Desk'), { id: 'mic-b', label: 'Headset' });
    expect(controller.store.getState().microphones).toEqual(list);
    expect(opened).toHaveLength(1);
  });

  it('opens the new default once when the system default moves before recording, and stores no choice', async () => {
    open();
    await settle();
    await change(defaultIs('Headset'));
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Headset', held: 1 });
    expect(readUserPreferences('u1').recordingMicId).toBeNull();
    await change(defaultIs('Headset'));
    expect(opened).toHaveLength(2);
  });

  it('opens the new default when it moved while the panel was still opening', async () => {
    let loaded!: (library: unknown) => void;
    h.loadRecorder.mockReturnValueOnce(new Promise((resolve) => { loaded = resolve; }));
    open();
    await settle();
    await change(defaultIs('Headset'));
    loaded({});
    await settle();
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Headset', held: 1 });
  });

  it('ends on the last default when it moves several times at once', async () => {
    open();
    await settle();
    for (const name of ['Headset', 'Webcam', 'Desk', 'Headset']) {
      list = [defaultIs(name)];
      devices.dispatchEvent(new Event('devicechange'));
    }
    await settle();
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Headset', held: 1 });
  });

  it('keeps the microphone it records from when the system default moves', async () => {
    await record();
    await change(defaultIs('Headset'));
    expect(opened).toHaveLength(1);
    expect(phase()).toBe('recording');
  });

  it('opens the new default after a countdown it moved in was cancelled', async () => {
    open();
    await settle();
    controller.record();
    await change(defaultIs('Headset'));
    expect(opened).toHaveLength(1);
    controller.cancel();
    await settle();
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Headset', held: 1 });
  });

  it('opens a microphone again once for one new name in a browser whose two names never agree', async () => {
    h.openMicrophone.mockImplementation(async () => {
      const one = micStream('default', 'Another name');
      opened.push(one);
      return one.stream;
    });
    open();
    await settle();
    await change(defaultIs('Desk'));
    expect(phase()).toBe('ready');
    expect(opened).toHaveLength(2);
  });

  it.each([
    ['is ready', async (): Promise<void> => settle().then(() => undefined)],
    ['counts down', async (): Promise<void> => { await settle(); controller.record(); }],
  ])('opens the one that is left when the open one is unplugged while it %s', async (_name, reach) => {
    open();
    await reach();
    await unplug(defaultIs('Built-in'));
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Built-in', held: 1 });
    expect(session.getState().recordingHold).toBe('none');
    expect(busy()).toBe(false);
  });

  it('opens the one that is left when the open one is unplugged while the library loads', async () => {
    // A picked one: a default that is renamed by it is followed on its own.
    writeUserPreference('u1', { recordingMicId: 'mic-b' });
    list = [defaultIs('Desk'), { id: 'mic-b', label: 'Headset' }];
    let loaded!: (library: unknown) => void;
    h.loadRecorder.mockReturnValue(new Promise((resolve) => { loaded = resolve; }));
    open();
    await settle();
    await unplug(defaultIs('Desk'));
    loaded({});
    await settle();
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Desk', held: 1 });
  });

  it('follows a headset that is plugged in, unplugged and plugged in again', async () => {
    open();
    await settle();
    await change(defaultIs('Headset'));
    await unplug(defaultIs('Desk'));
    await change(defaultIs('Desk'));
    expect(inUse().open).toBe('Default - Desk');
    await change(defaultIs('Headset'));
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Headset', held: 1 });
  });

  it('opens the browser\'s own choice when the picked one is unplugged, and still remembers the pick', async () => {
    list = [defaultIs('Desk'), { id: 'mic-b', label: 'Headset' }];
    open();
    await settle();
    controller.setMicrophone('mic-b');
    await settle();
    expect(inUse()).toEqual({ chosen: 'mic-b', open: 'Headset', held: 1 });
    await unplug(defaultIs('Desk'));
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Desk', held: 1 });
    expect(readUserPreferences('u1').recordingMicId).toBe('mic-b');
  });

  it('takes the picked one up again once it is back, but not while recording', async () => {
    writeUserPreference('u1', { recordingMicId: 'mic-b' });
    const both = [defaultIs('Desk'), { id: 'mic-b', label: 'Headset' }];
    list = both;
    open();
    await settle();
    await unplug(defaultIs('Desk'));
    await change(...both);
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'mic-b', open: 'Headset', held: 1 });
    await unplug(defaultIs('Desk'));
    controller.record();
    await vi.advanceTimersByTimeAsync(3000);
    await change(...both);
    expect(phase()).toBe('recording');
    expect(inUse().open).toBe('Default - Desk');
  });

  it('says there is no microphone when the only one is unplugged, and opens one that is plugged in', async () => {
    open();
    await settle();
    await unplug();
    await change();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'missing' });
    await change(defaultIs('Headset'));
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'default', open: 'Default - Headset', held: 1 });
  });

  it('does not ask again by itself for a microphone the user has not allowed', async () => {
    h.openMicrophone.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    open();
    await settle();
    await change(defaultIs('Headset'));
    expect(h.openMicrophone).toHaveBeenCalledOnce();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'denied' });
  });

  it('says the microphone cannot be opened when it ends by itself twice, and tries anew each time it is asked to', async () => {
    const endsAtOnce = async (): Promise<void> => {
      for (let n = 0; n < 5 && phase() !== 'blocked'; n += 1) await unplug(defaultIs('Desk'));
    };
    open();
    await settle();
    await endsAtOnce();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'unavailable' });
    expect(opened).toHaveLength(2);
    expect(inUse().held).toBe(0);
    const again = [controller.retry, () => controller.setMicrophone('default'), () => devices.dispatchEvent(new Event('devicechange'))];
    for (const [at, ask] of again.entries()) {
      ask();
      await settle();
      await endsAtOnce();
      expect(phase()).toBe('blocked');
      expect(opened).toHaveLength(4 + 2 * at);
    }
  });

  it.each([
    ['the noise setting is changed', async (): Promise<void> => { controller.setDenoise(false); }],
    ['Record again is pressed', async (): Promise<void> => {
      controller.record();
      await vi.advanceTimersByTimeAsync(3000);
      sinks.onElapsed(5);
      controller.stop();
      await settle();
      controller.redo();
    }],
  ])('opens one that ended before once more after %s', async (_name, ask) => {
    open();
    await settle();
    await unplug(defaultIs('Desk'));
    await ask();
    await settle();
    await unplug(defaultIs('Desk'));
    expect(phase()).toBe('ready');
    expect(inUse().held).toBe(1);
  });

  it('keeps what was recorded when a microphone opened again before it goes away', async () => {
    open();
    await settle();
    await unplug(defaultIs('Desk'));
    controller.record();
    await vi.advanceTimersByTimeAsync(3000);
    sinks.onElapsed(5);
    await unplug();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'review', note: 'unplugged' });
  });

  it('opens the one picked while another is still opening', async () => {
    list = [defaultIs('Desk'), { id: 'mic-b', label: 'Headset' }];
    const answer = h.openMicrophone.getMockImplementation()!;
    let first!: () => void;
    h.openMicrophone.mockImplementationOnce((ask: unknown) => new Promise((resolve) => { first = () => resolve(answer(ask)); }));
    open();
    controller.setMicrophone('mic-b');
    await settle();
    first();
    await settle();
    expect(phase()).toBe('ready');
    expect(inUse()).toEqual({ chosen: 'mic-b', open: 'Headset', held: 1 });
    expect(readUserPreferences('u1').recordingMicId).toBe('mic-b');
  });

  it('takes a noise setting changed while the microphone is still opening', async () => {
    open();
    controller.setDenoise(false);
    await settle();
    expect(phase()).toBe('ready');
    expect(h.openMicrophone).toHaveBeenLastCalledWith({ micId: null, denoise: false });
    expect(inUse().held).toBe(1);
  });
});

/**
 * What must hold however microphones come and go (design §5): once everything has
 * answered, the one open is the user's choice while it is there and the browser's
 * default otherwise, or the panel says why there is none, and nothing else is left open.
 */
describe('any order of plugging, moving the default and picking', () => {
  const NAMES = ['Desk', 'Headset', 'Usb'];
  const steps = fc.array(fc.record({
    kind: fc.constantFrom('plug' as const, 'default' as const, 'pick' as const, 'denoise' as const, 'wait' as const),
    n: fc.nat(2),
    // Chrome says the track ended before it says the list changed; another browser may not.
    endedFirst: fc.boolean(),
    gap: fc.constantFrom(0, 5, 30),
  }), { maxLength: 12 });

  it.each([['with an entry for the default', true], ['without one', false]] as const)('ends on the microphone that should be in use, %s', async (_name, defaultEntry) => {
    await fc.assert(fc.asyncProperty(steps, fc.option(fc.nat(2), { nil: null }), fc.subarray([0, 1, 2], { maxLength: 2 }), fc.constantFrom(0, 7), fc.constantFrom(0, 11), async (acts, saved, broken, openMs, listMs) => {
      // One a failed run left open.
      session.getState().forceClosePanel();
      window.localStorage.clear();
      session = createCanvasSessionStore();
      if (saved !== null) writeUserPreference('u1', { recordingMicId: `m${saved}` });
      const devices = new EventTarget();
      vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: devices } }));
      const plugged = [true, true, true];
      const live: { n: number; track: EventTarget }[] = [];
      let [byDefault, chosen, opens, asks] = [0, saved, 0, 2];
      const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
      const listed = (): { id: string; label: string }[] => {
        const own = NAMES.map((label, n) => ({ id: `m${n}`, label })).filter((_, n) => plugged[n]);
        return defaultEntry && own.length > 0 ? [{ id: 'default', label: `Default - ${NAMES[byDefault]}` }, ...own] : own;
      };
      const end = (one: { n: number; track: EventTarget }): void => {
        const at = live.indexOf(one);
        if (at < 0) return;
        live.splice(at, 1);
        one.track.dispatchEvent(new Event('ended'));
      };
      h.listMicrophones.mockImplementation(async () => { const now = listed(); await wait(listMs); return now; });
      h.openMicrophone.mockImplementation(async ({ micId }: { micId: string | null }) => {
        opens += 1;
        await wait(openMs);
        const now = listed();
        const entry = now.find(({ id }) => id === micId) ?? now.find(({ id }) => id === (defaultEntry ? 'default' : `m${byDefault}`));
        if (entry === undefined) throw new DOMException('none', 'NotFoundError');
        const opened = micStream(entry.id, entry.label);
        const one = { n: entry.id === 'default' ? byDefault : Number(entry.id[1]), track: opened.track };
        live.push(one);
        opened.track.stop.mockImplementation(() => { live.splice(live.indexOf(one), 1); });
        // It opens and then gives nothing.
        if (broken.includes(one.n)) setTimeout(() => end(one), 20);
        return opened.stream;
      });

      open();
      for (const { kind, n, endedFirst, gap } of acts) {
        if (kind !== 'wait') asks += 1;
        if (kind === 'plug') {
          plugged[n] = !plugged[n];
          if (!plugged[byDefault]) byDefault = Math.max(plugged.indexOf(true), 0);
          const gone = (): void => { if (!plugged[n]) [...live].filter((one) => one.n === n).forEach(end); };
          if (endedFirst) gone();
          devices.dispatchEvent(new Event('devicechange'));
          if (!endedFirst) gone();
        } else if (kind === 'default' && plugged[n]) {
          byDefault = n;
          devices.dispatchEvent(new Event('devicechange'));
        } else if (kind === 'pick' && plugged[n]) {
          chosen = n;
          controller.setMicrophone(`m${n}`);
        } else if (kind === 'denoise') controller.setDenoise(endedFirst);
        await vi.advanceTimersByTimeAsync(gap);
      }
      await vi.advanceTimersByTimeAsync(500);

      const { recording: { phase: at, reason, micId }, stream } = controller.store.getState();
      const picked = chosen !== null && plugged[chosen] ? chosen : null;
      expect(opens).toBeLessThanOrEqual(3 * asks);
      if (at === 'ready') {
        expect(live).toHaveLength(1);
        // Without an entry for the default, the browser's earlier choice stays while it is there.
        if (picked !== null || defaultEntry) expect(live[0]?.n).toBe(picked ?? byDefault);
        expect(listed().find(({ id }) => id === micId)?.label).toBe(stream?.getAudioTracks()[0]?.label);
      } else {
        expect([at, live]).toEqual(['blocked', []]);
        if (reason === 'missing') expect(listed()).toEqual([]);
        else expect(broken).toContain(picked ?? (defaultEntry ? byDefault : Number(micId?.[1] ?? byDefault)));
      }
      session.getState().forceClosePanel();
      await vi.advanceTimersByTimeAsync(100);
      expect(live).toEqual([]);
    }), { numRuns: 300 });
  });
});

describe('the longest length', () => {
  it('is asked for again when the user starts a recording without it', async () => {
    h.fetchLimits.mockRejectedValueOnce(new Error('offline'));
    open();
    await settle();
    controller.record();
    await settle();
    expect(phase()).toBe('countdown');
    expect(controller.store.getState().maxSeconds).toBe(600);
  });
});

describe('a microphone that will not open', () => {
  it('can be changed for another one, which is opened at once and remembered', async () => {
    writeUserPreference('u1', { recordingMicId: 'mic-bad' });
    h.openMicrophone.mockImplementation(async ({ micId }) => {
      if (micId === 'mic-bad') throw new DOMException('no', 'NotReadableError');
      return mic.stream;
    });
    open();
    await settle();
    expect(controller.store.getState()).toMatchObject({ recording: { phase: 'blocked', reason: 'unavailable' }, microphones: [{ id: 'mic-a', label: 'Desk' }] });
    controller.setMicrophone('mic-a');
    await settle();
    expect(h.openMicrophone).toHaveBeenLastCalledWith({ micId: 'mic-a', denoise: true });
    expect(controller.store.getState().recording).toMatchObject({ phase: 'ready', reason: null });
    expect(readUserPreferences('u1').recordingMicId).toBe('mic-a');
  });
});

describe('recording', () => {
  it('counts three seconds down, holding the panel and the node from the first one', async () => {
    open();
    await settle();
    expect(session.getState().recordingHold).toBe('none');
    controller.record();
    expect(session.getState().recordingHold).toBe('starting');
    expect(useSpaceOperationsStore.getState().operations).toEqual({ s1: { n1: 1 } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(controller.store.getState().recording).toMatchObject({ phase: 'countdown', count: 1 });
    expect(h.startRecording).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(phase()).toBe('recording');
    expect(h.startRecording).toHaveBeenCalledOnce();
    expect(session.getState().recordingHold).toBe('unsaved');
  });

  it('cancels a countdown without recording anything', async () => {
    open();
    await settle();
    controller.record();
    controller.cancel();
    await vi.advanceTimersByTimeAsync(5000);
    expect(phase()).toBe('ready');
    expect(h.startRecording).not.toHaveBeenCalled();
    expect(busy()).toBe(false);
    expect(mic.track.stop).not.toHaveBeenCalled();
  });

  it('pauses, resumes and stops the recorder, then lets go of the microphone', async () => {
    await record();
    controller.pause();
    controller.resume();
    expect(recording.pause).toHaveBeenCalledOnce();
    expect(recording.resume).toHaveBeenCalledOnce();
    controller.stop();
    await settle();
    expect(recording.stop).toHaveBeenCalledOnce();
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(controller.store.getState()).toMatchObject({ stream: null, take: TAKE, url: 'blob:take', recording: { phase: 'review' } });
  });

  it.each([
    ['the longest recording is reached', 'limit', (): void => sinks.onElapsed(600)],
    ['the microphone is unplugged', 'unplugged', (): void => { mic.track.dispatchEvent(new Event('ended')); }],
  ])('stops by itself when %s and keeps what was recorded', async (_name, note, happen) => {
    await record();
    happen();
    await settle();
    expect(controller.store.getState()).toMatchObject({ take: TAKE, recording: { phase: 'review', note } });
    expect(mic.track.stop).toHaveBeenCalledOnce();
  });

  it.each([
    ['cannot start', (): void => { h.startRecording.mockImplementation(() => { throw new Error('no worklet'); }); }, undefined],
    ['starts and gives nothing', (): void => undefined, (): void => sinks.onBroken()],
  ])('says the microphone cannot be opened when the recorder %s', async (_name, before, after) => {
    before();
    open();
    await settle();
    controller.record();
    await vi.advanceTimersByTimeAsync(3000);
    after?.();
    await settle();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'unavailable' });
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(busy()).toBe(false);
  });

  it('says so too when what was recorded turns out empty', async () => {
    h.wavTake.mockResolvedValue({ ...TAKE, duration: 0 });
    open();
    await settle();
    controller.record();
    await vi.advanceTimersByTimeAsync(3000);
    controller.stop();
    await settle();
    expect(controller.store.getState().recording).toMatchObject({ phase: 'blocked', reason: 'unavailable' });
  });

  it('keeps a recording whose recorder fails part way', async () => {
    await record();
    sinks.onBroken();
    await settle();
    expect(controller.store.getState()).toMatchObject({ take: TAKE, recording: { phase: 'review' } });
  });

  it('opens the microphone again to record again, and drops the last take', async () => {
    await record();
    controller.stop();
    await settle();
    controller.redo();
    await settle();
    expect(phase()).toBe('ready');
    expect(controller.store.getState()).toMatchObject({ take: null, url: null });
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:take');
    expect(h.openMicrophone).toHaveBeenCalledTimes(2);
  });

  it('drops a file made after Record again was pressed', async () => {
    let made!: (take: typeof TAKE) => void;
    h.wavTake.mockReturnValueOnce(new Promise((resolve) => { made = resolve; }));
    await record();
    controller.stop();
    await settle();
    controller.redo();
    await settle();
    controller.record();
    await vi.advanceTimersByTimeAsync(3000);
    sinks.onElapsed(5);
    h.wavTake.mockReturnValueOnce(new Promise(() => undefined));
    controller.stop();
    made(TAKE);
    await settle();
    expect(controller.store.getState()).toMatchObject({ take: null, recording: { phase: 'review' } });
  });

  it('starts a second countdown from three', async () => {
    open();
    await settle();
    controller.record();
    await vi.advanceTimersByTimeAsync(1500);
    controller.cancel();
    controller.record();
    await vi.advanceTimersByTimeAsync(2500);
    expect(controller.store.getState().recording).toMatchObject({ phase: 'countdown', count: 1 });
  });

  it.each([
    ['discards it', (): void => { session.getState().closeActivePanel(); session.getState().discardRecording(); }],
    ['loses the node or the right to edit', (): void => session.getState().forceClosePanel()],
  ])('lets go of everything when the user %s', async (_name, leave) => {
    await record();
    leave();
    await settle();
    expect(phase()).toBe('closed');
    expect(mic.track.stop).toHaveBeenCalledOnce();
    expect(recording.stop).toHaveBeenCalledOnce();
    expect(controller.store.getState().take).toBeNull();
    expect(busy()).toBe(false);
    expect(session.getState().recordingHold).toBe('none');
  });
});

describe('using the recording', () => {
  /** Record, stop and press Use. */
  async function use(): Promise<void> {
    await record();
    controller.stop();
    await settle();
    controller.use();
  }

  it('uploads it into the node and closes the panel once it is on its way', async () => {
    let sent!: () => void;
    h.upload.mockReturnValue(new Promise<void>((resolve) => { sent = resolve; }));
    await use();
    expect(h.upload).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1', spaceId: 's1', nodeId: 'n1' }, TAKE.file, { modality: 'audio', onUnkept: expect.any(Function) });
    expect(session.getState().recordingHold).toBe('using');
    sent();
    await settle();
    expect(session.getState().panelKind).toBeNull();
    expect(busy()).toBe(false);
  });

  it('returns to listening, the recording kept, when the upload was refused for good', async () => {
    h.upload.mockImplementation(async (_target, _file, options: { onUnkept: () => void }) => { options.onUnkept(); });
    await use();
    await settle();
    expect(controller.store.getState()).toMatchObject({ take: TAKE, url: 'blob:take', recording: { phase: 'review' } });
    expect(session.getState().panelKind).toBe('record');
  });

  it('returns to listening when the node is locked by then', async () => {
    h.upload.mockReturnValue(undefined);
    await use();
    expect(phase()).toBe('review');
    expect(session.getState().recordingHold).toBe('unsaved');
  });

  it('leaves another panel alone when the node went while it was uploading', async () => {
    let sent!: () => void;
    h.upload.mockReturnValue(new Promise<void>((resolve) => { sent = resolve; }));
    await use();
    session.getState().forceClosePanel();
    session.getState().openHistoryPanel('n2');
    sent();
    await settle();
    expect(session.getState().panelKind).toBe('history');
  });
});
