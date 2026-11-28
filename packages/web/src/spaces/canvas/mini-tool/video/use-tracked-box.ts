// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The box following a tracked object on the presented frame (inner#1306 execution design §10.3 overlay paragraph), read from
 * the completed tracking analysis's RLE: a JSON array with each range frame's COCO counts, null where a frame has no mask.
 */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { httpRequest } from '@breatic/shared';
import type { MiniToolAnalysisRecord, VideoPlanGrid } from '@breatic/shared/mini-tools';
import { frameIndexOfMediaTime } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import { trackedBox, type TrackedBox } from '@web/spaces/canvas/mini-tool/video/tracked-box';

const countsSchema = z.array(z.string().nullable());

/**
 * Read one stored RLE.
 * @param url - Its address.
 * @param signal - Aborts the read.
 * @returns Each frame's counts.
 * @throws {Error} When the read fails or the file is not an RLE.
 */
async function fetchCounts(url: string, signal: AbortSignal): Promise<(string | null)[]> {
  const response = await httpRequest(url, { credentials: 'omit' }, { replaySafe: true, signal });
  if (!response.ok) throw new Error(`The tracked RLE answered ${response.status}`);
  return countsSchema.parse(await response.json());
}

/** The tracked box on a presented media time, null when nothing is tracked on that frame or the time is unknown. */
export type TrackedBoxAt = (presentedTime: number | null) => TrackedBox | null;

/**
 * The tracked box on any presented frame: the RLE is read and the masks laid out once, and each frame's box is decoded once,
 * so a caller reading the live clock every animation frame (`useShownTime`) re-renders only itself.
 * @param record - The tracking analysis made for the current selection, if any.
 * @param grid - The selected version's grid.
 * @param range - The erase range in grid frames.
 * @returns The box per presented time, stable while its inputs are; null until there is a completed tracking to read.
 * @throws {never} Never.
 */
export function useTrackedBox(record: MiniToolAnalysisRecord | undefined, grid: VideoPlanGrid | null, range: { start: number; end: number } | null): TrackedBoxAt | null {
  const result = record?.status === 'completed' && record.result?.kind === 'tracked_mask' ? record.result : null;
  const url = result?.artifactRefs[0]?.canonicalURL ?? null;
  const counts = useQuery({ queryKey: ['tracked-mask-rle', url], queryFn: ({ signal }) => fetchCounts(url!, signal), enabled: url !== null, staleTime: Infinity }).data;
  const start = range?.start ?? null;
  return React.useMemo(() => {
    if (result === null || counts === undefined || grid === null || start === null) return null;
    const size = { width: result.width, height: result.height };
    const masks = counts.map((frame) => frame === null ? null : { size: [size.height, size.width] as const, counts: frame });
    const decoded = new Map<number, TrackedBox | null>();
    return (presentedTime) => {
      if (presentedTime === null) return null;
      const frame = frameIndexOfMediaTime(presentedTime, grid);
      if (!decoded.has(frame)) {
        let box: TrackedBox | null;
        try {
          box = trackedBox(masks, { startFrame: start, frameCount: result.frameCount }, frame, size);
        } catch {
          // A mask that does not decode at the result's size draws no box; the selection stays visible.
          box = null;
        }
        decoded.set(frame, box);
      }
      return decoded.get(frame) ?? null;
    };
  }, [result, counts, grid, start]);
}
