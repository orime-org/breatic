// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { VideoToolAnalysisRef, VideoToolDraftFields } from '@shared/mini-tools/video-draft.js';
import type { OutputCount } from '@shared/output-count.js';
import type { PoseScene } from '@shared/canvas/pose.js';

/**
 * Canvas node types shared between frontend, Collab, and server.
 *
 * Each project has one Yjs document containing nodesMap (Y.Map<nodeId, Y.Map>)
 * + edgesMap (Y.Map<edgeId, Y.Map>). A node carries no task state of its own:
 * its task counts are the whole of what the document says about its
 * tasks (#186).
 */

/**
 * Top-level key of the canvas document's node map.
 *
 * Every process that reaches into a canvas document reads it through this
 * name, so a reader and a writer cannot end up on two different maps: the
 * browser writes the nodes, collab writes what the server recounted, and a
 * mismatch between them is invisible — the reader finds no node and silently
 * leaves it alone.
 */
export const CANVAS_NODES_KEY = 'nodesMap';

/**
 * Node-data keys of a retired feature that old documents still hold: the focus
 * crop's crops (`focusImages`), its uploads in flight (`focusUploads`) and the
 * video crops collab handled (`focusCropOutcomes`). They stay in the stored
 * data but are never shown, copied or sent to a model.
 */
export const RETIRED_NODE_FIELDS = ['focusImages', 'focusUploads', 'focusCropOutcomes'] as const;

/**
 * Node modality — semantic names (replaced the legacy numeric codes
 * `'1001'..'1004'` on 2026-06-15). The 6 content modalities (text / image /
 * audio / video / 3d / web) own a renderable payload; `annotation` is a
 * collaboration sticky (text via `data.content`, author via `data.createdBy`);
 * `group` contains other nodes. There is no `generative` type — Generate is a
 * toolbar action on a content node, not a node type (model revision
 * 2026-06-15).
 */
export type NodeType =
  | 'text'
  | 'image'
  | 'audio'
  | 'video'
  | '3d'
  | 'web'
  | 'annotation'
  | 'group';

/**
 * The modalities that offer Generate — image and video (#1896), audio
 * (#1960). Text is planned (#1778) but not built, so it stays out: a node
 * created while this said yes would carry a prompt container forever after,
 * and the menu item would open nothing.
 *
 * That container is also why an audio node created before #1960 has none:
 * seeding happens at creation and nothing backfills, so those nodes have no
 * prompt to type into and the panel says so rather than showing an editor
 * whose text goes nowhere.
 *
 * This list IS the product decision. `canGenerate` reads it rather than
 * comparing against literals, so its body answers the question its name asks
 * and another modality is one more entry here rather than another clause
 * somewhere.
 */
const GENERATIVE_MODALITIES: readonly NodeType[] = ['image', 'video', 'audio'];

/**
 * Whether a node of this modality offers Generate.
 *
 * Two places must agree on this — the canvas gates the Generate menu item on
 * it, and node creation seeds a prompt container only for nodes that can use
 * one — so it lives here, the one package both of them sit above.
 *
 * It answers ONLY whether a modality generates. **It never says which panel
 * opens**, even though image and video have separate panels (user 2026-08-08):
 * this package is shared with the backend and must not know what a frontend
 * panel is, and the consumer that seeds prompt containers does not care which
 * one would open. That routing lives in the panel opener, which takes the node
 * type and decides there.
 * @param type - The node's modality.
 * @returns True when a node of this modality offers Generate.
 */
export function canGenerate(type: NodeType): boolean {
  return GENERATIVE_MODALITIES.includes(type);
}

