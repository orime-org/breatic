// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { newId } from '@breatic/shared';
import type { MiniToolAnalysisRecord, MiniToolPresentationRef, VideoToolDraftById, VideoToolId, VideoToolSourceRef } from '@breatic/shared/mini-tools';
import type { MiniToolDraft } from '@web/stores/canvas-session';
import { rectParamOf } from '@web/spaces/canvas/crop/NodeCropLayer';

/**
 * Creates a complete tool draft bound to the current registered source and, when given, the selected version its frame
 * numbers belong to (frames-split §7.13).
 * @throws {never} Never.
 * @param toolId - The selected supported video tool.
 * @param source - The registered source and its authoritative media information.
 * @param presentationRef - The selected version's ref.
 * @param frameCount - The selected version's grid frame count, which an erase range starts as; one frame while unknown.
 * @returns The current value derived from these inputs.
 */
export function createVideoToolDraft<K extends VideoToolId>(toolId: K, source: VideoToolSourceRef, presentationRef?: MiniToolPresentationRef, frameCount = 1): VideoToolDraftById[K] {
  const common = { version: 1 as const, draftId: newId(), revision: newId(), source, inputs: [], ...(presentationRef === undefined ? {} : { presentationRef: structuredClone(presentationRef) }) };
  const drafts: VideoToolDraftById = {
    'video.expand': { ...common, params: { frame: { x: 0, y: 0, width: 1, height: 1 }, ratio: 'free', prompt: '' } },
    'video.erase': { ...common, params: { range: { start: 0, end: frameCount }, anchor: { frameIndex: 0 }, region: { box: null, points: [] }, trackingPrompt: '' } },
    'video.remove-bg': { ...common, params: {} },
    'video.extract-frames': { ...common, params: { mode: 'current', frameIndex: 0 } },
    'video.split': { ...common, params: { cuts: [] } },
  };
  return drafts[toolId];
}

/** What the erase panel says about tracking (canvas design §4 erase row). */
export type EraseTrackingStatus = 'tracked' | 'stale' | 'ready' | 'draw';

/**
 * Whether the draft's tracking applies to its current selection, applied to an earlier one, or was never made, in which
 * case a drawn selection asks to be tracked; a cleared selection asks to draw again, as the demo's reset does. A failed or
 * cancelled tracking is no tracking.
 * @param state - What the panel knows.
 * @param state.selected - The draft has a selection.
 * @param state.matched - A completed tracking matches the current selection.
 * @param state.judged - The draft's records have been judged against the current selection.
 * @param state.records - The draft's tracking records.
 * @returns The status to show.
 * @throws {never} Never.
 */
export function eraseTrackingStatus(state: { selected: boolean; matched: boolean; judged: boolean; records: readonly Pick<MiniToolAnalysisRecord, 'kind' | 'status' | 'artifactUnavailable'>[] }): EraseTrackingStatus {
  if (state.matched) return 'tracked';
  if (!state.selected) return 'draw';
  return state.judged && state.records.some((record) => record.kind === 'tracked_mask' && record.status === 'completed' && !record.artifactUnavailable) ? 'stale' : 'ready';
}

/**
 * Whether the node player's control bar slides away under the tool open on the node: the bar covers the bottom of the
 * picture, where a crop frame or an erase selection is drawn; the erase panel carries its own playback strip.
 * @param draft - The mini-tool draft open on the node, or null.
 * @returns True for a crop frame or the erase selection.
 * @throws {never} Never.
 */
export function hidesVideoControls(draft: MiniToolDraft | null): boolean {
  return draft !== null && (draft.toolId === 'video.erase' || rectParamOf(draft) !== undefined);
}
