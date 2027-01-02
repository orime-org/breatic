// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Canvas node **view** layer — the component-facing projection of the
 * shared wire contract `CanvasNodeFields`.
 *
 * Two layers, one source of truth:
 *   - **wire** = `@breatic/shared`'s `CanvasNodeFields` (the Yjs Y.Map
 *     shape; a flat field bag; what Collab / Worker read and write).
 *   - **view** = the narrowed, per-modality types below (what the node
 *     components render). `toNodeView` is the single bridge between them.
 *
 * The view deliberately differs from the wire in three places, so each
 * component receives exactly what it renders:
 *   - `handling` is derived from the node's task counts: whether a task is
 *     writing to it. A node shows no task state (inner#888 §7.8).
 *   - `content` is the unified primary payload (URL or text body) — the
 *     old frontend split this into `url` (assets) vs `content` (text).
 *   - `createdAt` on an annotation is an epoch-ms `number` (the wire's
 *     canonical timestamp), not an ISO string.
 *
 * The node's type lives once, on the node: `toNodeView` pairs the wire `type`
 * with its view (`TypedNodeView`), and checking `type` narrows `data`. Every
 * wire `type` has a view (the 6 content modalities, `annotation`, and
 * `group`); `toNodeView` returns `null` only for a dirty or unknown `type`.
 *
 * Content views also project the Generate panel's inputs (model /
 * paramsByModel / mode / modelByMode); the prompts are fragments, read
 * through the canvas-space getters. The Generate panel reads the inputs via
 * the view (panel-view-model consumes `CanvasNodeView.data`, which IS this
 * view), and writes back to the wire through the canvas-space setters.
 */

import type {
  AnnotationReply,
  CanvasNodeFields,
  NodeTaskCounts,
  NodeType,
  NodeResultCell,
  OutputCount,
} from '@breatic/shared';
import { videoToolNodeAssetUrls } from '@web/data/video-tool-node-data';
import { draftInfoSchema, poseSceneOf, withCurrentModelNames, type DraftInfo, type PoseScene } from '@breatic/shared';

/** The 6 content modalities that own a renderable payload. */
export type Modality = 'text' | 'image' | 'audio' | 'video' | '3d' | 'web';

/** Fields shared by every node view (content + annotation). */
interface NodeViewCommon {
  /**
   * User-driven manual lock — drives the lock indicator + blocks editing.
   * Optional in the view (the node body takes `locked` as its own optional
   * prop); `toNodeView` always populates it from the required wire field.
   */
  locked?: boolean;
}