/**
 * Node-type connection rules (user-ratified 2026-07-10, batch spec §9.1).
 *
 * "A connection IS a reference" — so what may wire into a node's input is a
 * PRODUCT rule, not a graph nicety. Sources that can't feed a target's
 * generation are rejected at the wire level (drag preview, drop commit, and
 * pick-mode click all consult this), instead of being accepted and then
 * silently dropped at execute time — the contradictory dead-end the
 * adversarial pass surfaced. User-ratified whitelists:
 *
 *   image input ← image (i2i source) + text (prompt content)
 *   video input ← text + video + audio + image (all content modalities)
 *   text  input ← text + video + audio + image
 *   audio input ← text + audio (user 2026-09-22: an edge says one piece of
 *                 audio is what the next one is made from, and that reading
 *                 stands whether or not the pool can carry a mention of it)
 *                 + video + image (inner#1825: the scoring, foley and
 *                 mood-from-picture models read them from their slots)
 *
 * 3d / web have no ratified input rule yet and keep the current
 * anything-connects behavior (extend INPUT_WHITELIST when theirs land).
 *
 * It lives here rather than beside the canvas because the agent proposes
 * edges too (#263), and the tool that judges a proposal sits in a library
 * package that cannot reach into the frontend. Two copies of a ratified
 * product rule drift apart the first time the whitelist changes.
 */
const INPUT_WHITELIST: Partial<Record<NodeType, ReadonlySet<string>>> = {
  image: new Set<string>(['image', 'text']),
  video: new Set<string>(['text', 'video', 'audio', 'image']),
  text: new Set<string>(['text', 'video', 'audio', 'image']),
  audio: new Set<string>(['text', 'audio', 'video', 'image']),
};

/**
 * Decides whether a source node's output may wire into a target node's input.
 *
 * Kinds are read from Yjs-synced node data, so both arguments are treated as
 * untrusted strings: an unknown source kind fails CLOSED against a whitelisted
 * target (it is not on the list) and open against an unrestricted one.
 * @param sourceKind - The source (upstream) node's modality.
 * @param targetKind - The target (downstream) node's modality.
 * @returns Whether the connection is allowed.
 * @throws {never} Never.
 */
export function canConnect(
  sourceKind: NodeType | string,
  targetKind: NodeType | string,
): boolean {
  const whitelist = Object.hasOwn(INPUT_WHITELIST, targetKind)
    ? INPUT_WHITELIST[targetKind as NodeType]
    : undefined;
  return whitelist === undefined || whitelist.has(sourceKind);
}

/**
 * How long a node's name may be, in characters.
 *
 * The rename input stops at this and the commit clips to it, so it is also
 * the longest name a user can give a node by hand. It lives here beside the
 * connection rule for the same reason that one does: the agent proposes names
 * too (#263), and the tool judging a proposal sits in a library package that
 * cannot reach into the frontend. A name past this is one nobody could have
 * typed, and the first rename shortens it without saying so.
 */
export const MAX_NODE_NAME_LEN = 30;

/**
 * Attachment reference stored in a node's `attachments` array — a plain
 * array value on the data Y.Map (node data holds plain values only, see
 * the web `buildDataMap`).
 */
