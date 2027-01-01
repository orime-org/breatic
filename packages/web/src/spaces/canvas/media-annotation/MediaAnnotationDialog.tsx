// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A media node's annotations (inner#2222 design §4): the picture, video or audio full screen with
 * its timeline, the threads written on what the node shows now, and the box the next one is written
 * in. Opened from the node's menu or its annotation mark; viewers, and everyone on a locked node, read only.
 */

import type { CommentBody, ThreadData } from '@blocknote/core/comments';
import { MapPin, Pause, Pencil, Play } from 'lucide-react';
import * as React from 'react';
import { cutNames } from '@web/lib/slotted-text';
import type { AssignedThread } from '@web/spaces/document/ThreadStoreCard';
import { canComment, type AnnotationTarget, type MediaAnnotationAnchor, type MediaAnnotationNodeType, type ProjectRole, readMediaAnnotationAnchor } from '@breatic/shared';
import { useAnnotationNotices } from '@web/features/annotation-mentions/use-annotation-notices';
import { useAssignAnnotation } from '@web/features/annotation-assign/assign-host';

import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@web/components/ui/alert-dialog';
import { Button } from '@web/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@web/components/ui/dialog';
import type { CanvasNodeView } from '@web/data/yjs/canvas-space';
import { docName, getDoc } from '@web/data/yjs/manager';
import { useTranslation } from '@web/i18n/use-translation';
import { isEditableTarget } from '@web/lib/is-editable-target';
import { toast } from '@web/lib/toast';
import { cn } from '@web/lib/utils';
import { threadSummary } from '@web/lib/comment-body-text';
import { StripNoteTab } from '@web/components/StripNoteTab';
import { Skeleton } from '@web/components/ui/skeleton';
import { leaveWordsToTheBox } from '@web/spaces/canvas/annotation/note-box-keys';
import { matchHistoryShortcut } from '@web/spaces/canvas/canvas-history-shortcut';
import {
  MEDIA_ANNOTATION_DRAFT_IDLE,
  transitionMediaAnnotationDraft,
  type MediaAnnotationDraftEvent,
} from '@web/spaces/canvas/media-annotation/media-annotation-draft';
import { MediaAnnotationList, timeLabel } from '@web/spaces/canvas/media-annotation/MediaAnnotationList';
import {
  frameSeek,
  frameStartOf,
  listMediaAnnotations,
  missingThreadNotice,
  formatAnnotationTime,
  nudgeStep,
  openOnly,
  pictureToolBlockedKey,
  selectionSeek,
  showsOnPicture,
  shownSelection,
  standsAt,
  type ListedMediaAnnotation,
} from '@web/spaces/canvas/media-annotation/media-annotation-list';
import { MediaAnnotationPicture, type PicturePin, type PictureTool } from '@web/spaces/canvas/media-annotation/MediaAnnotationPicture';
import { useMediaAnnotationStore } from '@web/spaces/canvas/media-annotation/media-annotation-store';
import { MarkControls } from '@web/spaces/canvas/mini-tool/MarkControls';
import { AudioBandWaveform } from '@web/spaces/canvas/mini-tool/AudioBandWaveform';
import { PlaybackStrip, useShownTime, type VideoPlaybackLiveClock } from '@web/spaces/canvas/mini-tool/video/VideoPlaybackStrip';
import { FilmStrip } from '@web/spaces/canvas/mini-tool/FilmStrip';
import type { MediaPlaybackState, MediaPlayerHandle, MediaPlayerVideoSnapshot } from '@web/spaces/canvas/nodes/_shared/MediaPlayer';
import { PresentedMediaPlayer } from '@web/spaces/canvas/nodes/_shared/PresentedMediaPlayer';
import { MediaVolumeControl } from '@web/spaces/canvas/nodes/_shared/MediaVolumeControl';
import { useMediaPlayer } from '@web/spaces/canvas/nodes/_shared/use-media-player';
import { useSeekSelectionOnBind } from '@web/spaces/canvas/media-annotation/use-seek-selection-on-bind';
import { gridDuration, type BrowserFrameGrid } from '@web/spaces/canvas/video-presentation/frame-grid-time';
import { useResolvedVideoPresentation } from '@web/spaces/canvas/video-presentation/use-resolved-video-presentation';
import { asCommentBody } from '@web/spaces/document/document-comment-extension';
import { postThreadWrite } from '@web/spaces/document/document-comment-thread-store';
import { annotationSendGroup, useAnnotationLanded, useQueuedAnnotations } from '@web/stores/annotation-send-queue';
import { useThreads } from '@web/spaces/document/use-threads';
import { createMarkStore, deleteMarkSelection, escapeMark, stepMarkHistory } from '@web/stores/mark-draft';
import { valuesLine } from '@web/lib/values-line';

/**
 * The frame rate a video is treated at until its presentation says its own: the steps and the
 * frame a pin belongs to are rounded on it meanwhile.
 */
const FPS_BEFORE_PRESENTATION = 30;
/** A picture tool's button: a held tool keeps a fill and the active line, as the orient toggles in `MiniToolPanel.tsx` do. */
const TOOL_CLASS = 'border border-transparent aria-disabled:opacity-50 aria-pressed:border-active-border aria-pressed:bg-accent-strong aria-pressed:hover-enabled:bg-accent-strong';

export interface MediaAnnotationDialogProps {
  projectId: string;
  spaceId: string;
  /** An image, video or audio node. */
  node: CanvasNodeView;
  myRole: ProjectRole;
  viewerId: string | undefined;
  /** The person may only read here. */
  readOnly: boolean;
  /** The annotation to open on (inner#2342). */
  initialThreadId?: string | null;
  onClose: () => void;
}

/** What the dialog reads off its node. */
interface MediaFacts {
  kind: MediaAnnotationNodeType;
  name: string;
  content: string | undefined;
  duration: number;
  width: number | undefined;
  height: number | undefined;
  /** The file's size in bytes, which lets a sound with no waveform file yet be decoded in the browser. */
  sizeBytes: number | undefined;
}

