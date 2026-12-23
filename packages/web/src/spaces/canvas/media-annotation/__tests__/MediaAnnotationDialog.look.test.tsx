// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2222 visual review: what the dialog shows for a held tool, the draw controls, the open note's row, the strip's
 * times, a range on a video and on a sound, and a sound with no waveform file yet.
 */
import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { setLocale, t } from '@breatic/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { usersApi } from '@web/data/api/users';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { MediaAnnotationDialog } from '@web/spaces/canvas/media-annotation/MediaAnnotationDialog';
import { expectNamesCut, pulledApart } from '@web/test-utils/__tests__/one-piece';
import { directionAt, turnPageRightToLeft } from '@web/test-utils/right-to-left';

vi.mock('@breatic/shared', async (importOriginal) =>
  (await import('@web/test-utils/right-to-left')).withPageDirection(await importOriginal()));

const { VIDEO, SOUND } = vi.hoisted(() => ({ VIDEO: 'https://assets.example.test/clip.mp4', SOUND: 'https://assets.example.test/take.wav' }));
const held = vi.hoisted(() => ({ threads: [] as unknown[], band: [] as Array<{ sizeBytes?: number }> }));

vi.mock('@web/data/yjs/manager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/yjs/manager')>()),
  getDoc: () => new Y.Doc(),
}));
const STORE = vi.hoisted(() => ({}));
vi.mock('@web/spaces/canvas/media-annotation/media-annotation-store', () => ({ useMediaAnnotationStore: () => STORE }));
vi.mock('@web/spaces/document/use-threads', () => ({ useThreads: () => held.threads }));
const PRESENTATION = vi.hoisted(() => ({ source: { presentation: { display: { fps: { numerator: 25, denominator: 1 }, frameCount: 250 } } }, failure: null, query: { data: undefined } }));
vi.mock('@web/spaces/canvas/video-presentation/use-resolved-video-presentation', () => ({ useResolvedVideoPresentation: () => PRESENTATION }));
vi.mock('@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer', async () => {
  const ReactModule = await import('react');
  return {
    PresentedMediaPlayer: ReactModule.forwardRef(function Stub(_props: unknown, ref: React.Ref<unknown>) {
      ReactModule.useImperativeHandle(ref, () => ({ read: () => ({ time: 0, playing: false, muted: false, volume: 1 }), play: vi.fn(), pause: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), apply: vi.fn() }), []);
      return null;
    }),
  };
});
vi.mock('@web/spaces/canvas/mini-tool/AudioBandWaveform', () => ({
  AudioBandWaveform: (props: { sizeBytes?: number }) => {
    held.band.push(props);
    return null;
  },
}));

/**
 * A thread on the media.
 * @param id - Its id.
 * @param media - The media it is on.
 * @param words - What it says.
 * @param time - Its time, or null.
 * @param pin - Its pin, or null.
 * @returns The thread.
 */
function thread(id: string, media: string, words: string, time: { start: number; end: number } | null, pin: { x: number; y: number } | null): unknown {
  return {
    id, resolved: false, createdAt: new Date(0), updatedAt: new Date(0), deletedAt: undefined, reactions: [],
    metadata: { mediaAnchor: { media, time, frame: pin === null || time === null ? null : 50, pin, marks: [] } },
    comments: [{ id: `${id}-c`, userId: 'u1', createdAt: new Date(0), updatedAt: new Date(0), reactions: [], metadata: {}, body: [{ type: 'paragraph', content: words }] }],
  };
}

/**
 * Open the dialog on a node.
 * @param node - The node.
 */
function open(node: CanvasNodeView): void {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}><TooltipProvider><MediaAnnotationDialog projectId='p1' spaceId='s1' node={node} myRole='editor' viewerId='u1' readOnly={false} onClose={() => undefined} /></TooltipProvider></QueryClientProvider>);
}

const video = { id: 'v1', type: 'video', data: { content: VIDEO, duration: 10, width: 640, height: 360, name: 'clip' } } as unknown as CanvasNodeView;
const STILL = 'https://assets.example.test/still.png';
const picture = { id: 'i1', type: 'image', data: { content: STILL, width: 640, height: 360, name: 'still' } } as unknown as CanvasNodeView;
const sound = { id: 'a1', type: 'audio', data: { content: SOUND, duration: 10, size: 48_000, name: 'take' } } as unknown as CanvasNodeView;

afterEach(() => {
  held.band = [];
  vi.clearAllMocks();
});