/** Fields shared by every content-node view. */
interface ContentNodeViewBase extends NodeViewCommon {
  /** Media retained by persisted mini-tool drafts; derived from the wire scalars. */
  miniToolAssetUrls?: string[];
  /**
   * What the ledger judged this node's file to be, and counted its bytes at
   * (#240). Absent for a node stored before the ledger reported them, and for
   * a text node, which holds no file.
   *
   * The Understand gate reads both: a format the endpoint cannot read and a
   * file over the ceiling are refused in the browser, before anything is
   * built.
   */
  mimeType?: string;
  sizeBytes?: number;
  /**
   * Editable display name shown in the node name header (its default is
   * named in the creator's interface language). Optional in the view (like `locked`) so component tests that
   * only exercise the body need not spell it out; `toNodeView` always
   * populates it from the required wire `data.name`.
   */
  name?: string;
  /**
   * Whether a task is writing to this node (inner#888 §7.8). Derived from
   * `taskCounts` by {@link deriveHandling}; it guards deletion and focus
   * picks, and is drawn nowhere on the node.
   */
  handling: boolean;
  /**
   * How many tasks this node carries in each state (#186 §7.1). The counts
   * column outside the node renders them. Absent on a node the document has
   * never opened a task for.
   */
  taskCounts?: NodeTaskCounts;
  /**
   * The generation template node this node was placed as (inner#1345); the
   * generate panel recognises an applied template's nodes by it.
   */
  templateNode?: CanvasNodeFields['data']['templateNode'];
  // Generate panel inputs (model revision 2026-06-15) — a content node can
  // carry the Generate action's collaborative inputs. All optional: a node
  // with no Generate history simply omits them.
  /** Selected model id. */
  model?: string;
  /**
   * Generation sub-mode (wire `data.mode`) — the manual toggle state, one
   * value set per modality (image: `t2i` / `i2i` / `panorama`). Projected so the
   * Generate panel reads it via the view like model / paramsByModel.
   */
  mode?: string;
  /**
   * Per-mode memory of the last-chosen model name (wire `data.modelByMode`),
   * keyed by generation sub-mode. Drives model restoration on a mode toggle.
   */
  modelByMode?: Record<string, string>;
  /**
   * Per-model params (wire `data.paramsByModel`, #1948), keyed by model id.
   * Each record is exactly that model's declared param set; selecting a model
   * restores its own record rather than inheriting the outgoing model's.
   */
  paramsByModel?: Record<string, Record<string, unknown>>;
  /** Whether a video node writes its shots out (wire `data.multiShot`, inner#2192). */
  multiShot?: boolean;
  /**
   * Style images of an image or video node (inner#826, inner#828, wire
   * `data.styleImageUrls`):
   * pick-time copies in pick order; read through `readSlotPicks`.
   */
  styleImageUrls?: string[];
  /**
   * First-frame image URL for image-to-video (#1896, wire
   * `data.firstFrameUrl`) — a pick-time COPY of the clicked image's URL, no
   * relationship to the upstream node. The video panel renders it in its
   * first-frame slot and sends it as `params.image` at execute time.
   */
  firstFrameUrl?: string;
  /**
   * End-frame image URL for the first-last frame mode (#1904, wire
   * `data.endFrameUrl`) — a pick-time COPY on the same terms as
   * `firstFrameUrl`. The video panel renders it in its end-frame slot and
   * sends it as `params.end_image` at execute time.
   */
  endFrameUrl?: string;
  /**
   * Character image URL for the modes that animate a person — image animation
   * (#1918) and the talking head (#1935) — wire `data.characterImageUrl`. A
   * pick-time COPY on the same terms as `firstFrameUrl`. Sent as
   * `params.image` at execute time; kept apart from the first frame because a
   * pick survives a mode switch.
   */
  characterImageUrl?: string;
  /**
   * The driving video for the image-animation mode (#1918, wire
   * `data.drivingVideo`) — `url` is sent as `params.video` at execute time,
   * `cover` is the poster the toolbar shows for it. One field, so the pair
   * converges as a unit under concurrent picks.
   */
  drivingVideo?: { url: string; cover?: string };
  /**
   * The driving audio for the talking-head mode (#1935, wire
   * `data.drivingAudio`) — `url` is sent as `params.audio` at execute time.
   * Same one-field shape as `drivingVideo` above and for the same reason;
   * `cover` is always absent, since an audio node has no poster to copy.
   */
  drivingAudio?: { url: string; cover?: string };
  /**
   * The voice to clone for the audio panel's voice-cloning mode (#1960 PR2,
   * wire `data.refAudio`) — `url` is sent as `params.audio` at execute time.
   * Its own field although it shares that param with `drivingAudio`: the two
   * are picked on different panels for different jobs, and a pick survives a
   * mode switch. `cover` is always absent, as with `drivingAudio`.
   */
  refAudio?: { url: string; cover?: string };
  /** The recording whose voice a model changes (inner#2478, wire `data.sourceRecording`) — sent as `params.source_audio`. */
  sourceRecording?: { url: string; cover?: string };
  /**
   * The talking-head sources beyond a portrait and one track (#2156, wire
   * `data.sourceVideo` / `leftAudio` / `rightAudio`) — sent as `params.video`
   * / `left_audio` / `right_audio`.
   */
  sourceVideo?: { url: string; cover?: string };
  leftAudio?: { url: string; cover?: string };
  rightAudio?: { url: string; cover?: string };
  /**
   * The music and sound references (#1960, #2156; wire `data.musicSong` /
   * `coverSong` / `musicMelody` / `musicVocal` / `soundVideo`) — sent as
   * `params.song` / `audio` / `melody` / `vocal` / `video`.
   */
  musicSong?: { url: string; cover?: string };
  coverSong?: { url: string; cover?: string };
  musicMelody?: { url: string; cover?: string };
  musicVocal?: { url: string; cover?: string };
  soundVideo?: { url: string; cover?: string };
  /** The picture music takes its mood from (#2156, wire `data.moodImageUrl`) — sent as `params.image`. */
  moodImageUrl?: string;
}

