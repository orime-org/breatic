// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening the microphone and running the recording library
 * (inner#1697 design §5): what is asked of the browser, what each refusal
 * means to the user, and a recorder that never starts.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const lib = vi.hoisted(() => ({ made: [] as { options: unknown; timeslice?: number; target: EventTarget; calls: string[] }[], connects: 0 }));
vi.mock('extendable-media-recorder-wav-encoder', () => ({
  connect: async () => {
    lib.connects += 1;
    return {};
  },
}));
vi.mock('extendable-media-recorder', () => ({
  register: async () => undefined,
  MediaRecorder: class extends EventTarget {
    entry: { options: unknown; timeslice?: number; target: EventTarget; calls: string[] };

    constructor(_stream: MediaStream, options: unknown) {
      super();
      this.entry = { options, target: this, calls: [] };
      lib.made.push(this.entry);
    }

    start(timeslice: number): void { this.entry.timeslice = timeslice; }

    pause(): void { this.entry.calls.push('pause'); }

    resume(): void { this.entry.calls.push('resume'); }

    stop(): void { this.entry.calls.push('stop'); }
  },
}));

import { loadRecorder, micFailureOf, openMicrophone, RECORDER_SILENT_MS, startRecording } from '@web/spaces/canvas/record/recorder';

const getUserMedia = vi.fn();
const STREAM = {} as MediaStream;

/**
 * A chunk as the recorder hands it over.
 * @param header - Whether it opens the file.
 * @param bytes - How many bytes of samples it carries.
 * @returns The chunk.
 */
function chunk(header: boolean, bytes: number): Blob {
  const head = new DataView(new ArrayBuffer(44));
  head.setUint32(28, 16000, true);
  return new Blob([...(header ? [head.buffer] : []), new Uint8Array(bytes)]);
}

/**
 * Hand a chunk to the newest recorder.
 * @param data - The chunk.
 */
function arrive(data: Blob): void {
  lib.made.at(-1)!.target.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
}

beforeEach(() => {
  lib.made.length = 0;
  getUserMedia.mockReset().mockResolvedValue(STREAM);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
});
afterEach(() => vi.useRealTimers());

describe('openMicrophone', () => {
  it('asks for one channel, the chosen microphone and no other, and noise reduction as switched', async () => {
    await expect(openMicrophone({ micId: 'mic-a', denoise: true })).resolves.toBe(STREAM);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { deviceId: { exact: 'mic-a' }, channelCount: { ideal: 1 }, noiseSuppression: true, echoCancellation: true, autoGainControl: true } });
    await openMicrophone({ micId: null, denoise: false });
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { channelCount: { ideal: 1 }, noiseSuppression: false, echoCancellation: false, autoGainControl: false } });
  });

  it('leaves the choice to the browser when the chosen microphone is no longer there', async () => {
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'OverconstrainedError' }));
    await expect(openMicrophone({ micId: 'mic-gone', denoise: true })).resolves.toBe(STREAM);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { channelCount: { ideal: 1 }, noiseSuppression: true, echoCancellation: true, autoGainControl: true } });
  });

  it.each(['NotReadableError', 'NotAllowedError'])('opens no other microphone in the place of one refused with %s', async (name) => {
    getUserMedia.mockRejectedValue(new DOMException('no', name));
    await expect(openMicrophone({ micId: 'mic-a', denoise: true })).rejects.toMatchObject({ name });
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('rejects where the page may not use microphones at all', async () => {
    vi.stubGlobal('navigator', {});
    await expect(openMicrophone({ micId: null, denoise: true }).catch(micFailureOf)).resolves.toBe('unavailable');
  });
});

describe('micFailureOf', () => {
  it.each([['NotAllowedError', 'denied'], ['NotFoundError', 'missing'], ['NotReadableError', 'unavailable'], ['AbortError', 'unavailable']])('reads %s as %s', (name, reason) => {
    expect(micFailureOf(new DOMException('no', name))).toBe(reason);
  });

  it('reads anything else as a microphone that cannot be opened', () => {
    expect(micFailureOf(new TypeError('x'))).toBe('unavailable');
    expect(micFailureOf(undefined)).toBe('unavailable');
  });
});

