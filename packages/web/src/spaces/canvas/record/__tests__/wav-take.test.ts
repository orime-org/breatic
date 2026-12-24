// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Turning the recorder's chunks into the file the user hears and uploads
 * (inner#1697 design §5): the header the recorder streams claims about 4 GB,
 * so its two lengths are written over with the real ones.
 */

import { AUDIO_PEAK_MAX, isUploadableMediaType } from '@breatic/shared';
import { describe, expect, it } from 'vitest';

import { wavByteRate, wavTake } from '@web/spaces/canvas/record/wav-take';

const RATE = 8000;

/**
 * Chunks as the recorder hands them over: a streaming header on the first, then 16-bit mono samples.
 * @param samples - The samples of every chunk.
 * @returns The chunks.
 */
function chunksOf(samples: readonly number[][]): Blob[] {
  const header = new DataView(new ArrayBuffer(44));
  const text = (at: number, value: string): void => [...value].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  header.setUint32(4, 0xffffffff, true);
  text(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, RATE, true);
  header.setUint32(28, RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  text(36, 'data');
  header.setUint32(40, 0xffffffff - 36, true);
  return samples.map((part, i) => new Blob([...(i === 0 ? [header.buffer] : []), Int16Array.from(part)], { type: 'audio/wav' }));
}

describe('wavTake', () => {
  it('writes the real lengths into the header and leaves the samples as they are', async () => {
    const take = await wavTake(chunksOf([[1, 2, 3, 4], [5, 6]]), 'take.wav');
    const bytes = await take.file.arrayBuffer();
    const view = new DataView(bytes);
    expect(bytes.byteLength).toBe(44 + 12);
    expect(view.getUint32(4, true)).toBe(48);
    expect(view.getUint32(40, true)).toBe(12);
    expect([...new Int16Array(bytes, 44)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('is a wav file under the given name that uploads take', async () => {
    const { file } = await wavTake(chunksOf([[1, 2]]), 'take.wav');
    expect(file.name).toBe('take.wav');
    expect(file.type).toBe('audio/wav');
    expect(isUploadableMediaType(file.type)).toBe(true);
  });

  it('reads its length off the samples', async () => {
    const take = await wavTake(chunksOf([Array.from({ length: RATE / 2 }, () => 0), Array.from({ length: RATE }, () => 0)]), 'a.wav');
    expect(take.duration).toBe(1.5);
  });

  it('draws the loudest sample of each slice, scaled as a peaks file is', async () => {
    const loudAtEnd = [...Array.from({ length: 4000 }, () => 0), ...Array.from({ length: 4000 }, (_, i) => (i % 2 === 0 ? -32768 : 100))];
    const { peaks } = await wavTake(chunksOf([loudAtEnd]), 'a.wav');
    expect(peaks[0]).toBe(0);
    expect(peaks.at(-1)).toBe(AUDIO_PEAK_MAX);
    expect(Math.max(...peaks)).toBeLessThanOrEqual(AUDIO_PEAK_MAX);
  });

  it('is empty when the recorder handed over nothing but a header', async () => {
    expect((await wavTake(chunksOf([[]]), 'a.wav')).duration).toBe(0);
    expect((await wavTake([], 'a.wav')).duration).toBe(0);
  });
});

describe('wavByteRate', () => {
  it('reads how many bytes a second takes from the first chunk', async () => {
    expect(await wavByteRate(chunksOf([[1]])[0]!)).toBe(RATE * 2);
  });
});
