// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The file a recording becomes (inner#1697 design §5). The recorder writes
 * its header before it knows the length, so the header's two lengths are
 * written over with the real ones: without them a player shows hours, and a
 * decoder that trusts them refuses the file.
 */

import { AUDIO_PEAK_COUNT, AUDIO_PEAK_MAX } from '@breatic/shared';

/** The recorder's header: `RIFF`, one 16-byte `fmt ` chunk, then `data`. */
export const HEADER_BYTES = 44;
/** Where the header keeps the bytes a second of sound takes. */
const BYTE_RATE_AT = 28;
const FULL_SCALE = 32768;

/** A finished recording. */
export interface RecordingTake {
  file: File;
  /** Its length in seconds; 0 when nothing was recorded. */
  duration: number;
  /** The loudest sample of each stretch, on the scale of a peaks file. */
  peaks: number[];
}

/**
 * The bytes a second of the recording takes.
 * @param first - The recorder's first chunk, which starts with the header.
 * @returns The bytes.
 */
export async function wavByteRate(first: Blob): Promise<number> {
  return new DataView(await first.slice(0, HEADER_BYTES).arrayBuffer()).getUint32(BYTE_RATE_AT, true);
}

/**
 * The loudest sample of each of up to {@link AUDIO_PEAK_COUNT} equal stretches.
 * @param samples - The 16-bit samples.
 * @returns The peaks, 0 to {@link AUDIO_PEAK_MAX}.
 */
function peaksOf(samples: Int16Array): number[] {
  const count = Math.min(AUDIO_PEAK_COUNT, samples.length);
  return Array.from({ length: count }, (_, i) => {
    let loudest = 0;
    const end = Math.floor(((i + 1) * samples.length) / count);
    for (let at = Math.floor((i * samples.length) / count); at < end; at += 1) loudest = Math.max(loudest, Math.abs(samples[at] ?? 0));
    return Math.min(AUDIO_PEAK_MAX, Math.ceil((loudest / FULL_SCALE) * AUDIO_PEAK_MAX));
  });
}

/**
 * Turn the recorder's chunks into the file the user hears and uploads.
 * @param chunks - The chunks, in order.
 * @param name - The file's name.
 * @returns The file, its length and its peaks.
 */
export async function wavTake(chunks: readonly Blob[], name: string): Promise<RecordingTake> {
  const bytes = await new Blob([...chunks]).arrayBuffer();
  const type = 'audio/wav';
  const dataBytes = bytes.byteLength - HEADER_BYTES;
  if (dataBytes < 2) return { file: new File([], name, { type }), duration: 0, peaks: [] };
  const header = new DataView(bytes, 0, HEADER_BYTES);
  header.setUint32(4, bytes.byteLength - 8, true);
  header.setUint32(40, dataBytes, true);
  return {
    file: new File([bytes], name, { type }),
    duration: dataBytes / header.getUint32(BYTE_RATE_AT, true),
    peaks: peaksOf(new Int16Array(bytes, HEADER_BYTES, Math.floor(dataBytes / 2))),
  };
}