// No body here, on purpose (#1774). The text is a shared fragment on the
// node, and keeping it out of this projection is what makes a keystroke
// change nothing the canvas compares — so no OTHER node re-renders while
// somebody types. The node being typed in does re-render, by construction:
// it subscribes to its own body. Whoever displays it subscribes through
// `useTextBody`.
export type TextNodeView = ContentNodeViewBase;

/** What a picture, video or sound node keeps of its runs that made several results (inner#2037). */
export interface RunResultsView {
  /** How many results the panel's next run asks for. */
  outputCount?: OutputCount;
  /** Every result of the last such run, in cell order. */
  results?: NodeResultCell[];
  /** The cell the node shows. */
  selectedResult?: number;
  /** The draft the shown result is (inner#2410, inner#2425). */
  draft?: DraftInfo;
}

export interface ImageNodeView extends ContentNodeViewBase, RunResultsView {
  /** Image asset URL. */
  content?: string;
  /**
   * Intrinsic pixel dimensions, as the ledger measured them at ingest (#209).
   * On a node with no content yet they are the size a tool's result is
   * planned to have. Absent for a row stored before the media container ran,
   * or one it could not answer for — the node then measures what it loaded.
   */
  width?: number;
  height?: number;
  /** The figures of a pose image (inner#1827). */
  pose?: PoseScene;
}

export interface AudioNodeView extends ContentNodeViewBase, RunResultsView {
  /** Audio asset URL. */
  content?: string;
  /** Duration in seconds. */
  duration?: number;
}

export interface VideoNodeView extends ContentNodeViewBase, RunResultsView {
  /** Video asset URL. */
  content?: string;
  /** Poster / first-frame thumbnail URL. */
  coverUrl?: string;
  /** Duration in seconds. */
  duration?: number;
  /** Intrinsic pixel dimensions from the ledger (#209). See ImageNodeView. */
  width?: number;
  height?: number;
  /** The Motion result this video was exported from (#1490). */
  sourceAnimation?: { spaceId: string; executionId: string; videoUrl: string };
}

export interface ThreeDNodeView extends ContentNodeViewBase {
  /** .glb / .gltf / .usdz model URL. */
  content?: string;
}

export interface WebNodeView extends ContentNodeViewBase {
  /** External page URL embedded in a sandboxed iframe. */
  content?: string;
}

export interface AnnotationNodeView extends NodeViewCommon {
  /** Message body. */
  content: string;
  /** Author user id (sticky, set at creation; never transferred). */
  createdBy: string;
  /** Creation time as epoch ms. */
  createdAt: number;
  /** When the body was last rewritten, epoch ms. Absent until it is edited. */
  editedAt?: number;
  /** The replies under it, oldest first. Empty on a sticky nobody answered. */
  replies: AnnotationReply[];
}

/**
 * Group container view (model revision 2026-06-15) — a canvas region that
 * holds other nodes. A core feature; the full grouping interactions
 * (marquee-group, lock-move, ReactFlow `parentId` containment) land in the
 * dedicated group slice. This view carries what the container renders.
 */
export interface GroupNodeView extends NodeViewCommon {
  /** Group display name shown in the group header; an unnamed group shows `canvas.defaultName.group`. */
  name?: string;
  /**
   * Authoritative group width/height (group redesign 2026-06-23 — the group is
   * now a manual-size box, Figma-Frame-style) — the group's canvas footprint,
   * rendered directly instead of derived from members. Members bind back via
   * their own top-level `parentId`.
   */
  width?: number;
  height?: number;
  /** Group container tint. */
  backgroundColor?: string;
}

/** Any of the 6 content-node views (excludes the annotation sticky). */
export type ContentNodeView =
  | TextNodeView
  | ImageNodeView
  | AudioNodeView
  | VideoNodeView
  | ThreeDNodeView
  | WebNodeView;

/** Any node's view. Which one it is comes from the node's `type`. */
export type NodeView = ContentNodeView | AnnotationNodeView | GroupNodeView;

/** The view each node type renders: one entry per `NodeType` (a missing one fails `TypedNodeView`). */
export interface NodeViewOf {
  text: TextNodeView;
  image: ImageNodeView;
  audio: AudioNodeView;
  video: VideoNodeView;
  '3d': ThreeDNodeView;
  web: WebNodeView;
  annotation: AnnotationNodeView;
  group: GroupNodeView;
}

/** A node's type paired with its view: checking `type` narrows `data`. */
export type TypedNodeView = { [T in NodeType]: { type: T; data: NodeViewOf[T] } }[NodeType];

