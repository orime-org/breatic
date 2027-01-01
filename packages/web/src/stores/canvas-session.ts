// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One canvas's session: the node-anchored panel it has open, the pick or note
 * tool that owns its next click and its open note boxes (inner#1235 §5.2). Local UI only, never Yjs.
 *
 * Every open Space tab that has been on screen keeps its canvas mounted,
 * hidden while another tab is shown, so several canvases live at once and each keeps its own session: a panel open on one
 * canvas is still open when the user comes back to it, and nothing one
 * canvas does reaches another. Everything inside a canvas reaches its store
 * by the canvas's Space id (`useCanvasSession` in `canvas-context.tsx`), and so
 * does the chrome outside it (the left menu reads the active Space's).
 */

import { t, type NodeType, type PoseScene } from '@breatic/shared';
import { castDraft } from 'immer';

import { defaultParamsOf, miniToolById, type MiniToolSlotValue } from '@breatic/shared/mini-tools';

import {
  EMPTY_DRAWING,
  redone,
  undone,
  withStep,
  type DrawingDraft,
  type DrawStep,
  type DrawTool,
  type MaskDisplayColor,
} from '@web/stores/drawing-draft';
import { EMPTY_EXPAND, type ExpandDraft, type ExpandView } from '@web/stores/expand-draft';
import { immer } from 'zustand/middleware/immer';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { toast } from '@web/lib/toast';
import type { DraftState, DraftTarget } from '@web/stores/annotation-draft';

import { createSpaceRegistry } from '@web/stores/space-registry';

/**
 * The box one sticky has open, and which of its entries it belongs to.
 *
 * Kept here rather than inside the node that draws it because the canvas runs
 * with `onlyRenderVisibleElements`: panning a sticky off screen unmounts its
 * DOM, and a draft held in that component went with it -- measured on a real
 * board, two screens away and back left the box closed and half a reply gone,
 * with nothing said about it. The node is still in the document the whole
 * time, so what the user is writing has to outlive the element as well.
 */
export interface OpenAnnotationDraft {
  readonly draft: DraftState;
  readonly target: DraftTarget;
}

/**
 * What a canvas node-pick session wires when the user clicks a node:
 *   - `reference` — an i2i source edge (clicked → target) feeding the reference
 *     rail (a connection IS a reference).
 *   - `firstFrame` — COPIES the clicked image node's asset URL into a video
 *     node's `firstFrameUrl` (#1896), the image-to-video first frame: a
 *     pick-time snapshot with NO relationship to the source node, then the
 *     session auto-exits (single slot, unlike the continuous reference pick).
 *   - `endFrame` — the same, into `endFrameUrl` (#1904): where the first-last
 *     frame mode ends. Independent of the first frame in every way — either
 *     one can be picked or replaced at any time, and only execute asks for
 *     both (user 2026-08-10).
 *   - `characterImage` — the same, into `characterImageUrl` (#1918): one
 *     picture of a person, for both modes that animate one — the figure
 *     image animation drives, and the portrait the talking head speaks with
 *     (#1935). Its own slot rather than the first frame's, though both travel
 *     as `image`, because a pick survives a mode switch and these two mean
 *     different things.
 *   - `drivingVideo` — the same, into `drivingVideo` (#1918), but from a
 *     VIDEO node: the performance whose motion is transferred onto the
 *     character. The first SLOT pick that takes something other than an image
 *     (`reference` has always taken any node the edge rules allow), so
 *     it copies the node's poster alongside the asset — the toolbar shows a
 *     pick with an `<img>` and a video URL would paint nothing.
 *   - `drivingAudio` — the same, into `drivingAudio` (#1935), but from an
 *     AUDIO node: the track the talking head's lips follow. Stored in the
 *     same one-field shape as `drivingVideo` for the same reason, though an
 *     audio node has no poster to copy, so the toolbar keeps showing the
 *     slot's icon.
 *   - `sourceVideo` / `leftAudio` / `rightAudio` — the same, into their own
 *     fields (#2156): the clip a lipsync model redoes, and the two speakers'
 *     tracks of a two-person talking head.
 *   - `refAudio` — the same, into `refAudio` (#1960 PR2), also from an AUDIO
 *     node: the voice a cloning model speaks the new lines in. Its own slot
 *     rather than `drivingAudio`'s, though both travel as `audio`, because
 *     the two are picked on different panels for different jobs and a pick
 *     survives a mode switch.
 *   - `sourceRecording` — the same, into its own slot (inner#2478): the
 *     recording a model changes the voice of.
 *   - `musicSong` / `coverSong` / `musicMelody` / `musicVocal` — more of the
 *     same into their own slots (#1960, #2156), all from AUDIO nodes: the
 *     track a new song is written after, a song to cover, a melody, a
 *     singing voice. One per role because the vendor reads each under its own
 *     name and a user may give any combination of them.
 *   - `soundVideo` / `moodImage` — the picture a sound or a score follows,
 *     from a VIDEO node, and the picture music takes its mood from, from an
 *     IMAGE node (#2156).
 *   - `replaceContent` — the node whose content is replaced; the click names
 *     the node of the same kind whose content it takes (inner#2329).
 */
export type PickPurpose =
  | 'reference'
  | 'firstFrame'
  | 'endFrame'
  | 'characterImage'
  | 'drivingVideo'
  | 'drivingAudio'
  | 'sourceVideo'
  | 'leftAudio'
  | 'rightAudio'
  | 'refAudio'
  | 'sourceRecording'
  | 'musicSong'
  | 'coverSong'
  | 'musicMelody'
  | 'musicVocal'
  | 'soundVideo'
  | 'moodImage'
  | 'style'
  | 'replaceContent'
  | 'miniToolSlot';

/**
 * An in-progress "pick a node from the canvas" session. Only one is active at a
 * time — the SAME interaction (click a node, continuous until Exit, locate,
 * dim non-candidates) with two completion targets discriminated by `purpose`.
 * One source of truth, never a second parallel field per purpose.
 */
export interface PickSession {
  /** The generative node the pick feeds (the pick target). */
  nodeId: string;
  /** What clicking a node wires — a reference edge, or a copied source. */
  purpose: PickPurpose;
  /**
   * How many files the slot being filled holds, for a slot holding several
   * (inner#826): the pick keeps going until the slot is full or the user
   * exits. Absent for every one-file slot, whose pick ends on the first click.
   */
  capacity?: number;
  /** The mini-tool slot a `miniToolSlot` pick fills (inner#888 §7.3). */
  slotKey?: string;
}

/**
 * The open mini-tool panel's draft (inner#888 §7.1). It lives and dies with
 * the panel: what the tool runs with is a snapshot of it taken on Execute.
 */
export interface MiniToolDraft {
  readonly toolId: string;
  /** The source node's content when the panel opened, to tell when it changed. */
  readonly sourceContent: string;
  readonly prompt: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly slots: Readonly<Record<string, MiniToolSlotValue | readonly MiniToolSlotValue[]>>;
  /**
   * The source's own pixel size as the crop box read it off the shown
   * element, null until it has (inner#888 §7.4.1). The crop converts between
   * the box and source pixels with it, the same size the export crops in.
   */
  readonly sourceSize: { readonly width: number; readonly height: number } | null;
  /** What the user has drawn; null on a tool without a drawing (inner#1302 §6.1). */
  readonly drawing: DrawingDraft | null;
  /** The expand frame and its ratio; null on a tool that does not expand (inner#1303 §6.3). */
  readonly expand: ExpandDraft | null;
  /**
   * Run was pressed and what it makes in the browser (a browser tool's file,
   * or a drawing tool's images and their upload) is being made. Only the run
   * of this opening writes it; the layer, the panel and undo read it.
   */
  readonly exporting: boolean;
  /** Compare is held in an adjust's panel, so the node shows its own picture (inner#1615). */
  readonly comparing: boolean;
}

/** One canvas's session state and its writers. */
export interface CanvasSessionState {
  /**
   * Whether the annotation tool is armed: the left menu's comment button was
   * pressed and the next canvas click says where the note goes (#1881 §6.4).
   *
   * A flag rather than a mailbox, because nothing travels — the canvas needs
   * to know the tool is up, and the click it is waiting for carries the only
   * payload there is. Nothing reaches Yjs until the note's first words do.
   */
  placingAnnotation: boolean;
  /**
   * The box each sticky has open, by node id. Empty is the ordinary case.
   * @see OpenAnnotationDraft
   */
  annotationDrafts: Record<string, OpenAnnotationDraft>;
  /**
   * Per-user node panel host: the node id whose bottom-anchored panel (Generate,
   * reset-empty-image, or node-history) is open for THIS user, or null. Local UI
   * only (never Yjs) — one collaborator opening a panel must not open it for
   * others. These panels share one host + one lifecycle and are mutually
   * exclusive (only one is ever open); `panelKind` picks which body renders. The
   * panel's collaborative content (Generate's prompt / model / params /
   * references) lives on the node itself.
   */
  panelHostId: string | null;
  /**
   * Which panel is open on `panelHostId` (null when no panel is open). A single
   * host + kind is the correct abstraction for N mutually-exclusive node-
   * anchored panels — cheaper and inherently exclusive versus parallel states.
   */
  panelKind:
    | 'generate'
    | 'generateVideo'
    | 'generateAudio'
    | 'resetEmpty'
    | 'pose'
    | 'history'
    | 'tasks'
    | 'annotation'
    | 'miniTool'
    | 'transcribe'
    | 'understand'
    | 'record'
    | null;
  /** The figures being posed in the pose panel (inner#1827); null whenever another panel or none is open. */
  pose: PoseDraft | null;
  /** The open mini-tool panel's draft; null whenever another panel or none is open. */
  miniTool: MiniToolDraft | null;
  /**
   * The history entry a task row's View asked the history panel to find;
   * null whenever the history panel is not open, or was opened without one.
   */
  historyFocus: string | null;
  /**
   * Which of a node's task lists the open list is showing (#186 §7.1): one
   * state, or the running tasks that wait for a free slot (inner#1968);
   * null whenever the task list is not the open panel.
   *
   * The list answers one state at a time, so which one was asked for belongs
   * beside the host rather than inside the panel: the counts column outside
   * the node reads it to show which of its buttons is pressed.
   */
  taskPanelStatus: 'running' | 'waiting' | 'done' | 'failed' | 'expired' | null;
  /**
   * Which opening of a panel this is. Every opener takes a new number, so what
   * belongs to one opening ends with it: the prompt editor built for it, and a
   * mini-tool press's exporting flag and the selection it makes once built.
   */
  panelSession: number;
  /**
   * The in-progress canvas node-pick session, or null.
   * When set, the canvas is in pick mode for `pickSession.nodeId`: clicking
   * another node wires the pick per `pickSession.purpose`, staying in the
   * session (continuous select) until Exit. Local UI only (never Yjs).
   */
  pickSession: PickSession | null;
  /**
   * The nodes a Replace is running for, once per replacement in flight (inner#2329): from the click on the
   * source until the replacement settles. Local UI only (never Yjs).
   */
  replacingNodeIds: string[];
  /** A replacement of this node has started. */
  startReplacing: (nodeId: string) => void;
  /** A replacement of this node has settled, written or not. */
  endReplacing: (nodeId: string) => void;
  /**
   * The zoom the last canvas move ended at, or null before the first. A
   * drawing layer re-paints its bitmap at this zoom once a zoom has stopped.
   */
  settledZoom: number | null;
  /** The canvas finished moving at this zoom. */
  setSettledZoom: (zoom: number) => void;
  /**
   * Set or drop the box a sticky has open. Passing null forgets that sticky.
   * @see OpenAnnotationDraft
   */
  setAnnotationDraft: (nodeId: string, open: OpenAnnotationDraft | null) => void;
  /** Arm the annotation tool — chrome pressed the comment button. */
  startAnnotationPlacement: () => void;
  /** Disarm it: the note was placed, Escape was pressed, or the Space changed. */
  endAnnotationPlacement: () => void;
  /**
   * Open the Generate panel for a node (replaces any currently open panel).
   *
   * Image, video and audio have separate panels (#1896, #1960), and this
   * decides which one from the node's modality so callers never have to know
   * how many exist: adding text generation (#1778) is one more case here, not
   * a branch at every call site.
   */
  openGeneratePanel: (nodeId: string, type: NodeType) => void;
  /** Open the reset-empty-image panel for a node (replaces any open panel). */
  openEmptyImagePanel: (nodeId: string) => void;
  /** Open the pose panel for a node on a scene (replaces any open panel); the panel already open there keeps its own. */
  openPosePanel: (nodeId: string, scene: PoseScene) => void;
  /** Take a change to the figures as one step, choosing another figure when given one. */
  editPose: (scene: PoseScene, selectedId?: number | null) => void;
  /** Choose a figure, or none. */
  selectPoseFigure: (id: number | null) => void;
  /** Take the last change to the figures back, or put it back; does nothing at either end. */
  stepPose: (action: 'undo' | 'redo') => void;
  /**
   * Open the node-history panel for a node (#1619, replaces any open panel),
   * focused on one entry when a task row's View asks for it.
   */
  openHistoryPanel: (nodeId: string, focus?: string) => void;
  /**
   * Open a mini-tool's panel on a node (inner#888 §7.2). The same tool on the
   * same node keeps its draft; another tool or another node starts a new one
   * from what the caller resolved.
   */
  openMiniTool: (
    nodeId: string,
    toolId: string,
    start: { sourceContent: string; params: Readonly<Record<string, unknown>> },
  ) => void;
  /** Set one param in the open mini-tool draft. */
  setMiniToolParam: (key: string, value: unknown) => void;
  /** Show the node's own picture instead of the open adjust's, or go back. */
  setMiniToolComparing: (comparing: boolean) => void;
  /** Set the open mini-tool draft's prompt. */
  setMiniToolPrompt: (prompt: string) => void;
  /** Fill one of the draft's slots: a single slot is replaced, a list slot appended to. */
  fillMiniToolSlot: (slotKey: string, value: MiniToolSlotValue, many: boolean) => void;
  /** Take one item out of a draft slot. */
  clearMiniToolSlot: (slotKey: string, url?: string) => void;
  /**
   * Open a join tool's panel on the first clip with the whole ordered list in
   * its `clips` slot, the first clip included (inner#1825 §6.5); whatever that
   * panel held before is replaced.
   */
  openJoinPanel: (toolId: string, clips: readonly MiniToolSlotValue[]) => void;
  /** Move the list item picked from this node to a new place in the list, the panel staying where it is. */
  moveMiniToolSlotItem: (slotKey: string, nodeId: string, toIndex: number) => void;
  /** Take the list item picked from this node out, leaving another item holding the same file. */
  removeMiniToolSlotItem: (slotKey: string, nodeId: string) => void;
  /** The source changed under the open panel: reset what depends on its geometry. */
  resetMiniToolSource: (sourceContent: string, params: Readonly<Record<string, unknown>>) => void;
  /** Record the source size the crop box read off the shown element. */
  setMiniToolSourceSize: (size: { width: number; height: number }) => void;
  /**
   * Set the expand frame and its ratio, on a tool that expands. A drag says how
   * far the picture has moved; any other write that changes the frame wraps it
   * around the picture where the node shows it, and one that leaves the frame
   * as it was leaves the picture where it is.
   */
  setExpand: (next: Pick<ExpandDraft, 'frame' | 'ratio'> & { shift?: ExpandDraft['shift'] }) => void;
  /** Record where the node shows the picture, for the expand frame drawn outside it. */
  setExpandView: (view: ExpandView) => void;
  /** Pick the shape a press on the node draws. */
  setDrawingTool: (tool: DrawTool) => void;
  /** Set the brush diameter, in percent of the source's shorter side. */
  setDrawingSize: (size: number) => void;
  /** Set the sketch ink. */
  setDrawingColor: (color: string) => void;
  /** Set the colour the mask is shown in. */
  setMaskColor: (color: MaskDisplayColor) => void;
  /** Take a drawing step: a finished stroke or shape, or a clear. */
  addDrawingStep: (step: DrawStep) => void;
  /** Take the last drawing step back. */
  undoDrawing: () => void;
  /** Put the last undone drawing step back. */
  redoDrawing: () => void;
  /**
   * Mark the open draft's run as exporting or done. Written only by the run
   * pressed in opening `session`; a later opening is left alone.
   */
  setMiniToolExporting: (exporting: boolean, session: number) => void;
  /** Start picking a node into a mini-tool slot. */
  startMiniToolSlotPick: (nodeId: string, slotKey: string, capacity?: number) => void;
  /**
   * Open one state's task list for a node (#186 §7.1, replaces any open
   * panel). Calling it again with another state re-asks the same panel.
   */
  openTaskPanel: (
    nodeId: string,
    status: 'running' | 'waiting' | 'done' | 'failed' | 'expired',
  ) => void;
  /**
   * Expand one annotation's sticky (#1881 §8.7.3, replaces any open panel).
   *
   * The fifth node-anchored panel in the same exclusive slot, and the reason
   * "one sticky open at a time" needs no rule of its own. Local only: which
   * note this user has open never goes into the document.
   */
  openAnnotationPanel: (nodeId: string) => void;
  /** Open the transcribe panel on an audio or video node (inner#856). */
  openTranscribePanel: (nodeId: string) => void;
  /** Open the understand panel on an image, video or audio node (inner#2234). */
  openUnderstandPanel: (nodeId: string) => void;
  /** Open the record panel on an audio node (inner#1697); on the node being recorded into it changes nothing. */
  openRecordPanel: (nodeId: string) => void;
  /** Close whichever bottom panel is open (exit button, or execute hands off). */
  closeActivePanel: () => void;
  /** Close whichever panel is open without asking: its node, its Space or the right to edit is gone, or its recording is on its way into the node. */
  forceClosePanel: () => void;
  /** What the open record panel holds; every action that would take its slot reads it through `guardRecording`. */
  recordingHold: RecordingHold;
  /** Set {@link CanvasSessionState.recordingHold}; written by the recording alone. */
  setRecordingHold: (hold: RecordingHold) => void;
  /** What the user pressed that would lose the recording, waiting for their answer; null when nothing is asked. */
  recordingAsk: (() => void) | null;
  /**
   * Run an action that takes the panel slot: at once while no recording would
   * be lost, after the user discards the recording when one would, and not at
   * all while the recording is going into its node. An action of several steps
   * is wrapped whole, so none of it happens before the answer.
   */
  guardRecording: (action: () => void) => void;
  /** Answer the question with Keep. */
  keepRecording: () => void;
  /** Answer the question with Discard: the recording goes and what the user pressed runs. */
  discardRecording: () => void;
  /**
   * Close the panel of `kind` on `nodeId`, if that is the one open. A
   * generation's answer closes the Generate panel on its node, whichever
   * opening that is (inner#1490).
   */
  closePanelOn: (nodeId: string, kind: NonNullable<CanvasSessionState['panelKind']>) => void;
  /**
   * The text node being written in, or null. Here rather than on the node:
   * one text node per canvas is written in at a time, and the user who comes
   * back to a hidden Space is still writing (inner#1235 A13).
   */
  editingTextNode: string | null;
  /** Start writing in a text node. */
  startTextEdit: (nodeId: string) => void;
  /** Stop writing in a text node, if it is still the one being written in. */
  endTextEdit: (nodeId: string) => void;
  /**
   * The text node open full screen, or null (inner#2115). Here rather than on
   * the node: the layer is the canvas's, and a node culled out of view keeps
   * its full screen.
   */
  fullscreenTextNode: string | null;
  /**
   * The one non-group node selected once notes are left out and any
   * marquee is released, or null (inner#2216); a Group selected on its own
   * gets the selection plus instead. The
   * canvas works it out once per selection; each node compares its own id,
   * so a selection change re-renders only the node it concerns.
   */
  loneSelectedId: string | null;
  /** Set {@link CanvasSessionState.loneSelectedId}. */
  setLoneSelectedId: (nodeId: string | null) => void;
  /** The media node whose annotations this user has open, or null (inner#2222); the node pauses its own player. */
  mediaAnnotationNodeId: string | null;
  /** The annotation the dialog opens on, when it was opened for one (inner#2342). */
  mediaAnnotationThreadId: string | null;
  /** Set {@link CanvasSessionState.mediaAnnotationNodeId}, and the annotation to open on. */
  setMediaAnnotationNode: (nodeId: string | null, threadId?: string | null) => void;
  /** Open a text node full screen. */
  openTextFullscreen: (nodeId: string) => void;
  /** Close a text node's full screen, if it is still the one open. */
  closeTextFullscreen: (nodeId: string) => void;
  /** Enter a REFERENCE pick (wires i2i source edges) for a generative node. */
  startReferencePick: (nodeId: string) => void;
  /** Enter the first-frame pick for a video node (#1896). */
  startFirstFramePick: (nodeId: string) => void;
  /** Enter the end-frame pick for a video node (#1904). */
  startEndFramePick: (nodeId: string) => void;
  /** Enter the character-image pick for a video node (#1918). */
  startCharacterImagePick: (nodeId: string) => void;
  /** Enter the driving-video pick for a video node (#1918). */
  startDrivingVideoPick: (nodeId: string) => void;
  /** Enter the driving-audio pick for a video node (#1935). */
  startDrivingAudioPick: (nodeId: string) => void;
  /** Enter the source-video pick for a video node (#2156). */
  startSourceVideoPick: (nodeId: string) => void;
  /** Enter the left-speaker audio pick for a video node (#2156). */
  startLeftAudioPick: (nodeId: string) => void;
  /** Enter the right-speaker audio pick for a video node (#2156). */
  startRightAudioPick: (nodeId: string) => void;
  /** Enter the reference-audio pick for an audio node (#1960 PR2). */
  startRefAudioPick: (nodeId: string) => void;
  /** Enter the pick of the recording to change the voice of, for an audio node (inner#2478). */
  startSourceRecordingPick: (nodeId: string) => void;
  /** Enter the whole-song reference pick for an audio node (#1960). */
  startMusicSongPick: (nodeId: string) => void;
  /** Enter the song-to-cover pick for an audio node (#2156). */
  startCoverSongPick: (nodeId: string) => void;
  /** Enter the melody pick for an audio node (#2156). */
  startMusicMelodyPick: (nodeId: string) => void;
  /** Enter the singing-voice pick for an audio node (#2156). */
  startMusicVocalPick: (nodeId: string) => void;
  /** Enter the video pick for an audio node (#2156). */
  startSoundVideoPick: (nodeId: string) => void;
  /** Enter the mood-image pick for an audio node (#2156). */
  startMoodImagePick: (nodeId: string) => void;
  /** Start picking style images for a node; `capacity` is the model's cap (inner#826). */
  startStylePick: (nodeId: string, capacity: number) => void;
  /** Start picking the node whose content replaces this node's (inner#2329). */
  startReplaceContentPick: (nodeId: string) => void;
  /** Exit the current pick session (after a node is picked, or on cancel). */
  endPick: () => void;
}

/**
 * What a recording holds of the panel slot (inner#1697): nothing, a countdown
 * that another action ends, a recording it would lose, or a node the
 * recording is going into.
 */
export type RecordingHold = 'none' | 'starting' | 'unsaved' | 'using';

/**
 * The node with a recording the user has neither used nor discarded.
 * @param session - The canvas's session.
 * @returns The node's id, or null; null too once the recording is on its way into the node.
 */
export function unusedRecordingNode(session: CanvasSessionState): string | null {
  return session.recordingHold === 'starting' || session.recordingHold === 'unsaved' ? session.panelHostId : null;
}

/** Say that the recording is on its way into its node, which stops what was pressed. */
export function warnRecordingInUse(): void {
  toast.warning(t('canvas.record.using'));
}

/** The figures being posed, with an undo of their own (inner#1827); every step is a whole scene. */
export interface PoseDraft {
  scene: PoseScene;
  /** What each change replaced, oldest first. */
  steps: PoseScene[];
  /** What was taken back, last first out. */
  undone: PoseScene[];
  /** The figure being adjusted, or null. */
  selectedId: number | null;
}

/** One canvas's session store. */
export type CanvasSessionStore = StoreApi<CanvasSessionState>;

/**
 * Which Generate panel a modality opens (#1896, #1960). Image, video and audio
 * each have their own panel, so this map — not the call site — decides which
 * body renders.
 *
 * It is deliberately partial: a modality absent here has no Generate panel,
 * and `openGeneratePanel` opens nothing for it. Adding text generation (#1778)
 * means one entry here and no change anywhere else.
 */
const GENERATE_PANEL_BY_TYPE: Partial<
  Record<NodeType, 'generate' | 'generateVideo' | 'generateAudio'>
> = {
  image: 'generate',
  video: 'generateVideo',
  audio: 'generateAudio',
};

/**
 * Close whichever bottom panel is open, ending that opening: a late answer
 * to it no longer names the panel on screen.
 * @param s - The draft state being written.
 */
function endPanel(s: CanvasSessionState): void {
  s.panelHostId = null;
  s.panelKind = null;
  s.taskPanelStatus = null;
  s.miniTool = null;
  s.pose = null;
  s.historyFocus = null;
  // A Replace pick belongs to no panel, and may be for another node; the canvas ends it when its own node goes.
  if (s.pickSession?.purpose !== 'replaceContent') s.pickSession = null;
  s.recordingHold = 'none';
  s.recordingAsk = null;
  s.panelSession += 1;
}

/**
 * Open a panel on a node in the canvas's one panel slot. A pick in progress
 * ends, so it cannot wire the next click to the node it was started on. Only
 * a different host or kind is a new opening: choosing the panel already open
 * again keeps it, its prompt editor and that editor's undo history.
 * @param s - The draft state being written.
 * @param nodeId - The node the panel opens on.
 * @param kind - Which panel.
 */
function openPanel(
  s: CanvasSessionState,
  nodeId: string,
  kind: NonNullable<CanvasSessionState['panelKind']>,
): void {
  if (s.panelHostId !== nodeId || s.panelKind !== kind) {
    s.panelSession += 1;
    s.recordingHold = 'none';
  }
  s.panelHostId = nodeId;
  s.panelKind = kind;
  s.pickSession = null;
  if (kind !== 'miniTool') s.miniTool = null;
  if (kind !== 'pose') s.pose = null;
  s.historyFocus = null;
}

/** The two slots that read the canvas's next click. */
interface CanvasModeSlots {
  placingAnnotation: boolean;
  pickSession: PickSession | null;
}

/**
 * Hand the canvas's next click to one mode, and take it away from the other.
 *
 * Placing a note and picking a node are two readings of the same click, and
 * the canvas settles them by the order its handlers happen to run in — the
 * drop answers first, so a pick left standing beside an armed tool never sees
 * the click it is waiting for, and one Escape ends both. Whichever mode was
 * asked for last is the one that is on.
 *
 * Both directions come through here because the rule is one fact. Written as
 * "every opener also clears the other", it was fourteen places to keep in
 * step, and the thirteen pick openers were missing their half.
 * @param s - The draft state being written.
 * @param s.placingAnnotation - Whether the note tool is armed.
 * @param s.pickSession - The pick in progress, if any.
 * @param mode - The pick to start, or `'annotation'` for the note tool.
 */
function claimTheNextClick(
  s: CanvasModeSlots,
  mode: PickSession | 'annotation',
): void {
  s.placingAnnotation = mode === 'annotation';
  s.pickSession = mode === 'annotation' ? null : mode;
}

/**
 * Replace the open draft's drawing.
 * @param s - The session state being written.
 * @param next - The drawing's next value from its current one.
 */
function updateDrawing(s: CanvasSessionState, next: (drawing: DrawingDraft) => DrawingDraft): void {
  if (s.miniTool?.drawing) s.miniTool = { ...s.miniTool, drawing: castDraft(next(s.miniTool.drawing)) };
}

/**
 * Create one canvas's session store.
 * @returns The store.
 */
export function createCanvasSessionStore(): CanvasSessionStore {
  return createStore<CanvasSessionState>()(
    immer((set, get) => ({
      placingAnnotation: false,
      annotationDrafts: {},
      panelHostId: null,
      panelKind: null,
      panelSession: 0,
      miniTool: null,
      pose: null,
      historyFocus: null,
      editingTextNode: null,
      fullscreenTextNode: null,
      loneSelectedId: null,
      setLoneSelectedId: (nodeId) =>
        set((s) => {
          s.loneSelectedId = nodeId;
        }),
      mediaAnnotationNodeId: null,
      mediaAnnotationThreadId: null,
      setMediaAnnotationNode: (nodeId, threadId = null) =>
        set((s) => {
          s.mediaAnnotationNodeId = nodeId;
          s.mediaAnnotationThreadId = nodeId === null ? null : threadId;
        }),
      taskPanelStatus: null,
      pickSession: null,
      replacingNodeIds: [],
      startReplacing: (nodeId) =>
        set((s) => {
          s.replacingNodeIds.push(nodeId);
        }),
      endReplacing: (nodeId) =>
        set((s) => {
          const at = s.replacingNodeIds.indexOf(nodeId);
          if (at >= 0) s.replacingNodeIds.splice(at, 1);
        }),
      settledZoom: null,
      setSettledZoom: (zoom) =>
        set((s) => {
          s.settledZoom = zoom;
        }),
      setAnnotationDraft: (nodeId, open) =>
        set((s) => {
          if (open === null) delete s.annotationDrafts[nodeId];
          else s.annotationDrafts[nodeId] = open;
        }),
      startAnnotationPlacement: () => set((s) => claimTheNextClick(s, 'annotation')),
      endAnnotationPlacement: () =>
        set((s) => {
          s.placingAnnotation = false;
        }),
      openGeneratePanel: (nodeId, type) => {
        // Image, video and audio have separate panels (#1896, #1960).
        // Deciding here rather than at the call site keeps the number of
        // panels a detail of this store: a fourth generative modality is one
        // more entry in the map, not a new branch wherever Generate is
        // opened from.
        const kind = GENERATE_PANEL_BY_TYPE[type];
        // A modality with no panel opens nothing. The unmapped modalities are
        // the ones with no Generate panel yet (text / 3d / web / annotation /
        // group), and the menu never offers Generate on them
        // (canGenerate gates it) — so arriving here means a caller is wrong.
        // Falling back to the image panel would put such a node's host id
        // under an image body, which reads as a working panel operating on
        // the wrong thing; nothing happening is the honest outcome.
        if (!kind) return;
        get().guardRecording(() => set((s) => openPanel(s, nodeId, kind)));
      },
      openEmptyImagePanel: (nodeId) => get().guardRecording(() => set((s) => openPanel(s, nodeId, 'resetEmpty'))),
      openPosePanel: (nodeId, scene) =>
        get().guardRecording(() => set((s) => {
          const same = s.panelKind === 'pose' && s.panelHostId === nodeId;
          openPanel(s, nodeId, 'pose');
          if (!same) s.pose = { scene, steps: [], undone: [], selectedId: scene.figures.at(-1)?.id ?? null };
        })),
      editPose: (scene, selectedId) =>
        set((s) => {
          if (s.pose === null) return;
          s.pose.steps.push(s.pose.scene);
          s.pose.undone = [];
          s.pose.scene = scene;
          if (selectedId !== undefined) s.pose.selectedId = selectedId;
        }),
      selectPoseFigure: (id) =>
        set((s) => {
          if (s.pose !== null) s.pose.selectedId = id;
        }),
      stepPose: (action) =>
        set((s) => {
          const { pose } = s;
          if (pose === null) return;
          const [from, to] = action === 'undo' ? [pose.steps, pose.undone] : [pose.undone, pose.steps];
          const scene = from.pop();
          if (scene === undefined) return;
          to.push(pose.scene);
          pose.scene = scene;
        }),
      openHistoryPanel: (nodeId, focus) =>
        get().guardRecording(() => set((s) => {
          openPanel(s, nodeId, 'history');
          s.historyFocus = focus ?? null;
        })),
      openMiniTool: (nodeId, toolId, start) =>
        get().guardRecording(() => set((s) => {
          const same = s.panelKind === 'miniTool' && s.panelHostId === nodeId && s.miniTool?.toolId === toolId;
          // Another tool on the same node is another panel, as far as a late
          // submit is concerned.
          if (!same && s.panelKind === 'miniTool' && s.panelHostId === nodeId) s.panelSession += 1;
          openPanel(s, nodeId, 'miniTool');
          if (!same) {
            s.miniTool = {
              toolId,
              sourceContent: start.sourceContent,
              prompt: '',
              params: { ...start.params },
              slots: {},
              sourceSize: null,
              drawing: miniToolById(toolId)?.drawing === undefined ? null : castDraft(EMPTY_DRAWING),
              expand: miniToolById(toolId)?.expand === undefined ? null : castDraft(EMPTY_EXPAND),
              exporting: false,
              comparing: false,
            };
          }
        })),
      setMiniToolParam: (key, value) =>
        set((s) => {
          if (!s.miniTool) return;
          const params = { ...s.miniTool.params, [key]: value };
          // The cells a grid leaves out are indices of its old shape; a new
          // shape picks every cell again (inner#1303 §6.4).
          const count = miniToolById(s.miniTool.toolId)?.outputCount;
          if (count?.kind === 'product' && count.except !== undefined && count.params.includes(key)) {
            params[count.except] = [];
          }
          s.miniTool = { ...s.miniTool, params };
        }),
      setMiniToolComparing: (comparing) =>
        set((s) => {
          if (s.miniTool) s.miniTool = { ...s.miniTool, comparing };
        }),
      setMiniToolPrompt: (prompt) =>
        set((s) => {
          if (s.miniTool) s.miniTool = { ...s.miniTool, prompt };
        }),
      fillMiniToolSlot: (slotKey, value, many) =>
        set((s) => {
          if (!s.miniTool) return;
          const held = s.miniTool.slots[slotKey];
          const next = many ? [...(Array.isArray(held) ? held : []), value] : value;
          s.miniTool = { ...s.miniTool, slots: { ...s.miniTool.slots, [slotKey]: next } };
        }),
      clearMiniToolSlot: (slotKey, url) =>
        set((s) => {
          if (!s.miniTool) return;
          const held = s.miniTool.slots[slotKey];
          const slots = { ...s.miniTool.slots };
          if (Array.isArray(held) && url !== undefined) slots[slotKey] = held.filter((item) => item.url !== url);
          else delete slots[slotKey];
          s.miniTool = { ...s.miniTool, slots };
        }),
      openJoinPanel: (toolId, clips) =>
        get().guardRecording(() => set((s) => {
          const [first] = clips;
          const spec = miniToolById(toolId);
          const list = spec?.slots.find((slot) => slot.many);
          if (first?.nodeId === undefined || spec === undefined || list === undefined) return;
          if (s.panelKind === 'miniTool' && s.panelHostId === first.nodeId) s.panelSession += 1;
          openPanel(s, first.nodeId, 'miniTool');
          s.miniTool = {
            toolId,
            sourceContent: first.url,
            prompt: '',
            params: { ...defaultParamsOf(spec) },
            slots: { [list.key]: castDraft([...clips]) },
            sourceSize: null,
            drawing: null,
            expand: null,
            exporting: false,
            comparing: false,
          };
        })),
      moveMiniToolSlotItem: (slotKey, nodeId, toIndex) =>
        set((s) => {
          const held = s.miniTool?.slots[slotKey];
          if (!s.miniTool || !Array.isArray(held)) return;
          const list = held as readonly MiniToolSlotValue[];
          const item = list.find((value) => value.nodeId === nodeId);
          if (item === undefined) return;
          const rest = list.filter((value) => value !== item);
          rest.splice(Math.max(0, Math.min(toIndex, rest.length)), 0, item);
          s.miniTool = { ...s.miniTool, slots: { ...s.miniTool.slots, [slotKey]: castDraft(rest) } };
        }),
      removeMiniToolSlotItem: (slotKey, nodeId) =>
        set((s) => {
          const held = s.miniTool?.slots[slotKey];
          if (!s.miniTool || !Array.isArray(held)) return;
          const list = (held as readonly MiniToolSlotValue[]).filter((value) => value.nodeId !== nodeId);
          s.miniTool = { ...s.miniTool, slots: { ...s.miniTool.slots, [slotKey]: castDraft(list) } };
        }),
      resetMiniToolSource: (sourceContent, params) =>
        set((s) => {
          if (s.miniTool) {
            const drawing = s.miniTool.drawing === null ? null : { ...s.miniTool.drawing, steps: [], undone: [] };
            s.miniTool = {
              ...s.miniTool,
              sourceContent,
              params: { ...s.miniTool.params, ...params },
              sourceSize: null,
              drawing,
              expand: s.miniTool.expand === null ? null : castDraft(EMPTY_EXPAND),
            };
          }
        }),
      setExpand: (next) =>
        set((s) => {
          const held = s.miniTool?.expand;
          if (s.miniTool && held) {
            const same = JSON.stringify(held.frame) === JSON.stringify(next.frame);
            const shift = next.shift ?? (same ? held.shift : EMPTY_EXPAND.shift);
            s.miniTool = {
              ...s.miniTool,
              expand: castDraft({ ...held, frame: { ...next.frame }, ratio: next.ratio, shift: { ...shift } }),
            };
          }
        }),
      setExpandView: (view) =>
        set((s) => {
          if (s.miniTool?.expand && JSON.stringify(s.miniTool.expand.view) !== JSON.stringify(view)) {
            s.miniTool = { ...s.miniTool, expand: castDraft({ ...s.miniTool.expand, view }) };
          }
        }),
      setMiniToolSourceSize: (size) =>
        set((s) => {
          if (s.miniTool) s.miniTool = { ...s.miniTool, sourceSize: { width: size.width, height: size.height } };
        }),
      setDrawingTool: (tool) => set((s) => updateDrawing(s, (d) => ({ ...d, tool }))),
      setDrawingSize: (size) => set((s) => updateDrawing(s, (d) => ({ ...d, size }))),
      setDrawingColor: (color) => set((s) => updateDrawing(s, (d) => ({ ...d, color }))),
      setMaskColor: (maskColor) => set((s) => updateDrawing(s, (d) => ({ ...d, maskColor }))),
      addDrawingStep: (step) => set((s) => updateDrawing(s, (d) => withStep(d, step))),
      undoDrawing: () => set((s) => updateDrawing(s, undone)),
      redoDrawing: () => set((s) => updateDrawing(s, redone)),
      setMiniToolExporting: (exporting, session) =>
        set((s) => {
          if (s.miniTool !== null && s.panelSession === session) s.miniTool = { ...s.miniTool, exporting };
        }),
      startMiniToolSlotPick: (nodeId, slotKey, capacity) =>
        set((s) =>
          claimTheNextClick(s, {
            nodeId,
            purpose: 'miniToolSlot',
            slotKey,
            ...(capacity !== undefined && { capacity }),
          }),
        ),
      openTaskPanel: (nodeId, status) =>
        get().guardRecording(() => set((s) => {
          openPanel(s, nodeId, 'tasks');
          s.taskPanelStatus = status;
        })),
      openAnnotationPanel: (nodeId) => get().guardRecording(() => set((s) => openPanel(s, nodeId, 'annotation'))),
      openTranscribePanel: (nodeId) => get().guardRecording(() => set((s) => openPanel(s, nodeId, 'transcribe'))),
      openUnderstandPanel: (nodeId) => get().guardRecording(() => set((s) => openPanel(s, nodeId, 'understand'))),
      openRecordPanel: (nodeId) => {
        const { panelKind, panelHostId } = get();
        if (panelKind === 'record' && panelHostId === nodeId) return;
        get().guardRecording(() => set((s) => openPanel(s, nodeId, 'record')));
      },
      closeActivePanel: () => get().guardRecording(() => set(endPanel)),
      forceClosePanel: () => set(endPanel),
      recordingHold: 'none',
      setRecordingHold: (hold) =>
        set((s) => {
          s.recordingHold = hold;
        }),
      recordingAsk: null,
      guardRecording: (action) => {
        const { recordingHold } = get();
        if (recordingHold === 'using') warnRecordingInUse();
        else if (recordingHold === 'unsaved') set((s) => { s.recordingAsk = action; });
        else action();
      },
      keepRecording: () =>
        set((s) => {
          s.recordingAsk = null;
        }),
      discardRecording: () => {
        const action = get().recordingAsk;
        set(endPanel);
        action?.();
      },
      startTextEdit: (nodeId) =>
        set((s) => {
          s.editingTextNode = nodeId;
        }),
      endTextEdit: (nodeId) =>
        set((s) => {
          if (s.editingTextNode === nodeId) s.editingTextNode = null;
        }),
      openTextFullscreen: (nodeId) =>
        set((s) => {
          s.fullscreenTextNode = nodeId;
        }),
      closeTextFullscreen: (nodeId) =>
        set((s) => {
          if (s.fullscreenTextNode === nodeId) s.fullscreenTextNode = null;
        }),
      closePanelOn: (nodeId, kind) =>
        set((s) => {
          if (s.panelHostId === nodeId && s.panelKind === kind) endPanel(s);
        }),
      startReferencePick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'reference' })),
      startFirstFramePick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'firstFrame' })),
      startEndFramePick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'endFrame' })),
      startCharacterImagePick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'characterImage' })),
      startDrivingVideoPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'drivingVideo' })),
      startDrivingAudioPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'drivingAudio' })),
      startSourceVideoPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'sourceVideo' })),
      startLeftAudioPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'leftAudio' })),
      startRightAudioPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'rightAudio' })),
      startRefAudioPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'refAudio' })),
      startSourceRecordingPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'sourceRecording' })),
      startMusicSongPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'musicSong' })),
      startCoverSongPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'coverSong' })),
      startMusicMelodyPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'musicMelody' })),
      startMusicVocalPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'musicVocal' })),
      startSoundVideoPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'soundVideo' })),
      startMoodImagePick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'moodImage' })),
      startStylePick: (nodeId, capacity) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'style', capacity })),
      startReplaceContentPick: (nodeId) => set((s) => claimTheNextClick(s, { nodeId, purpose: 'replaceContent' })),
      endPick: () =>
        set((s) => {
          s.pickSession = null;
        }),
    })),
  );
}

