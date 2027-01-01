// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { newId } from '@breatic/shared';
import { fitTransitions, videoToolSourceRefSchema, type MiniToolAnalysisRecord, type MiniToolAnalysisResult, type MiniToolPresentationRef, type VideoClipRates, type VideoPlanGrid, type VideoToolDialogueRow, type VideoToolDraft, type VideoToolDraftById, type VideoToolId, type VideoToolSourceRef, type VideoToolTimelineClip } from '@breatic/shared/mini-tools';
import { latestMiniToolAnalysis } from '@web/data/api/mini-tool-analyses';
import type { MiniToolDraft } from '@web/stores/canvas-session';
import { rectParamOf } from '@web/spaces/canvas/crop/NodeCropLayer';

/**
 * Creates a complete tool draft bound to the current registered source and, when given, the selected version its frame
 * numbers belong to (frames-split §7.13).
 * @throws {never} Never.
 * @param toolId - The selected supported video tool.
 * @param source - The registered source and its authoritative media information.
 * @param presentationRef - The selected version's ref.
 * @param frameCount - The selected version's grid frame count, which an erase range and the current video's transitions clip
 *   start as; one frame while unknown.
 * @param span - A segment retake's opening span (inner#2262), the whole grid when absent.
 * @param span.start - Its first grid frame.
 * @param span.end - The grid frame after its last.
 * @returns The current value derived from these inputs.
 */
export function createVideoToolDraft<K extends VideoToolId>(toolId: K, source: VideoToolSourceRef, presentationRef?: MiniToolPresentationRef, frameCount = 1,
  span?: { start: number; end: number }): VideoToolDraftById[K] {
  const draftId = newId();
  const shared = { version: 1 as const, draftId, revision: draftId, source, inputs: [] };
  const common = { ...shared, ...(presentationRef === undefined ? {} : { presentationRef: structuredClone(presentationRef) }) };
  // A transitions draft opens with the current video as its one clip input, its ref keyed by that input (frames-split §7.13).
  const sourceInputId = newId();
  const drafts: VideoToolDraftById = {
    'video.expand': { ...common, params: { frame: { x: 0, y: 0, width: 1, height: 1 }, ratio: 'free', prompt: '' } },
    'video.erase': { ...common, params: { range: { start: 0, end: frameCount }, anchor: { frameIndex: 0 }, region: { box: null, points: [] }, trackingPrompt: '' } },
    'video.retake': { ...common, params: { range: span ?? { start: 0, end: frameCount }, prompt: '' } },
    'video.lip-sync': { ...common, params: { anchor: { frameIndex: 0 }, dialogues: [{ dialogueId: newId(), personId: null, analysisRunId: null, audioInputId: null, startTime: 0 }], syncMode: 'cut_off' } },
    'video.remove-bg': { ...common, params: {} },
    'video.transitions': { ...shared, inputs: [{ inputId: sourceInputId, url: source.canonicalURL, mediaInfo: source.mediaInfo, sourceNodeId: source.nodeId }],
      ...(presentationRef === undefined ? {} : { presentationRef: { [sourceInputId]: structuredClone(presentationRef.source) } }),
      params: { clips: [{ clipId: newId(), inputId: sourceInputId, in: 0, out: frameCount, transition: { kind: 'cut', duration: 0 } }] } },
    'video.extract-frames': { ...common, params: { mode: 'current', frameIndex: 0 } },
    'video.split': { ...common, params: { cuts: [] } },
  };
  return drafts[toolId];
}

/**
 * Whether a draft is as its tool opened it. Its revision is its own id until the user changes something in it.
 * @param draft - The draft.
 * @returns True while the user has changed nothing.
 * @throws {never} Never.
 */
export function isOpeningDraft(draft: VideoToolDraft): boolean {
  return draft.revision === draft.draftId;
}

/**
 * The source a draft names: the node's content with its media facts.
 * @param nodeId - The video node.
 * @param data - The node's data, which says what is not otherwise known.
 * @param known - The facts read from the stored video or its selected version.
 * @returns The source, or null while the node holds no video or a fact is missing.
 * @throws {never} Never.
 */