/**
 * A node by id with its type and view. A function that tells node types apart
 * takes this: `Pick` / `Omit` over `CanvasNodeView` do not distribute over the
 * union, so they lose the pairing of `type` and `data`.
 */
export type NodeRef = TypedNodeView & { id: string };

/**
 * Reads an xyflow node as the typed view it was built from.
 *
 * Every flow node on the canvas is built from `toNodeView`'s result
 * (`canvas-space.ts`), which drops an unknown `type`, so the cast holds; xyflow
 * only types `type` as a string and `data` loosely.
 * @param node - The xyflow node, or its props.
 * @param node.type - Its type.
 * @param node.data - Its view.
 * @returns Its type paired with its view.
 */
export function typedViewOf(node: { type?: string; data: unknown }): TypedNodeView {
  return { type: node.type, data: node.data } as TypedNodeView;
}

/**
 * Whether a task is writing to this node (inner#888 §7.8): anything still
 * running. Whether one has run past its deadline is settled server-side when
 * somebody reads the node's task list (#186 §4.6), never by whoever is
 * looking at the node.
 * @param data - The wire data fields carrying `taskCounts`.
 * @returns True while a task on this node is running.
 */
export function deriveHandling(
  data: Pick<CanvasNodeFields['data'], 'taskCounts'>,
): boolean {
  return (data.taskCounts?.running ?? 0) > 0;
}

/**
 * A node's stored results when every cell is one the canvas can draw: a done cell with a content address, a failed
 * cell with its reason (inner#2037). The view, the clipboard and a split all read the field through this one guard.
 * @param value - The stored `results` field.
 * @returns The cells, or undefined when the field is not an array of valid cells.
 */
export function validResultCells(value: unknown): NodeResultCell[] | undefined {
  return Array.isArray(value) && value.every(isResultCell) ? value : undefined;
}

/**
 * Whether a stored value is a result cell the canvas can draw.
 * @param cell - One stored cell.
 * @returns True for a done cell holding a content string or a failed cell holding a reason string.
 */
function isResultCell(cell: unknown): cell is NodeResultCell {
  if (typeof cell !== 'object' || cell === null) return false;
  const { status, result, reason } = cell as { status?: unknown; result?: unknown; reason?: unknown };
  if (status === 'failed') return typeof reason === 'string';
  return status === 'done' && typeof result === 'object' && result !== null && typeof (result as { content?: unknown }).content === 'string';
}

/**
 * A stored draft info the canvas can read: every field of a draft result (inner#2410, inner#2425). The node, a
 * history row's metadata and a clipboard all read it through this one guard.
 * @param value - The stored value.
 * @returns The draft, or undefined when the value is no draft.
 */
export function validDraft(value: unknown): DraftInfo | undefined {
  // The stored value itself, so a node's data keeps its identity for the memos that read it.
  return draftInfoSchema.safeParse(value).success ? (value as DraftInfo) : undefined;
}

/**
 * The run fields a picture, video or sound node carries to its strip and its panel (inner#2037).
 * @param data - The node's wire data.
 * @returns The fields it holds.
 */
function runResultsOf(data: CanvasNodeFields['data']): RunResultsView {
  // A stored run the canvas cannot draw cell by cell is no run of results at all, and nothing points into it.
  const results = validResultCells(data.results);
  const draft = validDraft(data.draft);
  return {
    ...(data.outputCount !== undefined && { outputCount: data.outputCount }),
    ...(results !== undefined && { results }),
    ...(results !== undefined && data.selectedResult !== undefined && { selectedResult: data.selectedResult }),
    ...(draft !== undefined && { draft }),
  };
}

/**
 * Projects a wire `CanvasNodeFields` into the narrowed view its
 * component renders. Every known `type` maps to a view; returns `null`
 * only for a dirty / unknown `type` — the caller treats `null` as "skip
 * this node" rather than crashing.
 * @param fields - The wire node fields read from the canvas Yjs doc.
 * @returns The type paired with its view, or `null` when the type is unknown.
 */