export interface AttachRef {
  id: string;
  url: string;
  name: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

/**
 * One reply under an annotation, stored in the sticky's `replies` Y.Array
 * (#1881) and serialized to this plain shape by `toJSON()`.
 *
 * The author is a user id and nothing more. A name or an avatar stored here
 * would be a second copy of what the project roster already answers, and it
 * would keep saying whatever was true the day the reply was written.
 *
 * Frontend-owned: the backend never reads or writes it. It lives here because it is part of the wire shape of a node's data, and
 * that shape is described in one place.
 */
export interface AnnotationReply {
  /** Stable id, minted by the client that posts it. */
  id: string;
  /** The words, as markdown source. */
  content: string;
  /** Author's user id. */
  createdBy: string;
  /** When it was posted, epoch milliseconds. */
  createdAt: number;
  /** When it was last rewritten. Absent until someone edits it. */
  editedAt?: number;
}

// ── Content-node Generate: references + prompt ───────────
//
// The generative node's reference rail is NOT a stored field. A connection is
// a reference (a canvas edge `source → target` means `source` is a reference
// input for `target`), so the rail is derived live from the node's incoming
// edges — single source of truth = the edges map, zero drift (see the web
// `deriveReferences` helper). The prompt is stored as opaque `Y.XmlFragment`s,
// one per mode (`data.prompts`, typed `unknown` on the wire). Their structured shape is a
// FRONTEND rendering concern that never crossed this boundary: the backend
// only ever reads the prompt as plain text via `extractPromptText`, never the
// chip structure. (Web once carried a `prompt-types` module describing that
// shape; it had no consumers and was deleted in #1952 — the live chip
// attributes are the ones on `reference-mention.tsx`.)
//
// ── Text-node body ───────────────────────────────────────
//
// A text node's words live in `data.body`, an opaque `Y.XmlFragment` seeded
// when the node is created, so two people typing in one node merge character
// by character instead of overwriting each other. It is absent from the
// interface below for the same reason `prompts` carries no structured type: a
// live collaborative object is not wire data, and this interface describes
// what the wire carries. Read it through the web helpers `getTextBody` /
// `bodyToPlainText`; the shape written into it is `writePlainTextIntoBody`,
// which lives in this package beside `canvas/text-body.ts` because both
// writers need it — the browser's own landing and the server's, which
// reaches the document through collab.
//
// `content` below is dead for a text node: nothing writes it (a landing task
// puts its words in the body instead) and nothing reads it (the view
// projection omits it for text, the clipboard reads the body). Nodes older
// than this feature still carry a value there, and it stays unread — before
// launch we do not serve legacy data.

/**
 * Documents the keys on each node's Y.Map in the canvas document.
 *
 * One content-node model (model revision 2026-06-15): a content node
 * (text / image / audio / video / 3d / web) carries its payload
 * (content / coverUrl / etc.) AND its Generate inputs
 * (prompt / model / mode / references / param records) — Generate is a toolbar
 * action, not a separate node type. `annotation` is a sticky; `group`
 * contains other nodes. All node types share the state machine and core
 * fields.
 */
export interface CanvasNodeFields {
  /** Stable node ID (frontend-generated UUID v4, immutable after creation). */
  id: string;
  /** Node modality — see {@link NodeType}. Semantic names (2026-06-15). */
  type: NodeType;
  /** Canvas coordinates. Y.Map { x, y } at runtime. */
  position: { x: number; y: number };
  /**
   * Containing Group id — set on a member node to bind it to its Group
   * (ReactFlow `parentId` convention). When present, `position` is relative
   * to that Group's top-left; absent for top-level nodes. Structural: it sits
   * alongside `position`, NOT inside `data` (which `toNodeView` narrows per
   * modality and would drop it). Added in the group redesign
   * (2026-06-23) — replaces the auto-container model where a group derived its
   * members from `data.childIds`.
   */
  parentId?: string;
  /** Nested data Y.Map at runtime. */
  data: VideoToolDraftFields & Partial<Record<`miniToolAnalysis:${string}`, VideoToolAnalysisRef>> & {
    /** Display label. */
    name: string;

    // ─── Audit / lifecycle metadata (v13, all node types) ─────
    /** Creation time as epoch ms. Set once at node creation; never updated. */
    createdAt: number;
    /** User id who created the node. Set once at creation; never updated. */
    createdBy: string;
    /**
     * User-driven manual lock (spec §10.13.6). Only the user UI toggles
     * this; no server-side path writes it. When `true`, the node is
     * undeletable and its `content` is immutable.
     */
    locked: boolean;

    // ─── Tasks (all node types) ─────────────────────────────
    /**
     * How many tasks this node carries in each state (#186) — the whole of
     * what the document says about them. The server recounts after every
     * change and collab replaces this object; there are no entries, no ids
     * and no increments here, so nothing can be applied to the wrong row.
     *
     * Absent on a node no task has ever touched, which reads as four zeros.
     * The details behind these numbers live in the `node_tasks` table and
     * reach the browser only when somebody opens the task list.
     */
    taskCounts?: NodeTaskCounts;
    /**
     * The stream id of the task event the node's content last came from
     * (inner#1497 §6.1). Collab writes a result only when its event is newer, so
     * an older event handled late on another instance cannot replace newer
     * content. Node state, not content: a copy of the node does not carry it.
     */
    taskResultEventId?: string;
    /** First handled planned output, retained across history restores and excluded from copies. */
    miniToolResultOrigin?: MiniToolResultOrigin;
    /**
     * The generation template node this node was placed as (inner#1345):
     * the template, its key, and on the guide text node the id of the anchor
     * it explains. An input node the template placed carries its input's key
     * with `input`, and the id of the anchor of the instance it was placed for; so
     * does a node no template edge touches (inner#1825). Content: a copy carries it, with the anchor id rewritten
     * when the anchor is copied along.
     */
    templateNode?: { template: string; key: string; anchor?: string; input?: true };

    /**
     * The Agent's cards that changed this node, or placed it among nodes
     * already on the canvas, the latest last (inner#2039): each one's tool
     * call, and the node's place in its proposal. A card pressed again finds
     * by it what it has landed.
     */
    landedBy?: Array<{ card: string; at: number }>;

    // ─── Data node fields ───────────────────────────────────
    /**
     * Primary result: URL (image/video/audio/3D) or text (web). Retired for a
     * text node — neither written nor read there since #1774; its words are in
     * `data.body` (see the note above).
     */
    content?: string;
    /**
     * Video poster (first-frame thumbnail). Video-only: image renders
     * `content` directly and audio has no cover, so neither ever carries this
     * field — writing it onto them creates a phantom asset-GC reference (#1619).
     */
    coverUrl?: string;
    /**
     * A Group's authoritative canvas width — its user-resizable footprint,
     * stored in Yjs (group redesign 2026-06-23; no longer derived from the
     * member bounding box). Group-only.
     *
     * An image's or a video's own pixel width is `data.mediaWidth`, and the
     * two are deliberately not the same field: they answer different
     * questions — one is where the node was dragged to, the other is what the
     * file is — and both live in this one map, so a single name would leave
     * every reader of it to work out which it had.
     */
    width?: number;
    /**
     * A Group's authoritative canvas height. See {@link CanvasNodeFields}
     * `data.width`. Group-only.
     */
    height?: number;
    /**
     * Intrinsic media pixel width, as the ledger measured it at ingest (#209).
     * Image / video only. On a node with no content yet it is the size a
     * tool's result is planned to have, which the landing result replaces.
     *
     * Absent for a row stored before the media container ran, or one it could
     * not answer for — the node then measures what it loaded.
     */
    mediaWidth?: number;
    /** Intrinsic media pixel height. See {@link CanvasNodeFields} `data.mediaWidth`. */
    mediaHeight?: number;
    /** Video / audio duration in seconds. */
    duration?: number;
    /**
     * Media type of `content`, as the ledger judged it off the bytes that
     * landed (#240) — the only authority on what this file is.
     *
     * Absent for a row stored before the ledger reported it. A reader that
     * has to know the type, rather than merely prefer it, has to say what it
     * does when this is missing.
     */
    mimeType?: string;
    /** Byte count of `content`, as the ledger counted it. See `data.mimeType`. */
    size?: number;
    /**
     * The Motion result a video was exported from (#1490 design §9.2): the Motion Space that exported it, the create or
     * modify execution it renders and the address written into `content` when it was placed. Content, so it travels
     * with copies; it stands for the video only while `content` is still `videoUrl`. Video only.
     */
    sourceAnimation?: { spaceId: string; executionId: string; videoUrl: string };
    /** How many results the panel's next run asks for (inner#2037); one when absent. Image, video, music and sound effects only. */
    outputCount?: OutputCount;
    /**
     * Every result of the node's last run that made several (inner#2037), in cell order; written by collab.
     * Absent after a run of one, or once another result is restored onto the node.
     */
    results?: NodeResultCell[];
    /** The cell of `results` the node shows. */
    selectedResult?: number;
    /** The draft the shown result is, written beside its content (inner#2410); absent for any other result. */
    draft?: DraftInfo;
    /** The figures of a pose image, written beside its content (inner#1827); absent for any other picture. */
    pose?: PoseScene;
    /** Source node id when this data node was produced by a mini-tool from a parent node. */
    sourceNodeId?: string;
    /** Tool name when produced by mini-tool (e.g., 'image.crop'). */
    operation?: string;
    /** Tool input params when applicable. */
    operationParams?: Record<string, unknown>;

    // ─── Generate inputs (content nodes) ────────────────────
    // Generate is a toolbar action on a content node (model revision
    // 2026-06-15). mode / prompt / model / param records are the Generate panel's
    // inputs, stored on the content node and shared via Yjs so collaborators
    // see edits live. There is no `outputType` — the content node's own
    // modality is its output. The reference rail is NOT stored here — it is
    // derived live from the node's incoming edges (a connection = a reference).
    /**
     * Generation sub-mode — the input variant picked in the Generate panel,
     * with ONE value set per node modality:
     *   - image: `'t2i'` (text-to-image) / `'i2i'` (image-to-image) /
     *     `'panorama'` (a 360-degree picture of a place)
     *   - audio (future): e.g. TTS / Song / SFX / Melody / Clone
     *   - video (future): its own generation variants
     * Set by the Generate panel's manual toggle. Drives which catalog models
     * the picker offers and (image) whether references are enabled. Stays a
     * free `string`: the wire contract is modality-neutral and must NOT couple
     * to the per-modality valid set — that narrowing (e.g. web's `ImageGenMode`)
     * is a frontend / `config/models` concern. Distinct from
     * top-level `type` (the node's content modality): `mode` is the sub-mode
     * WITHIN that modality's generation. (Replaced the earlier `data.kind`
     * sub-mode field, whose name clashed with the view discriminant — cleanup
     * 2026-07-09.)
     */
    mode?: string;
    /**
     * The prompt of each mode (#2218) — `Y.Map<mode, Y.XmlFragment>` at
     * runtime (TipTap + y-prosemirror), so switching mode keeps what was
     * written under the other one.
     */
    prompts?: unknown;
    /**
     * The node's shots — `Y.Array` of `{ id, prompt: Y.XmlFragment, duration }`
     * at runtime; one list across the node's modes, sent while `multiShot` is on.
     */
    shots?: unknown;
    /**
     * Whether a video node writes its shots out (the Shots control's
     * Multi-shot, inner#2192); one value across the node's modes, applied
     * where its model takes shots.
     */
    multiShot?: boolean;
    /** Model id from config/models/*.yaml. */
    model?: string;
    /**
     * Per-mode memory of the last-chosen model name, keyed by the generation
     * sub-mode (image: `t2i` / `i2i` / `panorama`), so toggling between modes restores the
     * model the user last picked for that mode (falling back to the first
     * available one otherwise).
     */
    modelByMode?: Record<string, string>;
    /**
     * Per-model params, keyed by model id (#1948). Each record holds exactly
     * that model's declared param set, so selecting a model restores what it
     * was left at and a model used for the first time starts from its own
     * defaults. Values never travel between two models' records — which is
     * what keeps a mode switch from handing the outgoing model's settings to
     * the incoming one.
     *
     * The only place the panel's param CONTROLS write to: what the panel has
     * in effect is resolved from these on every render, so there is no second
     * field to keep in step. Two keys a model may also declare under
     * `params` are not among them and live elsewhere on the node or on the
     * prompt — `prompt` and `images` (the reference rail); the execute
     * payload spreads the records first and then overwrites those two. A node
     * written before #1948 carries no records and gets none — Yjs data from
     * before launch gets no compatibility handling (user 2026-08-15).
     */
    paramsByModel?: Record<string, Record<string, unknown>>;
    /**
     * Style images for an image or video node (inner#826, inner#828):
     * pick-time COPIES of the picked images' URLs, in the order they were
     * picked, at most as many as the model's `style_images` cap (3). Copies, like the source slots: no
     * relationship to the nodes they came from. Sent as `params.style_images`
     * when the active model declares it; kept but not sent otherwise. The
     * whole list is one last-write-wins value. Absent = none picked.
     */
    styleImageUrls?: string[];
    /**
     * First-frame image URL for a video node's image-to-video generation
     * (#1896) — a pick-time COPY of the clicked image's URL (user decision
     * 2026-07-16): no relationship to the node it came from, so deleting or
     * regenerating that node leaves this one alone. Frontend-owned — the
     * worker never writes it. The video
     * panel renders it in its first-frame slot and sends it as `params.image`
     * at execute time, which is what the backend source gate reads for `i2v`.
     *
     * A slot, not a reference: the reference rail is derived from edges and
     * feeds the prompt's `@` mentions, while this is one image with one
     * meaning to the model. Scalar last-write-wins. Absent = none picked.
     */
    firstFrameUrl?: string;
    /**
     * End-frame image URL for the first-last frame mode (#1904, wire
     * `data.endFrameUrl`) — a pick-time COPY on the same terms as
     * `firstFrameUrl`, sent as `params.end_image` at execute time.
     *
     * Independent of the first frame: either can be picked or replaced at any
     * time and neither waits for the other, because only execute asks for both
     * (user 2026-08-10). It stays on the node across a mode switch, and the
     * payload simply does not build it under a mode that has no end frame.
     */
    endFrameUrl?: string;
    /**
     * Character image URL for the modes that animate a person — image
     * animation (#1918) and the talking head (#1935) — wire
     * `data.characterImageUrl`. A pick-time COPY on the same terms as
     * `firstFrameUrl`, sent as `params.image` at execute time. One slot for
     * both because both want the same thing of it: one picture of a person.
     *
     * Its own field although it travels under the same param as the first
     * frame: a pick survives a mode switch, so one shared field would turn
     * the frame chosen for image-to-video into the figure animation drives.
     */
    characterImageUrl?: string;
    /**
     * The driving video for the image-animation mode (#1918, wire
     * `data.drivingVideo`) — the performance whose motion is transferred onto
     * the character. `url` is sent as `params.video` at execute time; `cover`
     * is the poster copied from the picked node at the same moment, ours to
     * show and never sent upstream (the toolbar draws a filled slot with an
     * `<img>`, and a video URL there paints nothing at all).
     *
     * Both inside ONE field on purpose: two fields are two independent
     * last-writer-wins registers, so two clients picking at once converge
     * per-field and one client's video can end up wearing the other's poster.
     */
    drivingVideo?: { url: string; cover?: string };
    /**
     * The driving audio for the talking-head mode (#1935, wire
     * `data.drivingAudio`) — the track the portrait's lips follow. `url` is
     * sent as `params.audio` at execute time.
     *
     * Shaped like `drivingVideo` above because it travels the same road: a
     * slot taking anything other than an image keeps its poster beside the
     * asset, in one field, for the same convergence reason. `cover` is always
     * absent here — an audio node carries no poster of its own — which leaves
     * the toolbar showing the slot's icon, the way every small row in the
     * product shows audio.
     */
    drivingAudio?: { url: string; cover?: string };
    /**
     * The voice to clone for the audio panel's voice-cloning mode (#1960 PR2,
     * wire `data.refAudio`) — the recording whose timbre the new lines are
     * spoken in. `url` is sent as `params.audio` at execute time.
     *
     * Its own field although it travels under the same param as
     * `drivingAudio`: a pick survives a mode switch, and these two are picked
     * on different panels for different jobs — one shared field would turn the
     * track a portrait's lips follow into the voice a line is spoken in.
     *
     * Shaped like `drivingAudio` for the same convergence reason, and `cover`
     * is likewise always absent, leaving the toolbar showing the slot's icon.
     */
    refAudio?: { url: string; cover?: string };
    /**
     * The recording whose voice a model changes (inner#2478, wire
     * `data.sourceRecording`) — sent as `params.source_audio`. Its own field
     * beside `refAudio`, the voice it is changed to. Shaped like `refAudio`.
     */
    sourceRecording?: { url: string; cover?: string };
    /**
     * The talking-head sources beyond a portrait and one track (#2156, wire
     * `data.sourceVideo` / `leftAudio` / `rightAudio`): the clip whose lips
     * are redone, and the two speakers' tracks of a two-person scene. Sent as
     * `params.video` / `left_audio` / `right_audio`. Shaped like `refAudio`.
     */
    sourceVideo?: { url: string; cover?: string };
    leftAudio?: { url: string; cover?: string };
    rightAudio?: { url: string; cover?: string };
    /**
     * The references the audio panel's music and sound modes collect (#1960,
     * #2156; wire `data.musicSong` / `coverSong` / `musicMelody` /
     * `musicVocal` / `soundVideo`) — a song to write after, a song to cover,
     * a melody, a singing voice, and the picture a run is scored or sounded
     * to. Sent as `params.song` / `audio` / `melody` / `vocal` / `video`.
     *
     * One field per role because the vendor reads each under its own name and
     * a user may supply any combination. Shaped like `refAudio` for the same
     * convergence reason.
     */
    musicSong?: { url: string; cover?: string };
    coverSong?: { url: string; cover?: string };
    musicMelody?: { url: string; cover?: string };
    musicVocal?: { url: string; cover?: string };
    soundVideo?: { url: string; cover?: string };
    /**
     * The picture a piece of music takes its mood from (#2156, wire
     * `data.moodImageUrl`) — sent as `params.image`.
     */
    moodImageUrl?: string;
    /**
     * The words to sing, on an audio node (#1960, wire `data.lyrics`) — one
     * `Y.XmlFragment` per mode beside `prompts` (#2218), since two people may
     * write lyrics at once the way they may write a prompt at once.
     *
     * `unknown` for the same reason `prompts` is: the wire shape describes what
     * the key holds, and a CRDT fragment has no plain-JSON form to state here.
     */
    lyrics?: unknown;

    // ─── Annotation (sticky) fields ─────────────────────────
    /**
     * When the sticky's body was last rewritten, epoch ms. Absent until
     * somebody edits it, which is exactly what the "edited" mark reads
     * (#1881). `createdAt` and `createdBy` above stay put through an edit — it
     * changes what was said, not who said it.
     */
    editedAt?: number;
    /**
     * The replies under this annotation, in the order they were posted.
     *
     * A `Y.Array` at runtime, a CRDT sequence: appends from two
     * collaborators both survive the merge. The container is seeded
     * empty at node birth, since creating it on the first reply is itself a
     * whole-container race — replayed, one client's reply vanished outright.
     * Annotation-only; `toJSON()` serializes it to this plain array.
     */
    replies?: AnnotationReply[];

    // ─── Group (Group) node fields ──────────────────────────
    // A Group's authoritative size lives in `width`/`height` above; its members
    // bind back via their own top-level `parentId` (group redesign
    // 2026-06-23 — there is no `childIds`; `parentId` is the single source).
    /** Group container tint when type === 'group' (model revision 2026-06-15). */
    backgroundColor?: string;

    // ─── Common ─────────────────────────────────────────────
    /** Per-node upload pool — Y.Array<Y.Map> at runtime. */
    attachments: AttachRef[];
  };
}

// ── Event bus payloads ────────────────────────────────────────────

/** The numbers a node shows about its tasks. */
export interface NodeTaskCounts {
  /** Every task not ended, the ones waiting for a free slot included. */
  running: number;
  /**
   * Of `running`, those waiting for a free running slot (inner#1968). Every
   * count the server sends carries it; a document written before it has none,
   * which reads as 0.
   */
  waiting?: number;
  /**
   * Of `waiting`, the steps of a proposal card's run waiting for a step they take a result from (inner#2193). Absent
   * reads as 0.
   */
  waitingUpstream?: number;
  /**
   * The running-task limit the node's earliest waiting task waits under
   * (inner#1968, design 21 row 22); absent while nothing waits.
   */
  waitingLimit?: number;
  done: number;
  failed: number;
  expired: number;
}

/**
 * The content fields a finished task writes onto its node.
 *
 * All but `content` are settled where the bytes are — at the edge, on the way
 * into R2, by the media container every lane's finish waits on — so a node
 * carries its pixel size, its duration, its type and its byte count before a
 * byte of media is fetched. A medium with no such number, and equally one the
 * container could not read, sends `null`; the node falls back to what it
 * reads off the element.
 */
export interface NodeTaskResult {
  content: string;
  coverUrl: string | null;
  /** Intrinsic pixel width of an image or video. */
  width: number | null;
  /** Intrinsic pixel height of an image or video. */
  height: number | null;
  /** Playing time of a video or audio, in seconds. */
  duration: number | null;
  /** Media type, as the ledger judged it off the bytes that landed. */
  mimeType: string | null;
  /** Byte count, as the ledger counted it off the bytes that landed. */
  size: number | null;
  /** Set when the result is a draft a final can be made from (inner#2410, inner#2425). */
  draft?: DraftInfo;
  /** The figures of a pose image, set on its upload alone (inner#1827). */
  pose?: PoseScene;
}

/**
 * A draft a result is (inner#2410, inner#2425): which run and result it is, when it finished, and the length, ratio
 * and input video seconds its final is estimated with. The gateway's reference to the draft is never on it: the server
 * reads that from the task when a final is asked for.
 */
export interface DraftInfo {
  /** The task that made the draft. */
  taskId: string;
  /** Its place among the run's results; 0 for a run of one. */
  resultIndex: number;
  /** When the result was delivered, as an ISO instant (or epoch milliseconds); a final can be made for `draft_valid_days` after it. */
  createdAt: string | number;
  /** The draft's length in seconds. */
  duration: number;
  /** Its aspect ratio; null when the first frame decided it. */
  aspectRatio: string | null;
  /** Seconds of reference video it read, which its final is billed on too. */
  videoSeconds: number;
  /** The model that makes its final (inner#2425); absent on a draft written before drafts named it, a Seedance 2.5 one. */
  finalModel?: string;
}

/**
 * One result of a run that made several: what it delivered, or why it
 * failed. Each succeeds or fails on its own (inner#2037).
 */
export type NodeResultCell =
  | { status: 'done'; result: NodeTaskResult }
  | { status: 'failed'; reason: string };

/**
 * A result's media numbers: what it carries besides its content and cover.
 * A history row keeps them (#2184) so a restore puts back what the settle put
 * on the node.
 */
export type NodeMediaNumbers = Omit<NodeTaskResult, 'content' | 'coverUrl'>;

/** One immutable registered output, independent from its transport or run snapshot version. */
interface MiniToolResultOrigin {
  kind: 'mini-tool-output';
  runId: string;
  planFingerprint: string;
  outputIndex: number;
}

/**
 * The server recounted a node's tasks (#186).
 *
 * One event type covers every state change, because the document holds only
 * the counts: which task moved is not on the wire, so nothing here can
 * be applied to the wrong row. Repeating an event lands the same numbers.
 *
 * `result` rides on the transition that reached `done` and on no other, so a
 * task judged expired before its report arrived leaves the node's content
 * alone — the user may already have retried, and choosing for them is not
 * ours to do. Its result is still reachable from the task list.
 */
export interface NodeTaskCountsEvent {
  type: 'node-task-counts';
  /** Yjs doc name, `project-{projectId}/canvas-{spaceId}`. */
  docName: string;
  /** The node whose counts these are. */
  nodeId: string;
  /** All of them, freshly counted from the table. */
  counts: NodeTaskCounts;
  /** Present only on the transition into `done`. */
  result?: NodeTaskResult;
  /**
   * Every result of a run that asked for more than one, in cell order;
   * `result` is then the first cell that succeeded. Absent for a run of one.
   */
  results?: NodeResultCell[];
  /** Stable business identity of a planned media result; never a Redis stream id. */
  resultOrigin?: MiniToolResultOrigin;
}

/**
 * A picture uploaded for a 3D object's part is stored (inner#1693 design 6.3).
 *
 * The browser only sends the bytes; collab writes the picture onto the part
 * the upload started from, when `judgeSceneLookPicture` allows it, and
 * tells the uploader how it settled through `scene-look:settled`.
 */
export interface SceneLookPictureEvent {
  type: 'scene-look-picture';
  /** Yjs doc name, `project-{projectId}/3d-{spaceId}`. */
  docName: string;
  objectId: string;
  part: string;
  /** The part's `map` when the upload started, or null for none. */
  startMap: string | null;
  /** The stored picture's registered address, as the part stores it (inner#2171). */
  picture: string;
  /** Who uploaded it. */
  userId: string;
  /** Names this upload once: the storage key, or a fresh id for content the studio already held. */
  uploadKey: string;
}

/**
 * A stored file's media was read after the upload that brought it in had ended
 * without it (inner#2379).
 *
 * Published once per Project that shows the file, naming its meta document;
 * collab, which alone knows the Project's Spaces, writes it again for each
 * canvas Space, and there fills what the nodes naming the file lack.
 */
export interface AssetMediaEvent {
  type: 'asset-media';
  /** Yjs doc name: the Project's meta document, or one of its canvas Spaces. */
  docName: string;
  /** The file's address, as nodes name it: their content, a result cell, a generate slot or a mini-tool draft's input. */
  content: string;
  media: AssetMediaFacts;
}

/** What a late read found, each null when the file has none. */
export type AssetMediaFacts = Pick<NodeTaskResult, 'coverUrl' | 'width' | 'height' | 'duration'>;

/** Single union for forward-compat. */
export type NodeEvent = NodeTaskCountsEvent | SceneLookPictureEvent | AssetMediaEvent;

// ── Edges ──────────────────────────────────────────────────────────
// Edges carry no shared wire data fields. `isPrimary` (the generative
// primary-downstream marker) was removed with the generative/asset split
// (model revision 2026-06-15); mini-tool lineage edges are plain
// source→target links. The frontend binding models edges locally.