describe('loadRecorder', () => {
  it('loads the library once', async () => {
    await loadRecorder();
    await loadRecorder();
    expect(lib.connects).toBe(1);
  });
});

describe('startRecording', () => {
  let library: Awaited<ReturnType<typeof loadRecorder>>;
  beforeAll(async () => { library = await loadRecorder(); });

  it('records wav and reports the length of what has been recorded', async () => {
    const onElapsed = vi.fn();
    startRecording(library, STREAM, { onElapsed, onBroken: vi.fn() });
    expect(lib.made[0]).toMatchObject({ options: { mimeType: 'audio/wav' }, timeslice: 250 });
    arrive(chunk(true, 4000));
    arrive(chunk(false, 4000));
    await vi.waitFor(() => expect(onElapsed.mock.calls.flat()).toEqual([0.25, 0.5]));
  });

  it('hands over every chunk, the last one included, once it has stopped', async () => {
    const recording = startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    const [first, last] = [chunk(true, 10), chunk(false, 6)];
    arrive(first);
    const stopped = recording.stop();
    arrive(last);
    lib.made[0]!.target.dispatchEvent(new Event('stop'));
    await expect(stopped).resolves.toEqual([first, last]);
    expect(lib.made[0]!.calls).toEqual(['stop']);
  });

  it('waits for the last of a recording whose recorder stopped by itself', async () => {
    const recording = startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    const [first, last] = [chunk(true, 10), chunk(false, 6)];
    arrive(first);
    Object.assign(lib.made[0]!.target, { state: 'inactive' });
    const answered = vi.fn();
    const stopped = recording.stop();
    void stopped.then(answered);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(answered).not.toHaveBeenCalled();
    arrive(last);
    lib.made[0]!.target.dispatchEvent(new Event('stop'));
    await expect(stopped).resolves.toEqual([first, last]);
  });

  it('hands over at once what a recorder that had already finished gave', async () => {
    vi.useFakeTimers();
    const recording = startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    const only = chunk(true, 10);
    arrive(only);
    lib.made[0]!.target.dispatchEvent(new Event('stop'));
    await expect(recording.stop()).resolves.toEqual([only]);
  });

  it('is not broken once something has arrived', () => {
    vi.useFakeTimers();
    const onBroken = vi.fn();
    startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken });
    arrive(chunk(true, 10));
    vi.advanceTimersByTime(RECORDER_SILENT_MS * 2);
    expect(onBroken).not.toHaveBeenCalled();
  });

  it('pauses and resumes the recorder', () => {
    const recording = startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    recording.pause();
    recording.resume();
    expect(lib.made[0]!.calls).toEqual(['pause', 'resume']);
  });

  it('says it is broken when nothing arrives, though not while paused', () => {
    vi.useFakeTimers();
    const onBroken = vi.fn();
    const recording = startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken });
    recording.pause();
    vi.advanceTimersByTime(RECORDER_SILENT_MS * 2);
    expect(onBroken).not.toHaveBeenCalled();
    recording.resume();
    vi.advanceTimersByTime(RECORDER_SILENT_MS);
    expect(onBroken).toHaveBeenCalledOnce();
  });

  it('does not wait for ever to stop a recorder that never started', async () => {
    vi.useFakeTimers();
    const recording = startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    const stopped = recording.stop();
    vi.advanceTimersByTime(RECORDER_SILENT_MS);
    await expect(stopped).resolves.toEqual([]);
  });

  it('is broken at once when the recorder reports an error', () => {
    const onBroken = vi.fn();
    startRecording(library, STREAM, { onElapsed: vi.fn(), onBroken });
    lib.made[0]!.target.dispatchEvent(new Event('error'));
    expect(onBroken).toHaveBeenCalledOnce();
  });
});
