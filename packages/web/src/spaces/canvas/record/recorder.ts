// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The microphone and the recorder a recording into an audio node runs on
 * (inner#1697 design §5). Browsers record only compressed formats themselves;
 * extendable-media-recorder writes wav, which every model that takes audio
 * reads.
 */

import type { MicFailure } from '@web/spaces/canvas/record/recording-machine';
import { wavByteRate } from '@web/spaces/canvas/record/wav-take';

/** How often the recorder hands over what it has, which is how often the time shown moves on. */
const TIMESLICE_MS = 250;

/**
 * How long a recorder may give nothing before it is taken as not running. The
 * library reports a worklet or an encoder that failed to start through no
 * event at all, and its `stop` then never answers.
 */
export const RECORDER_SILENT_MS = 3000;

/** The bytes before the first sample. */
const HEADER_BYTES = 44;

/** A microphone the user can pick. */
export interface Microphone {
  id: string;
  label: string;
}

/** A recorder at work. */
export interface ActiveRecording {
  pause: () => void;
  resume: () => void;
  /** Stop, and hand over everything recorded. */
  stop: () => Promise<Blob[]>;
}

/** What a recorder reports while it runs. */
export interface RecordingSinks {
  /** The seconds recorded so far. */
  onElapsed: (seconds: number) => void;
  /** The recorder never started, or failed while running. */
  onBroken: () => void;
}

/**
 * Open a microphone, asking the user to allow it where that was not settled.
 * @param ask - What to open.
 * @param ask.micId - The microphone, used when it is there; null for the browser's own choice.
 * @param ask.denoise - Whether the browser cleans up a voice: noise, echo and level.
 * @returns The open stream.
 * @throws {DOMException} When the browser refuses, finds none or cannot open it.
 * @throws {TypeError} When the page may not use microphones at all.
 */
export async function openMicrophone({ micId, denoise }: { micId: string | null; denoise: boolean }): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(micId !== null && { deviceId: { ideal: micId } }),
      channelCount: { ideal: 1 },
      noiseSuppression: denoise,
      echoCancellation: denoise,
      autoGainControl: denoise,
    },
  });
}

/**
 * What a refusal to open the microphone means to the user.
 * @param err - What `openMicrophone` threw.
 * @returns The reason.
 */
export function micFailureOf(err: unknown): MicFailure {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'denied';
  return name === 'NotFoundError' ? 'missing' : 'unavailable';
}

/**
 * The microphones there are, which the browser names only once one is allowed.
 * @returns The microphones.
 */
export async function listMicrophones(): Promise<Microphone[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === 'audioinput' && device.deviceId !== '').map((device) => ({ id: device.deviceId, label: device.label }));
}

type RecorderLibrary = typeof import('extendable-media-recorder');

let library: Promise<RecorderLibrary> | null = null;

/**
 * Load the recording library with its wav encoder, once for the page. A load
 * that failed is forgotten, so the next recording tries again.
 * @returns The library.
 */
function loadLibrary(): Promise<RecorderLibrary> {
  library ??= (async (): Promise<RecorderLibrary> => {
    const [recorder, encoder] = await Promise.all([import('extendable-media-recorder'), import('extendable-media-recorder-wav-encoder')]);
    await recorder.register(await encoder.connect());
    return recorder;
  })().catch((err: unknown) => {
    library = null;
    throw err;
  });
  return library;
}

/**
 * Start recording a microphone.
 * @param stream - The open microphone.
 * @param sinks - What hears how it goes.
 * @returns The recorder.
 * @throws {Error} When the library cannot be loaded or refuses the stream.
 */
export async function startRecording(stream: MediaStream, sinks: RecordingSinks): Promise<ActiveRecording> {
  const { MediaRecorder } = await loadLibrary();
  const recorder = new MediaRecorder(stream, { mimeType: 'audio/wav' });
  const chunks: Blob[] = [];
  let bytes = 0;
  let byteRate: Promise<number> | null = null;
  let silence: ReturnType<typeof setTimeout> | undefined;

  /** Take the recorder as broken unless something arrives in time. */
  const watch = (): void => {
    if (chunks.length === 0) silence = setTimeout(sinks.onBroken, RECORDER_SILENT_MS);
  };

  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size === 0) return;
    clearTimeout(silence);
    chunks.push(event.data);
    bytes += event.data.size;
    const dataBytes = bytes - HEADER_BYTES;
    byteRate ??= wavByteRate(event.data);
    void byteRate.then((rate) => sinks.onElapsed(dataBytes / rate));
  });
  recorder.addEventListener('error', sinks.onBroken);
  recorder.start(TIMESLICE_MS);
  watch();

  return {
    pause: () => {
      clearTimeout(silence);
      recorder.pause();
    },
    resume: () => {
      recorder.resume();
      watch();
    },
    stop: () =>
      new Promise((resolve) => {
        clearTimeout(silence);
        const giveUp = setTimeout(() => resolve(chunks), RECORDER_SILENT_MS);
        recorder.addEventListener('stop', () => {
          clearTimeout(giveUp);
          resolve(chunks);
        });
        // One that stopped by itself has handed over what it had.
        if (recorder.state === 'inactive') resolve(chunks);
        else recorder.stop();
      }),
  };
}