/**
 * The facts of an image, video or audio node.
 * @param node - The node.
 * @returns Its facts.
 * @throws {never} Never.
 */
function factsOf(node: CanvasNodeView): MediaFacts {
  const data = node.data as { name?: unknown; content?: unknown; duration?: unknown; width?: unknown; height?: unknown; size?: unknown };
  /**
   * A positive number, or nothing.
   * @param value - The stored value.
   * @returns The number, or undefined.
   */
  const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
  return {
    kind: node.type as MediaAnnotationNodeType,
    name: typeof data.name === 'string' ? data.name : '',
    content: typeof data.content === 'string' && data.content !== '' ? data.content : undefined,
    duration: num(data.duration) ?? 0,
    width: num(data.width),
    height: num(data.height),
    sizeBytes: num(data.size),
  };
}

/** The player behind a timed medium: where it stands, and how to move and stop it. */
interface Transport {
  playhead: number;
  liveClock: VideoPlaybackLiveClock | undefined;
  playing: boolean;
  seek: (seconds: number) => void;
  pause: () => void;
  toggle: () => void;
  /** The sound, and how to set it; null while nothing plays yet. */
  volume: { volume: number; muted: boolean; set: (volume: number) => void } | null;
}

/**
 * A volume control with nothing to set yet.
 * @returns Nothing.
 */
const noVolume = (): void => undefined;

/**
 * The dialog.
 * @param props - The node, who reads and how to close.
 * @param props.projectId - The Project.
 * @param props.spaceId - The canvas Space.
 * @param props.node - The image, video or audio node.
 * @param props.myRole - The person's role.
 * @param props.viewerId - The person's id.
 * @param props.readOnly - Whether the person may only read.
 * @param props.initialThreadId - The annotation to open on.
 * @param props.onClose - Closes the dialog.
 * @returns The dialog.
 * @throws {never} Never.
 */