/**
 * A selector for the mini-tool draft open on this node: its panel is open on
 * the node and no slot pick is under way. Every layer on the node reads it, so
 * they agree on when they are shown.
 * @param nodeId - The node.
 * @returns The selector, answering the draft or null.
 */
export function miniToolOpenOn(nodeId: string | null): (s: CanvasSessionState) => MiniToolDraft | null {
  return (s) => (s.panelKind === 'miniTool' && s.panelHostId === nodeId && s.pickSession === null ? s.miniTool : null);
}

/**
 * Canvas sessions live as long as their Space's tab: created on first use,
 * dropped when the tab is closed, all cleared when the project is left.
 */
export const canvasSessions = createSpaceRegistry<CanvasSessionStore>(
  createCanvasSessionStore,
  // An open recording lets go of the microphone when its panel ends.
  (store) => store.getState().forceClosePanel(),
);

/**
 * Which task state one node's own list is open on, or null.
 *
 * Null covers both "some other panel is open" and "this one is not open at
 * all". `panelKind` is read first because only `openTaskPanel` ever sets
 * `taskPanelStatus` and only the close paths clear it: the four other openers
 * take the host slot and leave the status behind, so a stale one would answer
 * for a panel that is no longer the task list.
 *
 * Two places ask this and have to agree — the node body, deciding whether the
 * error box steps aside for what the node holds, and the node menu, deciding
 * whether Download has anything to hand over.
 * @param nodeId - The node to ask about.
 * @returns A selector for `useCanvasSession`.
 */
export const taskPanelStatusFor =
  (nodeId: string) =>
    (s: CanvasSessionState): CanvasSessionState['taskPanelStatus'] =>
      s.panelKind === 'tasks' && s.panelHostId === nodeId
        ? s.taskPanelStatus
        : null;