describe('MediaAnnotationDialog on a video', () => {
  const threads = [thread('t1', VIDEO, 'logo is late', { start: 2, end: 2 }, { x: 0.5, y: 0.5 }), thread('t2', VIDEO, 'cut this part', { start: 3, end: 6 }, null)];

  it('marks the held tool and gives the pin tool an icon like the draw tool', () => {
    held.threads = threads;
    open(video);
    const pin = screen.getByTestId('media-annotation-tool-pin');
    const draw = screen.getByTestId('media-annotation-tool-draw');
    expect(pin.querySelector('svg')).not.toBeNull();
    expect(draw.querySelector('svg')).not.toBeNull();
    for (const tool of [pin, draw]) expect(tool.className).toContain('aria-pressed:bg-accent-strong');
  });

  it('lays the draw controls in the tool row, so the picture keeps its size', () => {
    held.threads = [];
    open(picture);
    fireEvent.click(screen.getByTestId('media-annotation-tool-draw'));
    const row = screen.getByTestId('media-annotation-tool-row');
    expect(within(row).getByTestId('media-annotation-tool-pin')).toBeTruthy();
    expect(within(row).getByTestId('mini-tool-mark-arrow')).toBeTruthy();
    expect(row.querySelector('[data-testid^=mini-tool-mark-ink-]')).not.toBeNull();
    expect(within(row).getByTestId('mini-tool-mark-size')).toBeTruthy();
    expect(row.className).toContain('h-9');
  });

  it('wraps a note to two lines, and leaves the open note\'s words to its card', () => {
    held.threads = threads;
    open(video);
    const first = screen.getByTestId('media-annotation-item-t1');
    expect(first.className).toContain('whitespace-normal');
    fireEvent.click(first);
    expect(within(screen.getByTestId('media-annotation-item-t1')).queryByText('logo is late')).toBeNull();
    expect(within(screen.getByTestId('media-annotation-card')).getByText('logo is late')).toBeTruthy();
    expect(within(screen.getByTestId('media-annotation-item-t2')).getByText('cut this part')).toBeTruthy();
  });

  it('writes the strip\'s times as the list does', () => {
    held.threads = threads;
    open(video);
    const times = screen.getByTestId('video-playback-times');
    expect(times.textContent).toContain('0:10.00');
    expect(times.textContent).not.toMatch(/\d s/);
  });

  it('draws a range over the filmstrip as a bar above it, not a wash on the frames', () => {
    held.threads = threads;
    open(video);
    expect(within(screen.getByTestId('video-playback-marks')).getByTestId('media-annotation-range-t2')).toBeTruthy();
    expect(within(screen.getByTestId('video-playback-track')).queryByTestId('media-annotation-band-t2')).toBeNull();
  });
});

describe('the dialog\'s title (inner#2466)', () => {
  it.each(['en', 'ar'])('cuts the node\'s name at its own end and keeps its words whole in %s', (locale) => {
    setLocale(locale);
    held.threads = [];
    open(video);
    const title = screen.getByRole('heading', { name: t('canvas.mediaAnnotation.title', { name: 'clip' }) });
    expectNamesCut(title.parentElement!, ['clip']);
  });
});

describe('MediaAnnotationDialog on a sound', () => {
  it('keeps the band on the sound\'s strip, says how to mark a range, and lets the waveform fall back to decoding', () => {
    held.threads = [thread('s1', SOUND, 'too fast here', { start: 3, end: 6 }, null)];
    open(sound);
    expect(within(screen.getByTestId('video-playback-track')).getByTestId('media-annotation-band-s1')).toBeTruthy();
    expect(screen.getByTestId('media-annotation-audio-hint').textContent).not.toBe('');
    expect(held.band.at(-1)?.sizeBytes).toBe(48_000);
  });
});

// Pins and drawn marks are placed by their share of the picture, from its left edge.
describe('MediaAnnotationDialog on a right-to-left page', () => {
  it('keeps the picture\'s pins and marks left to right, and the list with the page', () => {
    turnPageRightToLeft();
    held.threads = [thread('t1', STILL, 'logo is late', null, { x: 0.25, y: 0.5 })];
    open(picture);
    const still = document.querySelector('img')!;
    Object.defineProperties(still, { naturalWidth: { value: 640 }, naturalHeight: { value: 360 } });
    fireEvent.load(still);
    expect({
      pin: directionAt(screen.getByTestId('media-annotation-pin-t1')),
      list: directionAt(screen.getByTestId('media-annotation-item-t1')),
    }).toEqual({ pin: 'ltr', list: 'rtl' });
  });
});

// In Arabic a Latin name beside a count tore the count from its word: the 3 on the far right, the name in the middle.
describe('the line under a note of who wrote it, its replies and its pin (inner#2466)', () => {
  /**
   * Show a note by Anna Lee with three replies and a pin.
   * @returns The line under it.
   */
  async function facts(): Promise<HTMLElement> {
    vi.spyOn(usersApi, 'getByIds').mockResolvedValue([{ id: 'u1', name: 'Anna Lee', email: 'anna@example.com' }]);
    const one = thread('t1', VIDEO, 'logo is late', { start: 2, end: 2 }, { x: 0.5, y: 0.5 }) as { comments: object[] };
    held.threads = [{ ...one, comments: ['a', 'b', 'c', 'd'].map((id) => ({ ...one.comments[0], id })) }];
    open(video);
    return (await within(screen.getByTestId('media-annotation-item-t1')).findByText(/Anna Lee/)).closest<HTMLElement>('.truncate')!;
  }

  it('keeps each in one piece in Arabic', async () => {
    setLocale('ar');
    expect(pulledApart(await facts(), ['Anna Lee', t('canvas.mediaAnnotation.replies', { count: 3 }), t('canvas.mediaAnnotation.hasPin')])).toEqual([]);
  });

  it('is a plain line in English, cut at the end of its own words', async () => {
    const line = await facts();
    expect(line.textContent).toBe('Anna Lee · 3 replies · Pinned');
    expect(line).toHaveAttribute('dir', 'auto');
  });
});