export function videoToolSourceOf(nodeId: string, data: Record<string, unknown>, known: { [K in keyof VideoToolSourceRef['mediaInfo']]?: VideoToolSourceRef['mediaInfo'][K] | null }): VideoToolSourceRef | null {
  const parsed = videoToolSourceRefSchema.safeParse({ nodeId, canonicalURL: data.content, mediaInfo: {
    width: known.width ?? data.width,
    height: known.height ?? data.height,
    duration: known.duration ?? data.duration,
    mimeType: known.mimeType ?? data.mimeType,
  } });
  return parsed.success ? parsed.data : null;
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

/**
 * The input a transitions draft opens with, the current video; any other input is the one picked into the slot.
 * @param draft - The transitions draft.
 * @returns The current video's input id, undefined for a draft without one.
 * @throws {never} Never.
 */
export function transitionHostInputId(draft: VideoToolDraftById['video.transitions']): string | undefined {
  return draft.inputs.find((input) => input.url === draft.source.canonicalURL && input.sourceNodeId === draft.source.nodeId)?.inputId;
}

/**
 * Each clip input's grid rate, while every clip's grid is known.
 * @param clips - The clips.
 * @param grids - The grids by input id.
 * @returns The rates, or null.
 * @throws {never} Never.
 */
export function ratesOf(clips: readonly VideoToolTimelineClip[], grids: ReadonlyMap<string, VideoPlanGrid>): VideoClipRates | null {
  return clips.every((clip) => grids.has(clip.inputId)) ? Object.fromEntries(clips.map((clip) => [clip.inputId, grids.get(clip.inputId)!.fps])) : null;
}

/**
 * The clips with every transition that no longer fits their grids made a Cut, through the shared `fitTransitions` that the
 * pick path, Apply to updated video and admission all use (frames-split §5.4, one check for the panel and admission); when a
 * clip's grid is unknown or the clips cannot be measured, no junction can be judged, so every clip becomes a Cut.
 * @param clips - The ordered clips.
 * @param grids - Each input's grid by input id.
 * @returns The fitted clips.
 * @throws {never} Never: an unmeasurable sequence becomes all Cuts.
 */
export function fitToGrids(clips: readonly VideoToolTimelineClip[], grids: ReadonlyMap<string, VideoPlanGrid>): VideoToolTimelineClip[] {
  const rates = ratesOf(clips, grids);
  if (rates !== null) {
    try { return fitTransitions(clips, rates); } catch { /* An unmeasurable sequence falls through to all Cuts. */ }
  }
  return clips.map((clip) => ({ ...clip, transition: { kind: 'cut' as const, duration: 0 } }));
}

/**
 * The people of the newest identification, which the panel and the node show; while a newer one runs, after it failed, was
 * cancelled or once its artifacts are gone there are none, even if an older one found people (demo lip-sync-controls.tsx
 * redetectPatch).
 * @param records - The draft's analysis records.
 * @returns The newest identification's result, or undefined.
 * @throws {never} Never.
 */
export function currentPeopleResult(records: readonly MiniToolAnalysisRecord[]): Extract<MiniToolAnalysisResult, { kind: 'people' }> | undefined {
  const latest = latestMiniToolAnalysis(records.filter((record) => record.kind === 'people'));
  return latest?.status === 'completed' && !latest.artifactUnavailable && latest.result?.kind === 'people' ? latest.result : undefined;
}

/**
 * Clears person identities while retaining each row's audio and start time (execution design §9.1).
 * @param rows - Every dialogue row in display order.
 * @returns The rows without people.
 * @throws {never} Never.
 */
export function resetDialoguePeople(rows: readonly VideoToolDialogueRow[]): VideoToolDialogueRow[] {
  return rows.map((row) => ({ ...row, personId: null, analysisRunId: null }));
}

/**
 * Whether binding a person to a row would take the run past its people limit (canvas design §4 lip-sync row): the run
 * takes every distinct person the other rows hold, plus this one.
 * @param rows - Every dialogue row.
 * @param dialogueId - The row being bound.
 * @param personId - The person to bind.
 * @param maxPeople - The people limit, absent while unknown.
 * @returns True when it would.
 * @throws {never} Never.
 */
export function overPeopleLimit(rows: readonly VideoToolDialogueRow[], dialogueId: string, personId: string, maxPeople: number | undefined): boolean {
  return maxPeople !== undefined && new Set([...rows.filter((row) => row.dialogueId !== dialogueId && row.personId !== null).map((row) => row.personId), personId]).size > maxPeople;
}

/**
 * Applies a row edit by its stable identity.
 * @param rows - Every dialogue row in display order.
 * @param id - The edited row.
 * @param partial - Only the fields this edit changes.
 * @returns The rows with that one edited.
 * @throws {never} Never.
 */
export function editDialogue(rows: readonly VideoToolDialogueRow[], id: string, partial: Partial<VideoToolDialogueRow>): VideoToolDialogueRow[] {
  return rows.map((row) => row.dialogueId === id ? { ...row, ...partial, dialogueId: row.dialogueId } : row);
}