export function toNodeView(fields: CanvasNodeFields): TypedNodeView | null {
  const { type } = fields;
  // A node saved on a retired model reads as its replacement until collab
  // stores it so (#1521); every panel read and write goes through this view.
  const data = withCurrentModelNames(fields.data);
  const locked = data.locked;
  const miniToolAssetUrls = videoToolNodeAssetUrls(data);
  // Common content-view fields: the editable name (node name header), the
  // derived handling flag, and the Generate panel inputs (model / mode /
  // modelByMode / paramsByModel) — the panel reads these via the view and
  // writes back to the wire through the canvas-space setters.
  const contentCommon = {
    ...(miniToolAssetUrls.length > 0 ? { miniToolAssetUrls } : {}),
    name: data.name,
    handling: deriveHandling(data),
    // What the ledger judged off the bytes that landed. The Understand gate
    // reads both before it builds anything; absent for a node stored before
    // the ledger reported them.
    mimeType: data.mimeType,
    sizeBytes: data.size,
    taskCounts: data.taskCounts,
    locked,
    model: data.model,
    mode: data.mode,
    modelByMode: data.modelByMode,
    paramsByModel: data.paramsByModel,
    multiShot: data.multiShot,
    styleImageUrls: data.styleImageUrls,
    firstFrameUrl: data.firstFrameUrl,
    endFrameUrl: data.endFrameUrl,
    characterImageUrl: data.characterImageUrl,
    drivingVideo: data.drivingVideo,
    drivingAudio: data.drivingAudio,
    refAudio: data.refAudio,
    sourceRecording: data.sourceRecording,
    sourceVideo: data.sourceVideo,
    leftAudio: data.leftAudio,
    rightAudio: data.rightAudio,
    musicSong: data.musicSong,
    coverSong: data.coverSong,
    musicMelody: data.musicMelody,
    musicVocal: data.musicVocal,
    soundVideo: data.soundVideo,
    moodImageUrl: data.moodImageUrl,
    templateNode: data.templateNode,
  };
  switch (type) {
    case 'text':
      return { type: 'text', data: { ...contentCommon } };
    case 'image': {
      const pose = poseSceneOf(data.pose);
      return {
        type: 'image',
        data: {
          content: data.content,
          width: data.mediaWidth,
          height: data.mediaHeight,
          ...(pose !== undefined && { pose }),
          ...runResultsOf(data),
          ...contentCommon,
        },
      };
    }
    case 'audio':
      return { type: 'audio', data: { content: data.content, duration: data.duration, ...runResultsOf(data), ...contentCommon } };
    case 'video':
      return {
        type: 'video',
        data: {
          content: data.content,
          coverUrl: data.coverUrl,
          duration: data.duration,
          width: data.mediaWidth,
          height: data.mediaHeight,
          ...(data.sourceAnimation === undefined ? {} : { sourceAnimation: data.sourceAnimation }),
          ...runResultsOf(data),
          ...contentCommon,
        },
      };
    case '3d':
      return { type: '3d', data: { content: data.content, ...contentCommon } };
    case 'web':
      return { type: 'web', data: { content: data.content, ...contentCommon } };
    case 'annotation':
      return {
        type: 'annotation',
        data: {
          content: data.content ?? '',
          createdBy: data.createdBy,
          createdAt: data.createdAt,
          editedAt: data.editedAt,
          // Oldest first, settled here rather than in the document. Two people
          // replying in the same sync window converge on an order Yjs decides
          // from their client ids: measured on yjs 13.6.32, the same pair of
          // pushes lands `newer, older` one way round and `older, newer` with
          // the ids swapped. The id breaks a tie so two boards agree when the
          // stamps do.
          //
          // `?? []` narrows what the document hands back, not a sticky without
          // a container: every sticky is born holding one (`buildDataMap`), and
          // nothing removes it.
          replies: [...(data.replies ?? [])].sort(
            (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
          ),
          locked,
        },
      };
    case 'group':
      return {
        type: 'group',
        data: {
          name: data.name,
          width: data.width,
          height: data.height,
          backgroundColor: data.backgroundColor,
          locked,
        },
      };
    default:
      return null;
  }
}

/**
 * Narrows a node view to a content view, absent views included.
 *
 * `handling` is a required field on every content view and carried by neither
 * the annotation sticky nor the group container, so it tells all three apart
 * at runtime. Every Generate panel asks this of the node it is open on — the
 * generate inputs it reads live on content views alone — which is why it is
 * here rather than in one of them.
 * @param data - The node view to narrow, or nothing.
 * @returns The content view, or undefined for annotation / group / missing.
 */
export function asContentView(
  data: NodeView | undefined,
): ContentNodeView | undefined {
  return data && 'handling' in data ? data : undefined;
}
