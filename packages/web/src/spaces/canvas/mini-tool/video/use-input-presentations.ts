// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQueries } from '@tanstack/react-query';
import * as React from 'react';

import { originalVideoTiming, type MiniToolPresentationRef, type OriginalVideoTiming, type VideoPlanGrid } from '@breatic/shared/mini-tools';

import type { VideoTimelineFormat } from '@web/spaces/canvas/mini-tool/video/VideoTimelinePreview';
import { deriveVideoToolPanelState, type VideoToolPanelState } from '@web/spaces/canvas/video-presentation/use-canvas-video-bindings';
import { videoPresentationQuery } from '@web/spaces/canvas/video-presentation/video-presentation-query';

type ToolInputRef = MiniToolPresentationRef['source'];

/** Each picked transitions input's selected version read, by source URL. */
export interface InputPresentations {
  grids: ReadonlyMap<string, VideoPlanGrid>;
  refs: ReadonlyMap<string, ToolInputRef>;
  states: ReadonlyMap<string, VideoToolPanelState>;
  formats: ReadonlyMap<string, VideoTimelineFormat>;
  /** Each input's preparation failure code, where it has one (inner#2261). */
  failures: ReadonlyMap<string, string>;
  /** Each presented input's picture length and own frame rate, as container tools read it (inner#2261). */
  timings: ReadonlyMap<string, OriginalVideoTiming>;
}

/**
 * The data and status of each query, structurally shared by React Query so an unchanged read keeps its identity.
 * @param results - The query results.
 * @returns Their data and status.
 * @throws {never} Never.
 */
function readsOf<T>(results: readonly { data: T | undefined; status: 'pending' | 'success' | 'error' }[]): { data: T | undefined; status: 'pending' | 'success' | 'error' }[] {
  return results.map((result) => ({ data: result.data, status: result.status }));
}

/**
 * Each picked transitions input's selected version (frames-split §7.12 last paragraph, §7.13): every clip reads its grid off
 * the version its own source presents, the request names that version as the clip input's ref, and each input's panel
 * state is derived from the same read. No surface shows a picked input, so the version it would show is the selected one.
 * @param projectId - The Project.
 * @param urls - The picked inputs' source URLs.
 * @param repairing - The URLs whose Retry is still waiting.
 * @returns The grids, refs, panel states, display formats, failure codes and timings read so far, by URL.
 * @throws {never} Never.
 */
export function useInputPresentations(projectId: string, urls: readonly string[], repairing: ReadonlySet<string>): InputPresentations {
  const responses = useQueries({ queries: urls.map((url) => videoPresentationQuery({ projectId, canonicalURL: url, active: true })), combine: readsOf });
  return React.useMemo(() => {
    const grids = new Map<string, VideoPlanGrid>(); const refs = new Map<string, ToolInputRef>(); const states = new Map<string, VideoToolPanelState>();
    const formats = new Map<string, VideoTimelineFormat>(); const failures = new Map<string, string>(); const timings = new Map<string, OriginalVideoTiming>();
    urls.forEach((url, at) => {
      const read = responses[at];
      const response = read?.data;
      const selected = response?.presentation ?? null;
      if (selected !== null) {
        grids.set(url, { fps: selected.display.fps, frameCount: selected.display.frameCount });
        refs.set(url, { toolInputId: selected.toolInputId, planSha256: selected.planSha256 });
        formats.set(url, { width: selected.display.width, height: selected.display.height, transparent: selected.playback.kind === 'alpha-packed' });
        timings.set(url, originalVideoTiming(selected.display, selected.toolSource.videoFrames));
      }
      const failure = response?.preparation?.failure ?? null;
      if (failure !== null) failures.set(url, failure);
      states.set(url, deriveVideoToolPanelState({ sourceURL: url, presentationStatus: response !== undefined ? 'ready' : read?.status === 'error' ? 'failed' : 'loading', response,
        resourceVersionId: selected?.versionId ?? null, toolInputId: selected?.toolInputId ?? null, retrying: repairing.has(url) }));
    });
    return { grids, refs, states, formats, failures, timings };
  }, [urls, responses, repairing]);
}
