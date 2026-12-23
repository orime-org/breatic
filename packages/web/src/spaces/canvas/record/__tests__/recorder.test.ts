// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Opening the microphone and running the recording library
 * (inner#1697 design §5): what is asked of the browser, what each refusal
 * means to the user, and a recorder that never starts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lib = vi.hoisted(() => ({ made: [] as { options: unknown; timeslice?: number; target: EventTarget; calls: string[] }[], connects: 0, failConnect: false }));
vi.mock('extendable-media-recorder-wav-encoder', () => ({
  connect: async () => {
    lib.connects += 1;
    if (lib.failConnect) throw new Error('chunk failed to load');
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

import { micFailureOf, openMicrophone, RECORDER_SILENT_MS, startRecording } from '@web/spaces/canvas/record/recorder';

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
  it('asks for one channel, the chosen microphone if it is still there, and noise reduction as switched', async () => {
    await expect(openMicrophone({ micId: 'mic-a', denoise: true })).resolves.toBe(STREAM);
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { deviceId: { ideal: 'mic-a' }, channelCount: { ideal: 1 }, noiseSuppression: true, echoCancellation: true, autoGainControl: true } });
    await openMicrophone({ micId: null, denoise: false });
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { channelCount: { ideal: 1 }, noiseSuppression: false, echoCancellation: false, autoGainControl: false } });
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

describe('startRecording', () => {
  it('records wav and reports the length of what has been recorded', async () => {
    const onElapsed = vi.fn();
    await startRecording(STREAM, { onElapsed, onBroken: vi.fn() });
    expect(lib.made[0]).toMatchObject({ options: { mimeType: 'audio/wav' }, timeslice: 250 });
    arrive(chunk(true, 4000));
    arrive(chunk(false, 4000));
    await vi.waitFor(() => expect(onElapsed.mock.calls.flat()).toEqual([0.25, 0.5]));
  });

  it('hands over every chunk, the last one included, once it has stopped', async () => {
    const recording = await startRecording(STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    const [first, last] = [chunk(true, 10), chunk(false, 6)];
    arrive(first);
    const stopped = recording.stop();
    arrive(last);
    lib.made[0]!.target.dispatchEvent(new Event('stop'));
    await expect(stopped).resolves.toEqual([first, last]);
    expect(lib.made[0]!.calls).toEqual(['stop']);
  });

  it('pauses and resumes the recorder', async () => {
    const recording = await startRecording(STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    recording.pause();
    recording.resume();
    expect(lib.made[0]!.calls).toEqual(['pause', 'resume']);
  });

  it('says it is broken when nothing arrives, though not while paused', async () => {
    vi.useFakeTimers();
    const onBroken = vi.fn();
    const recording = await startRecording(STREAM, { onElapsed: vi.fn(), onBroken });
    recording.pause();
    vi.advanceTimersByTime(RECORDER_SILENT_MS * 2);
    expect(onBroken).not.toHaveBeenCalled();
    recording.resume();
    vi.advanceTimersByTime(RECORDER_SILENT_MS);
    expect(onBroken).toHaveBeenCalledOnce();
  });

  it('does not wait for ever to stop a recorder that never started', async () => {
    vi.useFakeTimers();
    const recording = await startRecording(STREAM, { onElapsed: vi.fn(), onBroken: vi.fn() });
    const stopped = recording.stop();
    vi.advanceTimersByTime(RECORDER_SILENT_MS);
    await expect(stopped).resolves.toEqual([]);
  });

  it('is broken at once when the recorder reports an error', async () => {
    const onBroken = vi.fn();
    await startRecording(STREAM, { onElapsed: vi.fn(), onBroken });
    lib.made[0]!.target.dispatchEvent(new Event('error'));
    expect(onBroken).toHaveBeenCalledOnce();
  });

  it('loads the library once, and again after a load that failed', async () => {
    vi.resetModules();
    const fresh = await import('@web/spaces/canvas/record/recorder');
    lib.connects = 0;
    lib.failConnect = true;
    const sinks = { onElapsed: vi.fn(), onBroken: vi.fn() };
    await expect(fresh.startRecording(STREAM, sinks)).rejects.toThrow('chunk failed to load');
    lib.failConnect = false;
    await fresh.startRecording(STREAM, sinks);
    await fresh.startRecording(STREAM, sinks);
    expect(lib.connects).toBe(2);
  });
});
