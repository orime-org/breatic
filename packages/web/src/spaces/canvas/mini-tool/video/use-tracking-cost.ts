// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The tracking cost beside "Track selection" (canvas design §4 erase row): before tracking, the server's quote of the
 * tracking the press would start, anchored on the presented frame as the press anchors it; once the current selection's
 * tracking is billed, what it used. When the quote says the model step runs on the payer's own key, the estimate names the
 * key and shows the credits the video processing takes beside it (inner#2048 execution design §12.6).
 */
import * as React from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { newId } from '@breatic/shared';
import { canonicalMiniToolValue, type MiniToolAnalysisRecord, type MiniToolAnalysisRequest, type MiniToolPresentationRef, type VideoPlanGrid, type VideoToolDraftById } from '@breatic/shared/mini-tools';
import { miniToolAnalysesApi } from '@web/data/api/mini-tool-analyses';
import { ownKeyCredit, useKeyPlan } from '@web/features/byok/byok-query';
import { useTranslation } from '@web/i18n/use-translation';
import { formatCreditAmount } from '@web/lib/format-credit-amount';
import { useDebounce } from '@web/lib/use-debounce';
import { frameIndexOfMediaTime } from '@web/spaces/canvas/video-presentation/frame-grid-time';

/** Where the tracking would run and on what. */
export interface TrackingCostFacts {
  projectId: string;
  spaceId: string;
  nodeId: string;
  /** The erase draft, null for any other tool. */
  draft: VideoToolDraftById['video.erase'] | null;
  /** The selected version's grid, null while unusable. */
  grid: VideoPlanGrid | null;
  presentationRef: MiniToolPresentationRef | undefined;
  presentedTime: number | null;
  /** The completed tracking of the current selection, if any. */
  tracking: MiniToolAnalysisRecord | undefined;
  debounceMs: number;
}

/** What the controls show beside Track selection. */
export interface TrackingCost {
  /** The estimate's credit figure, or on the payer's key the key's short name. */
  estimate?: string;
  /** On the payer's key, the sentence shown on hover. */
  estimateDetail?: string;
  /** On the payer's key, the credits the video processing takes as well. */
  estimateAlso?: string;
  /** What a billed tracking used. */
  actual?: string;
}

/**
 * The estimate before tracking and the actual use after it.
 * @param facts - The press's facts.
 * @returns The texts the controls show.
 * @throws {never} Never.
 */
export function useTrackingCost(facts: TrackingCostFacts): TrackingCost {
  const t = useTranslation();
  const { projectId, spaceId, nodeId, draft, grid, presentationRef, tracking, presentedTime: time } = facts;
  const [runId] = React.useState(newId);
  const body = React.useMemo((): MiniToolAnalysisRequest | null => {
    if (draft === null || grid === null || presentationRef === undefined || time === null) return null;
    const { range, region, trackingPrompt } = draft.params;
    if (region.box === null && region.points.length === 0) return null;
    return { analysisRunId: runId, projectId, spaceId, hostNodeId: nodeId, draftId: draft.draftId, revision: draft.revision, source: draft.source, presentationRef,
      kind: 'tracked_mask', params: { range, anchor: { frameIndex: frameIndexOfMediaTime(time, grid) }, region, trackingPrompt } };
  }, [draft, grid, presentationRef, time, runId, projectId, spaceId, nodeId]);
  // The run id is new per panel; the quote follows everything else the request says, once it has held still (the route is
  // rate limited), and the last estimate stays on screen meanwhile.
  const pending = React.useMemo(() => body === null ? null : { key: canonicalMiniToolValue({ ...body, analysisRunId: null }), body }, [body]);
  const settled = useDebounce(pending, facts.debounceMs);
  const quote = useQuery({ queryKey: ['mini-tool-analysis-quote', settled?.key ?? null], queryFn: () => miniToolAnalysesApi.quote(settled!.body),
    enabled: settled !== null && tracking === undefined, placeholderData: keepPreviousData, retry: false });
  const shown = quote.data === undefined || body === null || tracking !== undefined ? null : quote.data;
  // Whose key it is matters only once the quote says a key pays.
  const payer = useKeyPlan(shown?.ownKey === true ? projectId : undefined).data?.payer ?? 'self';
  const key = shown?.ownKey === true ? ownKeyCredit(payer, t, 'processing', formatCreditAmount(shown.credits)) : null;
  const used = tracking?.usage.flatMap((entry) => typeof entry.credits === 'number' ? [entry.credits] : []) ?? [];
  return {
    // A tracked selection shows no estimate; its use appears once its charge commits.
    ...(shown === null ? {} : key === null ? { estimate: formatCreditAmount(shown.credits) } : { estimate: key.text, estimateDetail: key.detail, estimateAlso: key.also }),
    ...(used.length === 0 ? {} : { actual: formatCreditAmount(used.reduce((sum, credits) => sum + credits, 0)) }),
  };
}