export function MediaAnnotationDialog({ projectId, spaceId, node, myRole, viewerId, readOnly, initialThreadId = null, onClose }: MediaAnnotationDialogProps): React.JSX.Element {
  const t = useTranslation();
  const facts = factsOf(node);
  const { kind, content } = facts;
  const timed = kind !== 'image';
  const doc = React.useMemo(() => getDoc(docName.canvasSpace(projectId, spaceId)), [projectId, spaceId]);
  const readWho = React.useCallback(() => ({ role: myRole, viewerId }), [myRole, viewerId]);
  const store = useMediaAnnotationStore(doc, node.id, readWho);
  const notify = useAnnotationNotices();
  const noticeTarget = React.useCallback((threadId: string): AnnotationTarget => ({ surface: 'canvas-media', nodeId: node.id, threadId }), [node.id]);
  const noticeTargetRef = React.useRef(noticeTarget);
  noticeTargetRef.current = noticeTarget;
  // A locked node takes no change, its annotations included (node-gate.ts); the dialog reads only (inner#2222 DD §7.1 drop).
  const locked = evaluateNodeGate({ locked: node.data.locked === true }) !== null;
  // Commenting follows the role, not the canvas's content lock (inner#2291).
  const canWrite = (!readOnly || canComment(myRole)) && !locked && store !== null && content !== undefined;
  const threads = useThreads(store);
  const assign = useAssignAnnotation();
  const onAssign = React.useCallback(
    (conversationId: string, assigned: AssignedThread): void => {
      assign(conversationId, () => {
        const anchor = readMediaAnnotationAnchor(assigned.thread.metadata, kind);
        if (anchor === null) return null;
        const { time, frame, pin, marks } = anchor;
        return { surface: 'canvas-media', nodeId: node.id, anchor: { time, frame, pin, marks }, ...assigned };
      });
    },
    [assign, node.id, kind],
  );
  const listed = React.useMemo(() => listMediaAnnotations(threads, { kind, content }), [threads, kind, content]);
  // Opened for one annotation (inner#2342) the list does not hold by the time its threads are read: say why, and open on none.
  const checkedInitial = React.useRef(false);
  React.useEffect(() => {
    if (checkedInitial.current || store === null || initialThreadId === null) return;
    checkedInitial.current = true;
    if (!listed.some((item) => item.id === initialThreadId)) {
      toast.warning(t(missingThreadNotice(threads, initialThreadId, readOnly)));
      setPickedId(null);
    }
  }, [store, listed, threads, initialThreadId, readOnly, t]);
  const labels = React.useMemo(() => new Map(listed.map((item, index) => [item.id, String(index + 1)])), [listed]);
  const [hideResolved, setHideResolved] = React.useState(false);
  // What the filter shows, on the list, the picture and the strip alike; numbers stay those of the whole list.
  const shown = React.useMemo(() => (hideResolved ? openOnly(listed) : listed), [hideResolved, listed]);
  const [pickedId, setPickedId] = React.useState<string | null>(initialThreadId);
  const selectedId = shownSelection(shown, pickedId);
  const [tool, setTool] = React.useState<PictureTool>(null);
  const drawing = React.useMemo(() => createMarkStore(), []);

  // The players. A video plays through its player, which is the one owner of playback: the dialog sends commands
  // through its handle and shows what it pushes (design 4.1); audio plays the dialog's own element, which never changes.
  const [pictureBound, setPictureBound] = React.useState(false);
  const [playback, setPlayback] = React.useState<MediaPlaybackState | null>(null);
  const presentation = useResolvedVideoPresentation(projectId, content ?? '', kind === 'video' && content !== undefined);
  // The selected version's grid (use-canvas-video-bindings.ts), which a pin's frame is counted on.
  const grid = React.useMemo((): BrowserFrameGrid | null => {
    const display = presentation.source?.presentation.display;
    return display === undefined ? null : { fps: display.fps, frameCount: display.frameCount };
  }, [presentation.source]);
  // A video's picture takes pins and drawings once its presented version plays: the player lays tool overlays only over
  // it, the frame a pin belongs to is counted on its grid, and the playhead is the frame it presents.
  const pictureReady = kind !== 'video' || (grid !== null && pictureBound);
  const fps = grid === null ? FPS_BEFORE_PRESENTATION : grid.fps.numerator / grid.fps.denominator;
  const [audioElement, setAudioElement] = React.useState<HTMLAudioElement | null>(null);
  const [player, setPlayer] = React.useState<MediaPlayerHandle | null>(null);
  // One ref object per element, so the player hook follows the audio element once it is mounted.
  const audioRef = React.useMemo(() => ({ current: audioElement }), [audioElement]);
  const audio = useMediaPlayer(audioRef, facts.duration || undefined);
  // A node may carry no duration; the element's own, or the presented grid's, stands in as the node players do.
  const duration = facts.duration || (kind === 'audio' ? audio.duration : playback?.duration ?? 0) || (grid === null ? 0 : gridDuration(grid));
  const [surfaceFailed, setSurfaceFailed] = React.useState(false);
  const onVideoBinding = React.useCallback((snapshot: MediaPlayerVideoSnapshot): void => {
    setPictureBound(snapshot.binding !== null);
    setSurfaceFailed(snapshot.status === 'failed');
  }, []);
  // One clock per element, so the strip's live head is not restarted by every push.
  const playerClock = playback?.clock;
  const liveClock = React.useMemo((): VideoPlaybackLiveClock | undefined => {
    if (kind === 'audio') return audioElement === null ? undefined : { element: audioElement, read: () => audioElement.currentTime };
    return playerClock?.element ? { element: playerClock.element, read: playerClock.read } : undefined;
  }, [kind, audioElement, playerClock]);
  const transport = React.useMemo((): Transport => {
    if (kind === 'audio') {
      const el = audioRef.current;
      return {
        playhead: audio.currentTime,
        liveClock,
        playing: audio.playing,
        seek: audio.seek,
        pause: () => el?.pause(),
        toggle: audio.togglePlay,
        volume: el === null ? null : { volume: audio.volume, muted: audio.muted, set: audio.setVolumeLevel },
      };
    }
    return {
      playhead: playback?.time ?? 0,
      liveClock,
      playing: playback?.playing ?? false,
      seek: (seconds) => player?.seek(seconds),
      pause: () => player?.pause(),
      toggle: () => {
        if (playback?.playing) player?.pause();
        else player?.play();
      },
      volume: player === null ? null : { volume: playback?.volume ?? 1, muted: playback?.muted ?? false, set: player.setVolume },
    };
  }, [kind, audioRef, liveClock, audio.currentTime, audio.playing, audio.seek, audio.togglePlay, audio.volume, audio.muted, audio.setVolumeLevel, playback, player]);
  const transportRef = React.useRef(transport);
  transportRef.current = transport;

  // The annotation being written (inner#2222 DD §7.1).
  const [draft, setDraft] = React.useState(MEDIA_ANNOTATION_DRAFT_IDLE);
  const draftRef = React.useRef(draft);
  const [discardAsked, setDiscardAsked] = React.useState(false);
  // Whether the discard being asked about closes the dialog too.
  const closeAfterDiscard = React.useRef(false);
  // Where this picture's notes wait while collab writes them (inner#2291 design 7.1).
  const sendTarget = `media:${node.id}:${content ?? ''}`;
  const sendGroup = annotationSendGroup(docName.canvasSpace(projectId, spaceId), sendTarget);
  // Counts what the user did since a note was sent: a selection, a playhead move, a new note begun (inner#2222 DD §7.2).
  const moved = React.useRef(0);
  React.useEffect(() => {
    moved.current += 1;
  }, [pickedId, transport.playhead]);
  // Where the count stood when each note was sent from this dialog; a note sent before it opened counts from its opening.
  const sentAt = React.useRef(new Map<string, number>());
  const opened = React.useRef(0);
  React.useEffect(() => {
    opened.current = moved.current;
  }, []);
  useAnnotationLanded(sendGroup, ({ id, write }, result) => {
    const sent = sentAt.current.get(id);
    sentAt.current.delete(id);
    // One sent before this opening stood where the playhead was then; the playhead of this opening must stand there too.
    const metadata = write.type === 'annotation:thread:create' ? write.payload.threadMetadata : undefined;
    const anchor = metadata !== undefined && 'mediaAnchor' in metadata ? metadata.mediaAnchor : undefined;
    const stands = sent !== undefined || anchor === undefined || standsAt(anchor, transport.playhead, grid);
    if (stands && moved.current === (sent ?? opened.current) && pickedId === null) setPickedId((result as { threadId: string }).threadId);
  });
  /**
   * Hand a sent note to the send queue (inner#2291 design 7.1). Once written, it is selected only if nothing moved
   * since it was sent: no selection, the playhead where it was, no new note begun (inner#2222 DD §7.2).
   * @param anchor - Where it points, on the picture.
   * @param words - What it says.
   * @returns Whether it went; false for a full Space, which said so.
   */
  const post = React.useCallback((anchor: MediaAnnotationAnchor, words: string): boolean => {
    if (store === null) return false;
    const text = words.trim();
    const at = moved.current;
    const id = postThreadWrite(store, {
      target: sendTarget,
      request: (at) => at.threadRequest({ initialComment: { body: asCommentBody(text) as CommentBody }, metadata: { mediaAnchor: anchor } }),
      text,
      // What its row will say once written (MediaAnnotationList Item): where it points, and that it has a pin or a drawing.
      label: valuesLine([
        timeLabel(anchor.time) ?? (timed ? t('canvas.mediaAnnotation.whole') : undefined),
        anchor.pin !== null ? t('canvas.mediaAnnotation.hasPin') : undefined,
        anchor.marks.length > 0 ? t('canvas.mediaAnnotation.hasDrawing') : undefined,
      ]),
      failedMessage: t('canvas.mediaAnnotation.failed'),
      onLanded: (result) => {
        const threadId = (result as { threadId: string }).threadId;
        notify({ action: 'post', body: text }, noticeTargetRef.current(threadId), words);
      },
    });
    if (id !== null) sentAt.current.set(id, at);
    return id !== null;
  }, [store, sendTarget, timed, t, notify]);
  const write = React.useCallback((event: MediaAnnotationDraftEvent): void => {
    const { state, effects } = transitionMediaAnnotationDraft(draftRef.current, event);
    if (draftRef.current.status === 'idle' && state.status === 'writing') moved.current += 1;
    // A note that cannot go stays in the box.
    const sent = effects.find((effect) => effect.type === 'write');
    if (sent !== undefined && !post(sent.anchor, sent.text)) return;
    draftRef.current = state;
    setDraft(state);
    if (state.status === 'idle') drawing.getState().resetMark();
    if (sent !== undefined) setTool(null);
    for (const effect of effects) {
      if (effect.type === 'pause') transportRef.current.pause();
      if (effect.type === 'deselect') setPickedId(null);
      if (effect.type === 'confirm_discard') {
        closeAfterDiscard.current = false;
        setDiscardAsked(true);
      }
    }
  }, [drawing, post]);

  /**
   * Ends the discard question, and goes on with the close it held up, if it was a close that asked.
   * @throws {never} Never.
   */
  const endDiscard = React.useCallback((): void => {
    setDiscardAsked(false);
    if (closeAfterDiscard.current) onClose();
  }, [onClose]);
  const writeBox = React.useRef<HTMLDivElement>(null);
  const dialogBox = React.useRef<HTMLDivElement>(null);
  /**
   * Puts the user back as the discard question closes, whatever asked it: in the box while the note is still being
   * written, and otherwise on the dialog, whose keys start the next one.
   * @param event - The question's close focus.
   */
  const backToWriting = React.useCallback((event: Event): void => {
    const input = writeBox.current?.querySelector<HTMLElement>('[contenteditable="true"]');
    event.preventDefault();
    (draftRef.current.status === 'writing' && input != null ? input : dialogBox.current)?.focus();
  }, []);
  // The draft belongs to the picture it was started on, and to someone who may write. It goes without asking (inner#2222 DD §7.1),
  // so a discard question already open ends with it.
  React.useEffect(() => {
    const held = draftRef.current;
    if (held.status === 'idle' || (canWrite && held.media === content)) return;
    write({ type: 'drop' });
    if (discardAsked) endDiscard();
  }, [canWrite, content, write, discardAsked, endDiscard]);

  /**
   * Where the player is now, read from the element while it plays.
   * @returns Seconds.
   */
  const liveNow = React.useCallback((): number => transportRef.current.liveClock?.read() ?? transportRef.current.playhead, []);
  /**
   * The frame on screen, which a pin or drawing is made on.
   * @returns The frame's start on a presented video, null otherwise.
   */
  const frameNow = React.useCallback((): number | null => (kind === 'video' && grid !== null ? frameStartOf(liveNow(), grid) : null), [kind, grid, liveNow]);
  const timeNow = React.useCallback((): number | null => (timed ? Math.min(liveNow(), duration || Number.POSITIVE_INFINITY) : null), [timed, duration, liveNow]);

  // A drawing made on the picture becomes the draft's.
  React.useEffect(() => drawing.subscribe((state, before) => {
    if (state.mark.objects === before.mark.objects || content === undefined || !canWrite) return;
    if (state.mark.objects.length === 0 && draftRef.current.status === 'idle') return;
    write({ type: 'draw', media: content, time: timeNow(), frame: frameNow(), marks: state.mark.objects });
  }), [drawing, content, canWrite, write, timeNow, frameNow]);

  const onPin = React.useCallback((point: { x: number; y: number }): void => {
    if (content !== undefined) write({ type: 'click_frame', media: content, time: timeNow(), frame: frameNow(), point });
  }, [content, write, timeNow, frameNow]);
  const onStart = React.useCallback((): void => {
    if (content !== undefined && canWrite) write({ type: 'start', media: content, time: timeNow() });
  }, [content, canWrite, write, timeNow]);

  /**
   * Put the playhead somewhere at once; on a presented video the frame the seek presents confirms it.
   * @param seconds - Where to.
   */
  const seekTo = React.useCallback((seconds: number): void => {
    transportRef.current.seek(seconds);
  }, []);

  const select = React.useCallback((threadId: string): void => {
    setPickedId(selectedId === threadId ? null : threadId);
    const item = listed.find((entry) => entry.id === threadId);
    if (item === undefined || !timed) return;
    transportRef.current.pause();
    const at = selectionSeek(item.anchor, grid);
    if (at !== undefined) seekTo(at);
  }, [selectedId, listed, timed, grid, seekTo]);
  useSeekSelectionOnBind(pictureBound, listed.find((entry) => entry.id === selectedId)?.anchor ?? null, grid, seekTo);
  // Playing or moving the playhead lets go of the selection (inner#2222 DD §7.2).
  const togglePlay = React.useCallback((): void => {
    setPickedId(null);
    transportRef.current.toggle();
  }, []);
  const onStripSeek = React.useCallback((seconds: number): void => {
    setPickedId(null);
    seekTo(seconds);
  }, [seekTo]);

  // The playback strip's marks: a point, or a range, for every timed thread.
  const draftRange = draft.status !== 'idle' && draft.anchor.time !== null && draft.anchor.time.end > draft.anchor.time.start ? draft.anchor.time : undefined;
  const draftPoint = draft.status !== 'idle' && draft.anchor.time !== null && draft.anchor.time.end === draft.anchor.time.start ? draft.anchor.time.start : undefined;
  const onRangeChange = React.useCallback((range: { start: number; end: number }): void => {
    if (content !== undefined && canWrite) write({ type: 'set_range', media: content, start: range.start, end: range.end });
  }, [content, canWrite, write]);

  /**
   * The keys the dialog answers outside a text field: I and O set where a range starts and ends,
   * the arrows step the playhead by a frame, and while drawing Delete and undo act on the drawing.
   * @param event - The key.
   */
  const onKeyDown = (event: React.KeyboardEvent): void => {
    // A key a control inside the dialog already took (a slider thumb steps on arrows) is not the dialog's.
    if (event.defaultPrevented || isEditableTarget(event.target as Element | null)) return;
    const key = event.key.toLowerCase();
    if (timed && (key === 'arrowleft' || key === 'arrowright') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const step = key === 'arrowleft' ? -1 : 1;
      transport.pause();
      setPickedId(null);
      // A presented video steps a frame of its grid. The playhead goes to that frame's start at once, so a key held down
      // steps on from it before the seek's frame is presented.
      seekTo(pictureBound && grid !== null
        ? frameSeek(liveNow(), grid, step)
        : Math.max(0, Math.min(duration, liveNow() + step * nudgeStep(kind === 'video' ? 'video' : 'audio', fps))));
      return;
    }
    if (timed && canWrite && content !== undefined && (key === 'i' || key === 'o') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const held = draftRef.current.status === 'idle' ? null : draftRef.current.anchor.time;
      const now = timeNow() ?? 0;
      const start = key === 'i' ? now : Math.min(held?.start ?? now, now);
      const end = key === 'o' ? now : Math.max(held?.end ?? now, now);
      write({ type: 'set_range', media: content, start, end });
      return;
    }
    if (tool !== 'draw') return;
    if (key === 'delete' || key === 'backspace') {
      if (deleteMarkSelection(drawing.getState())) event.preventDefault();
      return;
    }
    const action = matchHistoryShortcut(event.nativeEvent);
    if (action !== null) {
      event.preventDefault();
      stepMarkHistory(drawing.getState(), action);
    }
  };

  // The draft follows the frame on screen once the playhead comes to rest (inner#2222 DD §7.1): a point taken from the playhead,
  // and the frame of what is on the picture. A range set with I, O or a drag stays.
  React.useEffect(() => {
    if (draftRef.current.status !== 'writing' || transport.playing) return;
    write({ type: 'follow', time: timeNow(), frame: frameNow() });
  }, [transport.playhead, transport.playing, write, timeNow, frameNow]);

  const onToggleTime = React.useCallback((): void => {
    const held = draftRef.current;
    if (held.status === 'idle') return;
    write(held.anchor.time === null ? { type: 'restore_time', time: timeNow() ?? 0 } : { type: 'clear_time' });
  }, [write, timeNow]);
  const onCancel = React.useCallback((): void => write({ type: 'cancel', confirmed: false }), [write]);
  const onType = React.useCallback((text: string): void => {
    if (content !== undefined && canWrite) write({ type: 'type', media: content, time: timeNow(), text });
  }, [content, canWrite, write, timeNow]);
  // Sent on the frame on screen (A3): stop there first, so what is stored is what was shown.
  const onSend = React.useCallback((): void => {
    transportRef.current.pause();
    write({ type: 'send', time: timeNow(), frame: frameNow() });
  }, [write, timeNow, frameNow]);

  /**
   * Close, asking first when there are unsent words.
   * @param open - The dialog's next state.
   */
  const onOpenChange = (open: boolean): void => {
    if (open) return;
    if (draftRef.current.status === 'writing' && draftRef.current.text.trim() !== '') {
      closeAfterDiscard.current = true;
      setDiscardAsked(true);
      return;
    }
    onClose();
  };

  /**
   * Turn a picture tool on or off; on a video still being prepared, say so instead.
   * @param next - The tool pressed.
   */
  const pickTool = (next: 'pin' | 'draw'): void => {
    if (!pictureReady) {
      toast.warning(t(pictureToolBlockedKey({ readFailed: presentation.query.isError, surfaceFailed, failure: presentation.failure })));
      return;
    }
    setTool((held) => (held === next ? null : next));
  };

  const listDraft = draft.status === 'idle' ? null : { anchor: draft.anchor, text: draft.text };
  // A sent note keeps its pin and drawing on the picture until collab has written it (inner#2291 design 7.1).
  const queued = useQueuedAnnotations(sendGroup);
  const pending = React.useMemo(
    () => queued.flatMap((entry) => (entry.write.type === 'annotation:thread:create' && entry.write.payload.threadMetadata !== undefined && 'mediaAnchor' in entry.write.payload.threadMetadata ? [entry.write.payload.threadMetadata.mediaAnchor] : [])),
    [queued],
  );
  return (
    <Dialog open onOpenChange={onOpenChange} keepWithoutEditRight>
      <DialogContent
        ref={dialogBox}
        fullScreen
        data-testid='media-annotation-dialog'
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        onEscapeKeyDown={(event) => {
          // Esc in a drawn text, or in a box holding words, closes only that.
          if (escapeMark(drawing.getState())) event.preventDefault();
          else leaveWordsToTheBox(event);
        }}
      >
        <DialogHeader className='shrink-0 border-b border-border'>
          <DialogTitle className='flex min-w-0 whitespace-pre'>{cutNames(t, 'canvas.mediaAnnotation.title', { name: facts.name })}</DialogTitle>
        </DialogHeader>
        <div className='flex min-h-0 flex-1'>
          <div className='flex min-w-0 flex-1 flex-col bg-background'>
            {canWrite && kind !== 'audio' ? (
              // One row as tall as the list's filter bar, the draw controls in it, so neither the rule under it nor the picture moves.
              <div data-testid='media-annotation-tools' className='shrink-0 border-b border-border px-4'>
                <div data-testid='media-annotation-tool-row' className='flex min-h-9 flex-wrap items-center gap-1 py-1'>
                  <Button type='button' variant='ghost' size='sm' data-testid='media-annotation-tool-pin' aria-pressed={tool === 'pin'}
                    aria-disabled={pictureReady ? undefined : true} className={TOOL_CLASS} onClick={() => pickTool('pin')}>
                    <MapPin className='me-1 h-4 w-4' aria-hidden='true' />
                    {t('canvas.mediaAnnotation.pin')}
                  </Button>
                  <Button type='button' variant='ghost' size='sm' data-testid='media-annotation-tool-draw' aria-pressed={tool === 'draw'}
                    aria-disabled={pictureReady ? undefined : true} className={TOOL_CLASS} onClick={() => pickTool('draw')}>
                    <Pencil className='me-1 h-4 w-4' aria-hidden='true' />
                    {t('canvas.mediaAnnotation.draw')}
                  </Button>
                  {tool === 'draw' ? <><span aria-hidden='true' className='mx-2 h-4 w-px bg-border' /><MarkControls store={drawing} /></> : null}
                </div>
              </div>
            ) : null}
            <div className='flex min-h-0 flex-1 items-center justify-center p-4 [container-type:size]'>
              <Stage
                facts={facts}
                projectId={projectId}
                listed={shown}
                labels={labels}
                selectedId={selectedId}
                onSelect={select}
                draft={listDraft}
                pending={pending}
                tool={canWrite && pictureReady ? tool : null}
                onPin={onPin}
                drawing={canWrite && kind !== 'audio' ? drawing : null}
                transport={transport}
                fps={fps}
                onVideoBinding={onVideoBinding}
                onPlayback={setPlayback}
                onAudio={setAudioElement}
                writable={canWrite}
                onPlayer={setPlayer}
              />
            </div>
            {timed && content !== undefined && duration > 0 ? (
              <div className='shrink-0 border-t border-border px-4 py-3'>
                <div className='mb-2 flex items-center gap-2 text-xs tabular-nums text-muted-foreground'>
                  <Button type='button' variant='ghost' size='icon' data-testid='media-annotation-play' aria-label={t(transport.playing ? 'timeline.pause' : 'timeline.play')} onClick={togglePlay}>
                    {transport.playing ? <Pause className='h-4 w-4' aria-hidden='true' /> : <Play className='h-4 w-4' aria-hidden='true' />}
                  </Button>
                  <MediaVolumeControl volume={transport.volume?.volume ?? 1} muted={transport.volume?.muted ?? false} disabled={transport.volume === null} onVolume={transport.volume?.set ?? noVolume} variant='ghost' size='icon' />
                </div>
                <PlaybackStrip
                  background={kind === 'video'
                    ? <FilmStrip src={content} source={presentation.source} duration={duration} aspect={(facts.width ?? 16) / (facts.height ?? 9)} />
                    : <AudioBandWaveform url={content} duration={duration} sizeBytes={facts.sizeBytes} />}
                  duration={duration}
                  presentedTime={transport.playhead}
                  liveClock={transport.liveClock}
                  onSeek={onStripSeek}
                  range={draftRange}
                  onRangeChange={canWrite ? onRangeChange : undefined}
                  rangeStep={nudgeStep(kind === 'video' ? 'video' : 'audio', fps)}
                  formatTime={formatAnnotationTime}
                  marks={<TimeMarks listed={shown} labels={labels} duration={duration} selectedId={selectedId} onSelect={select} part='tabs' film={kind === 'video'} />}
                >
                  <TimeMarks listed={shown} labels={labels} duration={duration} selectedId={selectedId} onSelect={select} part='shapes' film={kind === 'video'} pending={draftPoint} />
                </PlaybackStrip>
              </div>
            ) : null}
          </div>
          <MediaAnnotationList
            listed={listed}
            shown={shown}
            labels={labels}
            hideResolved={hideResolved}
            onHideResolved={setHideResolved}
            selectedId={selectedId}
            onSelect={select}
            store={store}
            myRole={myRole}
            viewerId={viewerId}
            canWrite={canWrite}
            timed={timed}
            draft={listDraft}
            playhead={transport.playhead}
            writeBox={writeBox}
            onStart={onStart}
            onType={onType}
            onSend={onSend}
            onCancel={onCancel}
            onToggleTime={onToggleTime}
            noticeTarget={noticeTarget}
            sendGroup={sendGroup}
            onAssign={onAssign}
          />
        </div>
        <AlertDialog open={discardAsked} onOpenChange={(open) => { if (!open) setDiscardAsked(false); }}>
          <AlertDialogContent onCloseAutoFocus={backToWriting}>
            <AlertDialogHeader><AlertDialogTitle>{t('canvas.mediaAnnotation.discardTitle')}</AlertDialogTitle></AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('canvas.mediaAnnotation.keepWriting')}</AlertDialogCancel>
              <AlertDialogAction data-testid='media-annotation-discard' variant='destructive' onClick={() => {
                write({ type: 'cancel', confirmed: true });
                endDiscard();
              }}>
                {t('canvas.mediaAnnotation.discard')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

interface TimeMarksProps {
  listed: readonly ListedMediaAnnotation<ThreadData>[];
  labels: ReadonlyMap<string, string>;
  duration: number;
  selectedId: string | null;
  onSelect: (threadId: string) => void;
  /** The shapes drawn on the track, or the tabs drawn in the row above it. */
  part: 'shapes' | 'tabs';
  /** Whether the track shows a video's frames, which a range's wash would hide in; its range is then a bar in the row above. */
  film: boolean;
  /** The point being written, in seconds; drawn on the track as a selected point (inner#2222 DD §7.1 writing). */
  pending?: number;
}

/**
 * How a note's time looks on the track.
 * @param point - Whether it is a point.
 * @param selected - Whether it is selected, or being written.
 * @param resolved - Whether it is resolved.
 * @returns Its classes.
 * @throws {never} Never.
 */
function shapeClass(point: boolean, selected: boolean, resolved: boolean): string {
  return cn(
    'pointer-events-none absolute inset-y-0 border-comment-outline',
    point ? 'w-1.5 -translate-x-1/2 border-x bg-comment-mark-active' : 'border-x bg-comment-mark',
    selected && 'border-active-border bg-comment-mark-active',
    resolved && 'opacity-50',
  );
}

/** How far apart overlapping range bars stand in the row above a filmstrip: a 4px bar and a 1px gap. */
const RANGE_ROW_PX = 5;
/** How many rows range bars are stacked in; a range past them shares the top one. */
const RANGE_ROWS = 3;

/**
 * The row each range note's bar takes above a filmstrip, the lowest one free at its start, so overlapping ranges stand
 * one above another.
 * @param listed - The listed threads.
 * @returns Each range note's row, by thread id.
 * @throws {never} Never.
 */
function rangeRows(listed: readonly ListedMediaAnnotation<ThreadData>[]): ReadonlyMap<string, number> {
  const ranges = listed.flatMap((item) => (item.anchor.time !== null && item.anchor.time.start !== item.anchor.time.end ? [{ id: item.id, ...item.anchor.time }] : []))
    .sort((a, b) => a.start - b.start);
  const ends: number[] = [];
  const rows = new Map<string, number>();
  for (const range of ranges) {
    const free = ends.findIndex((end) => end <= range.start);
    const row = free === -1 ? Math.min(ends.length, RANGE_ROWS - 1) : free;
    ends[row] = Math.max(ends[row] ?? 0, range.end);
    rows.set(range.id, row);
  }
  return rows;
}

/**
 * Every timed thread on the playback strip, at its share of the duration as the head is: on the track a point as a
 * line and a range as a band, which only show; above the track a tab over its start that names the note on hover and
 * picks it (the `WebAnimationSpace.tsx` seek bar puts its tabs above its track too).
 * @param props - The threads, the strip's length and which part to draw.
 * @returns The shapes or the tabs.
 */
const TimeMarks = React.memo(function TimeMarks({ listed, labels, duration, selectedId, onSelect, part, film, pending }: TimeMarksProps): React.JSX.Element {
  const barRows = part === 'tabs' && film ? rangeRows(listed) : null;
  return <>
    {part === 'shapes' && pending !== undefined && duration > 0
      ? <span data-testid='media-annotation-draft-mark' className={shapeClass(true, true, false)} style={{ left: `${(pending / duration) * 100}%` }} />
      : null}
    {listed.flatMap((item) => {
      const time = item.anchor.time;
      if (time === null || duration <= 0) return [];
      const left = `${(time.start / duration) * 100}%`;
      const point = time.start === time.end;
      const width = `${((time.end - time.start) / duration) * 100}%`;
      if (part === 'shapes') {
        if (!point && film) return [];
        const shape = shapeClass(point, item.id === selectedId, item.thread.resolved);
        return [<span key={item.id} data-testid={`media-annotation-band-${item.id}`} className={shape} style={point ? { left } : { left, width }} />];
      }
      const named = `${labels.get(item.id) ?? ''} ${timeLabel(time) ?? ''}`;
      const row = barRows?.get(item.id);
      return [
        ...(row === undefined ? [] : [
          <span key={`${item.id}-range`} data-testid={`media-annotation-range-${item.id}`}
            className={cn('pointer-events-none absolute h-1 rounded-full', item.thread.resolved ? 'bg-muted-foreground' : 'bg-comment-outline')}
            style={{ left, width, bottom: row * RANGE_ROW_PX }} />,
        ]),
        <StripNoteTab
          key={item.id}
          testId={`media-annotation-mark-${item.id}`}
          tipTestId={`media-annotation-mark-tip-${item.id}`}
          left={left}
          label={named}
          tip={<><span className='tabular-nums'>{named}</span> {threadSummary(item.thread)}</>}
          resolved={item.thread.resolved}
          selected={item.id === selectedId}
          portal
          onPick={() => onSelect(item.id)}
        />,
      ];
    })}
  </>;
});

/** The id prefix of a sent note's pin, which is not a thread yet. */
const PENDING_PIN = 'pending:';

interface StageProps {
  facts: MediaFacts;
  projectId: string;
  listed: readonly ListedMediaAnnotation<ThreadData>[];
  labels: ReadonlyMap<string, string>;
  selectedId: string | null;
  onSelect: (threadId: string) => void;
  draft: { anchor: { pin: { x: number; y: number } | null }; text: string } | null;
  /** Where the sent notes collab has not written yet point, drawn as they were drawn when written. */
  pending: readonly MediaAnnotationAnchor[];
  tool: PictureTool;
  onPin: (point: { x: number; y: number }) => void;
  drawing: ReturnType<typeof createMarkStore> | null;
  transport: Transport;
  fps: number;
  onVideoBinding: (snapshot: MediaPlayerVideoSnapshot) => void;
  onPlayback: (state: MediaPlaybackState) => void;
  /** Takes the audio element once it is mounted. */
  onAudio: (element: HTMLAudioElement | null) => void;
  /** Whether the user may write notes, which a sound's stage tells how to start. */
  writable: boolean;
  /** Takes the video player's handle once it is mounted. */
  onPlayer: (handle: MediaPlayerHandle | null) => void;
}

/**
 * A box of the picture's shape as large as the stage allows, so the picture fills it and what is laid over it lands
 * on the picture (`MediaFullscreen.tsx` caps its width by the height the same way).
 * @param aspect - The picture's width over its height.
 * @returns The box's style, inside the stage's size container.
 * @throws {never} Never.
 */
function fitted(aspect: number): React.CSSProperties {
  return { aspectRatio: String(aspect), width: `min(100cqw, calc(100cqh * ${String(aspect)}))` };
}

/**
 * The picture, the video or the audio's play position, with what is on the picture now laid over it.
 * @param props - The medium, its threads and its player.
 * @returns The stage.
 */
function Stage(props: StageProps): React.JSX.Element {
  const { facts, listed, labels, selectedId, onSelect, draft, pending, tool, onPin, drawing, transport, fps } = props;
  const t = useTranslation();
  // A node may carry no pixel size (stored before the media container measured it): the size the picture loads at
  // stands in, as in `MediaFullscreen.tsx`. Held with the address it was measured on.
  const [measured, setMeasured] = React.useState<{ src: string; width: number; height: number } | null>(null);
  const onDimensions = React.useCallback((size: { width: number; height: number }): void => {
    if (facts.content !== undefined && size.width > 0 && size.height > 0) setMeasured({ src: facts.content, ...size });
  }, [facts.content]);
  // The address that failed to load, so a new picture starts over (`MediaFullscreen.tsx`).
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const onLoadFailed = React.useCallback((): void => setFailedSrc(facts.content ?? null), [facts.content]);
  const failed = facts.content !== undefined && failedSrc === facts.content;
  // While playing, the picture follows the presented frame without re-rendering the dialog.
  const shownTime = useShownTime(transport.liveClock, transport.playhead) ?? transport.playhead;
  // Which threads are on the picture changes only at their frames, while the playhead moves every frame: the layers
  // are rebuilt only when that set does.
  const onPictureKey = listed
    .filter((item) => showsOnPicture(item.anchor, { kind: facts.kind, playhead: shownTime, fps, selected: item.id === selectedId }))
    .map((item) => item.id)
    .join(' ');
  const pendingKey = pending
    .map((anchor, index) => (showsOnPicture(anchor, { kind: facts.kind, playhead: shownTime, fps, selected: false }) ? String(index) : ''))
    .join(' ');
  const layers = React.useMemo(() => {
    const ids = new Set(onPictureKey.split(' '));
    const onPicture = listed.filter((item) => ids.has(item.id));
    const shownPending = new Set(pendingKey.split(' '));
    const sent = pending.filter((_, index) => shownPending.has(String(index)));
    return {
      pins: [
        ...onPicture.flatMap((item): PicturePin[] => (item.anchor.pin === null ? [] : [{ id: item.id, label: labels.get(item.id) ?? '', ...item.anchor.pin }])),
        ...sent.flatMap((anchor, index): PicturePin[] => (anchor.pin === null ? [] : [{ id: `${PENDING_PIN}${String(index)}`, label: '', ...anchor.pin }])),
      ],
      marks: [...onPicture.filter((item) => item.id !== selectedId).flatMap((item) => item.anchor.marks), ...sent.flatMap((anchor) => anchor.marks)],
      selectedMarks: onPicture.find((item) => item.id === selectedId)?.anchor.marks ?? [],
    };
  }, [onPictureKey, listed, labels, selectedId, pending, pendingKey]);
  // A sent note's pin is not a thread yet, so pressing it selects nothing.
  const selectWritten = React.useCallback((id: string): void => {
    if (!id.startsWith(PENDING_PIN)) onSelect(id);
  }, [onSelect]);
  const overlay = (
    <MediaAnnotationPicture
      pins={layers.pins}
      marks={layers.marks}
      selectedMarks={layers.selectedMarks}
      selectedId={selectedId}
      onSelect={selectWritten}
      draftPin={draft?.anchor.pin ?? null}
      tool={tool}
      onPin={onPin}
      drawing={drawing}
    />
  );
  if (facts.content === undefined) return <p className='text-sm text-muted-foreground'>{t('canvas.mediaAnnotation.none')}</p>;
  if (facts.kind === 'audio') {
    return (
      <div className='flex flex-col items-center gap-2 text-muted-foreground'>
        {/* No `controls`: the dialog draws its own play button and strip. */}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption -- user-uploaded asset; no caption track until caption authoring lands. */}
        <audio ref={props.onAudio} src={facts.content} preload='metadata' onError={onLoadFailed} />
        {failed ? <p data-testid='media-annotation-load-failed' className='text-sm'>{t('common.mediaViewer.loadFailed')}</p>
          : <span className='text-3xl tabular-nums text-foreground'>{timeLabel({ start: shownTime, end: shownTime })}</span>}
        {!failed && props.writable ? <p data-testid='media-annotation-audio-hint' className='text-xs'>{t('canvas.mediaAnnotation.audioHint')}</p> : null}
      </div>
    );
  }
  const size = facts.width !== undefined && facts.height !== undefined ? { width: facts.width, height: facts.height }
    : measured?.src === facts.content ? measured : undefined;
  const aspect = size === undefined ? undefined : size.width / size.height;
  if (facts.kind === 'image') {
    // Until it has loaded the picture takes nothing laid over it, and until its shape is known it keeps its own, held to
    // the stage. Loading and failing look as in `MediaFullscreen.tsx`.
    const loaded = measured?.src === facts.content;
    return (
      <div className={cn('relative max-h-full max-w-full', aspect === undefined && !loaded && 'min-h-40 min-w-40')} style={aspect === undefined ? undefined : fitted(aspect)}>
        {failed ? <p data-testid='media-annotation-load-failed' className='px-4 py-8 text-sm text-muted-foreground'>{t('common.mediaViewer.loadFailed')}</p> : null}
        <img src={facts.content} alt='' draggable={false}
          className={failed ? 'hidden' : aspect === undefined ? 'max-h-full max-w-full' : 'h-full w-full object-contain'}
          onLoad={(event) => onDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          onError={onLoadFailed} />
        {loaded || failed ? null : <Skeleton data-testid='media-annotation-skeleton' className='absolute inset-0 rounded-none' />}
        {loaded ? overlay : null}
      </div>
    );
  }
  // The dialog draws its own play button, strip and volume, so the player's bar stays hidden (as `VideoNode.tsx` hides
  // it under a crop box).
  return (
    <div className='w-full max-w-5xl' style={aspect === undefined ? undefined : fitted(aspect)}>
      <PresentedMediaPlayer
        ref={props.onPlayer}
        projectId={props.projectId}
        src={facts.content}
        size={size}
        duration={facts.duration || undefined}
        controlsHidden
        onDimensions={onDimensions}
        onVideoBinding={props.onVideoBinding}
        onPlayback={props.onPlayback}
      >
        {overlay}
      </PresentedMediaPlayer>
    </div>
  );
}
